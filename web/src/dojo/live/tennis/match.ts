/*
 * A recorded Mario Tennis set (/dojo/live?game=tennis) read into points: who
 * served, how many shots, how it ended, the score before and after, and what
 * was riding on it (break point, match point). The score bug, the match
 * stats, the play-by-play and the court all read from this, at the video's
 * own time.
 *
 * The timeline (timeline.ts, tools/dojo/TENNIS-LIVE.md) says who won each
 * point and the score after it, and every stroke with its shot type. How a
 * point ended is read here: the last stroke and where the ball bounced after
 * it. The winner hit it and it landed in: a winner. The loser hit it: an
 * error, into the net when the ball came down on the hitter's own side, else
 * long or wide. No return at all: an ace, or a double fault.
 *
 * The rally counts strokes from the serve, the serve included (a 4-shot
 * rally is serve, return and two more), from the last serve's shot events.
 * This also handles earlier timelines and points with more than one serve.
 *
 * Pure: view.ts puts it on screen, tests/ts/dojo-live-tennis-view.test.ts reads it.
 */
import { TENNIS_COURT as COURT } from '../../game/tennis/memory.ts';
import { lastAt } from '../timeline.ts';
import type { TennisTimeline } from './timeline.ts';

export type Slot = 0 | 1;
export type TennisEvent = TennisTimeline['events'][number];
export type ShotEvent = Extract<TennisEvent, { type: 'shot' }>;
export type PointEvent = Extract<TennisEvent, { type: 'point' }>;
export type ShotName = ShotEvent['shot'];
export type Score = PointEvent['score'];
export type Sample = TennisTimeline['samples'][number];

export const other = (slot: Slot): Slot => (slot === 0 ? 1 : 0);

/** A stroke is a serve when its name says so ("flat-serve", or "serve" for an unmapped code). */
export const isServe = (shot: ShotName): boolean => shot === 'serve' || shot.endsWith('-serve');

/** Where a winner went, from the hitter's side of the court to the bounce. */
export type Line = 'crosscourt' | 'down the line' | null;

export type Finish =
  /** The serve went untouched. `nice`: a NICE serve. */
  | { kind: 'ace'; nice: boolean }
  | { kind: 'double-fault' }
  /** The winner's last shot landed in and wasn't returned. `passing`: past the loser at the net. */
  | { kind: 'winner'; shot: ShotName; line: Line; passing: boolean; ret: boolean }
  /** The loser's last shot missed. */
  | { kind: 'error'; shot: ShotName; miss: 'net' | 'long' | 'wide' }
  | { kind: 'unknown' };

export type Pressure = { kind: 'match' | 'break'; slot: Slot } | null;

export interface TennisPoint {
  /** 0 for the first point of the set. */
  n: number;
  /** Where to start watching it: a moment before the serve. */
  from: number;
  /** The serve that started the rally (the second, after a fault), on the video's clock. */
  serveT: number;
  /** When the point was called. */
  t: number;
  server: Slot;
  winner: Slot;
  /** The rally's strokes, the serve first. */
  strokes: ShotEvent[];
  /** A fault (or a let) before the serve that counted. */
  secondServe: boolean;
  /** The serve that counted was a NICE serve. */
  nice: boolean;
  finish: Finish;
  before: Score;
  after: Score;
  /** A tiebreak point. */
  tiebreak: boolean;
  /** What the point ended: the game, the set, or just itself. */
  ends: 'point' | 'game' | 'set';
  /** What was riding on it, for its receiver or server, before it was played. */
  pressure: Pressure;
  /** A break point for the receiver, match point or not (for the stats). */
  breakPoint: boolean;
}

export interface Bounce {
  t: number;
  x: number;
  z: number;
}

export interface TennisSet {
  timeline: TennisTimeline;
  points: TennisPoint[];
  /** Every time the ball came down on the court. */
  bounces: Bounce[];
  /** The first serve, on the video's clock: the match clock starts there. */
  start: number;
  /** When the last point was called. */
  end: number;
  winner: Slot;
}

