import type { Level } from '../../../couchbots/levels.ts';
import type { PadFrame } from '../../types.ts';
import { DKR_V77_SIGNATURE } from '../../../results/games/dkr.ts';
import { hookFrames, type GameManager } from '../emulator.ts';
import { writePort } from './controls.ts';
import { BattleDriver } from './driver.ts';
import { recordDkrRound, recordDkrResult, type DkrRound, type DkrBattleResult } from './battle-record.ts';
import { DkrMemory, RAM, type Graph } from './memory.ts';
import {
  GAME_MODE,
  battlePhase,
  IcicleMenuTile,
  MENU,
  menuInput,
  menuPad,
  NEUTRAL,
  readMenu,
  roomCharacterInput,
  TRACKS_MODE,
  type MenuInput,
} from './menus.ts';
import { sampleBattle } from './battle-sample.ts';

export interface DkrRoomOptions {
  gameManager: GameManager;
  levels: readonly Level[];
  signal: AbortSignal;
  writePort1(): void;
  onError?(error: Error): void;
  /** The countdown of the first or a subsequent battle has started. */
  onRound?(round: DkrRound): void;
  /** Final places with the lineup locked at countdown. */
  onResult?(result: DkrBattleResult): void;
}

const active = new WeakSet<GameManager>();
const paused = 0x80123515;
const postRaceViewport = 0x80123516;
const levelHeader = 0x80121168;

