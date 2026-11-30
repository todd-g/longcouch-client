import {
  type CouchBotGame,
  GAMES,
  gameName,
  gameNames,
  type Level as CouchBotLevel,
  levelCopy,
  levelName,
  mostBots,
  parseGame,
  parseLevel,
} from './couchbots/levels.ts';
import { openLevels } from './couchbots/explain.ts';
import { challengeLevelIn } from './couchbots/challenge.ts';
import {
  challengeCopy,
  DKR_ROOM_ROM_HASH,
  MARIO_KART_ROOM_ROM_HASH,
  MARIO_TENNIS_ROOM_ROM_HASH,
} from './couchbots/copies.ts';
import { bars, face as markFace, picker } from './couchbots/marks.ts';
import { showRoundOver } from './couchbots/round-over.ts';
import type { Contender, VerdictInput } from './couchbots/verdict.ts';
import type { GoldenEyeRoomOptions } from './dojo/game/ge/room.ts';
import { GOLDENEYE_ROOM_ROM_HASH } from './dojo/game/ge/seats.ts';
import type { PadFrame } from './dojo/types.ts';
import { results, type MatchResult } from './results/index.ts';

const levels = { Easy: 'easy', Medium: 'medium', Hard: 'hard', Unfair: 'unfair' } as const;
type Level = keyof typeof levels;
type BotSeat = { slot: number; level: Level };
type SkillLevel = (typeof levels)[Level];

type BotGame = CouchBotGame;

export function roomBotGame(romHash: string | null): BotGame | null {
  if (romHash === GOLDENEYE_ROOM_ROM_HASH) return 'goldeneye';
  if (romHash === MARIO_KART_ROOM_ROM_HASH) return 'mk64';
  if (romHash === MARIO_TENNIS_ROOM_ROM_HASH) return 'mario-tennis';
  if (romHash === DKR_ROOM_ROM_HASH) return 'dkr';
  return null;
}

/**
 * The game a CouchBot match plays: from its copy of the game, as the room
 * decides it (next-app/convex/roomBots.ts), else from the match's game id in
 * any case. Null for a game without CouchBots.
 */
export function matchGame(gameId: string | null | undefined, romHash: string | null | undefined): BotGame | null {
  return roomBotGame(romHash ?? null) ?? parseGame(gameId);
}

const roomApi = (game: BotGame | null) =>
  game === 'mk64'
    ? window.KNMarioKartBots
    : game === 'mario-tennis'
      ? window.KNTennisBots
      : game === 'dkr'
        ? window.KNDkrBots
        : game === 'goldeneye'
          ? window.KNGoldenEyeBots
          : null;

const SCRIPTS: Readonly<Record<BotGame, string>> = {
  goldeneye: '/static/dist/goldeneye-room-bots.js',
  mk64: '/static/dist/mk64-room-bots.js',
  'mario-tennis': '/static/dist/tennis-room-bots.js',
  dkr: '/static/dist/dkr-room-bots.js',
};

const loading = new Map<BotGame, Promise<boolean>>();
function load(romHash: string | null): Promise<boolean> {
  const game = roomBotGame(romHash);
  if (!game || roomApi(game)) return Promise.resolve(!!game);
  const pending = loading.get(game);
  if (pending) return pending;
  const request = new Promise<boolean>((resolve) => {
    const script = document.createElement('script');
    script.src = SCRIPTS[game];
    const finish = () => {
      clearTimeout(timeout);
      const available = !!roomApi(game);
      if (!available) script.remove();
      resolve(available);
    };
    const timeout = setTimeout(finish, 8000);
    script.onload = script.onerror = finish;
    document.head.append(script);
  }).finally(() => {
    loading.delete(game);
  });
  loading.set(game, request);
  return request;
}

/** A level as the room stores it ("Hard"), from the picker's or a link's ("hard"). */
const roomLevel = (level: CouchBotLevel): Level => {
  const name = levelName(level);
  // SAFETY: levelName returns exactly the room's level names.
  return name as Level;
};

/**
 * A CouchBot challenge, from the address that brought the host into their room
 * (/couchbot → /start → here): ?couchbot=<level or all>&couchbot_game=<game>.
 * The game is optional. Null when there's no challenge, or it can't be read.
 */
export interface Challenge {
  readonly level: CouchBotLevel | 'all';
  readonly game: CouchBotGame | null;
}
export function readChallenge(search: URLSearchParams): Challenge | null {
  const raw = (search.get('couchbot') ?? '').trim().toLowerCase();
  const level = raw === 'all' ? 'all' : parseLevel(raw);
  const game = parseGame(search.get('couchbot_game'));
  return level ? { level: challengeLevelIn(level, game), game } : null;
}

