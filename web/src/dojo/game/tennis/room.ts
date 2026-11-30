import type { Level } from '../../../couchbots/levels.ts';
import type { PadButton, PadFrame } from '../../types.ts';
import { writePort } from '../dkr/controls.ts';
import { hookFrames, type GameManager } from '../emulator.ts';
import { Memory } from '../memory.ts';
import { createTennisBot } from './bot.ts';
import { readTennisMatch } from './memory.ts';
import { TENNIS_MENU, tennisMenuInput } from './menus.ts';
import { tennisRoundResult, tennisRoundSetup, type TennisRoundSetup } from './result.ts';

export interface TennisRoomOptions {
  gameManager: GameManager;
  levels: readonly Level[];
  signal: AbortSignal;
  writePort1(): void;
  onError?(error: Error): void;
  /** The first serve is ready, once per match. */
  onRound?(): void;
  onResult?(result: ReturnType<typeof tennisRoundResult>): void;
}

const active = new WeakSet<GameManager>();
const neutral: PadFrame = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };

function pad(button?: PadButton, stickX = 0, stickY = 0): PadFrame {
  return { ...neutral, held: button ? { [button]: 'script' } : {}, stickX, stickY };
}

function menuPulse(button: PadButton | undefined, frame: number): PadFrame {
  return button && frame % 24 < 4 ? pad(button) : neutral;
}

export async function startTennisRoom(
  options: TennisRoomOptions,
): Promise<{ stop(): void; setLevels(levels: readonly Level[]): void }> {
  const { gameManager, signal, writePort1, onError, onRound, onResult } = options;
  signal.throwIfAborted();
  if (active.has(gameManager)) throw Error('Mario Tennis CouchBot already owns this emulator.');
  if (options.levels.length !== 1) throw Error('Mario Tennis singles needs one CouchBot.');
  const core = gameManager.Module;
  const memory = new Memory(core);
  let nextLevel = options.levels[0]!;
  let bot = createTennisBot(nextLevel, 1);
  let setup: TennisRoundSetup | null = null;
  let frame = 0;
  let started = false;
  let finished = false;
  let ownsHost = false;
  let stopped = false;
  let detach: (() => void) | undefined;
  let roundNotice: ReturnType<typeof setTimeout> | undefined;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    active.delete(gameManager);
    signal.removeEventListener('abort', stop);
    window.removeEventListener('pagehide', stop);
    clearTimeout(roundNotice);
    detach?.();
    if (ownsHost) writePort(core, 0, neutral);
    writePort(core, 1, neutral);
    core._kn_set_controller_present_mask?.(0x0f);
  }

  function drive(): void {
    if (stopped) return; // A requestAnimationFrame can already be queued when stop detaches.
    const match = readTennisMatch(memory);
    const roomMatch =
      match?.court === 0 &&
      match.sets === 1 &&
      match.gamesPerSet === 2 &&
      match.players[0].port === 0 &&
      match.players[1].port === 1;
    if (!roomMatch) {
      started = false;
      finished = false;
      setup = null;
      const { host, bot } = tennisMenuInput(memory);
      ownsHost = host !== undefined;
      if (ownsHost) writePort(core, 0, menuPulse(host, frame));
      else writePort1();
      writePort(core, 1, menuPulse(bot, frame));
      return;
    }

    const { ball, players, server, setsWon } = match;
    const serverReady = server !== null && players[server].pose === 2 && ball.phase === 'ready';
    if (setsWon.some(Boolean)) {
      if (started && !finished && setup && onResult) {
        const result = tennisRoundResult(match, setup);
        queueMicrotask(() => {
          if (!stopped) onResult(result);
        });
      }
      finished = true;
    } else if (serverReady && (!started || finished)) {
      started = true;
      finished = false;
      bot = createTennisBot(nextLevel, 1);
      setup = tennisRoundSetup(match, [null, nextLevel]);
      if (onRound)
        roundNotice = setTimeout(() => {
          if (!stopped) onRound();
        });
    }

    // The pre-match VS card waits for A. During a round, P1 is the host's.
    const vsCard = !started && !finished && memory.u32(TENNIS_MENU.presentation) === 5;
    ownsHost = vsCard;
    if (vsCard) writePort(core, 0, menuPulse('A', frame));
    else writePort1();

    writePort(core, 1, started && !finished ? bot.step(match, frame) : neutral);
  }

  active.add(gameManager);
  try {
    core._kn_set_controller_present_mask?.(3);
    detach = hookFrames(
      gameManager,
      () => {
        try {
          drive();
        } catch (error) {
          stop();
          onError?.(error instanceof Error ? error : Error(String(error)));
        }
      },
      () => frame++,
    );
    signal.addEventListener('abort', stop, { once: true });
    window.addEventListener('pagehide', stop, { once: true });
    core.resumeMainLoop();
    return {
      stop,
      setLevels(next) {
        if (next.length === 1) nextLevel = next[0]!;
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
