import type { BattleSample } from './battle-sample.ts';
import { redExposure } from './hit-and-run.ts';
import { ICICLE_LEDGE_DROPS, ledgeApproach, type LedgeDrop } from './ledges.ts';
import type { Balloon, Graph, Racer } from './memory.ts';
import {
  distance,
  nodeFor,
  pickupPenalty,
  redTravelCost,
  routePoint,
  RouteFollower,
  steerToward,
  type RouteCosts,
} from './navigation.ts';

export interface RedRaceDial {
  giveUp: number;
  drops?: true;
  anticipate?: true;
}
interface Arrival {
  frames: number;
  drop?: LedgeDrop;
}
const RESPAWN_AFTER_POP = 65;

function routeArrival(kart: Racer, red: Balloon, graph: Graph, fast: number, route?: RouteCosts): number {
  const current = Math.max(0, -kart.forwardVelocity);
  const speed = Math.min(fast, fast * 0.63 + current * 0.22);
  return redTravelCost(kart, { ...red, timer: 0 }, graph, route, 145) / speed;
}

export function arrival(
  kart: Racer,
  red: Balloon,
  graph: Graph,
  speed: number,
  drops: boolean,
  route?: RouteCosts,
): Arrival {
  let best: Arrival = { frames: routeArrival(kart, red, graph, speed, route) };
  if (!drops) return best;
  const floor = nodeFor(red, graph).elevation;
  for (const drop of ICICLE_LEDGE_DROPS) {
    if (floor !== drop.landing.elevation) continue;
    const approach = ledgeApproach(kart, graph, drop);
    if (approach === undefined) continue;
    const landed = { ...kart, ...drop.landing, heading: kart.rotation };
    const frames = approach * 1.65 + routeArrival(landed, red, graph, speed, route);
    if (frames < best.frames) best = { frames, drop };
  }
  return best;
}

export function openingGreens(bot: Racer, balloons: readonly Balloon[]) {
  return balloons.filter(
    (b) =>
      b.type === 2 &&
      Math.abs(bot.y - b.y) < 75 &&
      distance(bot, b) < 1500 &&
      Math.abs(steerToward(bot, b).error) < 0.32,
  );
}

export function raceRed(
  bot: Racer,
  state: BattleSample,
  graph: Graph,
  dial: RedRaceDial,
  speed: number,
  route: RouteCosts,
  opening: boolean,
  victim: number | undefined,
) {
  const rivals = state.racers.filter((r) => r.object !== bot.object && r.health > 0);
  const reds = state.balloons.filter((b) => b.type === 1);
  const greens = opening && dial.anticipate ? openingGreens(bot, state.balloons) : [];
  const estimates = rivals.map((rival) => {
    const arrivalTimes = reds.map((red) => Math.max(red.timer / 2, arrival(rival, red, graph, 10.5, true).frames));
    const quickest = Math.min(...arrivalTimes);
    const hunting = rival.balloon === 1 && rival.ammo > 0 && rival.level > 0;
    // A rival can turn toward any red. It is more likely to keep its best
    // line, or finish its attack first if it already has a homing missile.
    return arrivalTimes.map(
      (frames) => frames + (dial.anticipate ? (frames > quickest + 16 ? 36 : 0) + (hunting ? 55 : 0) : 0),
    );
  });
  const entries = reds.map((red, index) => {
    const our = arrival(bot, red, graph, speed, !!dial.drops, route);
    const ready = red.timer / 2;
    const reach = Math.max(ready, our.frames);
    const other = Math.min(...estimates.map((times) => times[index]!));
    const losesFirst = reach > other + dial.giveUp;
    const nextOpen = other + RESPAWN_AFTER_POP;
    const readyBuffer = opening && dial.anticipate ? 34 : 12;
    const late = losesFirst && our.frames < nextOpen - readyBuffer;
    const frames = losesFirst ? Math.max(reach, nextOpen) : reach;
    let green = false;
    if (greens.length && !our.drop) {
      const firstHop = new RouteFollower(route).update(bot, red, graph);
      const first = routePoint(
        bot,
        red,
        graph.nodes.find((node) => node.id === firstHop[0]),
        firstHop.length,
      );
      green = pickupPenalty(bot, first, greens) > 0;
    }
    const exposure =
      victim === undefined ? 0 : redExposure(bot, red, state.racers, graph, victim, !!dial.drops) / speed;
    return { red, ...our, late, score: frames + exposure + (green ? 180 : 0) + (late ? 55 : 0), green };
  });
  const lanes = entries.filter((entry) => !entry.green);
  const contenders = (lanes.length ? lanes : entries).filter((entry) => !entry.late);
  const best = (contenders.length ? contenders : lanes.length ? lanes : entries).sort((a, b) => a.score - b.score)[0];
  return { best, entries };
}
