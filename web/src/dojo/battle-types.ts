/** The dojo's contract for arena battles: what the game side adds to types.ts for a game where karts fight instead of race. Plain JSON, like everything else here. */
import type { DojoEvents, DojoRun, DojoStats, Pilot } from './types.ts';

export type BalloonColor = 'red' | 'green' | 'yellow' | 'blue' | 'rainbow';

export interface Fighter {
  /** 0..3, stable for the round. */
  slot: number;
  /** Character name, e.g. "Diddy". */
  name: string;
  /** "bot" is the kart our pilot drives; the rest are the game's own CPU karts. */
  role: 'bot' | 'cpu';
  health: number;
  maxHealth: number;
  /** "none", "missile", "homing missile", "mine", "shield", "boost", "magnet". */
  weapon: string;
  ammo: number;
  shielded: boolean;
  out: boolean;
  /** 1..4 once decided, else null. */
  place: number | null;
  x: number;
  z: number;
  /** Radians, 0 = toward -z, clockwise positive seen from above. */
  heading: number;
  /** 0 ground, 1 middle, 2 top. */
  level: number;
  /** Height of the floor under it, where the game has floors at many heights (GoldenEye): observer data. */
  y?: number;
}

export interface Balloon { id: number; color: BalloonColor; x: number; z: number; level: number; ready: boolean }
export interface Shot {
  id: number;
  kind: 'missile' | 'homing missile' | 'mine';
  x: number;
  z: number;
  level: number;
  /** Fighter slots. */
  owner: number;
  target: number | null;
}

/** Sent once per round, before the first `battle` event. */
export interface ArenaMap {
  arena: string;
  nodes: { id: number; x: number; z: number; level: number }[];
  /** Pairs of node ids. */
  links: [number, number][];
}

export interface BattleStatus {
  frame: number;
  phase: 'booting' | 'menus' | 'countdown' | 'fighting' | 'finished';
  arena: string;
  roundTimeMs: number;
  fighters: Fighter[];
  balloons: Balloon[];
  shots: Shot[];
  /** What the pilot is doing right now, in plain words: "Going for a red balloon", "Second pass on the red", "Chasing Krunch", "Firing at Krunch". */
  goal: string;
  /** Node ids the bot intends to drive through next, nearest first. Empty when it has no route. */
  route: number[];
  /** Fighter slot the bot is after, or null. */
  targetSlot: number | null;
}

export interface Hit { frame: number; by: number | null; on: number; kind: string; healthLeft: number }
export interface BattleFinished {
  pilot: Pilot;
  arena: string;
  /** The bot's place, 1..4. */
  place: number;
  roundTimeMs: number;
  healthLeft: number;
  hitsLanded: number;
  hitsTaken: number;
  shotsFired: number;
  stats: DojoStats;
}

export interface DojoBattleEvents extends Omit<DojoEvents, 'race' | 'lap' | 'finished'> {
  arena: ArenaMap;
  battle: BattleStatus;
  hit: Hit;
  battleFinished: BattleFinished;
}

/** A run of a battle game. `mode` tells the page which screen to draw; a racing run has no `mode`. */
export interface DojoBattleRun extends Omit<DojoRun, 'on'> {
  readonly mode: 'battle';
  on<K extends keyof DojoBattleEvents>(event: K, handler: (payload: DojoBattleEvents[K]) => void): () => void;
}
