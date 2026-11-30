import type { Level } from '../../../couchbots/levels.ts';
import type { Point } from '../memory.ts';
import type { Balloon, Graph, Node, Racer } from './memory.ts';
import {
  angle,
  distance,
  nearestOpponent,
  nodeFor,
  redTravelCost,
  pickupPenalty,
  steerToward,
  type RouteCosts,
} from './navigation.ts';
import type { BattleSample } from './battle-sample.ts';
import type { EvasionDial } from './evasion.ts';
import { ReleaseGate, targeting, type TargetRacer } from './targeting.ts';
import { redExposure } from './hit-and-run.ts';
import type { RedRaceDial } from './red-race.ts';

interface LevelDials {
  maxSpeed: number;
  turnSpeed: number;
  headingGain: number;
  steerLimit: number;
  handbrakeAt: number;
  brakeDistance: number;
  route: RouteCosts;
  lookAhead: number;
  basicEvery: number;
  secondRedFrames: number;
  redTurnCost?: number;
  reversePass?: { distance: number; respawnLead: number };
  alignedRedSpeed?: number;
  shotDelay: number;
  shotCone: number;
  shotRange: number;
  aimFrames: number;
  aimMargin: number;
  leadFrames: number;
  evasion: EvasionDial | null;
  contestRed: boolean;
  timeRespawns: boolean;
  afterShot?: 'rearm' | 'turn' | 'flank';
  redRace?: RedRaceDial;
}

export const DKR_LEVELS: Record<Level, LevelDials> = {
  easy: {
    maxSpeed: 7.6,
    turnSpeed: 3.4,
    headingGain: 1.2,
    steerLimit: 0.92,
    handbrakeAt: Infinity,
    brakeDistance: 520,
    route: { intersection: 1.22, ramp: 1.45 },
    lookAhead: 0,
    basicEvery: 1,
    secondRedFrames: 0,
    shotDelay: 19,
    shotCone: 69,
    shotRange: 1250,
    aimFrames: 0,
    aimMargin: 0,
    leadFrames: 0,
    evasion: null,
    contestRed: false,
    timeRespawns: false,
  },
  medium: {
    maxSpeed: 9.4,
    turnSpeed: 4,
    headingGain: 1.5,
    steerLimit: 1,
    handbrakeAt: 0.9,
    brakeDistance: 490,
    route: { intersection: 1.06, ramp: 1 },
    lookAhead: 0,
    basicEvery: 0,
    secondRedFrames: 0,
    shotDelay: 0,
    shotCone: 45,
    shotRange: 2150,
    aimFrames: 0,
    aimMargin: 0,
    leadFrames: 0,
    evasion: { range: 410, impactFrames: 11, tactic: 'corner' },
    contestRed: false,
    timeRespawns: false,
    afterShot: 'rearm',
    redRace: { giveUp: 22 },
  },
  hard: {
    maxSpeed: 11,
    turnSpeed: 4.8,
    headingGain: 1.65,
    steerLimit: 1,
    handbrakeAt: 0.61,
    brakeDistance: 470,
    route: { intersection: 1, ramp: 1 },
    lookAhead: 0,
    basicEvery: 0,
    secondRedFrames: 0,
    reversePass: { distance: 70, respawnLead: 14 },
    shotDelay: 0,
    shotCone: 45,
    shotRange: 2350,
    aimFrames: 5,
    aimMargin: 1,
    leadFrames: 10,
    evasion: {
      range: 480,
      impactFrames: 24,
      tactic: 'ramp-or-corner',
      closeLock: true,
      preferFloor: { ramp: 175 },
    },
    contestRed: false,
    timeRespawns: false,
    afterShot: 'turn',
    redRace: { giveUp: 3, anticipate: true },
  },
  unfair: {
    maxSpeed: 12,
    turnSpeed: 5,
    headingGain: 1.8,
    steerLimit: 1,
    handbrakeAt: 0.54,
    brakeDistance: 465,
    route: { intersection: 1, ramp: 1 },
    lookAhead: 110,
    basicEvery: 0,
    secondRedFrames: 78,
    redTurnCost: 145,
    reversePass: { distance: 62, respawnLead: 24 },
    alignedRedSpeed: 8,
    shotDelay: 0,
    shotCone: 45,
    shotRange: 2350,
    aimFrames: 7,
    aimMargin: 3,
    leadFrames: 15,
    evasion: {
      range: 520,
      impactFrames: 30,
      tactic: 'fastest',
      drops: 'mix',
      counterattack: true,
      closeLock: true,
      trackIncoming: true,
      preferFloor: { ramp: 175, drop: 105 },
    },
    contestRed: true,
    timeRespawns: true,
    afterShot: 'flank',
    redRace: { giveUp: 3, drops: true, anticipate: true },
  },
};

