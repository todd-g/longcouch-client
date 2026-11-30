import type { Pilot, RaceStatus } from '../../types.ts';
import { SOURCE_COLORS } from '../sources.ts';
import { HALF_WIDTH_M, type Track } from './track.ts';

/*
 * What the mock draws where the game would be: a chase camera behind the
 * pilot's kart on the practice track, turning with it, the line the pilot is
 * holding drawn ahead of it, and a map of the whole loop in the corner. The
 * track is painted once onto a large bitmap (and once small for the map);
 * each frame only copies them under a transform and draws the karts.
 */

export interface PracticeFrame {
  s: number;
  d: number;
  opponents: readonly number[];
  phase: RaceStatus['phase'];
  phaseFrames: number;
  line: 'inside' | 'middle' | 'outside';
  pilot: Pilot;
  boosting: boolean;
  spinning: boolean;
  position: number;
}

export interface PracticeView {
  draw(frame: PracticeFrame): void;
}

const OPPONENT_COLORS = ['#e5484d', '#3b82f6', '#f5c518', '#3fb950', '#ef7ad8', '#a0a8b8', '#ff9a3c'];
const WORLD_PX = 9; // bitmap pixels per metre
const VIEW_M = 64; // metres across the chase view
const MARGIN_M = 30;

interface Painted {
  canvas: HTMLCanvasElement;
  /** Bitmap pixel of a world point. */
  px: (x: number, y: number) => [number, number];
  scale: number;
}

