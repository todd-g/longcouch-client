import type { Point } from '../memory.ts';
import type { GeMemory } from './memory.ts';
import { RAM } from './memory.ts';
export const SCALE = 0.47142857;
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
export interface Edge {
  to: number;
  a: Point;
  b: Point;
  mid: Point;
}
export interface Tile extends Point {
  id: number;
  room: number;
  flags: number;
  points: Point[];
  edges: Edge[];
}
export interface Mesh {
  tiles: Tile[];
  byId: Map<number, Tile>;
  /** Door positions from the opening frame: static layout, never door state. Undefined = unknown, treat any stall as a possible door. */
  doors?: Point[];
}
export function decodeMesh(m: Pick<GeMemory, 'u32' | 'u16' | 's16' | 'u8'>): Mesh {
  const base = m.u32(RAM.stan),
    first = m.u32(RAM.first),
    last = m.u32(RAM.last);
  if (base < 0x80000000 || first < base || last < first || last > 0x80800000) throw Error('Floor mesh not ready');
  const tiles: Tile[] = [];
  for (let p = first; p <= last;) {
    const n = m.u16(p + 6) >>> 12;
    if (n < 3 || n > 15 || tiles.length > 4096) throw Error('Invalid floor tile');
    const points = Array.from({ length: n }, (_, i) => ({
      x: m.s16(p + 8 + i * 8) / SCALE,
      y: m.s16(p + 10 + i * 8) / SCALE,
      z: m.s16(p + 12 + i * 8) / SCALE,
    }));
    const center = points.reduce((a, b) => ({ x: a.x + b.x / n, y: a.y + b.y / n, z: a.z + b.z / n }), {
      x: 0,
      y: 0,
      z: 0,
    });
    const edges = points.flatMap((a, i) => {
      const link = m.u16(p + 14 + i * 8),
        b = points[(i + 1) % n]!;
      return link ? [{ to: base + link * 8, a, b, mid: midpoint(a, b) }] : [];
    });
    tiles.push({ id: p, room: m.u8(p + 3), flags: m.u8(p + 4) >>> 4, ...center, points, edges });
    p += 8 + n * 8;
  }
  const byId = new Map(tiles.map((t) => [t.id, t]));
  if (tiles.some((t) => t.edges.some((e) => !byId.has(e.to)))) throw Error('Unresolved floor link');
  return { tiles, byId };
}
export function contains(tile: Tile, p: Pick<Point, 'x' | 'z'>, margin = 0): boolean {
  let sign = 0;
  for (let i = 0; i < tile.points.length; i++) {
    const a = tile.points[i]!,
      b = tile.points[(i + 1) % tile.points.length]!;
    const cross = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
    if (Math.abs(cross) < 0.01) continue;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
    if (margin && !tile.edges.some((e) => e.a === a) && Math.abs(cross) / Math.hypot(b.x - a.x, b.z - a.z) < margin)
      return false;
  }
  return true;
}
export function tileFor(mesh: Mesh, p: Point, hint?: number): Tile {
  const known = hint ? mesh.byId.get(hint) : undefined;
  if (known && contains(known, p)) return known;
  return [...mesh.tiles].sort((a, b) => {
    const cost = (t: Tile) => (contains(t, p) ? 0 : Math.hypot(t.x - p.x, t.z - p.z)) + Math.abs(t.y - p.y) * 2;
    return cost(a) - cost(b);
  })[0]!;
}
/** Height of the STAN floor under XZ; player prop/eye Y includes body height. */
export function floorHeight(tile: Tile, point: Pick<Point, 'x' | 'z'>): number {
  const a = tile.points[0]!;
  for (let i = 1; i < tile.points.length - 1; i++) {
    const b = tile.points[i]!,
      c = tile.points[i + 1]!;
    const det = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
    if (Math.abs(det) < 0.001) continue;
    const u = ((point.x - a.x) * (c.z - a.z) - (c.x - a.x) * (point.z - a.z)) / det;
    const v = ((b.x - a.x) * (point.z - a.z) - (point.x - a.x) * (b.z - a.z)) / det;
    return a.y + u * (b.y - a.y) + v * (c.y - a.y);
  }
  return tile.y;
}
export const floorAt = (mesh: Mesh, point: Point, hint?: number): number =>
  floorHeight(tileFor(mesh, point, hint), point);
export function reachedFloor(mesh: Mesh, own: Point, target: Point, radius: number, hint?: number): boolean {
  return Math.hypot(own.x - target.x, own.z - target.z) < radius && Math.abs(floorAt(mesh, own, hint) - target.y) < 75;
}
/** A* edge costs go through the shared portal midpoint, including height on stairs.
 * `blocked` skips edges a navigator recently failed to get through (its own experience). */
export function astar(
  mesh: Mesh,
  start: number,
  goal: number,
  blocked?: (from: number, to: number) => boolean,
): number[] {
  if (!mesh.byId.has(start) || !mesh.byId.has(goal)) return [];
  const open = new Set([start]),
    prev = new Map<number, number>(),
    g = new Map([[start, 0]]);
  const target = mesh.byId.get(goal)!;
  while (open.size) {
    const id = [...open].sort(
      (a, b) => g.get(a)! + distance(mesh.byId.get(a)!, target) - (g.get(b)! + distance(mesh.byId.get(b)!, target)),
    )[0]!;
    if (id === goal) {
      const out = [id];
      while (prev.has(out[0]!)) out.unshift(prev.get(out[0]!)!);
      return out;
    }
    open.delete(id);
    const tile = mesh.byId.get(id)!;
    for (const e of tile.edges) {
      if (blocked?.(id, e.to)) continue;
      const next = mesh.byId.get(e.to)!;
      const cost = g.get(id)! + distance(tile, e.mid) + distance(e.mid, next);
      if (cost < (g.get(e.to) ?? Infinity)) {
        prev.set(e.to, id);
        g.set(e.to, cost);
        open.add(e.to);
      }
    }
  }
  return [];
}
export function waypoints(mesh: Mesh, route: number[], destination: Point): Point[] {
  const result: Point[] = [];
  for (let i = 0; i < route.length - 1; i++) {
    const tile = mesh.byId.get(route[i]!)!,
      next = mesh.byId.get(route[i + 1]!)!;
    const e = tile.edges.find((e) => e.to === next.id)!;
    // Cross in the middle of the opening, then settle inside the next polygon.
    result.push(e.mid, midpoint(e.mid, next));
  }
  result.push(destination);
  return result;
}
export const angle = (n: number) => Math.atan2(Math.sin(n), Math.cos(n));
export const bearing = (a: Point, b: Point) => Math.atan2(b.x - a.x, -(b.z - a.z));
