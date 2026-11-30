import type { Point } from '../memory.ts';
import type { Player } from './memory.ts';
import type { Opponent, Perception } from './perception.ts';
import { angle, bearing, distance, floorHeight, midpoint, tileFor } from './navigation.ts';
import type { Mesh, Tile } from './navigation.ts';
import { cachedRoute, facingError, routeCrossings } from './pursuit.ts';
import type { Crossing } from './pursuit.ts';

export const canPush = (rival: Opponent): boolean => rival.unarmed || rival.empty || rival.reloading;
export const motionBearing = (rival: Opponent) => Math.atan2(rival.velocity.x, -rival.velocity.z);
const atEye = (point: Point): Point => ({ ...point, y: point.y + 130 });

export interface Ambush {
  at: Point;
  stand: Point;
  tile: number;
  fromRoom: number;
}

/** Find a reachable opening on the route coming toward us. Hold on our side,
 * off the threshold, and aim at the opening itself. */
export function ambushOpportunity(p: Player, rival: Opponent, mesh: Mesh): Ambush | null {
  if (rival.dead || rival.speed < 1) return null;
  const here = tileFor(mesh, p, p.tile);
  const route = cachedRoute(mesh, rival.tile, here.id);
  const opening = routeCrossings(mesh, route)[0];
  if (!opening || distance(rival, opening.at) > 1250) return null;
  const aligned = Math.abs(angle(motionBearing(rival) - bearing(rival, opening.at)));
  if (aligned > 0.85) return null;
  const landing = mesh.byId.get(opening.toTile)!;
  const path = route.slice(route.indexOf(landing.id));
  const stand =
    path
      .map((id) => mesh.byId.get(id)!)
      .find((t) => t.room === landing.room && distance(t, opening.at) >= 210 && distance(t, opening.at) <= 500) ??
    landing;
  const approach = cachedRoute(mesh, here.id, stand.id);
  if (!approach.length || approach.some((id) => mesh.byId.get(id)!.room === opening.from)) return null;
  return {
    at: atEye(opening.at),
    stand: { x: stand.x, y: floorHeight(stand, stand), z: stand.z },
    tile: stand.id,
    fromRoom: opening.from,
  };
}

export interface Flank {
  stand: Tile;
  entry: Crossing | null;
}
const entries = new WeakMap<Mesh, Map<number, Crossing[]>>();
function entriesTo(mesh: Mesh, room: number): Crossing[] {
  let cached = entries.get(mesh);
  if (!cached) entries.set(mesh, (cached = new Map()));
  let incoming = cached.get(room);
  if (!incoming) {
    incoming = mesh.tiles.flatMap((from) =>
      from.edges.flatMap((e) => {
        const to = mesh.byId.get(e.to)!;
        return from.room !== room && to.room === room ? routeCrossings(mesh, [from.id, to.id]) : [];
      }),
    );
    cached.set(room, incoming);
  }
  return incoming;
}
const routeTravel = (mesh: Mesh, path: number[]) =>
  path.slice(1).reduce((sum, id, i) => sum + distance(mesh.byId.get(path[i]!)!, mesh.byId.get(id)!), 0);

/** Pick a side/rear entry approached from cover. In the same room, look for a
 * reachable lateral position that is outside the opponent's current sight. */
export function flankOpportunity(p: Player, rival: Opponent, view: Perception): Flank | null {
  const mesh = view.sight.mesh;
  const here = tileFor(mesh, p, p.tile);
  const side = (at: Point) => facingError(rival, at) >= Math.PI / 2.25;
  if (here.room === rival.room) {
    const stand = mesh.tiles
      .filter(
        (t) =>
          t.room === rival.room &&
          side(t) &&
          distance(t, rival) >= 220 &&
          distance(t, rival) < 1000 &&
          t.id !== here.id &&
          !view.opponentSees(atEye(t), t.room),
      )
      .sort((a, b) => distance(p, a) - distance(p, b))
      .find((t) => cachedRoute(mesh, here.id, t.id).length > 0);
    return stand ? { stand, entry: null } : null;
  }

  const directEntry = routeCrossings(mesh, cachedRoute(mesh, here.id, rival.tile)).find((e) => e.to === rival.room);
  let best: Flank | null = null;
  let bestTravel = Infinity;
  for (const entry of entriesTo(mesh, rival.room)) {
    if (!side(entry.at) || (entry.from === directEntry?.from && entry.to === directEntry.to)) continue;
    const stand = mesh.byId.get(entry.fromTile)!;
    if (view.opponentSees(atEye(stand), stand.room) || view.opponentSees(atEye(entry.at), entry.to)) continue;
    const walk = cachedRoute(mesh, here.id, stand.id);
    if (!walk.length || walk.some((id) => mesh.byId.get(id)!.room === rival.room)) continue;
    // Check the final approach to the opening as well as the stand itself.
    const exposed = walk.slice(-3).some((id) => {
      const tile = mesh.byId.get(id)!;
      return view.opponentSees(atEye(tile), tile.room);
    });
    if (exposed) continue;
    const travel = routeTravel(mesh, walk) + distance(entry.at, rival) * 0.35;
    if (travel < bestTravel) {
      best = { stand, entry };
      bestTravel = travel;
    }
  }
  return best;
}

export function flankEntryTarget(mesh: Mesh, entry: Crossing): Point {
  const next = mesh.byId.get(entry.toTile)!;
  return midpoint(entry.at, next);
}
