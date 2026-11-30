/*
 * A recorded Mario Kart race at any moment, from its timeline (timeline.ts):
 * the race clock, where every kart is (gliding between the 10 Hz samples),
 * the gaps, and the race-order tower's rows with what each CouchBot is doing.
 * Everything is read at the video's own time `t` (ms from its first frame),
 * so it can't drift from the picture.
 *
 * Pure: view.ts draws it, tests/ts/dojo-live-kart-view.test.ts reads it.
 */
import { ITEMS, type ItemName } from '../../game/mk64/race-watch.ts';
import { lastAt } from '../timeline.ts';
import {
  type DoingContext,
  type KartSeat,
  type RecentHit,
  kartDoing,
  kartSeats,
  lapWords,
  raceClock,
} from './words.ts';
import { type HitCause, KART_SAMPLE as K, KART_STATE, type isKartTimeline } from './timeline.ts';

/** A stored timeline, as isKartTimeline checked it (read-only all the way down). */
export type RaceTimeline = typeof isKartTimeline extends ((value: unknown) => value is infer T) ? T : never;
type Samples = RaceTimeline['samples'];

/** A kart this far from where it was a sample ago was put back (Lakitu): it doesn't glide there. */
const TELEPORT = 600;
/** What's doing says about a hit, this long after it. */
const HIT_WORDS_MS = 1800;
/** "Rocket start" stays up this long after the lights. */
const ROCKET_WORDS_MS = 2500;
/** A golden mushroom boosts again and again for about this long. */
const GOLDEN_MS = 8000;
/** Lightning keeps a kart small for about this long. */
const SHRUNK_MS = 12_000;
/** Closing or pulling away is measured over this. */
const TREND_MS = 3000;

export interface Finish {
  t: number;
  place: number;
  /** Race clock ms. */
  timeMs: number;
}

/** A race, read once into what the page asks of it every frame. */
export interface KartRace {
  timeline: RaceTimeline;
  seats: KartSeat[];
  /** What the page calls each slot. */
  names: string[];
  /** When the lights went green and when the race ended, on the video's clock; null if the recording missed it. */
  start: number | null;
  end: number | null;
  finishes: Map<number, Finish>;
  /** Each slot's furthest progress so far, sample by sample: a lap of Lakitu or reversing never undoes it. */
  best: Float64Array[];
  hits: { t: number; slot: number; by: number | null; cause: HitCause }[];
  /** Lightning used, by whom: it shrinks everyone it reaches, hit event or not. */
  bolts: { t: number; slot: number }[];
  rockets: Set<number>;
  golden: { t: number; slot: number }[];
}

export function kartRace(timeline: RaceTimeline): KartRace {
  const seats = kartSeats(timeline.round.players);
  const names: string[] = [];
  for (const seat of seats) names[seat.slot] = seat.name;
  const count = Math.max(seats.length, timeline.samples[0]?.karts.length ?? 0);
  const best = Array.from({ length: count }, (_, slot) => {
    const out = new Float64Array(timeline.samples.length);
    let most = -Infinity;
    timeline.samples.forEach((s, i) => {
      most = Math.max(most, s.karts[slot]?.[K.progress] ?? -Infinity);
      out[i] = most;
    });
    return out;
  });
  const race: KartRace = {
    timeline,
    seats,
    names,
    start: null,
    end: null,
    finishes: new Map(),
    best,
    hits: [],
    bolts: [],
    rockets: new Set(),
    golden: [],
  };
  for (const e of timeline.events)
    if (e.type === 'start') race.start ??= e.t;
    else if (e.type === 'end') race.end ??= e.t;
    else if (e.type === 'finish') race.finishes.set(e.slot, { t: e.t, place: e.place, timeMs: e.timeMs });
    else if (e.type === 'hit') race.hits.push({ t: e.t, slot: e.slot, by: e.by, cause: e.cause });
    else if (e.type === 'rocket') race.rockets.add(e.slot);
    else if (e.type === 'use' && e.item === 'super-mushroom') race.golden.push({ t: e.t, slot: e.slot });
    else if (e.type === 'use' && e.item === 'lightning') race.bolts.push({ t: e.t, slot: e.slot });
  return race;
}

/** The sample on screen at `t`: the last at or before it (the first before the recording starts). */
export const sampleAt = (samples: Samples, t: number): number => Math.max(0, lastAt(samples, t));

/** The race clock at `t`, seconds, between the samples either side. */
export function clockAt(samples: Samples, t: number): number {
  const i = lastAt(samples, t);
  if (i < 0) return samples[0]?.clock ?? 0;
  const a = samples[i]!;
  const b = samples[i + 1];
  if (!b || b.t <= a.t || b.clock < a.clock) return a.clock;
  return a.clock + (b.clock - a.clock) * Math.min(1, (t - a.t) / (b.t - a.t));
}

