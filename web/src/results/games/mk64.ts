/**
 * Mario Kart 64 (USA). Addresses from n64decomp/mk64; verified on the USA ROM
 * in 2P/3P VS, 2P Battle and a whole 2P Grand Prix cup (docs/game-results.md).
 */
import type { Mem } from '../memory.ts';
import { bestPlaced, IDLE, PLAY } from '../reading.ts';
import type { GameNames, GameReader, MomentDraft, PlayerResult, Stats } from '../types.ts';

const GAMESTATE = 0x800dc50c; // s32 gGamestate: 4 = racing (and its results)
const RACE_STATE = 0x800dc510; // s32 gRaceState: 1-4 racing, 5 DONE, 7 quadrant results
const DEMO_MODE = 0x800dc51c; // u16 gDemoMode: 1 = attract demo
const MODE = 0x800dc53c; // s32 gModeSelection
const CC = 0x800dc548; // s32 gCCSelection: 0 50cc, 1 100cc, 2 150cc, 3 Extra (mirrored 150cc)
const COURSE = 0x800dc5a0; // s16 gCurrentCourseId
const PLAYER_COUNT = 0x8018edf3; // s8 gPlayerCount: humans, in slots 0..n-1
const CUP = 0x8018ee09; // s8 gCupSelection
const CUP_RACE = 0x8018ee0b; // s8 gCourseIndexInCup: 0-3
const WINNER = 0x800dc5e8; // s32 gPlayerWinningIndex (VS and Battle)
const PLAYER_AT_RANK = 0x80164360; // s16[8] gGPCurrentRacePlayerIdByRank
const LAPS = 0x80164390; // s32[8] gLapCountByPlayerId: -1 before the line, 3 = finished
const RANK = 0x801643b8; // s32[8] gGPCurrentRaceRankByPlayerId, 0-based
const LINE_TIME = 0x8015f898; // f32[8] gTimePlayerLastTouchedFinishLine, seconds
const HUD = 0x8018ca70; // playerHUD[4], 0x84 each
const HUD_SIZE = 0x84;
const HUD_FINISH_CS = 0x1c; // u32 lap3CompletionTime, centiseconds
const HUD_RACE_COMPLETE = 0x70; // s8 raceCompleteBool
const PLAYERS = 0x800f6990; // gPlayers[8], 0xDD8 each
const PLAYER_SIZE = 0xdd8;
const PLAYER_CHARACTER = 0x254; // u16 characterId
const BALLOONS = 0x8018d8c0; // s16[4] gPlayerBalloonCount: 2 = three balloons, -1 = none
const GP_POINTS = 0x8018d9c8; // s8[8] gGPPointsByCharacterId: the cup so far
const MENU_ITEMS = 0x8018d9e0; // MenuItem[32], 0x28 each: +0 s32 type, +4 s32 state
const MENU_ITEM_SIZE = 0x28;
const POINTS_ITEM = 0xab; // the Driver's Points screen's counter (menu_items.c func_800AC458)

const RACING = 4;
const LAST_LAP = 3;
const MODES = ['grand-prix', 'time-trials', 'versus', 'battle'] as const;
/** gCurrentCourseId (COURSES in include/course.h). */
const COURSES = [
  'mario-raceway',
  'choco-mountain',
  'bowsers-castle',
  'banshee-boardwalk',
  'yoshi-valley',
  'frappe-snowland',
  'koopa-troopa-beach',
  'royal-raceway',
  'luigi-raceway',
  'moo-moo-farm',
  'toads-turnpike',
  'kalimari-desert',
  'sherbet-land',
  'rainbow-road',
  'wario-stadium',
  'block-fort',
  'skyscraper',
  'double-deck',
  'dks-jungle-parkway',
  'big-donut',
] as const;
/** characterId (include/defines.h). */
const CHARACTERS = ['mario', 'luigi', 'yoshi', 'toad', 'dk', 'wario', 'peach', 'bowser'] as const;
const CUPS = ['mushroom-cup', 'flower-cup', 'star-cup', 'special-cup'] as const;
const CCS = [50, 100, 150, 'extra'] as const;
/** gGPPointRewards: points for 1st to 4th. */
const REWARDS = [9, 6, 3, 1] as const;

const characterOf = (mem: Mem, player: number): number => mem.u16(PLAYERS + PLAYER_SIZE * player + PLAYER_CHARACTER);

/**
 * Cup points by character once this race's points are in: the Driver's
 * Points screen adds them one at a time several seconds after the race, so
 * before it starts this is the earlier total plus this race's reward, and
 * once it's done it's the total itself. Taken at the first final read and
 * kept; null when that read lands while the screen is counting.
 */
