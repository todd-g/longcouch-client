import { Schema } from 'effect';
import { LEVELS, type Level } from '../../../couchbots/levels.ts';
import { KART_CHARACTERS, type KartCharacter } from '../../game/mk64/characters.ts';
import {
  EFFECT,
  ITEMS,
  TRIGGER,
  type ItemName,
  type KartLook,
  type Projectile,
  type RaceLook,
} from '../../game/mk64/race-watch.ts';

/*
 * A recorded Mario Kart 64 race's timeline: what the Dojo's Mario Kart channel
 * draws beside the video. Four CouchBots race VS at 150cc; this says who drove
 * which kart, the track they raced on (its centre lines and road edges, read
 * from the game, and its item boxes), where every kart was ten times a
 * second, and what happened: rocket starts, items, hits, Lakitu, lead
 * changes, laps and finishes. Every stamp `t` is ms from the video's first
 * frame; `clock` and the lap and finish times are the game's own race clock.
 *
 * The recorder (record.ts) builds it from one look at the game's memory per
 * emulated frame (race-watch.ts). It only reads: no racer sees any of this.
 * The GoldenEye timeline is ../timeline.ts; this one says `game: 'mk64'`.
 *
 * Version 1 (#…): the first.
 */
export const KART_TIMELINE_VERSION = 1;
/** Samples land at most this often (10 Hz). */
export const KART_SAMPLE_MS = 100;

export interface KartPlayer {
  /** The room player it drove as: 0 is P1. The same as its controller port. */
  slot: number;
  port: number;
  level: Level;
  character: KartCharacter;
  /** "Toad". */
  characterName: string;
}

export interface KartRoundInfo {
  id: string;
  /** ISO time the race finished recording. */
  recordedAt: string;
  commit: string;
  course: { id: number; slug: string; name: string; cup: string };
  cc: 150;
  laps: 3;
  players: KartPlayer[];
}

/** [x, z, y], whole game units. */
export type TrackPoint = [number, number, number];

export interface KartTrackPath {
  /** 0 is the main road; Yoshi Valley's other routes are 1–3. */
  id: number;
  centre: TrackPoint[];
  /** Road edges, point for point with the centre line. */
  left: TrackPoint[];
  right: TrackPoint[];
}

export interface KartTrack {
  paths: KartTrackPath[];
  itemBoxes: TrackPoint[];
}

/** One kart's sample: [x, z, y, heading, speed, lap, rank, progress, item, state]. */
export type KartSample = [number, number, number, number, number, number, number, number, number, number];
export const KART_SAMPLE = {
  x: 0,
  z: 1,
  y: 2,
  /** Radians, two places (memory.ts readKart's convention). */
  heading: 3,
  /** km/h, whole. */
  speed: 4,
  /** −1 on the grid, 0 on lap one, 3 once finished. */
  lap: 5,
  /** 1 in the lead. */
  rank: 6,
  /** Laps done plus this lap's share, three places. */
  progress: 7,
  /** ITEMS index of what it holds. */
  item: 8,
  /** KART_STATE bits. */
  state: 9,
} as const;

/** What a kart is doing, in a sample's state. */
export const KART_STATE = {
  drifting: 1,
  miniTurbo: 2,
  mushroom: 4,
  star: 8,
  /** Spinning, tumbling or flattened by something. */
  hit: 16,
  lakitu: 32,
  /** Shrunk by lightning. */
  shrunk: 64,
  boo: 128,
  reverse: 256,
  finished: 512,
} as const;

export interface KartSampleRow {
  t: number;
  /** The race clock, seconds, two places (zero until the lights go green). */
  clock: number;
  /** In slot order. */
  karts: KartSample[];
}

export const HIT_CAUSES = [
  'red-shell',
  'green-shell',
  'blue-shell',
  'banana',
  'fake-item-box',
  'star',
  'lightning',
  'bump',
  'crash',
] as const;
export type HitCause = (typeof HIT_CAUSES)[number];