/**
 * Where a challenge's CouchBots sit: one level in Player 2; "all" is Medium,
 * Hard and Unfair in Players 2 to 4. Mario Tennis takes one, so its "all" is
 * Hard in Player 2.
 */
export function challengeSeats(level: Challenge['level'], game: CouchBotGame | null = null): BotSeat[] {
  const asked = challengeLevelIn(level, game);
  if (asked !== 'all') return [{ slot: 1, level: roomLevel(asked) }];
  return [
    { slot: 1, level: 'Medium' },
    { slot: 2, level: 'Hard' },
    { slot: 3, level: 'Unfair' },
  ];
}

/** The games that take `count` CouchBots at once: Mario Tennis only ever one. */
const gamesFor = (count: number): CouchBotGame[] => GAMES.filter((game) => mostBots(game) >= count);

/**
 * The copy the host loads to play CouchBots: "GoldenEye 007 (USA)", or every
 * game's that takes `count` of them ("GoldenEye 007 (USA), Mario Kart 64 (USA)
 * or Mario Tennis (USA)").
 */
export function gameFiles(game: CouchBotGame | null, count = 1): string {
  const files = (game ? [game] : gamesFor(count)).map((known) => `${gameName(known)} (USA)`);
  const last = files.pop() ?? '';
  return files.length ? `${files.join(', ')} or ${last}` : last;
}

/**
 * Mario Tennis is singles: the start bar's line when more CouchBots are seated
 * than the loaded game takes. Empty when they fit.
 */
export function tooManyBots(game: CouchBotGame | null, count: number): string {
  if (!game || count <= mostBots(game)) return '';
  const extra = count - mostBots(game);
  return `${gameName(game)} is singles: you against one CouchBot. Remove ${extra === 1 ? 'the other one' : `the other ${extra}`} to start.`;
}

/** An open place in a Mario Tennis room that already has its CouchBot: singles, so nobody else. */
export const SINGLES_SEAT = 'Singles: just you and the CouchBot';

/** "a CouchBot", "two CouchBots" or "three CouchBots". */
const someBots = (count: number): string =>
  count >= 3 ? 'three CouchBots' : count === 2 ? 'two CouchBots' : 'a CouchBot';

/**
 * The start bar, ready to go: GoldenEye plays Temple, Mario Kart stops at its
 * driver and course screens, Mario Tennis at Player Select (the rest it picks:
 * Exhibition, Singles, one short set, Hard Court; couchbots/levels.ts SHORT_SET).
 */
export function startLine(game: CouchBotGame | null, count: number): string {
  if (game === 'mk64') return 'Press Start, then pick your driver and course.';
  if (game === 'mario-tennis')
    return 'Press Start, then pick your player. One short set: first to 2 games, ahead by 2.';
  if (game === 'dkr') return `Press Start, then pick your character. Battle on Icicle Pyramid with ${someBots(count)}.`;
  return `Press Start to play GoldenEye with ${someBots(count)} on Temple.`;
}

/** The start bar before the host has loaded their copy: which copy, then what Start does. */
export function loadLine(game: CouchBotGame | null, count: number): string {
  if (!game) {
    return `Load your copy of ${gameNames(gamesFor(count))} to play ${count > 1 ? 'your CouchBots' : 'your CouchBot'}.`;
  }
  const then =
    game === 'mk64'
      ? 'Then press Start and pick your driver and course.'
      : game === 'mario-tennis'
        ? 'Then press Start and pick your player.'
        : game === 'dkr'
          ? 'Then press Start and pick your character.'
          : `Then press Start to play GoldenEye with ${someBots(count)} on Temple.`;
  return `Load your copy of ${gameName(game)}. ${then}`;
}

/**
 * Under the players, when the plan's player limit leaves places past it: a
 * friend there needs a pass, a CouchBot doesn't. Empty when every place is open
 * to friends.
 */
export function friendLine(limit: number): string {
  if (!Number.isInteger(limit) || limit < 1 || limit >= 4) return '';
  const places = Array.from({ length: 4 - limit }, (_, i) => String(limit + i + 1));
  const last = places.pop();
  const where = places.length ? `${places.join(', ')} or ${last}` : last;
  return `A friend in Player ${where} needs a 3-day pass or Clubhouse. CouchBots don't.`;
}

