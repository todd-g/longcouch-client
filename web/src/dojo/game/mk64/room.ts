import type { PadButton, PadFrame } from '../../types.ts';
import { writePort } from '../dkr/controls.ts';
import { hookFrames, type GameManager } from '../emulator.ts';
import { Memory, RAM } from '../memory.ts';
import { setupButton, shouldConfirmCharacter } from './menus.ts';
import { emptyTrackObjects, readTrackObjects, readKartRace, readTrackPaths } from './race-memory.ts';
import { createKartRacer, type KartLevel } from './racer.ts';

export interface MarioKartRoomOptions {
  gameManager: GameManager;
  levels: readonly KartLevel[];
  signal: AbortSignal;
  writePort1(): void;
  onError?(error: Error): void;
  /** A race's countdown started: the first race, and every one after it. */
  onRace?(): void;
}

const active = new WeakSet<GameManager>();
const modeSelection = 0x800dc53c;
const demoMode = 0x800dc51c;
const pauseState = 0x800dc5fc;
const versusMode = 2;
const racingScene = 4;
const raceCountdown = 2;
const raceDone = 5;
const neutral: PadFrame = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };

export async function startMarioKartRoom(
  options: MarioKartRoomOptions,
): Promise<{ stop(): void; setLevels(levels: readonly KartLevel[]): void }> {
  const { gameManager, signal, writePort1, onError, onRace } = options;
  // Each race's racers are made at its start, so a new level counts from the next race.
  let levels = [...options.levels];
  signal.throwIfAborted();
  if (active.has(gameManager)) throw Error('Mario Kart CouchBots already own this emulator.');
  const players = levels.length + 1;
  if (players < 2 || players > 4) throw Error('Mario Kart VS needs one to three CouchBots.');

  const core = gameManager.Module;
  const memory = new Memory(core);
  let racers = levels.map(createKartRacer);
  let paths: ReturnType<typeof readTrackPaths> = [];
  let objects = emptyTrackObjects;
  let frame = 0;
  let raceFrame = 0;
  let padFrame = -1;
  let pads: PadFrame[] = [];
  let advanceRaceFrame = false;
  let currentCourse = -1;
  let ownsHostInput = false;
  let stopped = false;
  let detach: (() => void) | undefined;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    active.delete(gameManager);
    signal.removeEventListener('abort', stop);
    window.removeEventListener('pagehide', stop);
    detach?.();
    if (ownsHostInput) writePort(core, 0, neutral);
    for (let port = 1; port < players; port++) writePort(core, port, neutral);
    core._kn_set_controller_present_mask?.(0x0f);
  }

  function pulse(button: PadButton | undefined): PadFrame {
    return button && frame % 16 < 3 ? { ...neutral, frame, held: { [button]: 'script' } } : neutral;
  }

  function driveFrame(): void {
    if (stopped) return;
    const lobby = memory.u32(RAM.gameState) !== racingScene;
    const demo = !lobby && memory.u16(demoMode) !== 0;
    const onCourse = !lobby && !demo && memory.u32(modeSelection) === versusMode;
    const state = onCourse ? memory.u32(RAM.raceState) : 0;
    const raceActive = state >= raceCountdown && state < raceDone;
    const driving = raceActive && !memory.u16(pauseState);
    advanceRaceFrame = driving;
    const course = raceActive ? memory.u16(RAM.course) : -1;
    if (course !== currentCourse) {
      paths = [];
      objects = emptyTrackObjects;
      racers = levels.map(createKartRacer);
      raceFrame = 0;
      padFrame = -1;
      currentCourse = course;
      if (course >= 0 && onRace) setTimeout(onRace);
    }
    if (driving && !paths.length) paths = readTrackPaths(memory);
    if (!driving) padFrame = -1;
    else if (paths.length && padFrame !== raceFrame) {
      if (raceFrame % 8 === 0) objects = readTrackObjects(memory);
      pads = racers.map((racer, index) => racer.step(readKartRace(memory, index + 1, paths, raceFrame, objects)));
      padFrame = raceFrame;
    }

    const menuInput = lobby ? setupButton(memory, players) : demo ? 'START' : undefined;
    ownsHostInput = !!menuInput;
    if (menuInput) writePort(core, 0, pulse(menuInput));
    else writePort1();

    for (let port = 1; port < players; port++) {
      const pad =
        padFrame >= 0 ? pads[port - 1]! : lobby && shouldConfirmCharacter(memory, port) ? pulse('A') : neutral;
      writePort(core, port, pad);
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
        if (advanceRaceFrame) raceFrame++;
      },
    );
    signal.addEventListener('abort', stop, { once: true });
    window.addEventListener('pagehide', stop, { once: true });
    core.resumeMainLoop();
    return {
      stop,
      setLevels(next) {
        if (next.length === levels.length) levels = [...next];
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
