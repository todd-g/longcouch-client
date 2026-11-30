/*
 * The course in 3/4 view for the Mario Kart Dojo (/dojo/live?game=mk64),
 * drawn from the road the game itself keeps (track.ts): a ribbon between its
 * edges, lighter where it's higher, with a short wall under each edge so it
 * reads as a raised band, a dashed centre line, the start line and the item boxes.
 * Heights are drawn taller than life, like Temple's (../map.ts). Dragging
 * across the map turns it; a double-click turns it back.
 *
 * On it, each CouchBot as a pin in its player's colour, standing on the road,
 * gliding between the 10 Hz samples, with a tag naming its level, its path
 * over the last five seconds, and what's happening to it: sparks off a drift,
 * flame off a mushroom, a gold ring with a star, smaller when shrunk, faint
 * under a Boo. A hit rings the kart it hit, in the colour of whoever did it.
 * A pin under a higher stretch of road is drawn hollow.
 *
 * The road is drawn once per size or turn; a frame draws only what moves.
 */
import { type SizedCanvas, sizedCanvas } from '../../ui/dom.ts';
import { type P3, type View, project } from '../floors.ts';
import { PLAYER_COLORS } from '../map.ts';
import { lastAt } from '../timeline.ts';
import { type KartRace, kartsAt } from './race.ts';
import { KART_SAMPLE as K, KART_STATE } from './timeline.ts';
import { type Course, type Pad, courseOf, fitView, footOf, homeYaw, outline, stretches, viewOf } from './track.ts';
import { ordinal } from './words.ts';

const TRAIL_MS = 5000;
const HIT_MS = 1400;
/** A kart that jumped this far between samples was put back on the road: no trail across. */
const TELEPORT = 600;
/** How far above the road a pin's dot stands, CSS px. */
const STALK = 9;
/* The road: darker low, lighter high (Temple's slate, a touch lifted so the ribbon reads on the panel). */
const LOW = [62, 74, 94];
const HIGH = [150, 165, 192];
const BOX = '#f2b880';
const INK = '#0e1218';
/** Tags at full size once the course is drawn this wide (CSS px); smaller maps shrink them, to 84% at most. */
const TAG_FULL_PX = 330;
const TAG_MIN = 0.84;

/** Who's on the map: the slot its samples use, its player number (its colour) and its tag ("UNFAIR"). */
export interface KartMapSeat {
  slot: number;
  player: number;
  tag: string;
}

export interface KartMap {
  setRace(race: KartRace | null, seats: readonly KartMapSeat[]): void;
  paint(at: number): void;
}

const mix = (a: readonly number[], b: readonly number[], k: number, dim = 1): string =>
  `rgb(${a.map((v, i) => Math.round((v + (b[i]! - v) * k) * dim)).join(',')})`;

interface Cover {
  poly: [number, number][];
  box: [number, number, number, number];
  depth: number;
  minY: number;
}

