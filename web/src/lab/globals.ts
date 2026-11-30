/**
 * The plain-script globals the lab drives (lab.html loads them before
 * dist/lab.js): EmulatorJS, api-sandbox.js, shared.js and kn-audio.js. Only
 * the members the lab calls; each is optional and checked before use.
 */
import type { PadInput } from './input.ts';

export interface EjsModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _get_memory_data?(key: number): number;
  stringToNewUTF8?(s: string): number;
  UTF8ToString?(ptr: number): string;
  _malloc?(n: number): number;
  _free?(ptr: number): void;
  pauseMainLoop?(): void;
  resumeMainLoop?(): void;
  updateMemoryViews?(): void;
  _kn_set_deterministic?(on: number): void;
  _kn_set_frame_time?(ms: number): void;
  _kn_reset_audio?(): void;
  _kn_set_controller_present_mask?(mask: number): void;
  _kn_load_state_immediate?(ptr: number, len: number): number;
  _cmd_pause?(): void;
  _cmd_toggle_pause?(): void;
}

export interface EjsGameManager {
  Module?: EjsModule;
  getState?(): Uint8Array;
  loadState?(bytes: Uint8Array): void;
  toggleMainLoop?(on: number): void;
}

export interface Ejs {
  gameManager?: EjsGameManager;
  canvas?: HTMLCanvasElement;
  pause?(): void;
  togglePlaying?(): void;
}

export interface ApiSandbox {
  nativeRAF(cb: FrameRequestCallback): number;
  nativePerfNow(): number;
  overrideRAF(fn: (cb: FrameRequestCallback) => number): void;
}

export interface Shared {
  applyInputToWasm(slot: number, input: PadInput): void;
  isMainLoopRunner(cb: FrameRequestCallback): boolean;
  disableEJSInput(label: string): void;
}

/** What KNAudio.init is told about the page (kn-audio.js). */
export interface AudioHooks {
  log(msg: string): void;
  getFrame(): number;
  getSlot(): number;
}

/** kn-audio.js, as the lab uses it. game-volume.ts declares only setVolume, so it's checked with isLabAudio. */
export interface LabAudio {
  init(hooks: AudioHooks): Promise<void>;
  feed(): void;
  setVolume(v: number): void;
  readonly ready: boolean;
}

export const isLabAudio = (audio: NonNullable<Window['KNAudio']>): audio is NonNullable<Window['KNAudio']> & LabAudio =>
  'init' in audio && 'feed' in audio && 'ready' in audio;

declare global {
  interface Window {
    EJS_emulator?: Ejs;
    APISandbox?: ApiSandbox;
    KNShared?: Shared;
    _knCoreReady?: Promise<void>;
    _kn_frameTime?: number;
    _kn_inStep?: boolean;
  }
}
