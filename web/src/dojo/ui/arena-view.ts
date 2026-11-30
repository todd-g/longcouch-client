import type { ArenaMap, Fighter, Shot } from '../battle-types.ts';
import {
  BALLOON_COLORS,
  type Fit,
  type LabelBox,
  arenaLevels,
  convexHull,
  fighterColors,
  fitArena,
  placeLabels,
  screenAngle,
} from './battle.ts';
import { type SizedCanvas, sizedCanvas } from './dom.ts';
import { type BotIdentity, duelColors } from './duel.ts';
import type { MultiBattleStatus } from '../multi-types.ts';

/*
 * The arena from above: where the recipe can be watched happening. The
 * navigation graph is drawn faintly, each level a plate a little brighter
 * than the one below it and the ramps dashed; on top of it the balloons
 * (hollow while they come back), the shots with a line to whoever they're
 * after, the karts as arrows, the bot's route in its pilot's colour and a
 * ring on its target. Statuses land ten times a second; the karts glide
 * between the last two so the map moves smoothly a tenth of a second behind.
 * With two bots each has its colour: its route, its ring round whoever it's
 * after (two rings when both are after the same kart), and its shots; the
 * game's own shots are grey.
 */

/** Where a kart is drawn and which way it points. */
interface Pose {
  x: number;
  z: number;
  heading: number;
}

const PAD = 22; // CSS px around the graph, for names and rings
const GLIDE_MIN = 30;
const GLIDE_MAX = 250;
const LEVEL_ALPHA = [0.16, 0.26, 0.38];
const PLATE_ALPHA = [0.035, 0.06, 0.09];
const TARGET = '#ff6b6b';
/** A shot from one of the game's karts, on a two-bot map. */
const CPU_SHOT = '#8b95a5';

export interface ArenaView {
  setArena(arena: ArenaMap | null): void;
  push(status: MultiBattleStatus, now: number): void;
  setPilotColor(color: string): void;
  /** Two bots: who's who (null: one bot, as before). */
  setDuel(ids: readonly BotIdentity[] | null): void;
  paint(now: number): void;
  clear(): void;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number): number => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

