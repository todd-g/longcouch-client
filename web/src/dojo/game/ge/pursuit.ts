import type { Point } from '../memory.ts';
import type { Player } from './memory.ts';
import type { Opponent } from './perception.ts';
import { angle, astar, bearing, contains, distance, floorHeight, midpoint, tileFor } from './navigation.ts';
import type { Mesh } from './navigation.ts';
import { heading } from './controller.ts';

export const opponentChest = (other: Player): Point => ({ x: other.x, y: other.eye.y - 40, z: other.z });
export const facingError = (other: Player, point: Point) => Math.abs(angle(bearing(other, point) - heading(other)));
export const openToPush = (own: Player, other: Opponent) =>
  other.unarmed || other.empty || other.reloading || facingError(other, own) > Math.PI / 2;

/** Lead by 300 ms using measured movement. Follow linked floor polygons and stop at a wall,
 * so an opponent on a ramp never sends us onto a stacked, disconnected floor. */
export function leadOpponent(mesh: Mesh, other: Opponent, horizon = 18): Point & { tile: number } {
  let tile = mesh.byId.get(other.tile)!;
  let target = { x: other.x, y: other.floorY, z: other.z, tile: other.tile };
  for (let ticks = 6; ticks <= horizon && other.speed > 0.4; ticks += 6) {
    const point = { x: other.x + other.velocity.x * ticks, z: other.z + other.velocity.z * ticks };
    const next = contains(tile, point)
      ? tile
      : tile.edges.map((edge) => mesh.byId.get(edge.to)!).find((neighbour) => contains(neighbour, point));
    if (!next) break;
    target = { ...point, y: floorHeight(next, point), tile: next.id };
    tile = next;
  }
  return target;
}

/** Extend the last connected movement sample toward the next opening when a
 * straight projection stops at the corner of a tile. */
export function interceptOpponent(mesh: Mesh, other: Opponent): Point & { tile: number } {
  const ahead = leadOpponent(mesh, other, 65);
  if (other.speed < 2 || distance(other, ahead) > other.speed * 40) return ahead;
  const tile = mesh.byId.get(ahead.tile)!;
  const motion = Math.atan2(other.velocity.x, -other.velocity.z);
  const edge = tile.edges
    .map((e) => ({ edge: e, error: Math.abs(angle(bearing(ahead, e.mid) - motion)) }))
    .filter((e) => e.error < 1.1 && distance(ahead, e.edge.mid) < Math.max(175, other.speed * 45))
    .sort((a, b) => a.error - b.error)[0]?.edge;
  if (!edge) return ahead;
  const next = mesh.byId.get(edge.to)!;
  const point = midpoint(edge.mid, next);
  return { ...point, y: floorHeight(next, point), tile: next.id };
}

export interface Crossing {
  at: Point;
  approach: Point;
  from: number;
  to: number;
  fromTile: number;
  toTile: number;
  door: Point | undefined;
}
export function routeCrossings(mesh: Mesh, route: readonly number[]): Crossing[] {
  const crossings: Crossing[] = [];
  for (let i = 1; i < route.length; i++) {
    const from = mesh.byId.get(route[i - 1]!)!,
      to = mesh.byId.get(route[i]!)!,
      at = from.edges.find((e) => e.to === to.id)!.mid;
    if (from.room !== to.room) {
      const door = mesh.doors?.find(
        (d) => Math.hypot(at.x - d.x, at.z - d.z) < 185 && Math.abs(at.y + 165 - d.y) < 225,
      );
      crossings.push({
        at,
        approach: midpoint(at, from),
        from: from.room,
        to: to.room,
        fromTile: from.id,
        toTile: to.id,
        door,
      });
    }
  }
  return crossings;
}

const routes = new WeakMap<Mesh, Map<string, number[]>>();
export function cachedRoute(mesh: Mesh, from: number, to: number, avoid?: Crossing): number[] {
  let cache = routes.get(mesh);
  if (!cache) routes.set(mesh, (cache = new Map()));
  const avoided = !avoid
    ? ''
    : avoid.from === avoid.to
      ? `tile:${avoid.fromTile}>${avoid.toTile}`
      : `room:${avoid.from}>${avoid.to}`;
  const key = `${from}>${to}:${avoided}`;
  let route = cache.get(key);
  if (!route) {
    route = astar(mesh, from, to, avoid && ((a, b) => crossingBlocked(mesh, avoid, a, b)));
    cache.set(key, route);
  }
  return route;
}
export function crossingBlocked(mesh: Mesh, avoid: Crossing, a: number, b: number): boolean {
  if (avoid.from === avoid.to)
    return (a === avoid.fromTile && b === avoid.toTile) || (a === avoid.toTile && b === avoid.fromTile);
  const from = mesh.byId.get(a)!.room,
    to = mesh.byId.get(b)!.room;
  return (from === avoid.from && to === avoid.to) || (from === avoid.to && to === avoid.from);
}

/** A covered doorway is near the opponent, on their side of the route, and inside their
 * forward cone in both yaw and pitch. The bot holds on the approach side. */
function coveredDoor(p: Player, other: Opponent, crossing: Crossing | undefined): Crossing | undefined {
  if (openToPush(p, other)) return undefined;
  if (!crossing?.door || distance(crossing.at, p) > 460 || distance(crossing.at, other) > 900) return undefined;
  if (Math.abs(angle(bearing(crossing.at, p) - bearing(crossing.at, other))) < Math.PI / 2) return undefined;
  const angleHeight =
    (Math.atan2(crossing.at.y + 130 - other.eye.y, Math.hypot(crossing.at.x - other.x, crossing.at.z - other.z)) *
      180) /
    Math.PI;
  return facingError(other, crossing.at) < Math.PI / 5 && Math.abs(angleHeight - other.pitch) < 29
    ? crossing
    : undefined;
}

export function pursuit(
  p: Player,
  opponent: Opponent,
  mesh: Mesh,
  flank: boolean,
  priorFlank?: Crossing,
  intercept = false,
) {
  const target = intercept ? interceptOpponent(mesh, opponent) : leadOpponent(mesh, opponent);
  const here = tileFor(mesh, p, p.tile);
  const direct = cachedRoute(mesh, here.id, target.tile);
  const opening = routeCrossings(mesh, direct)[0];
  const defended = coveredDoor(p, opponent, opening);
  const avoid = defended ?? priorFlank ?? (flank ? opening : undefined);
  const alternate = avoid ? cachedRoute(mesh, here.id, target.tile, avoid) : [];
  const holdAt = opening?.approach ?? { x: p.x, y: floorHeight(here, p), z: p.z };
  return { target, direct, defended, avoid, alternate, holdAt };
}

export function reverseCrossing(mesh: Mesh, route: readonly number[], from: number, to: number): Crossing | null {
  if (route.length < 2) return null;
  const a = mesh.byId.get(route[0]!)!,
    b = mesh.byId.get(route[1]!)!;
  const edge = a.edges.find((e) => e.to === b.id)!;
  const avoid = {
    at: edge.mid,
    approach: midpoint(edge.mid, a),
    from: a.room,
    to: a.room,
    fromTile: a.id,
    toTile: b.id,
    door: undefined,
  };
  return cachedRoute(mesh, from, to, avoid).length ? avoid : null;
}
