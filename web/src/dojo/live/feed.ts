/*
 * The decision feed on /dojo/live: what each bot's code decided (Rule lines)
 * and what Jev answered (Jev lines), in one stream, with the kills between
 * them, so the feed reads as the round's story at 1×.
 *
 * Jev is asked the same question several times a second while nothing
 * changes, so a run of identical answers from one bot is one line that counts
 * up; when it wavers between two answers, each counts up its own line. The code's lines are built from the timeline's decision events (mind.ts)
 * with three rules so a watcher can keep up:
 *   - a choice the code dropped again within DWELL_MS isn't shown: it never
 *     became something to watch;
 *   - the same line again from the same bot, or the one before it (a bot
 *     going back and forth between two plans), counts up that earlier line
 *     instead of adding one;
 *   - the bot's state panel already shows the moment-to-moment (aim, sight);
 *     the feed only has the choices.
 * A version 1 round (#87) has no decision events: its Rule lines are its phase
 * changes, so it shows fewer kinds of decision, not a broken feed.
 */
import type { MindEvent, MindSample } from './mind.ts';
import type { LiveEvent, Phase, QuestionLine } from './timeline.ts';
import { type RuleWords, eventRule } from './words.ts';

export interface FeedQuestion {
  kind: 'question';
  slot: number;
  /** Each answer in the run, in order: the same picks, though their words can change (ammunition, distance). */
  answers: QuestionLine[][];
  /** Round time of each answer in the run, in order. */
  times: number[];
  latencies: number[];
  failed: boolean;
}
export interface FeedKill {
  kind: 'kill';
  t: number;
  slot: number;
  victim: number;
}
export interface FeedRule extends RuleWords {
  kind: 'rule';
  slot: number;
  /** Each time this line happened, in order (a line that recurs counts up). */
  times: number[];
}
export type FeedItem = FeedQuestion | FeedKill | FeedRule;

/** A code choice must last this long to get a line. */
export const DWELL_MS = 900;
/** A belief about where the opponent is gets a line only if it holds this long. */
const TRACK_DWELL_MS = 2500;
/** The same Rule line within this long of the last counts up instead of adding a line. */
const FOLD_MS = 15_000;
/** A sight change this soon before a choice is what prompted it. */
const PROMPT_MS = 1200;

const PHASE_RULES: Record<Phase, RuleWords> = {
  ARM: { trigger: 'Needs a gun or ammo', choice: 'arming' },
  FIND: { trigger: 'No one in sight', choice: 'hunting' },
  ENGAGE: { trigger: 'Opponent in sight', choice: 'fighting' },
};

const keyOf = (lines: readonly QuestionLine[]): string =>
  lines.map((l) => `${l.label}\u0000${l.picked}`).join('\u0001');

const isMind = (e: LiveEvent): e is MindEvent =>
  e.type === 'intent' ||
  e.type === 'fire' ||
  e.type === 'sight' ||
  e.type === 'track' ||
  e.type === 'nav' ||
  e.type === 'supply';

/** The time the same bot's next event of the same type happened (Infinity: never). */
function nextOfType(events: readonly LiveEvent[]): number[] {
  const out = Array.from({ length: events.length }, () => Infinity);
  const seen = new Map<string, number>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (!isMind(e)) continue;
    const key = `${e.type}:${e.slot}`;
    out[i] = seen.get(key) ?? Infinity;
    seen.set(key, e.t);
  }
  return out;
}

