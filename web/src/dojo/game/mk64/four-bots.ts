import type { PadButton, PadFrame } from '../../types.ts';
import { writePort } from '../dkr/controls.ts';
import { hookFrames, type GameManager } from '../emulator.ts';
import { Memory, RAM } from '../memory.ts';
import { characterPresses, gridSpot } from './character-select.ts';
import type { KartCharacter } from './characters.ts';
import { kartCourse } from './courses.ts';
import { setupButton } from './menus.ts';
import { emptyTrackObjects, readKartRace, readTrackObjects, readTrackPaths } from './race-memory.ts';
import { createKartRacer, type KartLevel } from './racer.ts';

/*
 * Four CouchBots racing each other: Mario Kart 64 (USA) VS at 150cc with a
 * racer on every port, for the Dojo's recordings (tools/dojo/kart-live.mjs).
 *
 * room.ts seats CouchBots beside a human host who picks the course; here port 0
 * is a CouchBot too, so this driver also works the game's own menus: four
 * players, VS, 150cc, each port's character, then the course. Racing is
 * room.ts's, frame for frame: the same racer (racer.ts) on the same reads
 * (race-memory.ts) at the same cadence, so a recorded race plays like one in a
 * room.
 */

const ram = {
  gridSelections: 0x8018ede4,
  gridSelected: 0x8018ede8,
  subMenu: 0x8018edec,
  playerSelect: 0x8018edee,
  cup: 0x8018ee09,
  courseInCup: 0x8018ee0b,
  mode: 0x800dc53c,
  demo: 0x800dc51c,
  pause: 0x800dc5fc,
} as const;

const MENU = { charactersAfterQuit: 2, coursesAfterQuit: 3, characters: 12, courses: 13 } as const;
const PLAYER_SELECT_MAIN = 1;
const PLAYER_SELECT_OK = 2;
const SUB_MENU_CUP = 1;
const SUB_MENU_COURSE = 2;
const VERSUS = 2;
const RACING_SCENE = 4;
const RACE_COUNTDOWN = 2;
const RACE_DONE = 5;
const neutral: PadFrame = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };

function byte(memory: Memory, address: number): number {
  return (memory.u32((address & ~3) >>> 0) >>> ((3 - (address & 3)) * 8)) & 0xff;
}

export interface KartRaceSeat {
  level: KartLevel;
  character: KartCharacter;
}

export interface FourBotRaceOptions {
  gameManager: GameManager;
  /** Ports 0–3 in order. */
  seats: readonly KartRaceSeat[];
  /** gCurrentCourseId. */
  course: number;
  signal: AbortSignal;
  onError?(error: Error): void;
  /** After every emulated frame, for observers (the recorder). Never changes the race. */
  onFrame?(frame: number): void;
  /** True puts the next frame off (hookFrames): a recorder pacing the game. Never changes the race. */
  hold?(): boolean;
}

export interface FourBotRace {
  stop(): void;
}

