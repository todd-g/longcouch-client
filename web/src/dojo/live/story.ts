/*
 * The Dojo's plain words (/dojo/live): who's who, what each CouchBot is doing
 * right now, the play-by-play, and how a round ended, read from a recorded
 * round's timeline (timeline.ts) for someone who has never seen the bots'
 * code. The bots' own reasons, in the bots' own terms, are words.ts's: they
 * go under the hood.
 *
 * Pure: page.ts puts these on screen, tests/ts/dojo-live-story.test.ts reads them.
 */
import { type Level, levelName, parseLevel } from '../../couchbots/levels.ts';
import type { MindSample } from './mind.ts';
import { type LiveEvent, type LiveScore, type PositionSample, type RoundBot, lastAt } from './timeline.ts';
import { type IntentEvent, kindOf } from './words.ts';

export interface Seat {
  slot: number;
  /** The room's player number, 1–4: its colour, and its quarter of the split screen. */
  player: number;
  level: Level | null;
  /** "Unfair"; "Hard (P2)" when two share a level; "P3" without one. */
  name: string;
  character: string;
}

/** Each recorded player, by slot, with the name the page calls it. */
export function seatsOf(players: readonly RoundBot[]): Seat[] {
  const levels = players.map((p) => parseLevel(p.level));
  return players.map((p, i) => {
    const level = levels[i] ?? null;
    const player = Math.max(1, Math.min(4, p.port || p.slot + 1));
    const shared = level !== null && levels.filter((l) => l === level).length > 1;
    const name = level ? (shared ? `${levelName(level)} (P${player})` : levelName(level)) : `P${player}`;
    return { slot: p.slot, player, level, name, character: p.character };
  });
}

/* ── Guns ─────────────────────────────────────────────────────────────── */

const SHORT_GUNS = new Map([
  ['D5K Deutsche', 'D5K'],
  ['silenced D5K', 'Silenced D5K'],
  ['silenced PP7', 'Silenced PP7'],
  ['KF7 Soviet', 'KF7'],
]);
const LOWER_GUNS = new Map([
  ['D5K Deutsche', 'D5K'],
  ['KF7 Soviet', 'KF7'],
]);

/** No gun in hand: the game's own names for it. */
export const unarmed = (weapon: string | null | undefined): boolean =>
  !weapon || weapon === 'none' || weapon === 'slappers';

/** The standings' gun: "D5K", "Silenced PP7"; empty with bare hands. */
export const gunName = (weapon: string | null | undefined): string =>
  unarmed(weapon) ? '' : (SHORT_GUNS.get(weapon!) ?? weapon!);

/** A gun in a sentence: "the D5K", "a silenced PP7". */
export function gunWords(weapon: string, article: 'the' | 'a'): string {
  const name = LOWER_GUNS.get(weapon) ?? weapon;
  return `${article} ${name}`;
}

/* ── What it's doing ──────────────────────────────────────────────────── */

export interface DoingContext {
  dead: boolean;
  /** Its opponent's name while that opponent is up; nobody hunts a player who's down. */
  opponent: string | null;
  /** Whoever it last took out, when it's waiting where they'll come back. */
  lastVictim: string | null;
}

