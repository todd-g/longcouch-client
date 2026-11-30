/*
 * A recorded Diddy Kong Racing battle (/dojo/live?game=dkr) read into what
 * the page draws: four CouchBots on Icicle Pyramid, 8 bananas each, last kart
 * standing. The timeline (timeline.ts, tools/dojo/README.md "The Diddy Kong
 * Racing channel") has every hit with its shooter and victim, every
 * elimination, and every escape with its floors; this file reads them into
 * hits, outs and escapes, and says where each kart stands at any moment.
 *
 * A hit whose shooter the recording couldn't confirm has `by: null`, and
 * stays that way here: the page says so rather than guessing. A hit that cost
 * no bananas isn't counted.
 *
 * Pure: view.ts puts it on screen, tests/ts/dojo-live-dkr-view.test.ts reads it.
 */
import { type Level, levelName } from '../../../couchbots/levels.ts';
import { lastAt } from '../timeline.ts';
import type { DkrTimeline, DkrTimelineEvent } from './timeline.ts';

export type Slot = 0 | 1 | 2 | 3;
export type Sample = DkrTimeline['samples'][number];
export type Pose = Sample['karts'][number];
type Of<T extends DkrTimelineEvent['type']> = Extract<DkrTimelineEvent, { type: T }>;
export type EscapeKind = Of<'escape-start'>['kind'];

/** Every kart starts with this many bananas, and is out at none. */
export const BANANAS = 8;

export interface DkrSeat {
  slot: Slot;
  /** The controller port, 1–4: its colour and its quarter of the screen. */
  player: number;
  level: Level;
  /** "Unfair". */
  name: string;
  /** "Bumper". */
  character: string;
}

export interface Hit {
  t: number;
  /** Null: the recording couldn't confirm who fired. */
  by: Slot | null;
  on: Slot;
  /** "homing missile", "missile", or "damage" when the shooter isn't known. */
  kind: string;
  /** Bananas it cost. */
  lost: number;
  /** Bananas left after it. */
  left: number;
}

export interface Out {
  t: number;
  slot: Slot;
  by: Slot | null;
  /** 4 for the first out, 2 for the last; the winner is 1. */
  place: number;
  /** The hit that did it, when there was one at that moment. */
  hit: Hit | null;
}

export interface Escape {
  start: number;
  /** When it ended; the battle's end if it never did. */
  end: number;
  slot: Slot;
  chaser: Slot | null;
  kind: EscapeKind;
  /** What set it off: a kart lined up behind (`cone`) or a missile in the air. */
  trigger: 'cone' | 'missile';
  /** Floor ids (0 ground, 1 middle deck, 3 top deck) at the start and the end. */
  from: number;
  to: number;
  landed: boolean;
  /** The hits on the escaping kart while it was getting away. */
  hits: Hit[];
}

export interface Battle {
  timeline: DkrTimeline;
  seats: DkrSeat[];
  hits: Hit[];
  outs: Out[];
  escapes: Escape[];
  winner: Slot;
  /** When the last kart was knocked out: the battle's end on the video's clock. */
  end: number;
}

export const isSlot = (n: number): n is Slot => n === 0 || n === 1 || n === 2 || n === 3;

/** The game's floor ids: 0 the ground, 1 the middle deck, 3 the top deck. */
export function floorName(elevation: number): string {
  if (elevation <= 0) return 'ground';
  if (elevation === 1) return 'middle deck';
  return 'top deck';
}

/** Up or down, between two floor ids. */
export const floorRank = (elevation: number): number => (elevation <= 0 ? 0 : elevation === 1 ? 1 : 2);

export function dkrSeats(timeline: DkrTimeline): DkrSeat[] {
  return [...timeline.round.players]
    .sort((a, b) => a.slot - b.slot)
    .map((p) => ({ slot: p.slot, player: p.port, level: p.level, name: levelName(p.level), character: p.character }));
}

