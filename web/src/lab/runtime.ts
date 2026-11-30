/**
 * The lab's emulator: one EmulatorJS instance with the site's patched core,
 * stepped frame by frame from here instead of by the browser, the way the
 * rollback engine does it (netplay-rollback.js enterManualMode/stepOneFrame):
 * EmulatorJS's main-loop runner is captured from requestAnimationFrame and
 * called once per frame with deterministic frame time. Before each frame,
 * every port's input is written with KNShared.applyInputToWasm, and every
 * `everyFrames` frames the game's result reader polls RDRAM. No netplay, so
 * every frame is settled.
 */
import type { Read32 } from '../results/memory.ts';
import { botInput, type BotKind } from './bots.ts';
import { mergeInputs, ZERO, type PadInput } from './input.ts';
import { isLabAudio, type EjsModule } from './globals.ts';
import { createLiveResults, type LiveHooks, type LiveResults } from './live.ts';
import { createEmulatorBootTrace } from '../emulator-boot.ts';

export const FRAME_MS = 1000 / 60;

export type Speed = '1x' | '2x' | 'max';

const g = (): Window => window;

const labAudio = () => {
  const audio = window.KNAudio;
  return audio && isLabAudio(audio) ? audio : null;
};

const now = (): number => g().APISandbox?.nativePerfNow() ?? performance.now();

export type Status = 'empty' | 'booting' | 'running' | 'error';

/** One port's sources. Every source that's on adds to the port's input (mergeInputs). */
export interface PortConfig {
  bot: BotKind;
  /** Gamepad index (navigator.getGamepads), or null. */
  pad: number | null;
}

export interface ScriptStep {
  readonly input: PadInput;
  frames: number;
}

export interface Runtime {
  readonly status: () => Status;
  readonly error: () => string | null;
  readonly frame: () => number;
  readonly fps: () => number;
  readonly paused: () => boolean;
  readonly speed: () => Speed;
  readonly gameId: () => string | null;
  readonly live: () => LiveResults;
  readonly ports: readonly PortConfig[];
  /** What each port pressed on the last frame. */
  readonly lastInputs: () => readonly PadInput[];
  readonly scripted: (port: number) => number;
  readonly boot: (rom: Blob, gameId: string | null, hash: string) => Promise<void>;
  readonly ready: () => Promise<void>;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly setSpeed: (speed: Speed) => void;
  readonly step: (n: number) => Promise<number>;
  readonly runUntil: (test: () => boolean, maxFrames: number, every: number, batch?: boolean) => Promise<boolean>;
  readonly setScript: (port: number, steps: ScriptStep[], append: boolean) => void;
  readonly read32: Read32;
  readonly write32: (addr: number, value: number) => boolean;
  readonly saveState: () => Uint8Array<ArrayBuffer>;
  readonly loadState: (bytes: Uint8Array) => void;
  readonly screenshot: () => string | null;
  readonly setMuted: (muted: boolean) => Promise<void>;
  readonly muted: () => boolean;
  readonly ramWrites: () => number;
  /** Seed for the bots (same seed, same presses). */
  seed: number;
}

export interface RuntimeOptions {
  /** Human input for a port this frame: keyboard and gamepad. */
  readonly humanInput: (port: number) => PadInput;
  readonly hooks: LiveHooks;
  readonly onStatus: (status: Status, message: string) => void;
  /** After a batch of frames ran (the page redraws on its own clock). */
  readonly onFrames?: () => void;
}

