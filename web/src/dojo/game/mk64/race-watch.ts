import { Memory, RAM, readKart, type Point } from '../memory.ts';

/*
 * What a watcher reads of a Mario Kart 64 (USA) race each frame: every
 * kart's place on the track and what's happening to it, the race clock, and
 * the shells, bananas and fake boxes on the course with who threw them. Read
 * only, for the Dojo's recorder: no racer reads any of this back.
 *
 * Addresses and flags from n64decomp/mk64 (include/defines.h, include/
 * common_structs.h, include/actor_types.h, cpu_vehicles_camera_path.c),
 * checked live in tools/dojo/README.md's Mario Kart channel section.
 */

const ADDR = {
  mode: 0x800dc53c,
  cc: 0x800dc548,
  demo: 0x800dc51c,
  /** f32 gCourseCompletionPercentByPlayerId: laps done plus this lap's share, about −0.1 on the grid to 3+. */
  progress: 0x801644d0,
  /** s32 gGPCurrentRaceRankByPlayerId, 0-based. */
  rank: 0x801643b8,
  /** HUD lap3CompletionTime per player: the finish time in centiseconds. */
  hud: 0x8018ca70,
  actors: 0x8015f9b8,
} as const;
const HUD_SIZE = 0x84;
const HUD_FINISH_CS = 0x1c;
const ACTOR_SIZE = 0x70;
const ACTOR_COUNT = 100;

/** Player effects (defines.h): what's happening to a kart. */
export const EFFECT = {
  drifting: 0x10,
  bananaSpin: 0x80,
  miniTurbo: 0x100,
  star: 0x200,
  greenShellTumble: 0x400,
  mushroom: 0x2000,
  enemyBonk: 0x8000,
  terrainTumble: 0x10000,
  lightningStrike: 0x20000,
  reverse: 0x400000,
  crash: 0x1000000,
  hitByStar: 0x2000000,
  squish: 0x4000000,
  shrunk: 0x40000000,
  boo: 0x80000000,
} as const;

/** Player triggers (defines.h): set the frame something hits a kart, cleared once applied. */
export const TRIGGER = {
  banana: 0x1,
  highTumble: 0x2,
  lowTumble: 0x4,
  squish: 0x100,
  lightning: 0x4000,
  spinout: 0x200000,
  verticalTumble: 0x400000,
  hitByStar: 0x1000000,
  rocketStart: 0x2000000,
} as const;

/** The item ids (defines.h ITEM_*). */
export const ITEMS = [
  'none',
  'banana',
  'banana-bunch',
  'green-shell',
  'triple-green-shell',
  'red-shell',
  'triple-red-shell',
  'blue-shell',
  'lightning',
  'fake-item-box',
  'star',
  'boo',
  'mushroom',
  'double-mushroom',
  'triple-mushroom',
  'super-mushroom',
] as const;
export type ItemName = (typeof ITEMS)[number];

export type ProjectileKind = 'banana' | 'green-shell' | 'red-shell' | 'blue-shell' | 'fake-item-box';
/** gActorList types that can hit a kart and know who dropped or fired them. */
const PROJECTILES = new Map<number, ProjectileKind>([
  [6, 'banana'],
  [7, 'green-shell'],
  [8, 'red-shell'],
  [13, 'fake-item-box'],
  [41, 'blue-shell'],
]);

export interface KartLook {
  x: number;
  y: number;
  z: number;
  /** Radians, the racer's own convention (memory.ts readKart). */
  heading: number;
  /** km/h. */
  speed: number;
  /** −1 on the grid, 0 on the first lap, 3 once finished. */
  lap: number;
  /** 1 = in the lead. */
  rank: number;
  progress: number;
  /** ITEMS index. */
  item: number;
  effects: number;
  triggers: number;
  /** Lakitu is fishing it out. */
  lakitu: boolean;
  /** characterId. */
  character: number;
  /** Seconds on the race clock at its last finish-line crossing. */
  lineTime: number;
  /** Its finish time in centiseconds, 0 until it finishes. */
  finishCs: number;
}

export interface Projectile {
  kind: ProjectileKind;
  /** The port that fired or dropped it. */
  owner: number;
  state: number;
  x: number;
  y: number;
  z: number;
}