export type KartEvent =
  /** The lights went green. */
  | { t: number; type: 'start' }
  | { t: number; type: 'rocket'; slot: number }
  /** Got an item from a box. */
  | { t: number; type: 'item'; slot: number; item: ItemName }
  /** Used or threw what it held (a triple's shells start circling; each mushroom of three counts). */
  | { t: number; type: 'use'; slot: number; item: ItemName }
  /** `by` used a Boo and took what this kart held (it reaches `by` a few seconds later, as an `item`). */
  | { t: number; type: 'stolen'; slot: number; by: number; item: ItemName }
  /** `by` is who threw, dropped or drove it, when the game says (it can be the kart itself). */
  | { t: number; type: 'hit'; slot: number; by: number | null; cause: HitCause }
  /** Off the track: Lakitu fishes it out. */
  | { t: number; type: 'lakitu'; slot: number }
  | { t: number; type: 'lead'; slot: number; from: number | null }
  /** Started lap 2 or 3; `lapMs` is the lap it just finished, on the race clock. */
  | { t: number; type: 'lap'; slot: number; lap: number; lapMs: number | null }
  /** Crossed the line for the last time: race clock ms. */
  | { t: number; type: 'finish'; slot: number; place: number; timeMs: number }
  /** The race is over (three karts are home); the video runs on a few seconds. */
  | { t: number; type: 'end' };

export interface KartResult {
  slot: number;
  place: number;
  /** Race clock ms; null for a kart still racing when the race ended. */
  timeMs: number | null;
}

export interface KartRecordingInfo {
  /** "game": the emulator was held to the race clock, so the video runs at the game's own speed. */
  pace: 'game' | 'emulator';
  /** Race clock seconds per video second while racing: 1 is real speed. */
  clockPerSecond: number;
  /** Emulated frames per second of video. */
  emulatedFps: number;
}

export interface KartTimeline {
  game: 'mk64';
  version: typeof KART_TIMELINE_VERSION;
  round: KartRoundInfo;
  durationMs: number;
  track: KartTrack;
  samples: KartSampleRow[];
  /** In time order. */
  events: KartEvent[];
  /** In place order. */
  results: KartResult[];
  recording: KartRecordingInfo;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const trackPoint = (p: { x: number; y: number; z: number }): TrackPoint => [
  Math.round(p.x),
  Math.round(p.z),
  Math.round(p.y),
];

/** What a kart is doing, from its effects (race-watch.ts EFFECT) as sample state bits. */
export function kartState(kart: Pick<KartLook, 'effects' | 'lakitu' | 'lap'>): number {
  const e = kart.effects;
  let state = 0;
  if (e & EFFECT.drifting) state |= KART_STATE.drifting;
  if (e & EFFECT.miniTurbo) state |= KART_STATE.miniTurbo;
  if (e & EFFECT.mushroom) state |= KART_STATE.mushroom;
  if (e & EFFECT.star) state |= KART_STATE.star;
  if (e & HIT_EFFECTS) state |= KART_STATE.hit;
  if (kart.lakitu) state |= KART_STATE.lakitu;
  if (e & EFFECT.shrunk) state |= KART_STATE.shrunk;
  if (e & EFFECT.boo) state |= KART_STATE.boo;
  if (e & EFFECT.reverse) state |= KART_STATE.reverse;
  if (kart.lap >= 3) state |= KART_STATE.finished;
  return state;
}

/** What hit a kart, and who's behind it. */
interface Blame {
  by: number | null;
  cause: HitCause;
}

/** Effects that mean something hit the kart. */
const HIT_EFFECTS =
  EFFECT.bananaSpin |
  EFFECT.greenShellTumble |
  EFFECT.crash |
  EFFECT.hitByStar |
  EFFECT.lightningStrike |
  EFFECT.squish;

/** How close (game units) a shell, banana or kart must be to have done it. */
const NEAR = 80;
/** One hit per kart in this long: the game layers several effects on one crash. */
const HIT_DEBOUNCE_MS = 1500;
/** A new leader must hold the lead this long to count. */
const LEAD_HOLD_MS = 500;
/** A blue shell used this recently explains a leader's hit. */
const BLUE_SHELL_MS = 15_000;
const MUSHROOMS = new Set([13, 14]);
const BOO = 11;
const SUPER = 15;
/** A kart that loses its item this soon after another's Boo was robbed by it. */
const BOO_THEFT_MS = 100;

const near = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * Builds a race's timeline from one look at the race per emulated frame. Pure:
 * the recorder supplies the time and the looks; tests supply made-up ones.
 */
export class KartTimelineBuilder {
  private readonly players: KartPlayer[];
  private samples: KartSampleRow[] = [];
  private events: KartEvent[] = [];
  private lastSample = -Infinity;
  private last: RaceLook | null = null;
  private started = false;
  private ended = false;
  private lastHit: number[] = [];
  private rocket: boolean[] = [];
  private lapAt: number[] = [];
  private bestLap: number[] = [];
  private finished = new Map<number, { place: number; timeMs: number }>();
  private leader: number | null = null;
  private candidate: { slot: number; since: number } | null = null;
  private lightning: { slot: number; t: number } | null = null;
  private blueShell: { slot: number; t: number } | null = null;
  private boo: { slot: number; t: number } | null = null;
  private superUsed: boolean[] = [];
  private track: KartTrack = { paths: [], itemBoxes: [] };
  private boxes = new Map<string, TrackPoint>();
  private duration = 0;

