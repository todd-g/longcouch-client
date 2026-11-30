import type { Point } from '../memory.ts';
import type { Player } from './memory.ts';
import type { Mesh } from './navigation.ts';
import { reloading } from './perception.ts';
import type { Perception, KnownPickup, Opponent } from './perception.ts';
import { distance, tileFor, angle, bearing, floorAt, reachedFloor, astar } from './navigation.ts';
import { AimModel, Navigator, STALL, aimAngles, heading, flick, nearDoor, walkWhileAiming } from './controller.ts';
import type { MovementPad } from './controller.ts';
import {
  cachedRoute,
  crossingBlocked,
  interceptOpponent,
  openToPush,
  opponentChest,
  pursuit,
  reverseCrossing,
} from './pursuit.ts';
import type { Crossing } from './pursuit.ts';
import { ambushOpportunity, canPush, flankEntryTarget, flankOpportunity } from './tactics.ts';
import type { Ambush, Flank } from './tactics.ts';
import { GEAR_DUELIST, gearDuelistVariant } from './modes.ts';
import type { Tactic } from './modes.ts';
import { floorHeight } from './navigation.ts';
import type { PadFrame } from '../../types.ts';
import { DEFAULT_REFLEXES, gearDuelistTrait, skillRoll } from './reflexes.ts';
import type { SkillProfile } from './reflexes.ts';
import { nearbyCover, peekPositions, setCrouch } from './gear-duelist.ts';
import type { PeekPositions, StancePoint } from './gear-duelist.ts';
import { TEMPLE_STARTS } from './openings.ts';
export const weaponName = (id: number): string =>
  ({
    0: 'none',
    1: 'slappers',
    4: 'PP7',
    5: 'silenced PP7',
    6: 'DD44',
    7: 'Klobb',
    8: 'KF7 Soviet',
    9: 'ZMG',
    10: 'D5K Deutsche',
    11: 'silenced D5K',
    12: 'Phantom',
    13: 'AR33',
    14: 'RC-P90',
  })[id] ?? `weapon ${id}`;
export const weaponQuality = (id: number) => ({ 1: 0, 5: 2, 6: 3, 7: 1, 10: 4 })[id] ?? 0;
/** Rounds per magazine (USA gun stats); unknown guns count as a pistol. */
export const magazine = (id: number) =>
  ({ 4: 7, 5: 7, 6: 8, 7: 20, 8: 30, 9: 32, 10: 30, 11: 30, 12: 50, 13: 30, 14: 80 })[id] ?? 8;
/** Extra travel (units) a supply may add to the current pursuit and still count as on the way: ~1.5 s running. */
export const ON_THE_WAY = 700;
/** Code tops up below one magazine; Jev is asked below two (or 20 rounds). */
export const ammoFloor = (p: Player) => p.loaded + p.reserve < Math.max(8, magazine(p.weapon));
/** Shared destinations keep question text and executed resource actions identical.
 * `toward` is where pursuit is heading; detours are measured against it. */
export function resourceTargets(p: Player, view: Perception, tick: number, toward?: Point | null) {
  const known = view.pickups.filter(
    (k) =>
      tick - (k.failedAt ?? -10000) > 600 &&
      (k.available === true || tick - (k.attemptedAt ?? -10000) > 600) &&
      (k.available !== false || (k.due !== null && tick > k.due + 60)),
  );
  const nearest = (list: KnownPickup[]) => [...list].sort((a, b) => distance(p, a) - distance(p, b))[0];
  const upgrade = nearest(known.filter((k) => k.kind === 'weapon' && weaponQuality(k.item) > weaponQuality(p.weapon)));
  const ammo = nearest(known.filter((k) => k.kind === 'ammo' || k.kind === 'weapon'));
  const armour = nearest(known.filter((k) => k.kind === 'armour'));
  const d5k =
    weaponQuality(p.weapon) < weaponQuality(10)
      ? nearest(known.filter((k) => k.kind === 'weapon' && k.item === 10))
      : undefined;
  const detour = (k: Point) => (toward ? distance(p, k) + distance(k, toward) - distance(p, toward) : distance(p, k));
  return { known, upgrade, ammo, armour, d5k, detour };
}
export type ResourceTargets = ReturnType<typeof resourceTargets>;
/** The supply floor, code for every pilot: pistol-grade or worse, under a magazine,
 * or a clearly better gun / armour (while unarmoured) that costs little extra travel.
 * Jev is only asked about supplies when this floor does not already apply. */
export function supplyFloor(p: Player, t: ResourceTargets): { pickup: KnownPickup; reason: string } | null {
  const own = weaponQuality(p.weapon);
  if (own < 2 && t.upgrade) return { pickup: t.upgrade, reason: 'weak gun: nearest better gun' };
  if (ammoFloor(p) && t.ammo) return { pickup: t.ammo, reason: 'under one magazine: top up ammunition' };
  if (t.upgrade && weaponQuality(t.upgrade.item) > own && t.detour(t.upgrade) <= ON_THE_WAY)
    return { pickup: t.upgrade, reason: `better gun on the way: ${weaponName(t.upgrade.item)}` };
  if (t.armour && p.armour < 0.5 && t.armour.available !== false && t.detour(t.armour) <= ON_THE_WAY)
    return { pickup: t.armour, reason: 'body armour on the way' };
  return null;
}
export const outgunned = (p: Player, other: Opponent) =>
  !openToPush(p, other) && weaponQuality(other.weapon) - weaponQuality(p.weapon) >= 2;