/** What a CouchBot is doing, in a few plain words: "Going after Hard, who's hurt". */
export function doingWords(i: IntentEvent | null, c: DoingContext): string {
  if (c.dead) return 'Down. Back in a moment';
  if (!i) return '';
  const o = c.opponent;
  const gun = i.item && !unarmed(i.item) ? gunWords(i.item, 'the') : null;
  switch (kindOf(i)) {
    case 'start':
      return 'Getting its bearings';
    case 'respawn':
      return 'Down. Back in a moment';
    case 'engage':
      if (/vulnerable|weakened/.test(i.goal)) return o ? `Going after ${o}, who's hurt` : 'Finishing off someone hurt';
      if (i.goal.startsWith('Closing in')) return o ? `Closing in on ${o}` : 'Closing in';
      if (/corner peek/.test(i.goal)) return o ? `Peeking round a corner at ${o}` : 'Peeking round a corner';
      return o ? `Going for ${o}'s head` : 'Aiming for a head';
    case 'defend':
      return o ? `Fighting ${o} up close` : 'Fighting up close';
    case 'retreat':
      if (/cover/.test(i.goal)) return 'Ducking back into cover';
      if (/reloading/.test(i.goal)) return 'Backing off to reload';
      return 'Hurt. Backing off, still shooting';
    case 'unstick':
      return 'Sliding off a wall, still shooting';
    case 'hold':
      if (/respawn/.test(i.goal))
        return c.lastVictim ? `Waiting where ${c.lastVictim} will come back` : 'Waiting where someone will come back';
      if (/chase/.test(i.goal)) return 'Holding a corner to lose its chaser';
      if (/cover/.test(i.goal)) return 'Getting its breath back in cover';
      return 'Waiting behind a corner';
    case 'opponent-respawn':
      return o ? `Waiting for ${o} to come back` : 'Waiting for someone to come back';
    case 'pursue':
      if (/fight in progress/.test(i.goal)) return 'Joining a fight';
      if (/out of cover/.test(i.goal)) return 'Peeking out of cover';
      return o ? `Hunting ${o}` : 'Looking for the next one';
    case 'flank':
      return o ? `Sneaking round behind ${o}` : 'Sneaking round';
    case 'chase-seen':
    case 'reacquire':
      return o ? `Chasing ${o}` : 'Chasing';
    case 'chase-radar':
    case 'stairs':
      return 'Following the radar';
    case 'glance':
    case 'on-top':
      return 'Turning to look';
    case 'pre-aim':
      return 'Aiming at the doorway ahead';
    case 'cut-off':
      return 'Cutting off the armour route';
    case 'reload':
      return 'Reloading';
    case 'equip':
      return 'Pulling out its gun';
    case 'rearm':
      return `No gun. Going for ${gun ?? 'one'}`;
    case 'weapon':
      return `Going for ${gun ?? 'a better gun'}`;
    case 'ammo':
      return i.reason === 'out-of-ammo' ? 'Out of ammo. Getting more' : 'Getting more ammo';
    case 'armour':
      return 'Going for body armour';
    case 'wait-pickup':
      return 'Waiting for a pickup to come back';
    case 'sweep':
      return gun ? `Grabbing ${gun}` : i.goal.endsWith('armour') ? 'Grabbing the armour' : 'Grabbing ammo';
    case 'search':
      return 'Wandering, looking for someone';
    default:
      return i.goal.startsWith('Reversing') ? 'Doubling back' : '';
  }
}

/** Whoever `slot` last took out at or before `t`, or null. */
export function lastVictimOf(events: readonly LiveEvent[], slot: number, t: number): number | null {
  let victim: number | null = null;
  for (const e of events) {
    if (e.t > t) break;
    if (e.type === 'kill' && e.slot === slot) victim = e.victim;
  }
  return victim;
}

/* ── The play-by-play ─────────────────────────────────────────────────── */

export interface PlayLine {
  t: number;
  /** Whose line it is (its colour), or null for the round's own. */
  slot: number | null;
  text: string;
  /** Said after a kill, quieter: "Its first of the round." */
  aside?: string;
  /** Kills are bold; quiet lines are the in-between. */
  kind: 'kill' | 'line' | 'quiet';
}

/** Sightings of the same pair this close together are one. */
const SIGHT_REPEAT_MS = 8000;
/** Two bots spotting each other this close together see each other. */
const MUTUAL_MS = 1500;
/** The same quiet line from one bot this soon again isn't said twice. */
const QUIET_REPEAT_MS = 15_000;

interface Round {
  events: readonly LiveEvent[];
  samples: readonly PositionSample[];
  minds?: readonly MindSample[] | undefined;
}

/** The gun `killer` last hit `victim` with, at or before `t`: the kill's gun. */
function killGun(round: Round, killer: number, victim: number, t: number, held: string | null): string | null {
  let gun: string | null = null;
  for (const e of round.events) {
    if (e.t > t) break;
    if (e.type === 'hit' && e.by === killer && e.on === victim && e.weapon !== 'damage') gun = e.weapon;
  }
  return gun ?? held;
}

