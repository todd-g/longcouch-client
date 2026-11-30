import type { ArenaMap, BattleStatus, Fighter, Hit } from '../battle-types.ts';
import { raceTime } from './format.ts';

/*
 * The battle screen's arithmetic: the order fighters are listed in, their
 * colours, health as pips, the weapon as words, one line per hit, and how the
 * arena's navigation graph fits a box. Pure, so tests/ts/dojo-ui.test.ts
 * covers it; the views (battle-views.ts, arena-view.ts) only draw the result.
 */

// ── Fighters ──────────────────────────────────────────────────────────────

/** The bot first, then the game's karts by slot. */
export const fighterOrder = (fighters: readonly Fighter[]): Fighter[] =>
  [...fighters].sort((a, b) => (a.role === b.role ? a.slot - b.slot : a.role === 'bot' ? -1 : 1));

/** The bot's kart is white (ringed in its pilot's colour where it's drawn); the CPUs take these in slot order. */
export const BOT_COLOR = '#ffffff';
export const CPU_COLORS: readonly string[] = ['#ff7eb6', '#3fd0c9', '#9db4ff'];

export function fighterColors(fighters: readonly Fighter[]): Map<number, string> {
  const colors = new Map<number, string>();
  let cpu = 0;
  for (const f of [...fighters].sort((a, b) => a.slot - b.slot)) {
    colors.set(f.slot, f.role === 'bot' ? BOT_COLOR : (CPU_COLORS[cpu++ % CPU_COLORS.length] ?? '#a0a8b8'));
  }
  return colors;
}

export const botOf = (fighters: readonly Fighter[]): Fighter | null => fighters.find((f) => f.role === 'bot') ?? null;

// ── Health ────────────────────────────────────────────────────────────────

/** More pips than this don't fit a row; a bigger health pool is scaled onto them. */
export const MAX_PIPS = 12;

export interface Pips {
  /** Pips drawn. */
  total: number;
  /** Of those, lit. */
  lit: number;
  /** How much is left: full above half, low at half or less, critical at a quarter or less, out at none. */
  level: 'full' | 'low' | 'critical' | 'out';
}

/** 6 of 8 → six lit pips of eight. A pool over MAX_PIPS is scaled, rounding a sliver of health up to a pip. */
export function healthPips(health: number, maxHealth: number): Pips {
  const max = Math.max(1, Math.round(Number.isFinite(maxHealth) ? maxHealth : 1));
  const left = Math.max(0, Math.min(max, Number.isFinite(health) ? health : 0));
  const total = Math.min(MAX_PIPS, max);
  const lit = total === max ? Math.round(left) : Math.ceil((left / max) * total);
  const share = left / max;
  const level = left <= 0 ? 'out' : share <= 0.25 ? 'critical' : share <= 0.5 ? 'low' : 'full';
  return { total, lit, level };
}

// ── Weapons ───────────────────────────────────────────────────────────────

/** "homing missile", 1 → "Homing missile"; ammo shows past one: "Missile ×10". "none" → "Nothing". */
export function weaponLabel(weapon: string, ammo: number): string {
  if (!weapon || /^(none|empty|-)$/i.test(weapon)) return 'Nothing';
  const name = weapon.charAt(0).toUpperCase() + weapon.slice(1);
  return ammo > 1 ? `${name} ×${ammo}` : name;
}

/** The balloon colour a weapon comes from, for its swatch; null when nothing's held. */
export function weaponColor(weapon: string): string | null {
  if (/missile/i.test(weapon)) return BALLOON_COLORS.red;
  if (/mine/i.test(weapon)) return BALLOON_COLORS.green;
  if (/shield/i.test(weapon)) return BALLOON_COLORS.yellow;
  if (/boost/i.test(weapon)) return BALLOON_COLORS.blue;
  if (/magnet/i.test(weapon)) return BALLOON_COLORS.rainbow;
  return null;
}

export const BALLOON_COLORS = {
  red: '#ff5a5f',
  green: '#46d16b',
  yellow: '#ffd23f',
  blue: '#4c9bff',
  rainbow: '#e08cff',
} as const;

// ── Hits ──────────────────────────────────────────────────────────────────

/** "missile" → "a missile", "homing missile" → "a homing missile"; "damage" stays a mass noun. */
export const withArticle = (kind: string): string => {
  const k = kind.trim().toLowerCase() || 'hit';
  if (k === 'damage') return k;
  return `${/^[aeiou]/.test(k) ? 'an' : 'a'} ${k}`;
};

export interface HitLine {
  text: string;
  /** landed: the bot hit someone. taken: the bot was hit. other: the game's karts fighting each other. */
  side: 'landed' | 'taken' | 'other';
  /** Someone went out on this hit. */
  out: boolean;
}

/**
 * One hit as a sentence, from the bot's side: "Bot hit Krunch with a homing
 * missile, 4 left", "Bot took a mine from Krunch, 6 left", "Krunch knocked
 * Tiptup out with a missile". `names` maps slots to character names.
 */
export function hitLine(hit: Hit, names: ReadonlyMap<number, string>, botSlot: number | null): HitLine {
  const name = (slot: number): string => (slot === botSlot ? 'Bot' : (names.get(slot) ?? `Kart ${slot + 1}`));
  const what = withArticle(hit.kind);
  const out = hit.healthLeft <= 0;
  const left = `${hit.healthLeft} left`;
  const by = hit.by;
  if (hit.on === botSlot) {
    const from = by !== null && by !== botSlot ? ` from ${name(by)}` : '';
    const own = by === botSlot ? ' (its own)' : '';
    return {
      text: out ? `Bot is out: ${what}${from}${own}` : `Bot took ${what}${from}${own}, ${left}`,
      side: 'taken',
      out,
    };
  }
  const target = name(hit.on);
  if (by === null || by === hit.on) {
    const own = by === hit.on ? ' (its own)' : '';
    return {
      text: out ? `${target} is out: ${what}${own}` : `${target} took ${what}${own}, ${left}`,
      side: 'other',
      out,
    };
  }
  const side = by === botSlot ? 'landed' : 'other';
  return {
    text: out ? `${name(by)} knocked ${target} out with ${what}` : `${name(by)} hit ${target} with ${what}, ${left}`,
    side,
    out,
  };
}

