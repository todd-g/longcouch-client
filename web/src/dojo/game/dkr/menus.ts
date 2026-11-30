import type { PadFrame } from '../../types.ts';
import type { DkrMemory } from './memory.ts';

export const ICICLE_PYRAMID = 27;
export const GAME_MODE = 0x801234ec;
export const TRACKS_MODE = 0x800df4b8;
export const MENU = { title: 0, characters: 3, tracks: 15, results: 17, game: 19, boot: 26, caution: 28 };
export const NEUTRAL: PadFrame = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
const rosterTable = 0x801263cc;
const joined = 0x801263d4;
const confirmed = 0x801263dc;
const cursor = 0x801263e8;
const tableSizes = new Map([
  [0x800dfdd0, 8],
  [0x800dfe40, 9],
  [0x800dfec0, 9],
  [0x800dff40, 10],
]);
export const ICICLE_TILE = 0x801268e8 + (2 * 6 + 5) * 2; // gTrackSelectIDs[2][5], s16
const directions = ['up', 'down', 'left', 'right'] as const;
const directionFields = [
  [0, 2],
  [2, 2],
  [4, 4],
  [8, 4],
] as const;
type Direction = (typeof directions)[number];
type Action = Direction | 'A' | 'B' | 'START';
export type MenuInput = { port: number; action: Action };
type Character = { id: number; moves: readonly (readonly number[])[] };
type CharacterSelect = { cursors: number[]; ready: boolean[]; table: Character[] };

function readCharacterSelect(mem: DkrMemory, players: number): CharacterSelect {
  const table = mem.u32(rosterTable);
  return {
    cursors: Array.from({ length: players }, (_, port) => (mem.u8(joined + port) ? mem.s8(cursor + port) : -1)),
    ready: Array.from({ length: players }, (_, port) => !!mem.u8(confirmed + port)),
    table: Array.from({ length: tableSizes.get(table) ?? 0 }, (_, i) => {
      const entry = table + i * 14;
      return {
        id: mem.s16(entry + 12),
        moves: directionFields.map(([offset, size]) =>
          Array.from({ length: size }, (_, j) => mem.s8(entry + offset + j)).filter((id) => id >= 0),
        ),
      };
    }),
  };
}

export function characterInput(
  state: CharacterSelect,
  ids: readonly number[],
  hostOwnsCursor = false,
): MenuInput | undefined {
  const { cursors, ready, table } = state;
  if (!table.length) return;
  const missing = cursors.indexOf(-1);
  if (missing !== -1) return { port: missing, action: 'A' };
  const targets = ids.map((id) => table.findIndex((entry) => entry.id === id));
  if (targets.some((target) => target < 0)) throw Error('DKR character is unavailable.');
  if (cursors.every((choice, port) => choice === targets[port])) {
    const unready = ready.indexOf(false);
    return { port: unready === -1 ? Number(hostOwnsCursor) : unready, action: 'A' };
  }

  // The game skips claimed cursors using the ROM's ordered fallbacks for each direction.
  // Search the cursor combinations so a player can move aside when two picks block each other.
  const queue: { cursors: number[]; first?: MenuInput }[] = [{ cursors }];
  const seen = new Set([cursors.join(',')]);
  for (const step of queue) {
    for (const [port, choice] of step.cursors.entries()) {
      if (hostOwnsCursor && port === 0) continue;
      for (const [i, action] of directions.entries()) {
        const next = table[choice]?.moves[i]?.find((candidate) => !step.cursors.includes(candidate));
        if (next === undefined) continue;
        const moved = [...step.cursors];
        moved[port] = next;
        const first = step.first ?? { port, action: ready[port] ? 'B' : action };
        if (moved.every((position, slot) => position === targets[slot])) return first;
        const key = moved.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({ cursors: moved, first });
      }
    }
  }
  throw Error('DKR character selection has no route to the requested lineup.');
}

export type MenuState = ReturnType<typeof readMenu>;
export function readMenu(mem: DkrMemory, players: number) {
  const gates = mem.gates();
  return {
    ...gates,
    bootPhase: gates.menu === MENU.boot ? mem.s32(0x80126c20) : 0, // gBootMenuPhase
    mergingSaves: gates.menu === MENU.game && mem.s32(0x801263d8) !== 0,
    characterSelect: gates.menu === MENU.characters ? readCharacterSelect(mem, players) : undefined,
    resultOption: mem.s32(0x80126a68), // gMenuOption
    resultSubOption: mem.s32(0x800e0988), // gMenuSubOption
  };
}