/** The round's story, line by line, in time order: kills, pickups, comebacks and the moves worth a line. */
export function playByPlay(round: Round, names: readonly string[]): PlayLine[] {
  const name = (slot: number): string => names[slot] ?? `P${slot + 1}`;
  const lines: PlayLine[] = [
    { t: 0, slot: null, text: 'The round starts. Everyone begins empty-handed.', kind: 'quiet' },
  ];
  const minds: MindSample[][] = [];
  for (const m of round.minds ?? []) (minds[m.slot] ??= []).push(m);
  const mindAt = (slot: number, t: number): MindSample | null => {
    const list = minds[slot] ?? [];
    return list[lastAt(list, t)] ?? null;
  };
  const kills: number[] = [];
  const deaths: number[] = [];
  const quietAt = new Map<string, number>();
  const quiet = (t: number, slot: number, key: string, text: string): void => {
    const k = `${slot}:${key}`;
    if (t - (quietAt.get(k) ?? -Infinity) < QUIET_REPEAT_MS) return;
    quietAt.set(k, t);
    lines.push({ t, slot, text, kind: 'quiet' });
  };
  const sights: { t: number; slot: number; other: number }[] = [];

  for (const e of round.events) {
    switch (e.type) {
      case 'kill': {
        const held = mindAt(e.slot, e.t)?.weapon ?? null;
        const gun = killGun(round, e.slot, e.victim, e.t, unarmed(held) ? null : held);
        const how = !gun ? '' : unarmed(gun) ? ' with its bare hands' : ` with ${gunWords(gun, 'the')}`;
        const first = !kills[e.slot];
        kills[e.slot] = (kills[e.slot] ?? 0) + 1;
        const line: PlayLine = {
          t: e.t,
          slot: e.slot,
          text: `${name(e.slot)} took out ${name(e.victim)}${how}.`,
          kind: 'kill',
        };
        if (first) line.aside = `${name(e.slot)}'s first of the round.`;
        else if (!deaths[e.slot] && kills[e.slot]! >= 3)
          line.aside = `That's ${kills[e.slot]}, and it still hasn't gone down.`;
        lines.push(line);
        break;
      }
      case 'death':
        deaths[e.slot] = (deaths[e.slot] ?? 0) + 1;
        break;
      case 'supply':
        if (e.what === 'weapon' && e.item && !unarmed(e.item))
          lines.push({
            t: e.t,
            slot: e.slot,
            text: `${name(e.slot)} picked up ${gunWords(e.item, 'a')}.`,
            kind: 'line',
          });
        else if (e.what === 'armour')
          lines.push({ t: e.t, slot: e.slot, text: `${name(e.slot)} picked up body armour.`, kind: 'line' });
        break;
      case 'intent': {
        const kind = kindOf(e);
        if (kind === 'hold' && /respawn/.test(e.goal)) {
          const victim = lastVictimOf(round.events, e.slot, e.t);
          if (victim !== null)
            lines.push({
              t: e.t,
              slot: e.slot,
              text: `${name(e.slot)} is waiting where ${name(victim)} will come back.`,
              kind: 'line',
            });
        } else if (kind === 'retreat' && /returning fire/.test(e.goal))
          quiet(e.t, e.slot, 'hurt', `${name(e.slot)} is hurt. It backs off, still shooting.`);
        else if (kind === 'weapon' && e.item && !unarmed(e.item))
          quiet(e.t, e.slot, 'gun', `${name(e.slot)} wants a better gun: going for ${gunWords(e.item, 'the')}.`);
        else if (kind === 'search')
          quiet(e.t, e.slot, 'search', `${name(e.slot)} is wandering around, looking for someone.`);
        break;
      }
      case 'sight': {
        if (!e.seen) break;
        // Who it saw: its next state sample says, within a moment of the sighting.
        const list = minds[e.slot] ?? [];
        const next = list[lastAt(list, e.t - 1) + 1];
        if (next && next.t - e.t <= 700 && next.sees && next.opponentSlot !== undefined && next.opponentSlot !== e.slot)
          sights.push({ t: e.t, slot: e.slot, other: next.opponentSlot });
        break;
      }
    }
  }

  // Sightings: once per pair every few seconds, and "see each other" when it's mutual.
  const said: { t: number; a: number; b: number }[] = [];
  const merged = new Set<number>();
  sights.forEach(({ t, slot: a, other: b }, i) => {
    if (merged.has(i)) return;
    const pair = (x: number, y: number): boolean => (x === a && y === b) || (x === b && y === a);
    if (said.some((s) => t - s.t < SIGHT_REPEAT_MS && pair(s.a, s.b))) return;
    const j = sights.findIndex((s, k) => k > i && s.t - t < MUTUAL_MS && s.slot === b && s.other === a);
    if (j >= 0) merged.add(j);
    lines.push({
      t,
      slot: a,
      text: j >= 0 ? `${name(a)} and ${name(b)} see each other.` : `${name(a)} sees ${name(b)}.`,
      kind: 'quiet',
    });
    said.push({ t, a, b });
  });

  // Back in: health above zero again after a death.
  const seats = round.samples[0]?.bots.length ?? 0;
  for (let slot = 0; slot < seats; slot++)
    for (let i = 1; i < round.samples.length; i++) {
      const was = round.samples[i - 1]!.bots[slot];
      const now = round.samples[i]!.bots[slot];
      if (was && now && was[4] <= 0 && now[4] > 0)
        lines.push({ t: round.samples[i]!.t, slot, text: `${name(slot)} is back in.`, kind: 'quiet' });
    }

  // In time order; a kill goes before anything else said at the same moment.
  return lines.sort((a, b) => a.t - b.t || (a.kind === 'kill' ? -1 : 0) - (b.kind === 'kill' ? -1 : 0));
}

