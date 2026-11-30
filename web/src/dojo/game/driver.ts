import { TUNING } from './questions.ts';
import type { Kart, Point } from './memory.ts';
export const clamp = (v: number, lo = -1, hi = 1): number => Math.max(lo, Math.min(hi, v));
export const wrap = (v: number): number => Math.atan2(Math.sin(v), Math.cos(v));
export function nearestPoint(k: Point, path: readonly Point[]): number {
  let best = Infinity;
  let index = 0;
  path.forEach((p, i) => {
    const d = (k.x - p.x) ** 2 + (k.z - p.z) ** 2;
    if (d < best) {
      best = d;
      index = i;
    }
  });
  return index;
}
export interface Pursuit {
  stick: number;
  error: number;
  turn: number;
  distance: number;
  nearest: number;
}
export function pursue(k: Kart, path: readonly Point[], offset = 0): Pursuit {
  const near = nearestPoint(k, path);
  const look = TUNING.lookaheadBase + k.speed * TUNING.lookaheadSpeed;
  let distance = 0;
  let i = near;
  while (distance < look) {
    const a = path[i]!;
    i = (i + 1) % path.length;
    const b = path[i]!;
    distance += Math.hypot(b.x - a.x, b.z - a.z);
  }
  const target = path[i]!;
  const next = path[(i + TUNING.lineTangentPoints) % path.length]!;
  const tangent = Math.atan2(next.x - target.x, -(next.z - target.z));
  const dx = target.x + Math.cos(tangent) * offset - k.x;
  const dz = target.z + Math.sin(tangent) * offset - k.z;
  const desired = Math.atan2(dx, -dz);
  const error = wrap(desired - k.heading);
  const here = path[(near + TUNING.turnNearPoints) % path.length]!;
  const later = path[(i + TUNING.turnFarPoints) % path.length]!;
  const turn = wrap(
    Math.atan2(later.x - target.x, -(later.z - target.z)) -
      Math.atan2(here.x - path[near]!.x, -(here.z - path[near]!.z)),
  );
  return {
    stick: clamp(error * TUNING.headingGain),
    error,
    turn,
    distance: Math.hypot(k.x - path[near]!.x, k.z - path[near]!.z),
    nearest: near,
  };
}
