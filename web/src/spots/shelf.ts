/**
 * This browser's copy of the newest spot per game (docs/solo-spots-spec.md,
 * "Where it's kept"): IndexedDB 'lc-spots', store 'spots', keyed by ROM
 * hash. Continue (step 5) reads it so it's instant on the same computer, and
 * a spot whose upload didn't finish goes up from here on a later page. A
 * signed-out player's spots live only here.
 *
 * Every call settles: storage that's blocked, full or missing (a private
 * window) just means no local copy.
 */
import type { SpotHeader } from './file.ts';

/** Where the account's copy stands. */
export type ShelfUpload = 'pending' | 'done' | 'refused';

export interface ShelvedSpot {
  readonly romHash: string;
  readonly capturedAt: number;
  readonly header: SpotHeader;
  /** The gzipped spot file, as uploaded. */
  readonly file: Uint8Array<ArrayBuffer>;
  readonly shot: Uint8Array<ArrayBuffer>;
  readonly upload: ShelfUpload;
}

export interface SpotShelf {
  readonly get: (romHash: string) => Promise<ShelvedSpot | null>;
  /** Keeps `spot` unless the shelf already holds a newer one for its game. False when nothing was stored. */
  readonly put: (spot: ShelvedSpot) => Promise<boolean>;
  /** Marks that game's spot, if it's still the one captured at `capturedAt`. */
  readonly mark: (romHash: string, capturedAt: number, upload: ShelfUpload) => Promise<void>;
}

const newer = (held: ShelvedSpot | null | undefined, spot: ShelvedSpot) => !!held && held.capturedAt > spot.capturedAt;

/** A shelf in memory: tests, and pages without IndexedDB. */
export const memoryShelf = (): SpotShelf => {
  const held = new Map<string, ShelvedSpot>();
  return {
    get: async (romHash) => held.get(romHash) ?? null,
    put: async (spot) => {
      if (newer(held.get(spot.romHash), spot)) return false;
      held.set(spot.romHash, spot);
      return true;
    },
    mark: async (romHash, capturedAt, upload) => {
      const spot = held.get(romHash);
      if (spot?.capturedAt === capturedAt) held.set(romHash, { ...spot, upload });
    },
  };
};

const DB = 'lc-spots';
const STORE = 'spots';
const VERSION = 1;

const isShelved = (value: unknown): value is ShelvedSpot =>
  typeof value === 'object' &&
  value !== null &&
  'romHash' in value &&
  typeof value.romHash === 'string' &&
  'capturedAt' in value &&
  typeof value.capturedAt === 'number' &&
  'file' in value &&
  value.file instanceof Uint8Array &&
  'shot' in value &&
  value.shot instanceof Uint8Array &&
  'header' in value &&
  typeof value.header === 'object' &&
  'upload' in value &&
  (value.upload === 'pending' || value.upload === 'done' || value.upload === 'refused');

/** The IndexedDB shelf. With no IndexedDB at all, a memory one. */
export const idbShelf = (factory: IDBFactory | undefined = globalThis.indexedDB): SpotShelf => {
  if (!factory) return memoryShelf();
  let opening: Promise<IDBDatabase | null> | null = null;
  const open = (): Promise<IDBDatabase | null> =>
    (opening ??= new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = factory.open(DB, VERSION);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'romHash' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }).then((db) => {
      if (!db) opening = null; // try again next time
      return db;
    }));

  /** One read-write transaction: `work` reads the game's record and returns what to write, or nothing. */
  const update = async (romHash: string, work: (held: ShelvedSpot | null) => ShelvedSpot | null): Promise<boolean> => {
    const db = await open();
    if (!db) return false;
    return new Promise<boolean>((resolve) => {
      let wrote = false;
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const read = store.get(romHash);
        read.onsuccess = () => {
          const next = work(isShelved(read.result) ? read.result : null);
          if (next) {
            store.put(next);
            wrote = true;
          }
        };
        tx.oncomplete = () => resolve(wrote);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  };

  return {
    get: async (romHash) => {
      const db = await open();
      if (!db) return null;
      return new Promise<ShelvedSpot | null>((resolve) => {
        try {
          const read = db.transaction(STORE, 'readonly').objectStore(STORE).get(romHash);
          read.onsuccess = () => resolve(isShelved(read.result) ? read.result : null);
          read.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },
    put: (spot) => update(spot.romHash, (held) => (newer(held, spot) ? null : spot)),
    mark: async (romHash, capturedAt, upload) => {
      await update(romHash, (held) => (held?.capturedAt === capturedAt ? { ...held, upload } : null));
    },
  };
};
