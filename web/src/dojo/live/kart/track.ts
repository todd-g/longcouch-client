/*
 * A Mario Kart course in 3D for the Dojo's map, drawn the way Temple is
 * (../floors.ts): seen from above and to the side, heights drawn taller than
 * they are. The road is a ribbon between the recorded left and right edges,
 * quad by quad, with a short wall hanging under each edge (Temple's open
 * edges have the same), so the road reads as a raised band and a bridge
 * stands clear of the road under it. Pure geometry: no canvas here.
 */
import { type P3, type View, project } from '../floors.ts';
import type { TrackPoint } from './timeline.ts';

/** Tilted like Temple's map, so both Dojos read as one place. */
export const PITCH = (42 * Math.PI) / 180;

export interface TrackLike {
  paths: readonly {
    id: number;
    centre: readonly (readonly number[])[];
    left: readonly (readonly number[])[];
    right: readonly (readonly number[])[];
  }[];
  itemBoxes: readonly (readonly number[])[];
}

/** One path's road in world space ([x, y up, z]), and whether it loops back to its start. */
export interface Road {
  id: number;
  centre: P3[];
  left: P3[];
  right: P3[];
  loop: boolean;
}

export interface Course {
  roads: Road[];
  boxes: P3[];
  minY: number;
  maxY: number;
  /** The widest the course is across, flat: what heights and walls are sized against. */
  span: number;
  /** How much taller than life heights are drawn. */
  lift: number;
  /** How far the wall under each edge hangs, in world y. */
  wall: number;
}

/** A timeline point [x, z, y] as world [x, y, z]. */
export const worldPoint = (p: readonly number[] | TrackPoint): P3 => [p[0] ?? 0, p[2] ?? 0, p[1] ?? 0];

/** Heights drawn at least this much taller, and at most this. */
const LIFT_MIN = 1.5;
const LIFT_MAX = 5;
/** The tallest climb is drawn about this share of the course's width. */
const CLIMB_SHARE = 0.06;
/** The wall under each edge is this share of the course's width, drawn. */
const WALL_SHARE = 0.01;

/**
 * How much taller than life to draw heights: enough that a climb reads, and
 * the same course always the same. A flat course gets the most; a hilly one
 * the least, so its hills don't tower over the panel.
 */
export function liftFor(span: number, minY: number, maxY: number): number {
  const climb = Math.max(1, maxY - minY);
  return Math.max(LIFT_MIN, Math.min(LIFT_MAX, (CLIMB_SHARE * span) / climb));
}

/** Whether a path comes back round to its start (the main road does; a shortcut doesn't). */
function loops(centre: readonly P3[]): boolean {
  if (centre.length < 8) return false;
  let total = 0;
  for (let i = 1; i < centre.length; i++)
    total += Math.hypot(centre[i]![0] - centre[i - 1]![0], centre[i]![2] - centre[i - 1]![2]);
  const step = total / (centre.length - 1);
  const a = centre[0]!;
  const b = centre[centre.length - 1]!;
  return Math.hypot(a[0] - b[0], a[2] - b[2]) <= step * 3;
}

export function courseOf(track: TrackLike): Course {
  const roads: Road[] = track.paths
    .filter((p) => p.centre.length >= 2 && p.left.length === p.centre.length && p.right.length === p.centre.length)
    .map((p) => {
      const centre = p.centre.map(worldPoint);
      return { id: p.id, centre, left: p.left.map(worldPoint), right: p.right.map(worldPoint), loop: loops(centre) };
    });
  const all = roads.flatMap((r) => [...r.left, ...r.right]);
  let minY = Infinity;
  let maxY = -Infinity;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const [x, y, z] of all) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    z0 = Math.min(z0, z);
    z1 = Math.max(z1, z);
  }
  if (!all.length) [minY, maxY, x0, x1, z0, z1] = [0, 0, 0, 0, 0, 0];
  const span = Math.max(1, Math.hypot(x1 - x0, z1 - z0));
  const lift = liftFor(span, minY, maxY);
  return {
    roads,
    boxes: track.itemBoxes.map(worldPoint),
    minY,
    maxY,
    span,
    lift,
    wall: (WALL_SHARE * span) / lift,
  };
}

