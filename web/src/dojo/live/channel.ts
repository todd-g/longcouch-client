/*
 * The /dojo/live channel: recorded rounds played back to back, forever. Every
 * viewer is at the same point because the point is a function of the clock:
 * (now − epoch) mod the program's length. The publisher
 * (tools/dojo/live-publish.mjs) appends each finished round, keeps only the
 * newest window of game time, and moves the epoch so whatever is on air stays
 * on air across the change. Pure: shared by the publisher, the page and the tests.
 */

import { Schema } from 'effect';

/** GoldenEye timelines predate the game id. */
export type RoundChannel = 'goldeneye' | 'mk64' | 'tennis' | 'dkr';

export const roundChannel = (timeline: { game?: unknown }): RoundChannel =>
  timeline.game === 'mk64' || timeline.game === 'tennis' || timeline.game === 'dkr' ? timeline.game : 'goldeneye';

export const MANIFEST_VERSION = 1;
/** Keep this much recorded game time on the channel by default. */
export const DEFAULT_WINDOW_MS = 60 * 60_000;

export interface ManifestRound {
  id: string;
  /** ISO time the round finished recording. */
  recordedAt: string;
  durationMs: number;
  /** Paths under the channel's root (local folder or Blob prefix). */
  video: string;
  timeline: string;
  /** For the header and the round list without fetching the timeline. */
  title: string;
}

export interface Manifest {
  version: typeof MANIFEST_VERSION;
  /** Wall-clock ms at which the program (re)started from its first round. */
  epochMs: number;
  windowMs: number;
  updatedAt: string;
  /** Oldest first: the order they play in. */
  rounds: ManifestRound[];
}

export const emptyManifest = (now: number, windowMs = DEFAULT_WINDOW_MS): Manifest => ({
  version: MANIFEST_VERSION,
  epochMs: now,
  windowMs,
  updatedAt: new Date(now).toISOString(),
  rounds: [],
});

export const programMs = (rounds: readonly Pick<ManifestRound, 'durationMs'>[]): number =>
  rounds.reduce((n, r) => n + Math.max(0, r.durationMs), 0);

/** Floored modulo: always in [0, n). */
const mod = (a: number, n: number): number => ((a % n) + n) % n;

export interface OnAir {
  index: number;
  /** Ms into that round. */
  offsetMs: number;
}

/** What is on air at `now`, or null for an empty program. */
export function onAir(m: Pick<Manifest, 'epochMs' | 'rounds'>, now: number): OnAir | null {
  const total = programMs(m.rounds);
  if (total <= 0) return null;
  let at = mod(now - m.epochMs, total);
  for (let index = 0; index < m.rounds.length; index++) {
    const d = Math.max(0, m.rounds[index]!.durationMs);
    if (at < d) return { index, offsetMs: at };
    at -= d;
  }
  // Floating-point remainder at the very end: the start of the program.
  return { index: 0, offsetMs: 0 };
}

/** Where in the program a round begins. */
export function roundStart(rounds: readonly Pick<ManifestRound, 'durationMs'>[], index: number): number {
  return programMs(rounds.slice(0, index));
}

/**
 * The newest rounds whose total length fits the window; at least the newest
 * one, however long. Returns what to keep (in play order) and what to drop.
 */
export interface Pruned<R> {
  kept: R[];
  dropped: R[];
}

export function prune<R extends Pick<ManifestRound, 'durationMs'>>(rounds: readonly R[], windowMs: number): Pruned<R> {
  let total = 0;
  let first = rounds.length;
  for (let i = rounds.length - 1; i >= 0; i--) {
    const d = Math.max(0, rounds[i]!.durationMs);
    if (first < rounds.length && total + d > windowMs) break;
    total += d;
    first = i;
  }
  return { kept: rounds.slice(first), dropped: rounds.slice(0, first) };
}

