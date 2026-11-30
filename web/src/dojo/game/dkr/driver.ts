import type { Level } from '../../../couchbots/levels.ts';
import { BASE_BATTLE_INTENT, character } from './intent.ts';
import type { BattleIntent } from './intent.ts';
import { TUNING } from './tuning.ts';
import type { PadFrame, Pilot } from '../../types.ts';
import type { Point } from '../memory.ts';
import type { Balloon, Graph, Racer } from './memory.ts';
import type { BattleSample } from './battle-sample.ts';
import {
  angle,
  distance,
  nearestOpponent,
  nodeFor,
  redTravelCost,
  routePoint,
  steerToward,
  RouteFollower,
} from './navigation.ts';
import { tacticalOptions, tacticalTarget, tacticalPickup } from './tactics.ts';
import {
  basicMissile,
  battleTarget,
  chasePoint,
  chooseRed,
  DKR_LEVELS,
  linePoint,
  secondRedAhead,
  ScriptedFire,
} from './levels.ts';
import { Evasion } from './evasion.ts';
import { departed, exitsTowardRed, flankPoint, startDeparture, type Departure } from './hit-and-run.ts';
import { onLanding, type LedgeDrop } from './ledges.ts';
import { raceRed } from './red-race.ts';
import { targeting, ReleaseGate } from './targeting.ts';

export class BattleDriver {
  readonly slot: number;
  private readonly botSlots: readonly number[] | undefined;
  private readonly dials;
  private readonly scriptedFire;
  private readonly follower: RouteFollower;
  constructor(slot = 0, botSlots?: readonly number[], level?: Level) {
    this.slot = slot;
    this.botSlots = botSlots;
    this.dials = level ? DKR_LEVELS[level] : undefined;
    this.scriptedFire = this.dials ? new ScriptedFire(this.dials) : undefined;
    this.follower = new RouteFollower(this.dials?.route);
  }
  goal = 'Going for a red balloon';
  route: number[] = [];
  targetSlot: number | null = null;
  red: Balloon | undefined;
  private lastAmmo = 0;
  private lastBalloon = 0;
  private lastLevel = 0;
  private lastElevation: number | undefined;
  private reverse = false;
  private forwardRed: number | undefined;
  private pickupDirection = { x: 0, z: -1 };
  private fireUntil = -1;
  private aimUntil = -1;
  private readonly releaseGate = new ReleaseGate();
  private fireCooldown = -1;
  private slow = 0;
  private recoveryUntil = -1;
  private lastCheckpoint: Point | undefined;
  private progressAt = 0;
  private redAt = 0;
  private lastIntent: BattleIntent | undefined;
  private redPickups = 0;
  private nextContestFrame = 0;
  private contesting = false;
  private useBasic = false;
  private readonly evasion = new Evasion();
  private evading = false;
  private avoid: Balloon[] = [];
  private waypoint: number | undefined;
  private waypointBest = Infinity;
  private waypointProgressAt = 0;
  private opening = true;
  private release: { frame: number; victim: number } | undefined;
  private lastVictim: number | undefined;
  private rearmAfter = 0;
  private departure: Departure | undefined;
  private redDrop: { route: LedgeDrop; until: number } | undefined;
  reflex: string | null = null;
  get activeEscape() {
    return this.evasion.active;
  }
  get activeDeparture() {
    return this.departure;
  }
  get activeRedDrop() {
    return this.redDrop?.route;
  }

