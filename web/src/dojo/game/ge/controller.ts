import type { Player } from './memory.ts';
import type { Mesh } from './navigation.ts';
import type { Point } from '../memory.ts';
import type { PadFrame } from '../../types.ts';
import { angle, astar, bearing, tileFor, waypoints, floorHeight } from './navigation.ts';
import { DEFAULT_REFLEXES } from './reflexes.ts';
import type { SkillProfile } from './reflexes.ts';
const neutral = (): PadFrame => ({ frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' });
export const heading = (p: Player) => angle((p.yaw * Math.PI) / 180 + Math.PI);
export const clamp = (v: number, max = 1) => Math.max(-max, Math.min(max, v));
export interface MovementPad extends PadFrame {
  walk?: { direction: number; speed: number };
  fightStrafe?: 'while-firing' | 'while-tracking' | 'always';
}
/** Move toward a world-space heading while stick X controls the camera. */
export function walkWhileAiming(
  p: Player,
  pad: PadFrame,
  { direction, speed }: NonNullable<MovementPad['walk']>,
): void {
  const rel = angle(direction - heading(p));
  const side = Math.sin(rel);
  pad.stickY = Math.cos(rel) * speed;
  delete pad.held.CL;
  delete pad.held.CR;
  if (Math.abs(side) > 0.3) pad.held[side > 0 ? 'CR' : 'CL'] = 'reflex';
  pad.stickSource = 'reflex';
}
/** Stick tilt → share of full turning speed (3.5°/tick), measured on Temple with
 * ge-turn-fixture.mjs. The game turns at (stick/70)² of full speed past a dead zone
 * (bondview2.c, natural turning), so a tilt under about 0.3 barely moves the view. */
export const TURN_CURVE: readonly (readonly [number, number])[] = [
  [0.25, 0],
  [0.3, 0.0166],
  [0.4, 0.0737],
  [0.55, 0.222],
  [0.7, 0.451],
  [0.85, 0.759],
  [1, 1],
];
/** The tilt that turns at `share` of full speed (signed). */
export function stickFor(share: number): number {
  const f = Math.min(1, Math.abs(share));
  if (f <= 0) return 0;
  for (let i = 1; i < TURN_CURVE.length; i++) {
    const [s0, f0] = TURN_CURVE[i - 1]!,
      [s1, f1] = TURN_CURVE[i]!;
    if (f <= f1) return Math.sign(share) * (s0 + ((s1 - s0) * (f - f0)) / (f1 - f0));
  }
  return Math.sign(share);
}
/** Yaw error (radians) at and beyond which a turn uses full stick. */
export const FLICK_FULL = (18 * Math.PI) / 180;
/** How a player turns: slam the stick for a big turn, then feather. Turning speed is
 * proportional to the error left (full speed beyond FLICK_FULL), so a 180 lands in about
 * a second without overshooting. Error in radians; returns the stick X tilt. */
export function flick(error: number, deadband = (0.8 * Math.PI) / 180, gain = 1): number {
  const a = Math.abs(error);
  return a < deadband ? 0 : Math.sign(error) * stickFor(Math.min(1, (a * gain) / FLICK_FULL) * Math.min(1, gain));
}
/** Stall handling, in navigation frames without progress toward the waypoint.
 * Near a door: press B once (a door opens only when we are close and facing it) and
 * give it time to swing. Pressing B on an opening door reverses it
 * (propobj.c:doorActivateWrapper), so presses are never repeated in place.
 * Otherwise, or when the door did not let us through: after about two seconds back
 * off and strafe, then retry; a second failure through the same tile edge sets it
 * aside for ten seconds and A* routes around. Uses our own position, the static
 * mesh and door positions from the opening frame: no door state is read. */
export const STALL = {
  press: 45,
  waitAfterPress: 150,
  giveUp: 120,
  recover: 36,
  blockFrames: 600,
  doorRadius: 260,
} as const;
export const nearDoor = (mesh: Mesh, p: Point) =>
  !mesh.doors ||
  mesh.doors.some((d) => Math.hypot(p.x - d.x, p.z - d.z) < STALL.doorRadius && Math.abs(p.y - d.y) < 300);
/** Shared input-only steering. No policy gets a different movement or aim implementation. */
export class Navigator {
  route: number[] = [];
  points: Point[] = [];
  stuckFrames = 0;
  recoveries = 0;
  doorPresses = 0;
  /** Times a stalled tile edge was set aside and A* routed around it. */
  reroutes = 0;
  /** Longest single stall episode (navigation frames), for the observer. */
  longestStall = 0;
  private blocked = new Map<string, number>();
  /** Failed attempts through a tile edge ("from>to") and when the last one happened. */
  private failures = new Map<string, { count: number; at: number }>();
  private recoverSide = 1;
  private target = 0;
  private avoidKey = '';
  private destination: Point | null = null;
  private last: Point | undefined;
  private idle = 0;
  private recoverUntil = 0;
  private replanned = 0;
  private best = Infinity;
  private progressAt = 0;
  private doorAt = -1000;
  private waypoint: Point | undefined;
  private lastFrame: number | null = null;
  private doorAttempt: Point | null = null;
  private readonly turnGain: number;
  constructor(turnGain = 1) {
    this.turnGain = turnGain;
  }
  /** Navigation frames since the last progress toward the current waypoint. */
  stalledFor(frame: number): number {
    return this.lastFrame === null ? 0 : frame - this.progressAt;
  }
  /** Deliberate combat/look pauses are not navigation stalls. */
  hold(frame: number): void {
    if (this.lastFrame !== null) this.progressAt += Math.max(0, frame - this.lastFrame);
    this.lastFrame = frame;
    this.idle = 0;
    this.last = undefined;
  }
  drive(
    p: Player,
    destination: Point,
    mesh: Mesh,
    frame: number,
    targetTile?: number,
    avoid?: { key: string; edge: (from: number, to: number) => boolean },
    arrivalRadius = 55,
  ): MovementPad {
    this.lastFrame = frame;
    const pad: MovementPad = neutral(),
      here = tileFor(mesh, p, p.tile),
      end = tileFor(mesh, destination, targetTile),
      groundY = floorHeight(here, p);
    if (
      end.id !== this.target ||
      (avoid?.key ?? '') !== this.avoidKey ||
      !this.route.includes(here.id) ||
      !this.points.length ||
      !this.destination ||
      frame - this.replanned > 900
    ) {
      const blocked = (a: number, b: number) => (this.blocked.get(`${a}>${b}`) ?? -1) > frame || !!avoid?.edge(a, b);
      this.route = astar(mesh, here.id, end.id, blocked);
      if (!this.route.length) this.route = astar(mesh, here.id, end.id, avoid?.edge);
      this.points = waypoints(mesh, this.route, destination);
      this.destination = { ...destination };
      this.target = end.id;
      this.avoidKey = avoid?.key ?? '';
      this.replanned = frame;
    }
    while (
      this.points.length > 1 &&
      Math.hypot(p.x - this.points[0]!.x, p.z - this.points[0]!.z) < 65 &&
      Math.abs(groundY - this.points[0]!.y) < 75
    )
      this.points.shift();
    const routeIndex = this.route.indexOf(here.id);
    if (routeIndex > 0) this.route = this.route.slice(routeIndex);
    // Update the last waypoint without resetting progress through the current opening.
    this.points[this.points.length - 1] = destination;
    const goal = this.points[0] ?? destination;
    const waypoint = this.points.length === 1 ? this.destination! : goal;
    if (this.waypoint !== waypoint) {
      this.waypoint = waypoint;
      this.best = Infinity;
      this.progressAt = frame;
    }
    const remaining = Math.hypot(p.x - goal.x, p.z - goal.z);
    if (remaining < this.best - 15) {
      this.best = remaining;
      this.progressAt = frame;
    }
    const stalled = frame - this.progressAt;
    this.longestStall = Math.max(this.longestStall, stalled);
    const edge = this.route.length > 1 ? `${this.route[0]}>${this.route[1]}` : null;
    // Getting through an edge clears its failures.
    for (const key of this.failures.keys()) if (key.endsWith(`>${here.id}`)) this.failures.delete(key);

    const direction = bearing(p, goal);
    const error = angle(direction - heading(p));
    pad.stickX = flick(error, undefined, this.turnGain);
    pad.stickY = Math.abs(error) > 1.15 ? 0 : Math.abs(error) > 0.6 ? 0.45 : 0.9;
    if (stalled > 60 && pad.stickY > 0.2 && remaining > 65) this.stuckFrames++;
    const moving = this.last ? Math.hypot(p.x - this.last.x, p.z - this.last.z) : Infinity;
    if (pad.stickY > 0.2 && moving < 0.4) {
      this.idle++;
    } else this.idle = Math.max(0, this.idle - 2);
    this.last = { ...p };
    const pressedHere = frame - this.doorAt < STALL.waitAfterPress,
      arrived =
        Math.hypot(p.x - destination.x, p.z - destination.z) < arrivalRadius && Math.abs(groundY - destination.y) < 75;
    if (
      stalled > STALL.giveUp &&
      remaining > (this.points.length === 1 ? arrivalRadius : 65) &&
      !arrived &&
      !pressedHere &&
      frame >= this.recoverUntil
    ) {
      // About two seconds without progress and no door swinging: back off, then
      // retry; the second failure through the same edge routes around it.
      const prior = edge ? this.failures.get(edge) : undefined,
        failures = prior && frame - prior.at < STALL.blockFrames ? prior.count + 1 : 1;
      if (edge) this.failures.set(edge, { count: failures, at: frame });
      if (edge && failures >= 2) {
        this.blocked.set(edge, frame + STALL.blockFrames);
        this.failures.delete(edge);
        this.reroutes++;
      }
      this.recoverUntil = frame + STALL.recover;
      this.recoverSide = -this.recoverSide;
      this.progressAt = frame;
      this.idle = 0;
      this.recoveries++;
      this.best = Infinity;
      this.doorAttempt = null;
      this.points = [];
    }
    if (frame < this.recoverUntil) {
      pad.stickY = -0.7;
      pad.stickX = 0.45 * this.recoverSide;
      pad.held[this.recoverSide > 0 ? 'CR' : 'CL'] = 'reflex';
      pad.stickSource = 'reflex';
    }
    if (
      stalled > STALL.press &&
      frame >= this.recoverUntil &&
      nearDoor(mesh, p) &&
      pad.stickY > 0.2 &&
      Math.abs(error) < 0.5 &&
      (!this.doorAttempt ||
        Math.hypot(p.x - this.doorAttempt.x, groundY - this.doorAttempt.y, p.z - this.doorAttempt.z) > 450)
    ) {
      this.doorAt = frame;
      this.doorPresses++;
      this.doorAttempt = { x: p.x, y: groundY, z: p.z };
    }
    if (frame - this.doorAt < 6) pad.held.B = 'reflex'; // Doors open only when actually close enough; no game RAM writes.
    if (arrived) pad.stickY = 0;
    else if (frame >= this.recoverUntil) pad.walk = { direction, speed: 0.9 };
    return pad;
  }
}
export interface AimOutput {
  turn: number;
  look: 'CU' | 'CD' | null;
  fire: boolean;
  yawError: number;
  pitchError: number;
  blockedBy: string | null;
}
export function aimAngles(eye: Point, target: Point): Pick<Player, 'yaw' | 'pitch'> {
  return {
    yaw: ((bearing(eye, target) * 180) / Math.PI + 540) % 360,
    pitch: (Math.atan2(target.y - eye.y, Math.hypot(target.x - eye.x, target.z - eye.z)) * 180) / Math.PI,
  };
}
/** Fire while the opponent is roughly in front: a player in the same room sprays while
 * still turning onto them. Degrees of yaw / pitch error, by range (units). */
export const fireWindow = (range: number) =>
  range < 300 ? { yaw: 35, pitch: 25 } : range < 1600 ? { yaw: 25, pitch: 15 } : { yaw: 15, pitch: 10 };
/** A target lost and found again within this many ticks keeps its reaction (tracking, not a new sighting). */
export const REACQUIRE_TICKS = 30;
/** Reaction delay, flick turning, and a low-frequency error shared by all pilots. */
export class AimModel {
  private firstSeen = -1;
  private lastTargetAt = -10000;
  readonly seed: number;
  private previousTurn = 0;
  private readonly profile: Readonly<SkillProfile>;
  constructor(seed: number, tuning: Readonly<SkillProfile> | number = DEFAULT_REFLEXES) {
    this.seed = seed;
    this.profile = typeof tuning === 'number' ? { ...DEFAULT_REFLEXES, reactionDelayTicks: tuning } : tuning;
  }
  reset(): void {
    this.firstSeen = -1;
    this.lastTargetAt = -10000;
    this.previousTurn = 0;
  }
  update(p: Player, target: Point | null, tick: number, sightedAt?: number, extraDelay = 0): AimOutput {
    if (!target) {
      if (tick - this.lastTargetAt > REACQUIRE_TICKS) this.firstSeen = -1;
      this.previousTurn = 0;
      return { turn: 0, look: null, fire: false, yawError: 0, pitchError: 0, blockedBy: 'opponent not visible' };
    }
    if (this.firstSeen < 0 || tick - this.lastTargetAt > REACQUIRE_TICKS) this.firstSeen = tick;
    this.lastTargetAt = tick;
    const noise =
      this.profile.aimNoise *
      (Math.sin(tick * 0.011 + this.seed) * 0.7 + Math.sin(tick * 0.0037 + this.seed * 2) * 0.4);
    const yawError = (angle(bearing(p.eye, target) - heading(p)) * 180) / Math.PI + noise;
    const desiredPitch =
      (Math.atan2(target.y - p.eye.y, Math.hypot(target.x - p.eye.x, target.z - p.eye.z)) * 180) / Math.PI;
    const pitchError = desiredPitch - p.pitch + noise * 0.4;
    const ready = tick - (sightedAt ?? this.firstSeen) >= this.profile.reactionDelayTicks + extraDelay;
    const range = Math.hypot(target.x - p.eye.x, target.z - p.eye.z);
    const window = fireWindow(range);
    const blockedBy = !ready
      ? 'reaction delay'
      : Math.abs(yawError) >= window.yaw * this.profile.fireWindowScale
        ? 'turning toward opponent'
        : Math.abs(pitchError) >= window.pitch * this.profile.pitchWindowScale
          ? 'correcting pitch'
          : null;
    const steeringError = yawError + this.previousTurn * 7 * this.profile.turnOvershoot;
    this.previousTurn = ready ? flick((steeringError * Math.PI) / 180, undefined, this.profile.turnGain) : 0;
    return {
      turn: this.previousTurn,
      look: ready && Math.abs(pitchError) > 1.6 ? (pitchError > 0 ? 'CD' : 'CU') : null,
      fire: blockedBy === null,
      blockedBy,
      yawError,
      pitchError,
    };
  }
}