export function orderedBotLevels(seats: readonly BotSeat[]): SkillLevel[] {
  // Game ports are consecutive after the human, in lobby seat order.
  return [...seats].sort((a, b) => a.slot - b.slot).map(({ level }) => levels[level]);
}

/** Seats sorted the way the game's ports run: Player 2's CouchBot first. */
const bySlot = (seats: readonly BotSeat[]): BotSeat[] => [...seats].sort((a, b) => a.slot - b.slot);

/**
 * The CouchBots in a result, by game port ("1" → "hard"), to keep with it
 * (results/board.ts `bots`). Both games: you are port 0, and the CouchBots
 * follow in seat order on consecutive ports, even with an open seat between
 * them in the lobby.
 */
export function resultBots(seats: readonly BotSeat[]) {
  return Object.fromEntries(bySlot(seats).map(({ level }, i) => [String(i + 1), levels[level]] as const));
}

/**
 * A Temple round for the round-over card (KNCore.couchbots.verdict): kills by
 * game port, 0 the host and then the CouchBots in seat order.
 */
export function templeRound(
  kills: readonly number[] | null | undefined,
  seats: readonly BotSeat[],
  name: string | null,
): VerdictInput {
  const score = (port: number): number => {
    const count = kills?.[port];
    return typeof count === 'number' && Number.isFinite(count) ? count : 0;
  };
  return {
    game: 'goldeneye',
    name,
    players: [
      { level: null, score: score(0) },
      ...bySlot(seats).map(({ level }, i) => ({ level: levels[level], score: score(i + 1) })),
    ],
  };
}

/** "Luigi Raceway · 150cc", from a Mario Kart result's course and engine class. */
export function raceWhere(result: Pick<MatchResult, 'where' | 'setup'>): string {
  const names = results.names('mk64');
  const course = result.where ? (names?.where?.[result.where] ?? '') : '';
  const cc = result.setup?.cc;
  const engine = typeof cc === 'number' ? `${cc}cc` : typeof cc === 'string' ? (names?.setup?.cc?.[cc] ?? '') : '';
  return [course, engine].filter(Boolean).join(' · ');
}

/**
 * A Mario Kart race for the round-over card: the game's places and times, by
 * port (0 the host, then the CouchBots in seat order). Null for anything but a
 * race (a Battle).
 */
export function kartRace(
  result: Pick<MatchResult, 'game' | 'mode' | 'where' | 'setup' | 'players'>,
  seats: readonly BotSeat[],
  name: string | null,
): VerdictInput | null {
  if (result.game !== 'mk64' || result.mode === 'battle') return null;
  const racer = (port: number, level: CouchBotLevel | null): Contender => {
    const player = result.players.find((entry) => entry.port === port);
    const time = player?.stats.finished ? player.stats.timeMs : undefined;
    return {
      level,
      score: player?.place ?? null,
      timeMs: typeof time === 'number' && Number.isFinite(time) ? time : null,
    };
  };
  return {
    game: 'mk64',
    name,
    where: raceWhere(result),
    players: [racer(0, null), ...bySlot(seats).map(({ level }, i) => racer(i + 1, levels[level]))],
  };
}

/** "Hard Court", from a Mario Tennis result's court. */
export function courtName(result: Pick<MatchResult, 'where'>): string {
  return result.where ? (results.names('mario-tennis')?.where?.[result.where] ?? '') : '';
}

/**
 * A Mario Tennis match for the round-over card: the games each side won in
 * its one set, by port (0 the host, 1 the CouchBot), and the court. Null for
 * anything but a singles exhibition against the CouchBot.
 */
export function tennisMatch(
  result: Pick<MatchResult, 'game' | 'mode' | 'where' | 'players'>,
  seats: readonly BotSeat[],
  name: string | null,
): VerdictInput | null {
  const [bot] = bySlot(seats);
  if (result.game !== 'mario-tennis' || result.mode !== 'exhibition' || !bot || seats.length !== 1) return null;
  const games = (port: number): number | null => {
    const count = result.players.find((entry) => entry.port === port)?.stats.games;
    return typeof count === 'number' && Number.isFinite(count) ? count : null;
  };
  const you = games(0);
  const them = games(1);
  if (you === null || them === null) return null;
  return {
    game: 'mario-tennis',
    name,
    where: courtName(result),
    players: [
      { level: null, score: you },
      { level: levels[bot.level], score: them },
    ],
  };
}