/** A kart where the map draws it. */
export interface KartPose {
  x: number;
  z: number;
  y: number;
  heading: number;
  state: number;
}

const lerpAngle = (a: number, b: number, k: number): number => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

/** Every kart at `t`, gliding between the samples either side (but not across a Lakitu rescue). */
export function kartsAt(samples: Samples, t: number): KartPose[] {
  const i = lastAt(samples, t);
  const a = samples[Math.max(0, i)];
  if (!a) return [];
  const b = i >= 0 ? samples[i + 1] : undefined;
  const k = b && b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
  return a.karts.map((p, slot) => {
    const q = b?.karts[slot];
    const glide = q && Math.hypot(q[K.x] - p[K.x], q[K.z] - p[K.z]) <= TELEPORT ? k : 0;
    const to = q ?? p;
    return {
      x: p[K.x] + (to[K.x] - p[K.x]) * glide,
      z: p[K.z] + (to[K.z] - p[K.z]) * glide,
      y: p[K.y] + (to[K.y] - p[K.y]) * glide,
      heading: lerpAngle(p[K.heading], to[K.heading], glide),
      state: p[K.state],
    };
  });
}

/**
 * The race clock (seconds) when `slot` first reached `progress`, looking only at
 * samples up to `upto`; null if it hadn't by then. Between two samples it's
 * where the progress falls between them.
 */
export function clockWhenReached(race: KartRace, slot: number, progress: number, upto: number): number | null {
  const best = race.best[slot];
  const samples = race.timeline.samples;
  if (!best || upto < 0 || best[upto]! < progress) return null;
  let lo = 0;
  let hi = upto;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (best[mid]! >= progress) hi = mid;
    else lo = mid + 1;
  }
  if (lo === 0) return samples[0]!.clock;
  const before = best[lo - 1]!;
  const after = best[lo]!;
  const k = after > before ? (progress - before) / (after - before) : 1;
  const c0 = samples[lo - 1]!.clock;
  return c0 + (samples[lo]!.clock - c0) * k;
}

/**
 * How far `behind` trails `ahead` at sample `at`, in race-clock ms: how long ago
 * `ahead` was where `behind` is now. Zero when `ahead` hasn't been there (the
 * two are side by side, or the ranks and the progress briefly disagree).
 */
export function gapBetween(race: KartRace, behind: number, ahead: number, at: number): number {
  const sample = race.timeline.samples[at];
  const progress = sample?.karts[behind]?.[K.progress];
  if (!sample || progress === undefined) return 0;
  const then = clockWhenReached(race, ahead, progress, at);
  return then === null ? 0 : Math.max(0, Math.round((sample.clock - then) * 1000));
}

/** One row of the race-order tower at a moment. */
export interface TowerRow {
  slot: number;
  /** 1 in front. */
  position: number;
  /** "Lap 2/3", "Finished 1st". */
  lap: string;
  /** What the gap column says, and what kind of thing it is. */
  gap: { kind: 'none' | 'leader' | 'behind' | 'time'; text: string };
  item: ItemName;
  doing: string;
  finished: boolean;
}

const itemAt = (index: number): ItemName => ITEMS[index] ?? 'none';

/** "+3.7": the gap column's number (the unit is drawn beside it). */
const plus = (ms: number): string => `+${(Math.max(0, ms) / 1000).toFixed(1)}`;

/** The order at sample `at`: karts home by their places, then the rest by the game's rank. */
export function raceOrder(race: KartRace, at: number, t: number): number[] {
  const karts = race.timeline.samples[at]?.karts ?? [];
  const placeOf = (slot: number): number => {
    const f = race.finishes.get(slot);
    return f && f.t <= t ? f.place : Infinity;
  };
  return karts
    .map((k, slot) => ({ slot, place: placeOf(slot), rank: k[K.rank] }))
    .sort((a, b) => a.place - b.place || a.rank - b.rank || a.slot - b.slot)
    .map((k) => k.slot);
}

function recentHit(race: KartRace, slot: number, t: number): RecentHit | null {
  let found: KartRace['hits'][number] | null = null;
  for (const hit of race.hits) {
    if (hit.t > t) break;
    if (hit.slot === slot && t - hit.t <= HIT_WORDS_MS) found = hit;
  }
  if (!found) return null;
  const by = found.by === null ? null : found.by === slot ? 'self' : (race.names[found.by] ?? null);
  return { cause: found.cause, by };
}

/**
 * Whose lightning shrank `slot`: its lightning hit's, else the last bolt someone
 * else used (the timeline keeps one hit per kart per 1.5 s, so a strike just
 * after another hit has no event of its own).
 */
