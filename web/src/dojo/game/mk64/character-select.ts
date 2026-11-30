import type { PadButton } from '../../types.ts';
import type { KartCharacter } from './characters.ts';

/*
 * The character select screen with four players, as menus.c
 * player_select_menu_act runs it: four cursors on a grid of eight, none
 * allowed onto a spot another holds. Pure, so the moves can be tested
 * against the game's rules without an emulator.
 */

/** The character select grid, spots 1–4 on top and 5–8 below (menus.c sCharacterGridOrder). */
const GRID: readonly KartCharacter[] = ['mario', 'luigi', 'peach', 'toad', 'yoshi', 'dk', 'wario', 'bowser'];
export const gridSpot = (character: KartCharacter): number => GRID.indexOf(character) + 1;

/** A cursor move on the character grid: the buttons pressed together, and where it lands. */
interface GridMove {
  buttons: readonly PadButton[];
  to: number;
}

/**
 * Where a cursor on `from` can go with one press, as player_select_menu_act
 * moves it: a spot another cursor is on (hovered or picked) is never entered,
 * and left or right skips past taken spots along the row.
 */
export function gridMoves(from: number, taken: ReadonlySet<number>): GridMove[] {
  const free = (spot: number): boolean => !taken.has(spot);
  const moves: GridMove[] = [];
  const top = from <= 4;
  if ([1, 2, 3].includes(from) && free(from + 5)) moves.push({ buttons: ['DR', 'DD'], to: from + 5 });
  if ([2, 3, 4].includes(from) && free(from + 3)) moves.push({ buttons: ['DL', 'DD'], to: from + 3 });
  if ([5, 6, 7].includes(from) && free(from - 3)) moves.push({ buttons: ['DR', 'DU'], to: from - 3 });
  if ([6, 7, 8].includes(from) && free(from - 5)) moves.push({ buttons: ['DL', 'DU'], to: from - 5 });
  const rowEnd = top ? 4 : 8;
  const rowStart = top ? 1 : 5;
  for (let spot = from + 1; spot <= rowEnd; spot++)
    if (free(spot)) {
      moves.push({ buttons: ['DR'], to: spot });
      break;
    }
  for (let spot = from - 1; spot >= rowStart; spot--)
    if (free(spot)) {
      moves.push({ buttons: ['DL'], to: spot });
      break;
    }
  const across = top ? from + 4 : from - 4;
  if (free(across)) moves.push({ buttons: [top ? 'DD' : 'DU'], to: across });
  return moves;
}

/** The first press of the shortest way from `from` to `to` with the others where they are, or null. */
function firstStep(from: number, to: number, taken: ReadonlySet<number>): GridMove | null {
  const first = new Map<number, GridMove>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const spot = queue.shift()!;
    for (const move of gridMoves(spot, taken)) {
      if (seen.has(move.to)) continue;
      seen.add(move.to);
      const step = first.get(spot) ?? move;
      if (move.to === to) return step;
      first.set(move.to, step);
      queue.push(move.to);
    }
  }
  return null;
}

/**
 * The next press on the character select screen: one cursor moves at a time
 * toward its own character, a cursor parked on someone else's moves aside,
 * and once every cursor is on its own each one picks. Returns the press per
 * port (null where that port waits).
 */
export function characterPresses(
  cursors: readonly number[],
  targets: readonly number[],
  picked: readonly boolean[],
): (readonly PadButton[] | null)[] {
  const presses: (readonly PadButton[] | null)[] = cursors.map(() => null);
  const home = cursors.every((spot, port) => spot === targets[port]);
  if (home) {
    for (const port of cursors.keys()) if (!picked[port]) presses[port] = ['A'];
    return presses;
  }
  const takenBy = (port: number): Set<number> => new Set(cursors.filter((_, other) => other !== port));
  for (const [port, spot] of cursors.entries()) {
    const target = targets[port]!;
    if (spot === target || cursors.includes(target)) continue;
    const step = firstStep(spot, target, takenBy(port));
    if (step) {
      presses[port] = step.buttons;
      return presses;
    }
  }
  // Every cursor still away from home waits on a spot another cursor holds:
  // move one that sits on someone else's character to a spot nobody wants.
  for (const [port, spot] of cursors.entries()) {
    if (spot === targets[port] || !targets.includes(spot)) continue;
    const taken = takenBy(port);
    for (let aside = 1; aside <= 8; aside++) {
      if (taken.has(aside) || targets.includes(aside) || aside === spot) continue;
      const step = firstStep(spot, aside, taken);
      if (step) {
        presses[port] = step.buttons;
        return presses;
      }
    }
  }
  return presses;
}
