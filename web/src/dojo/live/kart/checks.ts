import { KART_SAMPLE, KART_STATE, type KartTimeline } from './timeline.ts';

/*
 * Whether a recorded race is good enough for the channel: it finished, no
 * CouchBot sat stuck for long, Lakitu didn't spend the race fishing one out,
 * and the video ran at the game's own speed. The recorder prints these after
 * every race (tools/dojo/kart-live.mjs) and records it again when one fails.
 */

/** Slower than this (km/h) counts as stopped. */
const STOPPED_KMH = 5;
/** Longest a CouchBot may sit stopped, outside a hit, Lakitu or the finish. */
export const MAX_STUCK_MS = 6000;
/** More trips to Lakitu than this is a CouchBot that can't drive the course. */
export const MAX_LAKITU = 3;

export interface KartCheck {
  finished: boolean;
  /** Each slot's longest stop, ms. */
  stuckMs: number[];
  /** Each slot's trips to Lakitu. */
  lakitu: number[];
  /** Race clock seconds per video second while racing. */
  clockPerSecond: number;
  problems: string[];
}

export function checkRace(timeline: KartTimeline): KartCheck {
  const slots = timeline.round.players.map((p) => p.slot);
  const start = timeline.events.find((e) => e.type === 'start')?.t ?? Infinity;
  const end = timeline.events.find((e) => e.type === 'end')?.t ?? Infinity;
  const stuckMs = slots.map(() => 0);
  const since: (number | null)[] = slots.map(() => null);
  for (const row of timeline.samples) {
    if (row.t < start || row.t > end) continue;
    for (const [i, kart] of row.karts.entries()) {
      const state = kart[KART_SAMPLE.state];
      const excused = state & (KART_STATE.hit | KART_STATE.lakitu | KART_STATE.finished);
      if (kart[KART_SAMPLE.speed] < STOPPED_KMH && !excused) {
        since[i] ??= row.t;
        stuckMs[i] = Math.max(stuckMs[i]!, row.t - since[i]!);
      } else since[i] = null;
    }
  }
  const lakitu = slots.map((slot) => timeline.events.filter((e) => e.type === 'lakitu' && e.slot === slot).length);
  const finished = Number.isFinite(end) && timeline.results.filter((r) => r.timeMs !== null).length >= 3;
  const { clockPerSecond, pace } = timeline.recording;
  const name = (i: number): string => timeline.round.players[i]?.level ?? `slot ${i}`;
  const problems = [
    ...(finished ? [] : ['the race never finished']),
    ...stuckMs.flatMap((ms, i) => (ms > MAX_STUCK_MS ? [`${name(i)} sat stuck for ${(ms / 1000).toFixed(1)} s`] : [])),
    ...lakitu.flatMap((n, i) => (n > MAX_LAKITU ? [`${name(i)} needed Lakitu ${n} times`] : [])),
    ...(pace === 'game' && finished && Math.abs(clockPerSecond - 1) > 0.05
      ? [`the race ran at ${clockPerSecond.toFixed(2)}× the game's speed`]
      : []),
  ];
  return { finished, stuckMs, lakitu, clockPerSecond, problems };
}
