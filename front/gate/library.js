// The game library this browser keeps (play.js's IndexedDB 'kaillera-rom-cache',
// store 'roms', keyed by ROM hash) and what a ROM's header says it is.
//
// Read only: games are added in the room (play.js) or on /start. Headers are
// read exactly as KNShared.romMeta (web/static/shared.js) reads them; it's
// copied here because this page loads nothing from the game server (it may
// be asleep).
(() => {
  const DB = 'kaillera-rom-cache';
  const STORE = 'roms';
  const VERSION = 2; // play.js _ROM_DB_VERSION

  // Destination codes (header byte 0x3E), as KNShared.romDetail.
  const REGIONS = {
    A: 'All regions',
    B: 'Brazil',
    C: 'China',
    D: 'Germany',
    E: 'USA',
    F: 'France',
    G: 'USA',
    H: 'Netherlands',
    I: 'Italy',
    J: 'Japan',
    K: 'Korea',
    L: 'Europe',
    N: 'Canada',
    P: 'Europe',
    S: 'Spain',
    U: 'Australia',
    W: 'Scandinavia',
    X: 'Europe',
    Y: 'Europe',
    Z: 'Europe',
  };

  const byteOrder = (b) => {
    if (!b || b.length < 4) return null;
    const word = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    if (word === 0x80371240) return 'z64';
    if (word === 0x37804012) return 'v64';
    if (word === 0x40123780) return 'n64';
    return null;
  };

  const toZ64 = (buf) => {
    const src = new Uint8Array(buf);
    const order = byteOrder(src);
    if (order !== 'v64' && order !== 'n64') return buf;
    const out = new Uint8Array(src.length);
    const step = order === 'v64' ? 2 : 4;
    let i = 0;
    for (; i + step <= src.length; i += step) {
      for (let j = 0; j < step; j++) out[i + j] = src[i + step - 1 - j];
    }
    for (; i < src.length; i++) out[i] = src[i];
    return out.buffer;
  };

  // { name, code, region, version } from the first 64 bytes, or null.
  const meta = (buf) => {
    if (!buf || buf.byteLength < 0x40) return null;
    const head = new Uint8Array(toZ64(buf.slice(0, 0x40)));
    if (byteOrder(head) !== 'z64') return null;
    const raw = head.subarray(0x20, 0x34);
    let name = '';
    try {
      name = new TextDecoder('shift_jis').decode(raw);
    } catch {
      for (const c of raw) name += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : ' ';
    }
    name = name
      .replace(/[\u0000-\u001f\u007f�]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const printable = (c) => (c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '');
    return {
      name: name || 'Unknown game',
      code: [0x3b, 0x3c, 0x3d, 0x3e]
        .map((o) => printable(head[o]))
        .join('')
        .trim(),
      region: printable(head[0x3e]).trim(),
      version: head[0x3f],
    };
  };

  const region = (m) => REGIONS[m?.region] || (m?.region ? `Region ${m.region}` : '');
  // "USA · v1.0"
  const detail = (m) => [region(m), Number.isInteger(m?.version) ? `v1.${m.version}` : ''].filter(Boolean).join(' · ');
  // "Diddy Kong Racing (USA)": internal names are often shouty; tame them.
  const title = (m) => {
    if (!m?.name) return '';
    const name = /[a-z]/.test(m.name) ? m.name : m.name.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
    return region(m) ? `${name} (${region(m)})` : name;
  };
  // What to call a game: the catalog's name when the server knows the release
  // (known: { game, file }), else the header's. → { name: 'Mario Kart 64',
  // title: 'Mario Kart 64 (USA)' }; the title is what friends should look for.
  const release = (known, m) => {
    if (known?.game) {
      const stem = (known.file || '').replace(/\.(z64|v64|n64)$/i, '');
      return { name: known.game, title: stem || (region(m) ? `${known.game} (${region(m)})` : known.game) };
    }
    return { name: title({ ...m, region: '' }), title: title(m) };
  };
  // Same release in another region or revision: same game code (minus its
  // region letter), or the same name when a header has no code.
  const sameGame = (a, b) => {
    if (!a || !b) return false;
    if (a.code && b.code && a.code.length >= 3 && b.code.length >= 3) return a.code.slice(0, 3) === b.code.slice(0, 3);
    return a.name.toLowerCase() === b.name.toLowerCase();
  };

  // Opens the library without ever creating it. null when there's no
  // library or no IndexedDB.
  const open = () =>
    new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(DB, VERSION);
      } catch {
        return resolve(null);
      }
      req.onupgradeneeded = (e) => {
        // Just looking: leave no empty library behind. An old (version 1)
        // library is play.js's to migrate, so it's left alone too.
        req.transaction.abort();
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.close();
          return resolve(null);
        }
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });

  // Every entry, with its header read: [{ hash, name, size, meta }].
  // Reads each stored game once; fine for a handful of them.
  const list = async () => {
    const db = await open();
    if (!db) return [];
    return new Promise((resolve) => {
      const out = [];
      try {
        const cursor = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c) {
            db.close();
            out.sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
            return resolve(out);
          }
          const v = c.value || {};
          const blob = v.blob instanceof ArrayBuffer ? v.blob : null;
          out.push({
            hash: String(c.key),
            name: v.name || 'Unknown file',
            gameName: v.gameName || null, // the catalog's name, when /start knew it
            size: v.size || blob?.byteLength || 0,
            lastUsed: v.lastUsed || 0,
            meta: blob ? meta(blob) : null,
          });
          c.continue();
        };
        cursor.onerror = () => {
          db.close();
          resolve(out);
        };
      } catch {
        db.close();
        resolve(out);
      }
    });
  };

  window.LCLibrary = { meta, detail, region, title, release, sameGame, list };
})();