export const createRuntime = (opts: RuntimeOptions): Runtime => {
  let status: Status = 'empty';
  let error: string | null = null;
  let gameId: string | null = null;
  let frame = 0;
  let paused = false;
  let speed: Speed = '1x';
  let runner: FrameRequestCallback | null = null;
  let controlled = false;
  let stepping = false;
  let clockStart = 0;
  let clockFrame = 0;
  let rdramBase = 0;
  let muted = true;
  let ramWrites = 0;
  let live: LiveResults = createLiveResults(null, () => ({ game: '', observe: () => {} }));
  let lastInputs: PadInput[] = [ZERO, ZERO, ZERO, ZERO];
  const scripts: ScriptStep[][] = [[], [], [], []];
  const ports: PortConfig[] = [0, 1, 2, 3].map(() => ({ bot: 'none', pad: null }));
  const fpsTimes: number[] = [];
  const still = document.createElement('canvas');
  let readyResolve: () => void = () => {};
  const readyPromise = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  const setStatus = (next: Status, message: string) => {
    status = next;
    opts.onStatus(next, message);
  };

  const mod = (): EjsModule | null => g().EJS_emulator?.gameManager?.Module ?? null;

  const rdram = (m: EjsModule): number => {
    if (rdramBase) return rdramBase;
    if (!m._get_memory_data || !m.stringToNewUTF8 || !m.UTF8ToString) return 0;
    const key = m.stringToNewUTF8('RETRO_MEMORY_SYSTEM_RAM');
    const result = m._get_memory_data(key);
    m._free?.(key);
    if (!result) return 0;
    const [size, ptr] = m.UTF8ToString(result).split('|').map(Number);
    if (!ptr || !size || size < 0x800000) return 0;
    rdramBase = ptr;
    return ptr;
  };

  // One aligned big-endian RDRAM word at an N64 address, as netplay-rollback.js _readRdram32.
  const read32: Read32 = (addr) => {
    const m = mod();
    if (!m?.HEAPU32) return null;
    const base = rdram(m);
    const phys = (addr >>> 0) & 0x1fffffff;
    if (!base || phys >= 0x800000) return null;
    return m.HEAPU32[(base + (phys & ~3)) >> 2]! >>> 0;
  };

  const write32 = (addr: number, value: number): boolean => {
    const m = mod();
    if (!m?.HEAPU32) return false;
    const base = rdram(m);
    const phys = (addr >>> 0) & 0x1fffffff;
    if (!base || phys >= 0x800000) return false;
    m.HEAPU32[(base + (phys & ~3)) >> 2] = value >>> 0;
    ramWrites += 1;
    return true;
  };

  const recapture = () => {
    const m = mod();
    if (!m) return;
    try {
      m.pauseMainLoop?.();
      m.resumeMainLoop?.();
      m.updateMemoryViews?.();
    } catch (err) {
      console.warn('[lab] runner recapture failed', err);
    }
  };

  const inputFor = (port: number): PadInput => {
    const queued = scripts[port]![0];
    if (queued) return queued.input;
    const cfg = ports[port]!;
    return mergeInputs(opts.humanInput(port), botInput(cfg.bot, port, frame, runtime.seed));
  };

  const advanceScripts = () => {
    for (const queue of scripts) {
      const head = queue[0];
      if (head && --head.frames <= 0) queue.shift();
    }
  };

  const copyStill = () => {
    const canvas = g().EJS_emulator?.canvas ?? document.querySelector<HTMLCanvasElement>('#game canvas');
    if (!canvas || !canvas.width || !canvas.height) return;
    if (still.width !== canvas.width || still.height !== canvas.height) {
      still.width = canvas.width;
      still.height = canvas.height;
    }
    try {
      still.getContext('2d')?.drawImage(canvas, 0, 0);
    } catch {
      // A lost GL context: keep the last still.
    }
  };

  const stepOne = (): boolean => {
    const m = mod();
    const shared = g().KNShared;
    if (!m || !shared) return false;
    const inputs = [0, 1, 2, 3].map(inputFor);
    for (let p = 0; p < 4; p++) shared.applyInputToWasm(p, inputs[p]!);
    lastInputs = inputs;
    const t = (frame + 1) * FRAME_MS;
    g()._kn_frameTime = t;
    m._kn_set_frame_time?.(t);
    if (!runner) recapture();
    const run = runner;
    runner = null;
    if (!run) return false;
    run(t);
    if (!runner) recapture();
    frame += 1;
    advanceScripts();
    const audio = labAudio();
    if (!muted && audio?.ready) audio.feed();
    else m._kn_reset_audio?.();
    const every = g().KNCore?.results?.everyFrames ?? 8;
    if (frame % every === 0) live.observe(frame, read32);
    fpsTimes.push(now());
    if (fpsTimes.length > 120) fpsTimes.shift();
    return true;
  };

  const batchDone = () => {
    copyStill();
    opts.onFrames?.();
  };

  const resetClock = () => {
    clockStart = now();
    clockFrame = frame;
  };

  const pump = () => {
    if (!controlled || paused || stepping || status !== 'running') return;
    try {
      const t = now();
      let ran = 0;
      if (speed === 'max') {
        const end = t + 12;
        do {
          if (!stepOne()) break;
          ran += 1;
        } while (now() < end);
      } else {
        const rate = speed === '2x' ? 2 : 1;
        let due = Math.floor(((t - clockStart) * rate) / FRAME_MS) - (frame - clockFrame);
        if (due > 8 * rate) {
          // Fell behind (a slow machine, a background tab): don't try to catch up.
          resetClock();
          due = 1;
        }
        for (let i = 0; i < due; i++) {
          if (!stepOne()) break;
          ran += 1;
        }
      }
      if (ran) batchDone();
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  };

  const fail = (message: string) => {
    error = message;
    console.error('[lab] emulator stopped:', message);
    setStatus('error', `Emulator stopped: ${error}`);
  };

  // The rollback engine's manual mode, minus netplay: capture the runner and
  // block the pause paths that would stop EmulatorJS from rescheduling it.
  const takeControl = (m: EjsModule) => {
    const w = g();
    const sandbox = w.APISandbox;
    const shared = w.KNShared;
    if (!sandbox || !shared) throw new Error('api-sandbox.js and shared.js must load before the lab');
    shared.disableEJSInput('lab');
    m._kn_set_controller_present_mask?.(0x0f);
    m.pauseMainLoop?.();
    sandbox.overrideRAF((cb) => {
      if (!shared.isMainLoopRunner(cb)) return sandbox.nativeRAF(cb);
      runner = cb;
      return -999;
    });
    m.resumeMainLoop?.();
    m._kn_set_deterministic?.(1);
    w._kn_inStep = true;
    w._kn_frameTime = 0;
    const ejs = w.EJS_emulator;
    const gm = ejs?.gameManager;
    if (gm?.toggleMainLoop) {
      const original = gm.toggleMainLoop.bind(gm);
      gm.toggleMainLoop = (on: number) => {
        if (on !== 0) original(on);
      };
    }
    if (ejs) {
      ejs.pause = () => {};
      ejs.togglePlaying = () => {};
    }
    if (m._cmd_pause) m._cmd_pause = () => {};
    if (m._cmd_toggle_pause) m._cmd_toggle_pause = () => {};
    controlled = true;
    resetClock();
    setInterval(pump, 4);
  };

  const waitFor = <T>(get: () => T | null | undefined, timeoutMs: number, what: string): Promise<T> =>
    new Promise((resolve, reject) => {
      const start = now();
      const tick = () => {
        const value = get();
        if (value) return resolve(value);
        if (now() - start > timeoutMs) return reject(new Error(`Timed out waiting for ${what}`));
        setTimeout(tick, 16);
      };
      tick();
    });

  const boot = async (rom: Blob, id: string | null, hash: string) => {
    if (status !== 'empty') throw new Error('A ROM is already loaded. Reload the page to load another.');
    gameId = id;
    setStatus('booting', 'Starting the emulator…');
    const probeMode = new URLSearchParams(location.search).get('knBootProbe');
    const testingBoot = probeMode === 'trace' || probeMode === 'no-audio';
    const testLabel = probeMode === 'no-audio' ? 'Audio disabled' : 'Normal audio';
    const trace = testingBoot
      ? createEmulatorBootTrace((_, boot) => console.info('[boot probe]', testLabel, boot), {
          disableAudio: probeMode === 'no-audio',
          checkpoint: (phase, boot) => {
            console.info('[boot probe]', testLabel, boot);
            setStatus('booting', `${testLabel} · ${phase}`);
          },
        })
      : undefined;
    const w = g();
    const api = w.KNCore?.results;
    const reader = api?.reader?.(id) ?? null;
    const factory = api?.observer;
    live = createLiveResults(reader, factory ?? (() => ({ game: '', observe: () => {} })), opts.hooks);
    let started = false;
    Object.assign(w, {
      EJS_player: '#game',
      EJS_core: 'n64',
      EJS_pathtodata: '/static/ejs/',
      EJS_startOnLoaded: true,
      EJS_volume: 0,
      EJS_gameUrl: URL.createObjectURL(rom),
      EJS_gameID: hash,
      EJS_gameName: w.KNCore?.cartridgeGameName?.(hash) ?? 'lab',
      EJS_defaultOptions: { 'mupen64plus-cpucore': 'cached_interpreter' },
      EJS_defaultControls: { 0: {}, 1: {}, 2: {}, 3: {} },
      EJS_onGameStart: () => {
        started = true;
      },
    });
    try {
      if (w._knCoreReady) {
        await Promise.race([w._knCoreReady, new Promise((r) => setTimeout(r, 15000))]);
      }
      const script = document.createElement('script');
      script.src = '/static/ejs-loader.js';
      if (trace) Object.assign(script, { knEmulatorBoot: trace });
      document.body.appendChild(script);
      // All four ports present from the first frame the core runs, so the
      // game's boot-time controller query sees four pads.
      const m0 = await waitFor(() => (mod()?._kn_set_controller_present_mask ? mod() : null), 60000, 'the core');
      m0._kn_set_controller_present_mask?.(0x0f);
      await waitFor(() => started, 60000, 'the game to start');
      const m = await waitFor(() => (mod() && rdram(mod()!) ? mod() : null), 30000, 'RDRAM');
      takeControl(m);
      setStatus('running', testingBoot ? `${testLabel} · emulator started` : 'Running');
      readyResolve();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      fail(trace ? `${testLabel} · ${trace.snapshot().phase} · ${message}` : message);
      throw err;
    }
  };

  // One step or runUntil at a time: each saves and restores the paused flag.
  let queue: Promise<void> = Promise.resolve();
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  const stepNow = async (n: number, stopBeforeFrame?: () => boolean): Promise<number> => {
    if (!controlled) throw new Error('No game is running yet (await lab.ready()).');
    const wasPaused = paused;
    paused = true;
    stepping = true;
    try {
      let left = Math.max(0, Math.floor(n));
      while (left > 0) {
        // Yield every 60 frames so the page and the test driver stay responsive.
        const chunk = Math.min(left, 60);
        for (let i = 0; i < chunk; i++) {
          if (stopBeforeFrame?.()) {
            batchDone();
            return frame;
          }
          if (!stepOne()) throw new Error('The emulator did not run a frame');
        }
        left -= chunk;
        batchDone();
        if (left > 0) await new Promise((r) => setTimeout(r, 0));
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      stepping = false;
      paused = wasPaused;
      resetClock();
    }
    return frame;
  };

  const runUntil = (test: () => boolean, maxFrames: number, every: number, batch = false): Promise<boolean> =>
    serial(() => runUntilNow(test, maxFrames, every, batch));

  const runUntilNow = async (
    test: () => boolean,
    maxFrames: number,
    every: number,
    batch: boolean,
  ): Promise<boolean> => {
    if (batch) {
      const interval = Math.max(1, Math.floor(every));
      let elapsed = 0;
      let found = false;
      await stepNow(maxFrames, () => {
        found = elapsed++ % interval === 0 && test();
        return found;
      });
      return found || test();
    }
    let done = 0;
    while (done < maxFrames) {
      if (test()) return true;
      const n = Math.min(Math.max(1, every), maxFrames - done);
      await stepNow(n);
      done += n;
    }
    return test();
  };

  const runtime: Runtime = {
    status: () => status,
    error: () => error,
    frame: () => frame,
    fps: () => {
      if (fpsTimes.length < 2 || paused) return 0;
      const span = fpsTimes[fpsTimes.length - 1]! - fpsTimes[0]!;
      if (now() - fpsTimes[fpsTimes.length - 1]! > 500) return 0;
      return span > 0 ? ((fpsTimes.length - 1) * 1000) / span : 0;
    },
    paused: () => paused,
    speed: () => speed,
    gameId: () => gameId,
    live: () => live,
    ports,
    lastInputs: () => lastInputs,
    scripted: (port) => (scripts[port] ?? []).reduce((sum, s) => sum + s.frames, 0),
    boot,
    ready: () => readyPromise,
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      resetClock();
    },
    setSpeed: (next) => {
      speed = next;
      resetClock();
    },
    step: (n) => serial(() => stepNow(n)),
    runUntil,
    setScript: (port, steps, append) => {
      const queue = scripts[port];
      if (!queue) throw new Error(`No port ${port}; ports are 0-3`);
      if (!append) queue.length = 0;
      queue.push(...steps.filter((s) => s.frames > 0));
    },
    read32,
    write32,
    saveState: () => {
      const gm = g().EJS_emulator?.gameManager;
      if (!gm?.getState) throw new Error('No game is running');
      return new Uint8Array(gm.getState());
    },
    loadState: (bytes) => {
      const gm = g().EJS_emulator?.gameManager;
      const m = gm?.Module;
      if (!gm || !m) throw new Error('No game is running');
      if (m._kn_load_state_immediate && m._malloc && m._free) {
        const ptr = m._malloc(bytes.length);
        if (!ptr) throw new Error('Out of memory loading the state');
        try {
          m.HEAPU8.set(bytes, ptr);
          m._kn_load_state_immediate(ptr, bytes.length);
        } finally {
          m._free(ptr);
        }
      } else if (gm.loadState) {
        gm.loadState(bytes);
      } else {
        throw new Error('This core cannot load states');
      }
      recapture();
      resetClock();
      // The reader's match so far belongs to the timeline that was just left.
      live.reset();
    },
    screenshot: () => (still.width ? still.toDataURL('image/png') : null),
    setMuted: async (next) => {
      muted = next;
      const audio = labAudio();
      if (!audio) return;
      if (!next && !audio.ready) {
        await audio.init({
          log: (msg: string) => console.log(`[lab audio] ${msg}`),
          getFrame: () => frame,
          getSlot: () => 0,
        });
      }
      audio.setVolume(next ? 0 : 1);
    },
    muted: () => muted,
    ramWrites: () => ramWrites,
    seed: 0,
  };
  return runtime;
};