export async function startDkrRoom(
  options: DkrRoomOptions,
): Promise<{ stop(): void; setLevels(levels: readonly Level[]): void }> {
  const { gameManager, signal, writePort1, onError, onRound, onResult } = options;
  signal.throwIfAborted();
  if (active.has(gameManager)) throw Error('DKR CouchBots already own this emulator.');
  let levels = [...options.levels];
  if (levels.length < 1 || levels.length > 3) throw Error('DKR Battle needs one to three CouchBots.');
  const players = levels.length + 1;
  const core = gameManager.Module;
  const mem = new DkrMemory(core);
  const tile = new IcicleMenuTile();
  let detach: (() => void) | undefined;
  let stopped = false;
  let romReady = false;
  let ownsHost = false;
  let frame = 0;
  let roundFrame = 0;
  let round = 0;
  let roundFinished = false;
  let graph: Graph | undefined;
  let lineup: DkrRound | undefined;
  let bots: BattleDriver[] = [];
  let menuStarted = 0;
  let lastPulse = -24;
  let pulse: MenuInput | undefined;
  let menuContext = '';
  let advanced = false;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    detach?.();
    active.delete(gameManager);
    signal.removeEventListener('abort', stop);
    window.removeEventListener('pagehide', stop);
    tile.clear(mem);
    if (ownsHost) writePort(core, 0, NEUTRAL);
    for (let port = 1; port < players; port++) writePort(core, port, NEUTRAL);
    core._kn_set_controller_present_mask?.(0x0f);
  }

  function driveFrame(): void {
    if (stopped) return;
    advanced = false;
    if (!romReady) romReady = DKR_V77_SIGNATURE.every(([address, word]) => mem.u32(address) === word);
    if (!romReady && frame > 240) throw Error('DKR CouchBots require the USA v1.0 ROM.');

    const gameMode = mem.s32(GAME_MODE);
    const header = gameMode === 0 ? mem.pointer(levelHeader, 0x50) : null;
    const phase = battlePhase({
      gameMode,
      map: mem.s32(RAM.map),
      tracks: mem.s32(TRACKS_MODE),
      raceType: header === null ? -1 : mem.s8(header + 0x4c),
      countdown: mem.s32(RAM.countdown),
      result: mem.s32(RAM.result),
    });
    const battle = romReady && (phase === 'countdown' || phase === 'playing');
    if (phase === 'other') roundFinished = false;
    // The previous finish flag can linger briefly as the next arena loads.
    const postrace = romReady && phase === 'final' && (graph !== undefined || roundFinished);
    const menus = romReady && gameMode === 1;
    const g = menus ? readMenu(mem, players) : undefined;
    tile.update(mem, g?.menu === MENU.tracks && g.trackType < 2);

    let pads: PadFrame[] = [];
    if (battle) {
      const racers = mem.racers();
      if (phase === 'countdown' && (!graph || roundFrame > 0)) {
        const humans = racers.filter((r) => r.playerIndex >= 0).sort((a, b) => a.playerIndex - b.playerIndex);
        if (racers.length === 4 && humans.length === players && humans.every((r, i) => r.playerIndex === i)) {
          const arenaGraph = mem.graph();
          if (arenaGraph.nodes.length === 39) {
            graph = arenaGraph;
            const slots = humans.slice(1).map((r) => r.racerIndex);
            bots = levels.map((level, index) => new BattleDriver(slots[index]!, slots, level));
            const started = recordDkrRound(
              mem,
              humans.slice(1).map((racer, i) => ({ racer, level: levels[i]! })),
              round + 1,
            );
            lineup = started;
            roundFrame = 0;
            if (onRound)
              setTimeout(() => {
                if (!stopped) onRound(structuredClone(started));
              });
          }
        }
      }
      if (phase === 'playing' && graph && !mem.u8(paused)) {
        const state = sampleBattle(mem, racers);
        const track = graph;
        pads = bots.map((bot) => bot.drive(state, track, roundFrame));
        advanced = true;
      }
    } else if (graph) {
      graph = undefined;
      bots = [];
      if (postrace) {
        if (onResult && lineup) {
          const finished = recordDkrResult(mem, lineup);
          setTimeout(() => {
            if (!stopped) onResult(finished);
          });
        }
        roundFinished = true;
        round++;
      }
      lineup = undefined;
      menuStarted = frame;
    }

    const choosing = g?.menu === MENU.characters;
    ownsHost = (menus && !choosing) || postrace;
    if (choosing && !g.characterSelect?.ready[0]) menuStarted = frame;
    if ((ownsHost || choosing) && frame - menuStarted > 60 * 180) {
      throw Error(`DKR menus timed out: ${JSON.stringify(g ?? { phase })}`);
    }
    const context = g ? `menu:${g.menu}:${g.trackType}` : postrace ? 'postrace' : 'game';
    if (context !== menuContext) {
      menuContext = context;
      pulse = undefined;
      lastPulse = frame - 24;
    }
    if (frame - lastPulse >= 4) pulse = undefined;
    // Join the first bot as soon as the host confirms, before a second host A
    // can advance the game with only one controller.
    const joiningAfterHost =
      choosing && g.characterSelect?.ready[0] && g.characterSelect.cursors.slice(1).every((slot) => slot === -1);
    if ((ownsHost || choosing) && (joiningAfterHost || frame - lastPulse >= 24)) {
      pulse = choosing
        ? roomCharacterInput(g)
        : g
          ? menuInput(g, undefined)
          : mem.u8(postRaceViewport)
            ? { port: 0, action: 'A' }
            : undefined;
      if (pulse) lastPulse = frame;
    }
    if (ownsHost) writePort(core, 0, pulse?.port === 0 ? menuPad(pulse.action) : NEUTRAL);
    else writePort1();
    for (let port = 1; port < players; port++) {
      writePort(core, port, pulse?.port === port ? menuPad(pulse.action) : (pads[port - 1] ?? NEUTRAL));
    }
  }

  active.add(gameManager);
  try {
    core._kn_set_controller_present_mask?.((1 << players) - 1);
    detach = hookFrames(
      gameManager,
      () => {
        try {
          driveFrame();
        } catch (error) {
          stop();
          onError?.(error instanceof Error ? error : Error(String(error)));
        }
      },
      () => {
        frame++;
        if (advanced) roundFrame++;
      },
    );
    signal.addEventListener('abort', stop, { once: true });
    window.addEventListener('pagehide', stop, { once: true });
    core.resumeMainLoop();
    return {
      stop,
      setLevels(next) {
        if (!stopped && next.length === levels.length) levels = [...next];
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
