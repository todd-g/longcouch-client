import { hookFrames, restore } from '../emulator.ts';
import type { GameManager } from '../emulator.ts';
import type { PadFrame } from '../../types.ts';
import { boot, loadedCoreIdentity } from './emulator.ts';
import { DkrMemory, RAM } from './memory.ts';
import { coreIdentity, digest, mismatch, packState, ROM_SHA1, unpackState } from './state.ts';
import { writePort } from './controls.ts';
import { GAME_MODE, ICICLE_TILE, IcicleMenuTile, MENU, menuInput, menuPad, NEUTRAL, readMenu } from './menus.ts';

export const neutral = (): PadFrame => ({ ...NEUTRAL, held: {} });
export type BootTransition = ReturnType<DkrMemory['gates']> & { frame: number; ms: number };
export interface UnlockWrite {
  frame: number;
  address: number;
  before: number;
  after: number;
  reason: string;
}
export class DkrRun {
  readonly mem: DkrMemory;
  frame = 0;
  pad = neutral();
  portPads = [neutral(), neutral(), neutral()];
  private menuPort = 0;
  snapshot: Uint8Array | undefined;
  readonly transitions: BootTransition[] = [];
  readonly writes: UnlockWrite[] = [];
  bootMs = 0;
  private navigating = true;
  private lastPulse = -60;
  private readonly tile = new IcicleMenuTile();
  private lastGate = '';
  private readonly started = performance.now();
  onFrame: (() => void) | undefined;
  error: string | undefined;
  constructor(
    readonly gm: GameManager,
    navigating = true,
    readonly slots = 1,
    private readonly characters?: readonly number[],
  ) {
    if (!Number.isInteger(slots) || slots < 1 || slots > 4) throw new Error('DKR slots must be 1..4');
    this.navigating = navigating;
    this.mem = new DkrMemory(gm.Module);
    gm.Module._kn_set_controller_present_mask?.((1 << slots) - 1);
    hookFrames(
      gm,
      () => this.before(),
      () => this.after(),
    );
  }
  private before(): void {
    try {
      if (this.navigating) this.pad = this.navigate();
      for (let port = 0; port < 4; port++) {
        const input = this.navigating
          ? port === this.menuPort
            ? this.pad
            : neutral()
          : port === 0
            ? this.pad
            : this.portPads[port - 1]!;
        writePort(this.gm.Module, port, input);
      }
    } catch (error) {
      this.fail(String(error));
    }
  }
  private fail(error: string): void {
    this.error = error;
    this.tile.clear(this.mem);
    this.pause();
  }
  private after(): void {
    try {
      this.frame++;
      if (this.navigating) {
        const gates = this.mem.gates();
        const key = JSON.stringify([
          gates.menu,
          gates.stage,
          gates.index,
          gates.trackType,
          gates.gridX,
          gates.gridY,
          gates.map,
        ]);
        if (key !== this.lastGate) {
          this.lastGate = key;
          this.transitions.push({ frame: this.frame, ms: performance.now() - this.started, ...gates });
          console.log('[dkr:gate]', JSON.stringify(this.transitions.at(-1)));
        }
        if (gates.menu === 15 && gates.trackType === 2 && gates.map === 27 && gates.countdown > 0) {
          const racers = this.mem.racers();
          if (
            racers.length === 4 &&
            racers.filter((r) => r.playerIndex >= 0).length === this.slots &&
            racers.filter((r) => r.playerIndex === -1).length === 4 - this.slots &&
            racers.every((r) => r.health === 8) &&
            this.mem.graph().nodes.length === 39
          ) {
            this.tile.clear(this.mem);
            this.snapshot = this.gm.getState().slice();
            this.bootMs = performance.now() - this.started;
            this.navigating = false;
            this.pad = neutral();
            this.pause();
          }
        }
      } else this.onFrame?.();
    } catch (error) {
      this.fail(String(error));
    }
  }
  private navigate(): PadFrame {
    const g = readMenu(this.mem, this.slots);
    if (this.tile.update(this.mem, this.mem.s32(GAME_MODE) === 1 && g.menu === MENU.tracks)) {
      this.writes.push({
        frame: this.frame,
        address: ICICLE_TILE,
        before: -1,
        after: 27,
        reason: 'Icicle Pyramid menu tile',
      });
    }
    if (performance.now() - this.started > 120_000) throw new Error(`Bootstrap timeout: ${JSON.stringify(g)}`);
    if (this.frame - this.lastPulse < 4) return this.pad;
    if (this.frame - this.lastPulse < 24) return neutral();
    const input = menuInput(g, this.characters);
    if (!input) return neutral();
    this.lastPulse = this.frame;
    this.menuPort = input.port;
    return menuPad(input.action);
  }
  async ready(): Promise<void> {
    while (!this.snapshot) {
      if (this.error) throw new Error(this.error);
      if (performance.now() - this.started > 125_000) {
        this.gm.Module.pauseMainLoop();
        throw new Error(`No countdown: ${JSON.stringify(this.mem.gates())}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  restart(): number {
    if (!this.snapshot) throw new Error('No countdown snapshot');
    this.gm.Module.pauseMainLoop();
    this.pad = neutral();
    this.portPads = [neutral(), neutral(), neutral()];
    for (let port = 0; port < 4; port++) writePort(this.gm.Module, port, neutral());
    const at = performance.now();
    restore(this.gm, this.snapshot);
    if (
      this.mem.s32(RAM.map) !== 27 ||
      this.mem.s32(RAM.countdown) <= 0 ||
      this.mem.racers().some((r) => r.health !== 8)
    )
      throw new Error('Restart validation failed');
    return performance.now() - at;
  }
  resume(): void {
    this.gm.Module.resumeMainLoop();
  }
  pause(): void {
    this.gm.Module.pauseMainLoop();
  }
  async continueBoot(): Promise<void> {
    this.navigating = true;
    this.resume();
    await this.ready();
  }
}
export async function create(
  container: HTMLElement,
  rom: ArrayBuffer,
  slots = 1,
  characters?: readonly number[],
): Promise<DkrRun> {
  return new DkrRun(await boot(container, rom), true, slots, characters);
}
export async function reachCountdownByMenus(run: DkrRun): Promise<Uint8Array> {
  await run.ready();
  const state = run.snapshot!;
  return packState(
    {
      format: 'dojo-dkr-countdown',
      version: 1,
      romSha1: ROM_SHA1,
      core: loadedCoreIdentity(run.gm),
      slots: run.slots,
      stateBytes: state.length,
      stateSha256: await digest(state),
    },
    state,
  );
}
export async function bootFromState(
  container: HTMLElement,
  rom: ArrayBuffer,
  bytes: Uint8Array,
  slots = 1,
  characters?: readonly number[],
) {
  const started = performance.now();
  let decoded: ReturnType<typeof unpackState> | undefined;
  let fallback: string | null = null;
  try {
    decoded = unpackState(bytes);
    fallback = mismatch(decoded.metadata, await coreIdentity());
    if (!fallback && decoded.metadata.slots !== slots) fallback = 'Human slot count differs';
    if (!fallback && (await digest(decoded.state)) !== decoded.metadata.stateSha256)
      fallback = 'State checksum differs';
  } catch (error) {
    fallback = String(error);
  }
  const gm = await boot(container, rom);
  if (!fallback && decoded) fallback = mismatch(decoded.metadata, loadedCoreIdentity(gm));
  const run = new DkrRun(gm, false, slots, characters);
  const deadline = performance.now() + 15000;
  // EJS emits start before the libretro core has run its first frame. Saving or
  // restoring there is too early. Wait for the ROM's initialized boot map.
  while (run.mem.s32(RAM.map) !== 39 || !run.mem.pointer(RAM.settings)) {
    if (performance.now() > deadline) throw new Error('Core did not initialize the DKR boot map');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  gm.Module.pauseMainLoop();
  if (!fallback && decoded) {
    const cold = gm.getState().slice();
    try {
      run.snapshot = decoded.state;
      run.restart();
      const g = run.mem.gates(),
        racers = run.mem.racers();
      if (
        g.result !== 0 ||
        racers.length !== 4 ||
        racers.filter((r) => r.playerIndex >= 0).length !== slots ||
        run.mem.graph().nodes.length !== 39
      )
        throw new Error('State is not initialized Icicle Pyramid countdown');
      if (
        characters &&
        racers.some(
          (r) =>
            r.playerIndex >= 0 && run.mem.s8(r.racer + 3) !== characters[run.mem.u8(RAM.playerIds + r.playerIndex)],
        )
      )
        throw new Error('Countdown character lineup differs');
      return { run, source: 'state' as const, elapsedMs: performance.now() - started, fallback: null };
    } catch (error) {
      restore(gm, cold);
      run.snapshot = undefined;
      fallback = String(error);
    }
  }
  // Reuse the fresh core after rejecting a file, without writing any game progress here.
  await run.continueBoot();
  return { run, source: 'menus' as const, elapsedMs: performance.now() - started, fallback };
}
