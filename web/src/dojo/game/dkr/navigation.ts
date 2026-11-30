import { TUNING } from './tuning.ts';
import type { Point } from '../memory.ts';
import type { Balloon, Graph, Node, Racer } from './memory.ts';

export const level = (elevation: number): number => (elevation === 3 ? 2 : Math.max(0, Math.min(2, elevation)));
export const distance = (a: Pick<Point, 'x' | 'z'>, b: Pick<Point, 'x' | 'z'>): number =>
  Math.hypot(a.x - b.x, a.z - b.z);
export const angle = (radians: number): number => Math.atan2(Math.sin(radians), Math.cos(radians));
/** Core body yaw increases leftwards; contract headings increase clockwise. */
export const heading = (r: Racer): number => angle((-r.rotation * Math.PI) / 32768);
export function nodeFor(p: Point, graph: Graph, elevation?: number): Node {
  const nodes = elevation === undefined ? graph.nodes : graph.nodes.filter((n) => n.elevation === elevation);
  return (nodes.length ? nodes : graph.nodes).reduce((a, b) =>
    Math.hypot(a.x - p.x, a.y - p.y, a.z - p.z) < Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z) ? a : b,
  );
}
export interface RouteCosts {
  intersection: number;
  ramp: number;
}
const DEFAULT_ROUTE_COSTS: RouteCosts = { intersection: TUNING.coverPenalty, ramp: 1 };

/** A small route penalty keeps a close alternative ahead of a non-red pickup. */
export function pickupPenalty(from: Point, to: Point, avoid: readonly Point[]): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const squared = dx * dx + dy * dy + dz * dz;
  return avoid.reduce((penalty, pickup) => {
    if (!squared) return penalty;
    const t = Math.max(
      0,
      Math.min(1, ((pickup.x - from.x) * dx + (pickup.y - from.y) * dy + (pickup.z - from.z) * dz) / squared),
    );
    return (
      penalty +
      (Math.hypot(pickup.x - from.x - dx * t, pickup.y - from.y - dy * t, pickup.z - from.z - dz * t) < 70 ? 140 : 0)
    );
  }, 0);
}

/** Only verified graph links may cross floors. A small intersection penalty breaks close ties. */
export function shortestPath(
  graph: Graph,
  from: number,
  to: number,
  weights = DEFAULT_ROUTE_COSTS,
  avoid: readonly Point[] = [],
): number[] {
  const costs = new Map<number, number>([[from, 0]]),
    previous = new Map<number, number>(),
    todo = new Set(graph.nodes.map((n) => n.id));
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  while (todo.size) {
    const id = [...todo].reduce((a, b) => ((costs.get(a) ?? Infinity) < (costs.get(b) ?? Infinity) ? a : b));
    if (!Number.isFinite(costs.get(id) ?? Infinity)) return [];
    if (id === to) {
      const path = [id];
      while (previous.has(path[0]!)) path.unshift(previous.get(path[0]!)!);
      return path;
    }
    todo.delete(id);
    const n = nodes.get(id)!;
    for (const [a, b] of graph.edges) {
      const j = a === id ? b : b === id ? a : -1;
      if (!todo.has(j)) continue;
      const next = nodes.get(j)!;
      const open = next.neighbours.length >= 4;
      const cost =
        costs.get(id)! +
        Math.hypot(n.x - next.x, n.y - next.y, n.z - next.z) *
          (open ? weights.intersection : 1) *
          (n.elevation === next.elevation ? 1 : weights.ramp) +
        pickupPenalty(n, next, avoid);
      if (cost < (costs.get(j) ?? Infinity)) {
        costs.set(j, cost);
        previous.set(j, id);
      }
    }
  }
  return [];
}
/** Match racer_ai_challenge: steer against travel yaw, not drift-offset body yaw. */
export function steerToward(r: Racer, point: Pick<Point, 'x' | 'z'>, gain: number = TUNING.headingGain, limit = 1) {
  const error = angle(Math.atan2(point.x - r.x, -(point.z - r.z)) - angle((-r.heading * Math.PI) / 32768));
  return { error, steer: Math.max(-limit, Math.min(limit, error * gain)) };
}
export function routePoint(bot: Racer, destination: Point, waypoint: Node | undefined, remaining: number): Point {
  if (
    !waypoint ||
    (remaining === 1 && waypoint.elevation === bot.elevation && distance(waypoint, destination) < TUNING.finalNodeReach)
  )
    return destination;
  return waypoint;
}

