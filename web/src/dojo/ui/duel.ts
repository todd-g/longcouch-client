import type { Hit } from '../battle-types.ts';
import type { QuestionResult } from '../types.ts';
import { withArticle } from './battle.ts';
import { ordinal, words } from './format.ts';

/*
 * The two-bot screen's arithmetic (multi-types.ts): each bot's colour and
 * names, which bot an event belongs to, one hit as a line of the duel, the
 * duel's result in words, and two bots' answers to the same questions lined
 * up row by row so a watcher sees where they differ. Pure, so
 * tests/ts/dojo-duel.test.ts covers it; duel-views.ts draws it.
 */

// ── Who's who ─────────────────────────────────────────────────────────────

/** Bot 1 and Bot 2, everywhere on the page: headlines, fighters, map, hits, answers, the finish. */
export const BOT_COLORS: readonly string[] = ['#3dd6f5', '#ff8a5c'];
export const botColor = (index: number): string => BOT_COLORS[index] ?? '#ffffff';

/** In a duel the game's own karts step back: the same hues as the one-bot screen, quieter. */
export const DUEL_CPU_COLORS: readonly string[] = ['#c58fa6', '#86b5b1'];

export interface BotIdentity {
  /** 0 for Bot 1. */
  index: number;
  /** Fighter slot. */
  slot: number;
  /** "Bot 1". */
  name: string;
  /** "Jev · Duelist", "Rules only". */
  label: string;
  /** "Bot 1 · Jev · Duelist". */
  full: string;
  /** What a sentence calls it: "Duelist", or "Bot 1" when both would read the same. */
  short: string;
  color: string;
}

/** "Jev · Duelist" → "Duelist"; "Rules only" → "Rules only". */
const lastPart = (label: string): string => label.split(' · ').at(-1)?.trim() || label.trim();

/** The bots in slot order, from their labels. Two bots that would read the same in a sentence go by "Bot 1" and "Bot 2". */
export function identities(bots: readonly { slot: number; label: string }[]): BotIdentity[] {
  const shorts = bots.map((b) => lastPart(b.label));
  const clash = new Set(shorts.filter((s, i) => shorts.indexOf(s) !== i));
  return bots.map((b, index) => {
    const name = `Bot ${index + 1}`;
    const short = shorts[index] ?? name;
    return {
      index,
      slot: b.slot,
      name,
      label: b.label,
      full: `${name} · ${b.label}`,
      short: clash.has(short) ? name : short,
      color: botColor(index),
    };
  });
}

/**
 * Which bot an event belongs to: its slot among the bots' slots. An event
 * with no slot is the first bot's (a one-bot game sends none); a slot that
 * isn't one of ours is nobody's (-1), so it never lands on the wrong bot.
 */
export function routeSlot(slot: number | undefined, slots: readonly number[]): number {
  if (slot === undefined) return 0;
  return slots.indexOf(slot);
}

// ── Hits ──────────────────────────────────────────────────────────────────

export interface DuelHitLine {
  text: string;
  /** duel: one bot hit the other. landed: a bot hit a game kart. taken: a game kart (or nobody known) hit a bot. other: the game's karts. */
  side: 'duel' | 'landed' | 'taken' | 'other';
  /** Index of the bot that fired, or null. */
  by: number | null;
  /** Index of the bot that was hit, or null. */
  on: number | null;
  out: boolean;
}

/** One hit as a line of the duel: "Duelist hit Hunter with a homing missile, 4 left". */
export function duelHitLine(
  hit: Hit,
  names: ReadonlyMap<number, string>,
  bots: readonly Pick<BotIdentity, 'slot' | 'short'>[],
): DuelHitLine {
  const botAt = (slot: number | null): number | null => {
    if (slot === null) return null;
    const i = bots.findIndex((b) => b.slot === slot);
    return i < 0 ? null : i;
  };
  const name = (slot: number): string => {
    const i = botAt(slot);
    return i !== null ? bots[i]!.short : (names.get(slot) ?? `Kart ${slot + 1}`);
  };
  const by = botAt(hit.by);
  const on = botAt(hit.on);
  const what = withArticle(hit.kind);
  const out = hit.healthLeft <= 0;
  const left = `${hit.healthLeft} left`;
  const target = name(hit.on);
  if (hit.by === null || hit.by === hit.on) {
    const own = hit.by === hit.on ? ' (its own)' : '';
    return {
      text: out ? `${target} is out: ${what}${own}` : `${target} took ${what}${own}, ${left}`,
      side: on !== null ? 'taken' : 'other',
      by: null,
      on,
      out,
    };
  }
  const side = by !== null && on !== null ? 'duel' : by !== null ? 'landed' : on !== null ? 'taken' : 'other';
  return {
    text: out
      ? `${name(hit.by)} knocked ${target} out with ${what}`
      : `${name(hit.by)} hit ${target} with ${what}, ${left}`,
    side,
    by,
    on,
    out,
  };
}

// ── The result ────────────────────────────────────────────────────────────