/** One stretch of road between two edge points: its top, its walls, and how far it is from the camera. */
export interface Stretch {
  road: number;
  /** Index of its first point on the road. */
  i: number;
  /** The road's top: left, next left, next right, right. */
  top: [P3, P3, P3, P3];
  centre: [P3, P3];
  /** Lowest corner, world y (a stretch over a lower one covers it). */
  minY: number;
}

/** The road as stretches, point to point (and back round to the start on a loop). */
export function stretches(road: Road, index: number): Stretch[] {
  const n = road.centre.length;
  const out: Stretch[] = [];
  const last = road.loop ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % n;
    const top: Stretch['top'] = [road.left[i]!, road.left[j]!, road.right[j]!, road.right[i]!];
    out.push({
      road: index,
      i,
      top,
      centre: [road.centre[i]!, road.centre[j]!],
      minY: Math.min(...top.map((p) => p[1])),
    });
  }
  return out;
}

/** CSS px kept clear around the course, for what sits over the map's edges. */
export interface Pad {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** World to box: the scale, then where the world's origin lands. */
export interface Fit {
  scale: number;
  ox: number;
  oy: number;
}

/** The view for a course turned `yaw` radians. */
export const viewOf = (course: Pick<Course, 'lift'>, yaw: number): View => ({ yaw, pitch: PITCH, lift: course.lift });

/** The foot of the wall under a road edge point. */
export const footOf = (course: Pick<Course, 'wall'>, p: P3): P3 => [p[0], p[1] - course.wall, p[2]];

/** Every point the fit has to keep in the box: the road's edges, and the walls' feet under them. */
export function outline(course: Course, every = 1): P3[] {
  const out: P3[] = [];
  for (const road of course.roads)
    for (let i = 0; i < road.left.length; i += every)
      for (const p of [road.left[i]!, road.right[i]!]) out.push(p, footOf(course, p));
  return out;
}

/** The largest scale that keeps every point inside the box less its padding, centred there. */
export function fitView(points: readonly P3[], view: View, box: { width: number; height: number }, pad: Pad): Fit {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    const [x, y] = project(view, p);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (!points.length) return { scale: 1, ox: box.width / 2, oy: box.height / 2 };
  const pw = Math.max(1, box.width - pad.left - pad.right);
  const ph = Math.max(1, box.height - pad.top - pad.bottom);
  const scale = Math.min(pw / Math.max(1, x1 - x0), ph / Math.max(1, y1 - y0));
  return {
    scale,
    ox: pad.left + (pw - (x1 - x0) * scale) / 2 - x0 * scale,
    oy: pad.top + (ph - (y1 - y0) * scale) / 2 - y0 * scale,
  };
}

/** Turns tried for the home view: every 5°. */
const YAW_STEPS = 72;

/**
 * The turn that draws the course biggest in this box: a long course lies along
 * a wide panel and stands up in a tall one. Ties go to the turn nearest
 * "from the south, north up".
 */
export function homeYaw(course: Course, box: { width: number; height: number }, pad: Pad): number {
  const points = outline(course, 4);
  const tries = Array.from({ length: YAW_STEPS }, (_, k) => {
    const yaw = ((k <= YAW_STEPS / 2 ? k : k - YAW_STEPS) * 2 * Math.PI) / YAW_STEPS;
    return { yaw, scale: fitView(points, viewOf(course, yaw), box, pad).scale };
  });
  const most = Math.max(...tries.map((t) => t.scale));
  return tries.filter((t) => t.scale >= most * 0.995).reduce((a, b) => (Math.abs(b.yaw) < Math.abs(a.yaw) ? b : a)).yaw;
}
