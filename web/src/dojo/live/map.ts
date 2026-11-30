/*
 * Temple in 3/4 view for the Dojo (/dojo/live): the round's floor tiles seen
 * from above and to the side, so its floors read as levels. Floors are slate,
 * lighter the higher they are; each open edge has a short wall hanging under
 * it, and sloped tiles carry tread lines every STEP units, so the stairs read
 * as ramps between floors. Heights are drawn LIFT times taller than they are,
 * which pulls the floors apart so stacked areas don't hide each other.
 * Dragging across the map turns it; a double-click (or double tap) turns it back.
 *
 * On it: the guns (diamonds), ammo (dots) and body armour (a lamp-coloured
 * shield); each CouchBot as a pin in its player's colour, standing at its true
 * height (a shadow on the floor, a dot with a tick where it looks), with its
 * path over the last few seconds and a tag naming its level. A hit is a
 * streak from the shooter to whoever it hit, a kill puts "+1" on the
 * killer's tag for a moment, and a death leaves a cross where it happened. A
 * pin under a higher floor is drawn hollow. Positions come from the 10 Hz
 * samples and glide between them, so the pins move with the video.
 *
 * The floor plate is drawn once per size or turn; a frame draws only the
 * pins, trails, streaks and tags on top of it.
 */
import { type SizedCanvas, sizedCanvas } from '../ui/dom.ts';
import { type Floor, type P3, type View, bandY, botY, floorsOf, project, surfaceY, treads } from './floors.ts';
import { type BotSample, type LiveArena, type LiveEvent, type PositionSample, lastAt } from './timeline.ts';

/** The room's player colours, P1 to P4 (dojo-live.css --p1 to --p4). */
export const PLAYER_COLORS: readonly string[] = ['#e5484d', '#3b82f6', '#f5c518', '#3fb950'];

const TRAIL_MS = 5000;
const DEATH_MS = 3000;
const HIT_MS = 420;
/** How long a kill's "+1" stays on the killer's tag. */
const PLUS_MS = 2500;
/** Camera tilt from flat, and how much taller than life heights are drawn. */
const PITCH = (42 * Math.PI) / 180;
const LIFT = 2.6;
/** Turned a little off north, so stairs running either way show their slope. */
const HOME_YAW = (-22 * Math.PI) / 180;
/** World units: the wall under an open edge, a tread, and how high a pin's dot stands. */
const SKIRT = 150;
const STEP = 45;
const PIN = 150;
/** Temple drawn at least this wide (CSS px) wears full-size tags; a smaller map shrinks them, to 84% at most. */
const TAG_FULL_PX = 330;
const TAG_MIN = 0.84;
/* Slate: lower floors darker, upper ones lighter. The map key (dojo-live.css .dl-k-floors) uses the same two. */
const LOW = [24, 31, 43];
const HIGH = [126, 142, 170];
const GUN = 'rgba(232,236,241,0.85)';
const AMMO = 'rgba(232,236,241,0.6)';
const ARMOUR = '#f2b880';
const INK = '#0e1218';

/** Who's on the map: the slot its events use, its player number (its colour) and its tag ("UNFAIR"). */
export interface MapSeat {
  slot: number;
  player: number;
  tag: string;
}

/** CSS px kept clear around the floors, for what sits over the map's edges. */
export interface MapPad {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface LiveMap {
  setRound(arena: LiveArena | null, events: readonly LiveEvent[], seats: readonly MapSeat[]): void;
  paint(samples: readonly PositionSample[], at: number): void;
}

const lerpAngle = (a: number, b: number, k: number): number => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

/** Every bot at `at`, between the samples either side of it. */
export function poseAt(samples: readonly PositionSample[], at: number): PositionSample['bots'] | null {
  const i = lastAt(samples, at);
  if (i < 0) return samples[0]?.bots ?? null;
  const a = samples[i]!;
  const b = samples[i + 1];
  if (!b || b.t === a.t) return a.bots;
  const k = Math.min(1, Math.max(0, (at - a.t) / (b.t - a.t)));
  return a.bots.map((p, slot) => {
    const q = b.bots[slot] ?? p;
    // A respawn jumps across the map: no gliding through walls.
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 400) return p;
    const y = botY(p) + (botY(q) - botY(p)) * k;
    return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, lerpAngle(p[2], q[2], k), p[3], p[4], y];
  });
}