  drive(s: BattleSample, graph: Graph, frame: number, pilot: Pilot = 'script', intent = BASE_BATTLE_INTENT): PadFrame {
    const bot = s.racers.find((r) => r.racerIndex === this.slot)!;
    const source = pilot === 'human' ? 'script' : pilot;
    const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: source };
    this.reflex = null;
    if (bot.health <= 0) return pad;
    const newIntent = intent !== this.lastIntent;
    this.lastIntent = intent;
    const tactics = ['break_pursuit', 'seek_shield', 'lay_escape_mine'].includes(intent.action)
      ? tacticalOptions(s, graph, this.slot, this.botSlots)
      : undefined;
    const defensive = !!tactics?.threatened;
    const dials = this.dials;
    const opening = this.opening;
    this.opening = false;
    this.avoid = dials ? s.balloons.filter((b) => b.type === 2 || b.type === 3) : [];
    if (this.lastAmmo > 0 && bot.ammo === 0) {
      this.fireUntil = -1;
      this.useBasic = false;
      this.forwardRed = undefined;
      this.red = undefined;
      this.follower.reset();
      this.route = [];
      if (dials?.afterShot && this.lastBalloon === 1 && this.release && frame - this.release.frame <= 12) {
        this.lastVictim = this.release.victim;
        this.aimUntil = -1;
        const victim = s.racers.find((r) => r.object === this.lastVictim && r.health > 0);
        if (victim && dials.evasion) {
          if (dials.afterShot === 'rearm') {
            if (distance(bot, victim) < 500) this.rearmAfter = frame + 32;
          } else {
            const direct =
              dials.afterShot === 'turn' &&
              dials.redRace &&
              raceRed(bot, s, graph, dials.redRace, dials.maxSpeed, dials.route, false, victim.object).best;
            if (
              direct &&
              !direct.late &&
              direct.frames <= 220 &&
              exitsTowardRed(bot, victim, direct.red, graph, dials.route, this.avoid)
            ) {
              this.red = direct.red;
              this.redAt = frame;
              this.nextContestFrame = frame + 80;
              this.departure = {
                route: { kind: 'run', destination: direct.red, frames: direct.frames },
                start: frame,
                until: frame + 210,
              };
            } else {
              this.departure = startDeparture(bot, victim, graph, dials.evasion, dials.afterShot === 'flank', frame);
            }
          }
        }
      }
      this.release = undefined;
    }
    if (
      this.departure &&
      departed(
        bot,
        s.racers.find((r) => r.object === this.lastVictim),
        this.departure,
        frame,
      )
    )
      this.departure = undefined;
    if (this.redDrop && (frame >= this.redDrop.until || onLanding(bot, this.redDrop.route))) {
      this.redDrop = undefined;
      this.lastElevation = bot.elevation;
      this.follower.reset();
    }
    const evasion =
      dials?.evasion && !this.departure && !this.redDrop
        ? this.evasion.step(bot, s, graph, dials.evasion, frame)
        : undefined;
    const escape = this.departure?.route ?? evasion?.escape;
    let dropping = escape?.kind === 'drop' || Boolean(this.redDrop);
    if (Boolean(escape) !== this.evading) {
      this.follower.reset();
      this.evading = !!escape;
    }

