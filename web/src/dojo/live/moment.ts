/*
 * A link to one moment of one round on /dojo/live: `/dojo/live?round=<id>&t=<seconds>`.
 * Someone watching copies it ("Copy link to this moment") and pastes it into
 * chat; whoever opens it gets that round, paused at that second, off the live
 * program, and anyone with the round's timeline.json can read exactly that
 * moment (every timeline stamp is ms from the video's first frame, and t is
 * seconds on the same clock). Pure, for the page and the tests.
 */
import { type Manifest, type RoundChannel, isRoundId } from './channel.ts';

export interface Moment {
  round: string;
  /** Seconds into the round (the video's own time). */
  seconds: number;
}

/** The longest round we'd ever link into: well past the trainer's 10-minute cap. */
const MAX_SECONDS = 60 * 60;

/** The moment a URL's query names, or null when it names none (or names one badly). */
export function parseMoment(search: string): Moment | null {
  const query = new URLSearchParams(search);
  const round = query.get('round');
  if (round === null || !isRoundId(round)) return null;
  const raw = query.get('t');
  const seconds = raw === null || raw === '' ? 0 : Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SECONDS) return null;
  return { round, seconds: Math.floor(seconds) };
}

/**
 * The shareable link to `ms` into `round`, on `origin` (whole seconds: what a person reads off the clock).
 * A Mario Kart or Mario Tennis round's link names its channel (`game=mk64`, `game=tennis`); GoldenEye's
 * is the page's own.
 */
export function momentUrl(origin: string, round: string, ms: number, game: RoundChannel = 'goldeneye'): string {
  const query = new URLSearchParams();
  if (game !== 'goldeneye') query.set('game', game);
  query.set('round', round);
  query.set('t', String(Math.max(0, Math.floor(ms / 1000))));
  return `${origin}/dojo/live?${query}`;
}

/**
 * A round's id short enough to say out loud: the trainer run's random tag and
 * the round number ("cf0818-1" from "20261120-154056-cf0818-map-control-hunter-1",
 * "0e0b5b-3" from the Mario Kart race "20261128-195008-0e0b5b-mk64-3-r1-frappe-snowland"),
 * or the run's start time for #87's untagged ids ("142135-1"), else the last 8
 * characters. A Mario Tennis set's number repeats across its run, so its pair,
 * opening server and character stay ("0715dc-hard-unfair-unfair-mario-1"). A Diddy Kong Racing
 * battle's id starts with its game ("ee569e-3" from "dkr-20261129-031547-ee569e-four-3").
 */
export function shortId(full: string): string {
  const id = full.replace(/^dkr-/, '');
  const n = /-tennis-([a-z0-9-]+)$/.exec(id)?.[1] ?? /-(\d+)$/.exec(id)?.[1] ?? /-mk64-(\d+)-/.exec(id)?.[1];
  const tag = /^\d{8}-\d{6}-([0-9a-f]{6})-/.exec(id)?.[1] ?? /^\d{8}-(\d{6})-/.exec(id)?.[1];
  return tag && n ? `${tag}-${n}` : full.slice(-8);
}

export type Resolved =
  | { ok: true; index: number; offsetMs: number }
  /** The round has rolled off the channel (or never was on it). */
  | { ok: false };

/** Where in the program a moment is: its round's index and the ms into it, kept inside the round. */
export function resolveMoment(manifest: Pick<Manifest, 'rounds'>, moment: Moment): Resolved {
  const index = manifest.rounds.findIndex((r) => r.id === moment.round);
  const round = manifest.rounds[index];
  if (!round) return { ok: false };
  return { ok: true, index, offsetMs: Math.min(moment.seconds * 1000, Math.max(0, round.durationMs - 1)) };
}