const staysInRoom = (mesh: Mesh, room: number) => ({
  key: `sweep-room-${room}`,
  edge: (_from: number, to: number) => mesh.byId.get(to)?.room !== room,
});
/** Walking distance between two tiles through portal midpoints. The mesh is static, so cache it. */
const routeLengths = new WeakMap<Mesh, Map<string, number>>();
function routeLength(mesh: Mesh, from: number, to: number): number {
  let cache = routeLengths.get(mesh);
  if (!cache) routeLengths.set(mesh, (cache = new Map()));
  const key = `${from}>${to}`,
    known = cache.get(key);
  if (known !== undefined) return known;
  const route = astar(mesh, from, to, staysInRoom(mesh, mesh.byId.get(from)!.room).edge);
  let length = route.length ? 0 : Infinity;
  for (let i = 1; i < route.length; i++) {
    const a = mesh.byId.get(route[i - 1]!)!,
      b = mesh.byId.get(route[i]!)!,
      e = a.edges.find((x) => x.to === b.id);
    length += e ? distance(a, e.mid) + distance(e.mid, b) : distance(a, b);
  }
  cache.set(key, length);
  return length;
}
/** Check every reachable gun and ammo spawn in the current room and floor, including while stocked. */
export function sweepPickups(
  p: Player,
  view: Perception,
  mesh: Mesh,
  tick: number,
  radius = DEFAULT_REFLEXES.pickupSweepRadius,
): KnownPickup[] {
  const here = tileFor(mesh, p, p.tile);
  const floor = floorHeight(here, p);
  return view.pickups.filter((k) => {
    if (k.available === false || tick - (k.failedAt ?? -10000) <= 600 || tick - (k.attemptedAt ?? -10000) <= 600)
      return false;
    if (k.kind === 'armour' || distance(p, k) > radius) return false;
    const there = tileFor(mesh, k, k.tile);
    if (there.room !== here.room || Math.abs(floorHeight(there, k) - floor) >= 75) return false;
    const walk = routeLength(mesh, here.id, there.id);
    return Number.isFinite(walk) && walk <= radius;
  });
}
export interface Intent {
  tactic: Tactic | null;
  fightSlot?: number;
}
export const BASE_INTENT: Intent = { tactic: null };
type PickupRun = {
  pickup: KnownPickup;
  since: number;
  arrived: number | null;
  phase: 'ARM' | 'FIND';
  goal: string;
  reason: string | null;
  before: Player;
  sweepRoom: number | undefined;
  waitForRespawn: boolean;
};
export interface FireStatus {
  visible: boolean;
  visibilityReason: string;
  yawError: number | null;
  pitchError: number | null;
  blockedBy: string | null;
  triggerHeld: boolean;
  targetSlot: number | null;
}
export class PilotDriver {
  readonly nav: Navigator;
  readonly aim: AimModel;
  goal = 'Learning Temple';
  target: Point | null = null;
  targetSlot: number | null = null;
  phase: 'ARM' | 'FIND' | 'ENGAGE' = 'ARM';
  fire: FireStatus = {
    visible: false,
    visibilityReason: 'not observed',
    yawError: null,
    pitchError: null,
    blockedBy: 'not started',
    triggerHeld: false,
    targetSlot: null,
  };
  private engageMark: { range: number; frame: number } | null = null;
  private strafeOutUntil = -1;
  /** ENGAGE episodes where closing in made no progress for two seconds (observer metric). */
  engageUnsticks = 0;
  private pickup: PickupRun | null = null;
  get pickupTarget(): number | null {
    return this.pickup?.pickup.id ?? null;
  }
  lastAim: ReturnType<AimModel['update']> | null = null;
  floor: { reason: string; pickupId: number | null } | null = null;
  sweeps = 0;
  preAims = 0;
  private preAiming = false;
  private flank: { crossing: Crossing; opponentRoom: number } | null = null;
  private ambush: { plan: Ambush; expires: number; slot: number } | null = null;
  private flankPlan: {
    plan: Flank | null;
    chase: ReturnType<typeof pursuit> | null;
    room: number;
    slot: number;
    reroutes: number;
  } | null = null;
  private strafeMark: { x: number; z: number; facing: number; tick: number } | null = null;
  private strafeUntil = -1;
  private strafeSide: 'CL' | 'CR';
  private strafeRandom: number;
  private reloadAt = -Infinity;
  readonly profile: Readonly<SkillProfile>;
  snap: Pick<Player, 'yaw' | 'pitch'> | null = null;
  private anticipation: Point | null = null;
  private nextMistake = 0;
  private mistakeUntil = 0;
  private retreatChoice: boolean | null = null;
  private patrolIndex: number;
  private patrol: Point | null = null;
  private tactic: Tactic | null = null;
  private gearOpening = true;
  private withdrawing = false;
  private retreatCover: StancePoint | null = null;
  private nextCoverAt = 0;
  private peek:
    | (PeekPositions & { slot: number; expires: number; step: 'out' | 'fire' | 'back' | 'hold'; until: number })
    | null = null;
  private nextPeekAt = 0;
  private chase: {
    slot: number;
    floor: number;
    plan: ReturnType<typeof pursuit>;
    reroutes: number;
    best: number;
    progressAt: number;
    reverse: Crossing | null;
  } | null = null;
  private waitAngle: { until: number; slot: number; aim: Point } | null = null;
  private randomState: number;
  chaseBreaks = 0;
  constructor(seed: number, tuning?: Partial<SkillProfile>) {
    this.profile = tuning ? { ...DEFAULT_REFLEXES, ...tuning } : DEFAULT_REFLEXES;
    this.nav = new Navigator(this.profile.turnGain);
    this.aim = new AimModel(seed, this.profile);
    this.randomState = (seed ^ 0x9e3779b9) >>> 0 || 1;
    this.strafeRandom = (seed ^ 0x6d2b79f5) >>> 0 || 1;
    this.strafeSide = seed % 2 ? 'CL' : 'CR';
    this.patrolIndex = (seed >>> 0) % TEMPLE_STARTS.length;
  }
  private roll(key: number): number {
    return skillRoll(this.aim.seed, key);
  }
  private contactRoll(view: Perception, salt: number): number {
    return this.roll((view.fireTarget?.sightedAt ?? 0) + (view.fireTarget?.opponent.slot ?? 0) * 65537 + salt);
  }
  private updateMistake(tick: number): void {
    if (this.profile.mistake === 'none' || tick < this.nextMistake) return;
    if (this.nextMistake !== 0) this.mistakeUntil = tick + this.profile.mistakeDurationTicks;
    this.nextMistake =
      tick + this.profile.mistakeMinTicks + Math.floor(this.roll(tick + 41) * this.profile.mistakeJitterTicks);
  }
  private reloadInSight(tick: number): boolean {
    return this.roll(Math.floor(tick / 60) + 373) < this.profile.reloadInSightChance;
  }
  private strafe(p: Player, pad: PadFrame, tick: number): void {
    if ((tick % 12) / 12 >= this.profile.strafeIntensity) return;
    const mark = this.strafeMark;
    const lateral = mark
      ? Math.abs((p.x - mark.x) * Math.cos(mark.facing) + (p.z - mark.z) * Math.sin(mark.facing))
      : 0;
    const blocked = !!mark && tick - mark.tick >= 24 && lateral < 30;
    if (!mark || blocked || tick >= this.strafeUntil) {
      if (mark) this.strafeSide = this.strafeSide === 'CL' ? 'CR' : 'CL';
      this.strafeRandom ^= this.strafeRandom << 13;
      this.strafeRandom ^= this.strafeRandom >>> 17;
      this.strafeRandom ^= this.strafeRandom << 5;
      const mover =
        this.tactic === GEAR_DUELIST || gearDuelistTrait(gearDuelistVariant(this.tactic)) === 'evasive-movement';
      const min = mover ? this.profile.moverStrafeMinTicks : 36;
      const jitter = mover ? this.profile.moverStrafeJitterTicks : 55;
      this.strafeUntil = tick + min + ((this.strafeRandom >>> 0) % Math.max(1, jitter));
      this.strafeMark = { x: p.x, z: p.z, facing: heading(p), tick };
    } else if (lateral >= 30) {
      this.strafeMark = { x: p.x, z: p.z, facing: heading(p), tick };
    }
    pad.held[this.strafeSide] = 'reflex';
  }
  private equip(p: Player, pad: MovementPad, tick: number): MovementPad {
    const best = [...p.ownedWeapons, p.weapon].sort((a, b) => weaponQuality(b) - weaponQuality(a))[0] ?? p.weapon;
    if (best !== p.weapon) {
      if (tick % 45 < 6) pad.held.A = 'reflex';
    }
    return pad;
  }
  private fundamentals(p: Player, view: Perception, mesh: Mesh, tick: number, frame: number): MovementPad | null {
    this.floor = null;
    const unarmed = p.weapon <= 1;
    const empty = p.loaded + p.reserve <= 0;
    if (!unarmed && !empty && (p.loaded > 0 || !view.fireTarget || !this.reloadInSight(tick))) return null;
    const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
    const contact = view.fireTarget;
    if ((unarmed || empty) && contact && distance(p, contact.point) < 180) {
      this.goal = 'Defending at point-blank range';
      this.target = contact.point;
      this.targetSlot = contact.opponent.slot;
      if (empty && p.weapon > 1 && tick % 45 < 6) pad.held.A = 'reflex';
      this.floor = { reason: 'point-blank defense', pickupId: null };
      return pad;
    }
    if (unarmed && p.ownedWeapons.some((w) => weaponQuality(w) > 0)) {
      this.goal = 'Equipping an owned gun';
      this.floor = { reason: 'unarmed: equip owned gun', pickupId: null };
      this.target = null;
      this.targetSlot = null;
      return this.equip(p, pad, tick);
    }
    if (!unarmed && p.loaded === 0 && p.reserve > 0) {
      this.goal = 'Reloading before resuming the plan';
      this.floor = { reason: 'empty magazine: reload', pickupId: null };
      this.target = null;
      this.targetSlot = null;
      if (tick % 60 < 6) pad.held.B = 'reflex';
      return pad;
    }
    const targets = resourceTargets(p, view, tick);
    const gun =
      this.tactic === GEAR_DUELIST || this.tactic === 'gear-first' || gearDuelistVariant(this.tactic)
        ? (targets.d5k ?? targets.upgrade)
        : targets.upgrade;
    const target = unarmed ? (gun ?? targets.known.find((k) => k.kind === 'weapon')) : targets.ammo;
    if (!target) {
      this.nav.hold(frame);
      this.goal = 'Waiting for ammunition or a weapon';
      this.target = this.targetSlot = null;
      return pad;
    }
    return this.startPickup(
      p,
      target,
      mesh,
      tick,
      frame,
      'ARM',
      unarmed ? `Re-arming at the ${weaponName(target.item)} spawn` : 'Getting ammunition before resuming the plan',
      unarmed ? 'unarmed: nearest known weapon spawn' : 'out of ammo: nearest known ammo/weapon spawn',
    );
  }

