import type {
  ArenaMap,
  Balloon,
  BalloonColor,
  BattleStatus,
  DojoBattleEvents,
  DojoBattleRun,
  Shot,
} from '../../battle-types.ts';
import type {
  BotResult,
  BotSetup,
  BotStatus,
  FromBot,
  MultiBattleFinished,
  MultiBattleStatus,
  MultiFighter,
  Strategy,
} from '../../multi-types.ts';
import type {
  Decision,
  DecisionSent,
  DojoStats,
  InputSource,
  PadButton,
  PadFrame,
  Pilot,
  QuestionResult,
  ReflexEvent,
} from '../../types.ts';
import { botColor } from '../duel.ts';
import { PAD_BUTTONS } from '../lamps.ts';
import { botSetup, setupLabel } from '../lineup.ts';
import {
  type BalloonSpot,
  PRACTICE_ARENA,
  SPAWNS,
  adjacency,
  createPracticeArena,
  nearestNode,
  practiceBalloons,
  shortestPath,
} from './arena.ts';
import { type BattleView, createBattleView } from './battle-view.ts';
import { clamp, createRandom, question, softmax, yesNo } from './shared.ts';

/*
 * The mock battle: one bot against three CPU karts on the practice pyramid
 * (or two bots against each other and two CPUs, multi-types.ts),
 * emitting exactly what the game side will (battle-types.ts), so the battle
 * screen can be built and reviewed without a ROM. The bot follows the owner's
 * recipe, "red, red, chase, shoot, repeat": the nearest red balloon, a second
 * pass over it for the homing missile, then the nearest kart, then fire. The
 * pilot's answers (Jev, Rules only, Random) pick the next move, the target
 * and when to fire; plain code steers along the arena's graph and hops an
 * incoming missile. The CPUs pick balloons, hunt each other and the bot, drop
 * mines and raise shields. Questions and answers are timed in frames, as in
 * the race mock (mock/run.ts).
 *
 * With two bots each has its own brain: pilot, strategy, questions, pad,
 * reflexes and numbers, every payload tagged with its kart's slot, and the
 * game area split top and bottom like the game's own two-player screen.
 * Jev's strategies (MOCK_STRATEGIES) lean its answers: the Hunter towards
 * the nearest kart, the Duelist towards the other bot and a shield against
 * its homing missile, the Opportunist towards the weakest kart and reds.
 */

/** The strategies the practice Jev plays, as a game would list them. */
export const MOCK_STRATEGIES: readonly Strategy[] = [
  { id: 'hunter', label: 'Hunter', blurb: 'Goes straight at the nearest kart and keeps firing.' },
  {
    id: 'duelist',
    label: 'Duelist',
    blurb: 'Treats the other bot as the real threat and shields against its homing missile.',
  },
  { id: 'opportunist', label: 'Opportunist', blurb: 'Picks on the weakest kart and fights for the balloons.' },
];
export const MOCK_BOT_COUNTS: readonly number[] = [1, 2];
const ONE_JEV: readonly BotSetup[] = [{ pilot: 'jev' }];

const FPS = 60;
const FRAME_MS = 1000 / FPS;
const ASK_EVERY = 7;
const TIMEOUT_MS = 450;
const MAX_HEALTH = 8;
const DAMAGE = 2;
const TOKEN_USD = 0.25 / 1e6; // a made-up rate: the mock's cost is illustrative only
const NAMES = ['Diddy', 'Krunch', 'Tiptup', 'Pipsy'];
const TURN = 0.075; // radians a frame at most
const PICKUP = 78;
const RESPAWN = 55;
const NEAR_GOAL = 380;
const DIRECT = 70; // a node counts as reached this close

type Move = 'get a red' | 'second red' | 'chase' | 'fire' | 'grab a shield';
const MOVES: readonly { name: Move; description: string }[] = [
  { name: 'get a red', description: 'Drive to the nearest red balloon: a missile.' },
  { name: 'second red', description: 'Turn back over the red just taken: two in a row make a homing missile.' },
  { name: 'chase', description: 'Go after the target.' },
  { name: 'fire', description: 'Fire at the target as soon as it is in front.' },
  { name: 'grab a shield', description: 'Drive to the nearest yellow balloon: a shield.' },
];

interface Answer {
  move: Move;
  /** Fighter slot. */
  target: number | null;
  fire: boolean;
}

interface Kart {
  slot: number;
  name: string;
  role: 'bot' | 'cpu';
  x: number;
  z: number;
  heading: number;
  /** Units a second; negative is reversing. */
  speed: number;
  top: number;
  level: number;
  /** The last node reached. */
  node: number;
  path: number[];
  health: number;
  weapon: string;
  ammo: number;
  shieldFrames: number;
  out: boolean;
  place: number | null;
  spin: number;
  // The CPU's own plan.
  wantColor: BalloonColor;
  thinkAt: number;
  cooldown: number;
}

interface LiveShot extends Shot {
  dx: number;
  dz: number;
  life: number;
  dodged: boolean;
  /** A mine can catch its owner only once it's armed. */
  armedAt: number;
}

interface LiveBalloon extends Balloon {
  node: number;
  backAt: number;
}

/** What the pilot is told, in words (the state a Decision carries). A type, not an interface, so it is a plain JSON record. */
type Seen = {
  frame: number;
  /** Two bots: the other one, by name. */
  otherBot?: string;
  health: string;
  holding: string;
  level: string;
  nearestRed: string;
  incoming: string;
  karts: { name: string; health: string; distance: string; direction: string; level: string; holding: string }[];
};

/** The stick this frame and who moved it. */
interface Stick {
  x: number;
  source: InputSource;
}

interface Pending {
  seq: number;
  frameSent: number;
  arriveFrame: number;
  latencyMs: number;
  fails: boolean;
  state: Seen;
  questions: QuestionResult[];
  answer: Answer;
}

type Listeners = { [K in keyof DojoBattleEvents]: Set<(payload: DojoBattleEvents[K]) => void> };

