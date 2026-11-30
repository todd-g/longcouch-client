import type { DojoEvents, DojoRun, DojoStats, PadButton, PadFrame, Pilot, RaceStatus } from '../types.ts';
import { Brain } from './brain.ts';
import { stats } from './stats.ts';
import { pursue } from './driver.ts';
import { boot, hookFrames, restore, writePad } from './emulator.ts';
import type { GameManager } from './emulator.ts';
import { Memory, RAM, readKart } from './memory.ts';
import type { Kart, Point } from './memory.ts';
import { BASE_INTENT, itemName, perception, TUNING } from './questions.ts';

export class Run implements DojoRun {
  pilot: Pilot = 'script';
  private readonly listeners = new Map<keyof DojoEvents, Set<(value: never) => void>>();
  private readonly mem: Memory;
  private readonly unhook: () => void;
  private running = false;
  private starting: Promise<void> | undefined;
  private snapshot: Uint8Array | undefined;
  private path: Point[] = [];
  private brain: Brain;
  private frame = 0;
  private menuFrames = 0;
  private pad: PadFrame = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
  private kart: Kart | undefined;
  private race: RaceStatus | undefined;
  private lapTimes: number[] = [];
  private startedAt = 0;
  private statsAt = 0;
  private statsFrame = 0;
  private reflexFrames = 0;
  private slowFrames = 0;
  private recoverUntil = 0;
  private lastItemUse = -120;
  private readonly keys = new Set<string>();
  private lastRaceEmit = 0;
  private lastStats: DojoStats = {
    decisionsPerSecond: 0,
    medianLatencyMs: 0,
    inFlight: 0,
    gameFps: 0,
    applied: 0,
    stale: 0,
    failed: 0,
    reflexShare: 0,
    inputTokens: 0,
    estCostUsd: 0,
  };
  readonly gm: GameManager;
  constructor(gm: GameManager) {
    this.gm = gm;
    this.mem = new Memory(gm.Module);
    this.brain = this.makeBrain();
    this.unhook = hookFrames(
      gm,
      () => this.before(),
      () => this.after(),
    );
    window.addEventListener(
      'keydown',
      (event) => {
        if (this.pilot === 'human' && this.running) {
          this.keys.add(event.code);
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
    window.addEventListener(
      'keyup',
      (event) => {
        this.keys.delete(event.code);
        if (this.pilot === 'human') {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener(
      'pagehide',
      () => {
        this.stop();
        this.unhook();
      },
      { once: true },
    );
  }
  on<K extends keyof DojoEvents>(event: K, handler: (payload: DojoEvents[K]) => void): () => void {
    let handlers = this.listeners.get(event);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(event, handlers);
    }
    // SAFETY: each event key owns a set of handlers for exactly DojoEvents[K].
    const fn = handler as (value: never) => void;
    handlers.add(fn);
    return () => handlers.delete(fn);
  }
  private emit<K extends keyof DojoEvents>(event: K, payload: DojoEvents[K]): void {
    // SAFETY: registration and dispatch share the same event key K.
    const value = payload as never;
    for (const handler of this.listeners.get(event) ?? []) {
      try {
        handler(value);
      } catch (error) {
        console.error('[dojo:listener]', error);
      }
    }
  }
  setPilot(pilot: Pilot): void {
    if (!['jev', 'script', 'random', 'human'].includes(pilot)) throw new Error('Unknown pilot');
    this.brain.stop();
    this.pilot = pilot;
    this.keys.clear();
    this.brain = this.makeBrain();
    if (this.running) this.brain.start();
  }
  private makeBrain(): Brain {
    return new Brain(
      this.pilot,
      () => this.frame,
      () => {
        if (this.race?.phase !== 'racing' || !this.kart || !this.path.length) return null;
        return perception(
          this.kart,
          pursue(this.kart, this.path),
          Array.from({ length: 7 }, (_, i) => readKart(this.mem, i + 1)),
        );
      },
      (d) => this.emit('decisionSent', d),
      (d) => this.emit('decision', d),
    );
  }
  start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.startRun().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }
  private async startRun(): Promise<void> {
    this.stop();
    this.frame = 0;
    this.menuFrames = 0;
    this.path = [];
    this.kart = undefined;
    this.race = undefined;
    this.lapTimes = [];
    this.slowFrames = 0;
    this.recoverUntil = 0;
    this.lastItemUse = -120;
    this.lastRaceEmit = 0;
    this.reflexFrames = 0;
    this.statsFrame = 0;
    this.startedAt = performance.now();
    this.statsAt = this.startedAt;
    this.brain = this.makeBrain();
    if (this.snapshot) {
      restore(this.gm, this.snapshot);
      if (this.mem.f32(RAM.courseTimer) !== 0 || readKart(this.mem).lap >= 0)
        throw new Error('Restored state is not the race start');
    }
    this.running = true;
    this.gm.Module.resumeMainLoop();
    this.brain.start();
    const deadline = performance.now() + 90_000;
    while (this.running && !this.readyToDrive()) {
      if (performance.now() > deadline) {
        this.stop();
        throw new Error('Menu autopilot did not reach Luigi Raceway within 90 seconds');
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  private readyToDrive(): boolean {
    return this.race?.phase === 'countdown' || this.race?.phase === 'racing';
  }
  stop(): void {
    this.running = false;
    this.brain.stop();
    this.keys.clear();
    writePad(this.gm.Module, { frame: this.frame, held: {}, stickX: 0, stickY: 0, stickSource: 'script' });
    this.gm.Module.pauseMainLoop();
  }
  private before(): void {
    if (!this.running) return;
    const held: PadFrame['held'] = {};
    let stickX = 0;
    let stickY = 0;
    let source: PadFrame['stickSource'] = 'script';
    const state = this.mem.u32(RAM.gameState);
    const raceState = this.mem.u32(RAM.raceState);
    if (state !== 4 || raceState === 0) {
      // A-only navigation: 1P → GP → 50cc → Mario → Mushroom Cup → Luigi Raceway.
      // No START during boot (that opens the Controller Pak manager).
      this.menuFrames++;
      if (this.menuFrames > 120 && this.menuFrames % 60 < 5) held.A = 'script';
    } else {
      if (!this.path.length) {
        if (this.mem.u16(RAM.course) !== 8) {
          this.stop();
          throw new Error('Menu autopilot selected a course other than Luigi Raceway');
        }
        this.path = this.mem.path();
      }
      const k = readKart(this.mem);
      this.kart = k;
      if (this.pilot === 'human') {
        source = 'human';
        const controls = new Map<string, PadButton>(
          Object.entries({
            KeyC: 'A',
            KeyX: 'B',
            KeyZ: 'Z',
            KeyY: 'R',
            KeyT: 'L',
            Enter: 'START',
            ArrowUp: 'DU',
            ArrowDown: 'DD',
            ArrowLeft: 'DL',
            ArrowRight: 'DR',
            KeyI: 'CU',
            KeyK: 'CD',
            KeyJ: 'CL',
            KeyL: 'CR',
          } satisfies Record<string, PadButton>),
        );
        for (const key of this.keys) {
          const button = controls.get(key);
          if (button) held[button] = 'human';
        }
        stickX = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'));
        stickY = Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS'));
      } else if (raceState >= 3) {
        const intent = this.pilot === 'script' ? BASE_INTENT : this.brain.intent;
        const center = pursue(k, this.path);
        const line =
          intent.line === 'inside_line'
            ? Math.sign(center.turn) * TUNING.lineOffset
            : intent.line === 'outside_line'
              ? -Math.sign(center.turn) * TUNING.lineOffset
              : 0;
        stickX = pursue(k, this.path, line).stick;
        const pilotSource = this.pilot === 'script' ? 'script' : this.pilot;
        held.A = pilotSource;
        if (
          intent.pace === 'lift' &&
          k.speed > TUNING.liftAboveKmh &&
          this.frame % TUNING.paceCycleFrames < TUNING.liftFrames
        )
          delete held.A;
        if (
          intent.pace === 'brake' &&
          k.speed > TUNING.brakeAboveKmh &&
          this.frame % TUNING.paceCycleFrames < TUNING.brakeFrames
        ) {
          delete held.A;
          held.B = pilotSource;
        }
        if (intent.drift && Math.abs(center.turn) > TUNING.driftMinRadians && k.speed > TUNING.driftMinKmh)
          held.R = pilotSource;
        if (intent.item === 'use_now' && k.item && this.frame - this.lastItemUse > TUNING.itemIntervalFrames) {
          held.Z = pilotSource;
          this.lastItemUse = this.frame;
        }
        if (intent.item === 'trail_defensively' && [1, 3, 5, 9].includes(k.item)) held.Z = pilotSource;
        if (k.speed < TUNING.stuckKmh) this.slowFrames++;
        else this.slowFrames = 0;
        if ((this.slowFrames > TUNING.stuckFrames || k.wrongWay) && this.frame >= this.recoverUntil) {
          this.recoverUntil = this.frame + TUNING.recoveryFrames;
          this.slowFrames = 0;
          this.emit('reflex', {
            frame: this.frame,
            name: 'recover',
            detail: k.wrongWay
              ? 'Facing the wrong way: pivot toward the path'
              : 'Stuck: reverse and turn toward the path',
          });
        }
        if (this.frame < this.recoverUntil) {
          source = 'reflex';
          delete held.A;
          delete held.R;
          held.B = 'reflex';
          stickY = -1;
          stickX = -Math.sign(center.error);
        }
      }
    }
    this.pad = { frame: this.frame, held, stickX, stickY, stickSource: source };
    writePad(this.gm.Module, this.pad);
  }
  private after(): void {
    if (!this.running) return;
    this.frame++;
    this.pad.frame = this.frame;
    this.emit('pad', this.pad);
    if (this.pad.stickSource === 'reflex') this.reflexFrames++;
    const now = performance.now();
    const state = this.mem.u32(RAM.gameState);
    const rs = this.mem.u32(RAM.raceState);
    const k = state === 4 && rs > 0 ? readKart(this.mem) : undefined;
    const time = k ? this.mem.f32(RAM.courseTimer) * 1000 : 0;
    const phase: RaceStatus['phase'] = !k
      ? this.menuFrames < 120
        ? 'booting'
        : 'menus'
      : k.lap >= 3
        ? 'finished'
        : rs < 3
          ? 'countdown'
          : 'racing';
    if (k && k.lap > this.lapTimes.length) {
      const crossed = this.mem.f32(RAM.finishTimes) * 1000;
      const duration = crossed - this.lapTimes.reduce((a, b) => a + b, 0);
      if (duration > 0) {
        this.lapTimes.push(duration);
        this.emit('lap', { lap: this.lapTimes.length, timeMs: duration });
      }
    }
    if (phase === 'racing' && this.race?.phase !== 'racing') this.startedAt = now;
    this.race = {
      frame: this.frame,
      phase,
      track: 'Luigi Raceway',
      lap: Math.max(1, Math.min(3, (k?.lap ?? 0) + 1)),
      totalLaps: 3,
      // Finished: the lap shown is the last one, not a fourth starting at zero.
      lapTimeMs:
        phase === 'finished' && this.lapTimes.length
          ? this.lapTimes[this.lapTimes.length - 1]!
          : Math.max(0, time - this.lapTimes.reduce((a, b) => a + b, 0)),
      raceTimeMs: time,
      position: k?.rank ?? 0,
      racers: 8,
      speedKmh: k?.speed ?? 0,
      item: itemName(k?.item ?? 0),
      offRoad: !!k && [7, 8, 11, 13].includes(k.surface),
      wrongWay: k?.wrongWay ?? false,
    };
    if (!this.snapshot && phase === 'countdown' && rs === 2 && k && k.speed < 0.1 && !(k.type & 0x200))
      this.snapshot = this.gm.getState().slice();
    if (now - this.lastRaceEmit >= 80 || phase === 'finished') {
      this.lastRaceEmit = now;
      this.emit('race', this.race);
    }
    if (now - this.statsAt >= 1000 || phase === 'finished') this.updateStats(now);
    if (phase === 'finished') {
      const result = {
        pilot: this.pilot,
        track: 'Luigi Raceway',
        position: this.race.position,
        raceTimeMs: this.lapTimes.reduce((a, b) => a + b, 0),
        lapTimesMs: [...this.lapTimes],
        stats: this.lastStats,
      };
      this.emit('finished', result);
      this.stop();
    }
  }
  private updateStats(now: number): void {
    const b = this.brain;
    this.lastStats = stats(
      b,
      now - this.startedAt,
      this.frame - this.statsFrame,
      now - this.statsAt,
      this.reflexFrames,
    );
    this.emit('stats', this.lastStats);
    this.statsFrame = this.frame;
    this.statsAt = now;
    this.reflexFrames = 0;
  }
}
export async function create(container: HTMLElement, rom: ArrayBuffer): Promise<DojoRun> {
  return new Run(await boot(container, rom));
}
