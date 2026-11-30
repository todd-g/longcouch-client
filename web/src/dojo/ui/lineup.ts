import type { BotSetup, Strategy } from '../multi-types.ts';
import type { Pilot } from '../types.ts';
import type { GameId } from './games.ts';
import { GEAR_DUELIST, geBotLabel } from '../game/ge/modes.ts';
import { pilotName } from './sources.ts';

/*
 * The line-up of a battle game that can put more than one of our bots in the
 * arena (multi-types.ts): how many bots, and who drives each. Saved per game
 * in this browser. Stored text is outside input, so parsing checks every
 * field against what this game offers. Bot 1's strategy also applies when it
 * fights alone with Jev driving; its pilot then comes from the header's
 * "Who drives", as on every other screen.
 */

export const lineupKey = (game: GameId): string => `kn-dojo-lineup:${game}`;

/** Pilots a bot can have when two bots fight: bots only, nobody at the keyboard. */
export const BOT_PILOTS: readonly Pilot[] = ['jev', 'script', 'random'];

/** The default pair: one bot watching the other, one just hunting. */
export const DEFAULT_STRATEGIES: readonly string[] = ['duelist', 'hunter'];

export interface LineUp {
  /** Bots in the round: 1 or 2. */
  count: number;
  /** Always two, so switching between one and two bots keeps both setups. */
  bots: [BotSetup, BotSetup];
}

const strategyFor = (index: number, strategies: readonly Strategy[], wanted?: StoredField): string | undefined => {
  if (typeof wanted === 'string' && strategies.some((s) => s.id === wanted)) return wanted;
  const preferred = DEFAULT_STRATEGIES[index];
  return strategies.find((s) => s.id === preferred)?.id ?? strategies[index % Math.max(1, strategies.length)]?.id;
};

/** A setup with its strategy only when there is one (the contract's field is optional, never undefined). */
export const botSetup = (pilot: Pilot, strategy: string | null | undefined): BotSetup =>
  strategy ? { pilot, strategy } : { pilot };

/** One bot by itself (as today); with two, Jev with the first two default strategies. */
export function defaultLineUp(strategies: readonly Strategy[]): LineUp {
  return {
    count: 1,
    bots: [botSetup('jev', strategyFor(0, strategies)), botSetup('jev', strategyFor(1, strategies))],
  };
}

/** A stored field as JSON.parse can give it; every one is checked before use. */
type StoredField = string | number | boolean | null | readonly StoredField[] | StoredObject;
interface StoredObject {
  count?: StoredField;
  bots?: StoredField;
  pilot?: StoredField;
  strategy?: StoredField;
}

const isStored = (value: StoredField | undefined): value is StoredObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readStored(text: string | null): StoredField {
  if (!text) return null;
  try {
    // SAFETY: JSON.parse only ever yields StoredField's shapes; isStored and the checks below read it field by field.
    return JSON.parse(text) as StoredField;
  } catch {
    return null;
  }
}

/** Stored text → a line-up this game can play; anything unknown falls back to the default for that field. */
export function parseLineUp(text: string | null, strategies: readonly Strategy[], counts: readonly number[]): LineUp {
  const base = defaultLineUp(strategies);
  const data = readStored(text);
  if (!isStored(data)) return base;
  const count = typeof data.count === 'number' && counts.includes(data.count) && data.count <= 2 ? data.count : 1;
  const stored: readonly StoredField[] = Array.isArray(data.bots) ? data.bots : [];
  const read = (i: 0 | 1): BotSetup => {
    const item = stored[i];
    if (!isStored(item)) return base.bots[i];
    const pilot = BOT_PILOTS.find((p) => p === item.pilot) ?? base.bots[i].pilot;
    const fixed = strategies.some((s) => s.id === 'rules');
    const known = strategies.some((s) => s.id === item.strategy);
    const want = fixed && pilot === 'script' && !known ? 'rules' : item.strategy;
    return botSetup(pilot, strategyFor(i, strategies, want));
  };
  return { count, bots: [read(0), read(1)] };
}

/** What setBots() gets: two bots as set, or one bot with the header's pilot and Bot 1's strategy. */
export function botSetups(lineup: LineUp, alonePilot: Pilot): BotSetup[] {
  if (lineup.count >= 2) return lineup.bots.map((b) => ({ ...b }));
  return [{ ...lineup.bots[0], pilot: alonePilot }];
}

/** What the page calls a bot before the game says: "Jev · Duelist", "Rules only", "Random". */
export function setupLabel(setup: BotSetup, strategies: readonly Strategy[]): string {
  if (strategies.some((s) => s.id === 'rules' || s.id === GEAR_DUELIST))
    return geBotLabel(setup.pilot, setup.strategy, setup.level);
  const name = pilotName(setup.pilot, true);
  if (setup.pilot !== 'jev') return name;
  const strategy = strategies.find((s) => s.id === setup.strategy);
  return strategy ? `${name} · ${strategy.label}` : name;
}
