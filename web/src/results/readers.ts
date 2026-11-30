/** Every game's reader, by game id (the ids in web/static/join.js GAMES), and their display names. */
import { dkr } from './games/dkr.ts';
import { goldeneye } from './games/goldeneye.ts';
import { golf } from './games/golf.ts';
import { mk64 } from './games/mk64.ts';
import { smashRemix, ssb64 } from './games/ssb64.ts';
import { tennis } from './games/tennis.ts';
import type { GameNames, GameReader } from './types.ts';

export const READERS: Readonly<Record<string, GameReader>> = Object.fromEntries(
  [ssb64, smashRemix, dkr, tennis, golf, mk64, goldeneye].map((r) => [r.game, r]),
);

/** Display names for a game's modes, places, characters and setup slugs, or null. */
export const names = (gameId: string | null | undefined): GameNames | null =>
  (gameId && READERS[gameId]?.names) || null;
