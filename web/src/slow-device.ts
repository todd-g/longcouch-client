/**
 * Slow devices: measures every game, and takes work off a device that can't
 * run the game at full speed, one step at a time, logging what each step did.
 *
 * The steps, in order (each keeps the ones before it):
 *   1 extras  clip recording off, camera sent at 5 fps
 *   2 canvas  the game canvas drawn at 640x480 at most
 *
 * A step only changes what this device shows and sends, never the game's
 * state, so players on different steps stay in sync. Skipping the N64's own
 * drawing on a slow device was tried and left out: on DKR it gave 5-10% more
 * game speed and dropped the picture rate from 17 to 4 a second. Most of a
 * slow frame is the N64's processor.
 *
 * The step a device reached is remembered for a week, and eased by one after
 * a minute at full speed with room to spare. That record can inform the
 * host's shared input delay at the start of the next racing match.
 *
 * URL: ?light=off never steps; ?light=0..2 stays at that step.
 * Session log: PERF every 5 s, LIGHT on each step and on its result.
 */

import type { GlLeanStats } from './gl-lean.ts';

export const WINDOW_MS = 5000;
export const LAST_STEP = 2;
const KEY = 'lc-light';
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;
const SLOW_FPS = 52;
const FULL_FPS = 58;
const SLOW_WINDOWS = 2;
const RESULT_WINDOWS = 4;
const EASY_WINDOWS = 12;
const STEP_NAMES = ['none', 'extras', 'canvas'] as const;

export interface PerfWindow {
  fps: number;
  /** Share of wall time spent inside the emulator, 0..1. */
  busy: number;
  stepP90: number;
  /** Scheduled frame slots per second spent waiting for multiplayer progress. */
  peerWaitFps?: number;
}

interface LadderOptions {
  start: number;
  fixed: boolean;
  onStep(step: number, name: string, before: PerfWindow): void;
  onResult(step: number, name: string, before: PerfWindow, after: PerfWindow): void;
  onEasy(): void;
}

const mean = (windows: readonly PerfWindow[]): PerfWindow => {
  const avg = (pick: (w: PerfWindow) => number) =>
    Math.round((windows.reduce((sum, w) => sum + pick(w), 0) / Math.max(1, windows.length)) * 100) / 100;
  return {
    fps: avg((w) => w.fps),
    busy: avg((w) => w.busy),
    stepP90: avg((w) => w.stepP90),
    peerWaitFps: avg((w) => w.peerWaitFps ?? 0),
  };
};

/**
 * Only count a window as slow when the device would still miss the threshold
 * after restoring the slots explicitly spent on multiplayer waits. A real
 * local bottleneck also needs sustained emulator work or costly frames.
 */
export const isSlow = (w: PerfWindow): boolean =>
  w.fps + (w.peerWaitFps ?? 0) < SLOW_FPS && (w.busy >= 0.75 || (w.busy * 1000) / Math.max(1, w.fps) >= 15);

export const createLadder = (options: LadderOptions) => {
  let step = options.start;
  let slow: PerfWindow[] = [];
  let easy = 0;
  let eased = false;
  let pending: { before: PerfWindow; after: PerfWindow[] } | undefined;
  return {
    step: () => step,
    add(w: PerfWindow) {
      if (pending) {
        pending.after.push(w);
        if (pending.after.length < RESULT_WINDOWS) return;
        options.onResult(step, STEP_NAMES[step] ?? '', pending.before, mean(pending.after));
        pending = undefined;
        slow = [];
        return;
      }
      easy = w.fps >= FULL_FPS && w.busy < 0.35 ? easy + 1 : 0;
      if (easy >= EASY_WINDOWS && !eased && step > 0 && !options.fixed) {
        eased = true;
        options.onEasy();
      }
      slow = isSlow(w) ? [...slow, w] : [];
      if (options.fixed || step >= LAST_STEP || slow.length < SLOW_WINDOWS) return;
      const before = mean(slow);
      step++;
      pending = { before, after: [] };
      options.onStep(step, STEP_NAMES[step] ?? '', before);
    },
  };
};

export const rememberedStep = (stored: string | null, now: number): number => {
  const match = /^([0-2]):(\d{1,15})$/.exec(stored ?? '');
  return match && now - Number(match[2]) < REMEMBER_MS ? Number(match[1]) : 0;
};

export const requestedStep = (value: string | null): number | undefined => {
  if (value === 'off') return 0;
  return /^[0-2]$/.test(value ?? '') ? Number(value) : undefined;
};

export const percentile = (sorted: readonly number[], p: number): number =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0) : 0;

type Counters = Record<string, string | number | boolean | null | undefined | SchedTotals>;
/** The tick scheduler's totals (netplay-rollback.js _tickSched). */
interface SchedTotals {
  fires: number;
  frames: number;
  cont: number;
  pumps: number;
  pumpMs: number;
  dueMs: number;
  heldMs: number;
}

