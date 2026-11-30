import type { PadButton } from '../../types.ts';
import { RAM, type Memory } from '../memory.ts';

// Mario Kart 64 (USA), menus.c. The BSS fields precede gPlayerCount at
// 0x8018edf3. The data fields follow gMenuSelection at 0x800e86a0.
const menuRam = {
  characterSelected: 0x8018ede8,
  mainSelection: 0x8018eded,
  characterSelection: 0x8018edee,
  playerCount: 0x8018edf3,
  modeCursor: 0x800e86ac,
  engineCursor: 0x800e86b0,
} as const;

const enum Menu {
  Restart = 0,
  GameSelectAfterQuit = 1,
  CharactersAfterQuit = 2,
  Logo = 8,
  Title = 10,
  GameSelect = 11,
  Characters = 12,
}

const enum GameSelect {
  PlayerCount = 3,
  Mode = 4,
  Engine = 5,
  Confirm = 6,
  BackFromCharacters = 7,
}

const HOST_SELECTED = 1;
const PICKING_CHARACTERS = 1;
const ENGINE_150CC = 2;

function byte(memory: Memory, address: number): number {
  return (memory.u32((address & ~3) >>> 0) >>> ((3 - (address & 3)) * 8)) & 0xff;
}

export function setupButton(memory: Memory, players: number): PadButton | undefined {
  const menu = memory.u32(RAM.menu);
  if (menu === Menu.Logo || menu === Menu.Title || menu === Menu.Restart) return 'A';
  if (menu !== Menu.GameSelect && menu !== Menu.GameSelectAfterQuit) return;

  const count = byte(memory, menuRam.playerCount);
  const selection = byte(memory, menuRam.mainSelection);
  if (selection === GameSelect.PlayerCount) {
    if (count < players) return 'DR';
    if (count > players) return 'DL';
    return 'A';
  }
  if (count !== players) return 'B';

  // The two-player setting lists GP before VS. Three and four start at VS.
  const versus = players === 2 ? 1 : 0;
  const mode = byte(memory, menuRam.modeCursor + players - 1);
  if (selection === GameSelect.Mode) {
    if (mode < versus) return 'DD';
    if (mode > versus) return 'DU';
    return 'A';
  }
  if (selection === GameSelect.Engine) {
    if (mode !== versus) return 'B';
    const engine = byte(memory, menuRam.engineCursor + (players - 1) * 3 + versus);
    if (engine < ENGINE_150CC) return 'DD';
    if (engine > ENGINE_150CC) return 'DU';
    return 'A';
  }
  if (selection === GameSelect.Confirm || selection === GameSelect.BackFromCharacters) {
    return mode === versus ? 'A' : 'B';
  }
}

export function shouldConfirmCharacter(memory: Memory, port: number): boolean {
  const menu = memory.u32(RAM.menu);
  return (
    (menu === Menu.Characters || menu === Menu.CharactersAfterQuit) &&
    byte(memory, menuRam.characterSelection) === PICKING_CHARACTERS &&
    byte(memory, menuRam.characterSelected) === HOST_SELECTED &&
    byte(memory, menuRam.characterSelected + port) === 0
  );
}
