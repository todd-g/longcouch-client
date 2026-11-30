/*
 * The lab bundle (web/static/dist/lab.js): mounts /lab and exposes
 * `window.lab`, the scripting API Playwright drives it with. docs/lab.md has
 * the API and an example. Needs api-sandbox.js, storage.js, kn-state.js,
 * core-redirector.js, gamepad-manager.js, shared.js, kn-audio.js and
 * dist/kn-core.js loaded first (lab.html).
 */
import type { Moment, ResultEvent } from '../results/types.ts';
import { BOTS, type BotKind } from './bots.ts';
import { toInput, ZERO, type InputSpec, type PadInput } from './input.ts';
import type { LiveMoment, LivePhase } from './live.ts';
import { mountLab, type LabPage } from './page.ts';
import type { Speed } from './runtime.ts';
import { formatAddress, isWatchType, parseAddress, readValue, spliceWord, type WatchType } from './watch.ts';

type Input = InputSpec | readonly string[] | string;

/** What a runUntil test gets: the lab API. */
interface LabLike {
  phase(): LivePhase;
  frame(): number;
  read(addr: number | string, type?: string): number | null;
  moments(): readonly LiveMoment[];
  results(): readonly ResultEvent[];
}

const addressOf = (addr: number | string, type: WatchType): number => {
  const parsed = parseAddress(typeof addr === 'number' ? addr.toString(16) : addr, type);
  if ('error' in parsed) throw new Error(`${String(addr)}: ${parsed.error}`);
  return parsed.addr;
};

const typeOf = (type: string | undefined): WatchType => {
  const t = type ?? 'u32';
  if (!isWatchType(t)) throw new Error(`Unknown type "${t}". Use u8, s8, u16, s16, u32, s32 or f32.`);
  return t;
};

