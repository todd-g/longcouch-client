/*
 * Icicle Pyramid in 3/4 view for the Diddy Kong Racing Dojo (/dojo/live?game=dkr),
 * drawn from the arena's own navigation graph (the timeline's `scene`): each
 * floor as a faint plate under every route the karts drive on it, each route
 * a road at its real height, heights drawn taller than life so the three
 * floors stack apart. Lighter is higher: the ground, the middle deck, the top
 * deck. Ramps are striped; the four ledges a kart can
 * drop off (game/dkr/ledges.ts) are marked with the drop to where it lands.
 * Dragging across the map turns it; a double-click turns it back.
 *
 * On it, each CouchBot as a pin in its player's colour at its height, with a
 * tag naming its level and its path over the last five seconds, so a drop
 * shows as a fall and a ramp as a climb. A hit rings the kart it hit, in the
 * colour of whoever fired (white when the shooter isn't confirmed); a change
 * of floor rings where it landed; a knockout leaves a cross for a moment. A
 * pin under a higher road is drawn hollow.
 *
 * The roads are drawn once per size or turn; a frame draws only what moves.
 */
import { ICICLE_LEDGE_DROPS } from '../../game/dkr/ledges.ts';
import { type SizedCanvas, sizedCanvas } from '../../ui/dom.ts';
import { type P3, type View, project } from '../floors.ts';
import { type Fit, type Pad, fitView } from '../kart/track.ts';
import { PLAYER_COLORS } from '../map.ts';
import { lastAt } from '../timeline.ts';
import { type Battle, type Slot, floorName, posesAt } from './battle.ts';

const TRAIL_MS = 5000;
const HIT_MS = 1400;
const LAND_MS = 1800;
const OUT_MS = 3000;
/** A kart that moved this far between samples was put somewhere new: no trail across. */
const TELEPORT = 400;
/** Half a road's width, in world units. */
const HALF_ROAD = 115;
/** Heights drawn this many times taller than life. */
const LIFT = 6.5;
const PITCH = (44 * Math.PI) / 180;
/** Square on, from the south: the arena's square fills the panel best. */
const HOME_YAW = 0;
/** How far above its floor a pin's dot stands, CSS px. */
const STALK = 9;
const LOW = [52, 64, 84];
const HIGH = [176, 190, 214];
const INK = '#0e1218';
const BALLOON = '#f2b880';

export interface ArenaSeat {
  slot: Slot;
  player: number;
  tag: string;
}

export interface Arena {
  setBattle(battle: Battle | null, seats: readonly ArenaSeat[]): void;
  paint(at: number): void;
}

interface Piece {
  poly: [number, number][];
  box: [number, number, number, number];
  depth: number;
  y: number;
}

const mix = (a: readonly number[], b: readonly number[], k: number, dim = 1): string =>
  `rgb(${a.map((v, i) => Math.round((v + (b[i]! - v) * k) * dim)).join(',')})`;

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