  constructor(players: readonly KartPlayer[]) {
    this.players = [...players];
  }

  /** The course's paths and edges, once the race has loaded them. */
  onTrack(paths: readonly KartTrackPathInput[]): void {
    this.track = {
      ...this.track,
      paths: paths.map((p) => ({
        id: p.id,
        centre: p.centre.map(trackPoint),
        left: p.left.map(trackPoint),
        right: p.right.map(trackPoint),
      })),
    };
  }

  /** Item boxes seen on the course (a picked-up box is gone for a moment, so they're collected as the race goes). */
  onItemBoxes(boxes: readonly { x: number; y: number; z: number }[]): void {
    for (const box of boxes) {
      const point = trackPoint(box);
      // A box bobs: two looks at one box land within a few units.
      const key = `${Math.round(point[0] / 8)},${Math.round(point[1] / 8)}`;
      if (!this.boxes.has(key)) this.boxes.set(key, point);
    }
  }

  /** One frame's look at the race, `t` ms into the video. */
  observe(t: number, look: RaceLook): void {
    this.duration = Math.max(this.duration, t);
    if (!look.racing || look.karts.length !== this.players.length) return;
    const prev = this.last;
    this.last = look;
    if (!this.started && look.raceState >= 3) {
      this.started = true;
      this.events.push({ t, type: 'start' });
    }
    // The start boost is set on the last frame of the countdown, before the race clock runs.
    if (look.raceState >= 2 && !this.ended)
      for (const [slot, kart] of look.karts.entries())
        if (!this.rocket[slot] && kart.triggers & TRIGGER.rocketStart) {
          this.rocket[slot] = true;
          this.events.push({ t, type: 'rocket', slot });
        }
    if (this.started && !this.ended) {
      if (prev) this.kartEvents(t, look, prev);
      this.leadEvents(t, look);
    }
    if (!this.ended && look.raceState >= 5) {
      this.ended = true;
      this.events.push({ t, type: 'end' });
    }
    if (t - this.lastSample >= KART_SAMPLE_MS) {
      this.lastSample = t;
      this.samples.push({
        t,
        clock: round2(look.clock),
        karts: look.karts.map((k): KartSample => [
          Math.round(k.x),
          Math.round(k.z),
          Math.round(k.y),
          round2(k.heading),
          Math.round(k.speed),
          k.lap,
          k.rank,
          round3(k.progress),
          k.item,
          kartState(k),
        ]),
      });
    }
  }

