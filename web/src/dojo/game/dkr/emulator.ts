import type { GameManager } from '../emulator.ts';
import type { CoreIdentity } from './state.ts';
interface Emulator {
  gameManager: GameManager;
  on(event: string, handler: () => void): void;
  setVolume(volume: number): void;
}
interface EmulatorConfig {
  gameUrl: string;
  gameName: string;
  gameId: number;
  system: string;
  dataPath: string;
  startOnLoad: boolean;
  volume: number;
  defaultOptions: Record<string, string>;
  filePaths: Record<string, string>;
  disableDatabases: boolean;
  disableLocalStorage: boolean;
  noAutoFocus: boolean;
  defaultControllers: Record<number, Record<string, never>>;
}
interface EmulatorConstructor {
  prototype: { checkForUpdates(): void };
  new (selector: string, config: EmulatorConfig): Emulator;
}
type EjsWindow = Window &
  typeof globalThis & { EmulatorJS?: EmulatorConstructor; EJS_emulator?: Emulator; EJS_volume?: number };
// SAFETY: optional EmulatorJS globals are checked before construction or access.
const globals = window as EjsWindow;
async function script(url: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Unable to load ${url}`));
    document.head.append(s);
  });
}
let booted = false;
const identities = new WeakMap<GameManager, CoreIdentity>();
export function loadedCoreIdentity(gm: GameManager): CoreIdentity {
  const identity = identities.get(gm);
  if (!identity) throw new Error('Game manager was not booted by the DKR loader');
  return identity;
}
export async function boot(
  container: HTMLElement,
  rom: ArrayBuffer,
  game = {
    sha1: '0cb115d8716dbbc2922fda38e533b9fe63bb9670',
    name: 'Diddy Kong Racing (USA)',
    id: 6427,
  },
): Promise<GameManager> {
  if (booted) throw new Error('Only one dojo emulator can run per page; reload to change ROM.');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', rom)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('');
  if (hash !== game.sha1) throw new Error(`The dojo requires the unmodified ${game.name} .z64 ROM.`);
  booted = true;
  globals.EJS_volume = 0;
  if (!globals.EmulatorJS) await script('/static/ejs/emulator.min.js');
  if (!globals.EmulatorJS) throw new Error('EmulatorJS did not load');
  // Vendor updates are pinned in the repository. Its unhandled localhost CDN
  // update check is blocked by the real dojo page's Content Security Policy.
  globals.EmulatorJS.prototype.checkForUpdates = () => {};
  if (!document.querySelector('link[data-dojo-ejs]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/static/ejs/emulator.min.css';
    link.dataset.dojoEjs = '';
    document.head.append(link);
  }
  const infoResponse = await fetch('/api/core-info');
  if (!infoResponse.ok) throw new Error('Patched core metadata is unavailable');
  const info = await infoResponse.json();
  if (
    typeof info?.url !== 'string' ||
    new URL(info.url, location.href).origin !== location.origin ||
    typeof info.hash !== 'string' ||
    typeof info.workerHash !== 'string'
  )
    throw new Error('Invalid core metadata');
  container.id ||= 'dojo-emulator';
  const url = URL.createObjectURL(new Blob([rom]));
  const paths = Object.fromEntries(
    ['mupen64plus_next', 'mupen64plus_next-legacy', 'parallel_n64', 'parallel_n64-legacy'].map((name) => [
      `${name}-wasm.data`,
      info.url,
    ]),
  );
  try {
    const emulator = new globals.EmulatorJS!(`#${CSS.escape(container.id)}`, {
      gameUrl: url,
      gameName: game.name,
      gameId: game.id,
      system: 'n64',
      dataPath: '/static/ejs/',
      startOnLoad: true,
      volume: 0,
      defaultOptions: { 'mupen64plus-cpucore': 'cached_interpreter' },
      filePaths: paths,
      disableDatabases: true,
      disableLocalStorage: true,
      noAutoFocus: true,
      defaultControllers: { 0: {}, 1: {}, 2: {}, 3: {} },
    });
    globals.EJS_emulator = emulator;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Emulator boot timed out')), 90_000);
      emulator.on('start', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
    const gm = emulator.gameManager;
    identities.set(gm, { hash: info.hash, workerHash: info.workerHash });
    if (!gm.Module._kn_get_rdram_ptr) throw new Error('The patched core did not load (no RAM export)');
    gm.Module._ejs_set_keyboard_enabled(0);
    return gm;
  } finally {
    URL.revokeObjectURL(url);
  }
}
