/*
 * The Mario Kart Dojo's plain words (/dojo/live?game=mk64): who's who, the
 * race clock, gaps, laps, items, and what each CouchBot is doing right now,
 * for someone who has never seen the bots' code. The play-by-play and the end
 * card are story.ts's; the numbers behind these words are race.ts's.
 *
 * Pure: view.ts puts these on screen, tests/ts/dojo-live-kart-view.test.ts reads them.
 */
import { type Level, levelName, parseLevel } from '../../../couchbots/levels.ts';
import type { ItemName } from '../../game/mk64/race-watch.ts';
import { type HitCause, KART_STATE, type KartPlayer } from './timeline.ts';

/** One CouchBot in a race, as the page names it. */
export interface KartSeat {
  slot: number;
  /** The room's player number, 1–4: its colour, and its quarter of the split screen (slot 0 is P1). */
  player: number;
  level: Level | null;
  /** "Unfair"; "Hard (P2)" when two share a level. */
  name: string;
  /** "Toad". */
  character: string;
}

/** Each racer, by slot, with the name the page calls it. */
export function kartSeats(players: readonly Pick<KartPlayer, 'slot' | 'level' | 'characterName'>[]): KartSeat[] {
  const levels = players.map((p) => parseLevel(p.level));
  return players.map((p, i) => {
    const level = levels[i] ?? null;
    const player = Math.max(1, Math.min(4, p.slot + 1));
    const shared = level !== null && levels.filter((l) => l === level).length > 1;
    const name = level ? (shared ? `${levelName(level)} (P${player})` : levelName(level)) : `P${player}`;
    return { slot: p.slot, player, level, name, character: p.characterName };
  });
}

/* ── Numbers ──────────────────────────────────────────────────────────── */

