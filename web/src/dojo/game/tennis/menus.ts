import type { PadButton } from '../../types.ts';
import { TENNIS_RAM, tennisByte, type TennisMemory } from './memory.ts';

export const TENNIS_MENU = {
  scene: 0x8012c248,
  mainCursor: 0x8012c250,
  playerConfirmed: 0x8012c348,
  stockClasses: 0x80123bac,
  exhibitionCursor: 0x8012c398,
  singlesCursor: 0x8012c3a4,
  setsCursor: 0x8012c3b4,
  playModeStage: 0x8012c3c4,
  courtCursor: 0x8012c3dc,
  presentation: 0x80140120,
} as const;

// Native select grid. An unavailable or occupied icon is skipped by the game.
const grid = [
  [2, 10, 1, 6, 0, 5, 15, 14],
  [9, 8, 11, 7, 12, 3, 4, 13],
  [16, 17, 18, 19],
] as const;

// Preferred same-class partners from the starting roster, indexed by host ID.
const partner = [
  12, // Yoshi → Birdo
  11, // Peach → Daisy
  10, // Mario → Luigi
  5, // Bowser → Donkey Kong
  15, // Boo → Paratroopa
  3, // Donkey Kong → Bowser
  0, // Baby Mario → Yoshi
  11, // Toad → Daisy
  1, // Waluigi → Peach
  5, // Wario → Donkey Kong
  2, // Luigi → Mario
  1, // Daisy → Peach
  0, // Birdo → Yoshi
  7, // Shy Guy → Toad
  5, // Donkey Kong Jr. → Donkey Kong
  4, // Paratroopa → Boo
] as const;

// All-around, Power, Tricky, Speed, Technique, in the menu's class order.
const defaultPartner = [2, 5, 4, 0, 1] as const;

export function readTennisCharacterClass(memory: TennisMemory, character: number): number | null {
  if (character < 0 || character > 19) return null;
  if (character < 16) return tennisByte(memory, TENNIS_MENU.stockClasses + character);

  // The game derives a Transfer Pak character's displayed class from four
  // average ratings, with All-around for a small spread. USA 0x800F8358.
  const index = character - 16;
  const group = (index >> 1) * 72;
  if (!tennisByte(memory, 0x80065468) || !tennisByte(memory, 0x800653dc + group)) return null;
  const record = 0x800653e0 + group + (index & 1) * 32;
  const rating = (offset: number, count: number) => {
    let total = 0;
    for (let i = 0; i < count; i++) total += tennisByte(memory, record + offset + i);
    return Math.fround(total * Math.fround(1 / count));
  };
  const tricky = rating(0x0e, 2);
  const power = rating(0x10, 3);
  const technique = rating(0x13, 2);
  const speed = rating(0x15, 4);
  const high = Math.max(tricky, power, technique, speed);
  const low = Math.min(tricky, power, technique, speed);
  if (Math.trunc(high) - Math.trunc(low) <= 3) return 0;
  if (high === tricky) return 2;
  if (high === power) return 1;
  return high === technique ? 4 : 3;
}

function coordinate(character: number) {
  for (const [row, characters] of grid.entries()) {
    const col = characters.findIndex((candidate) => candidate === character);
    if (col >= 0) return { row, col };
  }
  return null;
}

function pickPartner(memory: TennisMemory): PadButton | undefined {
  if (memory.u32(TENNIS_MENU.playerConfirmed) !== 7 || memory.u32(TENNIS_MENU.playerConfirmed + 4) !== 0) return;
  const chosen = memory.u32(TENNIS_RAM.character);
  const candidate = memory.u32(TENNIS_RAM.character + 4);
  const hostClass = readTennisCharacterClass(memory, chosen);
  if (hostClass === null) return;
  const preferred = partner[chosen];
  const target =
    preferred !== undefined && readTennisCharacterClass(memory, preferred) === hostClass
      ? preferred
      : defaultPartner[hostClass];
  if (target === chosen) return;
  if (target === undefined) return;
  if (candidate === target) return 'A';
  const from = coordinate(candidate);
  const to = coordinate(target);
  if (!from || !to) return;
  if (from.row !== to.row) return from.row < to.row ? 'DD' : 'DU';
  return from.col < to.col ? 'DR' : 'DL';
}

export function tennisMenuInput(memory: TennisMemory): { host?: PadButton; bot?: PadButton } {
  const scene = memory.u32(TENNIS_MENU.scene);
  switch (scene) {
    case 0:
    case 1:
      return memory.u32(TENNIS_RAM.gameType) === 9 ? { host: 'START' } : {};
    case 4: {
      const cursor = memory.u32(TENNIS_MENU.mainCursor);
      return { host: cursor === 1 ? 'A' : cursor === 0 ? 'DR' : cursor <= 3 ? 'DL' : 'DU' };
    }
    case 7: {
      const bot = pickPartner(memory);
      return bot ? { bot } : {};
    }
    case 8: {
      const stage = memory.u32(TENNIS_MENU.playModeStage);
      if (stage === 0) return { host: memory.u32(TENNIS_MENU.exhibitionCursor) === 0 ? 'A' : 'DL' };
      if (stage === 4) return { host: memory.u32(TENNIS_MENU.singlesCursor) === 0 ? 'A' : 'DL' };
      if (stage === 6) {
        const cursor = memory.u32(TENNIS_MENU.setsCursor);
        return { host: cursor >= 3 ? 'DU' : cursor > 0 ? 'DL' : 'A' };
      }
      return {};
    }
    case 12:
      return { host: memory.u32(TENNIS_MENU.courtCursor) === 0 ? 'A' : 'DL' };
    default:
      return {};
  }
}
