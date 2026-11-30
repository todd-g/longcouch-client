/**
 * The game page's ROM library (play.js, IndexedDB 'kaillera-rom-cache',
 * store 'roms', keyed by ROM hash), shared with the lab: a ROM picked in
 * either shows up in both. Records keep play.js's shape.
 */
const DB = 'kaillera-rom-cache';
const STORE = 'roms';
const VERSION = 2;

interface RomRecord {
  blob: ArrayBuffer;
  name: string;
  size: number;
  source: string;
  verified: boolean;
  gameName: string | null;
  addedAt: number;
  lastUsed: number;
}

/** A record play.js wrote: the ROM's bytes and its name, at least. */
const isRomRecord = (v: unknown): v is RomRecord =>
  typeof v === 'object' &&
  v !== null &&
  'blob' in v &&
  v.blob instanceof ArrayBuffer &&
  'name' in v &&
  typeof v.name === 'string';

const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/**
 * Version 1 kept one ROM under 'current'. play.js's upgrade files it under
 * its hash; whichever page opens the library first runs it, so the lab does
 * the same, inside the upgrade transaction (no async work there).
 */
const migrateV1 = (store: IDBObjectStore) => {
  const get = store.get('current');
  get.onsuccess = () => {
    const buf: unknown = get.result;
    if (!buf) return;
    const hash = stored('kaillera-rom-hash');
    if (hash && buf instanceof ArrayBuffer) {
      const now = Date.now();
      const rec: RomRecord = {
        blob: buf,
        name: stored('kaillera-rom-name') || 'Unknown ROM',
        size: buf.byteLength,
        source: 'local',
        verified: false,
        gameName: null,
        addedAt: now,
        lastUsed: now,
      };
      store.put(rec, hash);
    }
    store.delete('current');
  };
};

const open = (): Promise<IDBDatabase | null> =>
  new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = (e) => {
        if (e.oldVersion < 1) req.result.createObjectStore(STORE);
        else if (e.oldVersion < 2 && req.transaction) migrateV1(req.transaction.objectStore(STORE));
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

const request = <T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) =>
  new Promise<T | null>((resolve) => {
    try {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

export const listRoms = async (): Promise<{ hash: string; name: string; lastUsed: number }[]> => {
  const db = await open();
  if (!db) return [];
  const keys = (await request(db, 'readonly', (s) => s.getAllKeys())) ?? [];
  const out: { hash: string; name: string; lastUsed: number }[] = [];
  for (const key of keys) {
    const rec: unknown = await request(db, 'readonly', (s) => s.get(key));
    if (isRomRecord(rec) && typeof key === 'string')
      out.push({ hash: key, name: rec.name, lastUsed: rec.lastUsed ?? 0 });
  }
  db.close();
  return out.sort((a, b) => b.lastUsed - a.lastUsed);
};

export const getRom = async (hash: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; name: string } | null> => {
  const db = await open();
  if (!db) return null;
  const rec: unknown = await request(db, 'readonly', (s) => s.get(hash));
  db.close();
  return isRomRecord(rec) ? { bytes: new Uint8Array(rec.blob), name: rec.name } : null;
};

export const putRom = async (hash: string, bytes: Uint8Array, name: string, verified: boolean): Promise<void> => {
  const db = await open();
  if (!db) return;
  const found: unknown = await request(db, 'readonly', (s) => s.get(hash));
  const old = isRomRecord(found) ? found : null;
  const now = Date.now();
  const rec: RomRecord = {
    blob: bytes.slice().buffer,
    name,
    size: bytes.byteLength,
    source: old?.source ?? 'local',
    verified,
    gameName: verified ? name : null,
    addedAt: old?.addedAt ?? now,
    lastUsed: now,
  };
  await request(db, 'readwrite', (s) => s.put(rec, hash));
  db.close();
};