/** 1st, 2nd, 3rd, 4th. */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** The race clock, a stopwatch's way: 92.83 s is "1:32.8". */
export function raceClock(seconds: number): string {
  const tenths = Math.max(0, Math.floor(seconds * 10 + 1e-6));
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

/** A race clock stamp for the play-by-play: whole seconds, "1:32". */
export function clockStamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds + 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A gap: "3.7 s", or "0.14 s" when it's under a second. */
export function gapWords(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return s < 1 ? `${s.toFixed(2)} s` : `${s.toFixed(1)} s`;
}

/* ── Items ────────────────────────────────────────────────────────────── */

/** An item as a thing held or got ("a red shell"), and as something owned ("Easy's red shell"). */
const ITEM_WORDS: Readonly<Record<ItemName, readonly [string, string]>> = {
  none: ['nothing', 'nothing'],
  banana: ['a banana', 'banana'],
  // A bunch is five, trailing behind.
  'banana-bunch': ['five bananas', 'five bananas'],
  'green-shell': ['a green shell', 'green shell'],
  'triple-green-shell': ['three green shells', 'three green shells'],
  'red-shell': ['a red shell', 'red shell'],
  'triple-red-shell': ['three red shells', 'three red shells'],
  'blue-shell': ['a blue shell', 'blue shell'],
  lightning: ['lightning', 'lightning'],
  'fake-item-box': ['a fake item box', 'fake item box'],
  star: ['a star', 'star'],
  boo: ['a Boo', 'Boo'],
  mushroom: ['a mushroom', 'mushroom'],
  'double-mushroom': ['two mushrooms', 'two mushrooms'],
  'triple-mushroom': ['three mushrooms', 'three mushrooms'],
  'super-mushroom': ['a golden mushroom', 'golden mushroom'],
};

/** "a red shell", "three mushrooms", "lightning". */
export const itemWords = (item: ItemName): string => ITEM_WORDS[item][0];

/** The item without its article, for "Easy's red shell". */
export const itemNoun = (item: ItemName): string => ITEM_WORDS[item][1];

/** Items worth a line when a CouchBot gets one: the ones that change a race. */
export const BIG_ITEMS: ReadonlySet<ItemName> = new Set<ItemName>(['star', 'lightning', 'blue-shell']);

const RED_SHELLS: ReadonlySet<ItemName> = new Set<ItemName>(['red-shell', 'triple-red-shell']);

/* ── Laps ─────────────────────────────────────────────────────────────── */

/** "Lap 2/3", "Finished 1st", or "On the grid" before the lights. */
export function lapWords(lap: number, laps: number, finishedPlace: number | null, started: boolean): string {
  if (finishedPlace !== null) return `Finished ${ordinal(finishedPlace)}`;
  if (!started) return 'On the grid';
  return `Lap ${Math.max(1, Math.min(laps, lap + 1))}/${laps}`;
}

/* ── What it's doing ──────────────────────────────────────────────────── */

/** A hit, as what's doing sees it: what hit it, and who's behind it (by name, or itself). */
export interface RecentHit {
  cause: HitCause;
  /** Another CouchBot's name, 'self', or null when the game doesn't say. */
  by: string | 'self' | null;
}

export interface DoingContext {
  /** KART_STATE bits. */
  state: number;
  started: boolean;
  /** The race is over (three are home). */
  ended: boolean;
  /** Its place, once it's crossed the line for the last time. */
  finishedPlace: number | null;
  item: ItemName;
  /** A hit in the last moment or two, the newest. */
  hit: RecentHit | null;
  /** Whose lightning shrank it, while it's small. */
  shrunkBy: string | null;
  /** It rocket-started, and the race is a moment old. */
  rocket: boolean;
  /** It used a golden mushroom a moment ago (the boost is gold, not plain). */
  golden: boolean;
  /** In the lead. */
  leading: boolean;
  /** 1 in front. */
  position: number;
  /** The kart ahead, and the gap to it now and three seconds ago (ms); the kart behind, for a leader. */
  ahead: { name: string; gapMs: number; wasMs: number | null } | null;
  behind: { name: string; gapMs: number; wasMs: number | null } | null;
}

/** Within this, the kart ahead is "right there". */
const TAIL_MS = 600;
/** Within this and getting closer, it's closing. */
const CLOSING_MS = 1600;
/** By this much over three seconds. */
const CLOSING_BY_MS = 250;
/** A leader this far clear and going further is pulling away. */
const CLEAR_MS = 2000;

function hitWords(hit: RecentHit): string {
  const own = hit.by === 'self';
  const whose = (thing: string): string => (own ? `its own ${thing}` : hit.by ? `${hit.by}'s ${thing}` : `a ${thing}`);
  switch (hit.cause) {
    case 'red-shell':
      return `Hit by ${whose('red shell')}`;
    case 'green-shell':
      return `Hit by ${whose('green shell')}`;
    case 'blue-shell':
      return `Blown up by ${whose('blue shell')}`;
    case 'banana':
      return `Spun out on ${whose('banana')}`;
    case 'fake-item-box':
      return `Hit ${whose('fake item box')}`;
    case 'star':
      return hit.by && !own ? `Run over by ${hit.by}, starred up` : 'Run over by a starred-up kart';
    case 'lightning':
      return 'Struck by lightning';
    case 'crash':
      return 'Took a tumble';
    case 'bump':
      return 'Spun out';
  }
}

/** What a CouchBot is doing, in a few plain words: "Spun out on Hard's banana", "Closing on Unfair". */
export function kartDoing(c: DoingContext): string {
  const s = c.state;
  if (c.finishedPlace !== null)
    return c.ended ? '' : c.finishedPlace === 1 ? 'Won it. Cruising round' : 'Home. Cruising round';
  if (c.ended) return 'Still racing when it ended';
  if (!c.started) return 'Waiting for the lights';
  if (s & KART_STATE.lakitu) return 'Lakitu is fishing it out';
  if (c.hit) return hitWords(c.hit);
  if (s & KART_STATE.hit) return 'Spun out';
  if (s & KART_STATE.shrunk) return c.shrunkBy ? `Shrunk by ${c.shrunkBy}'s lightning` : 'Shrunk by lightning';
  if (s & KART_STATE.star) return 'Starred up, untouchable';
  if (s & KART_STATE.boo) return 'Invisible, thanks to its Boo';
  if (s & KART_STATE.reverse) return 'Going the wrong way';
  if (c.rocket) return 'Rocket start';
  if (s & KART_STATE.mushroom) return c.golden ? 'Golden mushroom boost' : 'Mushroom boost';
  if (s & KART_STATE.miniTurbo) return 'Mini-turbo out of a drift';
  const red = RED_SHELLS.has(c.item);
  const a = c.ahead;
  const closing = a && a.gapMs <= CLOSING_MS && a.wasMs !== null && a.wasMs - a.gapMs >= CLOSING_BY_MS;
  if (a && red && (a.gapMs <= TAIL_MS || closing)) return `Red shell ready for ${a.name}`;
  if (a && a.gapMs <= TAIL_MS) return `Right on ${a.name}'s tail`;
  if (a && closing) return `Closing on ${a.name}`;
  if (s & KART_STATE.drifting) return 'Drifting';
  if (c.item !== 'none') return `Holding ${itemWords(c.item)}`;
  if (c.leading) {
    const b = c.behind;
    if (!b) return 'Out in front';
    if (b.gapMs >= CLEAR_MS && b.wasMs !== null && b.gapMs - b.wasMs >= CLOSING_BY_MS)
      return `Pulling away from ${b.name}`;
    if (b.gapMs <= TAIL_MS) return `Leading, ${b.name} on its tail`;
    return 'Out in front';
  }
  // Nobody racing ahead of it: the ones in front are home.
  return a ? `Chasing ${a.name}` : `Racing for ${ordinal(c.position)}`;
}