export function nearestOpponent<T extends Racer>(bot: Racer, racers: T[]): T | undefined {
  return racers
    .filter((r) => r.object !== bot.object && r.health > 0)
    .sort((a, b) => distance(bot, a) - distance(bot, b))[0];
}

function canSkipStart(bot: Racer, from: Node, next: Node): boolean {
  return (
    Math.hypot(bot.x - from.x, bot.y - from.y, bot.z - from.z) < TUNING.waypointRadius ||
    (from.elevation === next.elevation && distance(bot, next) < distance(from, next))
  );
}

/** Keep an edge once entered: reselecting the nearest node every frame turns back on ramps. */
export class RouteFollower {
  private route: number[] = [];
  private destination: number | null = null;
  private enteredFrom: Node | undefined;
  private readonly costs: RouteCosts;
  constructor(costs = DEFAULT_ROUTE_COSTS) {
    this.costs = costs;
  }
  reset(): void {
    this.route = [];
    this.destination = null;
    this.enteredFrom = undefined;
  }
  update(bot: Racer, destination: Point, graph: Graph, avoid: readonly Point[] = []): number[] {
    const to = nodeFor(destination, graph);
    let arrived = false;
    while (this.route.length) {
      const n = graph.nodes.find((n) => n.id === this.route[0])!;
      const from = this.enteredFrom;
      const dx = from ? n.x - from.x : 0,
        dz = from ? n.z - from.z : 0;
      const length = Math.hypot(dx, dz);
      const passed =
        length > 0 &&
        (bot.x - n.x) * dx + (bot.z - n.z) * dz > 0 &&
        Math.abs((bot.x - n.x) * dz - (bot.z - n.z) * dx) / length < TUNING.waypointRadius &&
        Math.abs(bot.y - n.y) < TUNING.waypointRadius &&
        distance(bot, n) < TUNING.brakingDistance;
      const atDestination =
        this.route.length === 1 &&
        n.id === to.id &&
        bot.elevation === n.elevation &&
        Math.hypot(bot.x - destination.x, bot.y - destination.y, bot.z - destination.z) < TUNING.waypointRadius;
      if (!passed && !atDestination && Math.hypot(bot.x - n.x, bot.y - n.y, bot.z - n.z) >= TUNING.waypointRadius)
        break;
      this.enteredFrom = n;
      this.route.shift();
      arrived = true;
    }
    if (this.destination === null || (this.destination !== to.id && (arrived || !this.route.length))) {
      const from = nodeFor(bot, graph, bot.elevation);
      this.destination = to.id;
      this.route = shortestPath(graph, from.id, to.id, this.costs, avoid);
      this.enteredFrom = from;
      if (this.route.length <= 1) this.route = [];
      else {
        const next = graph.nodes.find((n) => n.id === this.route[1])!;
        if (canSkipStart(bot, from, next)) this.route.shift();
      }
    }
    return [...this.route];
  }
}

export function redTravelCost(
  bot: Racer,
  red: Balloon,
  graph: Graph,
  weights = DEFAULT_ROUTE_COSTS,
  turnCost = 0,
): number {
  const from = nodeFor(bot, graph, bot.elevation);
  const path = shortestPath(graph, from.id, nodeFor(red, graph).id, weights);
  const respawnCost = red.timer * TUNING.respawnTravelCost;
  const turnPenalty = (point: Point) => (turnCost ? turnCost * Math.abs(steerToward(bot, point).error) : 0);
  if (path.length <= 1) return distance(bot, red) + respawnCost + turnPenalty(red);
  const end = graph.nodes.find((n) => n.id === path.at(-1))!;
  const before = graph.nodes.find((n) => n.id === path.at(-2))!;
  const finalShortcut =
    end.elevation === before.elevation && distance(end, red) < TUNING.finalNodeReach
      ? distance(before, red) - distance(before, end) - distance(red, end)
      : 0;
  let routeTurn = 0;
  if (turnCost) {
    const next = graph.nodes.find((n) => n.id === path[1])!;
    const entry = canSkipStart(bot, from, next) ? next : from;
    const aim =
      entry === end && end.elevation === bot.elevation && distance(end, red) < TUNING.finalNodeReach ? red : entry;
    routeTurn = turnPenalty(aim);
  }
  return (
    path.slice(1).reduce(
      (cost, id, i) =>
        cost +
        distance(
          graph.nodes.find((n) => n.id === path[i])!,
          graph.nodes.find((n) => n.id === id)!,
        ),
      0,
    ) +
    distance(bot, from) +
    distance(red, nodeFor(red, graph)) +
    finalShortcut +
    respawnCost +
    routeTurn
  );
}
