/**
 * Mario Golf (USA). The public decomp covers only libraries, so addresses come
 * from GameShark codes, the derailleur project and the game's own code (its
 * score-to-par routine), checked by RAM diffing and play on the USA ROM.
 * Verified for 2-player stroke-play rounds on Toad Highlands: 18 holes and
 * Front 9, with holes holed out and given up.
 *
 * A round is over when the hole index steps past the round's last hole: the
 * 9th for Front 9, the 18th for 18 holes and Back 9. Score to par is the
 * game's own sum, card minus par over every hole of the round, with par from
 * the game's course table (docs/game-results.md).
 */
import type { Mem } from '../memory.ts';
import { bestPlaced, IDLE, PLAY, rankBy } from '../reading.ts';
import type { GameNames, GameReader, PlayerResult } from '../types.ts';

const STATE = 0x801b6088; // u32: 3/4 hole intro, 6 playing, 7 between holes
const MODE = 0x801b608c; // u32: 0 = stroke play
const COURSE = 0x801b6094; // u32 course id, also the course table's index
const HOLE = 0x801b6098; // s32 current hole, 0-based; one past the round's last hole once it's done
const HOLE_SET = 0x801b60ac; // u32: 0 = 18 holes, 4 = Front 9, 2 = Back 9
const MINI_GOLF = 0x801b60c2; // s8: nonzero = the mini-golf courses' table (code read, not seen)
const FLAG_BYTE = 0x801052ff; // u8: bit 0x04 is game flag 0x3D, a two-hole round (code read, not seen)
const FLAG_TWO_HOLES = 0x04;
const PLAYER_COUNT = 0x80105b6b; // u8
const PLAYER = 0x801b71ec; // per-player block, 0xB8 each
const PLAYER_SIZE = 0xb8;
const PLAYER_CHARACTER = 0x01; // u8
const PLAYER_CPU = 0x02; // u8: nonzero = computer player
const PLAYER_PORT = 0x0b; // u8 controller port
const PLAYER_HANDICAP = 0x0d; // s8: the score-to-par routine's handicap (0 in every run)
const PLAYER_CARD = 0x0f; // u8 strokes on hole k at +2k, written at hole-out or give-up
const PLAYER_PUTTS = 0x10; // u8 putts on hole k at +2k: 0 holed from off the green, 0xFF not holed
const NOT_HOLED = 0xff;
// The course table, one 0xC8-byte entry per course: a 0x14-byte name, then
// 18 holes of 10 bytes (par, stroke index, three tee yardages, kind).
const COURSE_TABLE = 0x800c1420;
const COURSE_SIZE = 0xc8;
const HOLE_TABLE = 0x14;
const HOLE_SIZE = 10;
const HOLE_STROKE_INDEX = 1;

/** The six 18-hole courses: their ids index the course table, which names them. */
const COURSES = ['toad-highlands', 'koopa-park', 'shy-guy-desert', 'yoshis-island', 'boo-valley', 'marios-star'];

/** The Front 9 / 18 / Back 9 dial on Course Select, as the game counts holes from it. */
interface Round {
  /** The `holes` setup slug. */
  readonly holes: string;
  /** The round's first hole, 0-based. */
  readonly first: number;
  readonly count: number;
}
const ROUNDS = new Map<number, Round>([
  [0, { holes: '18-holes', first: 0, count: 18 }],
  [4, { holes: 'front-9', first: 0, count: 9 }],
  [2, { holes: 'back-9', first: 9, count: 9 }],
]);

/** Character ids (derailleur's enum); the ones on the starting roster were checked on the character screen. */
const CHARACTERS = [
  'plum',
  'charlie',
  'maple',
  'baby-mario',
  'luigi',
  'peach',
  'sonny',
  'wario',
  'harry',
  'mario',
  'yoshi',
  'donkey-kong',
  'bowser',
  'metal-mario',
  'kid',
  'sherry',
  'azalea',
  'joe',
] as const;