const cupTotals = (mem: Mem, memo: Map<string, number>): number[] | null => {
  if (!memo.has('cup')) {
    let counter = -1;
    for (let j = 0; j < 32; j++) {
      const item = MENU_ITEMS + MENU_ITEM_SIZE * j;
      if (mem.s32(item) === POINTS_ITEM) counter = mem.s32(item + 4);
    }
    const totals = [...Array(8).keys()].map((c) => mem.s8(GP_POINTS + c));
    if (counter >= 3 && counter < 7) {
      memo.set('cup', 0);
    } else {
      if (counter < 3) {
        for (const [rank, points] of REWARDS.entries()) {
          const c = characterOf(mem, mem.s16(PLAYER_AT_RANK + 2 * rank));
          if (c >= 0 && c < 8) totals[c] = (totals[c] ?? 0) + points;
        }
      }
      memo.set('cup', 1);
      for (const [c, t] of totals.entries()) memo.set(`cup:${c}`, t);
    }
  }
  if (memo.get('cup') !== 1) return null;
  return [...Array(8).keys()].map((c) => memo.get(`cup:${c}`) ?? 0);
};

const f32 = (word: number): number => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, word);
  return view.getFloat32(0);
};
/** A line crossing time in centiseconds, truncated as the HUD does. */
const lineCs = (mem: Mem, player: number): number => Math.trunc(f32(mem.u32(LINE_TIME + 4 * player)) * 100);

/** Polls the race leader must hold before it counts as a lead change (about half a second). */
const LEAD_HOLD = 4;