  private startPickup(
    p: Player,
    pickup: KnownPickup,
    mesh: Mesh,
    tick: number,
    frame: number,
    phase: PickupRun['phase'],
    goal: string,
    reason: string | null = null,
    sweepRoom?: number,
    waitForRespawn = false,
  ): MovementPad {
    this.chase = this.waitAngle = null;
    this.pickup = { pickup, since: tick, arrived: null, phase, goal, reason, before: p, sweepRoom, waitForRespawn };
    return this.drivePickup(p, this.pickup, mesh, frame);
  }

  private pickupFloor(mesh: Mesh, pickup: KnownPickup) {
    const tile = tileFor(mesh, pickup, pickup.tile);
    return { ...pickup, y: floorHeight(tile, pickup), tile: tile.id };
  }

  private drivePickup(p: Player, run: PickupRun, mesh: Mesh, frame: number): MovementPad {
    this.phase = run.phase;
    this.goal = run.goal;
    this.floor = run.reason ? { reason: run.reason, pickupId: run.pickup.id } : null;
    this.targetSlot = null;
    this.target = this.pickupFloor(mesh, run.pickup);
    const pad = this.nav.drive(
      p,
      this.target,
      mesh,
      frame,
      tileFor(mesh, run.pickup, run.pickup.tile).id,
      run.sweepRoom === undefined ? undefined : staysInRoom(mesh, run.sweepRoom),
      24,
    );
    if (Math.abs(p.pitch) > 5) pad.held[p.pitch > 0 ? 'CU' : 'CD'] = 'reflex';
    return pad;
  }

  private continuePickup(p: Player, view: Perception, mesh: Mesh, tick: number, frame: number): MovementPad | null {
    const run = this.pickup;
    if (!run) return null;
    const target = this.pickupFloor(mesh, run.pickup);
    const near = reachedFloor(mesh, p, target, 150, p.tile);
    const gained =
      run.pickup.kind === 'armour'
        ? p.armour > run.before.armour
        : p.loaded + p.reserve > run.before.loaded + run.before.reserve ||
          (run.pickup.kind === 'weapon' &&
            p.ownedWeapons.includes(run.pickup.item) &&
            !run.before.ownedWeapons.includes(run.pickup.item));
    const collected = view.pickedUpSince(run.pickup.id, run.since) || (near && gained);
    const beingShot = tick <= view.underFireUntil && (run.sweepRoom !== undefined || (p.weapon > 1 && p.loaded > 0));
    const waiting = run.waitForRespawn && run.pickup.due !== null && run.pickup.due - tick <= 180;
    const emptySpawn = !waiting && run.pickup.available === false && (run.pickup.observedAt ?? -1) > run.since;
    if (!waiting && reachedFloor(mesh, p, target, 30, p.tile)) run.arrived ??= tick;
    else run.arrived = null;
    const missed = run.arrived !== null && tick - run.arrived > 75;
    const timedOut = tick - run.since > 2700;
    if (collected || beingShot || emptySpawn || missed || timedOut) {
      if (collected) {
        run.pickup.available = false;
        run.pickup.due = tick + 1200;
        run.pickup.observedAt = tick;
      } else if (!beingShot) {
        run.pickup.attemptedAt = tick;
        if (missed || timedOut) {
          run.pickup.failedAt = tick;
          if (run.pickup.available === true) run.pickup.available = null;
        }
      }
      this.pickup = null;
      return null;
    }
    return this.drivePickup(p, run, mesh, frame);
  }
  drive(
    p: Player,
    view: Perception,
    mesh: Mesh,
    tick: number,
    frame: number,
    strategy: Tactic | null = null,
  ): PadFrame {
    this.updateMistake(tick);
    this.snap = this.anticipation = null;
    const pad = this.applyFire(p, view, this.plan(p, view, mesh, tick, frame, strategy), tick);
    const state = p.weaponState ?? 0;
    const capacity = magazine(p.weapon);
    // B also opens doors. Give the navigator sole control of it at a door.
    if (
      !p.dead &&
      (!view.fireTarget || (p.loaded === 0 && this.reloadInSight(tick))) &&
      p.weapon > 1 &&
      p.reserve > 0 &&
      p.loaded < capacity &&
      (p.loaded === 0 || p.loaded < capacity * this.profile.reloadThreshold) &&
      (state < 5 || state > 8) &&
      (state < 14 || state > 16) &&
      !reloading(p) &&
      !pad.held.A &&
      !(mesh.doors && nearDoor(mesh, p))
    ) {
      if (tick - this.reloadAt >= 30) this.reloadAt = tick;
      if (tick - this.reloadAt < 4) pad.held.B ??= 'reflex';
    } else this.reloadAt = -Infinity;
    const crouches =
      strategy === GEAR_DUELIST
        ? this.contactRoll(view, 911) < this.profile.crouchChance
        : gearDuelistTrait(gearDuelistVariant(strategy)) === 'evasive-movement';
    if (crouches || (strategy === GEAR_DUELIST && p.crouch === 0)) {
      const contact = view.fireTarget;
      const crouch =
        this.phase === 'ENGAGE' &&
        contact !== null &&
        crouches &&
        distance(p, contact.point) >= this.profile.moverCrouchRange &&
        (!!pad.held.Z || p.crouch === 0);
      setCrouch(p, pad, crouch);
    }
    return pad;
  }