const ZERO: Score = { points: [0, 0], games: [0, 0], sets: [0, 0], totalPoints: [0, 0], tiebreak: false };

/** Watch a point from this long before its serve. */
export const LEAD_MS = 1500;
/** The ball is on the court below this height (court units; it rests at 3). */
const GROUND = 14;
/** Lines are this wide: a ball this far out is still in. */
const LINE = 4;
/** A shot this far from the centre line is to one side, for crosscourt and down the line. */
const SIDE = 60;

/** Whoever wins the point at `before` wins the game; with it the set when the games say so. */
export function winsGame(before: Score, slot: Slot): boolean {
  const mine = before.points[slot];
  const theirs = before.points[other(slot)];
  if (before.tiebreak) return mine + 1 >= 7 && mine + 1 - theirs >= 2;
  return mine >= 3 && mine > theirs;
}

/** Winning this game wins the set: 2 games ahead by 2, or the tiebreak. */
export function winsSet(before: Score, slot: Slot): boolean {
  if (!winsGame(before, slot)) return false;
  if (before.tiebreak) return true;
  return before.games[slot] + 1 - before.games[other(slot)] >= 2;
}

/** Match point (the set is the match) beats break point; game points aren't called. */
export function pressureOf(before: Score, server: Slot): Pressure {
  for (const slot of [server, other(server)] as const) if (winsSet(before, slot)) return { kind: 'match', slot };
  const receiver = other(server);
  if (!before.tiebreak && winsGame(before, receiver)) return { kind: 'break', slot: receiver };
  return null;
}

/** Before a point's own score is known: the tiebreak is on once the games are level at the set's length. */
const tiebreakAt = (score: Score, gamesPerSet: number): boolean =>
  score.tiebreak || (score.games[0] === score.games[1] && score.games[0] >= gamesPerSet && !score.sets.some(Boolean));

/**
 * Who serves the point after `before`, by the rules: the first server, then
 * the other each game; in a tiebreak the next server in turn serves once,
 * then each player twice.
 */
export function serverBy(firstServer: Slot, before: Score, gamesPerSet: number): Slot {
  const games = before.games[0] + before.games[1];
  const byGame: Slot = games % 2 === 0 ? firstServer : other(firstServer);
  if (!tiebreakAt(before, gamesPerSet)) return byGame;
  const played = before.tiebreak ? before.points[0] + before.points[1] : 0;
  return Math.floor((played + 1) / 2) % 2 === 0 ? byGame : other(byGame);
}

/** Where the ball came down: local lows near the court's surface. */
export function bouncesOf(samples: readonly Sample[]): Bounce[] {
  const out: Bounce[] = [];
  for (let i = 1; i < samples.length - 1; i++) {
    const [x, y, z] = samples[i]!.ball;
    if (y < GROUND && y <= samples[i - 1]!.ball[1] && y < samples[i + 1]!.ball[1]) out.push({ t: samples[i]!.t, x, z });
  }
  return out;
}

/** The sample at or just before `t`. */
export const sampleAt = (samples: readonly Sample[], t: number): number => Math.max(0, lastAt(samples, t));

