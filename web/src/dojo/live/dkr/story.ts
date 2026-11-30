/*
 * A recorded Diddy Kong Racing battle told in plain words (/dojo/live?game=dkr):
 * the play-by-play beside the video and the card at the end.
 *
 * Every hit that cost bananas is a line: who hit whom, with what, and how
 * many bananas the kart it hit has left; a hit the recording couldn't credit
 * says so. A knockout is bold, with the place it leaves the kart in. An
 * escape is a line when it changed something worth seeing: a ledge drop, a
 * ramp, or a corner that took the kart to another floor, with what it was
 * getting away from and whether it was hit anyway. Ducking round a corner on
 * the same floor happens hundreds of times a battle and isn't said.
 *
 * Every line is a moment: clicking it plays the battle from just before.
 *
 * Pure: view.ts puts these on screen, tests/ts/dojo-live-dkr-view.test.ts reads them.
 */
import { countWord } from '../story.ts';
import { ordinal, raceClock } from '../kart/words.ts';
import { type Battle, type Escape, type Hit, type Out, type Slot, floorName, floorRank } from './battle.ts';

export interface DkrLine {
  /** When it's said, on the video's clock (the battle clock: GO is 0). */
  t: number;
  /** Where clicking it plays from. */
  from: number;
  /** Who it's about, the one it's about first (their colours). */
  slots: Slot[];
  text: string;
  /** Knockouts are bold; escapes are their own kind (an arrow, not a bar); quiet lines set the scene. */
  kind: 'big' | 'line' | 'escape' | 'quiet';
}

/** Play a moment from this long before it. */
export const LEAD_MS = 2500;

const bananas = (n: number): string => `${n === 0 ? 'no' : n} banana${n === 1 ? '' : 's'}`;
/** "a homing missile", "a missile", or null for a hit with nothing known about it. */
const weapon = (kind: string): string | null => (kind === 'homing missile' || kind === 'missile' ? `a ${kind}` : null);

/** "Unfair hit Hard with a homing missile. Hard has 4 bananas left." */
export function hitLine(hit: Hit, name: (slot: Slot) => string): string {
  const on = name(hit.on);
  if (hit.by === null)
    return `${on} was hit, by a shooter the recording couldn't confirm. ${capital(bananas(hit.left))} left.`;
  const with_ = weapon(hit.kind);
  if (hit.by === hit.on) return `${on} was hit by its own ${hit.kind}. ${capital(bananas(hit.left))} left.`;
  return `${name(hit.by)} hit ${on}${with_ ? ` with ${with_}` : ''}. ${on} has ${bananas(hit.left)} left.`;
}

/** "Unfair knocked Hard out with a homing missile. Hard is 4th; three karts left." */
export function outLine(out: Out, karts: number, name: (slot: Slot) => string, winner: Slot): string {
  const on = name(out.slot);
  const with_ = out.hit && out.hit.by === out.by ? weapon(out.hit.kind) : null;
  const head =
    out.by === null
      ? `${on} is out.`
      : out.by === out.slot
        ? `${on} knocked itself out.`
        : `${name(out.by)} knocked ${on} out${with_ ? ` with ${with_}` : ''}.`;
  if (out.place === 2) return `${head} ${name(winner)} wins, last kart standing.`;
  return `${head} ${on} is ${ordinal(out.place)}; ${countWord(karts)} karts left.`;
}

/** Whether an escape is worth a line: a drop, a ramp, or a change of floor. */
export const escapeSaid = (e: Escape): boolean => e.kind !== 'corner' || e.from !== e.to;

/** "Unfair dropped from the middle deck to the ground, with Hard's missile closing in. The missile still hit." */
export function escapeLine(e: Escape, name: (slot: Slot) => string): string {
  const who = name(e.slot);
  const chaser = e.chaser === null ? null : name(e.chaser);
  const why =
    e.trigger === 'missile'
      ? chaser
        ? `, with ${chaser}'s missile closing in`
        : ', with a missile closing in'
      : chaser
        ? `, with ${chaser} lined up behind`
        : '';
  const changed = e.from !== e.to;
  const way = floorRank(e.to) < floorRank(e.from) ? 'down' : 'up';
  let did: string;
  if (e.kind === 'drop')
    did = changed
      ? `${who} dropped off a ledge from the ${floorName(e.from)} to the ${floorName(e.to)}${why}.`
      : `${who} went for a ledge drop${why}, and stayed on the ${floorName(e.from)}.`;
  else if (e.kind === 'ramp')
    did = changed ? `${who} took a ramp ${way} to the ${floorName(e.to)}${why}.` : `${who} took a ramp${why}.`;
  else did = `${who} ducked round a corner and ${way} to the ${floorName(e.to)}${why}.`;
  const caught = e.hits[0];
  if (!caught) return `${did} No hit.`;
  if (e.trigger === 'missile' && caught.by !== null && caught.by === e.chaser) return `${did} The missile still hit.`;
  if (caught.by === null) return `${did} It was hit anyway.`;
  return `${did} ${name(caught.by)} hit it anyway.`;
}

