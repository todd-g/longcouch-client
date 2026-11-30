import type { ArenaMap, Balloon, BattleStatus, Fighter, Shot } from '../../battle-types.ts';
import type { Pilot } from '../../types.ts';
import { BALLOON_COLORS, botOf, convexHull, fighterColors, healthPips, weaponLabel } from '../battle.ts';
import { SOURCE_COLORS } from '../sources.ts';

/*
 * What the battle mock draws where the game would be: a camera over the bot's
 * kart on the practice pyramid, turning with it (two bots: the game's split
 * screen, a camera over each, Bot 1 on top). The three tiers are painted
 * once onto a bitmap (ice plates, darker walls, striped ramps); each frame
 * only copies it under a transform and draws balloons, karts and shots, plus
 * the bot's health and weapon in the corner the way the game shows them.
 */

export interface BattleFrame {
  phase: BattleStatus['phase'];
  phaseFrames: number;
  fighters: readonly Fighter[];
  balloons: readonly Balloon[];
  shots: readonly Shot[];
  pilot: Pilot;
  /** Our bots in slot order; a colour rings each on a split screen (null: its pilot's colour). */
  bots?: readonly { slot: number; color: string | null }[];
  /** Two players: the game draws one view above the other. */
  split?: boolean;
  shielded: readonly boolean[];
  spinning: readonly boolean[];
}

export interface BattleView {
  draw(frame: BattleFrame): void;
}

const PX = 0.5; // bitmap pixels per unit
const HALF = 1320; // units from the centre to the bitmap's edge
const VIEW = 1150; // units across the camera's view
const PLATES = ['#55809f', '#7ea8c4', '#b0cfe3'];
const EDGE = 'rgba(8,18,30,0.75)';