/** How the point ended: the last stroke, who hit it, and where the ball came down after it. */
export function finishOf(
  strokes: readonly ShotEvent[],
  winner: Slot,
  server: Slot,
  pointT: number,
  samples: readonly Sample[],
  bounces: readonly Bounce[],
): Finish {
  const last = strokes.at(-1);
  if (!last) return { kind: 'unknown' };
  if (strokes.length === 1 && isServe(last.shot))
    return winner === server ? { kind: 'ace', nice: last.niceServe } : { kind: 'double-fault' };
  const at = samples[sampleAt(samples, last.t)];
  const bounce = bounces.find((b) => b.t > last.t && b.t <= pointT);
  if (!at || !bounce) return winner === last.slot ? { kind: 'winner', ...plainWinner(last, strokes) } : unknown;
  const hitter = at.players[last.slot];
  const loser = samples[sampleAt(samples, bounce.t)]?.players[other(last.slot)];
  const ownSide = Math.sign(bounce.z) === Math.sign(hitter[2]);
  if (winner !== last.slot) {
    if (ownSide) return { kind: 'error', shot: last.shot, miss: 'net' };
    if (Math.abs(bounce.z) > COURT.baselineZ + LINE) return { kind: 'error', shot: last.shot, miss: 'long' };
    if (Math.abs(bounce.x) > COURT.singlesSidelineX + LINE) return { kind: 'error', shot: last.shot, miss: 'wide' };
    return unknown;
  }
  const line: Line =
    Math.abs(hitter[0]) < SIDE || Math.abs(bounce.x) < SIDE
      ? null
      : Math.sign(hitter[0]) === Math.sign(bounce.x)
        ? 'down the line'
        : 'crosscourt';
  const passing = !!loser && Math.abs(loser[2]) < COURT.serviceLineZ && last.shot !== 'lob';
  return { ...plainWinner(last, strokes), kind: 'winner', line, passing };
}

const unknown: Finish = { kind: 'unknown' };
const plainWinner = (last: ShotEvent, strokes: readonly ShotEvent[]) => ({
  shot: last.shot,
  line: null,
  passing: false,
  /** The return of serve. */
  ret: strokes.length === 2,
});

/** The set, point by point. */
export function tennisSet(timeline: TennisTimeline): TennisSet {
  const { samples, events, round } = timeline;
  const bounces = bouncesOf(samples);
  const points: TennisPoint[] = [];
  let shots: ShotEvent[] = [];
  let before = ZERO;
  let lastT = 0;
  for (const e of events) {
    if (e.type === 'shot') {
      shots.push(e);
      continue;
    }
    const serves = shots.filter((s) => isServe(s.shot));
    const serve = serves.at(-1);
    const strokes = serve ? shots.slice(shots.indexOf(serve)) : [];
    const server: Slot = serve?.slot ?? serverBy(round.firstServer, before, round.gamesPerSet);
    const first = serves[0];
    const serveT = serve?.t ?? Math.min(e.t, lastT + 1000);
    const ends = e.score.sets.some((n, i) => n !== before.sets[i])
      ? 'set'
      : e.score.games.some((n, i) => n !== before.games[i])
        ? 'game'
        : 'point';
    // Before the first tiebreak point the timeline's flag is still off; the point's own score says it.
    const start =
      e.score.tiebreak && !before.tiebreak ? { ...before, tiebreak: true, points: [0, 0] as const } : before;
    const receiver = other(server);
    points.push({
      n: points.length,
      from: Math.max(lastT, (first?.t ?? serveT) - LEAD_MS),
      serveT,
      t: e.t,
      server,
      winner: e.slot,
      strokes,
      secondServe: serves.length > 1,
      nice: !!serve?.niceServe,
      finish: finishOf(strokes, e.slot, server, e.t, samples, bounces),
      before: start,
      after: e.score,
      tiebreak: e.score.tiebreak,
      ends,
      pressure: pressureOf(start, server),
      breakPoint: !start.tiebreak && winsGame(start, receiver),
    });
    before = e.score;
    lastT = e.t;
    shots = [];
  }
  const firstServe = events.find((e) => e.type === 'shot' && isServe(e.shot));
  return {
    timeline,
    points,
    bounces,
    start: firstServe?.t ?? 0,
    end: points.at(-1)?.t ?? timeline.durationMs,
    winner: timeline.result.winner,
  };
}

/** The last point called by `t`: -1 before the first. */
export const pointIndexAt = (set: TennisSet, t: number): number => lastAt(set.points, t);

/* ── The score bug ─────────────────────────────────────────────────── */

export interface BugState {
  games: readonly [number, number];
  /** The points column, as shown: "0", "15", "30", "40", "AD", or a tiebreak count. Empty once the set's over. */
  points: readonly [string, string];
  /** Who's serving (or about to); null once the set's over. */
  server: Slot | null;
  tiebreak: boolean;
  /** What the bug's tab calls: "Match point", "Break point", "Deuce", "Tiebreak", or nothing. */
  call: { text: string; slot: Slot | null } | null;
  /** Strokes so far while a point's being played; null between points. */
  rally: number | null;
  /** The winner, once the set's over. */
  won: Slot | null;
}