const names: GameNames = {
  game: 'Mario Golf',
  modes: { stroke: 'Stroke play' },
  where: {
    'toad-highlands': 'Toad Highlands',
    'koopa-park': 'Koopa Park',
    'shy-guy-desert': 'Shy Guy Desert',
    'yoshis-island': "Yoshi's Island",
    'boo-valley': 'Boo Valley',
    'marios-star': "Mario's Star",
  },
  setup: { holes: { '18-holes': '18 holes', 'front-9': 'Front 9', 'back-9': 'Back 9' } },
  characters: {
    plum: 'Plum',
    charlie: 'Charlie',
    maple: 'Maple',
    'baby-mario': 'Baby Mario',
    luigi: 'Luigi',
    peach: 'Peach',
    sonny: 'Sonny',
    wario: 'Wario',
    harry: 'Harry',
    mario: 'Mario',
    yoshi: 'Yoshi',
    'donkey-kong': 'Donkey Kong',
    bowser: 'Bowser',
    'metal-mario': 'Metal Mario',
    kid: 'Kid',
    sherry: 'Sherry',
    azalea: 'Azalea',
    joe: 'Joe',
  },
  moments: { hole: 'Hole', 'hole-in-one': 'Hole in one', birdie: 'Birdie', eagle: 'Eagle', 'hole-out': 'Holed out' },
};

const PLAYING = 6;
const BETWEEN_HOLES = 7;
const HOLES = 18;

/** The round being played, or null when the game counts its holes some way we haven't seen. */
const roundOf = (mem: Mem): Round | null =>
  mem.u8(FLAG_BYTE) & FLAG_TWO_HOLES ? null : (ROUNDS.get(mem.u32(HOLE_SET)) ?? null);

/** The course table's entry for this course, or null when its par isn't known (mini-golf, other ids). */
const courseEntry = (mem: Mem): number | null => {
  const course = mem.u32(COURSE);
  if (mem.s8(MINI_GOLF) !== 0 || course >= COURSES.length) return null;
  return COURSE_TABLE + COURSE_SIZE * course;
};
const holeEntry = (entry: number, k: number) => entry + HOLE_TABLE + HOLE_SIZE * k;

/**
 * Strokes the game takes off for a handicap on hole k, as its score-to-par
 * routine does (0x80052264): a stroke a hole per 18, and one more on holes
 * whose stroke index is within the rest. Zero without a handicap.
 */
const handicapStrokes = (mem: Mem, entry: number, k: number, handicap: number): number => {
  const whole = Math.trunc(-handicap / 18);
  const rest = handicap - 18 * Math.trunc(handicap / 18);
  return whole - (rest >= mem.s8(holeEntry(entry, k) + HOLE_STROKE_INDEX) ? 1 : 0);
};

const golfers = (mem: Mem) => {
  const n = mem.u8(PLAYER_COUNT);
  return n >= 1 && n <= 4 ? [...Array(n).keys()].map((i) => PLAYER + PLAYER_SIZE * i) : [];
};

const roundHoles = (round: Round) => [...Array(round.count).keys()].map((i) => round.first + i);

