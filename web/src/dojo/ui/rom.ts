import { type GameId, type GameInfo, gameOfRom } from './games.ts';
import { romTitle } from './rom-title.ts';

/*
 * The player's ROMs, cached in IndexedDB the way /demo caches its own
 * (web/static/demo.js): bytes and file name only, one per game, so a reload
 * doesn't ask again and switching game finds the other cartridge. Its own
 * database, so the two pages never hand each other the wrong game. Nothing
 * leaves this computer.
 */

const DB = 'kn-dojo-rom';
const STORE = 'rom';
/** Mario Kart 64 keeps the key it had before there were two games. */
const keyOf = (game: GameId): string => (game === 'mario-kart-64' ? 'current' : game);

export interface Rom {
  bytes: Uint8Array;
  name: string;
  /** The cartridge's own name, if the header reads. */
  title: string | null;
  /** The game the header names, or null for a cartridge the dojo doesn't know. */
  game: GameInfo | null;
}

const describe = (bytes: Uint8Array, name: string): Rom => {
  const title = romTitle(bytes);
  return { bytes, name, title, game: gameOfRom(title) };
};

function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const request = run(db.transaction(STORE, mode).objectStore(STORE));
          request.onsuccess = () => {
            db.close();
            resolve(request.result);
          };
          request.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          db.close();
          resolve(null);
        }
      };
    } catch {
      resolve(null);
    }
  });
}

export async function loadCachedRom(game: GameId): Promise<Rom | null> {
  const saved = await withStore<{ bytes?: unknown; name?: unknown } | undefined>('readonly', (store) =>
    store.get(keyOf(game)),
  );
  if (!saved || !(saved.bytes instanceof Uint8Array) || typeof saved.name !== 'string') return null;
  return describe(saved.bytes, saved.name);
}

/** Kept under its own game, or under `fallback` (the screen's game) when the dojo doesn't know it. */
export async function saveRom(rom: Rom, fallback: GameId): Promise<void> {
  const key = keyOf(rom.game?.id ?? fallback);
  await withStore('readwrite', (store) => store.put({ bytes: rom.bytes, name: rom.name }, key));
}

export async function readRomFile(file: File): Promise<Rom | string> {
  if (!/\.(z64|n64|v64)$/i.test(file.name)) return 'Use a .z64, .n64 or .v64 ROM file.';
  const bytes = new Uint8Array(await file.arrayBuffer());
  const rom = describe(bytes, file.name);
  if (!rom.title) return "That file doesn't look like an N64 ROM.";
  return rom;
}