export function createBattleView(container: HTMLElement, arena: ArenaMap): BattleView {
  const canvas = document.createElement('canvas');
  canvas.className = 'dj-practice';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'The practice arena, following the bot’s kart');
  container.replaceChildren(canvas);
  const ctx = canvas.getContext('2d');
  let width = 0;
  let height = 0;
  let dpr = 1;
  let last: BattleFrame | null = null;

  const px = (x: number, z: number): [number, number] => [(x + HALF) * PX, (z + HALF) * PX];

  const paintArena = (): HTMLCanvasElement => {
    const bitmap = document.createElement('canvas');
    bitmap.width = bitmap.height = Math.ceil(HALF * 2 * PX);
    const c = bitmap.getContext('2d');
    if (!c) return bitmap;
    c.fillStyle = '#1a2d40';
    c.fillRect(0, 0, bitmap.width, bitmap.height);
    // Frost on the outer floor, so turning reads as turning.
    c.strokeStyle = 'rgba(200,225,245,0.07)';
    c.lineWidth = 2;
    for (let i = -HALF * 2; i < HALF * 2; i += 120) {
      c.beginPath();
      const [x0, y0] = px(i, -HALF);
      const [x1, y1] = px(i + HALF * 2, HALF);
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.stroke();
    }
    const levels = [...new Set(arena.nodes.map((n) => n.level))].sort((a, b) => a - b);
    const grow = [190, 140, 120];
    for (const level of levels) {
      const hull = convexHull(arena.nodes.filter((n) => n.level === level));
      if (hull.length < 3) continue;
      const cx = hull.reduce((a, p) => a + p.x, 0) / hull.length;
      const cz = hull.reduce((a, p) => a + p.z, 0) / hull.length;
      const by = grow[level] ?? 120;
      c.beginPath();
      hull.forEach((p, i) => {
        const r = Math.hypot(p.x - cx, p.z - cz) || 1;
        const [x, y] = px(cx + (p.x - cx) * (1 + by / r), cz + (p.z - cz) * (1 + by / r));
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      });
      c.closePath();
      c.save();
      c.shadowColor = 'rgba(0,0,0,0.55)';
      c.shadowBlur = 18;
      c.shadowOffsetY = 6;
      c.fillStyle = PLATES[level] ?? PLATES[2]!;
      c.fill();
      c.restore();
      c.lineWidth = 6;
      c.strokeStyle = EDGE;
      c.stroke();
      c.lineWidth = 2;
      c.strokeStyle = 'rgba(235,245,255,0.45)';
      c.stroke();
    }
    // Ramps: striped bands between levels.
    const byId = new Map(arena.nodes.map((n) => [n.id, n]));
    for (const [a, b] of arena.links) {
      const na = byId.get(a);
      const nb = byId.get(b);
      if (!na || !nb || na.level === nb.level) continue;
      const [x0, y0] = px(na.x, na.z);
      const [x1, y1] = px(nb.x, nb.z);
      c.save();
      c.lineCap = 'butt';
      c.strokeStyle = '#d9ebf7';
      c.lineWidth = 150 * PX;
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.stroke();
      c.strokeStyle = 'rgba(40,70,100,0.35)';
      c.setLineDash([10, 10]);
      c.stroke();
      c.restore();
    }
    return bitmap;
  };

  const world = paintArena();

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
    if (last) draw(last);
  };

  const arrow = (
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
    c.lineTo(-size * 0.75, size * 0.72);
    c.lineTo(-size * 0.4, 0);
    c.lineTo(-size * 0.75, -size * 0.72);
    c.closePath();
    c.lineWidth = size * 0.24;
    c.strokeStyle = 'rgba(5,7,10,0.9)';
    c.stroke();
    c.fillStyle = color;
    c.fill();
    c.restore();
  };

  /** A view of the game: the whole canvas, or one half of a split screen. */
  interface Viewport {
    /** The kart the camera follows. */
    slot: number | null;
    /** Its ring: a bot's colour on a split screen, else its pilot's. */
    ring: string;
    top: number;
    height: number;
  }

  const banner = (c: CanvasRenderingContext2D, v: Viewport, text: string, color: string, size: number): void => {
    // Sized to the whole screen, so a split screen's two halves shout no louder than one.
    const px = Math.round(Math.min(height * size, v.height * 0.5));
    c.save();
    c.font = `700 ${px}px 'Barlow Condensed', 'Arial Narrow', sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.lineWidth = Math.max(6, px * 0.12);
    c.strokeStyle = 'rgba(5,7,10,0.9)';
    const y = v.top + v.height * 0.42;
    c.strokeText(text, width / 2, y);
    c.fillStyle = color;
    c.fillText(text, width / 2, y);
    c.restore();
  };

  /** Where each view's camera is and which way it faces (null until it first finds its kart). */
  interface Cam {
    angle: number | null;
    x: number;
    z: number;
  }
  const cams: Cam[] = [
    { angle: null, x: 0, z: 0 },
    { angle: null, x: 0, z: 0 },
  ];

  function drawView(c: CanvasRenderingContext2D, frame: BattleFrame, v: Viewport, cam: Cam): void {
    const colors = fighterColors(frame.fighters);
    const ringOf = new Map((frame.bots ?? []).map((b) => [b.slot, b.color]));
    const me = frame.fighters.find((f) => f.slot === v.slot) ?? null;
    // The camera follows its kart; once it's out, it eases to the middle.
    const focus = me && !me.out ? me : { x: 0, z: 0, heading: cam.angle ?? 0 };
    cam.x += (focus.x - cam.x) * 0.2;
    cam.z += (focus.z - cam.z) * 0.2;
    if (cam.angle === null) cam.angle = focus.heading;
    let delta = focus.heading - cam.angle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    cam.angle += delta * 0.1;
    const camAngle = cam.angle;
    const zoom = width / (VIEW * PX);

    c.save();
    c.beginPath();
    c.rect(0, v.top, width, v.height);
    c.clip();
    c.fillStyle = '#1a2d40';
    c.fillRect(0, v.top, width, v.height);
    c.save();
    c.translate(width / 2, v.top + v.height * 0.62);
    c.scale(zoom, zoom);
    c.rotate(-camAngle);
    const [cx, cy] = px(cam.x, cam.z);
    c.translate(-cx, -cy);
    c.drawImage(world, 0, 0);

    // Balloons: a bobbing ball on a string; a faint ring while it comes back.
    const bob = Math.sin(frame.phaseFrames / 14) * 3;
    for (const b of frame.balloons) {
      const [x, y] = px(b.x, b.z);
      const color = BALLOON_COLORS[b.color];
      if (!b.ready) {
        c.beginPath();
        c.arc(x, y, 30 * PX, 0, Math.PI * 2);
        c.strokeStyle = color;
        c.globalAlpha = 0.35;
        c.lineWidth = 3;
        c.stroke();
        c.globalAlpha = 1;
        continue;
      }
      c.beginPath();
      c.ellipse(x, y + 4, 26 * PX, 12 * PX, 0, 0, Math.PI * 2);
      c.fillStyle = 'rgba(0,0,0,0.25)';
      c.fill();
      c.beginPath();
      c.arc(x, y - 10 + bob, 34 * PX, 0, Math.PI * 2);
      c.fillStyle = color;
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = 'rgba(5,7,10,0.6)';
      c.stroke();
      c.beginPath();
      c.arc(x - 6, y - 16 + bob, 8 * PX, 0, Math.PI * 2);
      c.fillStyle = 'rgba(255,255,255,0.55)';
      c.fill();
    }

    // Shots.
    for (const s of frame.shots) {
      const [x, y] = px(s.x, s.z);
      const owner = ringOf.get(s.owner) ?? colors.get(s.owner) ?? '#ffffff';
      if (s.kind === 'mine') {
        c.save();
        c.translate(x, y);
        c.rotate(frame.phaseFrames / 30);
        c.fillStyle = BALLOON_COLORS.green;
        c.strokeStyle = 'rgba(5,7,10,0.85)';
        c.lineWidth = 2;
        c.beginPath();
        for (let i = 0; i < 8; i++) {
          const r = i % 2 ? 9 : 16;
          const a = (i / 8) * Math.PI * 2;
          c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
        continue;
      }
      c.beginPath();
      c.arc(x, y, s.kind === 'homing missile' ? 16 : 12, 0, Math.PI * 2);
      c.fillStyle = s.kind === 'homing missile' ? 'rgba(255,90,95,0.35)' : 'rgba(255,154,60,0.3)';
      c.fill();
      c.beginPath();
      c.arc(x, y, 6, 0, Math.PI * 2);
      c.fillStyle = owner;
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = '#ff5a5f';
      c.stroke();
    }

    // Karts: our bots ringed, a yellow bubble for a shield.
    const size = 46 * PX;
    for (const f of [...frame.fighters].sort((a, b) => a.level - b.level)) {
      const [x, y] = px(f.x, f.z);
      const color = colors.get(f.slot) ?? '#a0a8b8';
      if (f.out) {
        c.globalAlpha = 0.4;
        arrow(c, x, y, f.heading - Math.PI / 2, '#6b7585', size);
        c.globalAlpha = 1;
        continue;
      }
      if (frame.shielded[f.slot]) {
        c.beginPath();
        c.arc(x, y, size * 1.7, 0, Math.PI * 2);
        c.fillStyle = 'rgba(255,210,63,0.18)';
        c.fill();
        c.lineWidth = 3;
        c.strokeStyle = BALLOON_COLORS.yellow;
        c.stroke();
      }
      if (f.role === 'bot') {
        c.beginPath();
        c.arc(x, y, size * 1.5, 0, Math.PI * 2);
        c.lineWidth = 4;
        c.strokeStyle = ringOf.get(f.slot) ?? v.ring;
        c.stroke();
      }
      const spin = frame.spinning[f.slot] ? frame.phaseFrames * 0.5 : 0;
      arrow(c, x, y, f.heading - Math.PI / 2 + spin, color, f.role === 'bot' ? size * 1.15 : size);
    }
    // Names, upright whatever the camera's angle: everyone but the kart this view follows.
    c.font = `600 ${Math.round(13 / zoom)}px 'IBM Plex Sans', system-ui, sans-serif`;
    c.textAlign = 'center';
    for (const f of frame.fighters) {
      if (f.out || f.slot === v.slot) continue;
      const [x, y] = px(f.x, f.z);
      c.save();
      c.translate(x, y);
      c.rotate(camAngle);
      c.lineWidth = 4 / zoom;
      c.strokeStyle = 'rgba(5,7,10,0.85)';
      c.strokeText(f.name, 0, -size * 1.6);
      c.fillStyle = ringOf.get(f.slot) ?? colors.get(f.slot) ?? '#ffffff';
      c.fillText(f.name, 0, -size * 1.6);
      c.restore();
    }
    c.restore();

    // The game's own corner: this kart's health and weapon.
    if (me) {
      const pad = 12 * dpr;
      const top = v.top + pad;
      const pips = healthPips(me.health, me.maxHealth);
      const pip = 11 * dpr;
      c.fillStyle = 'rgba(5,7,10,0.6)';
      c.beginPath();
      c.roundRect(pad - 6 * dpr, top - 6 * dpr, pips.total * (pip + 3 * dpr) + 12 * dpr, 46 * dpr, 6 * dpr);
      c.fill();
      for (let i = 0; i < pips.total; i++) {
        c.fillStyle =
          i < pips.lit
            ? pips.level === 'critical'
              ? '#ff6b6b'
              : pips.level === 'low'
                ? '#ffc857'
                : '#e8ecf1'
            : 'rgba(232,236,241,0.15)';
        c.fillRect(pad + i * (pip + 3 * dpr), top, pip, pip);
      }
      c.font = `700 ${Math.round(15 * dpr)}px 'Barlow Condensed', 'Arial Narrow', sans-serif`;
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillStyle = '#e8ecf1';
      c.fillText(weaponLabel(me.weapon, me.ammo).toUpperCase(), pad, top + pip + 6 * dpr);
    }

    if (frame.phase === 'countdown') {
      const left = 3 - Math.floor(frame.phaseFrames / 60);
      banner(c, v, left > 0 ? String(left) : 'GO!', left > 0 ? '#f5c518' : '#5fd27a', 0.3);
    } else if (frame.phase === 'fighting' && frame.phaseFrames < 45) banner(c, v, 'GO!', '#5fd27a', 0.3);
    else if (frame.phase === 'finished' && frame.phaseFrames < 150)
      banner(c, v, me?.place === 1 ? 'WINNER' : 'OUT', me?.place === 1 ? '#f5c518' : '#e8ecf1', 0.2);
    else if (frame.phase === 'fighting' && me?.out) banner(c, v, 'OUT', 'rgba(232,236,241,0.9)', 0.12);
    else if (frame.phase === 'menus') banner(c, v, 'Picking the arena', 'rgba(232,236,241,0.9)', 0.09);
    else if (frame.phase === 'booting') banner(c, v, 'Starting', 'rgba(232,236,241,0.9)', 0.09);
    c.restore();
  }

  function draw(frame: BattleFrame): void {
    last = frame;
    if (!ctx || !width) return;
    const c = ctx;
    const bots = frame.bots ?? [];
    if (frame.split && bots.length > 1) {
      // Two players: the game's own split screen, one bot above the other.
      const half = Math.round(height / 2);
      bots.slice(0, 2).forEach((b, i) => {
        drawView(
          c,
          frame,
          {
            slot: b.slot,
            ring: b.color ?? SOURCE_COLORS[frame.pilot],
            top: i * half,
            height: i ? height - half : half,
          },
          cams[i]!,
        );
      });
      c.fillStyle = '#05070a';
      c.fillRect(0, half - Math.round(1.5 * dpr), width, Math.round(3 * dpr));
      return;
    }
    const bot = botOf(frame.fighters);
    drawView(c, frame, { slot: bot?.slot ?? null, ring: SOURCE_COLORS[frame.pilot], top: 0, height }, cams[0]!);
  }

  new ResizeObserver(resize).observe(canvas);
  return { draw };
}