export function menuInput(
  state: MenuState,
  ids: readonly number[] | undefined,
  reselect = false,
): MenuInput | undefined {
  const g = state;
  const host = (action: Action): MenuInput => ({ port: 0, action });
  if (g.delay !== 0 || (g.ignore > 0 && g.menu !== MENU.boot)) return;
  if (g.menu === MENU.boot && g.bootPhase === 2) return host('B');
  if (g.menu === MENU.title && g.map === 23) return host('START');
  if (g.menu === MENU.characters && g.characterSelect) {
    if (ids) return characterInput(g.characterSelect, ids);
    const { cursors, ready } = g.characterSelect;
    const missing = cursors.indexOf(-1);
    const unready = ready.indexOf(false);
    return { port: missing >= 0 ? missing : Math.max(0, unready), action: 'A' };
  }
  if (g.menu === MENU.caution) return host('A');
  if (g.menu === MENU.game && !g.mergingSaves) return host(g.index < g.stage ? 'down' : 'A');
  if (g.menu === MENU.results && g.stage >= 0) {
    if (g.resultSubOption) return host('B');
    return host(g.stage === 0 || g.resultOption === 0 ? 'A' : 'up'); // Select Track
  }
  if (g.menu !== MENU.tracks) return;
  if (g.trackType === 1) return host('A');
  if (g.trackType !== 0) return;
  if (reselect) return host('B');
  // Column 5 is unavailable on the Future Fun Land row.
  if (g.gridY === 4) return host('up');
  if (g.gridX < 5) return host('right');
  if (g.gridY !== 2) return host(g.gridY < 2 ? 'down' : 'up');
  // A fresh grid may still have the locked preview cached at the current cursor.
  return host(g.preview === ICICLE_PYRAMID ? 'A' : 'left');
}

export function menuPad(action: Action): PadFrame {
  if (action === 'up' || action === 'down') return { ...NEUTRAL, stickY: action === 'up' ? 1 : -1 };
  if (action === 'left' || action === 'right') return { ...NEUTRAL, stickX: action === 'right' ? 1 : -1 };
  return { ...NEUTRAL, held: { [action]: 'script' } };
}

function writeTile(mem: DkrMemory, value: number): void {
  const index = (mem.core._kn_get_rdram_ptr() + ICICLE_TILE - 0x80000000) >>> 2;
  mem.core.HEAPU32[index] = (mem.core.HEAPU32[index]! & 0xffff0000) | (value & 0xffff);
}

/** Own only a locked cell of the generated track grid while that grid is active. */
export class IcicleMenuTile {
  private unlocked = false;
  update(mem: DkrMemory, inTrackMenu: boolean): boolean {
    if (!inTrackMenu) {
      this.clear(mem);
      return false;
    }
    if (mem.s16(ICICLE_TILE) !== -1) return false;
    writeTile(mem, ICICLE_PYRAMID);
    this.unlocked = true;
    return true;
  }
  clear(mem: DkrMemory): void {
    if (this.unlocked && mem.s16(ICICLE_TILE) === ICICLE_PYRAMID) writeTile(mem, -1);
    this.unlocked = false;
  }
}

export function battlePhase(state: {
  gameMode: number;
  map: number;
  tracks: number;
  raceType: number;
  result: number;
  countdown: number;
}): 'other' | 'countdown' | 'playing' | 'final' {
  if (state.gameMode !== 0 || state.map !== ICICLE_PYRAMID || state.tracks !== 1 || state.raceType !== 0x40)
    return 'other';
  if (state.countdown > 0) return 'countdown';
  if (state.result !== 0) return state.result === 1 ? 'final' : 'other';
  return 'playing';
}

export function roomCharacters(host: number, bots: number): number[] {
  // Conker and Bumper match. Timber shares their weight and handling, with
  // Banjo the next pick when the host already has one of the three.
  return [host, ...[3, 1, 4, 5].filter((id) => id !== host).slice(0, bots)];
}

export function roomCharacterInput(state: MenuState): MenuInput | undefined {
  const select = state.characterSelect;
  if (state.delay !== 0 || state.ignore > 0 || !select) return;
  const { cursors, ready, table } = select;
  const chosen = table[cursors[0] ?? -1];
  if (!ready[0] || !chosen) {
    // If the host backs out, clear any bot cursors so the whole roster is available again.
    const joinedBot = cursors.findIndex((slot, port) => port > 0 && slot !== -1);
    return joinedBot === -1 ? undefined : { port: joinedBot, action: 'B' };
  }
  return characterInput(select, roomCharacters(chosen.id, cursors.length - 1), true);
}
