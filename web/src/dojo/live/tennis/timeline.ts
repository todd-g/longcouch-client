import { Schema } from 'effect';
import { LEVELS } from '../../../couchbots/levels.ts';
import type { TennisMatch } from '../../game/tennis/memory.ts';
import { TENNIS_POINT_OUTCOMES } from '../../game/tennis/point.ts';

export const TENNIS_TIMELINE_VERSION = 1;

const SHOT_NAMES = {
  0: 'topspin',
  3: 'lob',
  5: 'slice',
  8: 'flat',
  9: 'smash',
  17: 'drop',
} as const satisfies Record<number, string>;

const SERVE_NAMES = {
  10: 'flat-serve',
  11: 'slice-serve',
  12: 'topspin-serve',
} as const satisfies Record<number, string>;

const Shot = Schema.Literals([...Object.values(SHOT_NAMES), ...Object.values(SERVE_NAMES), 'serve', 'other']);
/** Codes from the USA ROM control probes. Keep the native code for unmapped shots. */
export function tennisShot(code: number | null, serve: boolean): typeof Shot.Type {
  if (serve) return SERVE_NAMES[code as keyof typeof SERVE_NAMES] ?? 'serve';
  return SHOT_NAMES[code as keyof typeof SHOT_NAMES] ?? 'other';
}

const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const Slot = Schema.Literals([0, 1]);
const Pair = Schema.Tuple([Count, Count]);
const Position = Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]);
const Score = Schema.Struct({
  /** Native point counters. In regular games 0–3 are love, 15, 30, 40. */
  points: Pair,
  games: Pair,
  sets: Pair,
  totalPoints: Pair,
  tiebreak: Schema.Boolean,
});

/** The set-ending update clears the game's live scoreboard and writes the completed set to history. */
export function tennisPointScore(
  match: Pick<TennisMatch, 'games' | 'points' | 'setsWon' | 'setScore'>,
  totalPoints: readonly [number, number],
  tiebreakPoints: readonly [number, number] | null,
): typeof Score.Type {
  return {
    points: tiebreakPoints ? [...tiebreakPoints] : match.points,
    games: match.setsWon.some(Boolean) ? match.setScore : match.games,
    sets: match.setsWon,
    totalPoints: [...totalPoints],
    tiebreak: tiebreakPoints !== null,
  };
}

const Stamp = { t: Count, frame: Count };
const Player = Schema.Struct({
  slot: Slot,
  port: Slot,
  level: Schema.Literals(LEVELS),
  character: Schema.Number,
  characterName: Schema.String,
  side: Schema.Literals(['near', 'far']),
});
const Timeline = Schema.Struct({
  game: Schema.Literal('tennis'),
  version: Schema.Literal(TENNIS_TIMELINE_VERSION),
  round: Schema.Struct({
    id: Schema.String,
    recordedAt: Schema.String,
    commit: Schema.String,
    botVersion: Count,
    mode: Schema.Literal('exhibition'),
    court: Schema.Literal('hard'),
    sets: Schema.Literal(1),
    gamesPerSet: Schema.Literal(2),
    firstServer: Slot,
    players: Schema.Tuple([Player, Player]),
  }),
  durationMs: Count,
  /** Court units in XYZ order, one sample every two emulated frames. */
  samples: Schema.Array(Schema.Struct({ ...Stamp, ball: Position, players: Schema.Tuple([Position, Position]) })),
  events: Schema.Array(
    Schema.Union([
      Schema.Struct({
        ...Stamp,
        type: Schema.Literal('shot'),
        slot: Slot,
        shot: Shot,
        shotCode: Schema.NullOr(Count),
        niceServe: Schema.Boolean,
      }),
      Schema.Struct({
        ...Stamp,
        type: Schema.Literal('point'),
        slot: Slot,
        rallyLength: Count,
        outcome: Schema.optionalKey(Schema.Literals(TENNIS_POINT_OUTCOMES)),
        score: Score,
      }),
    ]),
  ),
  result: Schema.Struct({ winner: Slot, score: Pair, points: Pair }),
});

export type TennisTimeline = typeof Timeline.Type;

const hasTimelineShape = Schema.is(Timeline);
export function isTennisTimeline(value: unknown): value is TennisTimeline {
  if (!hasTimelineShape(value) || !(value.durationMs > 0) || !value.samples.length) return false;
  const lastPoint = [...value.events].reverse().find((event) => event.type === 'point');
  const { score, points, winner } = value.result;
  if (!lastPoint || score[winner] <= score[winner === 0 ? 1 : 0] || lastPoint.slot !== winner) return false;
  if (lastPoint.score.games.some((games, slot) => games !== score[slot])) return false;
  if (lastPoint.score.totalPoints.some((total, slot) => total !== points[slot])) return false;
  let shots = 0;
  for (const event of value.events) {
    if (event.type === 'shot') shots++;
    else {
      // Timelines written before point outcomes included an older rally count.
      if (event.outcome !== undefined && event.rallyLength !== shots) return false;
      shots = 0;
    }
  }
  return [value.samples, value.events].every((stream) =>
    stream.every(({ t }, i) => t >= (stream[i - 1]?.t ?? 0) && t <= value.durationMs),
  );
}
