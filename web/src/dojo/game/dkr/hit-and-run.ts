import type { Point } from '../memory.ts';
import type { BattleSample } from './battle-sample.ts';
import { escapeOptions, type Escape, type EvasionDial } from './evasion.ts';
import { onLanding } from './ledges.ts';
import type { Balloon, Graph, Racer } from './memory.ts';
import {
  angle,
  distance,
  heading,
  nodeFor,
  routePoint,
  RouteFollower,
  steerToward,
  type RouteCosts,
} from './navigation.ts';

type Kart = BattleSample['racers'][number];

export function insideCone(viewer: Racer, kart: Point) {
  const bearing = Math.atan2(kart.x - viewer.x, viewer.z - kart.z);
  return Math.abs(angle(bearing - heading(viewer))) <= Math.PI / 4;
}

interface RunRoute {
  kind: 'run';
  destination: Point;
  frames: number;
}

/** An exit that already goes safely toward a red saves a separate trip. */
export function exitsTowardRed(
  bot: Kart,
  victim: Kart,
  red: Balloon,
  graph: Graph,
  costs: RouteCosts,
  avoid: Balloon[],
) {
  const path = new RouteFollower(costs).update(bot, red, graph, avoid);
  const first = routePoint(
    bot,
    red,
    graph.nodes.find((node) => node.id === path[0]),
    path.length,
  );
  const gap = distance(bot, victim);
  const nextGap = distance(first, victim);
  const redGap = distance(red, victim);
  const leavesReach =
    nodeFor(red, graph).elevation !== victim.elevation || redGap >= 750 || (redGap >= 425 && !insideCone(victim, red));
  return leavesReach && (nextGap >= gap + 100 || (nextGap >= 330 && !insideCone(victim, first)));
}

export interface Departure {
  route: Escape | RunRoute;
  start: number;
  until: number;
}

/** Use a clear outgoing lane when none of the deliberate breaks is close. */
function openLane(bot: Kart, victim: Kart, graph: Graph): RunRoute | undefined {
  const anchor = nodeFor(bot, graph, bot.elevation);
  const initialGap = distance(bot, victim);
  const candidates = graph.nodes.flatMap((node) => {
    if (!anchor.neighbours.includes(node.id) || node.elevation !== bot.elevation) return [];
    const drive = distance(bot, node);
    const turn = Math.abs(steerToward(bot, node).error);
    const gap = distance(victim, node);
    if (drive < 180 || turn > 2.4 || gap < initialGap + 110) return [];
    const frames = drive / 10 + turn * 14;
    const exposure = Math.max(0, 850 - gap) / 10 + (insideCone(victim, node) ? 38 : 0);
    return [{ node, frames, cost: frames + exposure }];
  });
  const best = candidates.sort((a, b) => a.cost - b.cost)[0];
  return best && { kind: 'run', destination: best.node, frames: best.frames };
}

export function startDeparture(
  bot: Kart,
  victim: Kart,
  graph: Graph,
  dial: EvasionDial,
  expert: boolean,
  frame: number,
): Departure | undefined {
  if (bot.elevation !== victim.elevation || distance(bot, victim) > 1050) return;
  const { drop, ramp, corner } = escapeOptions(
    bot,
    graph,
    { from: victim, heading: heading(victim), owner: victim.object, fired: false },
    dial,
  );
  const turn = corner?.outside && corner.frames <= 110 ? corner : undefined;
  const climb = ramp && ramp.frames <= (expert ? 150 : 112) ? ramp : undefined;
  const route =
    expert && drop && drop.frames <= 120
      ? drop
      : climb && (!turn || climb.frames <= turn.frames + (expert ? 36 : 18))
        ? climb
        : (turn ?? openLane(bot, victim, graph));
  return route && { route, start: frame, until: frame + Math.min(210, Math.ceil(route.frames * 2.2) + 45) };
}

export function departed(bot: Kart, victim: Kart | undefined, departure: Departure, frame: number) {
  const { route, start, until } = departure;
  if (frame >= until) return true;
  if (route.kind === 'drop') return onLanding(bot, route.ledge);
  if (route.kind === 'ramp')
    return bot.elevation === route.destination.elevation && distance(bot, route.destination) < 135;
  return (
    distance(bot, route.destination) < 95 ||
    (frame - start >= 65 &&
      (!victim ||
        victim.health <= 0 ||
        distance(bot, victim) > 800 ||
        bot.elevation !== victim.elevation ||
        (distance(bot, victim) > 560 && !insideCone(victim, bot))))
  );
}

export function redExposure(
  bot: Racer,
  red: Balloon,
  rivals: readonly Racer[],
  graph: Graph,
  victim: number,
  expert: boolean,
) {
  const floor = nodeFor(red, graph).elevation;
  return rivals.reduce((penalty, rival) => {
    if (rival.object === bot.object || rival.health <= 0 || rival.elevation !== floor) return penalty;
    const range = distance(red, rival);
    if (rival.object === victim) return penalty + Math.max(0, 1100 - range) * (insideCone(rival, red) ? 2 : 1.1);
    return penalty + Math.max(0, 680 - range) * (expert ? 0.95 : 0.45);
  }, 0);
}

/** Take a nearby side link before closing head-on if there is time to go around. */
export function flankPoint(bot: Kart, victim: Kart, graph: Graph): Point | undefined {
  const range = distance(bot, victim);
  if (bot.elevation !== victim.elevation || range < 470 || range > 1300 || !insideCone(victim, bot)) return;
  const from = nodeFor(bot, graph, bot.elevation);
  return graph.nodes
    .filter(
      (n) =>
        from.neighbours.includes(n.id) &&
        n.elevation === bot.elevation &&
        distance(bot, n) < 650 &&
        distance(n, victim) < range + 200 &&
        !insideCone(victim, n),
    )
    .sort(
      (a, b) =>
        distance(bot, a) +
        Math.abs(steerToward(bot, a).error) * 130 -
        distance(bot, b) -
        Math.abs(steerToward(bot, b).error) * 130,
    )[0];
}