export function createPracticeView(container: HTMLElement, track: Track): PracticeView {
  const canvas = document.createElement('canvas');
  canvas.className = 'dj-practice';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'The practice track, following the kart, with a map of the whole loop');
  container.replaceChildren(canvas);
  const ctx = canvas.getContext('2d');
  let width = 0;
  let height = 0;
  let dpr = 1;
  let last: PracticeFrame | null = null;
  let camAngle: number | null = null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of track.points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }

  const paintTrack = (scale: number, detail: boolean): Painted => {
    const bitmap = document.createElement('canvas');
    bitmap.width = Math.ceil((maxX - minX + MARGIN_M * 2) * scale);
    bitmap.height = Math.ceil((maxY - minY + MARGIN_M * 2) * scale);
    const px = (x: number, y: number): [number, number] => [
      (x - minX + MARGIN_M) * scale,
      (maxY - y + MARGIN_M) * scale,
    ];
    const c = bitmap.getContext('2d');
    if (!c) return { canvas: bitmap, px, scale };
    const loop = (d: number): void => {
      c.beginPath();
      for (let i = 0; i <= track.points.length; i += 2) {
        const at = track.place((i / track.points.length) * track.length, d);
        const [x, y] = px(at.x, at.y);
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
    };
    const road = HALF_WIDTH_M * 2 * scale;
    c.lineJoin = 'round';
    if (!detail) {
      loop(0);
      c.strokeStyle = 'rgba(232,236,241,0.5)';
      c.lineWidth = Math.max(3, road * 0.9);
      c.stroke();
      return { canvas: bitmap, px, scale };
    }
    c.fillStyle = '#0d1a13';
    c.fillRect(0, 0, bitmap.width, bitmap.height);
    // Mown stripes on the grass, so turning reads as turning.
    c.fillStyle = 'rgba(95,210,122,0.035)';
    for (let x = 0; x < bitmap.width; x += 6 * scale) c.fillRect(x, 0, 3 * scale, bitmap.height);
    loop(0);
    c.strokeStyle = '#173022';
    c.lineWidth = road * 1.7;
    c.stroke();
    // Kerbs: white, then red dashes over it.
    c.strokeStyle = '#e8ecf1';
    c.lineWidth = road + 1.6 * scale;
    c.stroke();
    c.strokeStyle = '#e5484d';
    c.setLineDash([1.6 * scale, 1.6 * scale]);
    c.stroke();
    c.setLineDash([]);
    c.strokeStyle = '#2b3442';
    c.lineWidth = road;
    c.stroke();
    // Tarmac grain and the centre dashes.
    c.strokeStyle = 'rgba(232,236,241,0.05)';
    c.lineWidth = road * 0.55;
    c.stroke();
    c.strokeStyle = 'rgba(232,236,241,0.22)';
    c.lineWidth = Math.max(1, 0.18 * scale);
    c.setLineDash([2.4 * scale, 3 * scale]);
    c.stroke();
    c.setLineDash([]);
    // The start line: a chequered strip across the road.
    const cells = 8;
    for (let i = 0; i < cells; i++) {
      for (let row = 0; row < 2; row++) {
        const p = track.place(row * 0.7, -1 + (2 * i + 1) / cells);
        const [x, y] = px(p.x, p.y);
        c.save();
        c.translate(x, y);
        c.rotate(-p.heading);
        c.fillStyle = (i + row) % 2 ? '#e8ecf1' : '#0e1218';
        c.fillRect(-0.35 * scale, -road / cells / 2, 0.7 * scale, road / cells);
        c.restore();
      }
    }
    // Item boxes: a row across the road.
    for (const box of track.itemBoxes) {
      for (const dd of [-0.6, 0, 0.6]) {
        const p = track.place(box, dd);
        const [x, y] = px(p.x, p.y);
        const size = 1.3 * scale;
        c.save();
        c.translate(x, y);
        c.rotate(Math.PI / 4 - p.heading);
        c.fillStyle = 'rgba(245,197,24,0.25)';
        c.fillRect(-size * 0.8, -size * 0.8, size * 1.6, size * 1.6);
        c.fillStyle = '#f5c518';
        c.fillRect(-size / 2, -size / 2, size, size);
        c.restore();
      }
    }
    return { canvas: bitmap, px, scale };
  };

  const world = paintTrack(WORLD_PX, true);
  let map: Painted | null = null;

  const resize = (): void => {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (w === width && h === height) return;
    width = w;
    height = h;
    canvas.width = w;
    canvas.height = h;
    const mapW = w * 0.24;
    map = paintTrack(mapW / (maxX - minX + MARGIN_M * 2), false);
    if (last) draw(last);
  };

  const kart = (
    c: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    color: string,
    size: number,
  ): void => {
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    c.beginPath();
    c.moveTo(size, 0);
    c.lineTo(-size * 0.75, size * 0.7);
    c.lineTo(-size * 0.4, 0);
    c.lineTo(-size * 0.75, -size * 0.7);
    c.closePath();
    c.lineWidth = size * 0.22;
    c.strokeStyle = 'rgba(5,7,10,0.85)';
    c.stroke();
    c.fillStyle = color;
    c.fill();
    c.restore();
  };

  const banner = (c: CanvasRenderingContext2D, text: string, color: string, size: number): void => {
    c.save();
    c.font = `700 ${Math.round(height * size)}px 'Barlow Condensed', 'Arial Narrow', sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.lineWidth = Math.max(6, height * size * 0.12);
    c.strokeStyle = 'rgba(5,7,10,0.9)';
    c.strokeText(text, width / 2, height * 0.42);
    c.fillStyle = color;
    c.fillText(text, width / 2, height * 0.42);
    c.restore();
  };

  function draw(frame: PracticeFrame): void {
    last = frame;
    if (!ctx || !width) return;
    const c = ctx;
    const color = SOURCE_COLORS[frame.pilot];
    const me = track.place(frame.s, frame.d);
    const [mx, my] = world.px(me.x, me.y);
    // The camera turns with the track, eased so it doesn't shake.
    const want = me.heading;
    if (camAngle === null) camAngle = want;
    let delta = want - camAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    camAngle += delta * 0.12;
    const zoom = width / (VIEW_M * WORLD_PX);

    c.fillStyle = '#0d1a13';
    c.fillRect(0, 0, width, height);
    c.save();
    c.translate(width / 2, height * 0.66);
    c.scale(zoom, zoom);
    c.rotate(camAngle - Math.PI / 2);
    c.translate(-mx, -my);
    c.drawImage(world.canvas, 0, 0);

    // The line the pilot holds, from the kart to 36 m ahead.
    if (frame.phase === 'racing' && frame.pilot !== 'human') {
      c.save();
      c.strokeStyle = color;
      c.globalAlpha = 0.85;
      c.lineWidth = 0.45 * WORLD_PX;
      c.lineCap = 'round';
      c.setLineDash([0.9 * WORLD_PX, 1.1 * WORLD_PX]);
      c.beginPath();
      for (let ahead = 1.5; ahead <= 36; ahead += 1.5) {
        const k = track.curvatureAhead(frame.s + ahead, 2, 14);
        const side = Math.abs(k) < 0.004 ? 0 : Math.sign(k);
        const target = frame.line === 'inside' ? 0.6 * side : frame.line === 'outside' ? -0.55 * side : 0;
        const p = track.place(frame.s + ahead, frame.d + (target - frame.d) * Math.min(1, ahead / 16));
        const [x, y] = world.px(p.x, p.y);
        if (ahead === 1.5) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.stroke();
      c.restore();
    }

    const size = 1.25 * WORLD_PX;
    frame.opponents.forEach((s, i) => {
      const p = track.place(s, ((i % 3) - 1) * 0.45);
      const [x, y] = world.px(p.x, p.y);
      kart(c, x, y, -p.heading, OPPONENT_COLORS[i] ?? '#a0a8b8', size);
    });
    // The pilot's kart: ringed in the pilot's colour, glowing on a boost.
    c.beginPath();
    c.arc(mx, my, size * 1.9, 0, Math.PI * 2);
    c.fillStyle = frame.boosting ? 'rgba(255,154,60,0.3)' : 'rgba(232,236,241,0.08)';
    c.fill();
    c.lineWidth = 0.3 * WORLD_PX;
    c.strokeStyle = color;
    c.stroke();
    kart(c, mx, my, -me.heading + (frame.spinning ? frame.phaseFrames * 0.45 : 0), '#ffffff', size * 1.2);
    c.restore();

    // The map: the whole loop, every kart a dot.
    if (map) {
      const pad = 10 * dpr;
      const mw = map.canvas.width;
      const mh = map.canvas.height;
      const x0 = width - mw - pad;
      const y0 = pad;
      c.fillStyle = 'rgba(5,7,10,0.62)';
      c.beginPath();
      c.roundRect(x0 - 4 * dpr, y0 - 4 * dpr, mw + 8 * dpr, mh + 8 * dpr, 6 * dpr);
      c.fill();
      c.drawImage(map.canvas, x0, y0);
      const dot = (s: number, fill: string, r: number): void => {
        const p = track.place(s, 0);
        const [x, y] = map!.px(p.x, p.y);
        c.beginPath();
        c.arc(x0 + x, y0 + y, r, 0, Math.PI * 2);
        c.fillStyle = fill;
        c.fill();
      };
      frame.opponents.forEach((s, i) => dot(s, OPPONENT_COLORS[i] ?? '#a0a8b8', 2.6 * dpr));
      dot(frame.s, '#05070a', 5.5 * dpr);
      dot(frame.s, color, 4 * dpr);
    }

    if (frame.phase === 'countdown') {
      const left = 3 - Math.floor(frame.phaseFrames / 60);
      banner(c, left > 0 ? String(left) : 'GO!', left > 0 ? '#f5c518' : '#5fd27a', 0.3);
    } else if (frame.phase === 'racing' && frame.phaseFrames < 45) banner(c, 'GO!', '#5fd27a', 0.3);
    else if (frame.phase === 'finished' && frame.phaseFrames < 150) banner(c, 'FINISH', '#e8ecf1', 0.2);
    else if (frame.phase === 'menus') banner(c, 'Picking the race', 'rgba(232,236,241,0.9)', 0.09);
    else if (frame.phase === 'booting') banner(c, 'Starting', 'rgba(232,236,241,0.9)', 0.09);
  }

  new ResizeObserver(resize).observe(canvas);
  return { draw };
}
