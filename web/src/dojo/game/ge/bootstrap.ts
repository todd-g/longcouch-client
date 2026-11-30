import { hookFrames, restore } from '../emulator.ts';
import type { GameManager } from '../emulator.ts';
import { boot, loadedCoreIdentity } from '../dkr/emulator.ts';
import { writePort } from '../dkr/controls.ts';
import type { PadFrame } from '../../types.ts';
import { GeMemory, RAM } from './memory.ts';
import { ROM_SHA1, settingsFor, settingsKey, packState, unpackState, mismatch, digest } from './state.ts';
import { charactersFor, orderFor } from './characters.ts';
import type { CharacterOrder } from './characters.ts';
import { DEFAULT_OPENING, START_COUNT, openingKey, sameOpening, startIndexAt } from './openings.ts';
import type { Opening } from './openings.ts';
import type { PadButton } from '../../types.ts';
// cheat.c mBtnCheatExtraMPChars. Unlocks only the frontend selection list.
const UNLOCK_CHARACTERS: readonly (readonly PadButton[])[] = [
  ['L', 'R', 'CL'],
  ['L', 'CU'],
  ['L', 'R', 'DL'],
  ['L', 'DR'],
  ['R', 'DD'],
  ['L', 'R', 'CL'],
  ['L', 'CU'],
  ['L', 'R', 'DR'],
  ['L', 'R', 'CD'],
  ['L', 'DD'],
];
export const neutral = (): PadFrame => ({ frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' });
export class GeRun {
  readonly mem: GeMemory;
  pads = [neutral(), neutral(), neutral(), neutral()];
  frame = 0;
  snapshot: Uint8Array | undefined;
  error: string | undefined;
  onFrame: (() => void) | undefined;
  transitions: { frame: number; menu: number; clock: number }[] = [];
  private navigating = false;
  private disposed = false;
  private readonly unhook: () => void;
  private lastPulse = -100;
  private pulseMenu = -1;
  private pulseButton: 'A' | 'B' | 'START' = 'A';
  private previousMenu = -1;
  private since = performance.now();
  private controlChecked = false;
  private healthChecked = false;
  private charactersChecked = false;
  private characterMenuEntered = false;
  private unlockStep = 0;
  private unlockAt = -100;
  private characterReset = false;
  private characterMenuAt = -1;
  private cold: Uint8Array | undefined;
  private snapshots = new Map<string, Uint8Array>();
  private snapshotStarts = new Map<string, readonly number[]>();
  /** The menu route's target; null takes whatever opening the RNG gives. */
  private target: Opening | null = null;
  /** Frames waited on the final settings screen before START; each value is one RNG draw history. */
  private hold = 0;
  private holdFrom = -1;
  private wantPreStart = false;
  private preStart: Uint8Array | undefined;
  private retry = false;
  /** Menu-route attempts (one stage load each) since the last pre-START snapshot. */
  attempts = 0;
  /** Opening tried for each hold value, for the state builder's report. */
  readonly holds: { hold: number; opening: string | null }[] = [];
  opening: Opening;
  /** Optional private-store reader for an opening that is not cached yet. */
  stateSource: ((opening: Opening) => Promise<Uint8Array | null>) | undefined;
  constructor(
    readonly gm: GameManager,
    readonly initialOpening: Opening = DEFAULT_OPENING,
    private readonly nativeFramesOnly = false,
  ) {
    this.opening = initialOpening;
    this.mem = new GeMemory(gm.Module);
    this.unhook = hookFrames(
      gm,
      () => this.before(),
      () => this.after(),
    );
    if (nativeFramesOnly) return; // The room uses the native rAF loop at normal speed.
    // Fast-forward uses Emscripten's message scheduler rather than rAF.
    // Observe that exact callback through the same pad/frame boundary.
    window.addEventListener = new Proxy(window.addEventListener, {
      apply: (target, receiver, args) => {
        const [type, callback, ...options] = args;
        if (
          type !== 'message' ||
          typeof callback !== 'function' ||
          callback.name !== 'MainLoop_setImmediate_messageHandler'
        )
          return target.call(receiver, type, callback, options[0]);
        return target.call(
          receiver,
          type,
          (event: Event) => {
            if (!(event instanceof MessageEvent)) {
              callback(event);
              return;
            }
            if (event.data !== 'setimmediate' && event.data?.target !== 'setimmediate') {
              callback(event);
              return;
            }
            const previous = gm.Module._get_current_frame_count();
            this.before();
            callback(event);
            if (gm.Module._get_current_frame_count() !== previous) this.after();
          },
          options[0],
        );
      },
    });
  }
  pause() {
    this.gm.Module.pauseMainLoop();
  }
  resume() {
    this.gm.Module.resumeMainLoop();
  }
  dispose(): void {
    this.disposed = true;
    this.onFrame = undefined;
    this.unhook();
    this.cold = this.snapshot = this.preStart = undefined;
    this.snapshots.clear();
    this.snapshotStarts.clear();
  }
  restoreCold(): void {
    if (this.cold) restore(this.gm, this.cold);
  }
  private before() {
    if (this.disposed || (this.nativeFramesOnly && !this.navigating)) return;
    try {
      if (this.navigating) this.navigate();
      this.pads.forEach((p, i) => writePort(this.gm.Module, i, p));
    } catch (e) {
      this.error = String(e);
      this.pause();
    }
  }
  get order(): CharacterOrder {
    return this.opening.order;
  }
  get playerCount(): number {
    return charactersFor(this.order).length;
  }
  /** Start pad of each active port, valid on a match's first frame. */
  observedStarts(): number[] | null {
    const ps = this.mem.players(this.playerCount);
    if (ps.length !== this.playerCount) return null;
    const starts = ps.map((p) => startIndexAt(p));
    return starts.every((n) => n >= 0) && new Set(starts).size === this.playerCount ? starts : null;
  }
  private after() {
    if (this.disposed) return;
    try {
      this.frame++;
      if (!this.navigating) {
        this.onFrame?.();
        return;
      }
      if (this.wantPreStart) {
        this.wantPreStart = false;
        this.preStart = this.gm.getState().slice();
      }
      const g = this.mem.gates();
      if (g.menu !== this.previousMenu) {
        this.pulseMenu = -1;
        this.previousMenu = g.menu;
        this.transitions.push({ frame: this.frame, menu: g.menu, clock: g.clock });
        console.log('[ge:gate]', JSON.stringify(g));
      }
      if (
        this.mem.settingsValid(this.order) &&
        g.locked === 0 &&
        g.clock >= 2 &&
        this.mem.players(this.playerCount).every((p) => !p.dead && p.health === 1 && p.weapon >= 1)
      ) {
        this.pads = [neutral(), neutral(), neutral(), neutral()];
        const starts = this.observedStarts(),
          landed = starts ? { order: this.order, start: starts[0]! } : null;
        const snapshot = this.gm.getState().slice();
        if (landed && starts) {
          this.snapshots.set(openingKey(landed), snapshot);
          this.snapshotStarts.set(openingKey(landed), starts);
        }
        this.holds.push({ hold: this.hold, opening: landed ? openingKey(landed) : null });
        console.log('[ge:opening]', JSON.stringify({ hold: this.hold, starts, target: this.target }));
        this.navigating = false;
        this.pause();
        if (this.target && (!landed || !sameOpening(landed, this.target))) this.retry = true;
        else {
          if (landed) this.opening = landed;
          this.snapshot = snapshot;
        }
      }
    } catch (e) {
      this.error = String(e);
      this.pause();
    }
  }
  private navigate() {
    const m = this.mem,
      g = m.gates();
    if (performance.now() - this.since > 150000) throw Error(`GoldenEye menu timeout ${JSON.stringify(g)}`);
    this.pads = [neutral(), neutral(), neutral(), neutral()];
    const p = this.pads[0]!;
    if (g.menu === this.pulseMenu && this.frame - this.lastPulse < 4) {
      p.held[this.pulseButton] = 'script';
      return;
    }
    const pulse = (button: 'A' | 'B' | 'START' = 'A') => {
      if (this.frame - this.lastPulse >= 22) {
        p.held[button] = 'script';
        this.pulseMenu = g.menu;
        this.pulseButton = button;
        this.lastPulse = this.frame;
      }
    };
    const point = (x: number, y: number) => {
      p.stickX = Math.abs(x - g.x) > 4 ? Math.sign(x - g.x) * Math.min(1, Math.abs(x - g.x) / 22) : 0;
      p.stickY = Math.abs(y - g.y) > 4 ? -Math.sign(y - g.y) * Math.min(1, Math.abs(y - g.y) / 22) : 0;
      return !p.stickX && !p.stickY;
    };
    if (g.menu < 5) pulse('START');
    else if (g.menu === 5) {
      if (point(150, 150)) pulse();
    } else if (g.menu === 6) {
      if (point(160, 255)) pulse();
    } else if (g.menu === 14) {
      if (this.characterMenuEntered && charactersFor(this.order).every((id, i) => m.s32(0x8002b524 + i * 4) === id))
        this.charactersChecked = true;
      const y =
        g.count !== this.playerCount
          ? 128
          : g.scenario !== 0
            ? 148
            : g.map !== 1
              ? 168
              : g.length !== 2
                ? 188
                : g.weapons !== 3
                  ? 208
                  : !this.charactersChecked
                    ? 228
                    : !this.healthChecked
                      ? 248
                      : !this.controlChecked
                        ? 268
                        : g.aim !== 1
                          ? 288
                          : 0;
      if (y) {
        if (point(180, y)) pulse();
        this.holdFrom = -1;
      } else {
        if (this.holdFrom < 0) {
          this.holdFrom = this.frame;
          if (this.target && !this.preStart) this.wantPreStart = true;
        }
        if (this.frame - this.holdFrom >= this.hold && !this.wantPreStart) pulse('START');
      }
    } else if (g.menu === 15) {
      this.characterMenuEntered = true;
      if (this.characterMenuAt < 0) this.characterMenuAt = this.frame;
      if (this.frame - this.characterMenuAt < 90) return;
      if (charactersFor(this.order).some((id) => id >= g.charactersAvailable)) {
        const elapsed = this.frame - this.unlockAt;
        if (this.unlockStep > 0 && elapsed < 6) {
          for (const button of UNLOCK_CHARACTERS[this.unlockStep - 1]!) p.held[button] = 'script';
          return;
        }
        if (this.unlockStep < UNLOCK_CHARACTERS.length && elapsed >= 32) {
          for (const button of UNLOCK_CHARACTERS[this.unlockStep]!) p.held[button] = 'script';
          this.unlockStep++;
          this.unlockAt = this.frame;
        }
        if (this.unlockStep === UNLOCK_CHARACTERS.length && elapsed > 120) {
          const player = m.ptr(0x80079ee0);
          throw Error(
            `Character-list unlock did not confirm: ${JSON.stringify({ available: m.s32(0x8002b194), player, count: player ? m.u8(player + 0x12b5) : null, history: player ? Array.from({ length: 20 }, (_, i) => m.u16(player + 0x128c + i * 2)) : [] })}`,
          );
        }
        return;
      }
      if (this.frame - this.lastPulse < 12) return;
      const cursors = charactersFor(this.order).map((_, i) => m.s32(0x80069710 + i * 4));
      if (!this.characterReset) {
        if (cursors.every((c) => c === 0)) this.characterReset = true;
        else {
          cursors.forEach((c, i) => {
            if (c > 0) this.pads[i]!.held.CL = 'script';
          });
          this.lastPulse = this.frame;
          return;
        }
      }
      charactersFor(this.order).forEach((id, i) => {
        if (m.s32(0x80069740 + i * 4)) return;
        this.pads[i]!.held[cursors[i] === id ? 'A' : cursors[i]! < id ? 'CR' : 'CL'] = 'script';
      });
      this.lastPulse = this.frame;
    } else if (g.menu === 16) {
      if (this.frame - this.lastPulse < 22) return;
      for (let i = 0; i < this.playerCount; i++) {
        const value = m.s32(0x800697a8 + i * 4);
        this.pads[i]!.held[value === 5 ? 'A' : value > 5 ? 'CL' : 'CR'] = 'script';
      }
      this.healthChecked = charactersFor(this.order).every((_, i) => m.s32(0x800697a8 + i * 4) === 5);
      this.lastPulse = this.frame;
    } else if (g.menu === 17) {
      if (this.frame - this.lastPulse < 22) return;
      for (let i = 0; i < this.playerCount; i++) {
        const pad = this.pads[i]!;
        if (m.s32(0x800697b8 + i * 4) !== 0) pad.held.CL = 'script';
        else pad.held.A = 'script';
      }
      this.controlChecked = charactersFor(this.order).every((_, i) => m.s32(0x800697b8 + i * 4) === 0);
      this.lastPulse = this.frame;
    } else if (g.menu === 18) {
      if (point(160, 130)) pulse();
    } else if (g.menu === 19) {
      if (point(120, 125)) pulse();
    }
  }
  async menus() {
    this.navigating = true;
    this.since = performance.now();
    this.resume();
    while (!this.snapshot) {
      if (this.disposed) throw new DOMException('GoldenEye setup stopped', 'AbortError');
      if (this.error) throw Error(this.error);
      if (this.retry) {
        this.retry = false;
        // A different START frame is a different RNG history; try the next one.
        if (!this.preStart || ++this.attempts > 12 * START_COUNT)
          throw Error(`GoldenEye opening ${this.target ? openingKey(this.target) : ''} not reached`);
        const cached = this.target && this.snapshots.get(openingKey(this.target));
        if (cached) {
          this.snapshot = cached;
          break;
        }
        restore(this.gm, this.preStart);
        this.hold++;
        this.holdFrom = -1;
        this.lastPulse = -100;
        this.pulseMenu = -1;
        this.since = performance.now();
        this.navigating = true;
        this.resume();
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (this.target) this.opening = this.target;
  }
  rememberCold() {
    this.cold = this.gm.getState().slice();
  }
  async cacheState(bytes: Uint8Array): Promise<Opening> {
    const decoded = unpackState(bytes),
      opening = {
        order: orderFor(decoded.metadata.settings.characters),
        start: decoded.metadata.settings.starts[0]!,
      };
    const reason = mismatch(decoded.metadata, loadedCoreIdentity(this.gm));
    if (reason || (await digest(decoded.state)) !== decoded.metadata.stateSha256)
      throw Error(reason ?? 'State checksum differs');
    this.snapshots.set(openingKey(opening), decoded.state);
    this.snapshotStarts.set(openingKey(opening), decoded.metadata.settings.starts);
    return opening;
  }
  has(opening: Opening) {
    return this.snapshots.has(openingKey(opening));
  }
  /** Drop a cached opening that failed to restore, so the next attempt rebuilds it. */
  forget(opening: Opening) {
    this.snapshots.delete(openingKey(opening));
    this.snapshotStarts.delete(openingKey(opening));
  }
  /** Restore an opening: cached, then the private store, then the menu route. A cached
   * or fetched state that does not restore to its own pads is discarded for the menus. */
  async ensureOpening(opening: Opening, menusOnly = false): Promise<void> {
    if (!menusOnly && !this.has(opening) && this.stateSource) {
      try {
        const bytes = await this.stateSource(opening);
        if (bytes && !sameOpening(await this.cacheState(bytes), opening)) throw Error('State opening differs');
      } catch (e) {
        this.snapshots.delete(openingKey(opening));
        console.log('[ge:state-fallback]', String(e));
      }
    }
    if (!this.has(opening)) {
      if (!this.cold) throw Error('No cold menu snapshot');
      this.pause();
      restore(this.gm, this.cold);
      this.snapshot = undefined;
      this.opening = opening;
      this.target = opening;
      this.preStart = undefined;
      this.hold = this.attempts = 0;
      this.holdFrom = -1;
      this.wantPreStart = this.retry = false;
      this.error = undefined;
      this.lastPulse = -100;
      this.pulseMenu = -1;
      this.previousMenu = -1;
      this.controlChecked =
        this.healthChecked =
        this.charactersChecked =
        this.characterMenuEntered =
        this.characterReset =
          false;
      this.unlockStep = 0;
      this.unlockAt = -100;
      this.characterMenuAt = -1;
      await this.menus();
    }
    this.opening = opening;
    this.snapshot = this.snapshots.get(openingKey(opening));
    try {
      this.restart();
    } catch (e) {
      if (menusOnly) throw e;
      console.log('[ge:state-fallback]', String(e));
      this.forget(opening);
      this.snapshot = undefined;
      await this.ensureOpening(opening, true);
    }
  }
  /** Every opening the menu route has landed on so far (the builder keeps them all). */
  cachedOpenings(): string[] {
    return [...this.snapshots.keys()];
  }
  restart() {
    if (!this.snapshot) throw Error('No GoldenEye match snapshot');
    this.pause();
    this.pads = [neutral(), neutral(), neutral(), neutral()];
    restore(this.gm, this.snapshot);
    const starts = this.observedStarts();
    const expected = this.snapshotStarts.get(openingKey(this.opening));
    if (
      !this.mem.settingsValid(this.order) ||
      this.mem.gates().over ||
      starts?.[0] !== this.opening.start ||
      (expected && !expected.every((pad, slot) => pad === starts[slot]))
    )
      throw Error('GoldenEye restart settings differ');
  }
  async envelope() {
    if (!this.snapshot) throw Error('No GoldenEye match snapshot');
    this.restart();
    const starts = this.observedStarts();
    if (!starts) throw Error('Players are not on Temple start pads');
    return packState(
      {
        format: 'dojo-goldeneye-match',
        version: 1,
        romSha1: ROM_SHA1,
        core: loadedCoreIdentity(this.gm),
        slots: this.playerCount,
        settings: settingsFor(this.order, starts),
        settingsKey: settingsKey(this.order, starts[0]!),
        stateBytes: this.snapshot.length,
        stateSha256: await digest(this.snapshot),
      },
      this.snapshot,
    );
  }
}
export interface TempleMatchOptions {
  gameManager: GameManager;
  players: 2 | 3 | 4;
  signal?: AbortSignal | undefined;
}

/** Run the native menus on a fresh, free-running core. Return it paused at the opening. */
export async function startTempleMatch({ gameManager, players, signal }: TempleMatchOptions) {
  signal?.throwIfAborted();
  if (players !== 2 && players !== 3 && players !== 4) throw Error('Temple needs two to four players');
  const core = gameManager.Module;
  if (typeof core._kn_get_rdram_ptr !== 'function' || typeof core._kn_load_state_immediate !== 'function')
    throw Error('Play vs bots needs the patched N64 core');
  const order = players === 2 ? 'temple-duel' : players === 3 ? 'temple-trio' : 'temple-ffa';
  const run = new GeRun(gameManager, { order, start: 0 }, true);
  const abort = () => {
    run.pause();
    run.dispose();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    core._kn_set_controller_present_mask?.((1 << players) - 1);
    run.resume();
    const deadline = performance.now() + 15_000;
    while (run.frame < 2 || run.mem.s32(RAM.menu) < 1) {
      signal?.throwIfAborted();
      if (run.error || performance.now() > deadline) throw Error(run.error ?? 'GoldenEye core did not initialize');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    run.pause();
    run.rememberCold();
    // Let GoldenEye assign the first set of pads. A room has no opening rotation.
    await run.menus();
    signal?.throwIfAborted();
    if (!run.has(run.opening)) throw Error('GoldenEye opening did not initialize all seats');
    for (let slot = 0; slot < players; slot++) writePort(core, slot, neutral());
    return { memory: run.mem, opening: run.opening };
  } catch (error) {
    try {
      if (!signal?.aborted) run.restoreCold();
    } finally {
      core._kn_set_controller_present_mask?.(0x0f);
      if (!signal?.aborted) run.resume();
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    run.dispose();
  }
}

export async function create(container: HTMLElement, rom: ArrayBuffer, bytes?: Uint8Array, requested?: Opening) {
  let opening = requested ?? DEFAULT_OPENING;
  if (!requested && bytes) {
    try {
      const settings = unpackState(bytes).metadata.settings;
      opening = { order: orderFor(settings.characters), start: settings.starts[0]! };
    } catch {
      /* invalid states use the default menu route below */
    }
  }
  const gm = await boot(container, rom, { sha1: ROM_SHA1, name: 'GoldenEye 007 (USA)', id: 6407 });
  const run = new GeRun(gm, opening),
    deadline = performance.now() + 15000;
  while (run.mem.s32(RAM.menu) < 1 || run.frame < 2) {
    if (performance.now() > deadline) throw Error('GoldenEye core did not initialize');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  run.pause();
  run.rememberCold();
  let fallback: string | null = null;
  if (bytes) {
    const cold = gm.getState().slice();
    try {
      if (!sameOpening(await run.cacheState(bytes), opening)) throw Error('State opening differs');
      await run.ensureOpening(opening);
      return { run, source: 'state' as const, fallback };
    } catch (e) {
      fallback = String(e);
      restore(gm, cold);
      run.forget(opening);
      run.snapshot = undefined;
    }
  }
  await run.ensureOpening(opening);
  return { run, source: 'menus' as const, fallback };
}