export function createArenaView(canvas: HTMLCanvasElement, empty: HTMLElement): ArenaView {
  const surface: SizedCanvas = sizedCanvas(canvas);
  let arena: ArenaMap | null = null;
  let nodeById = new Map<number, ArenaMap['nodes'][number]>();
  let fit: Fit | null = null;
  let staticLayer: HTMLCanvasElement | null = null;
  let prev: MultiBattleStatus | null = null;
  let current: MultiBattleStatus | null = null;
  let arrived = 0;
  let glide = 100;
  let pilotColor = '#5fd27a';
  let dirty = true;
  let settled = false;
  let duel: readonly BotIdentity[] | null = null;

  const toScreen = (x: number, z: number): [number, number] => {
    const f = fit!;
    return [f.ox + x * f.scale, f.oy + z * f.scale];
  };

  const paintStatic = (): void => {
    const { width: w, height: hh, dpr } = surface;
    if (!arena || !w) return;
    fit = fitArena(arena.nodes, w, hh, PAD * dpr);
    const layer = document.createElement('canvas');
    layer.width = w;
    layer.height = hh;
    const c = layer.getContext('2d');
    if (!c) return;
    for (const level of arenaLevels(arena)) {
      const hull = convexHull(arena.nodes.filter((n) => n.level === level));
      if (hull.length < 3) continue;
      c.beginPath();
      hull.forEach((p, i) => {
        const [x, y] = toScreen(p.x, p.z);
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      });
      c.closePath();
      c.fillStyle = `rgba(157,180,255,${PLATE_ALPHA[level] ?? 0.09})`;
      c.fill();
      c.strokeStyle = `rgba(157,180,255,${(PLATE_ALPHA[level] ?? 0.09) * 2})`;
      c.lineWidth = dpr;
      c.stroke();
    }
    c.lineCap = 'round';
    for (const [a, b] of arena.links) {
      const na = nodeById.get(a);
      const nb = nodeById.get(b);
      if (!na || !nb) continue;
      const [x0, y0] = toScreen(na.x, na.z);
      const [x1, y1] = toScreen(nb.x, nb.z);
      const ramp = na.level !== nb.level;
      const level = Math.max(na.level, nb.level);
      c.strokeStyle = `rgba(232,236,241,${ramp ? 0.42 : (LEVEL_ALPHA[level] ?? 0.38)})`;
      c.lineWidth = (ramp ? 1.6 : 1 + level * 0.35) * dpr;
      c.setLineDash(ramp ? [3 * dpr, 3 * dpr] : []);
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.stroke();
    }
    c.setLineDash([]);
    for (const n of arena.nodes) {
      const [x, y] = toScreen(n.x, n.z);
      c.fillStyle = `rgba(232,236,241,${(LEVEL_ALPHA[n.level] ?? 0.38) + 0.08})`;
      c.beginPath();
      c.arc(x, y, (1.3 + n.level * 0.3) * dpr, 0, Math.PI * 2);
      c.fill();
    }
    staticLayer = layer;
  };

  const arrow = (
    c: CanvasRenderingContext2D,
    x: number,
    y: number,
    heading: number,
    color: string,
    size: number,
  ): void => {
    c.save();
    c.translate(x, y);
    c.rotate(screenAngle(heading));
    c.beginPath();
    c.moveTo(size, 0);
    c.lineTo(-size * 0.8, size * 0.72);
    c.lineTo(-size * 0.42, 0);
    c.lineTo(-size * 0.8, -size * 0.72);
    c.closePath();
    c.lineJoin = 'round';
    c.lineWidth = size * 0.32;
    c.strokeStyle = 'rgba(5,7,10,0.95)';
    c.stroke();
    c.fillStyle = color;
    c.fill();
    c.restore();
  };

  /** Where a shot is drawn: between its last two reported places. */
  const shotAt = (s: Shot, t: number): { x: number; z: number } => {
    const before = prev?.shots.find((p) => p.id === s.id);
    return before ? { x: lerp(before.x, s.x, t), z: lerp(before.z, s.z, t) } : s;
  };

  /** Where a fighter is drawn: between its last two reported places. */
  const placeOf = (f: Fighter, t: number): Pose => {
    const before = prev?.fighters.find((p) => p.slot === f.slot);
    if (!before || f.out) return f;
    return { x: lerp(before.x, f.x, t), z: lerp(before.z, f.z, t), heading: lerpAngle(before.heading, f.heading, t) };
  };

  const paintDynamic = (now: number): void => {
    const { ctx: c, width: w, height: hh, dpr } = surface;
    c.clearRect(0, 0, w, hh);
    if (staticLayer) c.drawImage(staticLayer, 0, 0);
    const status = current;
    if (!status || !fit) return;
    const t = Math.min(1, Math.max(0, (now - arrived) / glide));
    settled = t >= 1;
    const colors = duel ? duelColors(status.fighters, duel) : fighterColors(status.fighters);
    const at = new Map(status.fighters.map((f) => [f.slot, placeOf(f, t)]));
    // Each bot's plan: one bot's from the status itself, two bots' from status.bots.
    const plans = duel
      ? duel.flatMap((id) => {
          const plan = status.bots?.find((b) => b.slot === id.slot);
          const kart = status.fighters.find((f) => f.slot === id.slot);
          return plan && kart ? [{ kart, route: plan.route, targetSlot: plan.targetSlot, color: id.color }] : [];
        })
      : status.fighters
          .filter((f) => f.role === 'bot')
          .slice(0, 1)
          .map((kart) => ({ kart, route: status.route, targetSlot: status.targetSlot, color: pilotColor }));
    const botColorOf = (slot: number): string | null => duel?.find((b) => b.slot === slot)?.color ?? null;

    // Each bot's route, from the kart through the nodes it means to take.
    for (const { kart: bot, route, color } of plans) {
      if (bot.out || !route.length) continue;
      const from = at.get(bot.slot)!;
      c.save();
      c.strokeStyle = color;
      c.globalAlpha = 0.85;
      c.lineWidth = 2.5 * dpr;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(...toScreen(from.x, from.z));
      for (const id of route) {
        const n = nodeById.get(id);
        if (n) c.lineTo(...toScreen(n.x, n.z));
      }
      c.stroke();
      c.globalAlpha = 1;
      c.fillStyle = color;
      route.forEach((id, i) => {
        const n = nodeById.get(id);
        if (!n) return;
        const [x, y] = toScreen(n.x, n.z);
        c.beginPath();
        c.arc(x, y, (i === route.length - 1 ? 3.6 : 2.4) * dpr, 0, Math.PI * 2);
        c.fill();
      });
      c.restore();
    }

    // Balloons.
    for (const b of status.balloons) {
      const [x, y] = toScreen(b.x, b.z);
      const color = BALLOON_COLORS[b.color];
      c.beginPath();
      c.arc(x, y, 4.4 * dpr, 0, Math.PI * 2);
      if (b.ready) {
        c.fillStyle = color;
        c.fill();
        c.lineWidth = 1.2 * dpr;
        c.strokeStyle = 'rgba(5,7,10,0.9)';
        c.stroke();
      } else {
        c.lineWidth = 1.5 * dpr;
        c.strokeStyle = color;
        c.globalAlpha = 0.7;
        c.stroke();
        c.globalAlpha = 1;
      }
    }

    // Shots, each with a line to whoever it's after.
    for (const s of status.shots) {
      const p = shotAt(s, t);
      const [x, y] = toScreen(p.x, p.z);
      const goal = s.target !== null ? at.get(s.target) : undefined;
      const ownerBot = botColorOf(s.owner);
      if (goal && s.kind !== 'mine') {
        const [tx, ty] = toScreen(goal.x, goal.z);
        c.save();
        c.strokeStyle = duel
          ? (ownerBot ?? CPU_SHOT)
          : s.kind === 'homing missile'
            ? BALLOON_COLORS.red
            : 'rgba(255,90,95,0.6)';
        if (duel && s.kind !== 'homing missile') c.globalAlpha = 0.6;
        c.lineWidth = 1.2 * dpr;
        c.setLineDash([4 * dpr, 3 * dpr]);
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(tx, ty);
        c.stroke();
        c.restore();
      }
      const owner = duel ? (ownerBot ?? CPU_SHOT) : (colors.get(s.owner) ?? '#ffffff');
      if (s.kind === 'mine') {
        c.save();
        c.translate(x, y);
        c.rotate(Math.PI / 4);
        c.fillStyle = BALLOON_COLORS.green;
        c.fillRect(-3.4 * dpr, -3.4 * dpr, 6.8 * dpr, 6.8 * dpr);
        c.lineWidth = 1.2 * dpr;
        c.strokeStyle = owner;
        c.strokeRect(-3.4 * dpr, -3.4 * dpr, 6.8 * dpr, 6.8 * dpr);
        c.restore();
      } else {
        c.beginPath();
        c.arc(x, y, (s.kind === 'homing missile' ? 4.2 : 3.4) * dpr, 0, Math.PI * 2);
        c.fillStyle = owner;
        c.fill();
        c.lineWidth = 1.6 * dpr;
        c.strokeStyle = BALLOON_COLORS.red;
        c.stroke();
      }
    }

    // Each bot's target, ringed: a second bot after the same kart rings it wider.
    const ringsOn = new Map<number, number>();
    for (const plan of plans) {
      if (plan.kart.out || plan.targetSlot === null) continue;
      const target = status.fighters.find((f) => f.slot === plan.targetSlot);
      if (!target || target.out) continue;
      const p = at.get(target.slot)!;
      const [x, y] = toScreen(p.x, p.z);
      const nth = ringsOn.get(target.slot) ?? 0;
      ringsOn.set(target.slot, nth + 1);
      const r = (12 + nth * 6) * dpr;
      c.save();
      c.strokeStyle = duel ? plan.color : TARGET;
      c.lineWidth = 1.6 * dpr;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.stroke();
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        c.beginPath();
        c.moveTo(x + Math.cos(a) * (r - 3 * dpr), y + Math.sin(a) * (r - 3 * dpr));
        c.lineTo(x + Math.cos(a) * (r + 4 * dpr), y + Math.sin(a) * (r + 4 * dpr));
        c.stroke();
      }
      c.restore();
    }

    // Karts: higher levels drawn last; the bots last of all.
    const order = [...status.fighters].sort((a, b) =>
      a.role !== b.role ? (a.role === 'bot' ? 1 : -1) : a.level - b.level,
    );
    c.font = `600 ${Math.round(11 * dpr)}px 'IBM Plex Sans', system-ui, sans-serif`;
    const labels: { text: string; color: string; box: LabelBox; bot: boolean }[] = [];
    for (const f of order) {
      const p = at.get(f.slot)!;
      const [x, y] = toScreen(p.x, p.z);
      const color = colors.get(f.slot) ?? '#a0a8b8';
      if (f.out) {
        c.strokeStyle = 'rgba(155,164,180,0.6)';
        c.lineWidth = 2 * dpr;
        const r = 4 * dpr;
        c.beginPath();
        c.moveTo(x - r, y - r);
        c.lineTo(x + r, y + r);
        c.moveTo(x + r, y - r);
        c.lineTo(x - r, y + r);
        c.stroke();
        continue;
      }
      if (f.shielded) {
        c.beginPath();
        c.arc(x, y, 10 * dpr, 0, Math.PI * 2);
        c.fillStyle = 'rgba(255,210,63,0.2)';
        c.fill();
        c.lineWidth = 1.4 * dpr;
        c.strokeStyle = BALLOON_COLORS.yellow;
        c.stroke();
      }
      const id = duel?.find((b) => b.slot === f.slot);
      if (f.role === 'bot') {
        c.beginPath();
        c.arc(x, y, 12 * dpr, 0, Math.PI * 2);
        c.fillStyle = 'rgba(5,7,10,0.5)';
        c.fill();
        c.lineWidth = 2 * dpr;
        c.strokeStyle = id ? id.color : pilotColor;
        c.stroke();
      }
      arrow(c, x, y, p.heading, id ? '#ffffff' : color, (f.role === 'bot' ? 8.5 : 7) * dpr);
      const text = id ? id.short : f.role === 'bot' ? 'Bot' : f.name;
      labels.push({
        text,
        color: id ? id.color : f.role === 'bot' ? '#ffffff' : color,
        box: { x, y, r: (f.role === 'bot' ? 13 : 9) * dpr, w: c.measureText(text).width + 4 * dpr, h: 13 * dpr },
        bot: f.role === 'bot',
      });
    }
    // Names last, the bot's first, each where it doesn't sit on another.
    labels.sort((a, b) => Number(b.bot) - Number(a.bot));
    const spots = placeLabels(
      labels.map((l) => l.box),
      w,
      hh,
    );
    c.textAlign = 'left';
    c.textBaseline = 'top';
    c.lineWidth = 3 * dpr;
    c.strokeStyle = 'rgba(14,18,24,0.92)';
    labels.forEach((l, i) => {
      const [lx, ly] = spots[i]!;
      c.strokeText(l.text, lx + 2 * dpr, ly);
      c.fillStyle = l.color;
      c.fillText(l.text, lx + 2 * dpr, ly);
    });
  };

  return {
    setArena(next) {
      arena = next;
      nodeById = new Map((next?.nodes ?? []).map((n) => [n.id, n]));
      staticLayer = null;
      fit = null;
      prev = null;
      dirty = true;
      empty.hidden = !!next;
    },
    push(status, now) {
      if (current && current.frame === status.frame) {
        current = status;
        dirty = true;
        return;
      }
      if (current && now - arrived > 0) glide = Math.min(GLIDE_MAX, Math.max(GLIDE_MIN, now - arrived));
      // A restart: don't glide from the end of the last round to the start of this one.
      prev = current && status.frame > current.frame ? current : null;
      current = status;
      arrived = now;
      dirty = true;
    },
    setDuel(ids) {
      duel = ids;
      dirty = true;
    },
    setPilotColor(color) {
      if (color === pilotColor) return;
      pilotColor = color;
      dirty = true;
    },
    paint(now) {
      const resized = surface.takeResized();
      if (resized) staticLayer = null;
      if (!surface.width || !arena) return;
      if (!staticLayer) {
        paintStatic();
        dirty = true;
      }
      if (!dirty && settled) return;
      paintDynamic(now);
      dirty = false;
    },
    clear() {
      prev = null;
      current = null;
      dirty = true;
    },
  };
}
