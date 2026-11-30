import type { Pilot, RunFinished } from '../types.ts';

/*
 * The runs table: every finished race, newest first, kept in this browser
 * (localStorage through storage.js). Parsing is strict because the stored
 * text is outside input: anything that doesn't read as a run is dropped.
 */

export const RUNS_KEY = 'kn-dojo-runs';
export const MAX_RUNS = 60;

export interface RunRecord {
  pilot: Pilot;
  track: string;
  position: number;
  racers: number;
  raceTimeMs: number;
  lapTimesMs: number[];
  decisionsPerSecond: number;
  medianLatencyMs: number;
  estCostUsd: number;
  /** ms since the epoch. */
  at: number;
  /** A run of the practice track (no ROM), not the game. */
  practice: boolean;
}

const PILOTS: readonly Pilot[] = ['jev', 'script', 'random', 'human'];

export function recordRun(run: RunFinished, racers: number, at: number, practice: boolean): RunRecord {
  return {
    pilot: run.pilot,
    track: run.track,
    position: run.position,
    racers,
    raceTimeMs: run.raceTimeMs,
    lapTimesMs: [...run.lapTimesMs],
    decisionsPerSecond: run.stats.decisionsPerSecond,
    medianLatencyMs: run.stats.medianLatencyMs,
    estCostUsd: run.stats.estCostUsd,
    at,
    practice,
  };
}

export const addRun = (runs: readonly RunRecord[], run: RunRecord, max = MAX_RUNS): RunRecord[] =>
  [run, ...runs].slice(0, max);

export const bestLap = (run: RunRecord): number | null => (run.lapTimesMs.length ? Math.min(...run.lapTimesMs) : null);

/** Per track (and practice or not), the fastest race time: the row the table marks. */
export function fastestByTrack(runs: readonly RunRecord[]): Set<RunRecord> {
  const best = new Map<string, RunRecord>();
  for (const run of runs) {
    const key = `${run.practice ? 'p' : 'g'}:${run.track}`;
    const held = best.get(key);
    if (!held || run.raceTimeMs < held.raceTimeMs) best.set(key, run);
  }
  return new Set(best.values());
}

/** A stored field as JSON.parse can give it; every one is checked before use. */
type StoredField = string | number | boolean | null | readonly StoredField[] | StoredRun;

/** A run as it was stored: anything could be missing or the wrong kind. */
interface StoredRun {
  pilot?: StoredField;
  track?: StoredField;
  position?: StoredField;
  racers?: StoredField;
  raceTimeMs?: StoredField;
  lapTimesMs?: StoredField;
  decisionsPerSecond?: StoredField;
  medianLatencyMs?: StoredField;
  estCostUsd?: StoredField;
  at?: StoredField;
  practice?: StoredField;
}

/** Any JSON object reads as a StoredRun: its fields are all optional and each is checked. */
const isStoredRun = (value: unknown): value is StoredRun =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const num = (value: StoredField | undefined, min = 0): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min ? value : null;

function parseRun(stored: StoredRun): RunRecord | null {
  const pilot = PILOTS.find((p) => p === stored.pilot);
  const { track, lapTimesMs: laps } = stored;
  const position = num(stored.position, 1);
  const raceTimeMs = num(stored.raceTimeMs);
  if (!pilot || typeof track !== 'string' || !Array.isArray(laps) || position === null || raceTimeMs === null)
    return null;
  const lapTimesMs: number[] = [];
  for (const lap of laps) {
    const ms = num(lap);
    if (ms !== null) lapTimesMs.push(ms);
  }
  return {
    pilot,
    track: track.slice(0, 80),
    position,
    racers: num(stored.racers, 1) ?? 8,
    raceTimeMs,
    lapTimesMs,
    decisionsPerSecond: num(stored.decisionsPerSecond) ?? 0,
    medianLatencyMs: num(stored.medianLatencyMs) ?? 0,
    estCostUsd: num(stored.estCostUsd) ?? 0,
    at: num(stored.at) ?? 0,
    practice: stored.practice === true,
  };
}

/** Stored text → runs; anything unreadable is skipped. */
export function parseRuns(text: string | null): RunRecord[] {
  if (!text) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const runs: RunRecord[] = [];
  for (const item of data) {
    const run = isStoredRun(item) ? parseRun(item) : null;
    if (run) runs.push(run);
  }
  return runs.slice(0, MAX_RUNS);
}