  /** Every movement plan leaves the camera and trigger to the best visible contact. */
  private applyFire(p: Player, view: Perception, movement: MovementPad, tick: number): PadFrame {
    const { walk, fightStrafe, ...pad } = movement;
    const contact = p.dead ? null : view.fireTarget;
    const visibilityReason = contact?.reason ?? view.visibilityReason;
    this.fire = {
      visible: contact !== null,
      visibilityReason,
      yawError: null,
      pitchError: null,
      blockedBy: p.dead ? 'dead; waiting to respawn' : `opponent not visible: ${visibilityReason}`,
      triggerHeld: false,
      targetSlot: contact?.opponent.slot ?? null,
    };
    this.lastAim = null;
    if (!contact) {
      this.aim.update(p, null, tick);
      this.strafeMark = null;
      if (this.profile.instantAim && !p.dead) {
        const point = this.anticipatedOpening(p, view);
        if (point) {
          this.snap = aimAngles(p.eye, point);
          pad.stickX = 0;
          delete pad.held.CU;
          delete pad.held.CD;
          if (walk) walkWhileAiming({ ...p, ...this.snap }, pad, walk);
        }
      } else if (walk && this.profile.mistake === 'wrong-turn' && tick < this.mistakeUntil) {
        const wrong = this.roll(this.mistakeUntil) < 0.5;
        pad.stickY = 0;
        pad.stickX = wrong ? flick(0.7, undefined, this.profile.turnGain) : 0;
        delete pad.held.CL;
        delete pad.held.CR;
      }
      return pad;
    }
    const range = distance(p, contact.point);
    const gun = p.weapon > 1 && p.loaded > 0;
    const melee = p.weapon === 1 && range < 180;
    const state = p.weaponState ?? 0;
    const weaponGate =
      state >= 5 && state <= 8
        ? 'weapon switching'
        : reloading(p)
          ? 'reloading'
          : state >= 14 && state <= 16
            ? 'weapon holstered/watch'
            : p.weapon <= 1 && !melee
              ? 'unarmed'
              : !gun && !melee
                ? 'no ammo in magazine'
                : null;
    if (!gun && !melee) {
      this.fire.blockedBy = weaponGate;
      this.strafeMark = null;
      return pad;
    }

    const headAim =
      this.tactic === GEAR_DUELIST
        ? this.contactRoll(view, 1901) < this.profile.headAimChance
        : this.tactic === 'duelist' || gearDuelistVariant(this.tactic) !== undefined;
    const head = headAim ? (this.profile.instantAim ? contact.point : view.headTarget(p, contact.opponent)) : null;
    const point = head ?? contact.point;
    if (this.profile.instantAim) this.snap = aimAngles(p.eye, point);
    const shooter = this.snap ? { ...p, ...this.snap } : p;
    const extraDelay =
      this.profile.mistake === 'late-reaction' && tick < this.mistakeUntil ? this.profile.mistakeDurationTicks : 0;
    const aim = this.aim.update(shooter, point, tick, contact.sightedAt, extraDelay);
    this.lastAim = aim;
    this.fire.yawError = aim.yawError;
    this.fire.pitchError = aim.pitchError;
    this.fire.blockedBy = weaponGate ?? aim.blockedBy;
    this.fire.triggerHeld = this.fire.blockedBy === null;
    // A + Z cycles backwards in 1.1. Defer optional weapon upgrades during contact.
    if (gun) delete pad.held.A;
    if (this.fire.triggerHeld) pad.held.Z = 'reflex';
    pad.stickX = aim.turn;
    delete pad.held.CU;
    delete pad.held.CD;
    if (aim.look) pad.held[aim.look] = 'reflex';

    const tracking =
      fightStrafe === 'while-tracking' &&
      aim.blockedBy !== 'reaction delay' &&
      Math.abs(aim.yawError) < (range < 300 ? 15 : 30);
    if (walk) walkWhileAiming(shooter, pad, walk);
    else if (fightStrafe === 'always' || tracking || ((fightStrafe || melee) && this.fire.triggerHeld))
      this.strafe(p, pad, tick);
    else this.strafeMark = null;
    if (head && this.phase === 'ENGAGE' && this.targetSlot === contact.opponent.slot) {
      this.target = head;
      if (this.goal === 'Closing in and shooting' || this.goal === 'Pressing a vulnerable opponent')
        this.goal = 'Aiming for the head';
    }
    return pad;
  }