export const golf: GameReader = {
  game: 'mario-golf',
  names,
  // `lw v1, %lo(state)(v1)` in the round loop.
  signature: [
    [0x8002bf90, 0x3c03801b],
    [0x8002bf94, 0x8c636088],
  ],
  observe: (mem) => {
    if (mem.u32(MODE) !== 0) return IDLE;
    const state = mem.u32(STATE);
    if (state !== PLAYING && state !== BETWEEN_HOLES) return IDLE;
    const round = roundOf(mem);
    if (!round) return IDLE;
    const hole = mem.s32(HOLE);
    const end = round.first + round.count;
    if (hole >= round.first && hole < end) return PLAY;
    if (hole !== end || state !== BETWEEN_HOLES) return IDLE;

    const blocks = golfers(mem);
    if (blocks.length === 0) return IDLE;
    const entry = courseEntry(mem);
    const holes = roundHoles(round);
    let handicapped = false;
    const rows = blocks.map((block) => {
      const card = holes.map((k) => mem.u8(block + PLAYER_CARD + 2 * k));
      const handicap = mem.s8(block + PLAYER_HANDICAP);
      if (handicap !== 0) handicapped = true;
      // The game's score to par: every hole of the round, played or not.
      const toPar =
        entry === null
          ? null
          : holes.reduce(
              (sum, k, i) => sum + card[i]! - mem.u8(holeEntry(entry, k)) + handicapStrokes(mem, entry, k, handicap),
              0,
            );
      return {
        port: mem.u8(block + PLAYER_PORT),
        cpu: mem.u8(block + PLAYER_CPU) !== 0,
        character: CHARACTERS[mem.u8(block + PLAYER_CHARACTER)] ?? null,
        strokes: card.reduce((sum, s) => sum + s, 0),
        holes: card.filter((s) => s > 0).length,
        toPar,
      };
    });
    // The game ranks by score to par; without par, strokes rank the same way.
    const places = rankBy(
      rows.map((r) => r.toPar ?? r.strokes),
      'low',
    );
    // CPU golfers take places but aren't listed.
    const players: PlayerResult[] = rows.flatMap((r, i) =>
      r.cpu
        ? []
        : [
            {
              port: r.port,
              place: places[i] ?? null,
              team: null,
              character: r.character,
              stats:
                r.toPar === null
                  ? { strokes: r.strokes, holes: r.holes }
                  : { strokes: r.strokes, holes: r.holes, toPar: r.toPar },
            },
          ],
    );
    const course = mem.u32(COURSE);
    const setup =
      entry === null
        ? { holes: round.holes }
        : { holes: round.holes, par: holes.reduce((sum, k) => sum + mem.u8(holeEntry(entry, k)), 0) };
    return {
      phase: 'final',
      result: {
        game: 'mario-golf',
        mode: 'stroke',
        // A handicap changes the game's score to par in ways no run has checked.
        verified: !handicapped,
        where: mem.s8(MINI_GOLF) === 0 ? (COURSES[course] ?? null) : null,
        setup,
        players,
        winners: bestPlaced(players),
        summary: rows.map((r) => r.strokes).join('-'),
      },
    };
  },
  // A hole is done for a golfer when their scorecard entry for it fills in
  // (strokes, or 3x par when they give up). The first poll takes the
  // baseline. A new round that began without this one finishing (quit, then
  // another) shows as the hole index going back, a filled card emptying, or
  // a different number of golfers. Cards are final once the round is over.
  watch: (mem, seen, emit) => {
    const hole = mem.s32(HOLE);
    const blocks = golfers(mem);
    const cards = blocks.map((block) => [...Array(HOLES).keys()].map((k) => mem.u8(block + PLAYER_CARD + 2 * k)));
    const first = seen.size === 0;
    if (!first) {
      const emptied = cards.some((card, i) => card.some((strokes, k) => strokes < (seen.get(`c${i}:${k}`) ?? 0)));
      if (hole < (seen.get('hole') ?? 0) || seen.get('golfers') !== blocks.length || emptied) return 'restart';
    }
    seen.set('hole', hole);
    seen.set('golfers', blocks.length);
    const entry = courseEntry(mem);
    blocks.forEach((block, i) => {
      const human = mem.u8(block + PLAYER_CPU) === 0;
      const port = mem.u8(block + PLAYER_PORT);
      cards[i]?.forEach((strokes, k) => {
        const before = seen.get(`c${i}:${k}`);
        seen.set(`c${i}:${k}`, strokes);
        if (first || !human || before !== 0 || strokes === 0) return;
        emit({ kind: 'hole', by: port, on: null, n: strokes });
        const score = scoreOn(mem, entry, k, strokes, mem.u8(block + PLAYER_PUTTS + 2 * k));
        for (const kind of score) emit({ kind, by: port, on: null, n: k + 1 });
      });
    });
  },
};

/**
 * What a finished hole was, beyond its strokes, for the timeline, as the
 * game's own banners name it: a hole in one, an eagle or a birdie; and a ball
 * holed from off the green (no putts). n is the hole's number on the course.
 * Anything better than an eagle, other than an ace, was never made, so it
 * isn't named.
 */
const scoreOn = (mem: Mem, entry: number | null, k: number, strokes: number, putts: number): string[] => {
  if (putts === NOT_HOLED) return [];
  if (strokes === 1) return ['hole-in-one'];
  const kinds: string[] = [];
  if (entry !== null) {
    const toPar = strokes - mem.u8(holeEntry(entry, k));
    if (toPar === -1) kinds.push('birdie');
    if (toPar === -2) kinds.push('eagle');
  }
  if (putts === 0) kinds.push('hole-out');
  return kinds;
};
