import type { BattleFinished } from '../battle-types.ts';
import type { Pilot } from '../types.ts';
import type { GameId } from './games.ts';

/*
 * The battles table: every finished round of a battle game, newest first,
 * kept in this browser apart from the race runs and per game. Parsing is
 * strict because stored text is outside input. The summary gives each pilot
 * its record (rounds, wins, typical place) so Jev, Rules only and Random can
 * be compared at a glance.
 */

export const MAX_BATTLES = 60;
export const battlesKey = (game: GameId): string => `kn-dojo-battles:${game}`;

export interface BattleRecord {
  pilot: Pilot;
  arena: string;
  place: number;
  /** Karts in the round. */
  fighters: number;
  roundTimeMs: number;
  healthLeft: number;
  maxHealth: number;
  hitsLanded: number;
  hitsTaken: number;
  shotsFired: number;
  decisionsPerSecond: number;
  medianLatencyMs: number;
  estCostUsd: number;
  /** ms since the epoch. */
  at: number;
  /** A round of the practice arena (no ROM), not the game. */
  practice: boolean;
}

export function recordBattle(
  result: BattleFinished,
  fighters: number,
  maxHealth: number,
  at: number,
  practice: boolean,
): BattleRecord {
  return {
    pilot: result.pilot,
    arena: result.arena,
    place: result.place,
    fighters,
    roundTimeMs: result.roundTimeMs,
    healthLeft: result.healthLeft,
    maxHealth,
    hitsLanded: result.hitsLanded,
    hitsTaken: result.hitsTaken,
    shotsFired: result.shotsFired,
    decisionsPerSecond: result.stats.decisionsPerSecond,
    medianLatencyMs: result.stats.medianLatencyMs,
    estCostUsd: result.stats.estCostUsd,
    at,
    practice,
  };
}

export const addBattle = (records: readonly BattleRecord[], record: BattleRecord, max = MAX_BATTLES): BattleRecord[] =>
  [record, ...records].slice(0, max);

export interface PilotRecord {
  pilot: Pilot;
  rounds: number;
  wins: number;
  /** Mean place, 1 is best. */
  meanPlace: number;
  /** Mean hits landed a round. */
  meanLanded: number;
}

const ORDER: readonly Pilot[] = ['jev', 'script', 'random', 'human'];

/** Each pilot's record over the rounds that match `practice`, in the pilots' usual order. */
export function pilotRecords(records: readonly BattleRecord[], practice: boolean): PilotRecord[] {
  const out: PilotRecord[] = [];
  for (const pilot of ORDER) {
    const mine = records.filter((r) => r.pilot === pilot && r.practice === practice);
    if (!mine.length) continue;
    const sum = (f: (r: BattleRecord) => number): number => mine.reduce((a, r) => a + f(r), 0);
    out.push({
      pilot,
      rounds: mine.length,
      wins: mine.filter((r) => r.place === 1).length,
      meanPlace: sum((r) => r.place) / mine.length,
      meanLanded: sum((r) => r.hitsLanded) / mine.length,
    });
  }
  return out;
}

/** A stored field as JSON.parse can give it; every one is checked before use. */
type StoredField = string | number | boolean | null | readonly StoredField[] | StoredBattle;

interface StoredBattle {
  pilot?: StoredField;
  arena?: StoredField;
  place?: StoredField;
  fighters?: StoredField;
  roundTimeMs?: StoredField;
  healthLeft?: StoredField;
  maxHealth?: StoredField;
  hitsLanded?: StoredField;
  hitsTaken?: StoredField;
  shotsFired?: StoredField;
  decisionsPerSecond?: StoredField;
  medianLatencyMs?: StoredField;
  estCostUsd?: StoredField;
  at?: StoredField;
  practice?: StoredField;
}

const isStored = (value: unknown): value is StoredBattle =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const num = (value: StoredField | undefined, min = 0): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min ? value : null;

function parseBattle(stored: StoredBattle): BattleRecord | null {
  const pilot = ORDER.find((p) => p === stored.pilot);
  const place = num(stored.place, 1);
  const roundTimeMs = num(stored.roundTimeMs);
  if (!pilot || typeof stored.arena !== 'string' || place === null || roundTimeMs === null) return null;
  return {
    pilot,
    arena: stored.arena.slice(0, 80),
    place,
    fighters: num(stored.fighters, 1) ?? 4,
    roundTimeMs,
    healthLeft: num(stored.healthLeft) ?? 0,
    maxHealth: num(stored.maxHealth, 1) ?? 8,
    hitsLanded: num(stored.hitsLanded) ?? 0,
    hitsTaken: num(stored.hitsTaken) ?? 0,
    shotsFired: num(stored.shotsFired) ?? 0,
    decisionsPerSecond: num(stored.decisionsPerSecond) ?? 0,
    medianLatencyMs: num(stored.medianLatencyMs) ?? 0,
    estCostUsd: num(stored.estCostUsd) ?? 0,
    at: num(stored.at) ?? 0,
    practice: stored.practice === true,
  };
}

/** Stored text → battles; anything unreadable is skipped. */
export function parseBattles(text: string | null): BattleRecord[] {
  if (!text) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: BattleRecord[] = [];
  for (const item of data) {
    const record = isStored(item) ? parseBattle(item) : null;
    if (record) out.push(record);
  }
  return out.slice(0, MAX_BATTLES);
}