const watchRace = (
  mem: Mem,
  seen: Map<string, number>,
  emit: (m: MomentDraft) => void,
  racers: number,
  over: boolean,
) => {
  const state = mem.s32(RACE_STATE);
  for (let p = 0; p < racers; p++) {
    const lap = mem.s32(LAPS + 4 * p);
    const best = seen.get(`lap:${p}`);
    if (best === undefined) {
      // First look at this racer: a baseline, so a page that joins mid-race
      // doesn't report laps it didn't see.
      seen.set(`lap:${p}`, lap);
      seen.set(`at:${p}`, lap >= 1 ? lineCs(mem, p) : 0);
      continue;
    }
    if (lap <= best || best >= LAST_LAP) continue;
    // A racer can back over the line and cross again; only a new best counts.
    seen.set(`lap:${p}`, lap);
    if (lap < 1) continue;
    const at = lineCs(mem, p);
    const lapCs = at - (seen.get(`at:${p}`) ?? 0);
    seen.set(`at:${p}`, at);
    emit({ kind: 'lap', by: p, on: null, n: lapCs > 0 && lap === best + 1 ? lapCs * 10 : null });
    if (lap >= LAST_LAP) {
      const rank = mem.s32(RANK + 4 * p);
      emit({ kind: 'finish', by: p, on: null, n: rank >= 0 && rank < 8 ? rank + 1 : null });
    }
  }
  if (state < 3 || over) return;
  const leader = mem.s16(PLAYER_AT_RANK);
  if (leader < 0 || leader >= racers) return;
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

const watchBattle = (mem: Mem, seen: Map<string, number>, emit: (m: MomentDraft) => void, humans: number) => {
  for (let p = 0; p < humans; p++) {
    const now = mem.s16(BALLOONS + 2 * p);
    const before = seen.get(`balloons:${p}`) ?? now;
    seen.set(`balloons:${p}`, now);
    // Who popped it isn't stored, so `by` stays null. n = balloons left.
    for (let k = before; k > now; k--) emit({ kind: 'pop', by: null, on: p, n: Math.max(k, 0) });
  }
};

const names: GameNames = {
  game: 'Mario Kart 64',
  modes: { 'grand-prix': 'Grand Prix', versus: 'VS', battle: 'Battle' },
  where: {
    'mario-raceway': 'Mario Raceway',
    'choco-mountain': 'Choco Mountain',
    'bowsers-castle': "Bowser's Castle",
    'banshee-boardwalk': 'Banshee Boardwalk',
    'yoshi-valley': 'Yoshi Valley',
    'frappe-snowland': 'Frappe Snowland',
    'koopa-troopa-beach': 'Koopa Troopa Beach',
    'royal-raceway': 'Royal Raceway',
    'luigi-raceway': 'Luigi Raceway',
    'moo-moo-farm': 'Moo Moo Farm',
    'toads-turnpike': "Toad's Turnpike",
    'kalimari-desert': 'Kalimari Desert',
    'sherbet-land': 'Sherbet Land',
    'rainbow-road': 'Rainbow Road',
    'wario-stadium': 'Wario Stadium',
    'block-fort': 'Block Fort',
    skyscraper: 'Skyscraper',
    'double-deck': 'Double Deck',
    'dks-jungle-parkway': "D.K.'s Jungle Parkway",
    'big-donut': 'Big Donut',
  },
  characters: {
    mario: 'Mario',
    luigi: 'Luigi',
    yoshi: 'Yoshi',
    toad: 'Toad',
    dk: 'D.K.',
    wario: 'Wario',
    peach: 'Peach',
    bowser: 'Bowser',
  },
  setup: {
    cc: { extra: 'Extra' },
    cup: {
      'mushroom-cup': 'Mushroom Cup',
      'flower-cup': 'Flower Cup',
      'star-cup': 'Star Cup',
      'special-cup': 'Special Cup',
    },
  },
  moments: { lap: 'Lap', lead: 'Lead', finish: 'Finish', pop: 'Balloon popped' },
};

export const mk64: GameReader = {
  game: 'mk64',
  names,
  // `sw zero, %lo(gRaceState)(at)` in the race reset path.
  signature: [
    [0x80002b48, 0x3c01800e],
    [0x80002b4c, 0xac20c510],
  ],
  observe: (mem, memo) => {
    if (mem.u16(DEMO_MODE) !== 0 || mem.s32(GAMESTATE) !== RACING) return IDLE;
    const mode = MODES[mem.s32(MODE)];
    if (!mode || mode === 'time-trials') return IDLE;
    const race = mem.s32(RACE_STATE);
    if (race >= 1 && race <= 4) return PLAY;
    if (race !== 5 && race !== 7) return IDLE;

    const humans = mem.s8(PLAYER_COUNT);
    if (humans < 1 || humans > 4) return IDLE;
    const where = COURSES[mem.s16(COURSE)] ?? null;
    const character = (p: number) => CHARACTERS[characterOf(mem, p)] ?? null;
    const players: PlayerResult[] = [];
    if (mode === 'battle') {
      const winner = mem.s32(WINNER);
      for (let p = 0; p < humans; p++) {
        players.push({
          port: p,
          place: p === winner ? 1 : null,
          team: null,
          character: character(p),
          stats: { balloons: Math.max(mem.s16(BALLOONS + 2 * p) + 1, 0) },
        });
      }
      return {
        phase: 'final',
        result: {
          game: 'mk64',
          mode,
          verified: true,
          where,
          players,
          winners: winner >= 0 && winner < humans ? [winner] : [],
          summary: null,
        },
      };
    }
    const cc = CCS[mem.s32(CC)];
    const setup: Record<string, string | number> = cc === undefined ? {} : { cc };
    const cup = mode === 'grand-prix' ? CUPS[mem.s8(CUP)] : undefined;
    const totals = cup ? cupTotals(mem, memo) : null;
    if (cup) {
      setup.cup = cup;
      setup.race = mem.s8(CUP_RACE) + 1;
    }
    for (let p = 0; p < humans; p++) {
      const rank = mem.s32(RANK + 4 * p);
      const hud = HUD + HUD_SIZE * p;
      const finished = mem.s8(hud + HUD_RACE_COMPLETE) === 1;
      const stats: Stats = { finished: finished ? 1 : 0 };
      // The last VS racer never crosses the line, so it has no time.
      if (finished) stats.timeMs = mem.u32(hud + HUD_FINISH_CS) * 10;
      const points = totals?.[characterOf(mem, p)];
      if (totals && points !== undefined) {
        stats.cupPoints = points;
        stats.cupPlace = 1 + totals.filter((t) => t > points).length;
      }
      players.push({
        port: p,
        place: rank >= 0 && rank < 8 ? rank + 1 : null,
        team: null,
        character: character(p),
        stats,
      });
    }
    return {
      phase: 'final',
      result: {
        game: 'mk64',
        mode,
        verified: true,
        where,
        setup,
        players,
        winners: bestPlaced(players),
        summary: null,
      },
    };
  },
  watch: (mem, seen, emit) => {
    if (mem.s32(GAMESTATE) !== RACING) return;
    const modeId = mem.s32(MODE);
    const mode = MODES[modeId];
    const humans = mem.s8(PLAYER_COUNT);
    if (humans < 1 || humans > 4) return;
    const race = mem.s32(RACE_STATE);
    const course = mem.s16(COURSE);
    // A new race before this one's result: another course or mode (quit and
    // picked again), or the countdown again after the start (Retry).
    if (seen.has('course') && (seen.get('course') !== course || seen.get('mode') !== modeId)) return 'restart';
    if (seen.get('started') === 1 && race >= 1 && race <= 2) return 'restart';
    seen.set('course', course);
    seen.set('mode', modeId);
    if (race >= 3) seen.set('started', 1);
    // Once the race is over, only the poll that saw it end counts: it has the
    // last finisher's line. Karts still driving after that (GP CPUs, a human
    // on autopilot) aren't racing any more.
    const over = race === 5 || race === 7;
    if (over) {
      if (seen.get('over') === 1) return;
      seen.set('over', 1);
    }
    if (mode === 'battle') watchBattle(mem, seen, emit, humans);
    // GP races eight karts; the CPUs fill the slots after the humans. VS has no CPUs.
    else if (mode === 'grand-prix') watchRace(mem, seen, emit, 8, over);
    else if (mode === 'versus') watchRace(mem, seen, emit, humans, over);
  },
};
