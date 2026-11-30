import type { BotResult } from '../multi-types.ts';
import type { Pilot } from '../types.ts';
import type { GameId } from './games.ts';

/*
 * The head-to-head table: every finished two-bot round of a battle game,
 * kept in this browser apart from the one-bot battles and per game, and
 * summed per pairing ("Jev · Duelist vs Jev · Hunter") whichever bot was
 * Bot 1. Parsing is strict because stored text is outside input.
 */

export const MAX_DUELS = 120;
export const duelsKey = (game: GameId): string => `kn-dojo-duels:${game}`;

export interface DuelSide {
  label: string;
  pilot: Pilot;
  strategy: string | null;
  place: number;
  healthLeft: number;
  maxHealth: number;
  hitsLanded: number;
  hitsTaken: number;
  /** Hits on the other bot. */
  hitsOnRival: number;
  shotsFired: number;
  estCostUsd: number;
}

export interface DuelRecord {
  arena: string;
  /** Karts in the round. */
  fighters: number;
  roundTimeMs: number;
  /** ms since the epoch. */
  at: number;
  practice: boolean;
  /** Bot 1, Bot 2. */
  sides: [DuelSide, DuelSide];
}

export interface DuelRound {
  arena: string;
  fighters: number;
  roundTimeMs: number;
  maxHealth: number;
  practice: boolean;
}

/** A finished round → its record; null unless it had two bots. `hitsOnRival` counts the hit events of the round, Bot 1's first. */
export function recordDuel(
  bots: readonly BotResult[],
  hitsOnRival: readonly [number, number],
  round: DuelRound,
  at: number,
): DuelRecord | null {
  const [a, b] = bots;
  if (!a || !b) return null;
  const side = (r: BotResult, rival: number): DuelSide => ({
    label: r.label,
    pilot: r.pilot,
    strategy: r.strategy,
    place: r.place,
    healthLeft: r.healthLeft,
    maxHealth: round.maxHealth,
    hitsLanded: r.hitsLanded,
    hitsTaken: r.hitsTaken,
    hitsOnRival: rival,
    shotsFired: r.shotsFired,
    estCostUsd: r.stats.estCostUsd,
  });
  return {
    arena: round.arena,
    fighters: round.fighters,
    roundTimeMs: round.roundTimeMs,
    at,
    practice: round.practice,
    sides: [side(a, hitsOnRival[0]), side(b, hitsOnRival[1])],
  };
}

export const addDuel = (records: readonly DuelRecord[], record: DuelRecord, max = MAX_DUELS): DuelRecord[] =>
  [record, ...records].slice(0, max);

export interface SideTally {
  label: string;
  /** Rounds this side placed above the other. */
  placedHigher: number;
  meanPlace: number;
  meanHealthLeft: number;
  /** Hits on the other bot a round. */
  meanHitsOnRival: number;
  /** Estimated cost a round. */
  meanCostUsd: number;
  /** Jev drove this side: cost and answers mean something. */
  jev: boolean;
}

export interface HeadToHead {
  /** "Jev · Duelist vs Jev · Hunter". */
  pairing: string;
  rounds: number;
  sides: [SideTally, SideTally];
  /** The latest round of this pairing, ms since the epoch. */
  latest: number;
}

/**
 * Each pairing's record over the rounds that match `practice`, the most
 * recently played first. A pairing's sides are in label order, so Duelist vs
 * Hunter sums the same whichever bot was Bot 1; two bots with the same label
 * stay Bot 1, Bot 2.
 */