/** When a hit happened in round time, from the latest status's frame and clock (60 frames a second). */
export function hitTime(hit: Hit, status: Pick<BattleStatus, 'frame' | 'roundTimeMs'> | null): string {
  if (!status) return '';
  const ms = status.roundTimeMs + ((hit.frame - status.frame) * 1000) / 60;
  if (ms < 0) return '';
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ── The bot's goal ────────────────────────────────────────────────────────

const PHASE_GOALS: Record<BattleStatus['phase'], string> = {
  booting: 'Starting the game',
  menus: 'Picking the arena',
  countdown: 'Waiting for the start',
  fighting: 'Looking around',
  finished: 'Round over',
};

/** The strip's headline: the pilot's own words while fighting, else what's happening. */
export function goalHeadline(status: BattleStatus): string {
  if (status.phase === 'fighting') return status.goal.trim() || PHASE_GOALS.fighting;
  if (status.phase === 'finished') {
    const bot = botOf(status.fighters);
    if (bot?.place === 1) return 'Won the round';
    if (bot?.place) return `Out, ${ordinalWord(bot.place)}`;
    return PHASE_GOALS.finished;
  }
  return status.goal.trim() || PHASE_GOALS[status.phase];
}

const ordinalWord = (n: number): string => ['first', 'second', 'third', 'fourth'][n - 1] ?? `#${n}`;

export const roundClock = (ms: number): string => raceTime(ms);

// ── The arena map ─────────────────────────────────────────────────────────

export interface Fit {
  scale: number;
  /** Screen x of world x: ox + x * scale. Screen y of world z: oy + z * scale (-z is up, seen from above). */
  ox: number;
  oy: number;
}

/**
 * The scale and offset that fit the nodes into a width × height box with
 * `pad` around them, the same scale both ways and centred, so the arena keeps
 * its shape. A single node (or none) sits in the middle at `fallbackScale`.
 */
export function fitArena(
  nodes: readonly { x: number; z: number }[],
  width: number,
  height: number,
  pad: number,
  fallbackScale = 1,
): Fit {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minZ = Math.min(minZ, n.z);
    maxZ = Math.max(maxZ, n.z);
  }
  if (!nodes.length) return { scale: fallbackScale, ox: width / 2, oy: height / 2 };
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const roomX = Math.max(1, width - pad * 2);
  const roomZ = Math.max(1, height - pad * 2);
  const scale =
    spanX <= 0 && spanZ <= 0
      ? fallbackScale
      : Math.min(spanX > 0 ? roomX / spanX : Infinity, spanZ > 0 ? roomZ / spanZ : Infinity);
  return {
    scale,
    ox: width / 2 - ((minX + maxX) / 2) * scale,
    oy: height / 2 - ((minZ + maxZ) / 2) * scale,
  };
}

/** Heading (0 toward -z, clockwise from above) → the screen angle canvas rotates by (0 pointing right). */
export const screenAngle = (heading: number): number => heading - Math.PI / 2;

/** The convex hull of points, counter-clockwise on screen: each level's floor, drawn as a plate. */
export function convexHull<T extends { x: number; z: number }>(points: readonly T[]): T[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.z - b.z);
  if (sorted.length < 3) return sorted;
  const cross = (o: T, a: T, b: T): number => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lower: T[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: T[] = [];
  for (const p of sorted.reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The levels the arena has, lowest first. */
export const arenaLevels = (arena: ArenaMap): number[] =>
  [...new Set(arena.nodes.map((n) => n.level))].sort((a, b) => a - b);

export const LEVEL_NAMES: readonly string[] = ['Ground', 'Middle', 'Top'];

// ── Names on the map ──────────────────────────────────────────────────────

export interface LabelBox {
  /** The point it labels. */
  x: number;
  y: number;
  /** How far from the point the label starts. */
  r: number;
  w: number;
  h: number;
}

/**
 * Where each label goes (its box's top-left), in order, so none overlaps one
 * placed before it: above its point, else below, right, left, else stacked
 * further up. Kept inside width × height. The first label (the bot's) always
 * gets its first choice.
 */
export function placeLabels(labels: readonly LabelBox[], width: number, height: number): [number, number][] {
  const placed: [number, number, number, number][] = [];
  const clampBox = (bx: number, by: number, w: number, h: number): [number, number] => [
    Math.max(0, Math.min(width - w, bx)),
    Math.max(0, Math.min(height - h, by)),
  ];
  const free = (bx: number, by: number, w: number, h: number): boolean =>
    placed.every(([px, py, pw, ph]) => bx + w <= px || px + pw <= bx || by + h <= py || py + ph <= by);
  return labels.map(({ x, y, r, w, h }) => {
    const candidates: [number, number][] = [
      [x - w / 2, y - r - h],
      [x - w / 2, y + r],
      [x + r, y - h / 2],
      [x - r - w, y - h / 2],
      [x - w / 2, y - r - h * 2],
      [x - w / 2, y + r + h],
    ];
    let at = clampBox(...candidates[0]!, w, h);
    for (const candidate of candidates) {
      const box = clampBox(...candidate, w, h);
      if (free(...box, w, h)) {
        at = box;
        break;
      }
    }
    placed.push([at[0], at[1], w, h]);
    return at;
  });
}