/** "Icicle Pyramid", from a Diddy Kong Racing result's arena. */
export function arenaName(result: Pick<MatchResult, 'where'>): string {
  return result.where ? (results.names('dkr')?.where?.[result.where] ?? '') : '';
}

/**
 * A Diddy Kong Racing battle for the round-over card: the game's places by
 * port (0 the host, then the CouchBots in seat order), and the arena. The
 * game's own computer karts take the other places, so they aren't in it, but
 * their places are left out of everyone else's. Null for anything but a
 * Tracks-mode battle.
 */
export function dkrBattle(
  result: Pick<MatchResult, 'game' | 'mode' | 'where' | 'players'>,
  seats: readonly BotSeat[],
  name: string | null,
): VerdictInput | null {
  if (result.game !== 'dkr' || result.mode !== 'battle') return null;
  const kart = (port: number, level: CouchBotLevel | null): Contender => ({
    level,
    score: result.players.find((entry) => entry.port === port)?.place ?? null,
  });
  return {
    game: 'dkr',
    name,
    where: arenaName(result),
    players: [kart(0, null), ...bySlot(seats).map(({ level }, i) => kart(i + 1, levels[level]))],
  };
}

/** The same seats with the next round's levels (a verdict step's, in seat order). */
export function nextSeats(seats: readonly BotSeat[], next: readonly CouchBotLevel[]): BotSeat[] {
  return bySlot(seats).map((seat, i) => {
    const level = next[i];
    return level ? { slot: seat.slot, level: roomLevel(level) } : seat;
  });
}

const neutralPad: PadFrame = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
const startPad: PadFrame = { ...neutralPad, held: { START: 'script' } };

/** GoldenEye's Temple level, its in-level menu, and its Multiplayer Options screen. */
const TEMPLE = 38;
const IN_LEVEL = 11;
const MP_OPTIONS = 14;
/** After a match ends, bots wait this long, then tap START on their stats screens. */
const PRESS_AFTER = 120;
const PRESS_EVERY = 40;
const PRESS_FOR = 6;
/** Back from the level but not on Multiplayer Options this long: run the menus anyway. */
const MENU_WAIT = 600;

/** Kills per game port: [killer][victim] counts, suicides (the diagonal) left out. */
export function killsFrom(matrix: readonly (readonly number[])[]): number[] {
  return matrix.map((row, killer) => row.reduce((sum, n, victim) => sum + (victim === killer ? 0 : n), 0));
}

/** What the bots do on a frame after the match ends: tap START until the game leaves the level. */
export function afterMatch(framesSinceOver: number): 'wait' | 'press' {
  if (framesSinceOver < PRESS_AFTER) return 'wait';
  return (framesSinceOver - PRESS_AFTER) % PRESS_EVERY < PRESS_FOR ? 'press' : 'wait';
}

type RoomBotOptions = Omit<GoldenEyeRoomOptions, 'levels' | 'onFinished' | 'signal'> & {
  signal: AbortSignal;
  /** Kills per game port (0 is the human, then the bots in seat order), whenever they change. */
  onKills?(kills: number[]): void;
  /** The match ended: everyone's stats screen waits for START. */
  onRoundOver?(): void;
  /** The next round is on its way: GoldenEye's menus run again into Temple; a Mario Kart race starts; Mario Tennis's first serve. */
  onNextRound?(): void;
};

/** A running CouchBot game. */
export interface RoomBotAdapter {
  stop(): void;
  /** The CouchBots' levels from the next round on (the same seats, in any order). */
  setLevels(seats: readonly BotSeat[]): void;
  /** GoldenEye: press START for the host too once the round is over, so the next one starts. */
  runItBack?(): void;
}

