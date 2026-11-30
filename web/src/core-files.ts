/**
 * The N64 core's files, already unpacked, for Apple touch devices.
 *
 * EmulatorJS unpacks the core's 7z archive in JavaScript at every game start.
 * On one iPad that took 18-24 seconds each time, most of the 30 a start is
 * allowed. The same two files are served unpacked (the browser's own gzip or
 * brotli does the work), so fetch those while the room is open, and use them
 * when they're exactly what's in the archive. workerHash is the SHA-256 of
 * archive, script and wasm, in that order, so a half-updated deploy never
 * matches.
 *
 * If they aren't there GRACE_MS after they're wanted, the fetch is dropped and
 * the archive is unpacked as before. Only one of the two ever runs: EmulatorJS's
 * unpacker writes progress and errors to the page, even after it's no longer
 * wanted. ?coreFiles=served|archive forces it either way.
 */

const SCRIPT = '/static/ejs/cores/mupen64plus_next_libretro.js';
const WASM = '/static/ejs/cores/mupen64plus_next_libretro.wasm';
const SEVEN_ZIP = [0x37, 0x7a, 0xbc, 0xaf];
const GRACE_MS = 2500;
/** The archive's small files, exactly (tests/ts/core-files.test.ts checks them against it). */
export const METADATA: Readonly<Record<'build.json' | 'core.json' | 'license.txt', string>> = {
  'build.json': '{"minimumEJSVersion":"4.2.2","version":"2.0.2"}\n',
  'core.json':
    '{"name":"mupen64plus_next","extensions":["n64","v64","z64","bin","u1","ndd","gb"],"options":{"defaultWebGL2":true},"save":"srm","license":"LICENSE","repo":"https://github.com/EmulatorJS/mupen64plus-libretro-nx"}\n',
  'license.txt': 'GPL-3.0\n',
};

type Files = Record<string, Uint8Array>;
interface Fetched {
  hash: string;
  script: Uint8Array;
  wasm: Uint8Array;
}

declare global {
  interface Window {
    _knCoreReady?: Promise<void>;
    _knCoreUrl?: string;
    _knCoreWorkerHash?: string;
    EJS_pathtodata?: string;
    _kn_usePatchedCore?: boolean;
  }
}

const text = new TextEncoder();

const wanted = (): boolean => {
  if (!window._kn_usePatchedCore) return false;
  const forced = new URLSearchParams(location.search).get('coreFiles');
  if (forced) return forced === 'served';
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
};

const get = async (url: string, signal: AbortSignal): Promise<Uint8Array> => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${url} ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

let fetching: { files: Promise<Fetched | null>; drop(): void } | undefined;
const fetchFiles = () => {
  const hash = window._knCoreWorkerHash;
  if (fetching || !hash) return fetching;
  const abort = new AbortController();
  const mine = {
    files: Promise.all([get(`${SCRIPT}?h=${hash}`, abort.signal), get(`${WASM}?h=${hash}`, abort.signal)]).then(
      ([script, wasm]) => ({ hash, script, wasm }),
      () => {
        if (fetching === mine) fetching = undefined; // the next start may have better luck
        return null;
      },
    ),
    drop: () => {
      if (fetching === mine) fetching = undefined; // the next start's come from the browser's cache
      abort.abort();
    },
  };
  return (fetching = mine);
};

/** Start fetching, so they're here by the time a game starts. */
export const fetchCoreFiles = (): void => {
  if (wanted()) void window._knCoreReady?.then(() => void fetchFiles());
};

/**
 * The rest of what a game start downloads, fetched once while the room is open
 * so the start finds it in the browser's cache: the core archive (every device:
 * the served files above are checked against it) and EmulatorJS's own script
 * and styles. One at a time, so they don't crowd voice and video. A
 * `<link rel=preload>` did this once and was dropped: EmulatorJS's request never
 * matched it. A plain fetch fills the ordinary cache, which its request reads.
 */
let emulatorFiles: Promise<void> | undefined;
export const fetchEmulatorFiles = (): Promise<void> | undefined => {
  if (emulatorFiles || !window._kn_usePatchedCore) return emulatorFiles;
  return (emulatorFiles = (async () => {
    await window._knCoreReady;
    const ejs = window.EJS_pathtodata ?? '/static/ejs/';
    for (const url of [window._knCoreUrl, `${ejs}emulator.min.js`, `${ejs}emulator.min.css`]) {
      if (!url) continue;
      try {
        const response = await fetch(url);
        if (response.ok) await response.arrayBuffer(); // read to the end, or it isn't kept
      } catch {
        // the game start fetches it
      }
    }
  })());
};

export const sameCore = async (parts: readonly Uint8Array[], hash: string): Promise<boolean> => {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hash.length >= 16 && hex.startsWith(hash);
};

const served = async (archive: Uint8Array, from: Promise<Fetched | null>): Promise<Files | null> => {
  try {
    const files = await from;
    if (!files || !(await sameCore([archive, files.script, files.wasm], files.hash))) return null;
    return {
      'mupen64plus_next_libretro.js': files.script,
      'mupen64plus_next_libretro.wasm': files.wasm,
      'build.json': text.encode(METADATA['build.json']),
      'core.json': text.encode(METADATA['core.json']),
      'license.txt': text.encode(METADATA['license.txt']),
    };
  } catch {
    return null;
  }
};

/** What unpacking `archive` gives: the served files if they're here in time, or else unpack it. */
export const coreFiles = async (
  archive: Uint8Array,
  unpack: () => Promise<Files>,
  grace = GRACE_MS,
): Promise<Files> => {
  if (!wanted() || SEVEN_ZIP.some((byte, i) => archive[i] !== byte)) return unpack();
  const ours = fetchFiles();
  if (!ours) return unpack();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, grace, null);
  });
  const files = await Promise.race([served(archive, ours.files), late]);
  clearTimeout(timer);
  ours.drop();
  return files ?? unpack();
};