/** Index of the last sample of `slot` at or before `t`. */
function sampleAt(bySlot: readonly MindSample[][], slot: number, t: number): MindSample | null {
  const list = bySlot[slot] ?? [];
  let lo = 0;
  let hi = list.length - 1;
  let found: MindSample | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.t <= t) {
      found = list[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export interface FeedOptions {
  minds?: readonly MindSample[] | undefined;
  /** The opponent's name for each bot ("Bot 2"). */
  opponent?: (slot: number) => string;
  /** What the page calls a slot ("Hard"); "Bot 2" without. */
  name?: (slot: number) => string;
}

export function feedItems(events: readonly LiveEvent[], options: FeedOptions = {}): FeedItem[] {
  const opponent = options.opponent ?? ((slot: number) => `Bot ${2 - slot}`);
  const name = options.name ?? ((slot: number) => `Bot ${slot + 1}`);
  const minds: MindSample[][] = [];
  for (const s of options.minds ?? []) (minds[s.slot] ??= []).push(s);
  const decided = events.some((e) => e.type === 'intent');
  const next = nextOfType(events);
  const items: FeedItem[] = [];
  /** Each bot's last two Jev runs, newest first. */
  const openJev = new Map<number, { item: FeedQuestion; key: string }[]>();
  /** Each bot's last two Rule lines, newest first. */
  const lastRules = new Map<number, FeedRule[]>();
  const lastSight = new Map<number, Extract<MindEvent, { type: 'sight' }>>();

  const addRule = (slot: number, t: number, words: RuleWords): void => {
    const recent = lastRules.get(slot) ?? [];
    const same = recent.find(
      (r) => r.trigger === words.trigger && r.choice === words.choice && t - r.times[r.times.length - 1]! < FOLD_MS,
    );
    if (same) {
      same.times.push(t);
      return;
    }
    const item: FeedRule = { kind: 'rule', slot, times: [t], ...words };
    items.push(item);
    lastRules.set(slot, [item, ...recent].slice(0, 2));
  };

  for (const [i, e] of events.entries()) {
    if (e.type === 'kill') {
      items.push({ kind: 'kill', t: e.t, slot: e.slot, victim: e.victim });
      openJev.clear();
      lastRules.clear();
      continue;
    }
    if (e.type === 'question') {
      const failed = e.status === 'failed';
      const key = keyOf(e.questions) + (failed ? '\u0002' : '');
      const runs = openJev.get(e.slot) ?? [];
      const run = runs.find((r) => r.key === key);
      if (run) {
        run.item.answers.push(e.questions);
        run.item.times.push(e.t);
        run.item.latencies.push(e.latencyMs);
        continue;
      }
      const item: FeedQuestion = {
        kind: 'question',
        slot: e.slot,
        answers: [e.questions],
        times: [e.t],
        latencies: [e.latencyMs],
        failed,
      };
      items.push(item);
      openJev.set(e.slot, [{ item, key }, ...runs].slice(0, 2));
      continue;
    }
    if (e.type === 'phase') {
      if (!decided) addRule(e.slot, e.t, PHASE_RULES[e.phase]);
      continue;
    }
    if (!isMind(e)) continue;
    if (e.type === 'sight') {
      lastSight.set(e.slot, e);
      continue;
    }
    const dwell = next[i]! - e.t;
    if ((e.type === 'intent' || e.type === 'fire') && dwell < DWELL_MS) continue;
    if (e.type === 'track' && (dwell < TRACK_DWELL_MS || sightWithin(events, i, e.slot, TRACK_DWELL_MS))) continue;
    const sight = lastSight.get(e.slot);
    const sample = sampleAt(minds, e.slot, e.t);
    const words = eventRule(e, {
      sample,
      sight: sight && e.t - sight.t <= PROMPT_MS ? sight : null,
      opponent: sample?.opponentSlot === undefined ? opponent(e.slot) : name(sample.opponentSlot),
    });
    if (words) addRule(e.slot, e.t, words);
  }
  return items;
}

/** Whether the bot spots (or loses) the opponent within `ms` after event `i`: its belief didn't hold. */
function sightWithin(events: readonly LiveEvent[], i: number, slot: number, ms: number): boolean {
  const t = events[i]!.t;
  for (let k = i + 1; k < events.length && events[k]!.t - t < ms; k++) {
    const e = events[k]!;
    if (e.type === 'sight' && e.slot === slot) return true;
  }
  return false;
}

export const itemStart = (item: FeedItem): number => (item.kind === 'kill' ? item.t : item.times[0]!);

/** How many times a line has happened by `at` (0: the line isn't shown yet). */
export function answeredBy(item: FeedQuestion | FeedRule, at: number): number {
  let n = 0;
  while (n < item.times.length && item.times[n]! <= at) n++;
  return n;
}
