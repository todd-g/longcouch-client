/** The dojo's contract for rounds with more than one of our bots in the arena. Additive: a one-bot round sends none of it and nothing in types.ts or battle-types.ts changes. */
import type { BattleFinished, BattleStatus, Fighter } from './battle-types.ts';
import type { DojoStats, Pilot } from './types.ts';
import type { SkillLevel } from './game/ge/reflexes.ts';

/** A named way of playing for a bot pilot, e.g. "hunter". The game side lists them; the page shows label and blurb. */
export interface Strategy {
  id: string;
  label: string;
  /** One plain sentence: what this strategy does differently. */
  blurb: string;
}

/** Who drives one bot. */
export interface BotSetup {
  pilot: Pilot;
  /** A strategy id for games that accept a fixed or preferred strategy. */
  strategy?: string;
  level?: SkillLevel;
}

/** One bot's live intent. */
export interface BotStatus {
  /** Fighter slot. */
  slot: number;
  /** What the page calls this bot, e.g. "Jev · Duelist" or "Rules only". */
  label: string;
  pilot: Pilot;
  strategy: string | null;
  goal: string;
  route: number[];
  targetSlot: number | null;
}

export interface BotResult {
  slot: number;
  label: string;
  pilot: Pilot;
  strategy: string | null;
  place: number;
  healthLeft: number;
  hitsLanded: number;
  hitsTaken: number;
  shotsFired: number;
  stats: DojoStats;
}

/** In a multi-bot round, `pad`, `decisionSent`, `decision`, `reflex` and `stats` payloads also carry the bot's fighter slot. */
export type FromBot<T> = T & { slot?: number };

/** `fighters` entries for our bots also carry the bot's label. */
export type MultiFighter = Fighter & { label?: string };

/** `battle` in a multi-bot round: one entry per bot in slot order. The top-level goal, route and targetSlot mirror the first bot. */
export type MultiBattleStatus = BattleStatus & { bots?: BotStatus[] };

/** `battleFinished` in a multi-bot round. The top-level fields mirror the first bot. */
export type MultiBattleFinished = BattleFinished & { bots?: BotResult[] };

/** What a multi-bot game adds to window.KNDojoGame. */
export interface DojoMultiHost {
  /** Strategies the bot can play in this game. */
  strategies(game?: string): Strategy[];
  /** How many bots a round can have, e.g. [1, 2]. */
  botCounts(game?: string): number[];
  /** Call before create(). One entry per bot. */
  setBots(bots: BotSetup[]): void;
}
