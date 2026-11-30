/*
 * Which CouchBot games this browser already has a copy of. The room keeps
 * every game file it's loaded in its library (play.js: IndexedDB
 * 'kaillera-rom-cache', store 'roms'), each under its hash (SHA-256 of the
 * z64 bytes, 'S' first). CouchBots play exactly one file per game, the USA
 * one, so a game is here when its hash is one of the library's keys.
 *
 * - The signed-in home reads only the keys (libraryKeys), never a file, so it
 *   can say "Your copy is ready" without loading kn-core or the emulator. A
 *   copy another player sent (ROM sharing, off for now) has the same key and
 *   can't be told apart without reading the file, so it says ready too; the
 *   lobby then asks for your own.
 * - The lobby (play.js, through KNCore.roomBots.challengeCopy) picks the copy
 *   to load by itself when a challenge names a game.
 */
import { GOLDENEYE_ROOM_ROM_HASH } from '../dojo/game/ge/seats.ts';
import { type CouchBotGame, GAMES } from './levels.ts';

/** Canonical SHA-256 of Mario Kart 64 (USA), as the room hashes it. */
export const MARIO_KART_ROOM_ROM_HASH = 'Sd6b8538dd63f0132ecb2856e7d32816ed3c30e3e479aecd23cf83fb6ba17a5da';

/** Canonical SHA-256 of Mario Tennis (USA), as the room hashes it. */
export const MARIO_TENNIS_ROOM_ROM_HASH = 'S6341ec31c937eddf6fab5c848470c9b7c27f43a42a494a7a1aae943eb91d90fb';

/** Canonical SHA-256 of Diddy Kong Racing (USA) (v1.0), as the room hashes it. */
export const DKR_ROOM_ROM_HASH = 'Sdcf54c82a58f6b38603b5865e90c3baabfe553a4d141a1ea2b282170a2e98876';

/** The one file each game's CouchBots play: its USA copy. */
export const COPY_HASHES: Readonly<Record<CouchBotGame, string>> = {
  goldeneye: GOLDENEYE_ROOM_ROM_HASH,
  mk64: MARIO_KART_ROOM_ROM_HASH,
  'mario-tennis': MARIO_TENNIS_ROOM_ROM_HASH,
  dkr: DKR_ROOM_ROM_HASH,
};

/** The CouchBot game a file is, by its hash; null for any other file. */
export function gameOfCopy(hash: string | null | undefined): CouchBotGame | null {
  return GAMES.find((game) => COPY_HASHES[game] === hash) ?? null;
}

/** The CouchBot games among a library's keys, in GAMES order. */
export function gamesIn(keys: Iterable<unknown>): CouchBotGame[] {
  const here = new Set(keys);
  return GAMES.filter((game) => here.has(COPY_HASHES[game]));
}

/** Every game, the ones with a copy here first; otherwise as GAMES lists them. */
export function readyFirst(ready: readonly CouchBotGame[]): CouchBotGame[] {
  return [...GAMES.filter((game) => ready.includes(game)), ...GAMES.filter((game) => !ready.includes(game))];
}

/**
 * The copy the lobby loads by itself, from the library's own copies (play.js
 * leaves out any another player sent). A challenge that names a game takes
 * that game's copy if the library has it, and nothing otherwise (the lobby
 * asks for it; another game's copy would be the wrong one). With no game
 * named, the one used last, as always.
 */
export function challengeCopy(
  game: CouchBotGame | null,
  library: Iterable<unknown>,
  lastUsed: string | null,
): string | null {
  if (!game) return lastUsed;
  return gamesIn(library).includes(game) ? COPY_HASHES[game] : null;
}

const LIBRARY = 'kaillera-rom-cache';
const FILES = 'roms';
const PATIENCE_MS = 2000;

/**
 * The library's keys (the hashes of the files in it), without reading a file.
 * Where there's no library yet it doesn't make one: play.js makes it at its own
 * version, and an empty one made here would trip its upgrade. Anything odd (no
 * IndexedDB, a private window that refuses it, a slow disk) is an empty list.
 */
export function libraryKeys(idb: IDBFactory | undefined = globalThis.indexedDB): Promise<string[]> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (keys: readonly unknown[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(keys.filter((key): key is string => typeof key === 'string'));
    };
    const timer = setTimeout(() => finish([]), PATIENCE_MS);
    let request: IDBOpenDBRequest;
    try {
      if (!idb) throw Error('no IndexedDB');
      request = idb.open(LIBRARY);
    } catch {
      finish([]);
      return;
    }
    // Only a library that doesn't exist yet gets here: don't make it.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = (event) => {
      event.preventDefault();
      finish([]);
    };
    request.onsuccess = () => {
      const db = request.result;
      const done = (keys: readonly unknown[]) => {
        db.close();
        finish(keys);
      };
      // A room in another tab may want to upgrade it: never stand in the way.
      db.onversionchange = () => db.close();
      if (!db.objectStoreNames.contains(FILES)) return done([]);
      try {
        const keys = db.transaction(FILES, 'readonly').objectStore(FILES).getAllKeys();
        keys.onsuccess = () => done(keys.result);
        keys.onerror = () => done([]);
      } catch {
        done([]);
      }
    };
  });
}

/** The CouchBot games this browser has a copy of (see libraryKeys). */
export const copiesHere = (idb?: IDBFactory): Promise<CouchBotGame[]> => libraryKeys(idb).then(gamesIn);