const toBytes = async (rom: ArrayBuffer | ArrayBufferView | Blob | string): Promise<Uint8Array<ArrayBuffer>> => {
  if (typeof rom === 'string') {
    const res = await fetch(rom);
    if (!res.ok) throw new Error(`Fetching ${rom}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  if (rom instanceof Blob) return new Uint8Array(await rom.arrayBuffer());
  if (rom instanceof ArrayBuffer) return new Uint8Array(rom);
  return new Uint8Array(rom.buffer, rom.byteOffset, rom.byteLength).slice();
};

const base64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const createApi = (page: LabPage) => {
  const rt = page.runtime;
  const port = (p: number): number => {
    if (!Number.isInteger(p) || p < 0 || p > 3) throw new Error('Ports are 0-3 (0 = P1)');
    return p;
  };
  return {
    /** Load a ROM: bytes, a Blob, or a URL to fetch. Resolves once the game runs under lab control. */
    loadRom: async (rom: ArrayBuffer | ArrayBufferView | Blob | string, name = 'ROM') => {
      const out = await page.loadRom(await toBytes(rom), name);
      await rt.ready();
      return out;
    },
    /** Resolves when a game is running under lab control. */
    ready: () => rt.ready(),
    status: () => ({
      status: rt.status(),
      error: rt.error(),
      game: rt.gameId(),
      frame: rt.frame(),
      paused: rt.paused(),
      speed: rt.speed(),
      phase: rt.live().phase(),
      keyboardPort: page.keyboardPort(),
      ports: rt.ports.map((cfg, p) => ({ ...cfg, scripted: rt.scripted(p), input: rt.lastInputs()[p] ?? ZERO })),
    }),
    frame: () => rt.frame(),
    pause: () => rt.pause(),
    resume: () => rt.resume(),
    speed: (speed: Speed) => {
      if (speed !== '1x' && speed !== '2x' && speed !== 'max') throw new Error("Speed is '1x', '2x' or 'max'");
      rt.setSpeed(speed);
    },
    /** Run `n` frames now, as fast as they go, then stay paused or running as before. Resolves with the frame. */
    step: (n = 1) => rt.step(n),
    /**
     * Step until `test(lab)` is true, checking every `every` frames, for at
     * most `maxFrames`. Resolves true if it came true. With `batch`, the
     * still image and status update every 60 frames during the run.
     */
    runUntil: (test: (lab: LabLike) => boolean, { maxFrames = 60 * 60, every = 8, batch = false } = {}) =>
      rt.runUntil(() => test(api), maxFrames, every, batch),
    /** Hold `input` on `port` for `frames` frames, replacing anything queued there. Overrides keys, pads and bots. */
    setInput: (p: number, input: Input, frames = 1) => {
      rt.setScript(port(p), [{ input: toInput(input), frames }], false);
    },
    /** Queue a press: `input` for `hold` frames, then nothing for `gap`. Queues after what's there. */
    press: (p: number, input: Input, { hold = 4, gap = 4 } = {}) => {
      rt.setScript(
        port(p),
        [
          { input: toInput(input), frames: hold },
          { input: ZERO, frames: gap },
        ],
        true,
      );
    },
    /** Queue raw steps: [{ input, frames }]. */
    queue: (p: number, steps: { input: Input; frames: number }[]) => {
      rt.setScript(
        port(p),
        steps.map((s) => ({ input: toInput(s.input), frames: s.frames })),
        true,
      );
    },
    /** Drop anything queued on a port (or all ports). */
    clearInput: (p?: number) => {
      for (const q of p === undefined ? [0, 1, 2, 3] : [port(p)]) rt.setScript(q, [], false);
    },
    /** What each port pressed on the last frame. */
    inputs: (): readonly PadInput[] => rt.lastInputs(),
    bot: (p: number, kind: BotKind) => page.setBot(port(p), kind),
    bots: () => BOTS.map((b) => b.kind),
    /** Seed for the bots: the same seed presses the same buttons on the same frames. */
    seed: (seed: number) => {
      rt.seed = seed | 0;
    },
    keyboard: (p: number) => page.setKeyboardPort(p === -1 ? -1 : port(p)),
    gamepad: (p: number, index: number | null) => page.setPad(port(p), index),
    /** One value from RDRAM (N64 address, hex string or number). */
    read: (addr: number | string, type?: string) => {
      const t = typeOf(type);
      return readValue(rt.read32, addressOf(addr, t), t);
    },
    /** `length` bytes from `addr` as hex. */
    dump: (addr: number | string, length = 64) => {
      const start = addressOf(addr, 'u8');
      let out = '';
      for (let i = 0; i < length; i++) {
        const v = readValue(rt.read32, start + i, 'u8');
        out += v === null ? '??' : v.toString(16).padStart(2, '0');
      }
      return out;
    },
    /**
     * TEST ONLY: write a value into RDRAM. It changes the game, so a run with
     * writes proves nothing about what a real match would do; the page shows
     * a "RAM written" badge from the first write.
     */
    write: (addr: number | string, value: number, type?: string) => {
      const t = typeOf(type);
      const a = addressOf(addr, t);
      const word = rt.read32(a);
      if (word === null) throw new Error('RDRAM is not readable yet');
      console.warn(`[lab] TEST-ONLY RAM write ${formatAddress(a)} ${t} = ${value}`);
      return rt.write32(a, spliceWord(word, a, t, value));
    },
    watch: (addr: number | string, type?: string, label = '') => {
      const t = typeOf(type);
      page.addWatch(addressOf(addr, t), t, label);
    },
    unwatch: (addr: number | string) => page.removeWatch(addressOf(addr, 'u8')),
    watches: () =>
      page.watches.map((w) => ({
        addr: formatAddress(w.addr),
        type: w.type,
        label: w.label,
        value: readValue(rt.read32, w.addr, w.type),
        changes: w.changes,
      })),
    phase: (): LivePhase => rt.live().phase(),
    /** Polls by phase since load: { idle, play, final, unmatched, unreadable, none }. */
    phaseCounts: () => ({ ...rt.live().counts() }),
    moments: (): readonly LiveMoment[] => rt.live().moments(),
    results: (): readonly ResultEvent[] => rt.live().results(),
    result: (): ResultEvent | null => rt.live().results().at(-1) ?? null,
    readerError: () => rt.live().error(),
    names: () => page.names(),
    /** Save a state into slot 0-3 (kept in memory). Resolves with its size. */
    saveState: (slot = 0) => {
      const bytes = rt.saveState();
      page.slots[slot] = { bytes, frame: rt.frame(), at: Date.now() };
      return bytes.length;
    },
    /** Load slot 0-3, or state bytes. */
    loadState: (slotOrBytes: number | ArrayBuffer | Uint8Array = 0) => {
      if (typeof slotOrBytes === 'number') {
        const s = page.slots[slotOrBytes];
        if (!s) throw new Error(`Slot ${slotOrBytes} is empty`);
        rt.loadState(s.bytes);
      } else {
        rt.loadState(slotOrBytes instanceof Uint8Array ? slotOrBytes : new Uint8Array(slotOrBytes));
      }
    },
    /** A slot's state as base64, to save from a test. */
    stateBase64: (slot = 0) => {
      const s = page.slots[slot];
      return s ? base64(s.bytes) : null;
    },
    /** The last frame drawn, as a PNG data URL. */
    screenshot: () => rt.screenshot(),
    mute: (muted = true) => rt.setMuted(muted),
  };
};

type LabApi = ReturnType<typeof createApi>;
let api: LabApi;

declare global {
  interface Window {
    lab?: LabApi;
  }
}

const start = () => {
  api = createApi(mountLab());
  window.lab = api;
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();

export type { LabApi, Moment };
