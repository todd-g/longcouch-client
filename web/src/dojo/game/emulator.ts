import type { PadButton, PadFrame } from '../types.ts';
import type { CoreMemory } from './memory.ts';
export interface Core extends CoreMemory {
  _simulate_input(player: number, button: number, value: number): void;
  _get_current_frame_count(): number;
  _ejs_set_keyboard_enabled(enabled: number): void;
  _kn_set_controller_present_mask?(mask: number): void;
  _malloc(size: number): number;
  _free(pointer: number): void;
  _kn_load_state_immediate(pointer: number, size: number): number;
  pauseMainLoop(): void;
  resumeMainLoop(): void;
}
export interface GameManager {
  Module: Core;
  getState(): Uint8Array;
  loadState(bytes: Uint8Array): void;
}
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
  new (selector: string, config: EmulatorConfig): Emulator;
}
type EjsWindow = Window &
  typeof globalThis & { EmulatorJS?: EmulatorConstructor; EJS_emulator?: Emulator; EJS_volume?: number };
// SAFETY: optional EmulatorJS globals are checked before construction or access.
const globals = window as EjsWindow;
export const BUTTONS: readonly (readonly [PadButton, number])[] = [
  ['A', 0],
  ['B', 1],
  ['START', 3],
  ['DU', 4],
  ['DD', 5],
  ['DL', 6],
  ['DR', 7],
  ['L', 10],
  ['R', 11],
  ['Z', 12],
  ['CR', 20],
  ['CL', 21],
  ['CD', 22],
  ['CU', 23],
];
export function writePad(core: Core, pad: PadFrame): void {
  for (const [name, index] of BUTTONS) core._simulate_input(0, index, pad.held[name] ? (index >= 20 ? 32767 : 1) : 0);
  const axes = [pad.stickX, -pad.stickX, -pad.stickY, pad.stickY];
  axes.forEach((value, i) => core._simulate_input(0, 16 + i, Math.max(0, Math.trunc(value * 32767))));
}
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
export async function boot(container: HTMLElement, rom: ArrayBuffer): Promise<GameManager> {
  if (booted) throw new Error('Only one dojo emulator can run per page; reload to change ROM.');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', rom)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('');
  if (hash !== '579c48e211ae952530ffc8738709f078d5dd215e')
    throw new Error('The dojo requires the unmodified Mario Kart 64 (USA) .z64 ROM.');
  booted = true;
  globals.EJS_volume = 0;
  if (!globals.EmulatorJS) await script('/static/ejs/emulator.min.js');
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
  if (typeof info?.url !== 'string' || new URL(info.url, location.href).origin !== location.origin)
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
      gameName: 'Mario Kart 64 (USA)',
      gameId: 6408,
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
    if (!gm.Module._kn_get_rdram_ptr) throw new Error('The patched core did not load (no RAM export)');
    gm.Module._ejs_set_keyboard_enabled(0);
    return gm;
  } finally {
    URL.revokeObjectURL(url);
  }
}
/**
 * Wrap only Emscripten's emulation runner. Network requests never gate this callback.
 * `hold`, when it returns true, puts the runner off to the next animation frame without
 * emulating one: a recorder uses it to pace the game, never to change what happens in it.
 */
export function hookFrames(gm: GameManager, before: () => void, after: () => void, hold?: () => boolean): () => void {
  const native = window.requestAnimationFrame.bind(window);
  const wrapped: typeof window.requestAnimationFrame = (callback) =>
    native((time) => {
      if (callback.name !== 'MainLoop_runner') {
        callback(time);
        return;
      }
      if (hold?.()) {
        wrapped(callback);
        return;
      }
      const previous = gm.Module._get_current_frame_count();
      before();
      callback(time);
      if (gm.Module._get_current_frame_count() !== previous) after();
    });
  window.requestAnimationFrame = wrapped;
  return () => {
    if (window.requestAnimationFrame === wrapped) window.requestAnimationFrame = native;
  };
}

/** The normal EJS loadState queues work and can expose one frame of the previous race. */
export function restore(gm: GameManager, bytes: Uint8Array): void {
  const core = gm.Module;
  const pointer = core._malloc(bytes.length);
  if (!pointer) throw new Error('Unable to allocate restart state');
  try {
    core.HEAPU8.set(bytes, pointer);
    if (!core._kn_load_state_immediate(pointer, bytes.length)) throw new Error('Unable to restore race start');
  } finally {
    core._free(pointer);
  }
}
