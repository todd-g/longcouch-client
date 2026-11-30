import type { Point } from '../memory.ts';
import { angle, distance, heading, nodeFor } from './navigation.ts';
import type { BattleSample } from './battle-sample.ts';
import { ICICLE_LEDGE_DROPS, ledgeApproach, onLanding, type LedgeDrop } from './ledges.ts';
import type { Graph, Node, Racer } from './memory.ts';
import { targeting } from './targeting.ts';

type Kart = BattleSample['racers'][number];
export interface EvasionDial {
  range: number;
  impactFrames: number;
  tactic: 'corner' | 'ramp-or-corner' | 'fastest';
  drops?: 'closer-than-ramp' | 'mix';
  counterattack?: true;
  closeLock?: true;
  trackIncoming?: true;
  preferFloor?: { ramp: number; drop?: number };
}
interface Threat {
  from: Point;
  heading: number;
  owner: number;
  fired: boolean;
}
interface GraphEscape {
  destination: Node;
  kind: 'corner' | 'ramp';
  frames: number;
}
interface DropEscape {
  destination: Point;
  kind: 'drop';
  frames: number;
  ledge: LedgeDrop;
}
export type Escape = GraphEscape | DropEscape;

const bearing = (from: Point, to: Point) => Math.atan2(to.x - from.x, -(to.z - from.z));
const behind = (bot: Racer, from: Point) => Math.abs(angle(bearing(bot, from) - heading(bot))) > 1.9;
const lockAngle = (threat: Threat, target: Point) => Math.abs(angle(bearing(threat.from, target) - threat.heading));

function lockingBehind(bot: Kart, rival: Kart, dial: EvasionDial): boolean {
  return (
    rival.object !== bot.object &&
    rival.health > 0 &&
    rival.ammo > 0 &&
    rival.balloon === 1 &&
    (!dial.closeLock || (rival.level > 0 && rival.heldTarget === bot.object)) &&
    behind(bot, rival) &&
    distance(bot, rival) <= dial.range &&
    targeting(rival, [bot]).selected === bot.object
  );
}

/** Only a closing homing projectile or an armed kart with a real same-floor cone can start evasion. */
export function evasionThreat(bot: Kart, state: BattleSample, dial: EvasionDial): Threat | undefined {
  let incoming: { threat: Threat; impact: number } | undefined;
  for (const shot of state.weapons) {
    if (shot.id !== 0 || shot.owner === bot.object || !shot.velocity || Math.abs(shot.y - bot.y) > 110) continue;
    if (dial.closeLock && shot.target !== bot.object && state.racers.some((r) => r.object === shot.target)) continue;
    const tracked = dial.trackIncoming && shot.target === bot.object;
    const dx = shot.x - bot.x;
    const dz = shot.z - bot.z;
    const range = Math.hypot(dx, dz);
    if (range > (tracked ? 1200 : 900)) continue;
    const vx = shot.velocity.x - bot.velocity.x;
    const vz = shot.velocity.z - bot.velocity.z;
    const speedSquared = vx * vx + vz * vz;
    if (speedSquared < 36) continue;
    const straightImpact = -(dx * vx + dz * vz) / speedSquared;
    // A missile closing on its own lock can still curve into the kart.
    const impact = tracked ? Math.max(1, (range - 75) / Math.sqrt(speedSquared)) : straightImpact;
    if (straightImpact <= 0 || impact > (tracked ? 48 : dial.impactFrames)) continue;
    if (!tracked && Math.hypot(dx + vx * impact, dz + vz * impact) > 115) continue;
    if (!incoming || impact < incoming.impact) {
      const from = tracked ? shot : (state.racers.find((r) => r.object === shot.owner) ?? shot);
      incoming = {
        threat: { from, heading: Math.atan2(shot.velocity.x, -shot.velocity.z), owner: shot.owner, fired: true },
        impact,
      };
    }
  }
  if (incoming) return incoming.threat;

  const chaser = state.racers
    .filter((r) => lockingBehind(bot, r, dial))
    .sort((a, b) => distance(bot, a) - distance(bot, b))[0];
  return chaser ? { from: chaser, heading: heading(chaser), owner: chaser.object, fired: false } : undefined;
}

/** Evaluate local graph links and eligible one-way ledge departures. */
export function escapeOptions(
  bot: Racer,
  graph: Graph,
  threat: Threat,
  dial: EvasionDial,
  ledges = ICICLE_LEDGE_DROPS,
) {
  const anchor = nodeFor(bot, graph, bot.elevation);
  const join = distance(bot, anchor) > 80;
  const start = join ? anchor : bot;
  const initial = join ? bearing(bot, anchor) : heading(bot);
  const queue = [
    {
      node: anchor,
      point: start,
      yaw: initial,
      length: join ? distance(bot, anchor) : 0,
      turning: 0,
      path: [anchor.id],
    },
  ];
  const corners: (GraphEscape & { outside: boolean; angle: number })[] = [];
  const ramps: GraphEscape[] = [];
  for (const step of queue) {
    for (const next of graph.nodes) {
      if (!step.node.neighbours.includes(next.id) || step.path.includes(next.id)) continue;
      const yaw = bearing(step.point, next);
      const turn = Math.abs(angle(yaw - step.yaw));
      if (step.path.length === 1 && turn > 2.25) continue;
      const length = step.length + Math.hypot(next.x - step.point.x, next.y - step.point.y, next.z - step.point.z);
      if (length > 2000) continue;
      const turning = step.turning + turn;
      const frames = length / 10 + turning * 9;
      if (next.elevation !== bot.elevation) {
        if (dial.tactic !== 'corner') ramps.push({ destination: next, kind: 'ramp', frames });
        continue;
      }
      const escapeAngle = lockAngle(threat, next);
      if (Math.max(step.turning, turn) >= 0.62 && escapeAngle > Math.PI / 5)
        corners.push({
          destination: next,
          kind: 'corner',
          frames,
          outside: escapeAngle > Math.PI / 4,
          angle: escapeAngle,
        });
      if (step.path.length < 3)
        queue.push({ node: next, point: next, yaw, length, turning, path: [...step.path, next.id] });
    }
  }
  const corner = corners.sort(
    (a, b) => Number(b.outside) - Number(a.outside) || a.frames - b.frames || b.angle - a.angle,
  )[0];
  const ramp = ramps.sort((a, b) => a.frames - b.frames)[0];
  const drops: DropEscape[] = [];
  if (dial.drops) {
    for (const ledge of ledges) {
      if (ledge.expert && !dial.preferFloor?.drop) continue;
      const frames = ledgeApproach(bot, graph, ledge);
      if (frames !== undefined) drops.push({ destination: ledge.exit, kind: 'drop', frames, ledge });
    }
  }
  const drop = drops.sort((a, b) => a.frames - b.frames)[0];
  return { corner, ramp, drop };
}

