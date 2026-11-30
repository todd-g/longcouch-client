import { Memory, RAM, readKart, type Kart, type Point } from '../memory.ts';

// USA addresses from n64decomp/mk64, cpu_vehicles_camera_path.c and code_80057C60.c.
const PATH_INDEX = 0x801645b0;
const START_WINDOW = 0x801656f0;
const ACTORS = 0x8015f9b8;
const ACTOR_STRIDE = 0x70;
const PLAYER_COUNT = 0x8018edf3;
const CC_SELECTION = 0x800dc548;
const EXTRA = 3;

export const KART_EFFECTS = { hopping: 0x2, drifting: 0x10, miniTurbo: 0x100, star: 0x200, mushroom: 0x2000 } as const;

export interface TrackPath {
  id: number;
  points: readonly Point[];
  length: number;
}

export interface RacingKart extends Kart {
  progress: number;
  pathId: number;
  pathPoint: number;
  effects: number;
  driftAngle: number;
  driftState: number;
  driftCounter: number;
  retrieving: boolean;
}

export interface KartRaceFrame {
  frame: number;
  course: number;
  raceState: number;
  startWindow: boolean;
  /** Extra (mirrored 150cc): the course and everything on it is flipped left to right. */
  mirror?: boolean;
  kart: RacingKart;
  opponents: readonly RacingKart[];
  paths: readonly TrackPath[];
  objects: TrackObjects;
}

export interface TrackObjects {
  itemBoxes: readonly Point[];
  hazards: readonly TrackHazard[];
}

export interface TrackHazard extends Point {
  radius: number;
  crossing: boolean;
}

export const emptyTrackObjects: TrackObjects = { itemBoxes: [], hazards: [] };

const FRAPPE_SNOWLAND = 5;
/** A snowman's reach: a kart closer than about ten units to its spot hits it. */
const SNOWMAN_RADIUS = 26;
/**
 * Frappe Snowland's nineteen snowmen (src/data/some_data.c gSnowmanSpawns). They're course objects,
 * not actors, so readTrackObjects never sees them; they stand still, and one knocked flat is back
 * in a moment, so their spots are hazards all race.
 */
const SNOWMEN: readonly TrackHazard[] = (
  [
    [697, 0, -1684],
    [82, 0, -2245],
    [27, 5, -2067],
    [-656, 0, -1735],
    [-1497, 0, -83],
    [-1643, 0, -25],
    [-1547, 0, -20],
    [-1445, 0, -10],
    [-1502, 0, 61],
    [-1429, 0, 79],
    [-1586, 0, 71],
    [-1471, 0, 157],
    [-1539, 0, 175],
    [-1484, 0, 303],
    [-1442, 0, 358],
    [-1510, 0, 426],
    [-665, 0, 830],
    [-701, 3, 853],
    [-602, 0, 929],
  ] as const
).map(([x, y, z]) => ({ x, y, z, radius: SNOWMAN_RADIUS, crossing: false }));

/** Extra flips the course left to right, and the game spawns the snowmen mirrored with it. */
const MIRRORED_SNOWMEN = SNOWMEN.map((snowman) => ({ ...snowman, x: -snowman.x }));

/** Hazards a course always has that aren't in the actor list; in Extra the game spawns them mirrored. */
export const courseHazards = (course: number, mirror = false): readonly TrackHazard[] =>
  course === FRAPPE_SNOWLAND ? (mirror ? MIRRORED_SNOWMEN : SNOWMEN) : [];
// Actors that can block the track. Trees and other scenery sit outside the racing line.
const trackHazards = new Map([
  [5, 36],
  [6, 17],
  [9, 50],
  [10, 31],
  [13, 23],
  [15, 34],
  [16, 34],
  [17, 34],
  [18, 30],
  [36, 33],
  [39, 35],
  [40, 36],
  [43, 28],
]);

export function readTrackPaths(memory: Memory): TrackPath[] {
  const paths: TrackPath[] = [];
  for (let id = 0; id < 4; id++) {
    const address = memory.u32(RAM.paths + 4 * id);
    const count = memory.u16(RAM.pathCounts + 2 * id);
    if (count < 50 || count > 5000 || address < 0x80000000 || address + count * 8 > 0x80800000) continue;
    const points = Array.from({ length: count }, (_, index) => {
      const point = address + index * 8;
      return { x: memory.s16(point), y: memory.s16(point + 2), z: memory.s16(point + 4) };
    });
    const length = points.reduce((total, point, index) => {
      const end = points[(index + 1) % count]!;
      return total + Math.hypot(end.x - point.x, end.z - point.z);
    }, 0);
    if (length > count) paths.push({ id, points, length });
  }
  return paths;
}

function racingKart(memory: Memory, port: number): RacingKart {
  const player = RAM.players + RAM.playerStride * port;
  return {
    ...readKart(memory, port),
    progress: memory.f32(0x801644d0 + port * 4),
    pathId: memory.u16(PATH_INDEX + 2 * port),
    pathPoint: memory.u16(RAM.nearest + 2 * port),
    effects: memory.u32(player + 0xbc),
    driftAngle: memory.s16(player + 0xc0),
    driftState: memory.s16(player + 0x22a),
    driftCounter: memory.s16(player + 0x228),
    retrieving: !!(memory.u16(player + 0xca) & 0x8),
  };
}

export function readTrackObjects(memory: Memory): TrackObjects {
  const itemBoxes: Point[] = [];
  const hazards: TrackHazard[] = [];
  for (let slot = 0; slot < 100; slot++) {
    const actor = ACTORS + ACTOR_STRIDE * slot;
    const flags = memory.u16(actor + 2);
    if (!(flags & 0x8000)) continue;
    const type = memory.u16(actor);
    const state = memory.u16(actor + 6);
    if ((type === 12 && state === 2) || (type === 42 && state === 5)) {
      itemBoxes.push(memory.point(actor + 0x18));
      continue;
    }
    const radius = trackHazards.get(type);
    if (radius && flags & 0x4000 && (type !== 6 || state === 4) && (type !== 13 || state === 1)) {
      hazards.push({ ...memory.point(actor + 0x18), radius, crossing: type >= 15 && type <= 17 });
    }
  }
  return { itemBoxes, hazards };
}

export function readKartRace(
  memory: Memory,
  port: number,
  paths: readonly TrackPath[],
  frame: number,
  objects: TrackObjects = emptyTrackObjects,
): KartRaceFrame {
  const kart = racingKart(memory, port);
  const opponents: RacingKart[] = [];
  const count = memory.u32((PLAYER_COUNT & ~3) >>> 0) & 0xff;
  for (let other = 0; other < Math.min(count, 4); other++) {
    if (other !== port) {
      const opponent = racingKart(memory, other);
      if (opponent.type & 0x8000 && !opponent.retrieving && opponent.lap < 3) opponents.push(opponent);
    }
  }
  return {
    frame,
    course: memory.u16(RAM.course),
    raceState: memory.u32(RAM.raceState),
    startWindow: memory.u16(START_WINDOW) === 1,
    mirror: memory.u32(CC_SELECTION) === EXTRA,
    kart,
    opponents,
    paths,
    objects,
  };
}