export type BattleKart = BattleSample['racers'][number];

export function battleTarget(bot: BattleKart, racers: BattleKart[]): BattleKart | undefined {
  return (
    nearestOpponent(
      bot,
      racers.filter((r) => r.elevation === bot.elevation),
    ) ?? nearestOpponent(bot, racers)
  );
}

export function basicMissile(
  dials: LevelDials,
  pickup: number,
  bot: TargetRacer,
  target: TargetRacer | undefined,
): boolean {
  if (dials.basicEvery === 1) return true;
  if (!dials.basicEvery || pickup % dials.basicEvery || !target || distance(bot, target) > 700) return false;
  return targeting(bot, [target]).candidates.some((c) => c.eligible && c.angleDegrees < 24);
}

/** Keep driving through an open junction red if it beats backing up for a respawn. */
export function secondRedAhead(
  bot: Racer,
  used: Balloon | undefined,
  state: BattleSample,
  graph: Graph,
  dials: LevelDials,
) {
  if (!used || !dials.secondRedFrames || bot.forwardVelocity > -1) return undefined;
  const junction = nodeFor(used, graph);
  const avoid = state.balloons.filter((b) => b.type === 2 || b.type === 3);
  const speed = Math.max(7, Math.min(-bot.forwardVelocity, dials.maxSpeed));
  const accelerating = Math.max(0, 7 + bot.forwardVelocity) * 3;
  let best: Balloon | undefined;
  let bestFrames = dials.secondRedFrames;
  for (const red of state.balloons) {
    if (red.type !== 1 || red.object === used.object || nodeFor(red, graph).id !== junction.id) continue;
    const turn = Math.abs(steerToward(bot, red).error);
    if (turn > 0.65 || pickupPenalty(bot, red, avoid)) continue;
    const frames = distance(bot, red) / speed + accelerating + turn * 14;
    if (frames >= bestFrames || (dials.timeRespawns ? red.timer / 2 > frames : red.timer !== 0)) continue;
    best = red;
    bestFrames = frames;
  }
  return best;
}

export function chasePoint(bot: Racer, target: Racer, graph: Graph, frames: number): Point {
  if (!frames || target.elevation !== bot.elevation) return target;
  const shift = Math.min(frames, 115 / (Math.hypot(target.velocity.x, target.velocity.z) || 1));
  const lead = { x: target.x + target.velocity.x * shift, y: target.y, z: target.z + target.velocity.z * shift };
  const from = nodeFor(target, graph);
  const to = nodeFor(lead, graph);
  return from.elevation === to.elevation && (from.id === to.id || from.neighbours.includes(to.id)) ? lead : target;
}

/** Look into the next link only when both links stay on this floor and turn gently. */
export function linePoint(bot: Racer, corner: Node, next: Node, lookAhead: number): Point {
  const remaining = distance(bot, corner);
  if (!lookAhead || remaining >= lookAhead || bot.elevation !== corner.elevation || next.elevation !== corner.elevation)
    return corner;
  const dx = next.x - corner.x;
  const dz = next.z - corner.z;
  const length = Math.hypot(dx, dz);
  const approach = Math.atan2(corner.x - bot.x, -(corner.z - bot.z));
  if (!length || Math.cos(angle(Math.atan2(dx, -dz) - approach)) < 0.78) return corner;
  const ahead = Math.min(length * 0.25, (lookAhead - remaining) * 0.55);
  return { x: corner.x + (dx / length) * ahead, y: corner.y, z: corner.z + (dz / length) * ahead };
}