export function createArena(canvas: HTMLCanvasElement, pad: () => Pad): Arena {
  const surface: SizedCanvas = sizedCanvas(canvas);
  let battle: Battle | null = null;
  let seats: readonly ArenaSeat[] = [];
  let plate: HTMLCanvasElement | null = null;
  let pieces: Piece[] = [];
  let turned: number | null = null;
  let view: View = { yaw: HOME_YAW, pitch: PITCH, lift: LIFT };
  let fit: Fit = { scale: 1, ox: 0, oy: 0 };

  const colorOf = (slot: number): string =>
    PLAYER_COLORS[(seats.find((s) => s.slot === slot)?.player ?? slot + 1) - 1] ?? '#fff';
  const at = (p: P3): [number, number, number] => {
    const [x, y, d] = project(view, p);
    return [fit.ox + x * fit.scale, fit.oy + y * fit.scale, d];
  };

  const paintPlate = (): void => {
    const { width: w, height: hh, dpr } = surface;
    plate = null;
    pieces = [];
    if (!battle || !w) return;
    const { nodes, edges, balloons } = battle.timeline.scene;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const p = pad();
    view = { yaw: turned ?? HOME_YAW, pitch: PITCH, lift: LIFT };
    const corners: P3[] = nodes.flatMap((n) => [
      [n.x - HALF_ROAD, n.y, n.z - HALF_ROAD],
      [n.x + HALF_ROAD, n.y, n.z + HALF_ROAD],
      [n.x - HALF_ROAD, n.y, n.z + HALF_ROAD],
      [n.x + HALF_ROAD, n.y, n.z - HALF_ROAD],
    ]);
    fit = fitView(
      corners,
      view,
      { width: w, height: hh },
      { top: p.top * dpr, right: p.right * dpr, bottom: p.bottom * dpr, left: p.left * dpr },
    );
    const layer = document.createElement('canvas');
    layer.width = w;
    layer.height = hh;
    const c = layer.getContext('2d');
    if (!c) return;
    const ys = nodes.map((n) => n.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const tone = (y: number): number => (maxY > minY ? (y - minY) / (maxY - minY) : 0.5);
    const trace = (pts: readonly (readonly number[])[]): void => {
      c.beginPath();
      pts.forEach(([x, y], i) => (i ? c.lineTo(x!, y!) : c.moveTo(x!, y!)));
      c.closePath();
    };

    // Every road (an edge of the graph) and every junction (a node), far ones first, each floor on its plate.
    type Part = { pts: [number, number, number][]; y: number; ramp: [P3, P3] | null; plate?: number };
    const parts: Part[] = [];
    const floors = [...new Set(nodes.map((n) => n.elevation))].sort((a, b) => a - b);
    const plates = new Map<number, [number, number, number][]>();
    for (const elevation of floors) {
      const y = median(nodes, elevation);
      // The floor itself, not the ramps that lead to it.
      const flat = nodes.filter((n) => n.elevation === elevation && Math.abs(n.y - y) < 15);
      const reach = HALF_ROAD * 1.6;
      const hull = convexHull(
        flat.flatMap((n) => [
          [n.x - reach, n.z - reach],
          [n.x + reach, n.z - reach],
          [n.x + reach, n.z + reach],
          [n.x - reach, n.z + reach],
        ]),
      );
      const pts = hull.map(([x, z]) => at([x, y, z]));
      plates.set(elevation, pts);
      // Just under the floor's own roads.
      parts.push({ pts, y: y - 1, ramp: null, plate: elevation });
    }
    for (const [ia, ib] of edges) {
      const a = byId.get(ia);
      const b = byId.get(ib);
      if (!a || !b) continue;
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const nx = (-(b.z - a.z) / len) * HALF_ROAD;
      const nz = ((b.x - a.x) / len) * HALF_ROAD;
      const quad: P3[] = [
        [a.x + nx, a.y, a.z + nz],
        [b.x + nx, b.y, b.z + nz],
        [b.x - nx, b.y, b.z - nz],
        [a.x - nx, a.y, a.z - nz],
      ];
      parts.push({
        pts: quad.map(at),
        y: (a.y + b.y) / 2,
        ramp:
          Math.abs(a.y - b.y) > 60
            ? [
                [a.x, a.y, a.z],
                [b.x, b.y, b.z],
              ]
            : null,
      });
    }
    for (const n of nodes) {
      const ring: P3[] = Array.from({ length: 14 }, (_, k) => {
        const ang = (k / 14) * Math.PI * 2;
        return [n.x + Math.cos(ang) * HALF_ROAD, n.y, n.z + Math.sin(ang) * HALF_ROAD];
      });
      parts.push({ pts: ring.map(at), y: n.y, ramp: null });
    }
    const depthOf = (part: Part): number => part.pts.reduce((s, q) => s + q[2], 0) / part.pts.length;
    // Lower floors first, then far to near: a deck covers the ground under it.
    parts.sort((a, b) => a.y - b.y || depthOf(a) - depthOf(b));
    c.lineJoin = 'round';
    for (const part of parts) {
      trace(part.pts);
      if (part.plate !== undefined) {
        // A deck covers what's under it: the higher the floor, the more solid its plate.
        c.globalAlpha = 0.16 + 0.5 * tone(part.y);
        c.fillStyle = mix(LOW, HIGH, tone(part.y), 0.55);
        c.fill();
        c.globalAlpha = 0.55;
        c.strokeStyle = mix(LOW, HIGH, tone(part.y));
        c.lineWidth = 1.2 * dpr;
        c.stroke();
        c.globalAlpha = 1;
        continue;
      }
      const fill = mix(LOW, HIGH, tone(part.y));
      c.fillStyle = fill;
      c.fill();
      c.strokeStyle = fill;
      c.lineWidth = dpr;
      c.stroke();
      const xs = part.pts.map((q) => q[0]);
      const ysS = part.pts.map((q) => q[1]);
      pieces.push({
        poly: part.pts.map(([x, y]) => [x, y]),
        box: [Math.min(...xs), Math.min(...ysS), Math.max(...xs), Math.max(...ysS)],
        depth: depthOf(part),
        y: part.y,
      });
    }
    // Ramps: rungs across them, so a slope reads as one.
    c.strokeStyle = 'rgba(14,18,24,0.5)';
    c.lineWidth = 1.2 * dpr;
    for (const { ramp } of parts) {
      if (!ramp) continue;
      const [a, b] = ramp;
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      const nx = (-(b[2] - a[2]) / len) * HALF_ROAD * 0.8;
      const nz = ((b[0] - a[0]) / len) * HALF_ROAD * 0.8;
      for (let k = 1; k < 6; k++) {
        const u = k / 6;
        const m: P3 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
        const [x0, y0] = at([m[0] + nx, m[1], m[2] + nz]);
        const [x1, y1] = at([m[0] - nx, m[1], m[2] - nz]);
        c.beginPath();
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
        c.stroke();
      }
    }
    // Balloons: small lamp-coloured dots, floating over the road.
    for (const b of balloons) {
      const [x, y] = at([b.x, b.y + 30, b.z]);
      c.beginPath();
      c.arc(x, y, 2.6 * dpr, 0, Math.PI * 2);
      c.fillStyle = BALLOON;
      c.fill();
      c.lineWidth = 0.9 * dpr;
      c.strokeStyle = 'rgba(14,18,24,0.85)';
      c.stroke();
    }
    // Ledge drops: a dashed fall from the ledge to where it lands, with an arrowhead.
    c.strokeStyle = '#e8ecf1';
    c.fillStyle = '#e8ecf1';
    for (const drop of ICICLE_LEDGE_DROPS) {
      const [x0, y0] = at([drop.edge.x, drop.edge.y, drop.edge.z]);
      const [x1, y1] = at([drop.landing.x, drop.landing.y, drop.landing.z]);
      c.lineWidth = 1.6 * dpr;
      c.setLineDash([3 * dpr, 3 * dpr]);
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.stroke();
      c.setLineDash([]);
      const ang = Math.atan2(y1 - y0, x1 - x0);
      const r = 5 * dpr;
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x1 - Math.cos(ang - 0.5) * r, y1 - Math.sin(ang - 0.5) * r);
      c.lineTo(x1 - Math.cos(ang + 0.5) * r, y1 - Math.sin(ang + 0.5) * r);
      c.closePath();
      c.fill();
      c.beginPath();
      c.arc(x0, y0, 2.2 * dpr, 0, Math.PI * 2);
      c.fill();
    }
    // Each floor's name, just inside its plate's near left corner.
    c.font = `600 ${11 * dpr}px "IBM Plex Sans", system-ui, sans-serif`;
    c.textBaseline = 'bottom';
    for (const elevation of floors) {
      const corner = [...(plates.get(elevation) ?? [])].sort((a, b) => a[0] - a[1] - (b[0] - b[1]))[0];
      if (!corner) continue;
      const left: [number, number] = [corner[0] + 8 * dpr, corner[1] + 2 * dpr];
      const label = floorName(elevation).replace(/^./, (ch) => ch.toUpperCase());
      c.fillStyle = 'rgba(14,18,24,0.7)';
      const tw = c.measureText(label).width;
      c.fillRect(left[0] - 4 * dpr, left[1] - 22 * dpr, tw + 8 * dpr, 15 * dpr);
      c.fillStyle = '#c3cad4';
      c.fillText(label, left[0], left[1] - 8.5 * dpr);
    }
    plate = layer;
  };

  /** Whether a higher road nearer the camera covers this point on screen. */
  const underRoad = (x: number, y: number, depth: number, worldY: number): boolean =>
    pieces.some(
      (s) =>
        s.y > worldY + 60 &&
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
    setBattle(next, nextSeats) {
      battle = next;
      seats = nextSeats;
      turned = null;
      paintPlate();
    },
    paint(now) {
      if (surface.takeResized()) paintPlate();
      const { ctx: c, width: w, height: hh, dpr } = surface;
      c.clearRect(0, 0, w, hh);
      if (!plate || !battle) return;
      c.drawImage(plate, 0, 0);
      const samples = battle.timeline.samples;
      const poses = posesAt(samples, now);
      const outBy = (slot: Slot): number => battle!.outs.find((o) => o.slot === slot)?.t ?? Infinity;
      const live = [...poses.entries()].filter(([slot]) => outBy(slot) > now);
      c.lineCap = 'round';
      c.lineJoin = 'round';

      // Trails: the last five seconds, fading; a fall or a ramp shows as one.
      const from = lastAt(samples, now - TRAIL_MS);
      const to = lastAt(samples, now);
      for (const [slot, pose] of live) {
        c.strokeStyle = colorOf(slot);
        c.lineWidth = 2.2 * dpr;
        let prev: { x: number; y: number; z: number } = pose;
        for (let i = to; i >= Math.max(0, from); i--) {
          const k = samples[i]!.karts.find((q) => q.slot === slot);
          if (!k || Math.hypot(k.x - prev.x, k.y - prev.y, k.z - prev.z) > TELEPORT) break;
          c.globalAlpha = 0.06 + 0.6 * Math.max(0, 1 - (now - samples[i]!.t) / TRAIL_MS);
          const [x0, y0] = at([prev.x, prev.y, prev.z]);
          const [x1, y1] = at([k.x, k.y, k.z]);
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
          prev = k;
        }
      }
      c.globalAlpha = 1;

      const ring = (x: number, y: number, k: number, color: string, spokes: boolean): void => {
        c.globalAlpha = 1 - k;
        c.strokeStyle = color;
        c.lineWidth = 2.4 * dpr;
        c.beginPath();
        c.ellipse(x, y, (7 + 20 * k) * dpr, (7 + 20 * k) * dpr * 0.75, 0, 0, Math.PI * 2);
        c.stroke();
        if (spokes) {
          c.lineWidth = 1.8 * dpr;
          for (let s = 0; s < 6; s++) {
            const ang = (s / 6) * Math.PI * 2 + 0.3;
            const r0 = (9 + 8 * k) * dpr;
            const r1 = r0 + 5 * dpr * (1 - k);
            c.beginPath();
            c.moveTo(x + Math.cos(ang) * r0, y + Math.sin(ang) * r0 * 0.75);
            c.lineTo(x + Math.cos(ang) * r1, y + Math.sin(ang) * r1 * 0.75);
            c.stroke();
          }
        }
        c.globalAlpha = 1;
      };
      // Hits, in the colour of whoever fired.
      for (const hit of battle.hits) {
        const age = now - hit.t;
        if (age < 0) break;
        if (age > HIT_MS) continue;
        const pose = posesAt(samples, hit.t).get(hit.on);
        if (!pose) continue;
        const [x, y] = at([pose.x, pose.y, pose.z]);
        ring(x, y - STALK * dpr * 0.5, age / HIT_MS, hit.by === null ? '#ffffff' : colorOf(hit.by), true);
      }
      // A change of floor: a ring where it landed, in its own colour.
      for (const e of battle.escapes) {
        const age = now - e.end;
        if (e.from === e.to || age < 0 || age > LAND_MS) continue;
        const pose = posesAt(samples, e.end).get(e.slot);
        if (!pose) continue;
        const [x, y] = at([pose.x, pose.y, pose.z]);
        ring(x, y, age / LAND_MS, colorOf(e.slot), false);
      }
      // A knockout: a cross where it went out, fading.
      for (const out of battle.outs) {
        const age = now - out.t;
        if (age < 0 || age > OUT_MS) continue;
        const pose = posesAt(samples, out.t).get(out.slot);
        if (!pose) continue;
        const [x, y] = at([pose.x, pose.y, pose.z]);
        const r = 5 * dpr;
        c.globalAlpha = 1 - age / OUT_MS;
        c.strokeStyle = colorOf(out.slot);
        c.lineWidth = 2.6 * dpr;
        c.beginPath();
        c.moveTo(x - r, y - r);
        c.lineTo(x + r, y + r);
        c.moveTo(x + r, y - r);
        c.lineTo(x - r, y + r);
        c.stroke();
        c.globalAlpha = 1;
      }

      // Pins, far ones first.
      const tags: { slot: number; x: number; y: number; faint: boolean }[] = [];
      const order = live
        .map(([slot, pose]) => ({ slot, pose, foot: at([pose.x, pose.y, pose.z]) }))
        .sort((a, b) => a.foot[2] - b.foot[2]);
      for (const { slot, pose, foot } of order) {
        const color = colorOf(slot);
        const [fx, fy, depth] = foot;
        const top = fy - STALK * dpr;
        const hidden = underRoad(fx, fy, depth, pose.y);
        const r = 5.6 * dpr;
        // Which way it's facing, on screen. The game's yaw is 0 facing −z and grows to the left: every
        // kart spawns facing the middle (a kart at +x has a quarter turn, 16384).
        const yaw = (pose.rotation / 32768) * Math.PI;
        const [hx, hy] = at([pose.x - Math.sin(yaw) * 70, pose.y, pose.z - Math.cos(yaw) * 70]);
        const len = Math.hypot(hx - fx, hy - fy) || 1;
        const ux = (hx - fx) / len;
        const uy = (hy - fy) / len;
        c.globalAlpha = hidden ? 0.6 : 1;
        c.beginPath();
        c.ellipse(fx, fy, 4.6 * dpr, 4.6 * dpr * Math.sin(PITCH), 0, 0, Math.PI * 2);
        c.fillStyle = 'rgba(5,7,10,0.55)';
        c.fill();
        c.strokeStyle = color;
        c.lineWidth = 1.8 * dpr;
        c.beginPath();
        c.moveTo(fx, fy);
        c.lineTo(fx, top);
        c.stroke();
        c.lineWidth = 2.6 * dpr;
        c.beginPath();
        c.moveTo(fx + ux * r, top + uy * r);
        c.lineTo(fx + ux * r * 2.3, top + uy * r * 2.3);
        c.stroke();
        c.beginPath();
        c.arc(fx, top, r, 0, Math.PI * 2);
        c.fillStyle = hidden ? 'rgba(14,18,24,0.92)' : color;
        c.fill();
        c.lineWidth = 2 * dpr;
        c.strokeStyle = hidden ? color : 'rgba(14,18,24,0.95)';
        if (hidden) c.setLineDash([2.5 * dpr, 2 * dpr]);
        c.stroke();
        c.setLineDash([]);
        c.globalAlpha = 1;
        tags.push({ slot, x: fx, y: top - r - 5 * dpr, faint: hidden });
      }

      // Tags last, on top: the level in the player's colour. Karts side by side stack their tags.
      const u = dpr;
      c.font = `700 ${12.5 * u}px "Barlow Condensed", "Arial Narrow", sans-serif`;
      c.textBaseline = 'middle';
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      for (const g of [...tags].sort((a, b) => b.y - a.y)) {
        const label = seats.find((s) => s.slot === g.slot)?.tag ?? `P${g.slot + 1}`;
        const bw = c.measureText(label).width + 10 * u;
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

/** A floor's usual height: the median of its nodes' (its ramps run above or below it). */
function median(nodes: readonly { elevation: number; y: number }[], elevation: number): number {
  const ys = nodes.flatMap((n) => (n.elevation === elevation ? [n.y] : [])).sort((a, b) => a - b);
  return ys[Math.floor(ys.length / 2)] ?? 0;
}

/** The convex hull of points in the plane (monotone chain), anticlockwise. */
function convexHull(points: readonly (readonly [number, number])[]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts.map(([x, z]) => [x, z]);
  const cross = (o: readonly number[], a: readonly number[], b: readonly number[]): number =>
    (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const half = (list: readonly (readonly [number, number])[]): [number, number][] => {
    const out: [number, number][] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push([p[0], p[1]]);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}
