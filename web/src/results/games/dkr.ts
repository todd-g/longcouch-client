/**
 * Diddy Kong Racing, USA v1.0 ("v77" in the DavidSM64/Diddy-Kong-Racing
 * decomp). Verified on that ROM for 2-player Tracks races on Ancient Lake and
 * Crescent Island, Tracks Banana Challenge on Smokey Castle, and Tracks
 * Battle on Icicle Pyramid. The v77 signature keeps the reader idle on USA
 * v1.1 ("v80"). See docs/game-results.md for the v80 address notes.
 */
import type { Mem } from '../memory.ts';
import { bestPlaced, IDLE, PLAY } from '../reading.ts';
import type { GameNames, GameReader, MatchResult, MomentDraft, PlayerResult, Stats } from '../types.ts';

// `sw zero, %lo(gRaceFinishTriggered)(at)` in race init (v77 only).
export const DKR_V77_SIGNATURE = [
  [0x8000df08, 0x3c018012],
  [0x8000df0c, 0xac20adb4],
] as const;

const GAME_MODE = 0x801234ec; // s32 gGameMode: 0 = in a level
const RACERS_BY_PORT = 0x8011aeec; // -> Object*[gNumRacers]
const NUM_RACERS = 0x8011aef0; // s32 humans + CPUs
const MAP_ID = 0x80121164; // s32 gMapId: the level loaded (level_id())
const LEVEL_HEADER = 0x80121168; // -> LevelHeader
const HEADER_LAPS = 0x4b; // s8
const HEADER_RACE_TYPE = 0x4c; // s8
const FINISH_TRIGGERED = 0x8011adb4; // s32 gRaceFinishTriggered: -1 race done, 1 challenge done
const TRACKS_MODE = 0x800df4b8; // s32 gIsInTracksMode
const PLAYER_ID = 0x80121150; // u8[4] sPlayerID: logical player -> controller port
const RACE_START_TIMER = 0x8011d540; // s32 gRaceStartTimer: nonzero during the countdown

const OBJECT_RACER = 0x64; // Object.racer
const RACER_PLAYER_INDEX = 0x00; // s16: -1 = CPU
const RACER_CHARACTER = 0x03; // s8 characterId
const RACER_LAP_TIMES = 0x128; // s32[5], 60 ticks per second; humans only
const RACER_BANANAS = 0x185; // s8: bananas held; in battle, the racer's health
const RACER_LAP = 0x193; // s8: laps done; eggs hatched, or bananas in the treasure, in challenges
const RACER_FINISH_POSITION = 0x1ac; // s16, 1-based, 0 until placed
const RACER_POSITION = 0x1ae; // s16 racePosition: the live place the HUD shows
const RACER_VEHICLE = 0x1d6; // s8 vehicleID

const RACE_TYPES = new Map<number, 'race' | 'battle' | 'banana-challenge' | 'eggs'>([
  [0x00, 'race'],
  [0x40, 'battle'],
  [0x41, 'banana-challenge'],
  [0x42, 'eggs'],
]);
/**
 * gMapId for the Tracks-mode races and battle arenas. The ids are the ROM's
 * tracks_menu_ids table; the names are the ones the game shows for them.
 */
const MAPS = new Map<number, string>([
  [3, 'fossil-canyon'],
  [4, 'pirate-lagoon'],
  [5, 'ancient-lake'],
  [6, 'walrus-cove'],
  [7, 'hot-top-volcano'],
  [8, 'whale-bay'],
  [9, 'snowball-valley'],
  [10, 'crescent-island'],
  [11, 'fire-mountain'],
  [13, 'everfrost-peak'],
  [15, 'spaceport-alpha'],
  [17, 'spacedust-alley'],
  [18, 'greenwood-village'],
  [19, 'boulder-canyon'],
  [20, 'windmill-plains'],
  [25, 'smokey-castle'],
  [26, 'darkwater-beach'],
  [27, 'icicle-pyramid'],
  [28, 'frosty-village'],
  [29, 'jungle-falls'],
  [30, 'treasure-caves'],
  [31, 'haunted-woods'],
  [32, 'darkmoon-caverns'],
  [33, 'star-city'],
]);
/** characterId (enum Character in include/enums.h). */
const CHARACTERS = [
  'krunch',
  'bumper',
  'tiptup',
  'conker',
  'timber',
  'banjo',
  'drumstick',
  'pipsy',
  'tt',
  'diddy',
] as const;
const VEHICLES = ['car', 'hover', 'plane'] as const;
const ticksToMs = (ticks: number) => Math.round((ticks * 1000) / 60);

interface Racer {
  readonly racer: number;
  /** Logical player 0-3, or -1 for a CPU. */
  readonly index: number;
  /** Controller port for a human; 4 + the racer's slot for a CPU, so it never names a person. */
  readonly port: number;
}

