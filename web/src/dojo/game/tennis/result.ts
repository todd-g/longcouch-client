import type { Level } from '../../../couchbots/levels.ts';
import type { TennisMatch, TennisSlot } from './memory.ts';
import { TENNIS_BOT_VERSION } from './version.ts';

export interface TennisRoundSetup {
  readonly botVersion: number;
  readonly firstServer: TennisSlot | null;
  readonly players: readonly {
    readonly slot: TennisSlot;
    readonly port: number | null;
    readonly level: Level | null;
    readonly character: number;
    readonly side: 'near' | 'far';
  }[];
}

/** Call in the first service position, before the game swaps ends. */
export function tennisRoundSetup(match: TennisMatch, levels: readonly [Level | null, Level | null]): TennisRoundSetup {
  return {
    botVersion: TENNIS_BOT_VERSION,
    firstServer: match.server,
    players: match.players.map(({ character, port, slot, z }) => ({
      slot,
      port,
      level: levels[slot],
      character,
      side: z > 0 ? 'near' : 'far',
    })),
  };
}

export function tennisRoundResult(match: TennisMatch, setup: TennisRoundSetup) {
  return { ...setup, score: match.setScore, winner: match.setsWon[0] ? 0 : 1 };
}