export function dkrPlayByPlay(battle: Battle): DkrLine[] {
  const name = (slot: Slot): string => battle.seats.find((s) => s.slot === slot)?.name ?? `P${slot + 1}`;
  const lines: DkrLine[] = [
    {
      t: 0,
      from: 0,
      slots: [],
      text: 'Battle on Icicle Pyramid: 8 bananas each, out at none, last kart standing wins.',
      kind: 'quiet',
    },
  ];
  const outAt = new Set(battle.outs.map((o) => `${o.slot}@${o.t}`));
  for (const hit of battle.hits) {
    // A knockout's own line says who did it.
    if (hit.left === 0 && outAt.has(`${hit.on}@${hit.t}`)) continue;
    lines.push({
      t: hit.t,
      from: Math.max(0, hit.t - LEAD_MS),
      slots: hit.by === null || hit.by === hit.on ? [hit.on] : [hit.by, hit.on],
      text: hitLine(hit, name),
      kind: 'line',
    });
  }
  battle.outs.forEach((out, i) => {
    lines.push({
      t: out.t,
      from: Math.max(0, out.t - LEAD_MS),
      slots: out.by === null || out.by === out.slot ? [out.slot] : [out.by, out.slot],
      text: outLine(out, 3 - i, name, battle.winner),
      kind: 'big',
    });
  });
  for (const e of battle.escapes.filter(escapeSaid))
    lines.push({
      t: e.end,
      from: Math.max(0, e.start - LEAD_MS),
      slots: e.chaser === null ? [e.slot] : [e.slot, e.chaser],
      text: escapeLine(e, name),
      kind: 'escape',
    });
  // In time order; at the same moment the hit, then the escape it ended, then the knockout.
  const rank = { quiet: 0, line: 1, escape: 2, big: 3 } as const;
  return lines.sort((a, b) => a.t - b.t || rank[a.kind] - rank[b.kind]);
}

/** The battle clock stamp: "0:05.3". */
export const stamp = (ms: number): string => raceClock(ms / 1000);

export interface Verdict {
  winner: Slot;
  head: string;
  line: string;
  /** Everyone, the winner first: place and the right-hand words. */
  places: { slot: Slot; place: number; right: string }[];
}

/** "Unfair wins with 6 bananas left." and how it got there. */
export function battleVerdict(battle: Battle): Verdict {
  const name = (slot: Slot): string => battle.seats.find((s) => s.slot === slot)?.name ?? `P${slot + 1}`;
  const { winner, timeline } = battle;
  const result = timeline.round.results.find((r) => r.slot === winner);
  const health = result?.health ?? 0;
  const knockouts = battle.outs.filter((o) => o.by === winner).length;
  const dealt = battle.hits.filter((h) => h.by === winner).length;
  const parts = [
    `${name(winner)} knocked out ${knockouts === 0 ? 'nobody' : countWord(knockouts)} and landed ${
      dealt === 1 ? 'one confirmed hit' : `${countWord(dealt)} confirmed hits`
    }.`,
  ];
  const first = battle.outs[0];
  if (first) parts.push(`${name(first.slot)} went out first, at ${raceClock(first.t / 1000)}.`);
  const places = [
    { slot: winner, place: 1, right: `${bananas(health)} left` },
    ...[...battle.outs]
      .reverse()
      .map((o) => ({ slot: o.slot, place: o.place, right: `Out at ${raceClock(o.t / 1000)}` })),
  ];
  return {
    winner,
    head:
      health === 8
        ? `${name(winner)} wins without losing a banana`
        : `${name(winner)} wins with ${bananas(health)} left`,
    line: parts.join(' '),
    places,
  };
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