/* ── The scoreboard and how it ended ──────────────────────────────────── */

/** Slots ranked by kills, then fewer deaths, then player order. */
export function ranked(scores: readonly Pick<LiveScore, 'slot' | 'kills' | 'deaths'>[]): number[] {
  return [...scores].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.slot - b.slot).map((s) => s.slot);
}

const WORDS = [
  'none',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];
/** 0–12 as words, the rest as numbers. */
export const countWord = (n: number): string => WORDS[n] ?? String(n);

/** "A", "A and B", "A, B and C". */
export const listWords = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface Story {
  /** Whose face leads the card: the winner, or null on a tie or no score. */
  lead: number | null;
  head: string;
  line: string;
}

/** How a round really went, from its final score: the card at the end of each round. */
export function roundStory(scores: readonly LiveScore[], names: readonly string[]): Story {
  const name = (slot: number): string => names[slot] ?? `P${slot + 1}`;
  const by = new Map(scores.map((s) => [s.slot, s]));
  const order = ranked(scores);
  const top = by.get(order[0]!);
  if (!top || top.kills === 0) return { lead: null, head: 'Nobody scored this round.', line: '' };
  const tied = order.filter((slot) => by.get(slot)!.kills === top.kills);
  let head: string;
  if (tied.length > 1) head = `${listWords(tied.map(name))} tied on ${plural(top.kills, 'kill', 'kills')}.`;
  else if (top.deaths === 0)
    head = `${name(top.slot)} won it without going down once: ${plural(top.kills, 'kill', 'kills')}.`;
  else
    head = `${name(top.slot)} won it: ${plural(top.kills, 'kill', 'kills')}, ${plural(top.deaths, 'death', 'deaths')}.`;

  // Everyone else, most kills first, grouped when they took out the same number.
  const rest = order.filter((slot) => !tied.includes(slot));
  const groups: { kills: number; slots: number[] }[] = [];
  for (const slot of rest) {
    const kills = by.get(slot)!.kills;
    const group = groups.find((g) => g.kills === kills);
    if (group) group.slots.push(slot);
    else groups.push({ kills, slots: [slot] });
  }
  const parts = groups.map((g, i) => {
    const who = listWords(g.slots.map(name));
    const each = g.slots.length > 1 && g.kills > 0 ? ' each' : '';
    return `${who}${i === 0 ? ` took out ${countWord(g.kills)}` : ` ${countWord(g.kills)}`}${each}`;
  });
  // And whoever went down most, when that's a story.
  const others = scores.filter((s) => !tied.includes(s.slot));
  const most = Math.max(0, ...others.map((s) => s.deaths));
  if (most >= 3) {
    const who = others.flatMap((s) => (s.deaths === most ? [name(s.slot)] : []));
    parts.push(`${listWords(who)} went down ${countWord(most)} times${who.length > 1 ? ' each' : ''}`);
  }
  if (!parts.length) return { lead: tied.length > 1 ? null : top.slot, head, line: '' };
  // The parts have their own "and"s, so three or more take a comma before the last.
  const last = parts.length > 2 ? ', and ' : ' and ';
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(', ')}${last}${parts[parts.length - 1]}.` : `${parts[0]}.`;
  return { lead: tied.length > 1 ? null : top.slot, head, line };
}