export function createKartMap(canvas: HTMLCanvasElement, pad: () => Pad): KartMap {
  const surface: SizedCanvas = sizedCanvas(canvas);
  let race: KartRace | null = null;
  let course: Course | null = null;
  let seats: readonly KartMapSeat[] = [];
  let plate: HTMLCanvasElement | null = null;
  let covers: Cover[] = [];
  /** Null: the home turn, fitted to the panel. A number: where the viewer turned it. */
  let turned: number | null = null;
  let view: View = { yaw: 0, pitch: 0, lift: 1 };
  let fit = { scale: 1, ox: 0, oy: 0 };
  let span = 0;

  const colorOf = (slot: number): string =>
    PLAYER_COLORS[(seats.find((s) => s.slot === slot)?.player ?? slot + 1) - 1] ?? '#fff';

  /** World → device px, and depth (bigger is nearer the camera). */
  const at = (p: P3): [number, number, number] => {
    const [x, y, d] = project(view, p);
    return [fit.ox + x * fit.scale, fit.oy + y * fit.scale, d];
  };

  const paintPlate = (): void => {
    const { width: w, height: hh, dpr } = surface;
    plate = null;
    covers = [];
    if (!course || !w || !course.roads.length) return;
    const p = pad();
    const box = { width: w, height: hh };
    const px: Pad = { top: p.top * dpr, right: p.right * dpr, bottom: p.bottom * dpr, left: p.left * dpr };
    const yaw = turned ?? homeYaw(course, box, px);
    view = viewOf(course, yaw);
    fit = fitView(outline(course, 2), view, box, px);
    {
      let x0 = Infinity;
      let x1 = -Infinity;
      for (const q of outline(course, 4)) {
        const [x] = at(q);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
      }
      span = x1 - x0;
    }

    const layer = document.createElement('canvas');
    layer.width = w;
    layer.height = hh;
    const c = layer.getContext('2d');
    if (!c) return;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    const { minY, maxY } = course;
    const tone = (y: number): number => (maxY > minY ? (y - minY) / (maxY - minY) : 0.5);
    const foot = (q: P3): P3 => footOf(course!, q);
    const trace = (pts: readonly (readonly number[])[]): void => {
      c.beginPath();
      pts.forEach(([x, y], i) => (i ? c.lineTo(x!, y!) : c.moveTo(x!, y!)));
      c.closePath();
    };
    const pieces = course.roads
      .flatMap((road, n) => stretches(road, n))
      .map((s) => {
        const pts = s.top.map(at);
        return { s, pts, depth: pts.reduce((sum, q) => sum + q[2], 0) / 4 };
      })
      .sort((a, b) => a.depth - b.depth);
    for (const { s, pts, depth } of pieces) {
      const y = (s.top[0][1] + s.top[1][1] + s.top[2][1] + s.top[3][1]) / 4;
      // The walls under both edges first; the road's own top covers the one at its back.
      for (const [a, b] of [
        [s.top[0], s.top[1]],
        [s.top[3], s.top[2]],
      ] as const) {
        trace([at(a), at(b), at(foot(b)), at(foot(a))]);
        c.fillStyle = mix(LOW, HIGH, tone((a[1] + b[1]) / 2), 0.42);
        c.fill();
      }
      trace(pts);
      const fill = mix(LOW, HIGH, tone(y));
      c.fillStyle = fill;
      c.fill();
      // The same colour round the edge closes the hairline seams between stretches.
      c.strokeStyle = fill;
      c.lineWidth = dpr;
      c.stroke();
      // The kerbs, and a dashed centre line on every other stretch pair.
      c.strokeStyle = 'rgba(232,238,248,0.5)';
      c.lineWidth = 0.9 * dpr;
      for (const [a, b] of [
        [0, 1],
        [3, 2],
      ] as const) {
        c.beginPath();
        c.moveTo(pts[a]![0], pts[a]![1]);
        c.lineTo(pts[b]![0], pts[b]![1]);
        c.stroke();
      }
      if (s.i % 4 < 2) {
        const [a, b] = s.centre.map(at);
        c.strokeStyle = 'rgba(255,255,255,0.32)';
        c.lineWidth = 0.9 * dpr;
        c.beginPath();
        c.moveTo(a![0], a![1]);
        c.lineTo(b![0], b![1]);
        c.stroke();
      }
      const xs = pts.map((q) => q[0]);
      const ys = pts.map((q) => q[1]);
      covers.push({
        poly: pts.map(([x, yy]) => [x, yy]),
        box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        depth,
        minY: s.minY,
      });
    }

    // The start line: a chequered strip across the main road at its first point.
    const main = course.roads.find((r) => r.id === 0) ?? course.roads[0]!;
    if (main.centre.length > 1) {
      const [l, r, l2] = [main.left[0]!, main.right[0]!, main.left[1]!];
      const along = Math.hypot(l2[0] - l[0], l2[2] - l[2]) || 1;
      const deep = Math.min(1, 34 / along);
      const cells = 6;
      for (let row = 0; row < 2; row++)
        for (let k = 0; k < cells; k++) {
          const lerp = (u: number, v: number): P3 => {
            const a: P3 = [l[0] + (r[0] - l[0]) * u, l[1] + (r[1] - l[1]) * u, l[2] + (r[2] - l[2]) * u];
            const d: P3 = [(l2[0] - l[0]) * deep * v, 0, (l2[2] - l[2]) * deep * v];
            return [a[0] + d[0], a[1] + 1, a[2] + d[2]];
          };
          trace([
            at(lerp(k / cells, row / 2)),
            at(lerp((k + 1) / cells, row / 2)),
            at(lerp((k + 1) / cells, (row + 1) / 2)),
            at(lerp(k / cells, (row + 1) / 2)),
          ]);
          c.fillStyle = (k + row) % 2 ? INK : '#f3f5f8';
          c.fill();
        }
    }

    // Item boxes: little lamp-coloured squares, standing on the road.
    for (const b of course.boxes) {
      const [x, y] = at([b[0], b[1] + 6, b[2]]);
      const r = 2.6 * dpr;
      c.beginPath();
      c.roundRect(x - r, y - r, r * 2, r * 2, 0.8 * dpr);
      c.fillStyle = BOX;
      c.fill();
      c.lineWidth = 0.9 * dpr;
      c.strokeStyle = 'rgba(14,18,24,0.85)';
      c.stroke();
    }
    plate = layer;
  };

  /** Whether a higher stretch of road nearer the camera covers this point on screen. */
  const underRoad = (x: number, y: number, depth: number, worldY: number): boolean =>
    covers.some(
      (s) =>
        s.minY > worldY + 25 &&
        s.depth > depth &&
        x >= s.box[0] &&
        x <= s.box[2] &&
        y >= s.box[1] &&
        y <= s.box[3] &&
        within(s.poly, x, y),
    );

  // Drag to turn; double-click to turn back.
  let drag: { x: number; yaw: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, yaw: view.yaw };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || Math.abs(e.clientX - drag.x) < 2) return;
    turned = drag.yaw + (e.clientX - drag.x) * 0.012;
    paintPlate();
  });
  const release = (): void => {
    drag = null;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('dblclick', () => {
    turned = null;
    paintPlate();
  });
  void document.fonts?.ready.then(() => paintPlate());

  return {
    setRace(next, roundSeats) {
      race = next;
      seats = roundSeats;
      course = next ? courseOf(next.timeline.track) : null;
      turned = null;
      paintPlate();
    },
    paint(now) {
      if (surface.takeResized()) paintPlate();
      const { ctx: c, width: w, height: hh, dpr } = surface;
      c.clearRect(0, 0, w, hh);
      if (!plate || !race) return;
      c.drawImage(plate, 0, 0);
      const samples = race.timeline.samples;
      const poses = kartsAt(samples, now);
      const road = (p: { x: number; y: number; z: number }): [number, number, number] => at([p.x, p.y, p.z]);
      c.lineCap = 'round';
      c.lineJoin = 'round';

      // Trails: the last five seconds, fading.
      const from = lastAt(samples, now - TRAIL_MS);
      const to = lastAt(samples, now);
      for (const [slot, pose] of poses.entries()) {
        c.strokeStyle = colorOf(slot);
        c.lineWidth = 2.4 * dpr;
        for (let i = to; i >= Math.max(1, from + 1); i--) {
          const a = samples[i - 1]!.karts[slot];
          const b = samples[i]!.karts[slot];
          if (!a || !b || Math.hypot(b[K.x] - a[K.x], b[K.z] - a[K.z]) > TELEPORT) break;
          c.globalAlpha = 0.06 + 0.6 * Math.max(0, 1 - (now - samples[i]!.t) / TRAIL_MS);
          const [x0, y0] = at([a[K.x], a[K.y], a[K.z]]);
          const [x1, y1] = at([b[K.x], b[K.y], b[K.z]]);
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
        }
        const last = to >= 0 ? samples[to]!.karts[slot] : null;
        if (last && Math.hypot(pose.x - last[K.x], pose.z - last[K.z]) <= TELEPORT) {
          const [x0, y0] = at([last[K.x], last[K.y], last[K.z]]);
          const [x1, y1] = road(pose);
          c.globalAlpha = 0.66;
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
        }
      }
      c.globalAlpha = 1;

      // Hits: a ring that spreads from the kart hit, in the colour of whoever did it.
      for (const hit of race.hits) {
        const age = now - hit.t;
        if (age < 0) break;
        if (age > HIT_MS) continue;
        const pose = kartsAt(samples, hit.t)[hit.slot];
        if (!pose) continue;
        const [x, y] = road(pose);
        const k = age / HIT_MS;
        const by = hit.by !== null && hit.by !== hit.slot ? colorOf(hit.by) : '#ffffff';
        c.globalAlpha = 1 - k;
        c.strokeStyle = by;
        c.lineWidth = 2.6 * dpr;
        c.beginPath();
        c.ellipse(x, y - STALK * dpr * 0.5, (7 + 20 * k) * dpr, (7 + 20 * k) * dpr * 0.8, 0, 0, Math.PI * 2);
        c.stroke();
        // A burst of short spokes.
        c.lineWidth = 1.8 * dpr;
        for (let s = 0; s < 6; s++) {
          const ang = (s / 6) * Math.PI * 2 + 0.3;
          const r0 = (9 + 8 * k) * dpr;
          const r1 = r0 + 5 * dpr * (1 - k);
          c.beginPath();
          c.moveTo(x + Math.cos(ang) * r0, y - STALK * dpr * 0.5 + Math.sin(ang) * r0 * 0.8);
          c.lineTo(x + Math.cos(ang) * r1, y - STALK * dpr * 0.5 + Math.sin(ang) * r1 * 0.8);
          c.stroke();
        }
      }
      c.globalAlpha = 1;

      // Pins, far ones first.
      const tags: { slot: number; x: number; y: number; faint: boolean }[] = [];
      const order = [...poses.entries()]
        .map(([slot, pose]) => ({ slot, pose, depth: road(pose)[2] }))
        .sort((a, b) => a.depth - b.depth);
      for (const { slot, pose } of order) {
        const color = colorOf(slot);
        const [fx, fy, depth] = road(pose);
        const x = fx;
        const top = fy - STALK * dpr;
        const hidden = underRoad(fx, fy, depth, pose.y);
        const s = pose.state;
        const shrunk = !!(s & KART_STATE.shrunk);
        const boo = !!(s & KART_STATE.boo);
        const r = (shrunk ? 3.8 : 5.6) * dpr;
        // Which way it's going, on screen: radians, 0 toward −z, clockwise from above.
        const [hx, hy] = road({
          x: pose.x + Math.sin(pose.heading) * 60,
          y: pose.y,
          z: pose.z - Math.cos(pose.heading) * 60,
        });
        const len = Math.hypot(hx - fx, hy - fy) || 1;
        const ux = (hx - fx) / len;
        const uy = (hy - fy) / len;
        c.globalAlpha = boo ? 0.32 : hidden ? 0.6 : 1;
        boost(c, s, x, top, ux, uy, r, dpr, now);
        c.beginPath();
        c.ellipse(fx, fy, 4.6 * dpr, 4.6 * dpr * Math.sin(view.pitch), 0, 0, Math.PI * 2);
        c.fillStyle = 'rgba(5,7,10,0.55)';
        c.fill();
        c.strokeStyle = color;
        c.lineWidth = 1.8 * dpr;
        c.beginPath();
        c.moveTo(fx, fy);
        c.lineTo(x, top);
        c.stroke();
        c.lineWidth = 2.6 * dpr;
        c.beginPath();
        c.moveTo(x + ux * r, top + uy * r);
        c.lineTo(x + ux * r * 2.3, top + uy * r * 2.3);
        c.stroke();
        if (s & KART_STATE.star) {
          c.strokeStyle = '#f5c518';
          c.lineWidth = 2.2 * dpr;
          c.beginPath();
          c.arc(x, top, r + 3.6 * dpr + Math.sin(now / 90) * dpr, 0, Math.PI * 2);
          c.stroke();
        }
        c.beginPath();
        c.arc(x, top, r, 0, Math.PI * 2);
        c.fillStyle = hidden ? 'rgba(14,18,24,0.92)' : color;
        c.fill();
        c.lineWidth = 2 * dpr;
        c.strokeStyle = hidden ? color : 'rgba(14,18,24,0.95)';
        if (hidden) c.setLineDash([2.5 * dpr, 2 * dpr]);
        c.stroke();
        c.setLineDash([]);
        c.globalAlpha = 1;
        tags.push({ slot, x, y: top - r - 5 * dpr, faint: hidden || boo });
      }

      // Tags last, on top: the level in the player's colour. Karts side by side stack their tags.
      const u = dpr * Math.min(1, Math.max(TAG_MIN, span / (TAG_FULL_PX * dpr)));
      c.font = `700 ${12.5 * u}px "Barlow Condensed", "Arial Narrow", sans-serif`;
      c.textBaseline = 'middle';
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      for (const g of [...tags].sort((a, b) => b.y - a.y)) {
        const name = seats.find((s) => s.slot === g.slot)?.tag ?? `P${g.slot + 1}`;
        const home = race.finishes.get(g.slot);
        const label = home && home.t <= now ? `${name}  ${ordinal(home.place).toUpperCase()}` : name;
        const tw = c.measureText(label).width;
        const bw = tw + 10 * u;
        const bh = 16 * u;
        const x = g.x - bw / 2;
        let y = g.y - bh;
        const clash = (yy: number): boolean =>
          placed.some(
            (q) => x < q.x + q.w + 2 * u && q.x < x + bw + 2 * u && yy < q.y + q.h + 2 * u && q.y < yy + bh + 2 * u,
          );
        let lifted = false;
        for (let tries = 0; tries < 6 && clash(y); tries++) {
          y -= bh + 3 * u;
          lifted = true;
        }
        placed.push({ x, y, w: bw, h: bh });
        c.globalAlpha = g.faint ? 0.7 : 1;
        c.fillStyle = colorOf(g.slot);
        if (lifted) {
          c.strokeStyle = colorOf(g.slot);
          c.lineWidth = 1.2 * dpr;
          c.beginPath();
          c.moveTo(g.x, y + bh);
          c.lineTo(g.x, g.y);
          c.stroke();
        }
        c.beginPath();
        c.roundRect(x, y, bw, bh, 3 * u);
        c.fill();
        if (!lifted) {
          c.beginPath();
          c.moveTo(g.x - 3.5 * u, y + bh - 0.5);
          c.lineTo(g.x + 3.5 * u, y + bh - 0.5);
          c.lineTo(g.x, y + bh + 3.5 * u);
          c.closePath();
          c.fill();
        }
        c.fillStyle = INK;
        c.fillText(label, x + 5 * u, y + bh / 2 + 0.5 * u);
      }
      c.globalAlpha = 1;
    },
  };
}

