/** Additions for an FPS. Existing battle/multi events still drive today's screen. All data is observer telemetry;
 * a pilot gets only its own FpsObservation. Unknown information is explicit. */
import type { ArenaMap, Hit } from './battle-types.ts';
import type { MultiBattleFinished } from './multi-types.ts';
import type { Pilot } from './types.ts';
import type { SkillLevel } from './game/ge/reflexes.ts';
export interface FpsMatchSetup {
  slot: number;
  port: number;
  character: { id: number; name: string };
  /** `start`/`name`: the Temple start pad (0–4) this port began on; `opening` names the
   * state (character order and P1's start pad). Optional for older recordings. */
  spawn: { x: number; y: number; z: number; tile: number; start?: number; name?: string; opening?: string };
  health: number;
  armour: number;
  handicap: number;
  controlStyle: number;
  autoaim: number;
  sight: number;
  pilot: Pilot;
  strategy: string | null;
  level?: SkillLevel;
  seed?: number;
  startDelayFrames?: number;
}
export interface FpsObservation {
  slot: number;
  currentArea?: string;
  seesOpponent: boolean;
  /** V6 reads the other split screen's current position and HUD. Null while they respawn. */
  opponent?: { slot?: number; at: { x: number; y: number; z: number }; area: string; summary: string } | null;
  track?: {
    lastSeen: string;
    radar: string;
    confidence: number;
    heading: number | null;
    predictedArea: string;
    stale: boolean;
    sound: string;
    /** Where the opponent was last seen (a Temple callout), null when never seen. */
    seenArea?: string | null;
    /** The remembered radar contact: world bearing (radians, 0 north, clockwise), its age and range. */
    radarBearing?: number | null;
    radarAgeMs?: number | null;
    radarRange?: 'close' | 'medium' | 'far' | null;
    /** The track's predicted position (y, the floor it's on, from timeline v3), null when it has none. */
    predictedAt?: { x: number; y?: number; z: number } | null;
  };
  /** The bot's own HUD: weapon, rounds in the gun and in reserve, health and armour (0–1). */
  own?: {
    weapon: string;
    loaded: number;
    reserve: number;
    health: number;
    armour: number;
    dead: boolean;
    /** Every gun it carries, so a pickup can be told from a switch. */
    owned?: string[];
  };
  lastSeen?: { x: number; y: number; z: number; ageMs: number } | null;
  radar?: { dx: number; dy: number; rim: boolean; floor: 'unknown' } | null;
  pickups: {
    id: number;
    available: boolean | null;
    observedAtTick: number | null;
    expectedReturnTick: number | null;
  }[];
}
export interface FpsScore {
  slot: number;
  score: number;
  kills: number;
  deaths: number;
  suicides: number;
  /** Kill matrix row, indexed by victim port. The diagonal counts suicides. */
  killTargets?: number[];
  /** Full-health-bar units, credited only with a RAM hit-register change. */
  damageDealt: number;
  unattributedDamageTaken: number;
  shots: number;
  hits: number;
  accuracy: number | null;
  visibleToOpponentMs: number;
  armourUptime: number;
  loopShare: number;
  reacquisitionMs: number[];
  weakenedKills: number;
  respawnKills: number;
  timedPickupArrivals: number;
  pickupArrivals: number;
  /** Observer measures of how the bot fights and moves (absent from older results). */
  habits?: FpsHabits;
}
export interface FpsHabits {
  /** Time the opponent was in our own view, and how much of it the trigger was held. */
  seenMs: number;
  seenTriggerMs: number;
  shotsWhileSeen: number;
  /** Both alive on one floor under 400 units apart with no shot of ours in the last second. */
  closeNoFireMs: number;
  engageMs: number;
  /** From a new sighting (after a second or more without one) to our first shot / first aim on. */
  sightToShotMs: number[];
  sightToAimMs: number[];
  /** Pickups whose model we were standing next to when it was taken. */
  pickupsCollected: number;
  gunAmmoCollected?: number;
  passedPickups?: number;
  passedPickupsReachedByOpponent?: number;
  passedPickupsTakenByOpponent?: number;
  onTopTurns?: number;
  loopBreaks?: number;
  sweeps: number;
  preAims: number;
  chaseBreaks?: number;
  /** Shots and hits credited by the game during mutual sight and recent fire from both sides. */
  shootOff?: FpsShootOff;
}
export interface FpsShootOff {
  shotsDealt: number;
  hitsDealt: number;
  shotsTaken: number;
  hitsTaken: number;
}
export interface FpsArena extends ArenaMap {
  tiles: { id: number; room: number; points: { x: number; y: number; z: number }[] }[];
  pickups: { id: number; kind: 'weapon' | 'ammo' | 'armour'; weapon: string | null; x: number; y: number; z: number }[];
}
export interface FpsFireStatus {
  visible: boolean;
  visibilityReason: string;
  yawError: number | null;
  pitchError: number | null;
  blockedBy: string | null;
  triggerHeld: boolean;
}
export interface FpsStatus {
  frame: number;
  tick: number;
  scores: FpsScore[];
  observations: FpsObservation[];
  plans: {
    slot: number;
    goal: string;
    phase?: 'ARM' | 'FIND' | 'ENGAGE';
    liveQuestions?: string[];
    strategy?: string | null;
    fire?: FpsFireStatus;
    destinationName?: string;
    decisionSeq?: number;
    candidate?: string;
    /** The pilot's current resource intent ("chase", "re-arm", "armour"). */
    resource?: string;
    action?: string;
    fundamentals?: string | null;
    /** The navigator's running counts: doors pressed, back-offs, routes set aside. */
    nav?: { doorPresses: number; recoveries: number; reroutes: number };
    route: number[];
    target: { x: number; y: number; z: number } | null;
    targetSlot: number | null;
  }[];
}
export interface FpsHit extends Hit {
  text: string;
  damage: number;
  attribution: 'ram-kill-matrix' | 'ram-hit-register' | 'unknown';
}
export interface FpsFinished {
  botVersion: number;
  termination?: 'native-game-over' | 'evaluation-time-limit';
  battle: MultiBattleFinished;
  scores: FpsScore[];
  setup: FpsMatchSetup[];
}
export interface FpsShot {
  frame: number;
  owner: number | null;
  weapon: string;
  kind: 'bullet' | 'explosion';
  x: number;
  y: number;
  z: number;
}
export interface FpsEvents {
  fpsSetup: FpsMatchSetup[];
  fpsShot: FpsShot;
  fpsArena: FpsArena;
  fps: FpsStatus;
  fpsHit: FpsHit;
  fpsFinished: FpsFinished;
}

export interface FpsObservable {
  readonly fpsVersion: 1;
  on<K extends keyof FpsEvents>(event: K, handler: (payload: FpsEvents[K]) => void): () => void;
}
export const isFpsObservable = (run: unknown): run is FpsObservable =>
  !!run &&
  typeof run === 'object' &&
  'fpsVersion' in run &&
  run.fpsVersion === 1 &&
  'on' in run &&
  typeof run.on === 'function';