/** One of our bots: who drives it, what it decided, what it holds down, and its numbers. */
interface Brain {
  slot: number;
  pilot: Pilot;
  /** A MOCK_STRATEGIES id, read for Jev only. */
  strategy: string | null;
  goal: string;
  targetSlot: number | null;
  latched: Answer;
  latchedSeq: number;
  secondPass: { balloon: number; from: number } | null;
  firedAt: number;
  firedAtName: string;
  zFrames: number;
  zSource: InputSource;
  hopFrames: number;
  swerve: number;
  dodged: Set<number>;
  hitsLanded: number;
  hitsTaken: number;
  shotsFired: number;
  seq: number;
  pending: Pending[];
  applied: number;
  stale: number;
  failed: number;
  tokens: number;
  latencies: number[];
  answeredFrames: number[];
  reflexFrames: Uint8Array;
  held: Partial<Record<PadButton, InputSource>>;
}

const newBrain = (slot: number, setup: BotSetup): Brain => ({
  slot,
  pilot: setup.pilot,
  strategy: setup.strategy ?? null,
  goal: '',
  targetSlot: null,
  latched: { move: 'get a red', target: null, fire: false },
  latchedSeq: 0,
  secondPass: null,
  firedAt: -999,
  firedAtName: '',
  zFrames: 0,
  zSource: 'jev',
  hopFrames: 0,
  swerve: 0,
  dodged: new Set(),
  hitsLanded: 0,
  hitsTaken: 0,
  shotsFired: 0,
  seq: 0,
  pending: [],
  applied: 0,
  stale: 0,
  failed: 0,
  tokens: 0,
  latencies: [],
  answeredFrames: [],
  reflexFrames: new Uint8Array(300),
  held: {},
});

const wrap = (a: number): number => {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v < -Math.PI) v += Math.PI * 2;
  return v;
};
const bearing = (fromX: number, fromZ: number, toX: number, toZ: number): number =>
  Math.atan2(toX - fromX, -(toZ - fromZ));
const armed = (k: Kart): boolean => k.weapon === 'missile' || k.weapon === 'homing missile';
const distance = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
const bucket = (d: number): string => (d < 350 ? 'very close' : d < 700 ? 'close' : d < 1300 ? 'medium' : 'far');
const LEVELS = ['ground', 'middle', 'top'];

export interface MockBattleOptions {
  seed?: number;
  /** One entry per bot, slot order (default: one Jev bot). Two bots: payloads carry `slot`. */
  bots?: readonly BotSetup[];
}

/** The mock without a screen or a clock: tests step it frame by frame. */
export interface BattleSim extends DojoBattleRun {
  /** Steps `frames` frames now (a started sim only). */
  advance(frames: number): void;
}

/** The mock as the page uses it: drawn into `container`, stepped by requestAnimationFrame. */
export function createMockBattle(container: HTMLElement, options: MockBattleOptions = {}): DojoBattleRun {
  return createBattleSim({ ...options, view: createBattleView(container, createPracticeArena()), live: true });
}