function shrunkBy(race: KartRace, slot: number, t: number): string | null {
  let by: number | null = null;
  let when = -Infinity;
  for (const hit of race.hits) {
    if (hit.t > t) break;
    if (hit.slot === slot && hit.cause === 'lightning' && t - hit.t <= SHRUNK_MS) [by, when] = [hit.by, hit.t];
  }
  for (const bolt of race.bolts)
    if (bolt.t <= t && bolt.t > when && bolt.slot !== slot && t - bolt.t <= SHRUNK_MS) [by, when] = [bolt.slot, bolt.t];
  return by === null || by === slot ? null : (race.names[by] ?? null);
}

/** The karts a bolt used at `t` shrank, as the samples show them: small within a second, and not just before. */
export function shrunkAfter(race: KartRace, t: number, within = 1000): number[] {
  const samples = race.timeline.samples;
  // The last look strictly before the bolt: one on its very frame may already show it.
  const from = lastAt(samples, t - 1);
  const before = samples[from];
  const out = new Set<number>();
  for (let i = from + 1; i < samples.length && samples[i]!.t <= t + within; i++)
    samples[i]!.karts.forEach((k, slot) => {
      if (k[K.state] & KART_STATE.shrunk && !((before?.karts[slot]?.[K.state] ?? 0) & KART_STATE.shrunk)) out.add(slot);
    });
  return [...out];
}

/** The race-order tower at `t`: a row per CouchBot, in race order. */
export function towerAt(race: KartRace, t: number): TowerRow[] {
  const samples = race.timeline.samples;
  if (!samples.length) return [];
  const at = sampleAt(samples, t);
  const was = sampleAt(samples, t - TREND_MS);
  const order = raceOrder(race, at, t);
  const started = race.start !== null && t >= race.start;
  const ended = race.end !== null && t >= race.end;
  const laps = race.timeline.round.laps;
  const leader = order[0]!;
  const home = (slot: number): Finish | null => {
    const f = race.finishes.get(slot);
    return f && f.t <= t ? f : null;
  };
  const winner = [...race.finishes.values()].find((f) => f.place === 1 && f.t <= t) ?? null;
  const pair = (behind: number, ahead: number) => ({
    gapMs: gapBetween(race, behind, ahead, at),
    wasMs: was < at ? gapBetween(race, behind, ahead, was) : null,
  });
  return order.map((slot, i): TowerRow => {
    const kart = samples[at]!.karts[slot]!;
    const finish = home(slot);
    const item = itemAt(kart[K.item]);
    let gap: TowerRow['gap'] = { kind: 'none', text: '' };
    if (finish && winner)
      gap =
        finish.place === 1
          ? { kind: 'time', text: raceClock(finish.timeMs / 1000) }
          : { kind: 'behind', text: plus(finish.timeMs - winner.timeMs) };
    else if (started && i === 0) gap = { kind: 'leader', text: 'Leader' };
    else if (started) gap = { kind: 'behind', text: plus(gapBetween(race, slot, leader, at)) };
    const aheadSlot = order[i - 1];
    const behindSlot = order[i + 1];
    const racing = (s: number | undefined): s is number => s !== undefined && !home(s);
    const context: DoingContext = {
      state: kart[K.state],
      started,
      ended,
      finishedPlace: finish?.place ?? null,
      item,
      hit: recentHit(race, slot, t),
      shrunkBy: shrunkBy(race, slot, t),
      rocket: race.rockets.has(slot) && started && t - race.start! <= ROCKET_WORDS_MS,
      golden: race.golden.some((g) => g.slot === slot && g.t <= t && t - g.t <= GOLDEN_MS),
      leading: i === 0,
      position: i + 1,
      ahead: racing(aheadSlot) ? { name: race.names[aheadSlot] ?? '', ...pair(slot, aheadSlot) } : null,
      behind: i === 0 && racing(behindSlot) ? { name: race.names[behindSlot] ?? '', ...pair(behindSlot, slot) } : null,
    };
    return {
      slot,
      position: i + 1,
      lap: lapWords(kart[K.lap], laps, finish?.place ?? null, started),
      gap,
      item,
      doing: kartDoing(context),
      finished: !!finish,
    };
  });
}

/**
 * Each lap's time for `slot` as far as `t` (race clock ms): the laps it has
 * finished, from the lap events and, for the last, its finish. Null for a lap
 * it hasn't finished.
 */
export function lapTimes(race: KartRace, slot: number, t: number): (number | null)[] {
  const laps = race.timeline.round.laps;
  const out: (number | null)[] = Array.from({ length: laps }, () => null);
  for (const e of race.timeline.events) {
    if (e.t > t) break;
    if (e.type === 'lap' && e.slot === slot && e.lap >= 2 && e.lap <= laps) out[e.lap - 2] = e.lapMs;
  }
  const finish = race.finishes.get(slot);
  if (finish && finish.t <= t) {
    const before = out.slice(0, laps - 1);
    if (before.every((ms) => ms !== null)) out[laps - 1] = finish.timeMs - before.reduce((a, b) => a! + b!, 0)!;
  }
  return out;
}
