// The ROM library the play page keeps, for pages other than play.html
// (/start). Same IndexedDB database, store and version as play.js
// ('kaillera-rom-cache' v2, store 'roms', keyed by ROM hash), the same hash
// (SHA-256 of the z64 byte order via KNShared.romToZ64, prefixed 'S') and
// the same record shape, so a game added here is already in the play page's
// library, and the last-used keys (localStorage 'kaillera-rom-hash' and
// 'kaillera-rom-name') are the ones play.js autoloads from.
//
// play.js still has its own copy of this code (openRomDBRaw, cacheRom,
// hashArrayBuffer); keep the two in step until it moves over to this file.
// Needs shared.js (KNShared.romToZ64, romByteOrder, romMeta) loaded first.
//
// Exposes window.LCRoms: { list, add, pick, hash, isRom, unzipRom }.
(() => {
  const DB = 'kaillera-rom-cache';
  const STORE = 'roms';
  const VERSION = 2;

  const local = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {}
    },
  };

  // As play.js openRomDBRaw: creates the store on a fresh browser and moves a
  // version-1 'current' entry under its hash.
  const open = () =>
    new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      let req;
      try {
        req = indexedDB.open(DB, VERSION);
      } catch {
        return resolve(null);
      }
      req.onupgradeneeded = (event) => {
        const db = req.result;
        if (event.oldVersion < 1) db.createObjectStore(STORE);
        if (event.oldVersion === 1) {
          const store = req.transaction.objectStore(STORE);
          const get = store.get('current');
          get.onsuccess = () => {
            const buf = get.result;
            const hash = local.get('kaillera-rom-hash');
            if (buf && hash) {
              store.put(
                {
                  blob: buf,
                  name: local.get('kaillera-rom-name') || 'Unknown ROM',
                  size: buf.byteLength,
                  source: 'local',
                  verified: false,
                  gameName: null,
                  addedAt: Date.now(),
                  lastUsed: Date.now(),
                },
                hash,
              );
            }
            if (buf) store.delete('current');
          };
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });

  const done = (tx) =>
    new Promise((resolve) => {
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    });

  // play.js hashArrayBuffer, exactly: z64 order, SHA-256, 'S' + hex. (Without
  // crypto.subtle, outside a secure context, play.js falls back to an FNV
  // hash; this page is only ever served over HTTPS or localhost.)
  const hash = async (buf) => {
    const z64 = window.KNShared.romToZ64(buf);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', z64));
    let hex = '';
    for (const b of digest) hex += `0${b.toString(16)}`.slice(-2);
    return `S${hex}`;
  };

  // An N64 ROM in any of the three byte orders.
  const isRom = (buf) => buf.byteLength >= 0x40 && Boolean(window.KNShared.romByteOrder(new Uint8Array(buf, 0, 4)));

  // Every game in the library, most recently used first, with what its
  // header says it is (KNShared.romMeta).
  const list = async () => {
    const db = await open();
    if (!db) return [];
    try {
      return await new Promise((resolve) => {
        const out = [];
        const req = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) {
            out.sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
            return resolve(out);
          }
          const v = c.value || {};
          if (v.blob) {
            let meta = null;
            try {
              meta = window.KNShared.romMeta(v.blob);
            } catch {}
            out.push({
              hash: c.key,
              name: v.name,
              gameName: v.gameName || null,
              size: v.size || v.blob.byteLength || 0,
              lastUsed: v.lastUsed || 0,
              meta,
            });
          }
          c.continue();
        };
        req.onerror = () => resolve(out);
      });
    } finally {
      db.close();
    }
  };

  // The first N64 game file inside a .zip, unpacked in the browser with its
  // own DecompressionStream (no library). Resolves a File, or null when the
  // zip has no .z64/.v64/.n64 in it or packs it in a way we can't open.
  const unzipRom = async (file) => {
    const buf = new Uint8Array(await file.arrayBuffer());
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    // The end-of-central-directory record: the last one signed 0x06054b50,
    // within the 64 KB a trailing comment may take.
    let end = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        end = i;
        break;
      }
    }
    if (end < 0) return null;
    const count = dv.getUint16(end + 10, true);
    let p = dv.getUint32(end + 16, true);
    for (let n = 0; n < count && p + 46 <= buf.length && dv.getUint32(p, true) === 0x02014b50; n++) {
      const method = dv.getUint16(p + 10, true);
      const packed = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const at = dv.getUint32(p + 42, true);
      const path = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
      const base = path.split('/').pop();
      // Skip folders and the resource forks a Mac adds (__MACOSX/, ._name).
      if (!/\.(z64|v64|n64)$/i.test(base) || base.startsWith('._') || path.startsWith('__MACOSX/')) continue;
      if (at + 30 > buf.length || dv.getUint32(at, true) !== 0x04034b50) return null;
      const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
      const raw = buf.subarray(start, start + packed);
      if (method === 0) return new File([raw], base);
      if (method !== 8 || typeof DecompressionStream !== 'function') return null;
      try {
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new File([await new Response(stream).arrayBuffer()], base);
      } catch {
        return null;
      }
    }
    return null;
  };

  // Add a file to the library, as play.js cacheRom does. known: the
  // /api/rom-hashes table (or {}). Resolves { hash, name } or throws
  // Error('zip-no-rom' | 'not-rom' | 'no-storage' | 'save-failed'). A .zip is
  // unpacked first and its game file is what's kept.
  const add = async (zipOrFile, known = {}) => {
    const file = /\.zip$/i.test(zipOrFile.name) ? await unzipRom(zipOrFile) : zipOrFile;
    if (!file) throw new Error('zip-no-rom');
    const buf = await file.arrayBuffer();
    if (!isRom(buf)) throw new Error('not-rom');
    const h = await hash(buf);
    const db = await open();
    if (!db) throw new Error('no-storage');
    try {
      const gameName = known[h]?.game || null;
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const prev = await new Promise((r) => {
        const g = store.get(h);
        g.onsuccess = () => r(g.result || null);
        g.onerror = () => r(null);
      });
      const name = gameName || file.name || 'Unknown ROM';
      store.put(
        {
          ...prev,
          blob: buf,
          name,
          size: buf.byteLength,
          source: 'local',
          verified: Boolean(gameName),
          gameName,
          addedAt: prev?.addedAt || Date.now(),
          lastUsed: Date.now(),
        },
        h,
      );
      if (!(await done(tx))) throw new Error('save-failed');
      return { hash: h, name };
    } finally {
      db.close();
    }
  };

  // Make this the game the play page loads next (the host's pick).
  const pick = async (h, name) => {
    local.set('kaillera-rom-hash', h);
    if (name) local.set('kaillera-rom-name', name);
    const db = await open();
    if (!db) return;
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const g = store.get(h);
      g.onsuccess = () => {
        if (g.result) store.put({ ...g.result, lastUsed: Date.now() }, h);
      };
      await done(tx);
    } finally {
      db.close();
    }
  };

  window.LCRoms = { list, add, pick, hash, isRom, unzipRom };
})();