export function escapeRoute(
  bot: Racer,
  graph: Graph,
  threat: Threat,
  dial: EvasionDial,
  lastKind?: Escape['kind'],
): Escape | undefined {
  const { corner, ramp, drop } = escapeOptions(bot, graph, threat, dial);
  const floor = dial.preferFloor;
  if (floor) {
    const cornerCost = corner?.outside ? corner.frames : Infinity;
    const nearRamp =
      ramp && ramp.frames <= Math.min(floor.ramp, cornerCost + 24, (drop?.frames ?? Infinity) + 24) ? ramp : undefined;
    if (drop && floor.drop && drop.frames <= Math.min(floor.drop, cornerCost + 28, (nearRamp?.frames ?? Infinity) + 28))
      return drop;
    if (nearRamp) return nearRamp;
  }
  if (dial.tactic === 'fastest') {
    const options = [corner?.outside ? corner : undefined, ramp, drop]
      .filter((route) => route !== undefined)
      .sort((a, b) => a.frames - b.frames);
    const best = options[0];
    if (!best) return corner;
    if (dial.drops === 'mix' && drop && distance(bot, threat.from) < 390 && drop.frames <= best.frames + 28)
      return drop;
    if (dial.drops === 'mix')
      return options.find((route) => route.kind !== lastKind && route.frames <= best.frames + 16) ?? best;
    return best;
  }
  if (drop && (!ramp || drop.frames < ramp.frames) && (!corner?.outside || drop.frames <= corner.frames + 8))
    return drop;
  if (ramp && (!corner?.outside || ramp.frames <= corner.frames + 12)) return ramp;
  return corner;
}

export class Evasion {
  private escape:
    | (Escape & {
        owner: number;
        floor: number;
        until: number;
        fired: boolean;
        start: number;
        trigger: 'missile' | 'cone';
        lastThreat: number;
      })
    | undefined;
  private lastKind: Escape['kind'] | undefined;
  private counter: { owner: number; until: number } | undefined;
  private next = 0;

  get active() {
    return this.escape;
  }

  step(bot: Kart, state: BattleSample, graph: Graph, dial: EvasionDial, frame: number) {
    if (this.escape) {
      const { owner, floor, until, destination } = this.escape;
      const chaser = state.racers.find((r) => r.object === owner && r.health > 0);
      const overshot = chaser && !behind(bot, chaser) && Math.abs(angle(bearing(bot, chaser) - heading(bot))) < 1;
      const fired = state.weapons.some(
        (shot) => shot.id === 0 && shot.owner === owner && (!dial.closeLock || shot.target === bot.object),
      );
      this.escape.fired ||= fired;
      if (dial.closeLock && ((chaser && lockingBehind(bot, chaser, dial)) || fired)) this.escape.lastThreat = frame;
      const escaped =
        this.escape.kind === 'drop'
          ? onLanding(bot, this.escape.ledge)
          : this.escape.kind === 'ramp' && dial.preferFloor
            ? bot.elevation !== floor
            : bot.elevation !== floor ||
              distance(bot, destination) < 90 ||
              overshot ||
              (dial.closeLock && frame - this.escape.lastThreat >= 12);
      if (escaped || frame >= until) {
        if (dial.counterattack && chaser && (this.escape.fired || overshot))
          this.counter = { owner, until: frame + 105 };
        this.escape = undefined;
        this.next = frame + 36;
      }
    }
    if (!this.escape && frame >= this.next && !this.counter) {
      const threat = evasionThreat(bot, state, dial);
      const route = threat && escapeRoute(bot, graph, threat, dial, this.lastKind);
      if (threat && route) {
        this.lastKind = route.kind;
        this.escape = {
          ...route,
          owner: threat.owner,
          floor: bot.elevation,
          start: frame,
          trigger: threat.fired ? 'missile' : 'cone',
          lastThreat: frame,
          until:
            frame +
            (route.kind === 'drop'
              ? Math.ceil(route.frames) + 80
              : Math.max(32, Math.min(175, Math.ceil(route.frames * 1.45)))),
          fired: threat.fired,
        };
      }
      this.next = frame + 12;
    }
    if (this.counter && frame >= this.counter.until) this.counter = undefined;
    const target = this.counter && state.racers.find((r) => r.object === this.counter?.owner && r.health > 0);
    if (!target) this.counter = undefined;
    return { escape: this.escape, target };
  }
}
