/** Mario Tennis (USA), SHA-1 999047f07cec931ffbdcc7b33b8502ef602807ee. See tools/dojo/TENNIS.md. */
import type { Memory, Point } from '../memory.ts';

export const TENNIS_RAM = {
  gameType: 0x80065248,
  doubles: 0x8006524f,
  court: 0x80065240,
  sets: 0x80065243,
  gamesPerSet: 0x80065244,
  slotPlayer: 0x80065234,
  slotPort: 0x80065238,
  character: 0x80065214,
  pointState: 0x80153420,
  server: 0x80153441,
  points: 0x8015344a,
  games: 0x8015344d,
  setsWon: 0x8015344f,
  aces: 0x80153454,
  doubleFaults: 0x8015345c,
  ballPosition: 0x8015b0e4,
  ballVelocity: 0x8015b0f0,
  ballState: 0x8015b160,
  bounceCount: 0x8015b168,
  ballStage: 0x8015b16c,
  lastHitter: 0x8015b16f,
  live: 0x8015b171,
  shotCode: 0x8015b1a0,
  flightTick: 0x8015b19c,
  niceServe: 0x80153530,
  smashPosition: 0x8015c734,
  smashTick: 0x8015c740,
  player: 0x80157008,
  playerStride: 0x1e8,
} as const;

/** Geometry in the reader's court units, from the shot-boundary routine in the USA ROM. */
export const TENNIS_COURT = {
  netZ: 0,
  baselineZ: 0x2caba / 256,
  serviceLineZ: 0x1818b / 256,
  singlesSidelineX: 0xf862 / 256,
  doublesSidelineX: 0x14aae / 256,
} as const;

export type TennisMemory = Pick<Memory, 'u32' | 's32' | 'f32'>;
export type TennisSlot = 0 | 1;

const units = 256;
const scoringOverlay = 0x800ef664;

export function tennisByte(memory: TennisMemory, address: number): number {
  return (memory.u32((address & ~3) >>> 0) >>> (24 - 8 * (address & 3))) & 0xff;
}

const slot = (value: number): TennisSlot | null => (value === 0 || value === 1 ? value : null);

function vector(read: (address: number) => number, address: number): Point {
  return { x: read(address) / units, y: read(address + 4) / units, z: read(address + 8) / units };
}

export interface TennisPlayer extends Point {
  readonly slot: TennisSlot;
  readonly port: number | null;
  readonly character: number;
  /** Body yaw in radians, zero points toward positive z. */
  readonly facing: number;
  readonly pose: number;
  readonly swing: 'idle' | 'windup' | 'swing' | 'other';
  readonly swingTicks: number;
  /** A game timing value observed rising during the windup. */
  readonly charge: number;
  /** The character-specific toss clock used by the native service check. */
  readonly servePeakTick: number;
}

export function readTennisPlayer(memory: TennisMemory, playerSlot: TennisSlot): TennisPlayer {
  const address = TENNIS_RAM.player + playerSlot * TENNIS_RAM.playerStride;
  const port = tennisByte(memory, TENNIS_RAM.slotPort + playerSlot);
  const player = tennisByte(memory, TENNIS_RAM.slotPlayer + playerSlot);
  const swing = memory.u32(address + 0x3c);
  return {
    ...vector((a) => memory.s32(a), address + 8),
    slot: playerSlot,
    port: port <= 3 ? port : null,
    character: player <= 3 ? memory.u32(TENNIS_RAM.character + player * 4) : -1,
    facing: memory.f32(address + 0x34),
    pose: memory.u32(address),
    swing: swing === 0 ? 'idle' : swing === 2 ? 'windup' : swing === 3 ? 'swing' : 'other',
    swingTicks: memory.u32(address + 0x40),
    charge: memory.f32(address + 0x140),
    servePeakTick: memory.u32(address + 0x198),
  };
}