const livingOpponent = (bot: Racer, r: Racer) => r.object !== bot.object && r.health > 0;
const readyRedCost = (bot: Racer, red: Balloon, graph: Graph, route?: RouteCosts, turnCost?: number) =>
  redTravelCost(bot, { ...red, timer: 0 }, graph, route, turnCost);

export function chooseRed(bot: Racer, state: BattleSample, graph: Graph, dials: LevelDials, lastVictim?: number) {
  const reds = state.balloons
    .filter((b) => b.type === 1)
    .map((red) => {
      const travel = readyRedCost(
        bot,
        red,
        graph,
        dials.route,
        dials.redTurnCost ?? (lastVictim === undefined ? 0 : 110),
      );
      // The balloon shrinks when picked up, then grows as its 90-unit timer
      // falls by two per tick. Time only the portion that exceeds our trip.
      const wait = dials.timeRespawns
        ? Math.max(0, red.timer / 2 - travel / dials.maxSpeed) * dials.maxSpeed
        : red.timer
          ? 320
          : 0;
      const exposure =
        lastVictim !== undefined && dials.afterShot !== 'rearm'
          ? redExposure(bot, red, state.racers, graph, lastVictim, dials.afterShot === 'flank')
          : 0;
      return { red, cost: travel + wait + exposure };
    })
    .sort((a, b) => a.cost - b.cost);
  const closest = reds[0];
  if (!closest || !dials.contestRed || lastVictim !== undefined) return { red: closest?.red, contesting: false };
  const rivals = state.racers.filter((r) => livingOpponent(bot, r) && Math.hypot(r.velocity.x, r.velocity.z) > 2);
  const approaching = rivals.flatMap((rival) => {
    const choice = reds
      .filter(({ red }) => {
        const range = distance(rival, red);
        if (range < 45 || range > 1500 || Math.abs(rival.y - red.y) > 95) return false;
        const closing = ((red.x - rival.x) * rival.velocity.x + (red.z - rival.z) * rival.velocity.z) / range;
        return closing > 2 && closing / Math.hypot(rival.velocity.x, rival.velocity.z) > 0.7;
      })
      .sort((a, b) => distance(rival, a.red) - distance(rival, b.red))[0];
    return choice ? [{ rival, red: choice.red }] : [];
  });
  const contest = reds.find(
    ({ red, cost }) =>
      cost <= closest.cost + 340 &&
      approaching.some(({ rival, red: aimed }) => red === aimed && cost + 95 < readyRedCost(rival, red, graph)),
  );
  return { red: (contest ?? closest).red, contesting: !!contest };
}

export class ScriptedFire {
  private openingSince: number | undefined;
  private readonly gate: ReleaseGate;
  private readonly dials: LevelDials;
  constructor(dials: LevelDials) {
    this.dials = dials;
    this.gate = new ReleaseGate({ history: dials.aimFrames, margin: dials.aimMargin, range: dials.shotRange });
  }
  attack(bot: BattleKart, racers: BattleKart[], frame: number, armed: boolean, aim = targeting(bot, racers)) {
    const open =
      armed &&
      aim.candidates.some(
        (c) =>
          c.distance < this.dials.shotRange &&
          c.angleDegrees < this.dials.shotCone &&
          c.elevation === bot.elevation &&
          c.forward > 0 &&
          racers.some((r) => r.object === c.object && r.health > 0 && !r.finished) &&
          (this.dials.shotCone > 45 || c.object === aim.selected),
      );
    if (!open) this.openingSince = undefined;
    else this.openingSince ??= frame;
    const settled = this.dials.aimFrames > 0 ? this.gate.ready(bot, racers, frame, aim) : open;
    return {
      press: open && frame - this.openingSince! >= this.dials.shotDelay,
      release: this.dials.shotDelay > 0 ? armed : open && settled,
    };
  }
}