/** Every racer's struct, or null while the racer objects aren't all there. */
const racers = (mem: Mem): Racer[] | null => {
  const array = mem.ptr(RACERS_BY_PORT);
  const count = mem.s32(NUM_RACERS);
  if (array === null || count < 2 || count > 8) return null;
  const out: Racer[] = [];
  for (let i = 0; i < count; i++) {
    const object = mem.ptr(array + 4 * i);
    const racer = object === null ? null : mem.ptr(object + OBJECT_RACER);
    if (racer === null) return null;
    const index = mem.s16(racer + RACER_PLAYER_INDEX);
    const human = index >= 0 && index <= 3;
    out.push({ racer, index: human ? index : -1, port: human ? mem.u8(PLAYER_ID + index) : 4 + i });
  }
  return out;
};

/** Polls the race leader must hold before it counts as a lead change (about half a second). */
const LEAD_HOLD = 4;

const names: GameNames = {
  game: 'Diddy Kong Racing',
  modes: {
    race: 'Race',
    battle: 'Battle',
    'banana-challenge': 'Banana Challenge',
    eggs: 'Egg Challenge',
    'adventure-race': 'Adventure race',
    'adventure-battle': 'Adventure battle',
    'adventure-banana-challenge': 'Adventure Banana Challenge',
    'adventure-eggs': 'Adventure Egg Challenge',
  },
  where: {
    'ancient-lake': 'Ancient Lake',
    'fossil-canyon': 'Fossil Canyon',
    'jungle-falls': 'Jungle Falls',
    'hot-top-volcano': 'Hot Top Volcano',
    'whale-bay': 'Whale Bay',
    'pirate-lagoon': 'Pirate Lagoon',
    'crescent-island': 'Crescent Island',
    'treasure-caves': 'Treasure Caves',
    'everfrost-peak': 'Everfrost Peak',
    'walrus-cove': 'Walrus Cove',
    'snowball-valley': 'Snowball Valley',
    'frosty-village': 'Frosty Village',
    'boulder-canyon': 'Boulder Canyon',
    'greenwood-village': 'Greenwood Village',
    'windmill-plains': 'Windmill Plains',
    'haunted-woods': 'Haunted Woods',
    'spacedust-alley': 'Spacedust Alley',
    'darkmoon-caverns': 'Darkmoon Caverns',
    'star-city': 'Star City',
    'spaceport-alpha': 'Spaceport Alpha',
    'fire-mountain': 'Fire Mountain',
    'darkwater-beach': 'Darkwater Beach',
    'icicle-pyramid': 'Icicle Pyramid',
    'smokey-castle': 'Smokey Castle',
  },
  characters: {
    krunch: 'Krunch',
    bumper: 'Bumper',
    tiptup: 'Tiptup',
    conker: 'Conker',
    timber: 'Timber',
    banjo: 'Banjo',
    drumstick: 'Drumstick',
    pipsy: 'Pipsy',
    tt: 'T.T.',
    diddy: 'Diddy',
  },
  setup: { vehicle: { car: 'Car', hover: 'Hovercraft', plane: 'Plane' } },
  moments: { lap: 'Lap', lead: 'Lead', finish: 'Finish' },
};