/**
 * Where the main thread's time went between two reads, per second of wall
 * time: interval and display callbacks (Hz), pumps run, time inside pumps,
 * and time a frame was owed while no pump ran (due: the main thread was
 * idle or busy elsewhere; held: the engine was waiting on a peer).
 */
export const schedPerSecond = (now: SchedTotals | undefined, then: SchedTotals | undefined, spanMs: number) => {
  if (!now || !then || spanMs <= 0) return {};
  const rate = (k: keyof SchedTotals, digits = 0) => round(((now[k] - then[k]) * 1000) / spanMs, digits);
  return {
    timer_hz: rate('fires'),
    raf_hz: rate('frames'),
    pumps_hz: rate('pumps'),
    cont_hz: rate('cont'),
    pump_ms: rate('pumpMs'),
    due_ms: rate('dueMs'),
    held_ms: rate('heldMs'),
  };
};
interface StartOptions {
  /** The session log. */
  log(line: string): void;
  /** Counters only the engine has: frame, dropped slots, rollbacks, peers. */
  read(): Counters & { frame: number; sched?: SchedTotals };
}

interface PageHooks {
  APISandbox?: { nativePerfNow?: () => number };
  KNPresent?: {
    stats?(): { drawn: number; skipped: number; canvas: string; gl?: GlLeanStats | null };
    setCap?(w: number, h: number): void;
  };
  KNClips?: { stats?(): Promise<{ composeMsAvg?: number; dropped?: number } | null | undefined> };
  KNVoice?: { load?(): { status: string; camera: string; cameraFps?: number; peers: number; videosIn: number } };
  KNEvent?: (type: string, message: string, meta: object, immediately?: boolean) => void;
  EJS_emulator?: { gameManager?: { Module?: { HEAPU8?: Uint8Array } } };
  performance: Performance & { memory?: { usedJSHeapSize: number } };
}

const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

type Present = { drawn: number; gl?: GlLeanStats | null } | undefined;
/** Which way the graphics went, and what reached the browser per picture: gl_calls is what the game asked for. */
const sentPerPicture = (now: Present, then: Present) => {
  const pictures = (now?.drawn ?? 0) - (then?.drawn ?? 0);
  if (!now?.gl) return { gl_path: 'plain' };
  if (!then?.gl || pictures <= 0) return { gl_path: 'lean' };
  return {
    gl_path: 'lean',
    gl_sent: Math.round((now.gl.sent - then.gl.sent) / pictures),
    gl_draws: Math.round((now.gl.draws - then.gl.draws) / pictures),
    gl_kib: Math.round((now.gl.bytes - then.gl.bytes) / pictures / 1024),
  };
};