async function start(seats: readonly BotSeat[], options: RoomBotOptions): Promise<RoomBotAdapter> {
  const game = roomBotGame(options.romHash);
  if (options.romSource !== 'local' || !game) throw Error(`CouchBots need a local copy of ${gameFiles(null)}.`);
  if (seats.length > mostBots(game)) throw Error(tooManyBots(game, seats.length));
  if (game === 'mk64') {
    const api = window.KNMarioKartBots;
    if (!api) throw Error('The Mario Kart CouchBots are unavailable.');
    const { gameManager, signal, onError, onNextRound } = options;
    const room = await api.start({
      gameManager,
      levels: orderedBotLevels(seats),
      signal,
      writePort1: resultsInput('mk64', options),
      ...(onError && { onError }),
      ...(onNextRound && { onRace: onNextRound }),
    });
    return { stop: room.stop, setLevels: (next) => room.setLevels(orderedBotLevels(next)) };
  }
  if (game === 'dkr') {
    const api = window.KNDkrBots;
    if (!api) throw Error('The Diddy Kong Racing CouchBots are unavailable.');
    const { gameManager, signal, onError, onNextRound } = options;
    // Battle on Icicle Pyramid: the CouchBots on ports 1 to 3 in seat order; the
    // game's own karts fill the rest. New levels drive from the next countdown.
    const room = await api.start({
      gameManager,
      levels: orderedBotLevels(seats),
      signal,
      writePort1: options.writePort1,
      ...(onError && { onError }),
      ...(onNextRound && { onRound: () => onNextRound() }),
    });
    const unwatch = watchResults('dkr', options);
    return {
      stop: () => {
        unwatch();
        room.stop();
      },
      setLevels: (next) => room.setLevels(orderedBotLevels(next)),
    };
  }
  if (game === 'mario-tennis') {
    const api = window.KNTennisBots;
    if (!api) throw Error('The Mario Tennis CouchBot is unavailable.');
    const { gameManager, signal, onError, onNextRound } = options;
    // One CouchBot, on port 1, whichever lobby seat it's in; the next match's
    // level latches at its first serve.
    const room = await api.start({
      gameManager,
      levels: orderedBotLevels(seats),
      signal,
      writePort1: resultsInput('mario-tennis', options),
      ...(onError && { onError }),
      ...(onNextRound && { onRound: onNextRound }),
    });
    return { stop: room.stop, setLevels: (next) => room.setLevels(orderedBotLevels(next)) };
  }
  return startGoldenEye(seats, options);
}

/**
 * The game's results reader (KNCore.results), polled at most every
 * `results.everyFrames` emulator frames: a finished race, set or battle goes
 * out as a `kn-result` event, as the rollback engine sends it, for the room's
 * results and the round-over card. CouchBot games run outside the netplay
 * engines.
 */
function resultsReader(game: 'mk64' | 'mario-tennis' | 'dkr', { gameManager, signal }: RoomBotOptions): () => void {
  const core = gameManager.Module;
  let observer = results.create(game, (event) => {
    setTimeout(() => {
      if (!signal.aborted) window.dispatchEvent(new CustomEvent('kn-result', { detail: event }));
    }, 0);
  });
  let lastFrame = -1;
  return () => {
    if (!observer) return;
    const frame = core._get_current_frame_count();
    if (frame >= lastFrame && frame - lastFrame < results.everyFrames) return;
    lastFrame = frame;
    try {
      const base = core._kn_get_rdram_ptr();
      if (!base) return;
      observer.observe(frame, (addr) => {
        const offset = addr & 0x1fffffff & ~3;
        return offset < 0x800000 ? (core.HEAPU32[(base + offset) >>> 2] ?? null) : null;
      });
    } catch (error) {
      observer = null;
      console.warn(`[room bots] ${game} results reader stopped`, error);
    }
  };
}

/** The host's controller into port 0, and the results reader on the same frames (Mario Kart, Mario Tennis). */
function resultsInput(game: 'mk64' | 'mario-tennis', options: RoomBotOptions): () => void {
  const poll = resultsReader(game, options);
  return () => {
    options.writePort1();
    poll();
  };
}

/**
 * The results reader on every animation frame, whoever has the host's
 * controller: Diddy Kong Racing's adapter presses through the game's results
 * for the host, so port 0's writer isn't called while a battle's result is on
 * screen. Returns the function that stops it.
 */
function watchResults(game: 'dkr', options: RoomBotOptions): () => void {
  const poll = resultsReader(game, options);
  let stopped = false;
  let pending = 0;
  const tick = () => {
    if (stopped || options.signal.aborted) return;
    poll();
    pending = window.requestAnimationFrame(tick);
  };
  pending = window.requestAnimationFrame(tick);
  return () => {
    stopped = true;
    window.cancelAnimationFrame(pending);
  };
}