  /**
   * Each kart's changes since the last look. Items go first, for every kart, because a hit
   * this frame can be the lightning or blue shell another kart used this same frame; and
   * karts home in the same frame are placed by their crossing times, not their ports.
   */
  private kartEvents(t: number, look: RaceLook, prev: RaceLook): void {
    const karts = look.karts.flatMap((kart, slot) => {
      const before = prev.karts[slot];
      return before ? [{ slot, kart, before }] : [];
    });
    // A Boo takes its victim's item in the frame it's used: find it before reading anyone's item.
    const booUser = karts.find(({ kart, before }) => before.item === BOO && kart.item !== BOO);
    if (booUser) this.boo = { slot: booUser.slot, t };
    const ordered = booUser ? [booUser, ...karts.filter((k) => k !== booUser)] : karts;
    for (const { slot, kart, before } of ordered) {
      if (kart.lap >= 3) continue;
      // The golden mushroom stays in hand through its whole boosting window: its first boost is its use.
      const boosted = kart.effects & EFFECT.mushroom && !(before.effects & EFFECT.mushroom);
      if (kart.item === SUPER && before.item === SUPER && boosted && !this.superUsed[slot]) {
        this.superUsed[slot] = true;
        this.events.push({ t, type: 'use', slot, item: 'super-mushroom' });
      }
      this.itemEvents(t, slot, before.item, kart.item);
    }
    const projectiles = [...look.projectiles, ...prev.projectiles];
    for (const { slot, kart, before } of karts) {
      const rose = kart.effects & ~before.effects;
      if (rose & HIT_EFFECTS && t - (this.lastHit[slot] ?? -Infinity) >= HIT_DEBOUNCE_MS) {
        this.lastHit[slot] = t;
        this.events.push({ t, type: 'hit', slot, ...this.blame(t, slot, rose, kart, look, projectiles) });
      }
      if (kart.lakitu && !before.lakitu) this.events.push({ t, type: 'lakitu', slot });
    }
    const home: { slot: number; timeMs: number }[] = [];
    for (const { slot, kart, before } of karts) {
      // A kart can back over the line and cross it again: only a lap it hasn't reached before counts.
      if (kart.lap <= (this.bestLap[slot] ?? 0) || before.lap < 0) continue;
      this.bestLap[slot] = kart.lap;
      const at = Math.round(kart.lineTime * 1000);
      if (kart.lap < 3) {
        const since = this.lapAt[slot] ?? 0;
        this.events.push({ t, type: 'lap', slot, lap: kart.lap + 1, lapMs: at > since ? at - since : null });
      }
      this.lapAt[slot] = at;
      if (kart.lap >= 3 && !this.finished.has(slot)) home.push({ slot, timeMs: at });
    }
    for (const { slot, timeMs } of home.sort((a, b) => a.timeMs - b.timeMs || a.slot - b.slot)) {
      const place = this.finished.size + 1;
      this.finished.set(slot, { place, timeMs });
      this.events.push({ t, type: 'finish', slot, place, timeMs });
    }
  }

  private itemEvents(t: number, slot: number, had: number, has: number): void {
    if (had === has) return;
    const name = (i: number): ItemName => ITEMS[i] ?? 'none';
    const thief = this.boo && this.boo.slot !== slot && t - this.boo.t <= BOO_THEFT_MS ? this.boo.slot : null;
    if (had && !has && thief !== null) {
      this.events.push({ t, type: 'stolen', slot, by: thief, item: name(had) });
      // One Boo takes one item: anything else that goes in the same moment was used.
      this.boo = null;
      return;
    }
    const used = had === SUPER && this.superUsed[slot];
    this.superUsed[slot] = false;
    if (had && !used) {
      this.events.push({ t, type: 'use', slot, item: name(had) });
      if (had === 8) this.lightning = { slot, t };
      if (had === 7) this.blueShell = { slot, t };
    }
    // A mushroom of three leaves two: that's still the same box's item, not a new one.
    if (has && !(MUSHROOMS.has(had) && has === had - 1)) this.events.push({ t, type: 'item', slot, item: name(has) });
  }