const REGULAR = ['0', '15', '30', '40'] as const;

/** The points column for a regular game's counters, or a tiebreak's. */
export function pointsShown(score: Pick<Score, 'points' | 'tiebreak'>): [string, string] {
  const [a, b] = score.points;
  if (score.tiebreak) return [String(a), String(b)];
  if (a >= 3 && b >= 3) return a === b ? ['40', '40'] : a > b ? ['AD', '40'] : ['40', 'AD'];
  return [REGULAR[Math.min(a, 3)]!, REGULAR[Math.min(b, 3)]!];
}

export function bugAt(set: TennisSet, t: number): BugState {
  const i = pointIndexAt(set, t);
  const done = set.points[i];
  const next = set.points[i + 1];
  const score = done?.after ?? ZERO;
  if (!next)
    return {
      games: done ? set.timeline.result.score : score.games,
      points: ['', ''],
      server: null,
      tiebreak: false,
      call: null,
      rally: null,
      won: done ? set.winner : null,
    };
  const before = next.before;
  const pressure = next.pressure;
  const deuce = !before.tiebreak && before.points[0] >= 3 && before.points[0] === before.points[1];
  const call = pressure
    ? { text: pressure.kind === 'match' ? 'Match point' : 'Break point', slot: pressure.slot }
    : deuce
      ? { text: 'Deuce', slot: null }
      : before.tiebreak
        ? { text: 'Tiebreak', slot: null }
        : null;
  const playing = t >= next.serveT;
  return {
    games: before.games,
    points: pointsShown(before),
    server: next.server,
    tiebreak: before.tiebreak,
    call,
    rally: playing ? Math.max(1, lastAt(next.strokes, t) + 1) : null,
    won: null,
  };
}

/* ── The match stats ───────────────────────────────────────────────── */

export interface Stats {
  points: [number, number];
  winners: [number, number];
  aces: [number, number];
  /** NICE serves hit, counted as they're struck. */
  nice: [number, number];
  /** Break points won, of those had. */
  breaks: [{ won: number; of: number }, { won: number; of: number }];
  /** The longest rally so far, in strokes. */
  longest: number;
}

export function statsAt(set: TennisSet, t: number): Stats {
  const s: Stats = {
    points: [0, 0],
    winners: [0, 0],
    aces: [0, 0],
    nice: [0, 0],
    breaks: [
      { won: 0, of: 0 },
      { won: 0, of: 0 },
    ],
    longest: 0,
  };
  for (const p of set.points) {
    for (const stroke of p.strokes) if (stroke.t <= t && stroke.niceServe) s.nice[stroke.slot]++;
    if (p.t > t) break;
    s.points[p.winner]++;
    if (p.finish.kind === 'winner') s.winners[p.winner]++;
    if (p.finish.kind === 'ace') s.aces[p.winner]++;
    if (p.breakPoint) {
      const receiver = other(p.server);
      s.breaks[receiver].of++;
      if (p.winner === receiver) s.breaks[receiver].won++;
    }
    s.longest = Math.max(s.longest, p.strokes.length);
  }
  return s;
}

/** Every stroke so far, by player and shot type ("topspin", "slice", "serve" for any serve…). */
export function shotsAt(set: TennisSet, t: number): Map<string, number>[] {
  const out = [new Map<string, number>(), new Map<string, number>()];
  for (const p of set.points)
    for (const stroke of p.strokes) {
      if (stroke.t > t) return out;
      const key = isServe(stroke.shot) ? 'serve' : stroke.shot;
      const counts = out[stroke.slot]!;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  return out;
}

/** The match clock: from the first serve, frozen at the last point. */
export const matchClockAt = (set: TennisSet, t: number): number => Math.max(0, Math.min(t, set.end) - set.start);
