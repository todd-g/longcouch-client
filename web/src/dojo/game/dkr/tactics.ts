import type { Graph, Balloon } from './memory.ts';
import type { BattleSample } from './probe.ts';
import { distance, heading, angle, nodeFor, redTravelCost, shortestPath, nearestOpponent } from './navigation.ts';

const cache = new WeakMap<BattleSample, Map<number, ReturnType<typeof calculate>>>();
export function tacticalOptions(s: BattleSample, graph: Graph, slot: number, botSlots?: readonly number[]) {
  let entries = cache.get(s);
  if (!entries) {
    entries = new Map();
    cache.set(s, entries);
  }
  let result = entries.get(slot);
  if (!result) {
    result = calculate(s, graph, slot, botSlots);
    entries.set(slot, result);
  }
  return result;
}
function calculate(s: BattleSample, graph: Graph, slot: number, botSlots?: readonly number[]) {
  const bot = s.racers.find((r) => r.racerIndex === slot)!;
  const living = s.racers.filter((r) => r.object !== bot.object && r.health > 0);
  const rival = living.find((r) => (botSlots ? botSlots.includes(r.racerIndex) : r.playerIndex >= 0));
  const nearest = nearestOpponent(bot, living);
  const weakest = [...living].sort((a, b) => a.health - b.health || distance(bot, a) - distance(bot, b))[0];
  const engaged = [...living]
    .filter((r) =>
      living.some(
        (other) =>
          other.object !== r.object &&
          (other.heldTarget === r.object ||
            r.heldTarget === other.object ||
            (distance(r, other) < 600 && r.elevation === other.elevation)),
      ),
    )
    .sort((a, b) => a.health - b.health || distance(bot, a) - distance(bot, b))[0];
  const behind = rival
    ? Math.abs(angle(Math.atan2(rival.x - bot.x, -(rival.z - bot.z)) - heading(bot))) > Math.PI * 0.6
    : false;
  const otherBot = s.racers.find(
    (r) => r.object !== bot.object && (botSlots ? botSlots.includes(r.racerIndex) : r.playerIndex >= 0),
  );
  const incoming = s.weapons.some(
    (w) =>
      w.id === 0 &&
      w.owner === otherBot?.object &&
      w.target === bot.object &&
      Math.abs(w.y - bot.y) < 150 &&
      Math.abs(angle(Math.atan2(w.x - bot.x, -(w.z - bot.z)) - heading(bot))) > Math.PI * 0.6,
  );
  const threatened =
    incoming ||
    (!!rival &&
      rival.balloon === 1 &&
      rival.ammo > 0 &&
      rival.level > 0 &&
      behind &&
      rival.elevation === bot.elevation);
  const rank = (type: number) =>
    s.balloons
      .filter((b) => b.type === type)
      .sort((a, b) => redTravelCost(bot, a, graph) - redTravelCost(bot, b, graph));
  const reds = rank(1);
  const approaching = living.flatMap((r) => {
    const red = reds
      .filter(
        (b) =>
          b.timer < 45 &&
          distance(r, b) < 1400 &&
          Math.cos(angle(Math.atan2(b.x - r.x, -(b.z - r.z)) - heading(r))) > 0.7,
      )
      .sort((a, b) => distance(r, a) - distance(r, b))[0];
    return red ? [{ racer: r, red }] : [];
  });
  const contest = reds.find((b) =>
    approaching.some(
      ({ racer, red }) =>
        red.object === b.object && redTravelCost(bot, b, graph) < redTravelCost(racer, b, graph) * 0.85,
    ),
  );
  // Topology only: prefer an escape link away from the pursuer with a turn in it.
  // This is not a measured collision/line-of-sight test.
  const start = nodeFor(bot, graph, bot.elevation);
  const escapeNode = rival
    ? [...graph.nodes]
        .filter((n) => n.id !== start.id && n.elevation === bot.elevation)
        .map((n) => ({ n, path: shortestPath(graph, start.id, n.id) }))
        .filter(({ path }) => path.length >= 2 && path.length <= 4)
        .sort(
          (a, b) =>
            distance(b.n, rival) -
            distance(bot, b.n) * 0.4 -
            b.n.neighbours.length * 80 -
            (distance(a.n, rival) - distance(bot, a.n) * 0.4 - a.n.neighbours.length * 80),
        )[0]?.n
    : undefined;
  return {
    bot,
    rival,
    nearest,
    weakest,
    engaged,
    threatened,
    behind,
    reds,
    contest,
    shield: rank(3)[0],
    mine: rank(2)[0],
    escape: escapeNode,
  };
}
export function tacticalTarget(
  s: BattleSample,
  _graph: Graph,
  slot: number,
  choice: string,
  botSlots?: readonly number[],
): BattleSample['racers'][number] | undefined {
  const bot = s.racers.find((r) => r.racerIndex === slot)!;
  const living = s.racers.filter((r) => r.object !== bot.object && r.health > 0);
  const nearest = nearestOpponent(bot, living);
  if (choice === 'other_bot')
    return living.find((r) => (botSlots ? botSlots.includes(r.racerIndex) : r.playerIndex >= 0)) ?? nearest;
  if (choice === 'weakest_kart')
    return [...living].sort((a, b) => a.health - b.health || distance(bot, a) - distance(bot, b))[0];
  if (choice === 'engaged_kart')
    return (
      [...living]
        .filter((r) =>
          living.some(
            (o) =>
              o.object !== r.object &&
              (o.heldTarget === r.object ||
                r.heldTarget === o.object ||
                (distance(r, o) < 600 && r.elevation === o.elevation)),
          ),
        )
        .sort((a, b) => a.health - b.health || distance(bot, a) - distance(bot, b))[0] ?? nearest
    );
  return nearest;
}
export function tacticalPickup(
  s: BattleSample,
  graph: Graph,
  slot: number,
  action: string,
  botSlots?: readonly number[],
): Balloon | undefined {
  const o = tacticalOptions(s, graph, slot, botSlots);
  return action === 'seek_shield' ? o.shield : action === 'lay_escape_mine' ? o.mine : undefined;
}
