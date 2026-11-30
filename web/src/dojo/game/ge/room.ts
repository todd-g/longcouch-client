import { writePort } from '../dkr/controls.ts';
import { hookFrames, type GameManager } from '../emulator.ts';
import { createGeBot, readGeArena } from './bot.ts';
import { neutral, startTempleMatch } from './bootstrap.ts';
import { scoreMatrix } from './memory.ts';
import { SKILL_LEVELS, type SkillLevel } from './reflexes.ts';
import { supportsLocalGoldenEye, writeGoldenEyeBotPads } from './seats.ts';

interface RoomScores {
  scores: (ReturnType<typeof scoreMatrix>[number] & { slot: number })[];
  setup: { port: number; pilot: 'human' | 'script'; level?: SkillLevel }[];
}

export interface GoldenEyeRoomOptions {
  /** The already-booted, free-running solo emulator. */
  gameManager: GameManager;
  /** Provenance and canonical hash of the ROM actually booted by the room. */
  romSource: string | null;
  romHash: string | null;
  levels: readonly SkillLevel[];
  /** Write the current site-mapped gamepad/keyboard input to port 1. */
  writePort1(): void;
  signal?: AbortSignal;
  onFinished?(result: RoomScores): void;
  onError?(error: Error): void;
}

const active = new WeakSet<GameManager>();

async function start(options: GoldenEyeRoomOptions): Promise<{ stop(): void }> {
  if (!supportsLocalGoldenEye(options.romSource, options.romHash))
    throw Error('Play vs bots needs a locally loaded GoldenEye 007 (USA) ROM');
  const { gameManager, signal } = options;
  signal?.throwIfAborted();
  if (active.has(gameManager)) throw Error('GoldenEye bots already own this emulator');
  const players = options.levels.length + 1;
  if (players !== 2 && players !== 3 && players !== 4) throw Error('Play vs bots needs one to three bots');
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const bots = options.levels.map((level, i) => createGeBot({ slot: i + 1, level, seed }));
  const setup: RoomScores['setup'] = [
    { port: 1, pilot: 'human' },
    ...options.levels.map((level, i) => ({ port: i + 2, pilot: 'script' as const, level })),
  ];
  const core = gameManager.Module;
  let stopped = false;
  let prepared = false;
  let detach: (() => void) | undefined;
  const write = (slot: number, pad: ReturnType<typeof neutral>) => writePort(core, slot, pad);
  function stop(): void {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort', stop);
    window.removeEventListener('pagehide', stop);
    active.delete(gameManager);
    if (!detach) return;
    core.pauseMainLoop();
    detach();
    for (const { slot } of bots) write(slot, neutral());
    core._kn_set_controller_present_mask?.(0x0f);
  }
  function fail(error: Error): void {
    stop();
    options.onError?.(error);
  }

  active.add(gameManager);
  try {
    const { memory } = await startTempleMatch({ gameManager, players, signal });
    prepared = true;
    signal?.throwIfAborted();
    const arena = readGeArena(memory, players);
    const respawnPad = memory.respawnPad.bind(memory);
    let frame = 0;
    let pads = bots.map(neutral);
    detach = hookFrames(
      gameManager,
      () => {
        if (stopped) return;
        try {
          options.writePort1();
          writeGoldenEyeBotPads(pads, write);
        } catch (error) {
          fail(error instanceof Error ? error : Error(String(error)));
        }
      },
      () => {
        if (stopped) return;
        try {
          const { clock: tick, over } = memory.gates();
          if (over) {
            const scores = scoreMatrix(memory.matrix(players)).map((score, slot) => ({ slot, ...score }));
            stop();
            options.onFinished?.({ scores, setup });
            return;
          }
          const currentPlayers = memory.players(players);
          const input = { arena, players: currentPlayers, props: memory.props(), tick, frame: ++frame, respawnPad };
          pads = bots.map((bot) => {
            const pad = bot.step(input);
            const player = currentPlayers.find((p) => p.slot === bot.slot);
            if (player && bot.aimOverride) memory.snapView(player, bot.aimOverride);
            return pad;
          });
        } catch (error) {
          fail(error instanceof Error ? error : Error(String(error)));
        }
      },
    );
    signal?.addEventListener('abort', stop, { once: true });
    window.addEventListener('pagehide', stop, { once: true });
    core.resumeMainLoop();
    return { stop };
  } catch (error) {
    if (prepared && !detach) {
      core._kn_set_controller_present_mask?.(0x0f);
      if (!signal?.aborted) core.resumeMainLoop();
    }
    stop();
    throw error;
  }
}

export const goldenEyeRoomBots = {
  levels: SKILL_LEVELS,
  supports: supportsLocalGoldenEye,
  start,
  createGeBot,
  startTempleMatch,
  readGeArena,
  hookFrames,
  writePort,
};
