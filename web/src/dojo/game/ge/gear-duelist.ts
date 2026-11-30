import type { Point } from '../memory.ts';
import type { PadFrame } from '../../types.ts';
import type { Player } from './memory.ts';
import type { Opponent, Perception } from './perception.ts';
import { distance, floorHeight, midpoint, tileFor } from './navigation.ts';
import { cachedRoute } from './pursuit.ts';

export type StancePoint = Point & { tile: number };
export interface PeekPositions {
  cover: StancePoint;
  exposed: StancePoint;
}

/** Style 1.1 aims with R. While aimed, C-down requests a squat and releasing
 * the down input while still aimed stands again. Read the voluntary stance
 * before sending the chord so ordinary turning and strafing can resume. */
export function setCrouch(p: Player, pad: PadFrame, crouch: boolean): void {
  if (p.dead || p.controlStyle !== 0 || p.crouch === undefined || p.crouch === (crouch ? 0 : 2)) return;
  if (pad.held.A || pad.held.B) return;
  pad.held.R = 'reflex';
  delete pad.held.CU;
  delete pad.held.CD;
  if (crouch) pad.held.CD = 'reflex';
  pad.stickX = 0;
  pad.stickY = 0;
}

export function nearbyCover(p: Player, rival: Opponent, view: Perception): StancePoint | null {
  const mesh = view.sight.mesh;
  const here = tileFor(mesh, p, p.tile);
  const ourFloor = floorHeight(here, p);
  const threshold = distance(p, rival) - 60;
  const candidates = mesh.tiles
    .filter(
      (t) =>
        t.id !== here.id &&
        distance(t, p) <= 700 &&
        distance(t, rival) >= threshold &&
        Math.abs(floorHeight(t, t) - ourFloor) < 100,
    )
    .sort((a, b) => distance(a, p) - distance(b, p))
    .slice(0, 16);
  let cover: StancePoint | null = null;
  for (const t of candidates) {
    const route = cachedRoute(mesh, here.id, t.id);
    if (!route.length || route.length > 7 || route.slice(1).includes(rival.tile)) continue;
    const point = { x: t.x, y: floorHeight(t, t), z: t.z, tile: t.id };
    if (view.clearFrom({ ...point, y: point.y + 140 }, t.room, rival)) continue;
    if (t.edges.some((edge) => mesh.byId.get(edge.to)?.room !== t.room)) return point;
    cover ??= point;
  }
  return cover;
}

/** Use an upcoming corner only if the map rays actually distinguish cover from exposure. */
export function peekPositions(
  p: Player,
  rival: Opponent,
  view: Perception,
  route: readonly number[],
): PeekPositions | null {
  const mesh = view.sight.mesh;
  const floor = floorHeight(tileFor(mesh, p, p.tile), p);
  for (let i = 0; i < Math.min(route.length - 1, 3); i++) {
    const from = mesh.byId.get(route[i]!)!;
    const to = mesh.byId.get(route[i + 1]!)!;
    const edge = from.edges.find((edge) => edge.to === to.id)!;
    if (distance(p, edge.mid) > 380 || Math.abs(edge.mid.y - floor) > 90) continue;
    const step = midpoint(edge.mid, to);
    const exposed = { ...step, y: floorHeight(to, step), tile: to.id };
    if (!view.clearFrom({ ...exposed, y: exposed.y + 140 }, to.room, rival)) continue;
    for (const hide of [midpoint(edge.mid, from), from]) {
      const cover = { x: hide.x, y: floorHeight(from, hide), z: hide.z, tile: from.id };
      if (distance(cover, exposed) >= 55 && !view.clearFrom({ ...cover, y: cover.y + 140 }, from.room, rival))
        return { cover, exposed };
    }
  }
  return null;
}