export function dkrBattle(timeline: DkrTimeline): Battle {
  const hits: Hit[] = [];
  const outs: Out[] = [];
  const escapes: Escape[] = [];
  const open = new Map<number, Escape>();
  // Every event in a frame carries the health after the whole frame, so a hit is measured against
  // the health before its frame (or an earlier hit on the same kart in that frame), never the
  // event just before it: a shot or another kart's hit in the same frame would make it look free.
  let latest = [BANANAS, BANANAS, BANANAS, BANANAS];
  let before = latest;
  let frame = -1;
  for (const e of timeline.events) {
    if (e.frame !== frame) {
      before = [...latest];
      frame = e.frame;
    }
    if (e.type === 'hit') {
      const lost = Math.max(0, (before[e.on] ?? BANANAS) - e.healthLeft);
      before[e.on] = Math.min(before[e.on] ?? BANANAS, e.healthLeft);
      if (lost > 0) hits.push({ t: e.t, by: e.by, on: e.on, kind: e.kind, lost, left: e.healthLeft });
    } else if (e.type === 'elimination') {
      const hit = [...hits].reverse().find((h) => h.on === e.on && h.t === e.t) ?? null;
      outs.push({ t: e.t, slot: e.on, by: e.by, place: 0, hit });
    } else if (e.type === 'escape-start') {
      const escape: Escape = {
        start: e.t,
        end: timeline.durationMs,
        slot: e.slot,
        chaser: e.chaser,
        kind: e.kind,
        trigger: e.trigger,
        from: -1,
        to: -1,
        landed: false,
        hits: [],
      };
      open.set(e.slot * 1e9 + e.frame, escape);
      escapes.push(escape);
    } else if (e.type === 'escape-end') {
      const escape = open.get(e.slot * 1e9 + e.start);
      if (escape) {
        open.delete(e.slot * 1e9 + e.start);
        Object.assign(escape, { end: e.t, from: e.fromFloor, to: e.toFloor, landed: e.landed });
      }
    }
    latest = [...e.health];
  }
  // An escape the recording never closed keeps the floor it started and ended on, from the samples.
  for (const escape of escapes) {
    if (escape.from < 0) escape.from = poseAt(timeline.samples, escape.start, escape.slot)?.elevation ?? 1;
    if (escape.to < 0) escape.to = poseAt(timeline.samples, escape.end, escape.slot)?.elevation ?? escape.from;
    escape.hits = hits.filter((h) => h.on === escape.slot && h.t >= escape.start && h.t <= escape.end);
  }
  outs.forEach((out, i) => (out.place = 4 - i));
  const results = timeline.round.results;
  const winner = results.find((r) => r.place === 1)?.slot ?? 0;
  return {
    timeline,
    seats: dkrSeats(timeline),
    hits,
    outs,
    escapes,
    winner,
    end: outs.at(-1)?.t ?? timeline.durationMs,
  };
}

/** The recording stops this close to the last knockout (22–51 ms on the channel's 44 battles). */
export const END_SLACK_MS = 250;

/**
 * The battle's time at `videoMs` into its video. The video stops a frame or two
 * before the last knockout it ends on, so its last moments are the battle's end:
 * the winner standing, the last kart out.
 */
export const battleTime = (battle: Battle, videoMs: number): number =>
  videoMs >= battle.timeline.durationMs - END_SLACK_MS ? Math.max(videoMs, battle.end) : videoMs;

/** One kart's pose at `t`: the sample at or just before it. */
export function poseAt(samples: readonly Sample[], t: number, slot: Slot): Pose | undefined {
  const i = Math.max(0, lastAt(samples, t));
  return samples[i]?.karts.find((k) => k.slot === slot);
}