/**
 * The epoch that keeps whatever is on air at `now` on air, at the same offset,
 * in `next`'s program, as the Dojo plays it (schedule). If that round is gone,
 * the old epoch stays (viewers jump).
 */
export function continuousEpoch(prev: Manifest, next: Pick<Manifest, 'rounds'>, now: number): number {
  const before = schedule(prev);
  const air = onAir(before, now);
  if (!air) return now;
  const id = before.rounds[air.index]!.id;
  const after = schedule(next).rounds;
  const index = after.findIndex((r) => r.id === id);
  if (index < 0) return prev.epochMs;
  return now - (roundStart(after, index) + air.offsetMs);
}

export interface Appended {
  manifest: Manifest;
  dropped: ManifestRound[];
}

/** Add a finished round (replacing one with the same id), prune to the window, keep the channel continuous. */
export function appendRound(prev: Manifest, round: ManifestRound, now: number): Appended {
  const rounds = [...prev.rounds.filter((r) => r.id !== round.id), round];
  const { kept, dropped } = prune(rounds, prev.windowMs);
  const epochMs = prev.rounds.length ? continuousEpoch(prev, { rounds: kept }, now) : now;
  return {
    manifest: { ...prev, version: MANIFEST_VERSION, epochMs, updatedAt: new Date(now).toISOString(), rounds: kept },
    dropped,
  };
}

/** Round ids are safe path segments: lower-case letters, digits and dashes. */
export const isRoundId = (id: string): boolean => /^[a-z0-9][a-z0-9-]{0,95}$/.test(id);

const StoredRound = Schema.Struct({
  id: Schema.String,
  recordedAt: Schema.String,
  durationMs: Schema.Number,
  video: Schema.String,
  timeline: Schema.String,
  title: Schema.String,
});
const StoredManifest = Schema.Struct({
  version: Schema.Literal(MANIFEST_VERSION),
  epochMs: Schema.Number,
  windowMs: Schema.Number,
  updatedAt: Schema.String,
  rounds: Schema.Array(StoredRound),
});

/** A manifest as stored, checked before it's trusted. */
export const isManifest: (value: unknown) => value is typeof StoredManifest.Type = Schema.is(StoredManifest);

/** Only rounds that can play: a safe id and some length. */
export const playable = (m: typeof StoredManifest.Type): Manifest => ({
  ...m,
  rounds: m.rounds.filter((r) => isRoundId(r.id) && r.durationMs > 0),
});

/** A round from the trainer's sets with one CouchBot at each level (`…-levels-<n>`). */
export const isLevelsRound = (id: string): boolean => /-levels-\d+$/.test(id);

/**
 * What the public Dojo plays: the one-of-each-level rounds when there are any,
 * so every level gets seen, else every round. Every viewer filters the same
 * manifest the same way, so they still agree on what's on air.
 */
export function preferLevels<M extends Pick<Manifest, 'rounds'>>(m: M): M {
  const levels = m.rounds.filter((r) => isLevelsRound(r.id));
  return levels.length ? { ...m, rounds: levels } : m;
}

/**
 * The program with a `gapMs` pause after every round, for the card that says
 * how it went. Only the slots grow: a round still ends at its own length.
 */
export function withGaps<M extends Pick<Manifest, 'rounds'>>(m: M, gapMs: number): M {
  return { ...m, rounds: m.rounds.map((r) => ({ ...r, durationMs: r.durationMs + gapMs })) };
}

/** The pause after every round on the Dojo, while its card says how the round went. */
export const ROUND_GAP_MS = 4000;

/**
 * What the Dojo plays, and so what the publisher keeps continuous
 * (continuousEpoch): the one-of-each-level rounds when there are any, each
 * followed by ROUND_GAP_MS. onAir(schedule(m), now) is what's on air.
 */
export const schedule = <M extends Pick<Manifest, 'rounds'>>(m: M): M => withGaps(preferLevels(m), ROUND_GAP_MS);