export function createBattleSim(options: MockBattleOptions & { view?: BattleView; live?: boolean } = {}): BattleSim {
  const arena: ArenaMap = createPracticeArena();
  const adj = adjacency(arena);
  const nodeById = new Map(arena.nodes.map((n) => [n.id, n]));
  const spots: BalloonSpot[] = practiceBalloons();
  const listeners: Listeners = {
    pad: new Set(),
    decisionSent: new Set(),
    decision: new Set(),
    reflex: new Set(),
    stats: new Set(),
    arena: new Set(),
    battle: new Set(),
    hit: new Set(),
    battleFinished: new Set(),
  };
  const emit = <K extends keyof DojoBattleEvents>(event: K, payload: DojoBattleEvents[K]): void => {
    for (const handler of listeners[event]) handler(payload);
  };
  const view = options.view ?? null;
  const live = options.live === true;
  let random = createRandom(options.seed ?? Date.now());
  const gauss = (): number => (random() + random() + random() - 1.5) * 1.15;

  let setups: BotSetup[] = (options.bots?.length ? options.bots : ONE_JEV).slice(0, 2).map((b) => ({ ...b }));
  const multi = setups.length > 1;
  let brains: Brain[] = setups.map((setup, slot) => newBrain(slot, setup));
  const labelOf = (b: Brain): string => setupLabel(botSetup(b.pilot, b.strategy), MOCK_STRATEGIES);
  /** Payloads from one bot: tagged with its slot when there are two. */
  const tag = <T extends object>(b: Brain, payload: T): FromBot<T> => (multi ? { ...payload, slot: b.slot } : payload);
  let running = false;
  let raf = 0;
  let lastTick = 0;
  let carry = 0;

  // Round state.
  let frame = 0;
  let phase: BattleStatus['phase'] = 'booting';
  let phaseFrame = 0;
  let fightStart = 0;
  let endFrame = 0;
  let karts: Kart[] = [];
  let balloons: LiveBalloon[] = [];
  let shots: LiveShot[] = [];
  let shotSeq = 0;
  /** CPU slot:shot id pairs a CPU has already reacted to. */
  const noticed = new Set<string>();
  // Human keys.
  const keys = new Set<string>();
  let humanFire = false;
  let fpsFrames = 0;
  let fpsSince = 0;
  let gameFps = 0;

  const node = (id: number): { x: number; z: number; level: number } => nodeById.get(id) ?? { x: 0, z: 0, level: 0 };
  const lead = (): Brain => brains[0]!;
  const pressFor = (b: Brain, button: PadButton, source: InputSource): void => {
    b.held[button] = source;
  };

  const reset = (): void => {
    random = createRandom((options.seed ?? Date.now()) + frame);
    frame = 0;
    phase = 'booting';
    phaseFrame = 0;
    fightStart = 0;
    endFrame = 0;
    karts = NAMES.map((name, slot) => {
      const spawn = SPAWNS[slot]!;
      const at = node(spawn.node);
      return {
        slot,
        name,
        role: slot < brains.length ? 'bot' : 'cpu',
        x: at.x,
        z: at.z,
        heading: spawn.heading,
        speed: 0,
        top: slot < brains.length ? 540 : 460 + random() * 50,
        level: at.level,
        node: spawn.node,
        path: [],
        health: MAX_HEALTH,
        weapon: 'none',
        ammo: 0,
        shieldFrames: 0,
        out: false,
        place: null,
        spin: 0,
        wantColor: 'red',
        thinkAt: 0,
        cooldown: 0,
      };
    });
    balloons = spots.map((spot) => {
      const at = node(spot.node);
      return {
        id: spot.id,
        color: spot.color,
        x: at.x,
        z: at.z,
        level: at.level,
        ready: true,
        node: spot.node,
        backAt: 0,
      };
    });
    shots = [];
    shotSeq = 0;
    noticed.clear();
    brains = setups.map((setup, slot) => newBrain(slot, setup));
  };

  const setPhase = (next: BattleStatus['phase']): void => {
    phase = next;
    phaseFrame = frame;
  };

  const reflex = (b: Brain, name: string, detail: string): void =>
    emit('reflex', tag<ReflexEvent>(b, { frame, name, detail }));
  const kartOf = (b: Brain): Kart => karts[b.slot]!;
  const brainOf = (slot: number): Brain | undefined => brains.find((b) => b.slot === slot);
  const isBot = (slot: number): boolean => slot < brains.length;
  const alive = (): Kart[] => karts.filter((k) => !k.out);
  const others = (k: Kart): Kart[] => karts.filter((o) => o !== k && !o.out);
  const nearestOf = (k: Kart, list: readonly Kart[]): Kart | null =>
    list.reduce<Kart | null>((best, o) => (!best || distance(k, o) < distance(k, best) ? o : best), null);

  // ── Driving ─────────────────────────────────────────────────────────────

  /** Turns toward a point and drives at it; returns the heading error, for the stick. */
  const steer = (k: Kart, tx: number, tz: number, cap = k.top): number => {
    const err = wrap(bearing(k.x, k.z, tx, tz) - k.heading);
    k.heading = wrap(k.heading + clamp(err, -TURN, TURN));
    const want = cap * (1 - 0.55 * Math.min(1, Math.abs(err) / 1.4));
    k.speed += (want - k.speed) * 0.07;
    return err;
  };

  /** Backs toward a point, nose away from it. */
  const reverse = (k: Kart, tx: number, tz: number): number => {
    const err = wrap(bearing(k.x, k.z, tx, tz) + Math.PI - k.heading);
    k.heading = wrap(k.heading + clamp(err, -TURN * 0.5, TURN * 0.5));
    k.speed += (-k.top * 0.45 - k.speed) * 0.12;
    return -err;
  };

  const pathLength = (from: { x: number; z: number }, ids: readonly number[]): number => {
    let total = 0;
    let at = from;
    for (const id of ids) {
      const n = node(id);
      total += distance(at, n);
      at = n;
    }
    return total;
  };

  /** Along the graph to a point on a level; the last stretch straight at it. */
  const driveTo = (k: Kart, gx: number, gz: number, glevel: number, cap = k.top): number => {
    const goalNode = nearestNode(arena, gx, gz, glevel);
    if (k.level === glevel && (k.node === goalNode || Math.hypot(gx - k.x, gz - k.z) < NEAR_GOAL)) {
      k.path = [];
      return steer(k, gx, gz, cap);
    }
    // From the node behind or the one ahead, whichever is the shorter way round.
    const starts = [k.node, ...(k.path[0] !== undefined ? [k.path[0]] : [])];
    let best: number[] = [];
    let bestLength = Infinity;
    for (const start of starts) {
      const rest = shortestPath(adj, start, goalNode);
      const ids = start === k.node && rest.length ? rest : [start, ...rest];
      const length = pathLength(k, ids);
      if (length < bestLength) {
        bestLength = length;
        best = ids;
      }
    }
    if (best[0] === k.node && distance(k, node(k.node)) < DIRECT) best = best.slice(1);
    k.path = best;
    const next = best[0];
    if (next === undefined) return steer(k, gx, gz, cap);
    const n = node(next);
    if (distance(k, n) < DIRECT) {
      k.node = next;
      k.level = n.level;
      k.path = best.slice(1);
    }
    const aim = node(k.path[0] ?? next);
    return steer(k, aim.x, aim.z, cap);
  };

  const move = (k: Kart): void => {
    if (k.spin > 0) {
      k.spin--;
      k.heading = wrap(k.heading + 0.32);
      k.speed *= 0.9;
    }
    k.x += (Math.sin(k.heading) * k.speed) / FPS;
    k.z -= (Math.cos(k.heading) * k.speed) / FPS;
    // The outer wall.
    k.x = clamp(k.x, -1190, 1190);
    k.z = clamp(k.z, -1190, 1190);
    if (k.shieldFrames > 0) k.shieldFrames--;
    if (k.cooldown > 0) k.cooldown--;
  };

  /** Karts that meet bounce apart, so two can't circle on the same spot for ever. */
  const bump = (): void => {
    for (const a of karts) {
      for (const b of karts) {
        if (a.slot >= b.slot || a.out || b.out || a.level !== b.level) continue;
        const d = distance(a, b);
        if (d >= 80 || d === 0) continue;
        const push = (80 - d) / 2;
        const nx = (a.x - b.x) / d;
        const nz = (a.z - b.z) / d;
        a.x += nx * push;
        a.z += nz * push;
        b.x -= nx * push;
        b.z -= nz * push;
        a.speed *= 0.6;
        b.speed *= 0.6;
      }
    }
  };

  // ── Balloons and weapons ────────────────────────────────────────────────

  const nearestBalloon = (k: Kart, color: BalloonColor, readyOnly: boolean): LiveBalloon | null => {
    let best: LiveBalloon | null = null;
    let bestD = Infinity;
    for (const b of balloons) {
      if (b.color !== color || (readyOnly && !b.ready)) continue;
      const d = distance(k, b) + (b.level !== k.level ? 900 * Math.abs(b.level - k.level) : 0);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  };

  const pickUp = (k: Kart, b: LiveBalloon): void => {
    b.ready = false;
    b.backAt = frame + RESPAWN;
    if (b.color === 'red') {
      if (k.weapon === 'missile' || k.weapon === 'homing missile') k.weapon = 'homing missile';
      else k.weapon = 'missile';
      k.ammo = 1;
      const brain = brainOf(k.slot);
      if (brain && k.weapon === 'missile' && brain.pilot !== 'human' && brain.latched.move !== 'chase')
        brain.secondPass = { balloon: b.id, from: frame };
      if (brain && k.weapon === 'homing missile') brain.secondPass = null;
    } else if (b.color === 'green') {
      k.weapon = 'mine';
      k.ammo = 1;
    } else if (b.color === 'yellow') {
      k.weapon = 'shield';
      k.ammo = 1;
    }
    if (k.role === 'cpu') k.thinkAt = frame + 20;
  };

  const fire = (k: Kart, target: Kart | null): void => {
    const kind = k.weapon === 'homing missile' ? 'homing missile' : 'missile';
    shots.push({
      id: ++shotSeq,
      kind,
      x: k.x + Math.sin(k.heading) * 60,
      z: k.z - Math.cos(k.heading) * 60,
      level: k.level,
      owner: k.slot,
      target: target?.slot ?? null,
      dx: Math.sin(k.heading),
      dz: -Math.cos(k.heading),
      life: kind === 'homing missile' ? 170 : 80,
      dodged: false,
      armedAt: frame,
    });
    k.weapon = 'none';
    k.ammo = 0;
    const brain = brainOf(k.slot);
    if (brain) brain.shotsFired++;
  };

  const dropMine = (k: Kart): void => {
    shots.push({
      id: ++shotSeq,
      kind: 'mine',
      x: k.x - Math.sin(k.heading) * 80,
      z: k.z + Math.cos(k.heading) * 80,
      level: k.level,
      owner: k.slot,
      target: null,
      dx: 0,
      dz: 0,
      life: 900,
      dodged: false,
      armedAt: frame + 45,
    });
    k.weapon = 'none';
    k.ammo = 0;
    const brain = brainOf(k.slot);
    if (brain) brain.shotsFired++;
  };

  const raiseShield = (k: Kart): void => {
    k.shieldFrames = 150;
    k.weapon = 'none';
    k.ammo = 0;
  };

  const knockOut = (k: Kart): void => {
    k.out = true;
    k.speed = 0;
    k.place = alive().length + 1;
  };

  const hit = (on: Kart, shot: LiveShot): void => {
    if (on.shieldFrames > 0) return;
    on.health = Math.max(0, on.health - DAMAGE);
    on.spin = 48;
    emit('hit', { frame, by: shot.owner, on: on.slot, kind: shot.kind, healthLeft: on.health });
    const by = brainOf(shot.owner);
    if (by && on.slot !== shot.owner) by.hitsLanded++;
    const taken = brainOf(on.slot);
    if (taken) taken.hitsTaken++;
    if (on.health <= 0) knockOut(on);
  };

  // ── Questions ───────────────────────────────────────────────────────────

  /** The recipe, as plain rules: red, red, chase, shoot. */
  const rulesMoveOf = (b: Brain): Move => {
    const me = kartOf(b);
    if (b.secondPass) return 'second red';
    if (!armed(me)) return 'get a red';
    const target = nearestOf(me, others(me));
    if (target && inRange(me, target)) return 'fire';
    return 'chase';
  };

  const inRange = (k: Kart, target: Kart): boolean => {
    const homing = k.weapon === 'homing missile';
    const err = Math.abs(wrap(bearing(k.x, k.z, target.x, target.z) - k.heading));
    return distance(k, target) < (homing ? 950 : 620) && err < (homing ? 1.1 : 0.32);
  };

  const ask = (b: Brain): void => {
    const me = kartOf(b);
    const pilot = b.pilot;
    const foes = others(me);
    if (!foes.length) return;
    const red = nearestBalloon(me, 'red', true);
    const incoming = shots.find((s) => s.target === me.slot && s.kind !== 'mine' && distance(s, me) < 700);
    const rival = brains.map(kartOf).find((k) => k !== me && !k.out) ?? null;
    const state: Seen = {
      frame,
      health: `${me.health}/${MAX_HEALTH}`,
      holding: me.weapon,
      level: LEVELS[me.level] ?? 'ground',
      nearestRed: red ? bucket(distance(me, red)) : 'none ready',
      incoming: incoming ? `${incoming.kind}, ${bucket(distance(incoming, me))}` : 'none',
      karts: foes.map((f) => {
        const turn = wrap(bearing(me.x, me.z, f.x, f.z) - me.heading);
        return {
          name: f.name,
          health: `${f.health}/${MAX_HEALTH}`,
          distance: bucket(distance(me, f)),
          direction: Math.abs(turn) < 0.5 ? 'ahead' : Math.abs(turn) > 2.4 ? 'behind' : turn > 0 ? 'right' : 'left',
          level: f.level === me.level ? 'same level' : f.level > me.level ? 'above' : 'below',
          holding: f.weapon,
        };
      }),
    };
    if (multi && rival) state.otherBot = rival.name;
    const rules = rulesMoveOf(b);
    const nearest = nearestOf(me, foes);
    const strategy = b.strategy;
    const weakest = foes.reduce<Kart | null>((w, f) => (!w || f.health < w.health ? f : w), null);
    const rivalHoming = !!rival && (rival.weapon === 'homing missile' || incoming?.owner === rival.slot);
    let moveP: number[];
    let targetP: number[];
    let fireP: number;
    if (pilot === 'random') {
      moveP = MOVES.map(() => 1 / MOVES.length);
      targetP = foes.map(() => 1 / foes.length);
      fireP = 0.5;
    } else if (pilot === 'script') {
      moveP = MOVES.map((m) => (m.name === rules ? 1 : 0));
      targetP = foes.map((f) => (f === nearest ? 1 : 0));
      fireP = rules === 'fire' ? 1 : 0;
    } else {
      const lean = (m: Move): number => {
        if (strategy === 'hunter') return m === 'chase' && armed(me) ? 1 : m === 'grab a shield' ? -0.8 : 0;
        if (strategy === 'duelist') return m === 'grab a shield' && rivalHoming && me.shieldFrames === 0 ? 2.4 : 0;
        if (strategy === 'opportunist')
          return m === 'get a red' && me.weapon !== 'homing missile' ? 0.9 : m === 'chase' && armed(me) ? 0.3 : 0;
        return 0;
      };
      moveP = softmax(
        MOVES.map(
          (m) =>
            (m.name === rules ? 2.6 : 0) +
            (m.name === 'grab a shield' && me.health <= 4 ? 0.9 : 0) +
            (m.name === 'chase' && armed(me) ? 0.6 : 0) +
            lean(m.name) +
            gauss() * 0.45,
        ),
      );
      const reach = strategy === 'hunter' ? 260 : strategy === 'opportunist' ? 900 : strategy === 'duelist' ? 800 : 450;
      targetP = softmax(
        foes.map(
          (f) =>
            -distance(me, f) / reach +
            (f.health <= 4 ? 0.7 : 0) +
            (f.slot === b.latched.target ? 0.5 : 0) +
            (strategy === 'duelist' && f === rival ? 3.2 : 0) +
            (strategy === 'opportunist' && f === weakest ? 1.8 : 0) +
            gauss() * 0.3,
        ),
      );
      const close = nearest ? clamp(1 - distance(me, nearest) / 900, 0, 1) : 0;
      fireP = clamp(1 / (1 + Math.exp(-(armed(me) ? 5 * close - 1.2 : -3) - gauss() * 0.5)), 0.02, 0.98);
    }
    const q1 = question('move', 'Next move', 'What should the bot do next?', MOVES, moveP);
    const targetOptions = foes.map((f) => ({ name: f.name, description: `Go after ${f.name}.` }));
    const q2 = question('target', 'Target', 'Which kart should the bot go after?', targetOptions, targetP);
    const q3 = yesNo('fire', 'Fire now', 'Should the bot fire the moment the target is in front?', fireP);
    if (pilot === 'random') {
      const pick = <T extends string>(names: readonly { name: T }[]): T =>
        names[Math.floor(random() * names.length)]!.name;
      q1.result.picked = q1.picked = pick(MOVES);
      q2.result.picked = q2.picked = pick(targetOptions);
      q3.picked = random() < 0.5 ? 'yes' : 'no';
    }
    const answer: Answer = {
      move: q1.picked,
      target: foes.find((f) => f.name === q2.picked)?.slot ?? null,
      fire: q3.picked === 'yes',
    };
    let latencyMs: number;
    let fails = false;
    if (pilot === 'jev') {
      latencyMs = clamp(Math.exp(Math.log(strategy === 'duelist' ? 190 : 170) + gauss() * 0.42), 80, 640);
      if (latencyMs > TIMEOUT_MS) {
        fails = true;
        latencyMs = TIMEOUT_MS;
      } else if (random() < 0.012) fails = true;
    } else latencyMs = 0.2 + random() * 0.6;
    b.seq++;
    const seq = b.seq;
    b.pending.push({
      seq,
      frameSent: frame,
      arriveFrame: frame + Math.max(1, Math.round(latencyMs / FRAME_MS)),
      latencyMs,
      fails,
      state,
      questions: [q1.result, q2.result, q3],
      answer,
    });
    emit('decisionSent', tag<DecisionSent>(b, { seq, frame, sentAtMs: performance.now() }));
  };

  const deliver = (b: Brain): void => {
    if (!b.pending.length) return;
    const due = b.pending.filter((p) => p.arriveFrame <= frame);
    if (!due.length) return;
    b.pending = b.pending.filter((p) => p.arriveFrame > frame);
    const pilot = b.pilot;
    for (const p of due) {
      const inputTokens = pilot === 'jev' ? Math.round(JSON.stringify(p.state).length / 3.6) + 248 : 0;
      b.tokens += inputTokens;
      let status: Decision['status'];
      if (p.fails) status = 'failed';
      else if (p.seq < b.latchedSeq) status = 'stale';
      else status = 'applied';
      if (status === 'applied') {
        b.latched = p.answer;
        b.latchedSeq = p.seq;
        b.applied++;
      } else if (status === 'stale') b.stale++;
      else b.failed++;
      if (status !== 'failed') b.latencies.push(p.latencyMs);
      if (b.latencies.length > 60) b.latencies.shift();
      b.answeredFrames.push(frame);
      const targetName = karts.find((k) => k.slot === p.answer.target)?.name ?? 'nobody';
      const decision: Decision = {
        seq: p.seq,
        frameSent: p.frameSent,
        frameAnswered: frame,
        latencyMs: Math.round(p.latencyMs),
        status,
        pilot,
        state: p.state,
        questions: p.questions,
        summary:
          status === 'failed'
            ? 'no answer (timed out)'
            : `${p.answer.move} · ${targetName} · ${p.answer.fire ? 'fire now' : 'hold fire'}`,
        inputTokens,
      };
      emit('decision', tag(b, decision));
    }
  };

  // ── The bot ─────────────────────────────────────────────────────────────

  /** One frame of the bot; returns the stick and who moved it. */
  const driveBot = (b: Brain): Stick => {
    const me = kartOf(b);
    if (me.out) {
      b.goal = '';
      b.targetSlot = null;
      return { x: 0, source: 'script' };
    }
    const pilot = b.pilot;
    const source: InputSource = pilot;
    const foes = others(me);
    if (pilot === 'human') return driveHuman(b, me, foes);
    let { goal, targetSlot, secondPass, firedAt, firedAtName, zFrames, zSource, hopFrames, swerve } = b;
    const latched = b.latched;
    const dodgedShots = b.dodged;
    const rulesMove = (): Move => rulesMoveOf(b);
    let err = 0;
    let stickSource: InputSource = 'script';
    let reversing = false;
    const answer: Answer =
      pilot === 'script'
        ? { move: rulesMove(), target: nearestOf(me, foes)?.slot ?? null, fire: rulesMove() === 'fire' }
        : latched;
    const target =
      foes.find((f) => f.slot === answer.target) ??
      (answer.move === 'chase' || answer.move === 'fire' ? nearestOf(me, foes) : null);
    targetSlot = target?.slot ?? nearestOf(me, foes)?.slot ?? null;
    const fallbackTarget = target ?? nearestOf(me, foes);

    if (secondPass) {
      // The code's own move: past the balloon, then back over it once it's up again.
      const b = balloons[secondPass.balloon]!;
      const since = frame - secondPass.from;
      goal = 'Second pass on the red';
      me.path = [];
      if (since < 16) err = steer(me, me.x + Math.sin(me.heading) * 400, me.z - Math.cos(me.heading) * 400);
      else {
        err = reverse(me, b.x, b.z);
        reversing = true;
        if (!b.ready && distance(me, b) < PICKUP * 0.8) me.speed *= 0.8;
      }
      if (since > 170 || me.weapon !== 'missile') secondPass = null;
    } else if (!armed(me) || answer.move === 'get a red' || answer.move === 'second red') {
      if (answer.move === 'grab a shield') {
        const y = nearestBalloon(me, 'yellow', true) ?? nearestBalloon(me, 'yellow', false);
        goal = 'Going for a shield';
        if (y) err = driveTo(me, y.x, y.z, y.level);
      } else {
        const red = nearestBalloon(me, 'red', true);
        const any = red ?? nearestBalloon(me, 'red', false);
        goal = red ? 'Going for a red balloon' : 'Waiting for a red to come back';
        if (any) err = driveTo(me, any.x, any.z, any.level, red ? me.top : me.top * 0.6);
      }
    } else if (answer.move === 'grab a shield') {
      const y = nearestBalloon(me, 'yellow', true) ?? nearestBalloon(me, 'yellow', false);
      goal = 'Going for a shield';
      if (y) err = driveTo(me, y.x, y.z, y.level);
    } else if (fallbackTarget) {
      goal = `Chasing ${fallbackTarget.name}`;
      err = driveTo(me, fallbackTarget.x, fallbackTarget.z, fallbackTarget.level);
      const wantsFire = pilot === 'script' ? true : answer.fire || answer.move === 'fire';
      if (inRange(me, fallbackTarget)) {
        goal = `Firing at ${fallbackTarget.name}`;
        if (wantsFire && zFrames === 0) {
          zFrames = 4;
          zSource = source;
          firedAtName = fallbackTarget.name;
          fire(me, fallbackTarget);
          firedAt = frame;
        }
      }
    }
    if (frame - firedAt < 40) goal = `Firing at ${firedAtName}`;

    // Mines and shields the recipe didn't ask for still get used.
    if (
      me.weapon === 'mine' &&
      foes.some((f) => distance(me, f) < 420 && Math.abs(wrap(bearing(me.x, me.z, f.x, f.z) - me.heading)) > 2.2)
    ) {
      dropMine(me);
      zFrames = 4;
      zSource = source;
    }
    if (me.weapon === 'shield') {
      raiseShield(me);
      zFrames = 4;
      zSource = source;
    }
    const press = (button: PadButton, who: InputSource): void => pressFor(b, button, who);

    // Reflex: hop and swerve a missile that's about to land.
    for (const s of shots) {
      if (s.kind === 'mine' || s.owner === me.slot || dodgedShots.has(s.id)) continue;
      const coming = s.target === me.slot || (s.kind === 'missile' && distance(s, me) < 300);
      if (!coming || distance(s, me) > 260) continue;
      dodgedShots.add(s.id);
      hopFrames = 12;
      swerve = random() < 0.5 ? -1 : 1;
      if (random() < 0.4) s.dodged = true;
      const owner = karts[s.owner]?.name ?? 'someone';
      reflex(b, 'Dodge', `a ${s.kind} from ${owner} is close: hopped and swerved`);
    }
    let stick = clamp(err / 0.6, -1, 1);
    if (hopFrames > 0) {
      hopFrames--;
      press('R', 'reflex');
      stick = swerve;
      stickSource = 'reflex';
      me.heading = wrap(me.heading + swerve * 0.03);
    }
    if (reversing) press('B', 'script');
    else press('A', 'script');
    if (zFrames > 0) {
      zFrames--;
      press('Z', zSource);
    }
    Object.assign(b, { goal, targetSlot, secondPass, firedAt, firedAtName, zFrames, zSource, hopFrames, swerve });
    return { x: stick, source: stickSource };
  };

  const driveHuman = (b: Brain, me: Kart, foes: readonly Kart[]): Stick => {
    b.goal = "You're driving";
    b.targetSlot = null;
    const press = (button: PadButton, who: InputSource): void => pressFor(b, button, who);
    me.path = [];
    const left = keys.has('ArrowLeft') || keys.has('a');
    const right = keys.has('ArrowRight') || keys.has('d');
    const stick = (right ? 1 : 0) - (left ? 1 : 0);
    const gas = keys.has('ArrowUp') || keys.has('w') || keys.has('x');
    const back = keys.has('ArrowDown') || keys.has('s') || keys.has('c');
    me.heading = wrap(me.heading + stick * TURN * (me.speed < 0 ? -1 : 1));
    const want = gas ? me.top : back ? -me.top * 0.45 : 0;
    me.speed += (want - me.speed) * 0.06;
    me.level = nodeById.get(nearestNode(arena, me.x, me.z, me.level))?.level ?? me.level;
    if (gas) press('A', 'human');
    if (back) press('B', 'human');
    if (keys.has(' ')) {
      press('Z', 'human');
      if (!humanFire) {
        const ahead = foes.filter((f) => Math.abs(wrap(bearing(me.x, me.z, f.x, f.z) - me.heading)) < 0.6);
        if (armed(me)) fire(me, nearestOf(me, ahead.length ? ahead : foes));
        else if (me.weapon === 'mine') dropMine(me);
        else if (me.weapon === 'shield') raiseShield(me);
      }
      humanFire = true;
    } else humanFire = false;
    return { x: stick, source: 'human' };
  };

  // ── The CPUs ────────────────────────────────────────────────────────────

  const driveCpu = (k: Kart): void => {
    if (k.out || k.spin > 0) return;
    const foes = others(k);
    // A shield goes up for a missile closing in (if the CPU notices) or a kart right on it.
    if (k.weapon === 'shield') {
      const closing = shots.find(
        (s) => s.target === k.slot && distance(s, k) < 450 && !noticed.has(`${k.slot}:${s.id}`),
      );
      if (closing) noticed.add(`${k.slot}:${closing.id}`);
      if ((closing && random() < 0.5) || foes.some((f) => distance(f, k) < 260)) {
        raiseShield(k);
        return;
      }
    }

    if (armed(k)) {
      // Hunt the nearest kart, a little keener on our bots.
      const keen = (f: Kart): number => distance(k, f) * (isBot(f.slot) ? 0.9 : 1);
      const prey = foes.reduce<Kart | null>((best, f) => (!best || keen(f) < keen(best) ? f : best), null);
      if (!prey) return;
      driveTo(k, prey.x, prey.z, prey.level);
      const close = distance(k, prey) < 260 && k.weapon === 'homing missile';
      if (k.cooldown === 0 && (inRange(k, prey) || close) && random() < 0.025) {
        fire(k, prey);
        k.cooldown = 160;
      }
      return;
    }
    if (k.weapon === 'mine') {
      const behind = foes.some(
        (f) => distance(k, f) < 420 && Math.abs(wrap(bearing(k.x, k.z, f.x, f.z) - k.heading)) > 2.2,
      );
      if (behind || random() < 0.003) dropMine(k);
    }
    if (frame >= k.thinkAt) {
      const r = random();
      k.wantColor = r < 0.62 ? 'red' : r < 0.9 ? 'green' : 'yellow';
      k.thinkAt = frame + 200 + Math.floor(random() * 160);
    }
    const b = nearestBalloon(k, k.wantColor, true) ?? nearestBalloon(k, 'red', true);
    if (b) driveTo(k, b.x, b.z, b.level);
    else steer(k, 0, 0, k.top * 0.5);
  };

  // ── Shots ───────────────────────────────────────────────────────────────

  const moveShots = (): void => {
    for (const s of shots) {
      s.life--;
      if (s.kind === 'mine') continue;
      const target = s.target !== null ? karts[s.target] : undefined;
      if (s.kind === 'homing missile' && target && !target.out && !s.dodged) {
        const want = bearing(s.x, s.z, target.x, target.z);
        const now = Math.atan2(s.dx, -s.dz);
        const turned = now + clamp(wrap(want - now), -0.085, 0.085);
        s.dx = Math.sin(turned);
        s.dz = -Math.cos(turned);
        s.level = target.level;
      }
      const speed = s.kind === 'homing missile' ? 1050 : 1350;
      s.x += (s.dx * speed) / FPS;
      s.z += (s.dz * speed) / FPS;
      if (Math.abs(s.x) > 1300 || Math.abs(s.z) > 1300) s.life = 0;
    }
    for (const s of shots) {
      if (s.life <= 0) continue;
      for (const k of karts) {
        if (k.out) continue;
        if (s.kind === 'mine') {
          if (frame < s.armedAt && k.slot === s.owner) continue;
          if (k.level === s.level && distance(s, k) < 68) {
            hit(k, s);
            s.life = 0;
            break;
          }
          continue;
        }
        if (k.slot === s.owner) continue;
        if (s.dodged && k.slot === s.target) continue;
        if (s.kind === 'missile' && k.level !== s.level) continue;
        if (distance(s, k) < 75) {
          hit(k, s);
          s.life = 0;
          break;
        }
      }
    }
    shots = shots.filter((s) => s.life > 0);
  };

  // ── The frame ───────────────────────────────────────────────────────────

  const fighters = (): MultiFighter[] =>
    karts.map((k) =>
      withLabel(k, {
        slot: k.slot,
        name: k.name,
        role: k.role,
        health: k.health,
        maxHealth: MAX_HEALTH,
        weapon: k.weapon,
        ammo: k.ammo,
        shielded: k.shieldFrames > 0,
        out: k.out,
        place: k.place,
        x: Math.round(k.x),
        z: Math.round(k.z),
        heading: Number(k.heading.toFixed(3)),
        level: k.level,
      }),
    );

  const roundTimeMs = (): number =>
    phase === 'fighting'
      ? (frame - fightStart) * FRAME_MS
      : phase === 'finished'
        ? (endFrame - fightStart) * FRAME_MS
        : 0;

  const phaseGoal = (b: Brain): string =>
    phase === 'fighting'
      ? b.goal
      : phase === 'countdown'
        ? 'Waiting for the start'
        : phase === 'menus'
          ? 'Picking the arena'
          : phase === 'booting'
            ? 'Starting the game'
            : '';
  const route = (b: Brain): number[] => (phase === 'fighting' && !kartOf(b).out ? [...kartOf(b).path] : []);
  const botStatus = (b: Brain): BotStatus => ({
    slot: b.slot,
    label: labelOf(b),
    pilot: b.pilot,
    strategy: b.pilot === 'jev' ? b.strategy : null,
    goal: phaseGoal(b),
    route: route(b),
    targetSlot: phase === 'fighting' ? b.targetSlot : null,
  });

  const baseStatus = (): MultiBattleStatus => ({
    frame,
    phase,
    arena: PRACTICE_ARENA,
    roundTimeMs: roundTimeMs(),
    fighters: fighters(),
    balloons: balloons.map(({ id, color, x, z, level, ready }) => ({ id, color, x, z, level, ready })),
    shots: shots.map(({ id, kind, x, z, level, owner, target }) => ({
      id,
      kind,
      x: Math.round(x),
      z: Math.round(z),
      level,
      owner,
      target,
    })),
    goal: phaseGoal(brains[0]!),
    route: route(brains[0]!),
    targetSlot: phase === 'fighting' ? brains[0]!.targetSlot : null,
  });
  /** Our bots' fighters also carry their label (two bots). */
  const withLabel = (k: Kart, fighter: MultiFighter): MultiFighter => {
    const brain = brainOf(k.slot);
    if (multi && brain) fighter.label = labelOf(brain);
    return fighter;
  };

  /** The status as sent: two bots add each bot's own plan. */
  const status = (): MultiBattleStatus => {
    const out: MultiBattleStatus = baseStatus();
    if (multi) out.bots = brains.map(botStatus);
    return out;
  };

  const stats = (b: Brain): DojoStats => {
    const recent = b.answeredFrames.filter((f) => f > frame - 2 * FPS);
    b.answeredFrames = recent;
    const sorted = [...b.latencies].sort((x, y) => x - y);
    let reflexCount = 0;
    for (const r of b.reflexFrames) reflexCount += r;
    const { applied, stale, failed, tokens, pending, reflexFrames } = b;
    return {
      decisionsPerSecond: Number((recent.length / 2).toFixed(1)),
      medianLatencyMs: sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]!) : 0,
      inFlight: phase === 'finished' ? 0 : pending.length,
      gameFps,
      applied,
      stale,
      failed,
      reflexShare: reflexCount / reflexFrames.length,
      inputTokens: tokens,
      estCostUsd: tokens * TOKEN_USD,
    };
  };

  const finish = (): void => {
    // The last kart standing wins; with both bots out the round ends there.
    const standing = alive();
    if (standing.length === 1) standing[0]!.place = 1;
    setPhase('finished');
    endFrame = frame;
    for (const b of brains) b.pending = [];
    emit('battle', status());
    const results: BotResult[] = brains.map((b) => {
      const me = kartOf(b);
      return {
        slot: b.slot,
        label: labelOf(b),
        pilot: b.pilot,
        strategy: b.pilot === 'jev' ? b.strategy : null,
        place: me.place ?? 1,
        healthLeft: me.health,
        hitsLanded: b.hitsLanded,
        hitsTaken: b.hitsTaken,
        shotsFired: b.shotsFired,
        stats: stats(b),
      };
    });
    const first = results[0]!;
    const result: MultiBattleFinished = {
      pilot: first.pilot,
      arena: PRACTICE_ARENA,
      place: first.place,
      roundTimeMs: roundTimeMs(),
      healthLeft: first.healthLeft,
      hitsLanded: first.hitsLanded,
      hitsTaken: first.hitsTaken,
      shotsFired: first.shotsFired,
      stats: first.stats,
    };
    if (multi) result.bots = results;
    emit('battleFinished', result);
  };

  const step = (): void => {
    for (const b of brains) for (const button of PAD_BUTTONS) delete b.held[button];
    const first = lead();
    if (phase === 'booting' && frame - phaseFrame > 30) setPhase('menus');
    else if (phase === 'menus' && frame - phaseFrame > 100) setPhase('countdown');
    else if (phase === 'countdown' && frame - phaseFrame > 180) {
      setPhase('fighting');
      fightStart = frame;
    }
    const sticks: Stick[] = brains.map(() => ({ x: 0, source: 'script' }));
    if (phase === 'menus') {
      const t = frame - phaseFrame;
      for (const [at, button] of [
        [10, 'START'],
        [30, 'DR'],
        [38, 'A'],
        [56, 'DD'],
        [64, 'A'],
        [84, 'A'],
      ] as const) {
        if (t >= at && t < at + 3) pressFor(first, button, 'script');
      }
    } else if (phase === 'countdown') {
      if (frame - phaseFrame > 140) for (const b of brains) pressFor(b, 'A', 'script');
    } else if (phase === 'fighting') {
      for (const b of balloons) if (!b.ready && frame >= b.backAt) b.ready = true;
      brains.forEach((b, i) => {
        sticks[i] = driveBot(b);
      });
      for (const k of karts) if (k.role === 'cpu') driveCpu(k);
      for (const k of karts) if (!k.out) move(k);
      bump();
      for (const k of karts) {
        if (k.out) continue;
        for (const b of balloons) {
          if (!b.ready || b.level !== k.level || distance(k, b) >= PICKUP) continue;
          // Holding a missile, a kart swerves around anything but another red.
          if (armed(k) && b.color !== 'red') continue;
          pickUp(k, b);
        }
      }
      moveShots();
      // Two bots ask on alternate frames, as two brains would.
      brains.forEach((b, i) => {
        if (b.pilot !== 'human' && (frame + i * 3) % ASK_EVERY === 0 && !kartOf(b).out) ask(b);
      });
      if (brains.every((b) => kartOf(b).out) || alive().length <= 1) finish();
    } else if (phase === 'finished') {
      // Coast to a stop.
      for (const k of karts) {
        k.speed *= 0.95;
        if (!k.out) move(k);
      }
      moveShots();
    }
    for (const b of brains) deliver(b);

    brains.forEach((b, i) => {
      const stick = sticks[i]!;
      const held = b.held;
      b.reflexFrames[frame % b.reflexFrames.length] =
        stick.source === 'reflex' || Object.values(held).includes('reflex') ? 1 : 0;
      const pad: PadFrame = {
        frame,
        held: { ...held },
        stickX: Number(stick.x.toFixed(3)),
        stickY: phase === 'fighting' && !kartOf(b).out ? (held.B ? -0.3 : 0.12) : 0,
        stickSource: phase === 'fighting' ? stick.source : 'script',
      };
      emit('pad', tag(b, pad));
    });
    if (frame % 6 === 0 && phase !== 'finished') emit('battle', status());
    if (frame % FPS === 0 && frame > 0) for (const b of brains) emit('stats', tag(b, stats(b)));
    frame++;
    fpsFrames++;
  };

  const paint = (): void =>
    view?.draw({
      phase,
      phaseFrames: frame - phaseFrame,
      fighters: fighters(),
      balloons,
      shots,
      pilot: lead().pilot,
      bots: brains.map((b, i) => ({ slot: b.slot, color: multi ? botColor(i) : null })),
      split: multi,
      shielded: karts.map((k) => k.shieldFrames > 0),
      spinning: karts.map((k) => k.spin > 0),
    });

  const tick = (now: number): void => {
    if (!running) return;
    raf = requestAnimationFrame(tick);
    if (!lastTick) lastTick = now;
    carry += Math.min(100, now - lastTick);
    lastTick = now;
    let steps = 0;
    while (carry >= FRAME_MS && steps < 4) {
      carry -= FRAME_MS;
      steps++;
      step();
    }
    if (steps === 4) carry = 0;
    if (steps) paint();
    if (now - fpsSince >= 1000) {
      gameFps = Math.round((fpsFrames * 1000) / (now - fpsSince || 1));
      fpsFrames = 0;
      fpsSince = now;
    }
  };

  const onKey = (event: KeyboardEvent): void => {
    if (lead().pilot !== 'human' || !running) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'a', 'd', 'w', 's', 'x', 'c'].includes(key)) return;
    if (event.type === 'keyup') {
      keys.delete(key);
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, button, [contenteditable]')) return;
    event.preventDefault();
    keys.add(key);
  };
  if (live) {
    addEventListener('keydown', onKey);
    addEventListener('keyup', onKey);
    addEventListener('blur', () => keys.clear());
  }

  reset();
  paint();
  // The still before Start: the arena and the karts on their marks, for the map.
  queueMicrotask(() => {
    emit('arena', arena);
    emit('battle', status());
  });

  return {
    mode: 'battle',
    get pilot() {
      return lead().pilot;
    },
    setPilot(next) {
      // One bot: the header's "Who drives". Two bots keep their line-up.
      if (multi) return;
      setups = [{ ...setups[0], pilot: next }];
      lead().pilot = next;
      lead().pending = [];
      keys.clear();
    },
    start() {
      if (live) cancelAnimationFrame(raf);
      reset();
      emit('arena', arena);
      running = true;
      lastTick = 0;
      carry = 0;
      fpsSince = performance.now();
      fpsFrames = 0;
      if (live) raf = requestAnimationFrame(tick);
      return Promise.resolve();
    },
    advance(frames) {
      for (let i = 0; i < frames && running; i++) step();
    },
    stop() {
      running = false;
      if (live) cancelAnimationFrame(raf);
      for (const b of brains) b.pending = [];
      keys.clear();
    },
    on(event, handler) {
      const set = listeners[event];
      set.add(handler);
      return () => set.delete(handler);
    },
  };
}