export function headToHead(records: readonly DuelRecord[], practice: boolean): HeadToHead[] {
  const groups = new Map<string, { sides: [DuelSide, DuelSide][]; latest: number }>();
  for (const r of records) {
    if (r.practice !== practice) continue;
    const [a, b] = r.sides;
    const ordered: [DuelSide, DuelSide] = b.label.localeCompare(a.label) < 0 ? [b, a] : [a, b];
    const key = `${ordered[0].label} vs ${ordered[1].label}`;
    const group = groups.get(key) ?? { sides: [], latest: 0 };
    group.sides.push(ordered);
    group.latest = Math.max(group.latest, r.at);
    groups.set(key, group);
  }
  const tally = (pairs: readonly [DuelSide, DuelSide][], i: 0 | 1): SideTally => {
    const n = pairs.length;
    const mine = pairs.map((p) => p[i]);
    const mean = (f: (s: DuelSide) => number): number => mine.reduce((sum, s) => sum + f(s), 0) / n;
    return {
      label: mine[0]!.label,
      placedHigher: pairs.filter((p) => p[i].place < p[1 - i]!.place).length,
      meanPlace: mean((s) => s.place),
      meanHealthLeft: mean((s) => s.healthLeft),
      meanHitsOnRival: mean((s) => s.hitsOnRival),
      meanCostUsd: mean((s) => s.estCostUsd),
      jev: mine.some((s) => s.pilot === 'jev'),
    };
  };
  return [...groups]
    .map(([pairing, g]): HeadToHead => {
      const sides: [SideTally, SideTally] = [tally(g.sides, 0), tally(g.sides, 1)];
      return { pairing, rounds: g.sides.length, sides, latest: g.latest };
    })
    .sort((x, y) => y.latest - x.latest);
}

// ── Stored text ───────────────────────────────────────────────────────────

const PILOTS: readonly Pilot[] = ['jev', 'script', 'random', 'human'];

/** A stored field as JSON.parse can give it; every one is checked before use. */
type StoredField = string | number | boolean | null | readonly StoredField[] | StoredObject;

interface StoredObject {
  arena?: StoredField;
  fighters?: StoredField;
  roundTimeMs?: StoredField;
  at?: StoredField;
  practice?: StoredField;
  sides?: StoredField;
  label?: StoredField;
  pilot?: StoredField;
  strategy?: StoredField;
  place?: StoredField;
  healthLeft?: StoredField;
  maxHealth?: StoredField;
  hitsLanded?: StoredField;
  hitsTaken?: StoredField;
  hitsOnRival?: StoredField;
  shotsFired?: StoredField;
  estCostUsd?: StoredField;
}

const isStored = (value: StoredField | undefined): value is StoredObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const num = (value: StoredField | undefined, min = 0): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min ? value : null;

function parseSide(stored: StoredField | undefined): DuelSide | null {
  if (!isStored(stored)) return null;
  const pilot = PILOTS.find((p) => p === stored.pilot);
  const place = num(stored.place, 1);
  if (!pilot || typeof stored.label !== 'string' || place === null) return null;
  return {
    label: stored.label.slice(0, 60),
    pilot,
    strategy: typeof stored.strategy === 'string' ? stored.strategy.slice(0, 40) : null,
    place,
    healthLeft: num(stored.healthLeft) ?? 0,
    maxHealth: num(stored.maxHealth, 1) ?? 8,
    hitsLanded: num(stored.hitsLanded) ?? 0,
    hitsTaken: num(stored.hitsTaken) ?? 0,
    hitsOnRival: num(stored.hitsOnRival) ?? 0,
    shotsFired: num(stored.shotsFired) ?? 0,
    estCostUsd: num(stored.estCostUsd) ?? 0,
  };
}

function parseDuel(stored: StoredField): DuelRecord | null {
  if (!isStored(stored) || !Array.isArray(stored.sides)) return null;
  const sides: readonly StoredField[] = stored.sides;
  const a = parseSide(sides[0]);
  const b = parseSide(sides[1]);
  const roundTimeMs = num(stored.roundTimeMs);
  if (!a || !b || typeof stored.arena !== 'string' || roundTimeMs === null) return null;
  return {
    arena: stored.arena.slice(0, 80),
    fighters: num(stored.fighters, 1) ?? 4,
    roundTimeMs,
    at: num(stored.at) ?? 0,
    practice: stored.practice === true,
    sides: [a, b],
  };
}

/** Stored text → two-bot rounds; anything unreadable is skipped. */
export function parseDuels(text: string | null): DuelRecord[] {
  if (!text) return [];
  let data: StoredField;
  try {
    // SAFETY: JSON.parse only ever yields StoredField's shapes; parseDuel checks each record field by field.
    data = JSON.parse(text) as StoredField;
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: DuelRecord[] = [];
  for (const item of data) {
    const record = parseDuel(item);
    if (record) out.push(record);
  }
  return out.slice(0, MAX_DUELS);
}