/** "Duelist outlasted Hunter, 2nd vs 4th": the duel in one line, from each bot's short name and place. */
export function duelResult(bots: readonly { short: string; place: number | null }[]): string {
  const [a, b] = bots;
  if (!a || !b) return '';
  if (!a.place || !b.place) return a.place ? `${a.short} placed ${ordinal(a.place)}` : '';
  if (a.place === b.place) return `${a.short} and ${b.short} both placed ${ordinal(a.place)}`;
  const [win, lose] = a.place < b.place ? [a, b] : [b, a];
  return `${win.short} outlasted ${lose.short}, ${ordinal(win.place!)} vs ${ordinal(lose.place!)}`;
}

// ── Answers side by side ──────────────────────────────────────────────────

export const RIVAL_ROW = 'The other bot';

export interface CompareRow {
  /** The option, or RIVAL_ROW where each side's option names the other bot. */
  key: string;
  label: string;
  leftMeaning?: string;
  rightMeaning?: string;
  left: number | null;
  right: number | null;
  leftPicked: boolean;
  rightPicked: boolean;
}

export interface CompareQuestion {
  id: string;
  label: string;
  rows: CompareRow[];
  /** Each side's pick as the row label, or null with no answer from that side. */
  leftPick: string | null;
  rightPick: string | null;
  /** Both answered and picked differently. */
  differ: boolean;
  leftEvidence?: string[];
  rightEvidence?: string[];
}

/**
 * Two bots' answers lined up: the same questions, one row per option with
 * each side's probability. Options that only one side was offered keep a row
 * with the other side empty. An option naming the other bot (its kart's
 * name) lines up as one row, "The other bot", since that is the same choice
 * seen from each side. A yes/no question is one row, "yes".
 */
export function compareAnswers(
  left: readonly QuestionResult[] | null,
  right: readonly QuestionResult[] | null,
  rivals: readonly [string | null, string | null],
): CompareQuestion[] {
  const ids: string[] = [];
  for (const q of [...(left ?? []), ...(right ?? [])]) if (!ids.includes(q.id)) ids.push(q.id);
  const rowKey = (name: string, rival: string | null): string =>
    rival && name.trim().toLowerCase() === rival.trim().toLowerCase() ? RIVAL_ROW : name;
  return ids.map((id) => {
    const l = left?.find((q) => q.id === id) ?? null;
    const r = right?.find((q) => q.id === id) ?? null;
    const yesNo = (l ?? r)!.type === 'noul';
    const rows: CompareRow[] = [];
    const row = (key: string): CompareRow => {
      let found = rows.find((x) => x.key === key);
      if (!found) {
        found = {
          key,
          label: key === RIVAL_ROW ? RIVAL_ROW : words(key),
          left: null,
          right: null,
          leftPicked: false,
          rightPicked: false,
        };
        rows.push(found);
      }
      return found;
    };
    const fill = (q: QuestionResult | null, side: 'left' | 'right', rival: string | null): string | null => {
      if (!q) return null;
      for (const option of q.options) {
        if (yesNo && option.name !== 'yes') continue;
        const x = row(rowKey(option.name, rival));
        x[side] = option.probability;
        if (q.evidence) x[side === 'left' ? 'leftMeaning' : 'rightMeaning'] = option.description;
        if (side === 'left') x.leftPicked = option.name === q.picked;
        else x.rightPicked = option.name === q.picked;
      }
      const key = rowKey(q.picked, rival);
      return key === RIVAL_ROW ? RIVAL_ROW : words(key);
    };
    const leftPick = fill(l, 'left', rivals[0]);
    const rightPick = fill(r, 'right', rivals[1]);
    const result: CompareQuestion = {
      id,
      label: (l ?? r)!.label,
      rows,
      leftPick,
      rightPick,
      differ: leftPick !== null && rightPick !== null && leftPick !== rightPick,
    };
    if (l?.evidence) result.leftEvidence = l.evidence;
    if (r?.evidence) result.rightEvidence = r.evidence;
    return result;
  });
}

/** Kart colours in a duel: each bot its own, the game's karts the quieter pair in slot order. */
export function duelColors(
  fighters: readonly { slot: number }[],
  bots: readonly Pick<BotIdentity, 'slot' | 'color'>[],
): Map<number, string> {
  const colors = new Map<number, string>();
  let cpu = 0;
  for (const f of [...fighters].sort((a, b) => a.slot - b.slot)) {
    const bot = bots.find((b) => b.slot === f.slot);
    colors.set(f.slot, bot ? bot.color : (DUEL_CPU_COLORS[cpu++ % DUEL_CPU_COLORS.length] ?? '#a0a8b8'));
  }
  return colors;
}

/** Bots first in slot order, then the game's karts by slot. */
export const duelOrder = <T extends { slot: number }>(fighters: readonly T[], botSlots: readonly number[]): T[] =>
  [...fighters].sort((a, b) => {
    const ia = botSlots.indexOf(a.slot);
    const ib = botSlots.indexOf(b.slot);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0 || ib >= 0) return ia >= 0 ? -1 : 1;
    return a.slot - b.slot;
  });