/** Start the four racers; they take over from the title screen and keep racing until stop(). */
export function startFourBotRace(options: FourBotRaceOptions): FourBotRace {
  const { gameManager, seats, course, signal, onError, onFrame, hold } = options;
  signal.throwIfAborted();
  if (seats.length !== 4) throw Error('Four CouchBots race: one per port.');
  const characters = new Set(seats.map((s) => s.character));
  if (characters.size !== 4) throw Error('Mario Kart 64 gives each player a different character.');
  const picked = kartCourse(course);
  if (!picked) throw Error(`Course ${course} is not a race course`);
  const { cupIndex: cup, position } = picked;
  const targets = seats.map((s) => gridSpot(s.character));

  const core = gameManager.Module;
  const memory = new Memory(core);
  let racers = seats.map((s) => createKartRacer(s.level));
  let paths: ReturnType<typeof readTrackPaths> = [];
  let objects = emptyTrackObjects;
  let frame = 0;
  let raceFrame = 0;
  let padFrame = -1;
  let pads: PadFrame[] = [];
  let advanceRaceFrame = false;
  let currentCourse = -1;
  let stopped = false;
  let detach: (() => void) | undefined;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', stop);
    detach?.();
    for (let port = 0; port < 4; port++) writePort(core, port, neutral);
    core._kn_set_controller_present_mask?.(0x0f);
  }

  const press = (buttons: readonly PadButton[] | null | undefined): PadFrame =>
    buttons?.length && frame % 16 < 3
      ? { ...neutral, frame, held: Object.fromEntries(buttons.map((b) => [b, 'script'])) }
      : neutral;

  /** The menus' presses for each port. */
  function menuPads(): PadFrame[] {
    const menu = memory.u32(RAM.menu);
    const idle = [neutral, neutral, neutral, neutral];
    if (menu === MENU.characters || menu === MENU.charactersAfterQuit) {
      const select = byte(memory, ram.playerSelect);
      if (select === PLAYER_SELECT_OK) return [press(['A']), neutral, neutral, neutral];
      if (select !== PLAYER_SELECT_MAIN) return idle;
      const cursors = [0, 1, 2, 3].map((port) => byte(memory, ram.gridSelections + port));
      const picked = [0, 1, 2, 3].map((port) => byte(memory, ram.gridSelected + port) !== 0);
      // A cursor that picked the wrong character steps back (B) and tries again.
      const wrong = picked.map((p, port) => p && cursors[port] !== targets[port]);
      if (wrong.some(Boolean)) return wrong.map((w) => (w ? press(['B']) : neutral));
      return characterPresses(cursors, targets, picked).map(press);
    }
    if (menu === MENU.courses || menu === MENU.coursesAfterQuit) {
      const sub = byte(memory, ram.subMenu);
      const atCup = byte(memory, ram.cup);
      const atCourse = byte(memory, ram.courseInCup);
      let button: PadButton = 'A';
      if (sub === SUB_MENU_CUP && atCup !== cup) button = atCup < cup ? 'DR' : 'DL';
      else if (sub === SUB_MENU_COURSE && atCourse !== position) button = atCourse < position ? 'DD' : 'DU';
      return [press([button]), neutral, neutral, neutral];
    }
    const button = setupButton(memory, 4);
    return [press(button ? [button] : null), neutral, neutral, neutral];
  }

  function driveFrame(): void {
    if (stopped) return;
    const lobby = memory.u32(RAM.gameState) !== RACING_SCENE;
    const demo = !lobby && memory.u16(ram.demo) !== 0;
    const onCourse = !lobby && !demo && memory.u32(ram.mode) === VERSUS;
    const state = onCourse ? memory.u32(RAM.raceState) : 0;
    const raceActive = state >= RACE_COUNTDOWN && state < RACE_DONE;
    const driving = raceActive && !memory.u16(ram.pause);
    advanceRaceFrame = driving;
    const now = raceActive ? memory.u16(RAM.course) : -1;
    if (now !== currentCourse) {
      paths = [];
      objects = emptyTrackObjects;
      racers = seats.map((s) => createKartRacer(s.level));
      raceFrame = 0;
      padFrame = -1;
      currentCourse = now;
      if (now >= 0 && now !== course) throw Error(`The menus picked course ${now}, not ${course}`);
    }
    if (driving && !paths.length) paths = readTrackPaths(memory);
    if (!driving) padFrame = -1;
    else if (paths.length && padFrame !== raceFrame) {
      if (raceFrame % 8 === 0) objects = readTrackObjects(memory);
      pads = racers.map((racer, port) => racer.step(readKartRace(memory, port, paths, raceFrame, objects)));
      padFrame = raceFrame;
    }

    const menus = lobby ? menuPads() : demo ? [press(['START']), neutral, neutral, neutral] : null;
    for (let port = 0; port < 4; port++)
      writePort(core, port, menus ? menus[port]! : padFrame >= 0 ? pads[port]! : neutral);
  }

  try {
    core._kn_set_controller_present_mask?.(0x0f);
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
        if (!stopped) onFrame?.(frame);
      },
      hold,
    );
    signal.addEventListener('abort', stop, { once: true });
    core.resumeMainLoop();
    return { stop };
  } catch (error) {
    stop();
    throw error;
  }
}