  /** What hit `slot`, and who's behind it when the game shows it. */
  private blame(
    t: number,
    slot: number,
    rose: number,
    kart: KartLook,
    look: RaceLook,
    projectiles: readonly Projectile[],
  ): Blame {
    const nearest = (kinds: readonly Projectile['kind'][], others = false): Projectile | undefined =>
      projectiles
        .filter((p) => kinds.includes(p.kind) && (!others || p.owner !== slot) && near(p, kart) < NEAR)
        .sort((a, b) => near(a, kart) - near(b, kart))[0];
    const starred = (): number | null => {
      let best: number | null = null;
      for (const [other, k] of look.karts.entries())
        if (
          other !== slot &&
          k.effects & EFFECT.star &&
          near(k, kart) < NEAR &&
          (best === null || near(k, kart) < near(look.karts[best]!, kart))
        )
          best = other;
      return best;
    };
    if (rose & EFFECT.lightningStrike) {
      const recent = this.lightning && t - this.lightning.t < 1000 ? this.lightning.slot : null;
      return { by: recent, cause: 'lightning' };
    }
    if (rose & EFFECT.hitByStar) {
      const shell = nearest(['red-shell', 'blue-shell'], true);
      if (shell) return { by: shell.owner, cause: shell.kind };
      const star = starred();
      if (star !== null) return { by: star, cause: 'star' };
      if (this.blueShell && t - this.blueShell.t < BLUE_SHELL_MS && this.blueShell.slot !== slot)
        return { by: this.blueShell.slot, cause: 'blue-shell' };
      return { by: null, cause: 'red-shell' };
    }
    if (rose & EFFECT.greenShellTumble) {
      const shell = nearest(['green-shell']);
      return { by: shell?.owner ?? null, cause: 'green-shell' };
    }
    if (rose & EFFECT.crash) {
      const box = nearest(['fake-item-box']);
      if (box) return { by: box.owner, cause: 'fake-item-box' };
      const star = starred();
      return star !== null ? { by: star, cause: 'star' } : { by: null, cause: 'crash' };
    }
    // Flattened or thrown by the course itself: a Thwomp, a car, a snowman.
    if (rose & EFFECT.squish) return { by: null, cause: 'crash' };
    const banana = nearest(['banana']);
    if (banana) return { by: banana.owner, cause: 'banana' };
    const star = starred();
    if (star !== null) return { by: star, cause: 'star' };
    let other: number | null = null;
    for (const [i, k] of look.karts.entries())
      if (i !== slot && near(k, kart) < NEAR / 2 && (other === null || near(k, kart) < near(look.karts[other]!, kart)))
        other = i;
    return { by: other, cause: 'bump' };
  }

  private leadEvents(t: number, look: RaceLook): void {
    const first = look.karts.findIndex((k) => k.rank === 1);
    if (first < 0 || first === this.leader) {
      this.candidate = null;
      return;
    }
    if (this.candidate?.slot !== first) this.candidate = { slot: first, since: t };
    if (this.leader === null || t - this.candidate.since >= LEAD_HOLD_MS) {
      this.events.push({ t, type: 'lead', slot: first, from: this.leader });
      this.leader = first;
      this.candidate = null;
    }
  }

  /** Places: the karts home in the order they crossed, then the rest by where they were. */
  results(): KartResult[] {
    const home = [...this.finished.entries()]
      .sort((a, b) => a[1].place - b[1].place)
      .map(([slot, f]): KartResult => ({ slot, place: f.place, timeMs: f.timeMs }));
    const last = this.last?.karts ?? [];
    const rest = this.players
      .map((p) => p.slot)
      .filter((slot) => !this.finished.has(slot))
      .sort((a, b) => (last[b]?.progress ?? 0) - (last[a]?.progress ?? 0))
      .map((slot, i) => ({ slot, place: home.length + i + 1, timeMs: null }));
    return [...home, ...rest];
  }