async function startGoldenEye(seats: readonly BotSeat[], options: RoomBotOptions) {
  const api = window.KNGoldenEyeBots;
  if (!api) throw Error('The CouchBots are unavailable.');
  if (!api.supports(options.romSource, options.romHash))
    throw Error('CouchBots need a locally loaded GoldenEye 007 (USA) ROM.');

  const { gameManager, signal, writePort1, onError } = options;
  const core = gameManager.Module;
  // The next round's levels: a level change between rounds lands here (setLevels).
  let levels = orderedBotLevels(seats);
  // The host asked for the next round: their START is pressed on the bots' beat.
  let hostStart = false;
  const players = levels.length + 1;
  if (players !== 2 && players !== 3 && players !== 4) throw Error('Temple needs one to three CouchBots.');
  let stopped = false;
  let detach: (() => void) | undefined;
  const botSlots = levels.map((_, index) => index + 1);
  const quiet = () => {
    for (const slot of botSlots) api.writePort(core, slot, neutralPad);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', stop);
    detach?.();
    detach = undefined;
    core.pauseMainLoop();
    quiet();
    core._kn_set_controller_present_mask?.(0x0f);
  };
  const fail = (error: Error) => {
    if (stopped || signal.aborted) return;
    try {
      stop();
    } finally {
      onError?.(error);
    }
  };
  const guard = (step: () => void) => () => {
    if (stopped) return;
    try {
      step();
    } catch (error) {
      fail(error instanceof Error ? error : Error(String(error)));
    }
  };

  // One Temple match: the menus (startTempleMatch drives every port), then the bots
  // play it. When it ends they press through their stats screens, and once the human
  // presses START too, the game is back on Multiplayer Options and the next one starts.
  const round = async () => {
    hostStart = false;
    const { memory } = await api.startTempleMatch({ gameManager, players, signal });
    signal.throwIfAborted();
    if (stopped) return;
    const [seed] = crypto.getRandomValues(new Uint32Array(1));
    const bots = levels.map((level, index) => api.createGeBot({ slot: index + 1, level, seed: seed ?? 0 }));
    const arena = api.readGeArena(memory, players);
    const respawnPad = memory.respawnPad.bind(memory);
    let frame = 0;
    let pads = bots.map(() => neutralPad);
    let overAt = -1;
    let leftAt = -1;
    let kills = '';
    // START for the host on this frame, once they've asked for the next round.
    let hostPad: PadFrame | null = null;
    const next = () => {
      hostPad = null;
      detach?.();
      detach = undefined;
      core.pauseMainLoop();
      quiet();
      options.onNextRound?.();
      // Out of this frame's callback: the menus hook frames of their own.
      setTimeout(() => {
        if (!stopped) round().catch((error) => fail(error instanceof Error ? error : Error(String(error))));
      });
    };
    detach = api.hookFrames(
      gameManager,
      guard(() => {
        if (hostPad) api.writePort(core, 0, hostPad);
        else writePort1();
        for (const [index, bot] of bots.entries()) api.writePort(core, bot.slot, pads[index] ?? neutralPad);
      }),
      guard(() => {
        frame++;
        const { clock: tick, over, menu, stage } = memory.gates();
        if (overAt >= 0) {
          if (stage === TEMPLE && menu === IN_LEVEL) {
            const press = afterMatch(frame - overAt) === 'press';
            pads.fill(press ? startPad : neutralPad);
            hostPad = hostStart && press ? startPad : null;
            return;
          }
          hostPad = null;
          pads.fill(neutralPad);
          if (leftAt < 0) leftAt = frame;
          if (menu === MP_OPTIONS || frame - leftAt > MENU_WAIT) next();
          return;
        }
        if (frame % 8 === 0 || over) {
          const now = killsFrom(memory.matrix(players));
          const key = now.join();
          if (key !== kills) {
            kills = key;
            options.onKills?.(now);
          }
        }
        if (over) {
          overAt = frame;
          pads.fill(neutralPad);
          options.onRoundOver?.();
          return;
        }
        const currentPlayers = memory.players(players);
        const input = { arena, players: currentPlayers, props: memory.props(), tick, frame, respawnPad };
        pads = bots.map((bot) => {
          const pad = bot.step(input);
          const player = currentPlayers.find((entry) => entry.slot === bot.slot);
          if (player && bot.aimOverride) memory.snapView(player, bot.aimOverride);
          return pad;
        });
      }),
    );
    core.resumeMainLoop();
  };

  try {
    await round();
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    const adapter: RoomBotAdapter = {
      stop,
      setLevels: (next) => {
        const ordered = orderedBotLevels(next);
        if (ordered.length === levels.length) levels = ordered;
      },
      runItBack: () => {
        hostStart = true;
      },
    };
    return adapter;
  } catch (error) {
    stop();
    throw error;
  }
}

type Acknowledge = (error?: string | null) => void;
/** Seats or re-levels the CouchBot here (a level), or removes it (null). */
type ChangeSeat = (level: Level | null, acknowledge: Acknowledge) => void;