export interface RaceLook {
  /** In a VS race (not the menus or the attract demo). */
  racing: boolean;
  raceState: number;
  course: number;
  /** 0 50cc, 1 100cc, 2 150cc, 3 Extra. */
  cc: number;
  /** The race clock in seconds (zero through the countdown). */
  clock: number;
  karts: KartLook[];
  projectiles: Projectile[];
}

const RACING_SCENE = 4;
const VERSUS = 2;

function kartLook(memory: Memory, port: number): KartLook {
  const player = RAM.players + RAM.playerStride * port;
  const kart = readKart(memory, port);
  return {
    x: kart.x,
    y: kart.y,
    z: kart.z,
    heading: kart.heading,
    speed: kart.speed,
    lap: kart.lap,
    rank: memory.s32(ADDR.rank + 4 * port) + 1,
    progress: memory.f32(ADDR.progress + 4 * port),
    item: kart.item,
    effects: memory.u32(player + 0xbc),
    triggers: memory.u32(player + 0x0c),
    lakitu: !!(memory.u16(player + 0xca) & 0x8),
    character: memory.u16(player + 0x254),
    lineTime: memory.f32(RAM.finishTimes + 4 * port),
    finishCs: memory.u32(ADDR.hud + HUD_SIZE * port + HUD_FINISH_CS),
  };
}

export function readProjectiles(memory: Memory): Projectile[] {
  const out: Projectile[] = [];
  for (let slot = 0; slot < ACTOR_COUNT; slot++) {
    const actor = ADDR.actors + ACTOR_SIZE * slot;
    const word = memory.u32(actor);
    const type = word >>> 16;
    const kind = PROJECTILES.get(type);
    if (!kind || !(word & 0x8000)) continue;
    // A banana keeps its owner at 0x10, a fake box as a float at 0x24, a shell at 0x14.
    const owner =
      kind === 'banana'
        ? memory.s16(actor + 0x10)
        : kind === 'fake-item-box'
          ? Math.round(memory.f32(actor + 0x24))
          : memory.s16(actor + 0x14);
    if (owner < 0 || owner > 3) continue;
    const pos = memory.point(actor + 0x18);
    out.push({ kind, owner, state: memory.s16(actor + 6), x: pos.x, y: pos.y, z: pos.z });
  }
  return out;
}

/** A path's road edges, point for point with its centre line (path.h: gTrackLeftPaths, gTrackRightPaths). */
export interface TrackEdges {
  id: number;
  left: readonly Point[];
  right: readonly Point[];
}

const LEFT_PATHS = 0x80164560;
const RIGHT_PATHS = 0x80164570;

/** The left and right edges of each path readTrackPaths found; a path whose edges aren't loaded is left out. */
export function readTrackEdges(
  memory: Memory,
  paths: readonly { id: number; points: readonly Point[] }[],
): TrackEdges[] {
  const side = (table: number, id: number, count: number): Point[] | null => {
    const address = memory.u32(table + 4 * id);
    if (address < 0x80000000 || address + count * 8 > 0x80800000) return null;
    return Array.from({ length: count }, (_, index) => {
      const point = address + index * 8;
      return { x: memory.s16(point), y: memory.s16(point + 2), z: memory.s16(point + 4) };
    });
  };
  return paths.flatMap(({ id, points }) => {
    const left = side(LEFT_PATHS, id, points.length);
    const right = side(RIGHT_PATHS, id, points.length);
    return left && right ? [{ id, left, right }] : [];
  });
}

/** One look at the race, for four players. */
export function lookAtRace(memory: Memory, players = 4): RaceLook {
  const racing =
    memory.u32(RAM.gameState) === RACING_SCENE && memory.u16(ADDR.demo) === 0 && memory.u32(ADDR.mode) === VERSUS;
  return {
    racing,
    raceState: racing ? memory.u32(RAM.raceState) : 0,
    course: memory.u16(RAM.course),
    cc: memory.u32(ADDR.cc),
    clock: memory.f32(RAM.courseTimer),
    karts: racing ? Array.from({ length: players }, (_, port) => kartLook(memory, port)) : [],
    projectiles: racing ? readProjectiles(memory) : [],
  };
}