  private plan(
    p: Player,
    view: Perception,
    mesh: Mesh,
    tick: number,
    frame: number,
    strategy: Tactic | null,
  ): MovementPad {
    const opponent = view.opponent;
    const variant = gearDuelistVariant(strategy);
    const trait = gearDuelistTrait(variant);
    const merged = strategy === GEAR_DUELIST;
    const gear = merged || variant !== undefined;
    const duel = strategy === 'duelist' || gear;
    const crashesFights = trait === 'join-fights' || (merged && this.profile.raid);
    if (this.tactic !== strategy) {
      this.tactic = strategy;
      this.ambush = this.flankPlan = null;
      this.chase = this.waitAngle = null;
      this.peek = null;
    }
    if (p.dead) {
      this.floor = null;
      this.phase = 'ARM';
      this.target = this.targetSlot = null;
      this.flank = this.flankPlan = this.ambush = this.pickup = null;
      this.gearOpening = true;
      this.withdrawing = false;
      this.retreatChoice = null;
      this.retreatCover = this.peek = null;
      this.aim.reset();
      this.chase = this.waitAngle = null;
      this.nav.hold(frame);
      this.goal = 'Waiting to respawn';
      return { frame, held: frame % 30 < 6 ? { A: 'reflex' } : {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
    }
    const underFire = tick <= view.underFireUntil;
    const vulnerable = opponent && canPush(opponent);
    const press = opponent && openToPush(p, opponent);
    const low = p.health + p.armour < this.profile.survivorThreshold;
    if (!low) this.retreatChoice = null;
    else if (this.retreatChoice === null) this.retreatChoice = this.roll(tick + 2287) < this.profile.retreatChance;
    this.withdrawing =
      (trait === 'disengage' || (merged && this.retreatChoice === true)) &&
      low &&
      !press &&
      (!!opponent || this.withdrawing);
    if (!this.withdrawing) this.retreatCover = null;
    else if (view.visible && this.pickup) this.pickup = null;
    const pickupPad = this.continuePickup(p, view, mesh, tick, frame);
    if (pickupPad) return pickupPad;
    if (
      !this.withdrawing &&
      !underFire &&
      this.profile.pickups !== 'touch' &&
      !(p.weapon <= 1 && p.ownedWeapons.some((w) => weaponQuality(w) > 0))
    ) {
      const sweep = sweepPickups(p, view, mesh, tick, this.profile.pickupSweepRadius)
        .filter(
          (k) =>
            this.profile.pickups === 'room' ||
            !opponent ||
            distance(p, k) + distance(k, opponent) - distance(p, opponent) <= this.profile.pickupDetour,
        )
        .sort((a, b) => distance(p, a) - distance(p, b));
      const k = (p.weapon <= 1 ? sweep.find((item) => item.kind === 'weapon') : undefined) ?? sweep[0];
      if (k) {
        this.sweeps++;
        return this.startPickup(
          p,
          k,
          mesh,
          tick,
          frame,
          p.weapon <= 1 ? 'ARM' : 'FIND',
          `Sweeping the room: ${k.kind === 'weapon' ? weaponName(k.item) : k.kind}`,
          p.weapon <= 1 && k.kind === 'weapon' ? 'unarmed: weapon in the room' : null,
          tileFor(mesh, p, p.tile).room,
        );
      }
    }
    if (this.withdrawing && !view.visible) return this.recover(p, opponent, view, mesh, tick, frame, underFire);
    const fundamental = this.fundamentals(p, view, mesh, tick, frame);
    if (fundamental) {
      this.phase = 'ARM';
      if (this.floor?.pickupId === null) this.nav.hold(frame);
      if (this.withdrawing && opponent && (fundamental.held.B || this.floor?.reason === 'point-blank defense')) {
        const cover = this.survivorCover(p, opponent, view, tick);
        this.goal =
          this.floor?.reason === 'point-blank defense'
            ? 'Disengaging while returning fire'
            : 'Disengaging while reloading';
        if (cover) this.stepToward(p, fundamental, cover);
        else fundamental.stickY = -0.65;
      }
      return fundamental;
    }
    const rival = opponent && !opponent.dead ? opponent : null;
    if (press || this.flank?.opponentRoom !== rival?.room) this.flank = null;
    const grounded = rival
      ? view.visible
        ? pursuit(p, rival, mesh, false)
        : this.chaseRoute(p, rival, mesh, tick)
      : null;
    const targets = resourceTargets(p, view, tick, grounded?.target);
    const { armour, d5k } = targets;
    // The two resource-focused tactics can break contact, even while the
    // opponent is visible. Recent fire takes priority over starting a detour.
    if (
      !this.withdrawing &&
      (strategy === 'gear-first' || gear) &&
      p.weapon !== 10 &&
      p.ownedWeapons.includes(10) &&
      !(p.weapon > 1 && p.loaded > 0 && view.fireTarget)
    ) {
      this.phase = 'ARM';
      this.nav.hold(frame);
      this.goal = 'Equipping an owned gun';
      this.target = this.targetSlot = null;
      return this.equip(p, { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' }, tick);
    }
    const openingSupply =
      gear && this.gearOpening && !underFire && !this.withdrawing && this.profile.pickups !== 'touch'
        ? [d5k, p.armour < 0.35 ? armour : undefined].find(
            (k) => k && (this.profile.pickups === 'room' || targets.detour(k) <= this.profile.pickupDetour),
          )
        : undefined;
    if (gear && !underFire && !this.withdrawing && !openingSupply) this.gearOpening = false;
    const tacticSupply =
      openingSupply ??
      (!underFire && strategy === 'gear-first' && !vulnerable && p.weapon !== 10 && !p.ownedWeapons.includes(10)
        ? (d5k ?? (p.armour < 0.35 ? armour : undefined))
        : !underFire &&
            p.armour < 0.35 &&
            ((strategy === 'gear-first' && !vulnerable) || (strategy === 'duelist' && p.health < 0.35))
          ? armour
          : undefined);
    if (tacticSupply)
      return this.startPickup(
        p,
        tacticSupply,
        mesh,
        tick,
        frame,
        'FIND',
        tacticSupply.kind === 'armour' ? 'Getting body armour' : 'Getting the D5K Deutsche',
      );
    if (merged && !underFire && !view.fireTarget && this.profile.exactPickupTimers) {
      const denial = this.denialPickup(p, view, tick);
      if (denial)
        return this.startPickup(p, denial, mesh, tick, frame, 'FIND', 'Timing a pickup respawn', null, undefined, true);
    }
    if (merged && !view.fireTarget && this.profile.predictRespawn) {
      const staging = this.stageRespawn(p, view, mesh, frame);
      if (staging) return staging;
    }

    const ambush = strategy === 'ambusher' && rival ? this.updateAmbush(p, rival, mesh, tick) : null;
    const flanking =
      strategy === 'flanker' && rival && !press && (!view.visible || distance(p, rival) > 650)
        ? this.updateFlank(p, rival, view)
        : null;
    if (flanking && rival && !this.chase?.reverse) {
      const arrest = !view.visible ? this.breakChase(p, rival, mesh, tick, frame) : null;
      if (arrest) return arrest;
      if (!this.chase?.reverse) return this.driveFlank(p, rival, flanking, mesh, frame);
    }
    const peek =
      (trait === 'evasive-movement' || (merged && this.profile.peek)) && rival
        ? this.updatePeek(p, rival, view, grounded?.direct ?? [], tick)
        : null;
    if (peek && !view.visible && rival) return this.movePeek(p, rival, peek, frame);

    const seen = view.visible ? view.visiblePoint : null;
    if (seen && opponent && !opponent.dead) {
      this.phase = 'ENGAGE';
      this.flank = null;
      this.chase = this.waitAngle = null;
      this.nav.hold(frame);
      this.preAiming = false;
      this.target = seen;
      this.targetSlot = opponent.slot;
      const range = Math.hypot(p.x - seen.x, p.z - seen.z);
      const facing = Math.abs(angle(bearing(p, seen) - heading(p))) <= (35 * Math.PI) / 180;
      const exposed = openToPush(p, opponent);
      const retreat =
        this.withdrawing ||
        (strategy === 'gear-first'
          ? !vulnerable && weaponQuality(opponent.weapon) - weaponQuality(p.weapon) >= 2
          : duel
            ? false
            : outgunned(p, opponent));
      const door = !retreat && !exposed ? grounded?.defended : undefined;
      const holdAngle = strategy === 'ambusher' && (ambush || this.ambush !== null);
      this.goal = retreat
        ? 'Backing off while returning fire'
        : door || holdAngle
          ? 'Fighting at the doorway'
          : exposed
            ? 'Pressing a vulnerable opponent'
            : 'Closing in and shooting';
      const pad: MovementPad = {
        frame,
        held: {},
        stickX: 0,
        fightStrafe: door || holdAngle ? 'while-firing' : 'while-tracking',
        stickY: !facing
          ? 0
          : retreat
            ? -0.65
            : door || holdAngle
              ? 0
              : duel
                ? range > 340
                  ? 0.75
                  : range < 180
                    ? -0.35
                    : 0.2
                : range > (exposed ? 165 : 450)
                  ? 0.7
                  : 0,
        stickSource: 'reflex',
      };
      // Closing in but the range has not shrunk for two seconds: a wall or corner
      // is in the way. Stop pushing and strafe one way out of it, still aiming.
      if (pad.stickY <= 0.2 || !this.engageMark || this.engageMark.range - range > 40)
        this.engageMark = { range, frame };
      else if (frame - this.engageMark.frame > 120) {
        this.strafeOutUntil = frame + 60;
        this.engageUnsticks++;
        this.engageMark = { range, frame };
      }
      const escapingWall = !door && !holdAngle && frame < this.strafeOutUntil;
      if (escapingWall) {
        pad.stickY = -0.2;
        pad.fightStrafe = 'always';
        this.goal = 'Strafing out from a wall while shooting';
      }
      if (this.withdrawing) {
        this.goal = 'Disengaging while returning fire';
        const cover = this.survivorCover(p, opponent, view, tick);
        if (cover) this.stepToward(p, pad, cover);
      } else if (peek) {
        this.goal =
          peek.step === 'back' || peek.step === 'hold'
            ? 'Returning to cover after firing'
            : 'Firing from a corner peek';
        if (peek.step === 'back' || peek.step === 'hold') this.stepToward(p, pad, peek.cover);
        else pad.stickY = 0;
      } else if (
        crashesFights &&
        opponent.health + opponent.armour < 1 &&
        view.fightTargets.some((other) => other.slot === opponent.slot)
      ) {
        this.goal = 'Finishing a weakened opponent';
      }
      return pad;
    }
    this.engageMark = null;
    this.phase = 'FIND';
    this.targetSlot = null;
    const floor = supplyFloor(p, targets);
    if (
      !underFire &&
      floor &&
      this.profile.pickups !== 'touch' &&
      (this.profile.pickups === 'room' || targets.detour(floor.pickup) <= this.profile.pickupDetour) &&
      (!floor.reason.includes('on the way') || !press)
    ) {
      const k = floor.pickup;
      return this.startPickup(
        p,
        k,
        mesh,
        tick,
        frame,
        weaponQuality(p.weapon) < 2 ? 'ARM' : 'FIND',
        k.kind === 'armour'
          ? 'Getting body armour'
          : k.kind === 'ammo'
            ? 'Getting ammunition'
            : `Getting the ${weaponName(k.item)}`,
        floor.reason,
      );
    }
    if (
      !underFire &&
      !press &&
      armour &&
      !gear &&
      p.armour < 0.5 &&
      ((rival && outgunned(p, rival)) || (p.health < 0.35 && p.armour < 0.15))
    )
      return this.startPickup(p, armour, mesh, tick, frame, 'FIND', 'Getting body armour');

    if (ambush) return this.driveAmbush(p, ambush, mesh, frame);
    if (!rival || !grounded) {
      if (merged && this.profile.ownContactsOnly) return this.patrolTemple(p, mesh, frame);
      this.nav.hold(frame);
      this.target = null;
      this.goal = 'Waiting for the opponent to respawn';
      return this.equip(p, { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' }, tick);
    }
    const breakPad = this.breakChase(p, rival, mesh, tick, frame);
    if (breakPad) return breakPad;
    const route = grounded;
    const reverse = this.chase?.reverse;
    const avoid = reverse ?? (!press && route.alternate.length > 0 ? route.avoid : undefined);
    this.flank = avoid && !reverse ? { crossing: avoid, opponentRoom: rival.room } : null;
    const hold = !press && !avoid && route.defended;
    const aimAt = opponentChest(rival);
    if (hold && (route.defended || reachedFloor(mesh, p, route.holdAt, 130, p.tile))) {
      this.goal = route.defended ? 'Holding outside a covered doorway' : 'Holding an angle on the opponent';
      this.nav.hold(frame);
      this.target = route.defended ? route.defended.approach : route.holdAt;
      const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
      this.lookAt(p, pad, aimAt);
      return this.equip(p, pad, tick);
    }

    const target = hold ? route.holdAt : route.target;
    this.target = target;
    this.targetSlot = hold ? null : rival.slot;
    this.goal = reverse
      ? 'Reversing the chase route'
      : avoid
        ? 'Flanking the opponent'
        : hold
          ? 'Moving to hold an angle'
          : crashesFights && view.fightTargets.some((other) => other.slot === rival.slot)
            ? 'Joining a fight in progress'
            : 'Pursuing the opponent';
    const pad = this.nav.drive(
      p,
      target,
      mesh,
      frame,
      hold ? undefined : route.target.tile,
      avoid && { key: `${avoid.fromTile}>${avoid.toTile}`, edge: (a, b) => crossingBlocked(mesh, avoid, a, b) },
    );
    const close = reachedFloor(mesh, p, target, 100, p.tile);
    const openingAhead = this.preAimPoint(p, view, mesh, frame);
    if (close) {
      delete pad.walk;
      pad.stickY = 0;
      this.lookAt(p, pad, aimAt);
    } else if (openingAhead && this.preAim(p, pad, openingAhead)) {
      if (!this.preAiming) this.preAims++;
      this.preAiming = true;
      if (!reverse) this.goal = 'Pre-aiming through the opening';
      return this.equip(p, pad, tick);
    } else if (Math.abs(p.pitch) > 5) pad.held[p.pitch > 0 ? 'CU' : 'CD'] = 'reflex';
    this.preAiming = false;
    return this.equip(p, pad, tick);
  }
  private chaseRoute(p: Player, rival: Opponent, mesh: Mesh, tick: number) {
    const floor = Math.round(rival.floorY / 468.79);
    const previous = this.chase;
    const range = distance(p, rival);
    if (
      previous &&
      previous.slot === rival.slot &&
      previous.floor === floor &&
      previous.reroutes === this.nav.reroutes &&
      !reachedFloor(mesh, p, previous.plan.target, 100, p.tile)
    )
      return previous.plan;
    const plan = pursuit(p, rival, mesh, false, this.flank?.crossing, true);
    const sameTarget = previous?.slot === rival.slot && previous.floor === floor;
    this.chase = {
      slot: rival.slot,
      floor,
      plan,
      reroutes: this.nav.reroutes,
      best: sameTarget ? previous.best : range,
      progressAt: sameTarget ? previous.progressAt : tick,
      reverse: null,
    };
    return plan;
  }

  private survivorCover(p: Player, rival: Opponent, view: Perception, tick: number): StancePoint | null {
    if (!this.retreatCover && tick >= this.nextCoverAt) {
      this.retreatCover = nearbyCover(p, rival, view);
      this.nextCoverAt = tick + 45;
    }
    return this.retreatCover;
  }

  private patrolTemple(p: Player, mesh: Mesh, frame: number): MovementPad {
    if (!this.patrol || reachedFloor(mesh, p, this.patrol, 150, p.tile)) {
      for (let i = 0; i < TEMPLE_STARTS.length; i++) {
        this.patrolIndex = (this.patrolIndex + 1) % TEMPLE_STARTS.length;
        const next = TEMPLE_STARTS[this.patrolIndex]!;
        if (distance(p, next) <= 280) continue;
        this.patrol = next;
        break;
      }
    }
    this.goal = 'Patrolling for a sighting or shot';
    this.target = this.patrol;
    return this.nav.drive(p, this.patrol ?? p, mesh, frame);
  }

  private anticipatedOpening(p: Player, view: Perception): Point | null {
    if (this.anticipation) return this.anticipation;
    const rival = view.opponent;
    if (!rival || rival.dead) return null;
    const mesh = view.sight.mesh;
    const next = interceptOpponent(mesh, rival);
    const eye = { ...next, y: next.y + (rival.eye.y - rival.floorY) };
    const room = tileFor(mesh, next, next.tile).room;
    return view.clearFrom(p.eye, tileFor(mesh, p, p.tile).room, { ...rival, ...next, eye, room })
      ? { ...eye, y: eye.y - 5 }
      : null;
  }

  private denialPickup(p: Player, view: Perception, tick: number): KnownPickup | undefined {
    const mesh = view.sight.mesh;
    const here = tileFor(mesh, p, p.tile);
    return view.pickups
      .filter((item) => {
        if (item.due === null || item.due <= tick || item.due - tick > 180) return false;
        const wanted =
          item.kind === 'armour'
            ? p.armour < 0.9
            : (item.kind === 'weapon' && item.item === 10 && !p.ownedWeapons.includes(10)) || ammoFloor(p);
        const travel = distance(p, item) / 10;
        return (
          wanted &&
          travel < 115 &&
          Math.abs(item.due - tick - travel) < 55 &&
          Math.abs(floorAt(mesh, item, item.tile) - floorHeight(here, p)) < 110
        );
      })
      .sort((a, b) => distance(p, a) - distance(p, b))[0];
  }

  private stageRespawn(p: Player, view: Perception, mesh: Mesh, frame: number): MovementPad | null {
    const here = tileFor(mesh, p, p.tile);
    const sorted = [...view.predictedSpawns].sort((a, b) => distance(p, a.pad) - distance(p, b.pad));
    for (const { slot, pad } of sorted) {
      const route = cachedRoute(mesh, here.id, tileFor(mesh, pad).id);
      // Standing inside the native spawn exclusion radius sends the opponent to another pad.
      const tile = [...route]
        .reverse()
        .map((id) => mesh.byId.get(id)!)
        .find((t) => distance(t, pad) >= 1080);
      if (!tile) continue;
      this.phase = 'FIND';
      this.goal = 'Waiting on the predicted respawn';
      this.targetSlot = slot;
      this.target = { x: tile.x, y: floorHeight(tile, tile), z: tile.z };
      this.anticipation = { ...pad, y: pad.y + 155 };
      return this.nav.drive(p, this.target, mesh, frame, tile.id, undefined, 70);
    }
    return null;
  }

  private recover(
    p: Player,
    rival: Opponent | null,
    view: Perception,
    mesh: Mesh,
    tick: number,
    frame: number,
    underFire: boolean,
  ): MovementPad {
    const armour = !underFire ? resourceTargets(p, view, tick).armour : undefined;
    if (armour) return this.startPickup(p, armour, mesh, tick, frame, 'FIND', 'Recovering at the nearest armour');
    const cover = rival ? this.survivorCover(p, rival, view, tick) : this.retreatCover;
    this.phase = 'FIND';
    this.targetSlot = null;
    this.target = cover;
    if (cover && !reachedFloor(mesh, p, cover, 80, p.tile)) {
      this.goal = 'Moving to hold cover';
      return this.nav.drive(p, cover, mesh, frame, cover.tile);
    }
    this.goal = 'Holding cover while recovering';
    this.nav.hold(frame);
    const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
    if (rival) this.lookAt(p, pad, opponentChest(rival));
    return pad;
  }

  private updatePeek(p: Player, rival: Opponent, view: Perception, route: readonly number[], tick: number) {
    if (this.peek && (this.peek.slot !== rival.slot || tick >= this.peek.expires)) {
      this.peek = null;
      this.nextPeekAt = tick + 40;
    }
    if (!this.peek && tick >= this.nextPeekAt) {
      const positions = peekPositions(p, rival, view, route);
      this.nextPeekAt = tick + 30;
      if (positions) this.peek = { ...positions, slot: rival.slot, expires: tick + 225, step: 'out', until: tick };
    }
    const peek = this.peek;
    if (!peek) return null;
    if (peek.step === 'out' && view.visible) {
      peek.step = 'fire';
      peek.until = tick + 38;
    } else if (peek.step === 'fire' && tick >= peek.until) {
      peek.step = 'back';
    } else if (peek.step === 'back' && !view.visible && reachedFloor(view.sight.mesh, p, peek.cover, 75, p.tile)) {
      peek.step = 'hold';
      peek.until = tick + 24;
    } else if (peek.step === 'hold' && tick >= peek.until) {
      peek.step = 'out';
    }
    return peek;
  }

  private movePeek(p: Player, rival: Opponent, peek: NonNullable<PilotDriver['peek']>, frame: number): MovementPad {
    const intoCover = peek.step === 'back' || peek.step === 'hold';
    this.phase = 'FIND';
    this.targetSlot = rival.slot;
    this.target = intoCover ? peek.cover : peek.exposed;
    this.goal =
      peek.step === 'hold'
        ? 'Waiting behind the corner'
        : intoCover
          ? 'Returning to cover after firing'
          : 'Peeking out of cover';
    this.nav.hold(frame);
    const pad: MovementPad = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
    this.lookAt(p, pad, opponentChest(rival));
    if (peek.step !== 'hold') this.stepToward(p, pad, this.target);
    return pad;
  }

  /** Keep the bearing set by aim while stepping toward cover or an exposed angle. */
  private stepToward(p: Player, pad: MovementPad, point: Point): void {
    pad.walk = { direction: bearing(p, point), speed: 0.65 };
    walkWhileAiming(p, pad, pad.walk);
  }

  private breakChase(p: Player, rival: Opponent, mesh: Mesh, tick: number, frame: number): PadFrame | null {
    const chase = this.chase;
    if (!chase) return null;
    if (this.waitAngle && (this.waitAngle.slot !== rival.slot || tick >= this.waitAngle.until)) {
      this.waitAngle = null;
      this.chase = null; // Use current movement for the next intercept.
    }
    if (!this.waitAngle) {
      const range = distance(p, rival);
      if (range < chase.best - 120) {
        chase.best = range;
        chase.progressAt = tick;
      }
      if (tick - chase.progressAt < 210) return null;
      chase.progressAt = tick;
      chase.best = range;
      this.chaseBreaks++;
      this.randomState ^= this.randomState << 13;
      this.randomState ^= this.randomState >>> 17;
      this.randomState ^= this.randomState << 5;
      const here = tileFor(mesh, p, p.tile);
      chase.reverse =
        this.randomState & 1 ? reverseCrossing(mesh, this.nav.route, here.id, chase.plan.target.tile) : null;
      if (chase.reverse) return null;
      const angle = ambushOpportunity(p, rival, mesh)?.at ?? opponentChest(rival);
      this.waitAngle = { until: tick + 120, slot: rival.slot, aim: angle };
    }
    this.nav.hold(frame);
    this.target = this.waitAngle.aim;
    this.targetSlot = rival.slot;
    this.goal = 'Holding an angle to break the chase';
    const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
    this.lookAt(p, pad, this.waitAngle.aim);
    return pad;
  }

  private updateAmbush(p: Player, rival: Opponent, mesh: Mesh, tick: number): Ambush | null {
    const prev = this.ambush;
    if (
      prev &&
      prev.slot === rival.slot &&
      tick < prev.expires &&
      (rival.room === prev.plan.fromRoom || this.targetSlot === rival.slot)
    )
      return prev.plan;
    const plan = ambushOpportunity(p, rival, mesh);
    this.ambush = plan ? { plan, slot: rival.slot, expires: tick + 180 } : null;
    return plan;
  }
  private driveAmbush(p: Player, plan: Ambush, mesh: Mesh, frame: number): MovementPad {
    this.phase = 'FIND';
    this.target = plan.stand;
    this.targetSlot = null;
    if (!reachedFloor(mesh, p, plan.stand, 90, p.tile)) {
      this.goal = 'Moving to ambush the incoming doorway';
      return this.nav.drive(p, plan.stand, mesh, frame, plan.tile);
    }
    if (this.goal !== 'Ambushing the incoming doorway') this.preAims++;
    this.goal = 'Ambushing the incoming doorway';
    this.nav.hold(frame);
    const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'reflex' };
    this.lookAt(p, pad, plan.at);
    return pad;
  }

  private updateFlank(p: Player, rival: Opponent, view: Perception): Flank | null {
    const mesh = view.sight.mesh;
    const last = this.flankPlan;
    const chase = this.chase?.plan ?? null;
    if (last && last.room === rival.room && last.slot === rival.slot && last.reroutes === this.nav.reroutes) {
      const plan = last.plan;
      if (plan?.entry && tileFor(mesh, p, p.tile).room === plan.entry.to) return null;
      if (plan && !plan.entry && reachedFloor(mesh, p, plan.stand, 70, p.tile)) return null;
      if (plan || last.chase === chase) return plan;
    }
    const plan = flankOpportunity(p, rival, view);
    this.flankPlan = { plan, chase, room: rival.room, slot: rival.slot, reroutes: this.nav.reroutes };
    return plan;
  }
  private driveFlank(p: Player, rival: Opponent, plan: Flank, mesh: Mesh, frame: number): MovementPad {
    const entry = plan.entry;
    const crossing = entry && reachedFloor(mesh, p, plan.stand, 140, p.tile);
    const target = crossing ? flankEntryTarget(mesh, entry) : plan.stand;
    this.phase = 'FIND';
    this.goal = 'Flanking the opponent';
    this.target = target;
    this.targetSlot = rival.slot;
    const room = rival.room;
    const avoid = entry
      ? {
          key: `flank>${entry.toTile}`,
          edge: (from: number, to: number) =>
            mesh.byId.get(to)!.room === room &&
            mesh.byId.get(from)!.room !== room &&
            (from !== entry.fromTile || to !== entry.toTile),
        }
      : undefined;
    return this.nav.drive(p, target, mesh, frame, crossing ? entry.toTile : plan.stand.id, avoid);
  }

  /** Aim at the current chest position when the route is about to expose it. */
  preAimPoint(p: Player, view: Perception, mesh: Mesh, frame: number): Point | null {
    const other = view.opponent;
    if (!other || other.dead || this.nav.stalledFor(frame) >= STALL.press) return null;
    const here = mesh.byId.get(this.nav.route[0] ?? -1);
    if (!here) return null;
    let walked = 0;
    let from: Point = p;
    let initialHeading: number | null = null;
    for (let i = 1; i < this.nav.route.length; i++) {
      const tile = mesh.byId.get(this.nav.route[i - 1]!)!;
      const next = mesh.byId.get(this.nav.route[i]!)!;
      const opening = tile.edges.find((edge) => edge.to === next.id)!.mid;
      walked += Math.hypot(opening.x - from.x, opening.z - from.z);
      if (walked > 400 || Math.abs(opening.y - floorAt(mesh, p, p.tile)) > 110) break;
      const leg = bearing(from, opening);
      if (next.room !== here.room || (initialHeading !== null && Math.abs(angle(leg - initialHeading)) > 0.9)) {
        if (distance(other, opening) < distance(other, p)) return opponentChest(other);
        break;
      }
      initialHeading ??= leg;
      from = opening;
    }
    return null;
  }
  private lookAt(p: Player, pad: PadFrame, at: Point) {
    pad.stickX = flick(angle(bearing(p.eye, at) - heading(p)), undefined, this.profile.turnGain);
    const pitch = (Math.atan2(at.y - p.eye.y, Math.hypot(at.x - p.eye.x, at.z - p.eye.z)) * 180) / Math.PI;
    const error = pitch - p.pitch;
    if (Math.abs(error) > 2) pad.held[error > 0 ? 'CD' : 'CU'] = 'reflex';
  }
  /** Look at `aimAt` while still travelling toward the next waypoint: turn with the stick,
   * move with forward/back plus C-left/C-right strafe. False when the two are too far apart. */
  private preAim(p: Player, pad: PadFrame, aimAt: Point): boolean {
    const waypoint = this.nav.points[0];
    if (!waypoint) return false;
    const travel = bearing(p, waypoint);
    if (Math.abs(angle(bearing(p, aimAt) - travel)) > 1.75) return false;
    const rel = angle(travel - heading(p)),
      forward = Math.cos(rel),
      side = Math.sin(rel);
    this.lookAt(p, pad, aimAt);
    pad.stickY = forward > 0.25 ? Math.min(0.9, forward + 0.2) : forward < -0.25 ? -0.6 : 0;
    delete pad.held.CL;
    delete pad.held.CR;
    if (side > 0.35) pad.held.CR = 'reflex';
    else if (side < -0.35) pad.held.CL = 'reflex';
    pad.stickSource = 'reflex';
    return true;
  }
}
