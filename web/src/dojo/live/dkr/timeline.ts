import { Schema } from 'effect';
import { LEVELS } from '../../../couchbots/levels.ts';

export const DKR_TIMELINE_VERSION = 1;

const Slot = Schema.Literals([0, 1, 2, 3]);
const Port = Schema.Literals([1, 2, 3, 4]);
const Health = Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.Int]);
const point = { x: Schema.Number, y: Schema.Number, z: Schema.Number };
const Scene = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ ...point, id: Schema.Int, elevation: Schema.Int })),
  edges: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])),
  balloons: Schema.Array(Schema.Struct({ ...point, type: Schema.Int })),
});
const Player = Schema.Struct({
  slot: Slot,
  port: Port,
  character: Schema.String,
  level: Schema.Literals(LEVELS),
  spawn: Schema.Struct(point),
});
const Result = Schema.Struct({
  slot: Slot,
  place: Port,
  health: Schema.Int,
  hitsLanded: Schema.Int,
  hitsTaken: Schema.Int,
  eliminations: Schema.Int,
});
const Pose = Schema.Struct({
  ...point,
  slot: Slot,
  rotation: Schema.Int,
  elevation: Schema.Int,
  health: Schema.Int,
  balloon: Schema.Int,
  ammo: Schema.Int,
  upgrade: Schema.Int,
});
const Stamp = { t: Schema.Int, frame: Schema.Int };
const Clock = { ...Stamp, health: Health };
const Escape = Schema.Literals(['corner', 'ramp', 'drop']);
const Attribution = { by: Schema.NullOr(Slot), on: Slot };
const Event = Schema.Union([
  Schema.Struct({
    ...Clock,
    type: Schema.Literal('shot'),
    by: Schema.NullOr(Slot),
    target: Schema.NullOr(Slot),
    id: Schema.Int,
  }),
  Schema.Struct({ ...Clock, ...Attribution, type: Schema.Literal('hit'), kind: Schema.String, healthLeft: Schema.Int }),
  Schema.Struct({ ...Clock, ...Attribution, type: Schema.Literal('elimination') }),
  Schema.Struct({
    ...Clock,
    type: Schema.Literal('pickup'),
    slot: Slot,
    balloon: Schema.Int,
    upgrade: Schema.Int,
    ammo: Schema.Int,
  }),
  Schema.Struct({
    ...Clock,
    type: Schema.Literal('escape-start'),
    slot: Slot,
    chaser: Schema.NullOr(Slot),
    kind: Escape,
    trigger: Schema.Literals(['cone', 'missile']),
    routeFrames: Schema.Number,
  }),
  Schema.Struct({
    ...Clock,
    type: Schema.Literal('escape-end'),
    slot: Slot,
    start: Schema.Int,
    kind: Escape,
    fromFloor: Schema.Int,
    toFloor: Schema.Int,
    landed: Schema.Boolean,
  }),
]);
const Timeline = Schema.Struct({
  version: Schema.Literal(DKR_TIMELINE_VERSION),
  game: Schema.Literal('dkr'),
  durationMs: Schema.Int,
  round: Schema.Struct({
    id: Schema.String,
    recordedAt: Schema.String,
    commit: Schema.String,
    botVersion: Schema.Int,
    arena: Schema.Struct({ slug: Schema.Literal('icicle-pyramid'), name: Schema.Literal('Icicle Pyramid') }),
    frameCount: Schema.Int,
    gameTimeMs: Schema.Int,
    players: Schema.Array(Player),
    results: Schema.Array(Result),
  }),
  scene: Scene,
  samples: Schema.Array(Schema.Struct({ ...Stamp, karts: Schema.Array(Pose) })),
  events: Schema.Array(Event),
});

/** t follows the video clock from GO. frame is the exact emulator tick. */
export type DkrTimeline = typeof Timeline.Type;
export type DkrTimelineEvent = typeof Event.Type;
const isStoredTimeline = Schema.is(Timeline);

export function isDkrTimeline(value: unknown): value is DkrTimeline {
  if (!isStoredTimeline(value) || value.durationMs <= 0 || value.round.frameCount <= 0) return false;
  const four = (values: readonly unknown[]) => values.length === 4 && new Set(values).size === 4;
  if (
    !four(value.round.players.map(({ slot }) => slot)) ||
    !four(value.round.players.map(({ port }) => port)) ||
    !four(value.round.players.map(({ level }) => level)) ||
    !four(value.round.players.map(({ character }) => character)) ||
    value.round.players.some(({ character }) => character === 'Krunch') ||
    !four(value.round.results.map(({ slot }) => slot)) ||
    !four(value.round.results.map(({ place }) => place)) ||
    value.samples[0]?.t !== 0
  )
    return false;
  const ordered = (entries: readonly { frame: number; t: number }[]) =>
    entries.every(
      ({ frame, t }, i) =>
        frame >= (entries[i - 1]?.frame ?? 0) &&
        frame <= value.round.frameCount &&
        t >= (entries[i - 1]?.t ?? 0) &&
        t <= value.durationMs,
    );
  return (
    ordered(value.samples) &&
    ordered(value.events) &&
    value.samples.every(({ karts }) => four(karts.map(({ slot }) => slot)))
  );
}