export interface BotSeatView {
  /** The CouchBot in this place, or undefined for an open one. */
  readonly level?: Level | undefined;
  /** The game it plays: what the level line says it does. */
  readonly game: CouchBotGame;
  /**
   * Seats, changes or removes the CouchBot here. With no CouchBot, it's an open
   * place that offers one. Undefined: no controls (someone else is in the
   * room, or a game without CouchBots is loaded).
   */
  readonly change?: ChangeSeat | undefined;
}

/** What each place's controls last showed, and the level the room last confirmed. */
type PlaceState = { game: CouchBotGame; confirmed: Level | undefined; picked: Level | undefined; asking: number };
const places = new WeakMap<Element, PlaceState>();

/** "CouchBot · Hard" and its bars, in the text colour. Unfair's word is stamped on. */
function nameParts(level: Level): Node[] {
  const id = levels[level];
  const word = document.createElement('span');
  word.className = id === 'unfair' ? 'cb-word cb-stamp' : 'cb-word';
  word.textContent = level;
  const mark = document.createElement('span');
  mark.className = 'seat-bot-bars';
  mark.innerHTML = bars(id);
  return [document.createTextNode('CouchBot · '), word, mark];
}

/** Everything that says which level this CouchBot plays at: face, name, the line under it. */
function showLevel(seat: Element, level: Level, game: CouchBotGame) {
  const id = levels[level];
  const face = seat.querySelector<HTMLElement>('.seat-initial');
  if (face && face.dataset.botLevel !== id) {
    face.dataset.botLevel = id;
    face.innerHTML = markFace(id);
  }
  const name = seat.querySelector<HTMLElement>('.name');
  if (name && name.dataset.botLevel !== id) {
    name.dataset.botLevel = id;
    name.replaceChildren(...nameParts(level));
  }
  const said = seat.querySelector('.seat-bot-said');
  const line = levelCopy(game, id).tell;
  if (said && said.textContent !== line) said.textContent = line;
  const how = seat.querySelector('.seat-bot-how');
  const ask = `How ${level} plays`;
  if (how && how.textContent !== ask) how.textContent = ask;
  const radio = seat.querySelector<HTMLInputElement>(`.seat-bot-pick .cb-radio[value="${id}"]`);
  if (radio && !radio.checked) radio.checked = true;
}

/** No CouchBot here any more. play.js has already redrawn the face and name for whoever (or nobody) is. */
function clearLevel(seat: Element) {
  seat.classList.remove('is-bot');
  for (const el of seat.querySelectorAll<HTMLElement>('.seat-initial[data-bot-level], .name[data-bot-level]')) {
    delete el.dataset.botLevel;
  }
}

/** The open place's way in: "+ Add a CouchBot", at Medium. */
function renderAdd(seat: Element, slot: number, change: ChangeSeat | undefined) {
  const existing = seat.querySelector<HTMLButtonElement>('.seat-bot-add');
  if (!change) {
    existing?.remove();
    return;
  }
  const button = existing ?? document.createElement('button');
  if (!existing) {
    button.type = 'button';
    button.className = 'small-btn seat-bot-add';
    const plus = document.createElement('span');
    plus.setAttribute('aria-hidden', 'true');
    plus.textContent = '+';
    button.append(plus, ' Add a CouchBot');
    button.setAttribute('aria-label', `Add a CouchBot as Player ${slot + 1}`);
    (seat.querySelector('.seat-view') ?? seat).append(button);
  }
  // A fresh handler each time: `change` closes over this render's room state.
  button.onclick = () => {
    button.disabled = true;
    change('Medium', (error) => {
      if (error) button.disabled = false;
    });
  };
  button.disabled = false;
}

/**
 * A lobby place and CouchBots, on the host's page. A CouchBot's place gets its
 * face (eyes and brow for its level) in the place's colour, "CouchBot · Hard"
 * with its bars, the level picker, Remove, what that level does, and "How Hard
 * plays", which opens the level dialog (couchbots/explain.ts) there. An open
 * place gets "+ Add a CouchBot". play.js draws everything else in the place.
 * A pick shows at once and goes to the room; the picker is never rebuilt
 * under the pointer or the keyboard while the room catches up.
 */