    let target = dials
      ? (evasion?.target ?? battleTarget(bot, s.racers))
      : (tacticalTarget(s, graph, this.slot, intent.target, this.botSlots) ?? nearestOpponent(bot, s.racers));
    if (!dials && intent.target === 'weakest_kart')
      target = s.racers
        .filter((r) => r.object !== bot.object && r.health > 0)
        .sort((a, b) => a.health - b.health || distance(bot, a) - distance(bot, b))[0];
    if (!dials && intent.target === 'kart_aiming_at_me')
      target =
        s.racers
          .filter((r) => r.object !== bot.object && r.health > 0 && r.heldTarget === bot.object)
          .sort((a, b) => distance(bot, a) - distance(bot, b))[0] ?? target;
    this.targetSlot = target?.racerIndex ?? null;
    if (!dropping && this.lastElevation !== undefined && bot.elevation !== this.lastElevation) {
      // The floor label changes part-way along a ramp. Preserve that edge until
      // its end; only an unexpected fall invalidates the route.
      const nextElevation = graph.nodes.find((n) => n.id === this.route[0])?.elevation;
      const expected =
        nextElevation !== undefined &&
        bot.elevation >= Math.min(this.lastElevation, nextElevation) &&
        bot.elevation <= Math.max(this.lastElevation, nextElevation);
      if (!expected) {
        this.red = undefined;
        this.reverse = false;
        this.route = [];
        this.follower.reset();
        this.reflex = 'Replanned after falling off the route';
      }
    }
    this.lastElevation = bot.elevation;
    const pickedUp =
      bot.ammo > this.lastAmmo || (bot.ammo > 0 && (bot.balloon !== this.lastBalloon || bot.level > this.lastLevel));
    if (pickedUp && bot.balloon === 1 && bot.level === 0) {
      if (dials) this.useBasic = basicMissile(dials, ++this.redPickups, bot, target);
      const used = s.balloons.filter((b) => b.type === 1).sort((a, b) => distance(bot, a) - distance(bot, b))[0];
      const ahead = dials && !this.useBasic ? secondRedAhead(bot, used, s, graph, dials) : undefined;
      this.red = ahead ?? used;
      this.reverse = !ahead;
      this.forwardRed = ahead?.object;
      if (ahead) this.follower.reset();
      const yaw = (-bot.heading * Math.PI) / 32768;
      this.pickupDirection = { x: Math.sin(yaw), z: -Math.cos(yaw) };
      this.redAt = frame;
    }
    this.lastAmmo = bot.ammo;
    this.lastBalloon = bot.balloon;
    this.lastLevel = bot.level;
    if (!escape && !bot.ammo && frame < this.rearmAfter) {
      this.goal = 'Pausing after a close shot';
      return pad;
    }
    let destination: Point;
    const homing = bot.balloon === 1 && bot.ammo > 0 && bot.level >= 1;
    const chaseBasic =
      (this.useBasic || intent.action === 'chase_with_basic_missile') && bot.balloon === 1 && bot.ammo > 0;
    if (escape) {
      destination = escape.destination;
      this.goal = this.departure
        ? dropping
          ? 'Dropping away after firing'
          : escape.kind === 'ramp'
            ? 'Changing floors after firing'
            : escape.kind === 'corner'
              ? 'Turning away after firing'
              : 'Leaving after firing'
        : dropping
          ? 'Dropping off a ledge to evade'
          : escape.kind === 'ramp'
            ? 'Changing floors to evade'
            : 'Taking a tight corner to evade';
    } else if ((homing || chaseBasic) && target && !this.redDrop) {
      this.red = undefined;
      this.reverse = false;
      const flank =
        dials?.afterShot === 'flank' && targeting(bot, [target]).selected === null
          ? flankPoint(bot, target, graph)
          : undefined;
      this.goal = `${flank ? 'Flanking' : evasion?.target ? 'Counter-attacking' : 'Chasing'} ${character(target.character)}`;
      destination = flank ?? (dials ? chasePoint(bot, target, graph, dials.leadFrames) : target);
    } else {
      const second = bot.balloon === 1 && bot.ammo > 0;
      if (!dials && !second && intent.red === 'contest_red' && newIntent) {
        const contest = tacticalOptions(s, graph, this.slot, this.botSlots).contest;
        if (contest && contest.object !== this.red?.object) {
          this.red = contest;
          this.redAt = frame;
          this.follower.reset();
          this.route = [];
        }
      }
      const needsRed = !this.red || frame - this.redAt > TUNING.redTimeoutFrames;
      if (
        dials?.redRace &&
        !second &&
        !this.redDrop &&
        (needsRed || (frame >= this.nextContestFrame && distance(bot, this.red!) > 195))
      ) {
        this.nextContestFrame = frame + 40;
        const { best, entries } = raceRed(
          bot,
          s,
          graph,
          dials.redRace,
          dials.maxSpeed,
          dials.route,
          opening,
          dials.afterShot === 'rearm' ? undefined : this.lastVictim,
        );
        const current = entries.find((entry) => entry.red.object === this.red?.object);
        if (best && (needsRed || (current?.late && current.score > best.score + 18))) {
          this.red = best.red;
          this.contesting = false;
          this.redAt = frame;
          this.follower.reset();
          if (best.drop) {
            this.redDrop = { route: best.drop, until: frame + 220 };
            dropping = true;
          }
        }
      }
      const stagingAhead = this.forwardRed !== undefined && this.red?.object === this.forwardRed;
      this.goal = second
        ? stagingAhead
          ? 'Stacking a second red ahead'
          : 'Second pass on the red'
        : this.contesting && this.red
          ? 'Contesting a red balloon'
          : 'Going for a red balloon';
      if (!this.red || frame - this.redAt > TUNING.redTimeoutFrames) {
        if (dials) {
          const choice = chooseRed(bot, s, graph, dials, this.lastVictim);
          this.red = choice.red;
          this.contesting = choice.contesting;
          this.nextContestFrame = frame + 40;
          if (choice.contesting) this.goal = 'Contesting a red balloon';
        } else {
          const candidates = s.balloons
            .filter((b) => b.type === 1)
            .sort((a, b) => redTravelCost(bot, a, graph) - redTravelCost(bot, b, graph));
          const quiet = [...candidates].sort(
            (a, b) =>
              s.racers.filter(
                (r) =>
                  r.object !== bot.object &&
                  r.health > 0 &&
                  distance(r, a) < TUNING.near &&
                  r.elevation === nodeFor(a, graph).elevation,
              ).length -
                s.racers.filter(
                  (r) =>
                    r.object !== bot.object &&
                    r.health > 0 &&
                    distance(r, b) < TUNING.near &&
                    r.elevation === nodeFor(b, graph).elevation,
                ).length || redTravelCost(bot, a, graph) - redTravelCost(bot, b, graph),
          );
          this.red =
            intent.red === 'contest_red' && tacticalOptions(s, graph, this.slot, this.botSlots).contest
              ? tacticalOptions(s, graph, this.slot, this.botSlots).contest
              : intent.red === 'quieter_red'
                ? quiet[0]
                : candidates[intent.red === 'next_closest_red' ? Math.min(1, candidates.length - 1) : 0];
        }
        this.redAt = frame;
      }
      this.red = s.balloons.find((b) => b.object === this.red?.object) ?? this.red;
      destination = this.redDrop?.route.exit ?? this.red ?? nodeFor(bot, graph);
      if (this.redDrop) this.goal = 'Dropping to a red balloon';
      const reversePass = second ? dials?.reversePass : undefined;
      const backoff = reversePass?.distance ?? TUNING.reverseDistance;
      const unavailable = (this.red?.timer ?? 0) > (reversePass?.respawnLead ?? 0);
      if (
        !defensive &&
        !this.redDrop &&
        !this.useBasic &&
        this.red &&
        ((second && this.reverse) || (unavailable && distance(bot, this.red) < TUNING.pickupExit))
      ) {
        // Back out on the approach side. A radial test stops too soon after
        // overshooting: the red is then behind us and a slow U-turn follows.
        const along = (bot.x - this.red.x) * this.pickupDirection.x + (bot.z - this.red.z) * this.pickupDirection.z;
        if (along > -backoff || unavailable) {
          pad.held.B = source;
          pad.stickY = along > -backoff ? -1 : 0;
          const back = {
            x: this.red.x - this.pickupDirection.x * backoff,
            z: this.red.z - this.pickupDirection.z * backoff,
          };
          const error = angle(
            Math.atan2(back.x - bot.x, -(back.z - bot.z)) + (bot.heading * Math.PI) / 32768 - Math.PI,
          );
          pad.stickX = pad.stickY ? Math.max(-0.5, Math.min(0.5, -error * TUNING.headingGain)) : 0;
          if (dials && this.fireUntil >= 0) pad.held.Z = source;
          this.route = [];
          return pad;
        }
        this.follower.reset();
        this.reverse = false;
      }
    }
    if (!dials && intent.action === 'use_pickup_on_way' && bot.ammo === 0) {
      const path = this.path(bot, destination, graph),
        next = graph.nodes.find((n) => n.id === path[0]) ?? destination;
      const dx = next.x - bot.x,
        dz = next.z - bot.z,
        length = Math.hypot(dx, dz);
      const onWay = s.balloons
        .filter(
          (b) =>
            b.type !== 1 &&
            b.timer === 0 &&
            nodeFor(b, graph).elevation === bot.elevation &&
            distance(bot, b) < TUNING.onWayRange,
        )
        .filter((b) => {
          const ahead = ((b.x - bot.x) * dx + (b.z - bot.z) * dz) / Math.max(1, length);
          return (
            ahead > 0 &&
            ahead < length &&
            Math.abs((b.x - bot.x) * dz - (b.z - bot.z) * dx) / Math.max(1, length) < TUNING.onWayWidth
          );
        })
        .sort((a, b) => distance(bot, a) - distance(bot, b))[0];
      if (onWay) destination = onWay;
    }
    if (!dials && defensive && tactics) {
      const pickup = tacticalPickup(s, graph, this.slot, intent.action, this.botSlots);
      const needPickup = pickup && (bot.ammo === 0 || bot.balloon !== pickup.type);
      destination = needPickup ? pickup : (tactics.escape ?? destination);
      this.goal = needPickup
        ? pickup.type === 3
          ? 'Going for a yellow shield'
          : 'Collecting green for escape'
        : 'Escaping through turning links';
      this.reverse = false;
      this.red = undefined;
    }
    // The verified ledge line has no ramp edge. Commit to its landing lane.
    this.route = dropping ? [] : this.path(bot, destination, graph);
    let node = graph.nodes.find((n) => n.id === this.route[0]);
    if (node && (dials || (this.botSlots && this.botSlots.length > 1))) {
      const remaining3d = Math.hypot(bot.x - node.x, bot.y - node.y, bot.z - node.z);
      if (node.id !== this.waypoint || remaining3d < this.waypointBest - 40) {
        this.waypoint = node.id;
        this.waypointBest = remaining3d;
        this.waypointProgressAt = frame;
      } else if (frame - this.waypointProgressAt > 240) {
        // A kart can circle directly above a lower waypoint after missing a ramp.
        // Moving is not progress: rebuild from the kart's actual floor.
        this.follower.reset();
        this.route = this.path(bot, destination, graph);
        node = graph.nodes.find((n) => n.id === this.route[0]);
        this.waypoint = undefined;
        this.waypointBest = Infinity;
        this.waypointProgressAt = frame;
        this.reflex = 'Replanned a waypoint that was not getting closer';
      }
    } else this.waypoint = undefined;
    const point = routePoint(bot, destination, node, this.route.length);
    const next = graph.nodes.find((n) => n.id === this.route[1]);
    const steering = dials && node === point && next ? linePoint(bot, node, next, dials.lookAhead) : point;
    const turn = steerToward(bot, steering, dropping ? 1.1 : dials?.headingGain, dropping ? 1 : dials?.steerLimit);
    pad.stickX = turn.steer;
    pad.held.A = source;
    const speed = Math.max(0, -bot.forwardVelocity);
    const outgoing = next ?? destination;
    const corner = Math.abs(
      angle(
        Math.atan2(outgoing.x - point.x, -(outgoing.z - point.z)) - Math.atan2(point.x - bot.x, -(point.z - bot.z)),
      ),
    );
    const ramp = node && node.elevation !== bot.elevation;
    const remaining = distance(bot, point);
    // CPU challenge AI previews the outgoing edge and turns at ~4, rather than
    // reaching the node at full speed then orbiting it. B alone decelerates;
    // A+B keeps a low-speed turn moving. R tightens the human kart's steering.
    const tight = Math.abs(turn.error) > TUNING.slowTurn;
    const brakeDistance = dials?.brakeDistance ?? TUNING.brakingDistance;
    const turnSpeed = dials?.turnSpeed ?? TUNING.turnSpeed;
    const takingSecondRed = this.forwardRed !== undefined && this.red?.object === this.forwardRed;
    const pickupBraking = takingSecondRed ? 265 : brakeDistance;
    const approachingCorner = (corner > TUNING.slowTurn || ramp) && remaining < (next ? brakeDistance : pickupBraking);
    const finalApproach = !escape && point === destination && this.red && remaining < pickupBraking;
    const alignedRedSpeed = dials?.alignedRedSpeed && Math.abs(turn.error) < 0.23 ? dials.alignedRedSpeed : undefined;
    const approachDivisor = alignedRedSpeed ? 22 : takingSecondRed ? 45 : TUNING.approachDivisor;
    const desiredSpeed = dropping
      ? Math.abs(turn.error) > 0.48
        ? 5.2
        : 11
      : finalApproach
        ? Math.max(TUNING.minSpeed, Math.min(alignedRedSpeed ?? turnSpeed, remaining / approachDivisor))
        : tight || approachingCorner
          ? turnSpeed
          : (dials?.maxSpeed ?? TUNING.maxSpeed);
    if (speed > desiredSpeed + (dropping ? 0 : 0.3)) {
      delete pad.held.A;
      pad.held.B = 'reflex';
    } else if (!dropping && tight && speed > TUNING.minSpeed) pad.held.B = 'reflex';
    const handbrakeAt = dropping ? 0.85 : escape?.kind === 'corner' ? 0.35 : (dials?.handbrakeAt ?? TUNING.tightTurn);
    if (Math.abs(turn.error) > handbrakeAt && speed > (dropping ? 1.2 : 1)) pad.held.R = 'reflex';
    const acquisition = targeting(bot, s.racers);
    const scripted = this.scriptedFire?.attack(bot, s.racers, frame, homing || chaseBasic, acquisition);
    const lock = s.racers.find((r) => r.object === acquisition.selected);
    const usable =
      bot.ammo > 0 &&
      ((bot.balloon === 1 && lock && distance(bot, lock) < TUNING.firingRange) ||
        (bot.balloon !== 1 && (intent.action !== 'lay_escape_mine' || defensive)));
    // Z releases the current item, even if a pickup replaced the missile.
    // A held trigger stays down through an accidental pickup. Leave enough
    // clearance for the controller-to-physics delay before a red release.
    const pickupRisk = this.avoid.some(
      (b) =>
        b.timer <= 16 &&
        Math.hypot(bot.x - b.x, bot.y - b.y, bot.z - b.z) < 55 + 7 * Math.max(11, Math.abs(bot.forwardVelocity)),
    );
    const releaseSafe = scripted
      ? !escape && !pickupRisk && bot.balloon === 1 && scripted.release
      : this.releaseGate.ready(bot, s.racers, frame, acquisition) || (!homing && usable);
    const pressFire = scripted
      ? !escape && !pickupRisk && scripted.press
      : usable && intent.fire && (homing || chaseBasic || bot.balloon !== 1);
    if (intent.action === 'fire_at_target' && usable) {
      delete pad.held.A;
      pad.held.B = source;
    }
    if (this.fireUntil >= 0) {
      if (frame < this.fireUntil || !releaseSafe) pad.held.Z = source;
      else {
        this.fireUntil = -1;
        this.fireCooldown = frame + TUNING.fireCooldownFrames;
        this.aimUntil = frame + TUNING.shotInputFrames;
        if (dials?.afterShot) this.release = { frame, victim: bot.heldTarget || lock?.object || target?.object || 0 };
      }
      if (!escape && (!dials || bot.balloon === 1))
        this.goal =
          bot.balloon === 3
            ? 'Raising a shield'
            : bot.balloon === 2
              ? 'Mining the escape route'
              : `Firing at ${character(lock?.character ?? target?.character ?? 0)}`;
    } else if (pressFire && frame > this.fireCooldown) {
      this.fireUntil = frame + TUNING.fireHoldFrames;
      this.fireCooldown = frame + TUNING.fireCooldownFrames;
      pad.held.Z = source;
      if (!escape && (!dials || bot.balloon === 1))
        this.goal =
          bot.balloon === 3
            ? 'Raising a shield'
            : bot.balloon === 2
              ? 'Mining the escape route'
              : `Firing at ${character(lock?.character ?? target?.character ?? 0)}`;
    }
    if (!this.lastCheckpoint || distance(bot, this.lastCheckpoint) > TUNING.progressDistance) {
      this.lastCheckpoint = { x: bot.x, y: bot.y, z: bot.z };
      this.progressAt = frame;
    }
    this.slow = Math.abs(bot.forwardVelocity) < TUNING.stuckSpeed ? this.slow + 1 : 0;
    if (
      (this.slow > TUNING.stuckFrames || frame - this.progressAt > TUNING.progressFrames) &&
      frame > this.recoveryUntil
    ) {
      this.recoveryUntil = frame + TUNING.recoveryFrames;
      this.follower.reset();
      this.slow = 0;
      this.progressAt = frame;
      this.lastCheckpoint = { x: bot.x, y: bot.y, z: bot.z };
      this.reflex = 'Reversing away from an obstacle';
    }
    if (frame < this.recoveryUntil) {
      pad.held = { B: 'reflex' };
      if (this.fireUntil >= 0) pad.held.Z = source;
      pad.stickY = -1;
      pad.stickX = -Math.sign(turn.error || 1);
      pad.stickSource = 'reflex';
    }
    if (
      !escape &&
      (!scripted || bot.balloon === 1) &&
      (frame <= this.aimUntil || (this.fireUntil >= 0 && releaseSafe))
    ) {
      pad.stickX = 0;
      delete pad.held.R;
      delete pad.held.A;
      pad.held.B = 'reflex';
    }
    return pad;
  }
  private path(bot: Racer, destination: Point, graph: Graph): number[] {
    return this.follower.update(bot, destination, graph, this.avoid);
  }
}