export interface TennisBall extends Point {
  /** Simulation velocity in court units per ball update, not per video frame. */
  readonly velocity: Point;
  readonly bounces: number;
  readonly live: boolean;
  readonly phase: 'ready' | 'toss' | 'serve-flight' | 'rally' | 'dead';
  /** During a live flight. The field is recycled in the between-point scene. */
  readonly lastHitter: TennisSlot | null;
  /** Native shot code at contact. Several codes may belong to one shot family. */
  readonly shotCode: number | null;
  readonly tick: number;
  readonly niceServe: boolean;
}

export function readTennisBall(memory: TennisMemory): TennisBall {
  const state = memory.u32(TENNIS_RAM.ballState);
  const stage = tennisByte(memory, TENNIS_RAM.ballStage);
  const live = tennisByte(memory, TENNIS_RAM.live) === 1;
  let phase: TennisBall['phase'] = 'dead';
  if (state === 5 && stage === 4) phase = 'ready';
  else if (live && state === 4 && stage === 3) phase = 'toss';
  else if (live && state === 2 && stage === 0) phase = 'rally';
  else if (live && state === 2 && (stage === 1 || stage === 2)) phase = 'serve-flight';
  const inFlight = phase === 'serve-flight' || phase === 'rally';
  return {
    ...vector((a) => memory.s32(a), TENNIS_RAM.ballPosition),
    velocity: vector((a) => memory.f32(a), TENNIS_RAM.ballVelocity),
    bounces: memory.u32(TENNIS_RAM.bounceCount),
    live,
    phase,
    lastHitter: inFlight ? slot(tennisByte(memory, TENNIS_RAM.lastHitter)) : null,
    shotCode: inFlight ? memory.u32(TENNIS_RAM.shotCode) : null,
    tick: memory.u32(TENNIS_RAM.flightTick),
    niceServe: phase === 'serve-flight' && memory.u32(TENNIS_RAM.niceServe) === 1,
  };
}

export function readTennisMatch(memory: TennisMemory) {
  if (
    memory.u32(0x8012c240) !== 0x30a20100 ||
    memory.u32(scoringOverlay) !== 0x3c038015 ||
    memory.u32(scoringOverlay + 4) !== 0x8063344f ||
    memory.u32(TENNIS_RAM.gameType) !== 3 ||
    tennisByte(memory, TENNIS_RAM.doubles) !== 0
  ) {
    return null;
  }
  const pair = (address: number) => [tennisByte(memory, address), tennisByte(memory, address + 1)] as const;
  const ball = readTennisBall(memory);
  const players = [readTennisPlayer(memory, 0), readTennisPlayer(memory, 1)] as const;
  const servePose = ball.phase === 'ready' ? 2 : ball.phase === 'toss' ? 3 : null;
  // After a game change, the ordinary server byte can still name the other
  // slot. The active server's ready and toss poses follow the actual turn.
  const servingPlayer = players.find((player) => player.pose === servePose);
  const smashTick = memory.s32(TENNIS_RAM.smashTick);
  const smash =
    ball.phase === 'rally' && ball.tick >= 6 && smashTick >= 0 && smashTick + 5 >= ball.tick
      ? { ...vector((a) => memory.s32(a), TENNIS_RAM.smashPosition), tick: smashTick }
      : null;
  return {
    court: tennisByte(memory, TENNIS_RAM.court),
    sets: tennisByte(memory, TENNIS_RAM.sets),
    gamesPerSet: tennisByte(memory, TENNIS_RAM.gamesPerSet),
    pointState: memory.u32(TENNIS_RAM.pointState),
    server: servingPlayer?.slot ?? slot(tennisByte(memory, TENNIS_RAM.server)),
    ball,
    smash,
    players,
    points: pair(TENNIS_RAM.points),
    games: pair(TENNIS_RAM.games),
    setsWon: pair(TENNIS_RAM.setsWon),
    setScore: pair(0x801534fe),
  };
}

export type TennisMatch = NonNullable<ReturnType<typeof readTennisMatch>>;
