/*
 * The practice track the mock races on: a closed, curvy loop sampled once.
 * Coordinates are metres with y up; curvature is signed, positive turning
 * left. Lateral offsets are in road half-widths, positive to the left of the
 * direction of travel, so |offset| > 1 is off the road.
 */

export const TRACK_NAME = 'Practice Loop';
const SAMPLES = 900;
export const HALF_WIDTH_M = 5.5;

export interface TrackPoint {
  x: number;
  y: number;
  /** Unit tangent. */
  tx: number;
  ty: number;
  /** Signed curvature, 1/m, positive turning left. */
  k: number;
}

export interface Track {
  readonly length: number;
  readonly points: readonly TrackPoint[];
  /** Point at a distance along the lap (any distance; wraps). */
  at(s: number): TrackPoint;
  /** Curvature averaged over a stretch ahead: what a driver reads coming up. */
  curvatureAhead(s: number, from: number, to: number): number;
  /** World position at distance `s` and lateral offset `d` (half-widths). */
  place(s: number, d: number): { x: number; y: number; heading: number };
  /** Distances along the lap of the item boxes. */
  readonly itemBoxes: readonly number[];
}

export function createTrack(): Track {
  const raw: { x: number; y: number }[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t = (i / SAMPLES) * Math.PI * 2;
    const r = 1 + 0.3 * Math.sin(2 * t + 0.5) + 0.16 * Math.cos(3 * t - 0.2) + 0.07 * Math.sin(5 * t + 1);
    raw.push({ x: 74 * r * Math.cos(t), y: 52 * r * Math.sin(t) });
  }
  const cumulative = [0];
  for (let i = 1; i <= SAMPLES; i++) {
    const a = raw[i - 1]!;
    const b = raw[i % SAMPLES]!;
    cumulative.push(cumulative[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const length = cumulative[SAMPLES]!;
  // Resample evenly by distance so `at` is a plain index.
  const even: { x: number; y: number }[] = [];
  let j = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const s = (i / SAMPLES) * length;
    while (cumulative[j + 1]! < s) j++;
    const f = (s - cumulative[j]!) / (cumulative[j + 1]! - cumulative[j]!);
    const a = raw[j]!;
    const b = raw[(j + 1) % SAMPLES]!;
    even.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
  }
  const step = length / SAMPLES;
  const points: TrackPoint[] = even.map((p, i) => {
    const prev = even[(i - 1 + SAMPLES) % SAMPLES]!;
    const next = even[(i + 1) % SAMPLES]!;
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const ax = next.x - 2 * p.x + prev.x;
    const ay = next.y - 2 * p.y + prev.y;
    const k = ((dx / 2) * ay - (dy / 2) * ax) / Math.pow(step, 3);
    return { x: p.x, y: p.y, tx: dx / len, ty: dy / len, k };
  });
  const index = (s: number): number => {
    const i = Math.floor((((s % length) + length) % length) / step);
    return Math.min(SAMPLES - 1, i);
  };
  const at = (s: number): TrackPoint => points[index(s)]!;
  return {
    length,
    points,
    at,
    curvatureAhead(s, from, to) {
      let sum = 0;
      let n = 0;
      for (let ahead = from; ahead <= to; ahead += step * 2) {
        sum += at(s + ahead).k;
        n++;
      }
      return n ? sum / n : 0;
    },
    place(s, d) {
      const p = at(s);
      // The left normal of the tangent is (-ty, tx).
      return { x: p.x - p.ty * d * HALF_WIDTH_M, y: p.y + p.tx * d * HALF_WIDTH_M, heading: Math.atan2(p.ty, p.tx) };
    },
    itemBoxes: [length * 0.2, length * 0.63],
  };
}
