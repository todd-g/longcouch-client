/** What a result reader reports. See docs/game-results.md for every address. */
import { Schema } from 'effect';
import type { Mem } from './memory.ts';

// What readers use at runtime lives in reading.ts, so code that only shows
// results (the sessions pages' bundle) doesn't carry these schemas.
export { bestPlaced, IDLE, PLAY, rankBy, TIMELINE_MAX } from './reading.ts';

/** One human player's result. CPU players are left out but still take places. */
export const PlayerResult = Schema.Struct({
  /** Controller port, 0 = P1. */
  port: Schema.Number,
  /** 1-based; tied players share a place. Null when the game doesn't rank them. */
  place: Schema.NullOr(Schema.Number),
  team: Schema.NullOr(Schema.Number),
  /** Who they played as: a slug from the reader's `names.characters` ("luigi"). */
  character: Schema.optional(Schema.NullOr(Schema.String)),
  /** Per-game counters (kills, deaths, timeMs, strokes...). Names are camelCase. */
  stats: Schema.Record(Schema.String, Schema.Number),
});
export type PlayerResult = typeof PlayerResult.Type;
/** A player's stats while a reader fills them in. */
export type Stats = { -readonly [K in keyof PlayerResult['stats']]: PlayerResult['stats'][K] };

/**
 * One thing that happened during the match: a kill, a KO, a lap, a lead
 * change, a point, a hole. Read on settled frames only, like the result.
 */
export const Moment = Schema.Struct({
  /** Frames since the match was first seen in play (60 a second). */
  f: Schema.Number,
  /** What happened, a slug from the reader's `names.moments` ("kill", "lap", "lead"). */
  kind: Schema.String,
  /** Port that did it: the killer, the racer who finished the lap, the point winner. Ports a result doesn't list are CPUs (0–15). Null when nobody did (fell off, timed out). */
  by: Schema.NullOr(Schema.Number),
  /** Port it happened to: the victim. Null when nobody. */
  on: Schema.NullOr(Schema.Number),
  /** The number that goes with it, by kind: lap time in ms, damage %, strokes, the new place. Null when none. */
  n: Schema.NullOr(Schema.Number),
});
export type Moment = typeof Moment.Type;
/** A moment as a reader reports it; the observer stamps the frame. */
export type MomentDraft = Omit<Moment, 'f'>;

export const MatchResult = Schema.Struct({
  game: Schema.String,
  mode: Schema.String,
  /** False when this game or mode hasn't been checked against a real ROM yet. */
  verified: Schema.Boolean,
  /**
   * Where it was played: the course, track, level or stage, as a slug from the
   * reader's `names.where` ("koopa-troopa-beach", "facility"). Absent when the
   * reader doesn't know it.
   */
  where: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * How the match was set up, as small slug-or-number values: engine class,
   * cup, scenario, limits ({ cc: 150, cup: 'flower-cup' }). Keys are camelCase.
   */
  setup: Schema.optional(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]))),
  players: Schema.Array(PlayerResult),
  /**
   * Ports of the best-placed humans: who won among the people playing, even
   * if a CPU finished ahead of them. Empty when no human is ranked.
   */
  winners: Schema.Array(Schema.Number),
  /** Short human-readable score, like "1-3" or "6-4 3-6 7-5". */
  summary: Schema.NullOr(Schema.String),
  /** What happened during the match, oldest first. Absent when the reader doesn't watch play. */
  timeline: Schema.optional(Schema.Array(Moment)),
  /** True when the match had more than TIMELINE_MAX moments and the rest were dropped. */
  timelineCut: Schema.optional(Schema.Boolean),
});
export type MatchResult = typeof MatchResult.Type;

/** A result as it goes into the session log: when it settled, and the result. */
export const ResultEvent = Schema.Struct({ frame: Schema.Number, result: MatchResult });
export type ResultEvent = typeof ResultEvent.Type;

/** What one poll of a game's memory says. */
export type Observation =
  | { readonly phase: 'idle' }
  | { readonly phase: 'play' }
  | { readonly phase: 'final'; readonly result: MatchResult };

/** Display names for the slugs a reader writes. Every slug a reader can emit has an entry. */
export interface GameNames {
  /** The game itself ("Mario Kart 64"). */
  readonly game: string;
  /** By `mode` ("grand-prix" → "Grand Prix"). */
  readonly modes: Readonly<Record<string, string>>;
  /** By `where` slug. */
  readonly where?: Readonly<Record<string, string>>;
  /** By player `character` slug. */
  readonly characters?: Readonly<Record<string, string>>;
  /** By moment `kind` ("kill" → "Kill"). */
  readonly moments?: Readonly<Record<string, string>>;
  /** By player stat key, then by the number, for stats that hold a code (GoldenEye's weapon of choice: { weapon: { 8: 'KF7 Soviet' } }). */
  readonly stats?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** By `setup` key, then by slug value ({ cup: { 'flower-cup': 'Flower Cup' } }). Numbers show as-is. */
  readonly setup?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface GameReader {
  readonly game: string;
  /** How to show what this reader reports. */
  readonly names?: GameNames;
  /**
   * Code words that must be present for this reader's addresses to apply,
   * as [address, word]: an instruction that references one of the globals
   * the reader uses. A different revision of the ROM moves that code, so it
   * fails this check and the reader stays idle instead of reading garbage.
   */
  readonly signature: ReadonlyArray<readonly [number, number]>;
  /**
   * One poll. `memo` lives for one match (cleared whenever the match is seen
   * in play), for values that must be taken at the first final read and not
   * re-read while the result settles.
   */
  readonly observe: (mem: Mem, memo: Map<string, number>) => Observation;
  /**
   * Called on every poll while the match is in play (after `observe` says
   * `play`), to notice moments as they happen: compare what memory says now
   * with what `seen` remembers from the last poll, and `emit` the difference.
   * Also called on final polls while the result settles, so the last
   * moments (the winning lap) are seen; never report past the match's end.
   * `seen` lives for the whole match (cleared when a new match starts), unlike
   * `observe`'s memo. Polls are a few frames apart, so read counters and
   * compare them rather than watching for one-frame flags.
   *
   * Return 'restart' (before emitting anything) when memory shows a new match
   * began without the last one finishing: a race quit or retried, counters or
   * the clock gone backwards. The observer drops that match's timeline and
   * calls `watch` again with an empty `seen`, as on a first poll.
   */
  readonly watch?: (mem: Mem, seen: Map<string, number>, emit: (moment: MomentDraft) => void) => void | 'restart';
}