const createSlowDevice = () => {
  const page = () => window as object as PageHooks;
  const now = () => page().APISandbox?.nativePerfNow?.() ?? performance.now();
  const store = {
    get: () => {
      try {
        return localStorage.getItem(KEY);
      } catch {
        return null;
      }
    },
    set: (step: number) => {
      try {
        localStorage.setItem(KEY, `${step}:${Date.now()}`);
      } catch {
        // The step still applies to this page.
      }
    },
  };

  let steps: number[] = [];
  let gl = { ms: 0, stepMs: 0, calls: 0, frames: 0 };
  let timer: ReturnType<typeof setInterval> | undefined;
  let ladder: ReturnType<typeof createLadder> | undefined;
  let clips: { composeMsAvg?: number; dropped?: number } | null | undefined;

  const apply = (step: number) => {
    const [w, h] = step >= 2 ? [640, 480] : [1280, 960];
    page().KNPresent?.setCap?.(w, h);
    window.dispatchEvent(new CustomEvent('kn-slow-device', { detail: { step } }));
  };

  const start = ({ log, read }: StartOptions) => {
    stop();
    const requested = requestedStep(new URLSearchParams(location.search).get('light'));
    const initial = requested ?? rememberedStep(store.get(), Date.now());
    const nav = navigator as Navigator & { deviceMemory?: number };
    const event = (message: string, meta: object) => page().KNEvent?.('compat', message, meta);
    ladder = createLadder({
      start: initial,
      fixed: requested !== undefined,
      onStep(step, name, before) {
        store.set(step);
        apply(step);
        log(`LIGHT step=${step} ${name} before=${JSON.stringify(before)}`);
        event(`Light step ${step}: ${name}`, { step, before });
      },
      onResult(step, name, before, after) {
        log(`LIGHT result step=${step} ${name} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
        event(`Light result ${step}: ${name}`, { step, before, after });
      },
      onEasy() {
        const next = Math.max(0, (ladder?.step() ?? 0) - 1);
        store.set(next);
        log(`LIGHT easy: next game starts at step ${next}`);
      },
    });
    log(
      `LIGHT start step=${initial} requested=${requested ?? 'none'} touch=${navigator.maxTouchPoints} ` +
        `cores=${navigator.hardwareConcurrency} memory=${nav.deviceMemory ?? 'n/a'} dpr=${devicePixelRatio} ` +
        `screen=${screen.width}x${screen.height} isolated=${globalThis.crossOriginIsolated}`,
    );
    // Also at step 0: a game that starts lower than the last one gets everything back.
    apply(initial);

    steps = [];
    gl = { ms: 0, stepMs: 0, calls: 0, frames: 0 };
    let last = { at: now(), counters: read(), present: page().KNPresent?.stats?.() };
    let windows = 0;
    timer = setInterval(() => {
      const at = now();
      const counters = read();
      const present = page().KNPresent?.stats?.();
      const span = at - last.at;
      const sorted = [...steps].sort((a, b) => a - b);
      const total = steps.reduce((sum, ms) => sum + ms, 0);
      const advance = counters.frame - last.counters.frame;
      const fps = round((advance * 1000) / span);
      const waitSlots = Number(counters.peer_wait_slots ?? 0) - Number(last.counters.peer_wait_slots ?? 0);
      const peerWaitFps = round((Math.max(0, waitSlots) * 1000) / span);
      const window_: PerfWindow = {
        fps,
        busy: round(total / span, 2),
        stepP90: round(percentile(sorted, 0.9)),
        peerWaitFps,
      };
      const voice = page().KNVoice?.load?.();
      const heap = page().EJS_emulator?.gameManager?.Module?.HEAPU8?.byteLength;
      const js = page().performance.memory?.usedJSHeapSize;
      const { sched, ...shown } = counters;
      const line = {
        ...shown,
        step: ladder?.step(),
        fps,
        peer_wait_fps: peerWaitFps,
        busy: window_.busy,
        steps: sorted.length,
        p50: round(percentile(sorted, 0.5)),
        p90: window_.stepP90,
        max: round(sorted.at(-1) ?? 0),
        over: sorted.filter((ms) => ms > 16.67).length,
        gl_ms: gl.frames ? round(gl.ms / gl.frames, 2) : null,
        gl_step_ms: gl.frames ? round(gl.stepMs / gl.frames, 2) : null,
        gl_calls: gl.frames ? Math.round(gl.calls / gl.frames) : null,
        heap_mib: heap ? Math.round(heap / 1048576) : null,
        js_mib: js ? Math.round(js / 1048576) : null,
        canvas: present?.canvas,
        drawn: present && last.present ? round(((present.drawn - last.present.drawn) * 1000) / span) : null,
        ...sentPerPicture(present, last.present),
        same: present && last.present ? round(((present.skipped - last.present.skipped) * 1000) / span) : null,
        clips: clips ? round(clips.composeMsAvg ?? 0) : null,
        voice: voice?.status,
        camera: voice?.camera,
        camera_fps: voice?.cameraFps === undefined ? null : round(voice.cameraFps),
        videos_in: voice?.videosIn,
        hidden: document.hidden,
        ...schedPerSecond(sched, last.counters.sched, span),
      };
      log(`PERF ${JSON.stringify(line)}`);
      if (++windows % 12 === 0) page().KNEvent?.('compat', 'Perf', line);
      // A hidden, paused or barely started page says nothing about the device.
      if (!document.hidden && advance >= 0 && sorted.length >= 20 && span < WINDOW_MS * 2) ladder?.add(window_);
      void page()
        .KNClips?.stats?.()
        .then((stats) => {
          clips = stats;
        })
        .catch(() => {
          clips = null;
        });
      steps = [];
      gl = { ms: 0, stepMs: 0, calls: 0, frames: 0 };
      last = { at, counters, present };
    }, WINDOW_MS);
  };

  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    ladder = undefined;
    clips = undefined;
  };

  return {
    start,
    stop,
    wasSlow: () => rememberedStep(store.get(), Date.now()) > 0,
    step: () => ladder?.step() ?? 0,
    /** One emulated frame took `ms`; `sampled` is its graphics calls, timed on some frames. */
    frame(ms: number, sampled?: { ms: number; calls: number } | null) {
      if (!timer) return;
      // Timing every graphics call slows that frame down: keep it out of the frame times.
      if (!sampled) steps.push(ms);
      else {
        gl = {
          ms: gl.ms + sampled.ms,
          stepMs: gl.stepMs + ms,
          calls: gl.calls + sampled.calls,
          frames: gl.frames + 1,
        };
      }
    },
  };
};

export const slowDevice = createSlowDevice();