/** The bottom of the wall hanging under a floor corner. */
const below = (p: P3): P3 => [p[0], p[1] - SKIRT, p[2]];

const mix = (a: readonly number[], b: readonly number[], k: number, dim = 1): string =>
  `rgb(${a.map((v, i) => Math.round((v + (b[i]! - v) * k) * dim)).join(',')})`;

interface Cover {
  /** The floor's outline on screen (device px). */
  poly: [number, number][];
  depth: number;
  minY: number;
}

export function createLiveMap(canvas: HTMLCanvasElement, pad: () => MapPad): LiveMap {
  const surface: SizedCanvas = sizedCanvas(canvas);
  let arena: LiveArena | null = null;
  let floors: Floor[] = [];
  let deaths: { t: number; slot: number }[] = [];
  let kills: { t: number; slot: number }[] = [];
  let hits: { t: number; by: number; on: number }[] = [];
  let seats: readonly MapSeat[] = [];
  let plate: HTMLCanvasElement | null = null;
  let covers: Cover[] = [];
  const view: View = { yaw: HOME_YAW, pitch: PITCH, lift: LIFT };
  let scale = 1;
  let ox = 0;
  let oy = 0;
  /** How wide Temple is drawn, in device px. */
  let span = 0;

  const colorOf = (slot: number): string =>
    PLAYER_COLORS[(seats.find((s) => s.slot === slot)?.player ?? slot + 1) - 1] ?? '#fff';

  /** World → device px, and depth. */
  const at = (p: P3): [number, number, number] => {
    const [x, y, d] = project(view, p);
    return [ox + x * scale, oy + y * scale, d];
  };

  const paintPlate = (): void => {
    const { width: w, height: hh, dpr } = surface;
    plate = null;
    covers = [];
    if (!arena || !w || !floors.length) return;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const f of floors)
      for (const p of f.pts)
        for (const q of [p, below(p)]) {
          const [x, y] = project(view, q);
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
    const { top, right, bottom, left } = pad();
    const pw = Math.max(1, w - (left + right) * dpr);
    const ph = Math.max(1, hh - (top + bottom) * dpr);
    scale = Math.min(pw / Math.max(1, x1 - x0), ph / Math.max(1, y1 - y0));
    span = (x1 - x0) * scale;
    ox = left * dpr + (pw - (x1 - x0) * scale) / 2 - x0 * scale;
    oy = top * dpr + (ph - (y1 - y0) * scale) / 2 - y0 * scale;

    const layer = document.createElement('canvas');
    layer.width = w;
    layer.height = hh;
    const c = layer.getContext('2d');
    if (!c) return;
    c.lineJoin = 'round';
    const lo = Math.min(...floors.map((f) => f.minY));
    const hi = Math.max(...floors.map((f) => f.maxY));
    const tone = (y: number): number => (hi > lo ? (y - lo) / (hi - lo) : 0.5);
    const ordered = floors
      .map((f) => ({ f, pts: f.pts.map(at) }))
      .map((o) => ({ ...o, depth: o.pts.reduce((n, p) => n + p[2], 0) / o.pts.length }))
      .sort((a, b) => a.depth - b.depth);
    const trace = (pts: readonly (readonly number[])[]): void => {
      c.beginPath();
      pts.forEach(([x, y], i) => (i ? c.lineTo(x!, y!) : c.moveTo(x!, y!)));
      c.closePath();
    };
    for (const { f, pts, depth } of ordered) {
      // The wall under each open edge first: the floor's own top covers the ones at its back.
      for (const [i, a] of f.pts.entries()) {
        if (!f.open[i]) continue;
        const b = f.pts[(i + 1) % f.pts.length]!;
        trace([pts[i]!, at(b), at(below(b)), at(below(a))]);
        c.fillStyle = mix(LOW, HIGH, tone((a[1] + b[1]) / 2), 0.5);
        c.fill();
      }
      trace(pts);
      const fill = mix(LOW, HIGH, tone(f.meanY));
      c.fillStyle = fill;
      c.fill();
      // The same colour round the edge closes the hairline seams between tiles.
      c.strokeStyle = fill;
      c.lineWidth = dpr;
      c.stroke();
      c.strokeStyle = 'rgba(255,255,255,0.12)';
      c.lineWidth = Math.max(1, 0.8 * dpr);
      for (const [a, b] of treads(f, STEP)) {
        const [ax, ay] = at(a);
        const [bx, by] = at(b);
        c.beginPath();
        c.moveTo(ax, ay);
        c.lineTo(bx, by);
        c.stroke();
      }
      c.strokeStyle = 'rgba(226,234,246,0.34)';
      c.lineWidth = dpr;
      for (const [i, open] of f.open.entries()) {
        if (!open) continue;
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[(i + 1) % pts.length]!;
        c.beginPath();
        c.moveTo(ax, ay);
        c.lineTo(bx, by);
        c.stroke();
      }
      covers.push({ poly: pts.map(([x, y]) => [x, y]), depth, minY: f.minY });
    }
    // Pickups: guns as diamonds, ammo as dots, armour as a little shield.
    for (const k of arena.pickups) {
      const y = k.y ?? surfaceY(floors, k.x, k.z, 0) ?? bandY(1);
      const [x, sy] = at([k.x, y, k.z]);
      c.beginPath();
      if (k.kind === 'armour') {
        const r = 5 * dpr;
        c.moveTo(x, sy - r);
        c.lineTo(x + r, sy - r * 0.64);
        c.lineTo(x + r * 0.84, sy + r * 0.24);
        c.lineTo(x, sy + r);
        c.lineTo(x - r * 0.84, sy + r * 0.24);
        c.lineTo(x - r, sy - r * 0.64);
        c.closePath();
        c.fillStyle = ARMOUR;
        c.fill();
        c.strokeStyle = 'rgba(14,18,24,0.8)';
        c.lineWidth = dpr;
        c.stroke();
      } else if (k.kind === 'ammo') {
        c.arc(x, sy, 2 * dpr, 0, Math.PI * 2);
        c.fillStyle = AMMO;
        c.fill();
      } else {
        const r = 3.6 * dpr;
        c.moveTo(x, sy - r);
        c.lineTo(x + r, sy);
        c.lineTo(x, sy + r);
        c.lineTo(x - r, sy);
        c.closePath();
        c.fillStyle = GUN;
        c.fill();
        c.strokeStyle = 'rgba(14,18,24,0.7)';
        c.lineWidth = dpr;
        c.stroke();
      }
    }
    plate = layer;
  };

  /** Whether a higher floor nearer the camera covers this point on screen. */
  const underFloor = (x: number, y: number, depth: number, worldY: number): boolean =>
    covers.some((s) => s.minY > worldY + 120 && s.depth > depth && within(s.poly, x, y));

  // Drag to turn; double-click to turn back.
  let drag: { x: number; yaw: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, yaw: view.yaw };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    view.yaw = drag.yaw + (e.clientX - drag.x) * 0.012;
    paintPlate();
  });
  const release = (): void => {
    drag = null;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('dblclick', () => {
    view.yaw = HOME_YAW;
    paintPlate();
  });
  // The fonts arrive after the first paint: the tags are drawn in them.
  void document.fonts?.ready.then(() => paintPlate());

  return {
    setRound(next, events, roundSeats) {
      arena = next;
      seats = roundSeats;
      floors = next ? floorsOf(next) : [];
      deaths = [];
      kills = [];
      hits = [];
      for (const e of events)
        if (e.type === 'death') deaths.push({ t: e.t, slot: e.slot });
        else if (e.type === 'kill') kills.push({ t: e.t, slot: e.slot });
        else if (e.type === 'hit' && e.by !== null && e.by !== e.on) hits.push({ t: e.t, by: e.by, on: e.on });
      paintPlate();
    },
    paint(samples, now) {
      if (surface.takeResized()) paintPlate();
      const { ctx: c, width: w, height: hh, dpr } = surface;
      c.clearRect(0, 0, w, hh);
      if (!plate) return;
      c.drawImage(plate, 0, 0);
      const pose = poseAt(samples, now) ?? [];
      const from = lastAt(samples, now - TRAIL_MS);
      const to = lastAt(samples, now);
      const ring = (x: number, y: number, r: number): void => {
        c.beginPath();
        c.ellipse(x, y, r, r * Math.sin(view.pitch), 0, 0, Math.PI * 2);
      };
      /** Where a pin's dot sits: its floor, lifted. */
      const dot = (p: BotSample): [number, number, number] => at([p[0], botY(p) + PIN / LIFT, p[1]]);
      c.lineCap = 'round';
      c.lineJoin = 'round';

      // Trails: the last five seconds, fading.
      for (const [slot, p] of pose.entries()) {
        if (p[4] <= 0) continue;
        c.strokeStyle = colorOf(slot);
        c.lineWidth = 2.6 * dpr;
        for (let i = to; i >= Math.max(1, from + 1); i--) {
          const a = samples[i - 1]!.bots[slot];
          const b = samples[i]!.bots[slot];
          if (!a || !b || a[4] <= 0 || b[4] <= 0) break;
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 400) break;
          c.globalAlpha = 0.06 + 0.6 * Math.max(0, 1 - (now - samples[i]!.t) / TRAIL_MS);
          const [x0, y0] = at([a[0], botY(a), a[1]]);
          const [x1, y1] = at([b[0], botY(b), b[1]]);
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
        }
        // Join the newest sample to where it is now.
        const last = to >= 0 ? samples[to]!.bots[slot] : null;
        if (last && last[4] > 0 && Math.hypot(p[0] - last[0], p[1] - last[1]) <= 400) {
          const [x0, y0] = at([last[0], botY(last), last[1]]);
          const [x1, y1] = at([p[0], botY(p), p[1]]);
          c.globalAlpha = 0.66;
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
        }
      }
      c.globalAlpha = 1;

      // Hits: a streak from the shooter to whoever it hit.
      for (const hit of hits) {
        const age = now - hit.t;
        if (age < 0) break;
        if (age > HIT_MS) continue;
        const then = poseAt(samples, hit.t);
        const a = then?.[hit.by];
        const b = then?.[hit.on];
        if (!a || !b) continue;
        const [ax, ay] = dot(a);
        const [bx, by] = dot(b);
        const k = 1 - age / HIT_MS;
        c.globalAlpha = 0.9 * k;
        c.strokeStyle = colorOf(hit.by);
        c.lineWidth = 2.4 * dpr;
        c.beginPath();
        c.moveTo(ax, ay);
        c.lineTo(bx, by);
        c.stroke();
        c.globalAlpha = k;
        c.fillStyle = '#fff';
        c.beginPath();
        c.arc(bx, by, (3 + 5 * (1 - k)) * dpr, 0, Math.PI * 2);
        c.fill();
      }
      c.globalAlpha = 1;

      // Pins, far ones first: a shadow on its floor, a stalk up to the dot, a tick where it looks.
      const tags: { slot: number; x: number; y: number; hidden: boolean }[] = [];
      const order = [...pose.entries()]
        .flatMap(([slot, p]) => (p[4] > 0 ? [{ slot, p, depth: at([p[0], botY(p), p[1]])[2] }] : []))
        .sort((a, b) => a.depth - b.depth);
      for (const { slot, p } of order) {
        const color = colorOf(slot);
        const y = botY(p);
        const [fx, fy, depth] = at([p[0], y, p[1]]);
        const [x, top] = at([p[0], y + PIN / LIFT, p[1]]);
        const hidden = underFloor(fx, fy, depth, y);
        const r = 6 * dpr;
        c.globalAlpha = hidden ? 0.6 : 1;
        ring(fx, fy, 5 * dpr);
        c.fillStyle = 'rgba(5,7,10,0.55)';
        c.fill();
        c.strokeStyle = color;
        c.lineWidth = 1.8 * dpr;
        c.beginPath();
        c.moveTo(fx, fy);
        c.lineTo(x, top);
        c.stroke();
        // Heading: radians, 0 toward −z (north), clockwise seen from above; drawn in the floor's plane.
        const [hx, hy] = at([p[0] + Math.sin(p[2]) * 100, y + PIN / LIFT, p[1] - Math.cos(p[2]) * 100]);
        const len = Math.hypot(hx - x, hy - top) || 1;
        const ux = (hx - x) / len;
        const uy = (hy - top) / len;
        c.lineWidth = 2.6 * dpr;
        c.beginPath();
        c.moveTo(x + ux * r, top + uy * r);
        c.lineTo(x + ux * r * 2.4, top + uy * r * 2.4);
        c.stroke();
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
        tags.push({ slot, x, y: top - r - 5 * dpr, hidden });
      }

      // Deaths: a cross where it went down, and a ring that spreads and fades.
      for (const d of deaths) {
        const age = now - d.t;
        if (age < 0) break;
        if (age > DEATH_MS) continue;
        // Just before the death: the sample at it may already be the respawn.
        const p = poseAt(samples, d.t - 60)?.[d.slot];
        if (!p) continue;
        const [x, y] = at([p[0], botY(p), p[1]]);
        const k = age / DEATH_MS;
        const r = 6 * dpr;
        c.globalAlpha = 1 - k;
        c.strokeStyle = colorOf(d.slot);
        c.lineWidth = 2.8 * dpr;
        c.beginPath();
        c.moveTo(x - r, y - r);
        c.lineTo(x + r, y + r);
        c.moveTo(x + r, y - r);
        c.lineTo(x - r, y + r);
        c.stroke();
        c.lineWidth = 1.6 * dpr;
        ring(x, y, (8 + 18 * k) * dpr);
        c.stroke();
      }
      c.globalAlpha = 1;

      // Tags last, so they sit on top: the level in the player's colour, like the room's P1 tab.
      const u = dpr * Math.min(1, Math.max(TAG_MIN, span / (TAG_FULL_PX * dpr)));
      c.font = `700 ${12.5 * u}px "Barlow Condensed", "Arial Narrow", sans-serif`;
      c.textBaseline = 'middle';
      for (const g of tags) {
        const tag = seats.find((s) => s.slot === g.slot)?.tag ?? `P${g.slot + 1}`;
        const scored = kills.some((k) => k.slot === g.slot && now >= k.t && now - k.t < PLUS_MS);
        const label = scored ? `${tag}  +1` : tag;
        const tw = c.measureText(label).width;
        const bw = tw + 10 * u;
        const bh = 16 * u;
        const x = g.x - bw / 2;
        const y = g.y - bh;
        c.globalAlpha = g.hidden ? 0.7 : 1;
        c.fillStyle = colorOf(g.slot);
        c.beginPath();
        c.roundRect(x, y, bw, bh, 3 * u);
        c.fill();
        c.beginPath();
        c.moveTo(g.x - 3.5 * u, y + bh - 0.5);
        c.lineTo(g.x + 3.5 * u, y + bh - 0.5);
        c.lineTo(g.x, y + bh + 3.5 * u);
        c.closePath();
        c.fill();
        c.fillStyle = INK;
        c.fillText(label, x + 5 * u, y + bh / 2 + 0.5 * u);
      }
      c.globalAlpha = 1;
    },
  };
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
