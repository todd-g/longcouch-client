/*
 * The court beside the video for the Mario Tennis Dojo (/dojo/live?game=tennis),
 * seen from behind the near baseline like the game's own camera, so the
 * near player is at the bottom in both. Drawn from the game's own lines
 * (game/tennis/memory.ts TENNIS_COURT): the doubles alleys, the service
 * boxes, the net.
 *
 * On it, each CouchBot as a pin in its player's colour with a tag naming its
 * level; the ball at its height over its shadow, with its path over the
 * last moment; and a ring where it last came down, which stays until the
 * next serve when it ended the point. The court is drawn once per size; a
 * frame draws only what moves.
 */
import { type SizedCanvas, sizedCanvas } from '../../ui/dom.ts';
import { TENNIS_COURT as COURT } from '../../game/tennis/memory.ts';
import { PLAYER_COLORS } from '../map.ts';
import { lastAt } from '../timeline.ts';
import { type Sample, type Slot, type TennisSet, pointIndexAt, sampleAt } from './match.ts';
import type { TennisSeat } from './words.ts';

export interface Pad {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Court {
  setMatch(set: TennisSet | null, seats: readonly TennisSeat[]): void;
  paint(at: number): void;
}

/** What's on the canvas, in court units: a little room behind each baseline and beside each alley. */
const HALF_W = COURT.doublesSidelineX + 70;
const HALF_L = COURT.baselineZ + 190;
/** Depth squash and the far end's narrowing: a gentle broadcast angle. */
const SQUASH = 0.56;
const NARROW = 0.22;
/** Heights are drawn this much of their length. */
const LIFT = 0.75;
const TRAIL_MS = 700;
/** The ball moved this far between two samples (court units): it was put somewhere new, not hit there. */
const TELEPORT = 250;
const BOUNCE_MS = 2200;
const SURROUND = '#1a2a2b';
const SURFACE = '#22443d';
const LINES = 'rgba(232, 238, 244, 0.82)';
const BALL = '#dff26b';
const INK = '#0e1218';
const TAG_FULL_PX = 300;
const SLOTS: readonly Slot[] = [0, 1];

const mix = (a: number, b: number, k: number): number => a + (b - a) * k;

export function createCourt(canvas: HTMLCanvasElement, pad: () => Pad): Court {
  const sized: SizedCanvas = sizedCanvas(canvas);
  const c = sized.ctx;
  let set: TennisSet | null = null;
  let seats: readonly TennisSeat[] = [];
  let back: HTMLCanvasElement | null = null;
  // World → device px: x across, z toward the camera, y up.
  let scale = 1;
  let cx = 0;
  let cy = 0;

  const fit = (): void => {
    const dpr = sized.dpr;
    const p = pad();
    const w = sized.width - (p.left + p.right) * dpr;
    const h = sized.height - (p.top + p.bottom) * dpr;
    // The near end is widest: (1 + NARROW) of the court's width.
    scale = Math.max(0.01, Math.min(w / (2 * HALF_W * (1 + NARROW)), h / (2 * HALF_L * SQUASH)));
    cx = p.left * dpr + w / 2;
    cy = p.top * dpr + h / 2;
  };
  const at = (x: number, y: number, z: number): [number, number] => {
    const k = 1 + NARROW * (z / HALF_L);
    return [cx + x * scale * k, cy + z * SQUASH * scale - y * LIFT * scale * k];
  };

  const line = (g: CanvasRenderingContext2D, x0: number, z0: number, x1: number, z1: number): void => {
    const [ax, ay] = at(x0, 0, z0);
    const [bx, by] = at(x1, 0, z1);
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
  };
  const quad = (g: CanvasRenderingContext2D, hw: number, hl: number): void => {
    const corners = [at(-hw, 0, -hl), at(hw, 0, -hl), at(hw, 0, hl), at(-hw, 0, hl)];
    g.beginPath();
    corners.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
  };

  /** The court itself, drawn once per size. */
  const drawCourt = (): void => {
    back ??= document.createElement('canvas');
    back.width = sized.width;
    back.height = sized.height;
    const g = back.getContext('2d');
    if (!g) return;
    const dpr = sized.dpr;
    g.clearRect(0, 0, back.width, back.height);
    quad(g, HALF_W, HALF_L);
    g.fillStyle = SURROUND;
    g.fill();
    quad(g, COURT.doublesSidelineX, COURT.baselineZ);
    g.fillStyle = SURFACE;
    g.fill();
    g.strokeStyle = LINES;
    g.lineWidth = 1.4 * dpr;
    g.lineCap = 'round';
    g.beginPath();
    const { baselineZ: L, serviceLineZ: S, singlesSidelineX: W, doublesSidelineX: D } = COURT;
    for (const side of [-1, 1]) {
      line(g, -D, side * L, D, side * L); // baseline
      line(g, side * D, -L, side * D, L); // doubles sideline
      line(g, side * W, -L, side * W, L); // singles sideline
      line(g, -W, side * S, W, side * S); // service line
      line(g, 0, side * L, 0, side * (L - 14)); // centre mark
    }
    line(g, 0, -S, 0, S); // centre service line
    g.stroke();
    // The net: a band from post to post, a hand's height up.
    const postL = at(-D - 18, 0, 0);
    const postR = at(D + 18, 0, 0);
    const topL = at(-D - 18, 34, 0);
    const topR = at(D + 18, 34, 0);
    g.beginPath();
    g.moveTo(postL[0], postL[1]);
    g.lineTo(postR[0], postR[1]);
    g.lineTo(topR[0], topR[1]);
    g.lineTo(topL[0], topL[1]);
    g.closePath();
    g.fillStyle = 'rgba(14, 18, 24, 0.55)';
    g.fill();
    g.strokeStyle = 'rgba(232, 238, 244, 0.9)';
    g.lineWidth = 1.8 * dpr;
    g.beginPath();
    g.moveTo(topL[0], topL[1]);
    g.lineTo(topR[0], topR[1]);
    g.stroke();
    g.lineWidth = 2.2 * dpr;
    g.strokeStyle = '#c3cad4';
    g.beginPath();
    for (const [p, top] of [
      [postL, topL],
      [postR, topR],
    ] as const) {
      g.moveTo(p[0], p[1]);
      g.lineTo(top[0], top[1]);
    }
    g.stroke();
  };

  /** Where the ball or a player was at `t`, between two samples. */
  const lerp = (samples: readonly Sample[], t: number, pick: (s: Sample) => readonly number[]): number[] => {
    const i = sampleAt(samples, t);
    const a = samples[i]!;
    const b = samples[i + 1];
    if (!b || b.t <= a.t || t <= a.t) return [...pick(a)];
    const k = Math.min(1, (t - a.t) / (b.t - a.t));
    const pa = pick(a);
    const pb = pick(b);
    return pa.map((v, j) => mix(v, pb[j]!, k));
  };

  const colorOf = (slot: number): string =>
    PLAYER_COLORS[(seats.find((s) => s.slot === slot)?.player ?? slot + 1) - 1] ?? '#fff';

  return {
    setMatch(next, nextSeats) {
      set = next;
      seats = nextSeats;
    },
    paint(now) {
      const resized = sized.takeResized();
      if (!set || !sized.width) return;
      if (resized || !back) {
        fit();
        drawCourt();
      }
      const dpr = sized.dpr;
      c.clearRect(0, 0, sized.width, sized.height);
      if (back) c.drawImage(back, 0, 0);
      const { samples } = set.timeline;
      if (!samples.length) return;

      // Where the ball came down: the last bounce fades; the one that ended a point stays till the next serve.
      const i = pointIndexAt(set, now);
      const done = set.points[i];
      const next = set.points[i + 1];
      const between = !!done && (!next || now < next.serveT);
      const recent = lastAt(set.bounces, now);
      for (let b = recent; b >= 0 && b > recent - 3; b--) {
        const bounce = set.bounces[b]!;
        const age = now - bounce.t;
        const final = between && done && bounce.t <= done.t && bounce.t > (done.strokes.at(-1)?.t ?? Infinity);
        if (age > BOUNCE_MS && !final) continue;
        const fade = final ? 1 : 1 - age / BOUNCE_MS;
        const [x, y] = at(bounce.x, 0, bounce.z);
        const k = 1 + NARROW * (bounce.z / HALF_L);
        c.globalAlpha = Math.max(0, fade);
        c.strokeStyle = BALL;
        c.lineWidth = 1.6 * dpr;
        c.beginPath();
        c.ellipse(x, y, 7 * dpr * k, 7 * dpr * k * SQUASH, 0, 0, Math.PI * 2);
        c.stroke();
      }
      c.globalAlpha = 1;

      // Players: a shadow on the court, a stalk, the dot in its colour, then the tag.
      const tags: { slot: number; x: number; y: number }[] = [];
      const r = 6.5 * dpr;
      const people = SLOTS.map((slot) => ({ slot, p: lerp(samples, now, (s) => s.players[slot]) })).sort(
        (a, b) => a.p[2]! - b.p[2]!,
      );
      for (const { slot, p } of people) {
        const [fx, fy] = at(p[0]!, 0, p[2]!);
        const [x, top] = at(p[0]!, 70, p[2]!);
        const color = colorOf(slot);
        c.beginPath();
        c.ellipse(fx, fy, r * 1.1, r * 1.1 * SQUASH, 0, 0, Math.PI * 2);
        c.fillStyle = 'rgba(5, 7, 10, 0.5)';
        c.fill();
        c.strokeStyle = color;
        c.lineWidth = 2 * dpr;
        c.beginPath();
        c.moveTo(fx, fy);
        c.lineTo(x, top);
        c.stroke();
        c.beginPath();
        c.arc(x, top, r, 0, Math.PI * 2);
        c.fillStyle = color;
        c.fill();
        c.lineWidth = 2 * dpr;
        c.strokeStyle = 'rgba(14, 18, 24, 0.95)';
        c.stroke();
        tags.push({ slot, x, y: top - r - 5 * dpr });
      }

      // The ball: its path over the last moment, its shadow, then the ball at its height. The path
      // breaks where the ball jumps (a new point's ball, the game's replay cutting).
      const path: number[][] = [];
      const from = sampleAt(samples, now - TRAIL_MS);
      const to = sampleAt(samples, now);
      for (let s = from; s <= to; s++) path.push([...samples[s]!.ball]);
      const ball = lerp(samples, now, (s) => s.ball);
      path.push(ball);
      const [bx, by] = at(ball[0]!, ball[1]!, ball[2]!);
      if (path.length > 1) {
        c.lineCap = 'round';
        c.strokeStyle = BALL;
        c.lineWidth = 2 * dpr;
        for (let s = 1; s < path.length; s++) {
          const [ax, ay, az] = path[s - 1]!;
          const [x1, y1, z1] = path[s]!;
          if (Math.hypot(x1! - ax!, y1! - ay!, z1! - az!) > TELEPORT) continue;
          c.globalAlpha = (s / path.length) * 0.7;
          const [px, py] = at(ax!, ay!, az!);
          const [qx, qy] = at(x1!, y1!, z1!);
          c.beginPath();
          c.moveTo(px, py);
          c.lineTo(qx, qy);
          c.stroke();
        }
        c.globalAlpha = 1;
      }
      const [sx, sy] = at(ball[0]!, 0, ball[2]!);
      const k = 1 + NARROW * (ball[2]! / HALF_L);
      c.beginPath();
      c.ellipse(sx, sy, 4 * dpr * k, 4 * dpr * k * SQUASH, 0, 0, Math.PI * 2);
      c.fillStyle = 'rgba(5, 7, 10, 0.6)';
      c.fill();
      c.beginPath();
      c.arc(bx, by, 4.2 * dpr * k, 0, Math.PI * 2);
      c.fillStyle = BALL;
      c.fill();
      c.lineWidth = 1.2 * dpr;
      c.strokeStyle = INK;
      c.stroke();

      // Tags last, on top: the level in the player's colour.
      const span = 2 * COURT.doublesSidelineX * scale;
      const u = dpr * Math.min(1, Math.max(0.84, span / (TAG_FULL_PX * dpr)));
      c.font = `700 ${12.5 * u}px "Barlow Condensed", "Arial Narrow", sans-serif`;
      c.textBaseline = 'middle';
      for (const g of tags) {
        const label = seats.find((s) => s.slot === g.slot)?.name.toUpperCase() ?? `P${g.slot + 1}`;
        const bw = c.measureText(label).width + 10 * u;
        const bh = 16 * u;
        const x = g.x - bw / 2;
        const y = g.y - bh;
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
    },
  };
}