  finish(round: KartRoundInfo, recording: KartRecordingInfo): KartTimeline {
    return {
      game: 'mk64',
      version: KART_TIMELINE_VERSION,
      round,
      durationMs: Math.round(this.duration),
      track: { ...this.track, itemBoxes: [...this.boxes.values()] },
      samples: this.samples,
      events: this.events,
      results: this.results(),
      recording,
    };
  }
}

export interface KartTrackPathInput {
  id: number;
  centre: readonly { x: number; y: number; z: number }[];
  left: readonly { x: number; y: number; z: number }[];
  right: readonly { x: number; y: number; z: number }[];
}

// ── Checking a stored timeline ──

const Num = Schema.Number;
const Point = Schema.Tuple([Num, Num, Num]);
const Slot = Schema.Number;
const ItemSchema = Schema.Literals(ITEMS);
const StoredPlayer = Schema.Struct({
  slot: Slot,
  port: Slot,
  level: Schema.Literals(LEVELS),
  character: Schema.Literals(KART_CHARACTERS),
  characterName: Schema.String,
});
const StoredRound = Schema.Struct({
  id: Schema.String,
  recordedAt: Schema.String,
  commit: Schema.String,
  course: Schema.Struct({ id: Num, slug: Schema.String, name: Schema.String, cup: Schema.String }),
  cc: Schema.Literal(150),
  laps: Schema.Literal(3),
  players: Schema.Array(StoredPlayer),
});
const StoredEvent = Schema.Union([
  Schema.Struct({ t: Num, type: Schema.Literal('start') }),
  Schema.Struct({ t: Num, type: Schema.Literal('rocket'), slot: Slot }),
  Schema.Struct({ t: Num, type: Schema.Literals(['item', 'use']), slot: Slot, item: ItemSchema }),
  Schema.Struct({ t: Num, type: Schema.Literal('stolen'), slot: Slot, by: Slot, item: ItemSchema }),
  Schema.Struct({
    t: Num,
    type: Schema.Literal('hit'),
    slot: Slot,
    by: Schema.NullOr(Slot),
    cause: Schema.Literals(HIT_CAUSES),
  }),
  Schema.Struct({ t: Num, type: Schema.Literal('lakitu'), slot: Slot }),
  Schema.Struct({ t: Num, type: Schema.Literal('lead'), slot: Slot, from: Schema.NullOr(Slot) }),
  Schema.Struct({ t: Num, type: Schema.Literal('lap'), slot: Slot, lap: Num, lapMs: Schema.NullOr(Num) }),
  Schema.Struct({ t: Num, type: Schema.Literal('finish'), slot: Slot, place: Num, timeMs: Num }),
  Schema.Struct({ t: Num, type: Schema.Literal('end') }),
]);
const StoredTimeline = Schema.Struct({
  game: Schema.Literal('mk64'),
  version: Schema.Literal(KART_TIMELINE_VERSION),
  round: StoredRound,
  durationMs: Num,
  track: Schema.Struct({
    paths: Schema.Array(
      Schema.Struct({ id: Num, centre: Schema.Array(Point), left: Schema.Array(Point), right: Schema.Array(Point) }),
    ),
    itemBoxes: Schema.Array(Point),
  }),
  samples: Schema.Array(
    Schema.Struct({
      t: Num,
      clock: Schema.Number,
      karts: Schema.Array(Schema.Tuple([Num, Num, Num, Num, Num, Num, Num, Num, Num, Num])),
    }),
  ),
  events: Schema.Array(StoredEvent),
  results: Schema.Array(Schema.Struct({ slot: Slot, place: Num, timeMs: Schema.NullOr(Num) })),
  recording: Schema.Struct({
    pace: Schema.Literals(['game', 'emulator']),
    clockPerSecond: Schema.Number,
    emulatedFps: Schema.Number,
  }),
});

/** A Mario Kart timeline as stored, checked before the page trusts it. */
export const isKartTimeline: (value: unknown) => value is typeof StoredTimeline.Type = Schema.is(StoredTimeline);