/** Every kart where it was at `t`, between two samples. */
export function posesAt(samples: readonly Sample[], t: number): Map<Slot, Pose> {
  const i = Math.max(0, lastAt(samples, t));
  const a = samples[i];
  const b = samples[i + 1];
  const out = new Map<Slot, Pose>();
  if (!a) return out;
  const k = b && b.t > a.t && t > a.t ? Math.min(1, (t - a.t) / (b.t - a.t)) : 0;
  for (const p of a.karts) {
    const q = b?.karts.find((n) => n.slot === p.slot);
    // A jump bigger than a kart can drive in a sample is a respawn or a fall: no gliding across it.
    const glide = q && Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < 400 ? k : 0;
    out.set(p.slot, {
      ...p,
      x: p.x + ((q?.x ?? p.x) - p.x) * glide,
      y: p.y + ((q?.y ?? p.y) - p.y) * glide,
      z: p.z + ((q?.z ?? p.z) - p.z) * glide,
    });
  }
  return out;
}

/* ── Where everyone stands ─────────────────────────────────────────── */

export interface Standing {
  slot: Slot;
  bananas: number;
  /** Knocked out by then: its place (4th, 3rd, 2nd), else null. */
  outPlace: number | null;
  /** The winner, once the battle's over. */
  won: boolean;
  /** Its floor id now. */
  floor: number;
  /** An escape under way, if any. */
  escaping: Escape | null;
  /** The last hit on it, if it was in the last HIT_SAID_MS. */
  hitBy: Hit | null;
  /** Confirmed hits it has landed so far, and hits it has taken. */
  dealt: number;
  taken: number;
  /** Who it knocked out so far. */
  knockouts: number;
}

/** A hit stays on a kart's row this long. */
export const HIT_SAID_MS = 2500;

/** Everyone at `t`: still in by bananas left (most first), then the outs, the latest out first. */
export function standingsAt(battle: Battle, t: number): Standing[] {
  const { timeline, seats } = battle;
  const healthAt = lastAt(timeline.events, t);
  const health = healthAt >= 0 ? timeline.events[healthAt]!.health : [BANANAS, BANANAS, BANANAS, BANANAS];
  const over = t >= battle.end;
  const rows = seats.map((seat): Standing => {
    const out = battle.outs.find((o) => o.slot === seat.slot && o.t <= t);
    const recent = [...battle.hits].reverse().find((h) => h.on === seat.slot && h.t <= t);
    return {
      slot: seat.slot,
      bananas: Math.max(0, health[seat.slot] ?? BANANAS),
      outPlace: out?.place ?? null,
      won: over && seat.slot === battle.winner,
      floor: poseAt(timeline.samples, t, seat.slot)?.elevation ?? 1,
      escaping: out ? null : (battle.escapes.find((e) => e.slot === seat.slot && e.start <= t && t < e.end) ?? null),
      hitBy: recent && t - recent.t < HIT_SAID_MS ? recent : null,
      dealt: battle.hits.filter((h) => h.by === seat.slot && h.t <= t).length,
      taken: battle.hits.filter((h) => h.on === seat.slot && h.t <= t).length,
      knockouts: battle.outs.filter((o) => o.by === seat.slot && o.t <= t).length,
    };
  });
  const port = (slot: Slot): number => seats.find((s) => s.slot === slot)?.player ?? slot;
  const outAt = (slot: Slot): number => battle.outs.find((o) => o.slot === slot)?.t ?? Infinity;
  return rows.sort((a, b) => {
    if ((a.outPlace === null) !== (b.outPlace === null)) return a.outPlace === null ? -1 : 1;
    if (a.outPlace === null) return b.bananas - a.bananas || port(a.slot) - port(b.slot);
    return outAt(b.slot) - outAt(a.slot);
  });
}

/** Shots fired by `t`, per slot. */
export function shotsAt(battle: Battle, t: number): number[] {
  const out = [0, 0, 0, 0];
  for (const e of battle.timeline.events) {
    if (e.t > t) break;
    if (e.type === 'shot' && e.by !== null) out[e.by]!++;
  }
  return out;
}