export const dkr: GameReader = {
  game: 'dkr',
  names,
  signature: DKR_V77_SIGNATURE,
  observe: (mem, memo) => {
    if (mem.s32(GAME_MODE) !== 0) return IDLE;
    const header = mem.ptr(LEVEL_HEADER);
    if (header === null) return IDLE;
    const kind = RACE_TYPES.get(mem.s8(header + HEADER_RACE_TYPE));
    if (!kind) return IDLE;
    const all = racers(mem);
    if (all === null) return IDLE;
    if (mem.s32(FINISH_TRIGGERED) === 0) return PLAY;

    const laps = mem.s8(header + HEADER_LAPS);
    const players: PlayerResult[] = [];
    const vehicles = new Set<number>();
    for (const { racer, index, port } of all) {
      if (index < 0) continue;
      const position = mem.s16(racer + RACER_FINISH_POSITION);
      const stats: Stats = {};
      if (kind === 'race') {
        // A racer given a place without reaching the last lap did not finish.
        // Taken at the first final read: the game keeps driving a DNF racer
        // on autopilot, and it may cross the line while the result settles.
        const key = `finished:${index}`;
        if (!memo.has(key)) memo.set(key, mem.s8(racer + RACER_LAP) >= laps ? 1 : 0);
        const finished = memo.get(key) === 1;
        stats.finished = finished ? 1 : 0;
        if (finished) {
          const times = [...Array(Math.min(laps, 5)).keys()].map((j) => mem.s32(racer + RACER_LAP_TIMES + 4 * j));
          stats.timeMs = ticksToMs(times.reduce((a, b) => a + b, 0));
          const run = times.filter((t) => t > 0);
          if (run.length > 0) stats.bestLapMs = ticksToMs(Math.min(...run));
        }
      } else if (kind === 'battle') {
        stats.bananasLeft = Math.max(0, mem.s8(racer + RACER_BANANAS));
        // Finalization also marks the survivor finished. Health identifies eliminations.
        stats.eliminated = stats.bananasLeft === 0 ? 1 : 0;
      } else if (kind === 'banana-challenge') {
        stats.bananas = mem.s8(racer + RACER_LAP);
      } else if (kind === 'eggs') {
        stats.eggs = mem.s8(racer + RACER_LAP);
      }
      vehicles.add(mem.s8(racer + RACER_VEHICLE));
      players.push({
        port,
        place: position >= 1 && position <= 8 ? position : null,
        team: null,
        character: CHARACTERS[mem.s8(racer + RACER_CHARACTER)] ?? null,
        stats,
      });
    }
    players.sort((a, b) => a.port - b.port);
    const tracks = mem.s32(TRACKS_MODE) === 1;
    // Each player picks a vehicle in Tracks mode; it's setup only when they all match.
    const [vehicle] = vehicles;
    const shared = vehicles.size === 1 && vehicle !== undefined ? VEHICLES[vehicle] : undefined;
    const result: MatchResult = {
      game: 'dkr',
      mode: tracks ? kind : `adventure-${kind}`,
      // A challenge (an arena) always has 4 racers, CPUs filling the seats,
      // and the game ranks all 4 before it sets gRaceFinishTriggered: the
      // last one standing in Battle, the first to 10 bananas or 3 eggs in the
      // others (objects.c, the challenge branch of the race-finish check).
      // Its 1st is the one it plays the victory music for.
      verified: tracks,
      where: MAPS.get(mem.s32(MAP_ID)) ?? null,
      players,
      winners: bestPlaced(players),
      summary: null,
    };
    return { phase: 'final', result: shared ? { ...result, setup: { vehicle: shared } } : result };
  },
  watch: (mem, seen, emit) => {
    const header = mem.ptr(LEVEL_HEADER);
    if (header === null || mem.s8(header + HEADER_RACE_TYPE) !== 0x00) return;
    const all = racers(mem);
    if (all === null) return;
    const map = mem.s32(MAP_ID);
    const countdown = mem.s32(RACE_START_TIMER) !== 0;
    // A new race before this one's result: another track or field, or the
    // countdown again after the start (restart from the pause menu). Not a
    // lap count going down: reversing back over the line does that mid-race
    // (racer.c's checkpoint handler), and watchLaps keeps each racer's best.
    if (seen.has('map') && (seen.get('map') !== map || seen.get('racers') !== all.length)) return 'restart';
    if (seen.get('started') === 1 && countdown) return 'restart';
    seen.set('map', map);
    seen.set('racers', all.length);
    if (!countdown) seen.set('started', 1);
    // Once the race is finalized, only the poll that saw it counts: it has the
    // last finisher's line. A DNF racer the game then drives on autopilot
    // isn't racing; observe keeps them a DNF too.
    const over = mem.s32(FINISH_TRIGGERED) !== 0;
    if (over) {
      if (seen.get('over') === 1) return;
      seen.set('over', 1);
    }
    watchLaps(mem, seen, emit, all, mem.s8(header + HEADER_LAPS));
    // The grid order isn't a lead; wait for the countdown to end.
    if (!countdown && !over) watchLead(mem, seen, emit, all);
  },
};

const watchLaps = (
  mem: Mem,
  seen: Map<string, number>,
  emit: (m: MomentDraft) => void,
  all: readonly Racer[],
  laps: number,
) => {
  for (const { racer, index, port } of all) {
    const lap = mem.s8(racer + RACER_LAP);
    const before = seen.get(`lap:${port}`);
    seen.set(`lap:${port}`, Math.max(lap, before ?? lap));
    // First look: a baseline, so a page that joins mid-race reports only what it sees.
    if (before === undefined || lap <= before || before >= laps) continue;
    for (let k = before + 1; k <= Math.min(lap, laps); k++) {
      // The game keeps lap times for humans only.
      const ticks = index >= 0 && k <= 5 ? mem.s32(racer + RACER_LAP_TIMES + 4 * (k - 1)) : 0;
      emit({ kind: 'lap', by: port, on: null, n: ticks > 0 ? ticksToMs(ticks) : null });
    }
    if (lap >= laps) {
      const place = mem.s16(racer + RACER_FINISH_POSITION);
      emit({ kind: 'finish', by: port, on: null, n: place >= 1 && place <= 8 ? place : null });
    }
  }
};

const watchLead = (mem: Mem, seen: Map<string, number>, emit: (m: MomentDraft) => void, all: readonly Racer[]) => {
  const first = all.filter(({ racer }) => mem.s16(racer + RACER_POSITION) === 1);
  const [only] = first;
  if (first.length !== 1 || !only) return;
  const leader = only.port;
  const current = seen.get('lead');
  if (leader === current) {
    seen.delete('next');
    return;
  }
  if (seen.get('next') !== leader) {
    seen.set('next', leader);
    seen.set('held', 1);
    return;
  }
  const held = (seen.get('held') ?? 0) + 1;
  seen.set('held', held);
  if (held < LEAD_HOLD) return;
  emit({ kind: 'lead', by: leader, on: current ?? null, n: null });
  seen.set('lead', leader);
  seen.delete('next');
};