function renderSeat(seat: Element, slot: number, view: BotSeatView) {
  const { level, game, change } = view;
  renderAdd(seat, slot, level ? undefined : change);
  if (!level) {
    places.delete(seat);
    seat.querySelector('.seat-bot-pick')?.remove();
    seat.querySelector('.seat-bot-remove')?.remove();
    seat.querySelector('.seat-bot-tell')?.remove();
    clearLevel(seat);
    return;
  }
  seat.classList.add('is-bot');
  let state = places.get(seat);
  if (!state || state.game !== game) {
    seat.querySelector('.seat-bot-pick')?.remove();
    state = { game, confirmed: level, picked: undefined, asking: 0 };
    places.set(seat, state);
  }
  state.confirmed = level;

  // What this level does, and a quiet "How Hard plays" that opens the level dialog there.
  let tell = seat.querySelector('.seat-bot-tell');
  if (!tell) {
    tell = document.createElement('p');
    tell.className = 'seat-bot-tell';
    const said = document.createElement('span');
    said.className = 'seat-bot-said';
    const how = document.createElement('button');
    how.type = 'button';
    how.className = 'seat-bot-how';
    tell.append(said, ' ', how);
    (seat.querySelector('.seat-info') ?? seat).append(tell);
  }

  const current = state;
  // A new level from the picker or the dialog: it shows at once, and goes to the room.
  const choose = change
    ? (next: Level) => {
        current.picked = next;
        current.asking++;
        showLevel(seat, next, current.game);
        change(next, (error) => {
          current.asking--;
          if (!error || current.picked !== next) return;
          current.picked = undefined;
          if (current.confirmed) showLevel(seat, current.confirmed, current.game);
        });
      }
    : undefined;
  const how = tell.querySelector<HTMLButtonElement>('.seat-bot-how');
  if (how)
    how.onclick = () => {
      const shown = current.picked ?? current.confirmed ?? level;
      openLevels({
        level: levels[shown],
        game: current.game,
        // The room's game stays as it is; the dialog's game switch is only for reading.
        onPick: choose
          ? (id) => {
              // The room may have moved on while the dialog was open (the CouchBot removed, a friend in).
              if (places.get(seat) !== current) return;
              const next = roomLevel(id);
              if (next !== (current.picked ?? current.confirmed)) choose(next);
            }
          : null,
      });
    };

  const pick = seat.querySelector('.seat-bot-pick');
  if (!change || !choose) {
    pick?.remove();
    seat.querySelector('.seat-bot-remove')?.remove();
  } else {
    if (!pick) {
      const box = document.createElement('div');
      box.className = 'seat-bot-pick';
      box.innerHTML = picker(levels[level], {
        name: `couchbot-p${slot + 1}`,
        label: `Player ${slot + 1}'s CouchBot level`,
        game,
      });
      (seat.querySelector('.seat-view') ?? seat).append(box);
    }
    const box = seat.querySelector<HTMLElement>('.seat-bot-pick');
    if (box)
      box.onchange = (event) => {
        // SAFETY: the picker's only inputs are its radios.
        const id = parseLevel((event.target as HTMLInputElement).value);
        if (id) choose(roomLevel(id));
      };
    let remove = seat.querySelector<HTMLButtonElement>('.seat-bot-remove');
    if (!remove) {
      remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'seat-bot-remove';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove the CouchBot in Player ${slot + 1}`);
      seat.querySelector('.seat-name')?.after(remove);
    }
    const button = remove;
    button.disabled = false;
    button.onclick = () => {
      button.disabled = true;
      change(null, (error) => {
        if (error) button.disabled = false;
      });
    };
  }
  // While a pick is on its way, the room's older answer doesn't undo it.
  if (state.asking > 0 && state.picked) showLevel(seat, state.picked, game);
  else {
    state.picked = undefined;
    showLevel(seat, level, game);
  }
}

export const roomBots = {
  load,
  game: roomBotGame,
  matchGame,
  resultBots,
  readChallenge,
  challengeSeats,
  /** The copy a challenge's lobby loads by itself (couchbots/copies.ts). */
  challengeCopy,
  gameFiles,
  startLine,
  loadLine,
  friendLine,
  available: (romHash: string | null) => !!roomApi(roomBotGame(romHash)),
  supports: (romSource: string | null, romHash: string | null) => romSource === 'local' && !!roomBotGame(romHash),
  start,
  renderSeat,
  templeRound,
  kartRace,
  tennisMatch,
  dkrBattle,
  tooManyBots,
  /** The most CouchBots the game with this copy takes; 3 with no CouchBot game loaded. */
  mostBots: (romHash: string | null) => {
    const game = roomBotGame(romHash);
    return game ? mostBots(game) : 3;
  },
  singlesSeat: SINGLES_SEAT,
  nextSeats,
  /** The round-over card (couchbots/round-over.ts). */
  roundOver: showRoundOver,
};
