import { LEVELS, type Level } from '../../../couchbots/levels.ts';
import type { KartCharacter } from '../../game/mk64/characters.ts';

/*
 * Who drives what in each recorded race. The game gives every player a
 * different character and every port its own place on the grid, so both are
 * chosen on purpose and turned between races: over eight races each level
 * drives each of the eight characters once and starts from each port twice.
 * A level's place is then down to the level, not its kart or its spot.
 */

/** Two groups of four: the select screen's top row, then its bottom row. */
const GROUPS: readonly (readonly KartCharacter[])[] = [
  ['mario', 'luigi', 'peach', 'toad'],
  ['yoshi', 'dk', 'wario', 'bowser'],
];

export interface LineupSeat {
  port: number;
  level: Level;
  character: KartCharacter;
}

/** Race `n`'s four seats, port 0 first. */
export function kartLineup(n: number): LineupSeat[] {
  if (!Number.isSafeInteger(n) || n < 0) throw Error('A lineup number is a whole number');
  const group = GROUPS[n % 2]!;
  const turn = Math.floor(n / 2);
  return [0, 1, 2, 3].map((port) => ({
    port,
    level: LEVELS[(port + n) % 4]!,
    character: group[(port + turn) % 4]!,
  }));
}
