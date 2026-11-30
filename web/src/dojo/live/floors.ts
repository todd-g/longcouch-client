/*
 * Temple's floors in 3D for the /dojo/live map, and the 3/4 view they're drawn
 * in. Pure geometry: no canvas here.
 *
 * From timeline version 3 every floor corner and every bot sample carries its
 * height. Older rounds have only each tile's height band, so each band sits at
 * one height (lower, middle, upper): on Temple's mesh that is 51 units off on
 * average, and the stairs show as steps between flat floors instead of ramps.
 */
import type { BotSample, LiveArena } from './timeline.ts';

/** x, y (up), z (south). */
export type P3 = [number, number, number];

/** Where Temple's three height bands sit (the median tile of each in the floor mesh). */
export const BAND_Y: readonly number[] = [-469, 0, 469];

export const bandY = (level: number): number => BAND_Y[Math.max(0, Math.min(2, Math.round(level)))]!;

export interface Floor {
  level: number;
  pts: P3[];
  minY: number;
  maxY: number;
  meanY: number;
  /** Per edge (i → i+1): true where no other floor continues it, so it's a wall or a drop. */
  open: boolean[];
}

/** Whether the round recorded real heights (timeline v3). */
export const hasHeights = (arena: LiveArena): boolean =>
  arena.tiles.length > 0 && arena.tiles.every((t) => t.heights?.length === t.points.length);

export function floorsOf(arena: LiveArena): Floor[] {
  const real = hasHeights(arena);
  const floors = arena.tiles
    .filter((t) => t.points.length >= 3)
    .map((t): Floor => {
      const pts = t.points.map(([x, z], i): P3 => [x, real ? t.heights![i]! : bandY(t.level), z]);
      const ys = pts.map((p) => p[1]);
      return {
        level: t.level,
        pts,
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        meanY: ys.reduce((a, b) => a + b, 0) / ys.length,
        open: [],
      };
    });
  // An edge is shared when another floor has the same two corners (either way round) at about the same heights.
  const key = (a: P3, b: P3): string => `${a[0]},${a[2]}|${b[0]},${b[2]}`;
  const edges = new Map<string, number[]>();
  floors.forEach((f, n) =>
    f.pts.forEach((a, i) => {
      const k = key(a, f.pts[(i + 1) % f.pts.length]!);
      edges.set(k, [...(edges.get(k) ?? []), n]);
    }),
  );
  for (const [n, f] of floors.entries())
    f.open = f.pts.map((a, i) => {
      const b = f.pts[(i + 1) % f.pts.length]!;
      const others = [...(edges.get(key(b, a)) ?? []), ...(edges.get(key(a, b)) ?? [])].filter((m) => m !== n);
      return !others.some((m) => {
        const g = floors[m]!;
        const ya = g.pts.find((p) => p[0] === a[0] && p[2] === a[2])?.[1];
        const yb = g.pts.find((p) => p[0] === b[0] && p[2] === b[2])?.[1];
        return ya !== undefined && yb !== undefined && Math.abs(ya - a[1]) < 40 && Math.abs(yb - b[1]) < 40;
      });
    });
  return floors;
}

/** A bot sample's floor height: recorded from v3, else its band's. */
export const botY = (b: BotSample): number => b[5] ?? bandY(b[3]);

/** Whether (x, z) is inside the floor's outline, seen from above. */
export function inside(f: Floor, x: number, z: number): boolean {
  let hit = false;
  const p = f.pts;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, , zi] = p[i]!;
    const [xj, , zj] = p[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

/** The floor's height at (x, z): the plane through its corners (navigation.ts floorHeight). */
export function heightIn(f: Floor, x: number, z: number): number {
  const a = f.pts[0]!;
  for (let i = 1; i < f.pts.length - 1; i++) {
    const b = f.pts[i]!;
    const c = f.pts[i + 1]!;
    const det = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(det) < 0.001) continue;
    const u = ((x - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (z - a[2])) / det;
    const v = ((b[0] - a[0]) * (z - a[2]) - (x - a[0]) * (b[2] - a[2])) / det;
    return a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]);
  }
  return f.meanY;
}

/** The walkable height at (x, z) nearest `near` (floors stack), or null off the floors. */
export function surfaceY(floors: readonly Floor[], x: number, z: number, near: number): number | null {
  let best: number | null = null;
  for (const f of floors) {
    if (!inside(f, x, z)) continue;
    const y = heightIn(f, x, z);
    if (best === null || Math.abs(y - near) < Math.abs(best - near)) best = y;
  }
  return best;
}

/** Lines of equal height across a sloped floor, every `step` units: the stairs' treads. */
export function treads(f: Floor, step: number): [P3, P3][] {
  if (f.maxY - f.minY < step) return [];
  const out: [P3, P3][] = [];
  for (let h = Math.ceil((f.minY + 1) / step) * step; h < f.maxY; h += step) {
    const cut: P3[] = [];
    f.pts.forEach((a, i) => {
      const b = f.pts[(i + 1) % f.pts.length]!;
      if (a[1] === b[1] || (a[1] - h) * (b[1] - h) > 0) return;
      const k = (h - a[1]) / (b[1] - a[1]);
      cut.push([a[0] + (b[0] - a[0]) * k, h, a[2] + (b[2] - a[2]) * k]);
    });
    if (cut.length >= 2) out.push([cut[0]!, cut[1]!]);
  }
  return out;
}

/** The camera: turned `yaw` radians about the vertical (0 = from the south, north up), tilted `pitch` from flat, heights × `lift`. */
export interface View {
  yaw: number;
  pitch: number;
  lift: number;
}

/** World → unscaled screen [x, y (down)] and depth (bigger is nearer the camera, so drawn later). */
export function project(v: View, [x, y, z]: P3): [number, number, number] {
  const c = Math.cos(v.yaw);
  const s = Math.sin(v.yaw);
  const xr = x * c - z * s;
  const zr = x * s + z * c;
  const sp = Math.sin(v.pitch);
  const cp = Math.cos(v.pitch);
  return [xr, zr * sp - y * v.lift * cp, zr * cp + y * v.lift * sp];
}