/** Sparks off a drift (amber), a mini-turbo (blue) or flame off a mushroom, behind the dot. */
function boost(
  c: CanvasRenderingContext2D,
  state: number,
  x: number,
  y: number,
  ux: number,
  uy: number,
  r: number,
  dpr: number,
  now: number,
): void {
  const mushroom = state & KART_STATE.mushroom;
  const turbo = state & KART_STATE.miniTurbo;
  const drift = state & KART_STATE.drifting;
  if (!mushroom && !turbo && !drift) return;
  const color = mushroom ? '#ff9b52' : turbo ? '#8cc8ff' : '#f2b880';
  const reach = mushroom ? 3.4 : 2.4;
  const flick = 0.75 + 0.25 * Math.sin(now / 45);
  c.save();
  c.strokeStyle = color;
  c.lineWidth = (mushroom ? 2.6 : 1.6) * dpr;
  for (const side of mushroom ? [0] : [-0.45, 0.45]) {
    const ax = -ux * Math.cos(side) + uy * Math.sin(side);
    const ay = -uy * Math.cos(side) - ux * Math.sin(side);
    c.beginPath();
    c.moveTo(x + ax * r * 1.2, y + ay * r * 1.2);
    c.lineTo(x + ax * r * (1.2 + reach * flick), y + ay * r * (1.2 + reach * flick));
    c.stroke();
  }
  c.restore();
}

/** Point in polygon, screen space. */
function within(poly: readonly [number, number][], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
