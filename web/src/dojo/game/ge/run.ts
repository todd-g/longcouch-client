import { GEAR_DUELIST, geBotLabel, gearDuelistVariant, tacticFor } from './modes.ts';
import { DEFAULT_REFLEXES, SKILL_PROFILES, gearDuelistTrait, skillLevel } from './reflexes.ts';
import { GE_BOT_VERSION } from './version.ts';
import { placeName } from './temple.ts';
import type { DojoBattleEvents, DojoBattleRun } from '../../battle-types.ts';
import type { BotSetup, MultiBattleStatus, MultiBattleFinished, FromBot } from '../../multi-types.ts';
import type { FpsEvents, FpsScore, FpsMatchSetup, FpsHabits } from '../../fps-types.ts';
import type { Pilot } from '../../types.ts';
import { authorizationHeaders, DecisionBrain } from '../brain.ts';
import { stats } from '../stats.ts';
import { create, neutral } from './bootstrap.ts';
import type { GeRun } from './bootstrap.ts';
import { coreIdentity, ROM_SHA1 } from './state.ts';
import { scoreMatrix } from './memory.ts';
import type { Player } from './memory.ts';
import { astar, decodeMesh, tileFor, floorAt, floorHeight } from './navigation.ts';
import { heading } from './controller.ts';
import { Perception, Sight, controlPickups } from './perception.ts';
import { PickupArrivalCounter, PickupSweepCounter } from './metrics.ts';
import { ShootOffCounter } from './shoot-offs.ts';
import { SituationEdges } from './triggers.ts';
import { characterName } from './characters.ts';
import { openingAt, openingsFor, openingKey, startIndexAt, startName } from './openings.ts';
import type { Opening } from './openings.ts';
import { opponentSummary, policy, vulturePolicy, vultureWords, words } from './strategies.ts';
import { PilotDriver, BASE_INTENT, weaponName } from './pilot.ts';
import type { Intent } from './pilot.ts';
import type { BrainPolicy } from '../brain.ts';
const emptyPolicy: BrainPolicy<Intent> = {
  initial: BASE_INTENT,
  intervalMs: 500,
  prepare: () => ({
    questions: {},
    script: () => ({}),
    random: () => ({}),
    decode: () => ({ intent: BASE_INTENT, results: [] }),
  }),
};
type Tagged = 'pad' | 'decision' | 'decisionSent' | 'stats' | 'reflex';
type Events = Omit<DojoBattleEvents, Tagged> & { [K in Tagged]: FromBot<DojoBattleEvents[K]> } & FpsEvents;
const label = (b: BotSetup) => geBotLabel(b.pilot, b.strategy, b.level);
const profileFor = (b: BotSetup) => (b.level ? SKILL_PROFILES[b.level] : DEFAULT_REFLEXES);
const crashesFights = (b: BotSetup) =>
  b.strategy === GEAR_DUELIST ? profileFor(b).raid : gearDuelistTrait(gearDuelistVariant(b.strategy)) === 'join-fights';
export function validateBots(bots: BotSetup[]): BotSetup[] {
  if (bots.length !== 2 && bots.length !== 4) throw Error('GoldenEye needs two or four bots');
  return bots.map(({ pilot, strategy, level }) => {
    if (!['script', 'jev', 'random'].includes(pilot)) throw Error('GoldenEye supports bot pilots only');
    if (level !== undefined && !skillLevel(level)) throw Error('Unknown GoldenEye skill level');
    if (strategy === GEAR_DUELIST || level) return { pilot, strategy: GEAR_DUELIST, level: level ?? 'hard' };
    const variant = gearDuelistVariant(strategy);
    if (variant) return { pilot, strategy: variant };
    if (pilot === 'script' && strategy && strategy !== 'rules') {
      const tactic = tacticFor(strategy);
      if (!tactic) throw Error('Unknown GoldenEye strategy');
      return { pilot, strategy: tactic };
    }
    return { pilot };
  });
}
const selectedTactic = (b: Bot) =>
  (b.setup.strategy === GEAR_DUELIST ? GEAR_DUELIST : gearDuelistVariant(b.setup.strategy)) ??
  (b.setup.pilot === 'script' ? tacticFor(b.setup.strategy) : b.brain.intent.tactic);
interface Bot {
  setup: BotSetup;
  driver: PilotDriver;
  view: Perception;
  brain: DecisionBrain<Intent>;
  damage: number;
  visibleTicks: number;
  armourTicks: number;
  liveTicks: number;
  lastShotRange: number;
  ranges: { shots: number; hits: number }[];
  hitsTaken: number;
  loopTicks: number;
  lostAt: number | null;
  reacquisitions: number[];
  weakenedKills: number;
  engagementWeak: boolean;
  respawnKills: number;
  pickups: PickupArrivalCounter;
  unattributedDamage: number;
  previousSight: boolean;
  respawnedAt: number;
  lastFloor: string | null;
  signals: SituationEdges;
  habits: HabitTicks;
}
/** Observer-only habit counters (game ticks); never a pilot input. */
interface HabitTicks {
  seen: number;
  seenTrigger: number;
  shotsWhileSeen: number;
  closeNoFire: number;
  engage: number;
  sightToShot: number[];
  sightToAim: number[];
  sightAt: number | null;
  aimPending: boolean;
  shotPending: boolean;
  lastShotAt: number;
}
const newHabits = (): HabitTicks => ({
  seen: 0,
  seenTrigger: 0,
  shotsWhileSeen: 0,
  closeNoFire: 0,
  engage: 0,
  sightToShot: [],
  sightToAim: [],
  sightAt: null,
  aimPending: false,
  shotPending: false,
  lastShotAt: -100000,
});
const ms = (ticks: number) => (ticks * 1000) / 60;
export class GoldenEyeBattle implements DojoBattleRun {
  readonly mode = 'battle';
  readonly fpsVersion = 1 as const;
  readonly mesh;
  readonly sight;
  readonly bots: Bot[];
  private listeners = new Map<keyof Events, Set<(value: never) => void>>();
  private running = false;
  private frame = 0;
  private began = 0;
  private previous: Player[] = [];
  private previousMatrix: number[][] = [];
  private shootOff = new ShootOffCounter();
  private setup: FpsMatchSetup[] = [];
  private starts = 0;
  private previousTick = 0;
  private lastObserve = -1;
  private lastEmit = -1;
  private startClock = 0;
  private delay = 0;
  startDelayFrames: number | null = null;
  chaseSeed: number | null = null;
  /** Runner-only scoring window; production keeps the native ten-minute round. */
  evaluationSeconds: number | null = null;
  /** Round-robin position in OPENINGS for the next start (the page keeps it across visits). */
  openingIndex = 0;
  /** Runner-only: play exactly this opening instead of the round-robin. */
  fixedOpening: Opening | null = null;
  /** Called with the next round-robin position after each start. */
  onOpeningAdvance: ((next: number) => void) | undefined;
  private lastStats = 0;
  private loop = new Set<number>();
  private explosionAges = new Map<number, number>();
  private pickupSweep: PickupSweepCounter;
  private current: MultiBattleStatus | undefined;
  get pilot(): Pilot {
    return this.bots[0]!.setup.pilot;
  }
  constructor(
    readonly core: GeRun,
    setups: BotSetup[],
  ) {
    this.mesh = decodeMesh(core.mem);
    this.pickupSweep = new PickupSweepCounter(this.mesh, core.mem.props());
    // Door positions on the opening frame are part of the static layout (all closed then).
    this.mesh.doors = core.mem
      .props()
      .filter((p) => p.type === 2)
      .map(({ x, y, z }) => ({ x, y, z }));
    this.sight = new Sight(core.mem, this.mesh, setups.length);
    const controls = controlPickups(new Perception(this.sight, core.mem.props()).pickups);
    for (let i = 0; i < controls.length; i++) {
      const from = tileFor(this.mesh, controls[i]!).id,
        to = tileFor(this.mesh, controls[(i + 1) % controls.length]!).id;
      for (const id of astar(this.mesh, from, to)) {
        this.loop.add(id);
        for (const e of this.mesh.byId.get(id)!.edges) this.loop.add(e.to);
      }
    }
    this.bots = validateBots(setups).map((setup, slot) => {
      const brain = new DecisionBrain<Intent>(
        setup.pilot,
        () => this.frame,
        () => null,
        () => {},
        () => {},
        emptyPolicy,
      );
      return {
        setup,
        driver: new PilotDriver(slot + 1, profileFor(setup)),
        view: new Perception(this.sight, core.mem.props(), profileFor(setup)),
        brain,
        damage: 0,
        visibleTicks: 0,
        armourTicks: 0,
        liveTicks: 0,
        lastShotRange: 0,
        hitsTaken: 0,
        loopTicks: 0,
        lostAt: null,
        reacquisitions: [],
        weakenedKills: 0,
        engagementWeak: false,
        respawnKills: 0,
        pickups: new PickupArrivalCounter(controls),
        unattributedDamage: 0,
        previousSight: false,
        respawnedAt: -100000,
        lastFloor: null,
        signals: new SituationEdges(),
        habits: newHabits(),
        ranges: [
          { shots: 0, hits: 0 },
          { shots: 0, hits: 0 },
          { shots: 0, hits: 0 },
        ],
      };
    });
    core.onFrame = () => this.after();
    window.addEventListener('pagehide', () => this.stop(), { once: true });
  }
  on<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    // SAFETY: registration and dispatch share the same key.
    const fn = handler as (v: never) => void;
    set.add(fn);
    return () => set.delete(fn);
  }
  private emit<K extends keyof Events>(event: K, payload: Events[K]) {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        // SAFETY: keyed registration and dispatch preserve the event payload.
        fn(payload as never);
      } catch (e) {
        console.error('[ge:listener]', e);
      }
    }
  }
  setPilot(pilot: Pilot) {
    validateBots([{ pilot }, { pilot: 'script' }]);
    const bot = this.bots[0]!;
    bot.setup = bot.setup.strategy === GEAR_DUELIST ? { ...bot.setup, pilot } : { pilot };
  }
  async start() {
    this.stop();
    if (
      this.evaluationSeconds !== null &&
      (!Number.isInteger(this.evaluationSeconds) || this.evaluationSeconds < 30 || this.evaluationSeconds > 600)
    )
      throw Error('Evaluation window must be 30–600 game seconds');
    const seats = this.bots.length;
    const opening = this.fixedOpening ?? openingAt(this.openingIndex, seats);
    await this.core.ensureOpening(opening);
    if (this.core.playerCount !== seats) throw Error('Opening player count differs from bot count');
    if (!this.fixedOpening) {
      this.openingIndex = (this.openingIndex + 1) % openingsFor(seats).length;
      this.onOpeningAdvance?.(this.openingIndex);
    }
    this.starts++;
    this.frame = 0;
    this.previous = [];
    this.previousMatrix = this.core.mem.matrix(seats);
    this.delay = this.startDelayFrames ?? crypto.getRandomValues(new Uint32Array(1))[0]! % 90;
    const seed = this.chaseSeed ?? this.delay;
    this.setup = this.core.mem.players(seats).map((p, slot) => {
      const { pilot, strategy, level } = this.bots[slot]!.setup;
      const seat: FpsMatchSetup = {
        slot,
        port: slot + 1,
        character: { id: p.character, name: characterName(p.character) },
        spawn: {
          x: p.x,
          y: p.y,
          z: p.z,
          tile: p.tile,
          start: startIndexAt(p),
          name: startName(startIndexAt(p)),
          opening: openingKey(opening),
        },
        health: p.health,
        armour: p.armour,
        handicap: p.handicap,
        controlStyle: p.controlStyle,
        autoaim: p.autoaim,
        sight: p.sight,
        seed,
        startDelayFrames: this.delay,
        pilot,
        strategy: strategy ?? (pilot === 'jev' ? 'jev-picks' : pilot === 'random' ? 'random' : 'rules'),
      };
      if (level) seat.level = level;
      return seat;
    });
    this.emit('fpsSetup', this.setup);
    this.explosionAges.clear();
    this.pickupSweep = new PickupSweepCounter(this.mesh, this.core.mem.props());
    this.lastObserve = this.lastEmit = -1;
    this.began = performance.now();
    this.lastStats = 0;
    this.startClock = this.previousTick = this.core.mem.gates().clock;
    this.shootOff = new ShootOffCounter();
    for (const [slot, b] of this.bots.entries()) {
      const profile = profileFor(b.setup);
      b.driver = new PilotDriver((seed + Math.imul(slot + 1, 0x9e3779b1)) >>> 0, profile);
      b.view = new Perception(this.sight, this.core.mem.props(), profile);
      const fixed = b.setup.strategy === GEAR_DUELIST || gearDuelistVariant(b.setup.strategy) !== undefined;
      const vulture = crashesFights(b.setup);
      b.brain = new DecisionBrain<Intent>(
        b.setup.pilot,
        () => this.frame,
        () => {
          if (!this.running || b.setup.pilot === 'script' || (fixed && !vulture)) return null;
          if (vulture && (b.driver.pickupTarget !== null || b.driver.targetSlot !== b.view.opponent?.slot)) return null;
          const p = this.core.mem.players(seats)[slot]!;
          return vulture ? vultureWords(p, b.view) : words(p, b.view, this.core.mem.gates().clock);
        },
        (d) => this.emit('decisionSent', { ...d, slot }),
        (d) => this.emit('decision', { ...d, slot }),
        b.setup.pilot === 'script' ? emptyPolicy : vulture ? vulturePolicy : fixed ? emptyPolicy : policy,
      );
      b.hitsTaken = b.loopTicks = b.weakenedKills = b.respawnKills = 0;
      b.engagementWeak = false;
      b.lostAt = null;
      b.reacquisitions = [];
      b.previousSight = false;
      b.respawnedAt = -100000;
      b.lastFloor = null;
      b.signals = new SituationEdges();
      b.habits = newHabits();
      b.pickups = new PickupArrivalCounter(controlPickups(b.view.pickups));
      b.unattributedDamage = 0;
      b.damage = b.visibleTicks = b.armourTicks = b.liveTicks = 0;
      b.ranges = [
        { shots: 0, hits: 0 },
        { shots: 0, hits: 0 },
        { shots: 0, hits: 0 },
      ];
    }
    console.log(
      '[ge:round]',
      JSON.stringify({ delay: this.delay, opening: openingKey(opening), bots: this.bots.map((b) => b.setup) }),
    );
    // SAFETY: each mapped edge is exactly the pair of numeric tile IDs.
    const arena = {
      arena: 'Temple',
      nodes: this.mesh.tiles.map((t) => ({ id: t.id, x: t.x, z: t.z, level: this.level(t.y) })),
      links: this.mesh.tiles.flatMap((t) => t.edges.map((e) => [t.id, e.to] as [number, number])),
    };
    this.emit('arena', arena);
    this.emit('fpsArena', {
      ...arena,
      tiles: this.mesh.tiles.map((t) => ({ id: t.id, room: t.room, points: t.points })),
      pickups: this.bots[0]!.view.pickups.map((k) => ({
        id: k.id,
        kind: k.kind,
        weapon: k.kind === 'weapon' ? weaponName(k.item) : null,
        x: k.x,
        y: k.y,
        z: k.z,
      })),
    });
    this.running = true;
    for (const b of this.bots) b.brain.start();
    this.after();
    this.core.resume();
  }
  stop() {
    this.running = false;
    this.core.pause();
    this.core.pads = [neutral(), neutral(), neutral(), neutral()];
    for (const b of this.bots) b.brain.stop();
  }
  private level(y: number) {
    return y < -180 ? 0 : y < 220 ? 1 : 2;
  }
  private scores(players: Player[], kills: number[][]): FpsScore[] {
    const matrix = scoreMatrix(kills);
    return this.bots.map((b, slot) => {
      const habits: FpsHabits = { ...this.habitScore(b), ...this.pickupSweep.score(slot) };
      if (players.length === 2) habits.shootOff = this.shootOff.score(slot === 0 ? 0 : 1);
      return {
        slot,
        ...matrix[slot]!,
        killTargets: kills[slot]!,
        damageDealt: b.damage,
        shots: players[slot]!.shots,
        hits: players[slot]!.hits,
        accuracy: players[slot]!.shots ? players[slot]!.hits / players[slot]!.shots : null,
        visibleToOpponentMs: (b.visibleTicks * 1000) / 60,
        armourUptime: b.armourTicks / Math.max(1, b.liveTicks),
        loopShare: b.loopTicks / Math.max(1, b.liveTicks),
        reacquisitionMs: b.reacquisitions.map((t) => (t * 1000) / 60),
        weakenedKills: b.weakenedKills,
        respawnKills: b.respawnKills,
        timedPickupArrivals: b.pickups.timed,
        pickupArrivals: b.pickups.arrivals,
        unattributedDamageTaken: b.unattributedDamage,
        habits,
      };
    });
  }
  private habitScore(b: Bot): Omit<FpsHabits, 'pickupsCollected'> {
    const h = b.habits;
    return {
      seenMs: ms(h.seen),
      seenTriggerMs: ms(h.seenTrigger),
      shotsWhileSeen: h.shotsWhileSeen,
      closeNoFireMs: ms(h.closeNoFire),
      engageMs: ms(h.engage),
      sightToShotMs: h.sightToShot.map(ms),
      sightToAimMs: h.sightToAim.map(ms),
      sweeps: b.driver.sweeps,
      preAims: b.driver.preAims,
      chaseBreaks: b.driver.chaseBreaks,
    };
  }
  private after() {
    if (!this.running) return;
    this.frame++;
    const m = this.core.mem,
      g = m.gates(),
      ps = m.players(this.bots.length);
    if (ps.length !== this.bots.length) return;
    const matrix = m.matrix(ps.length);
    const killDeltas = matrix.map((row, i) => row.map((n, j) => Math.max(0, n - (this.previousMatrix[i]?.[j] ?? 0))));
    const hitBy = ps.filter((p) => p.hits > (this.previous[p.slot]?.hits ?? p.hits));
    const damageBySlot = ps.map((p, slot) => {
      const old = this.previous[slot];
      return old && !old.dead
        ? Math.max(0, Math.max(0, old.health) + old.armour - Math.max(0, p.health) - p.armour)
        : 0;
    });
    const damaged = damageBySlot.filter((damage) => damage > 0.0001).length;
    const props = m.props(),
      dt = Math.max(0, g.clock - this.previousTick),
      elapsed = g.clock - this.startClock;
    const evaluationOver = this.evaluationSeconds !== null && elapsed >= this.evaluationSeconds * 60;
    const finished = !!g.over || evaluationOver;
    const explosions = m.explosions(ps.length);
    for (const e of explosions) {
      const prior = this.explosionAges.get(e.id);
      if (prior === undefined || e.age < prior)
        this.emit('fpsShot', {
          frame: this.frame,
          owner: e.owner,
          weapon: 'explosion',
          kind: 'explosion',
          x: e.x,
          y: e.y,
          z: e.z,
        });
    }
    this.explosionAges = new Map(explosions.map((e) => [e.id, e.age]));
    const observePickups = g.clock - this.lastObserve >= 4 || this.lastObserve < 0;
    this.bots.forEach((b, i) => {
      const raid = crashesFights(b.setup) ? { preferredSlot: b.brain.intent.fightSlot } : undefined;
      if (b.driver.profile.predictRespawn)
        b.view.predictedSpawns = ps.flatMap((p) =>
          p.slot !== i && p.dead ? [{ slot: p.slot, pad: this.core.mem.respawnPad(p, ps) }] : [],
        );
      b.view.update(ps[i]!, ps, props, g.clock, observePickups, raid);
    });
    if (ps.length === 2 && elapsed > this.delay)
      this.shootOff.observe(
        g.clock,
        [ps[0]!, ps[1]!],
        this.bots.every((b) => b.view.visible),
      );
    if (observePickups) this.lastObserve = g.clock;
    this.pickupSweep.observe(ps, props);
    for (const [slot, b] of this.bots.entries()) {
      const p = ps[slot]!,
        old = this.previous[slot],
        rival = b.view.opponent,
        contact = b.view.fireTarget?.opponent;
      const changes = b.signals.update(p, b.view);
      if (b.setup.pilot === 'jev' && changes.length) b.brain.requestNow(changes);
      if (old?.dead && !p.dead) b.respawnedAt = g.clock;
      if (contact && !b.previousSight && (b.lostAt === null || g.clock - b.lostAt > 60)) {
        // Observer-only engagement metric.
        b.engagementWeak = contact.health < 0.5 && contact.armour < 0.25;
        b.habits.sightAt = g.clock;
        b.habits.aimPending = b.habits.shotPending = true;
      }
      {
        const h = b.habits,
          fired = old ? Math.max(0, p.shots - old.shots) : 0,
          live = !p.dead && elapsed > this.delay;
        if (p.dead || !rival) h.aimPending = h.shotPending = false;
        if (fired) {
          h.lastShotAt = g.clock;
          if (contact) h.shotsWhileSeen += fired;
          if (h.shotPending && h.sightAt !== null) h.sightToShot.push(g.clock - h.sightAt);
          h.shotPending = false;
        }
        if (h.aimPending && h.sightAt !== null && b.driver.fire.triggerHeld) {
          h.sightToAim.push(g.clock - h.sightAt);
          h.aimPending = false;
        }
        if (live && contact) {
          h.seen += dt;
          if (this.core.pads[slot]?.held.Z) h.seenTrigger += dt;
        }
        if (live && b.driver.phase === 'ENGAGE') h.engage += dt;
        if (
          live &&
          rival &&
          Math.hypot(p.x - rival.x, p.z - rival.z) < 400 &&
          Math.abs(floorAt(this.mesh, p, p.tile) - floorAt(this.mesh, rival, rival.tile)) < 75 &&
          g.clock - h.lastShotAt > 60
        )
          h.closeNoFire += dt;
      }
      if (contact && !b.previousSight && b.lostAt !== null) {
        b.reacquisitions.push(g.clock - b.lostAt);
        b.lostAt = null;
      }
      if (!contact && b.previousSight) b.lostAt = rival ? g.clock : null;
      if (!rival) b.lostAt = null;
      b.previousSight = !!contact;
      for (const [victim, kills] of killDeltas[slot]!.entries()) {
        if (!kills || victim === slot) continue;
        if (b.engagementWeak && b.driver.fire.targetSlot === victim) b.weakenedKills += kills;
        if (g.clock - this.bots[victim]!.respawnedAt < 600 && this.previous[victim]?.weapon === 1)
          b.respawnKills += kills;
      }
      b.pickups.observe(g.clock, p, !p.dead, new Set(props.filter((p) => p.timer === 0).map((p) => p.id)));
      if (!p.dead) {
        if (this.loop.has(p.tile)) b.loopTicks += dt;
        b.liveTicks += dt;
        if (p.armour > 0) b.armourTicks += dt;
      }
      if (this.bots.some((other) => other.view.visibleSlots.includes(slot))) b.visibleTicks += dt;
      if (old) {
        const shots = Math.max(0, p.shots - old.shots),
          hits = Math.max(0, p.hits - old.hits);
        if (shots) {
          this.emit('fpsShot', {
            frame: this.frame,
            owner: slot,
            weapon: old.weapon === p.weapon ? weaponName(p.weapon) : 'unknown weapon',
            kind: 'bullet',
            ...p.eye,
          });
          const target = ps[b.driver.fire.targetSlot ?? -1] ?? rival;
          const d = target ? Math.hypot(p.x - target.x, p.z - target.z) : Infinity;
          b.lastShotRange = d < 600 ? 0 : d < 1600 ? 1 : 2;
          b.ranges[b.lastShotRange]!.shots += shots;
        }
        b.ranges[b.lastShotRange]!.hits += hits;
        const damage = damageBySlot[slot]!;
        if (damage > 0.0001) {
          b.hitsTaken++;
          const killer = killDeltas.findIndex((row, i) => i !== slot && row[slot]! > 0);
          const candidates = hitBy.filter(
            (other) =>
              other.slot !== slot &&
              (ps.length === 2 || damaged === 1 || this.bots[other.slot]!.driver.fire.targetSlot === slot),
          );
          const attacker = killer >= 0 ? killer : candidates.length === 1 ? candidates[0]!.slot : null;
          const prior = attacker === null ? undefined : this.previous[attacker];
          const shooter = attacker === null ? null : ps[attacker]!;
          if (attacker !== null) this.bots[attacker]!.damage += damage;
          else b.unattributedDamage += damage;
          const kind = shooter ? (prior?.weapon === shooter.weapon ? weaponName(shooter.weapon) : 'gunfire') : 'damage';
          const hit = {
            frame: this.frame,
            by: attacker,
            on: slot,
            kind,
            healthLeft: Math.round(Math.max(0, p.health) * 100),
          };
          this.emit('hit', hit);
          this.emit('fpsHit', {
            ...hit,
            damage,
            attribution: killer >= 0 ? 'ram-kill-matrix' : attacker !== null ? 'ram-hit-register' : 'unknown',
            text:
              attacker !== null
                ? `${label(this.bots[attacker]!.setup)} hit ${label(b.setup)} with ${kind}`
                : `${label(b.setup)} took damage`,
          });
          console.log('[ge:hit]', JSON.stringify({ ...hit, damage }));
        }
      }
      this.core.pads[slot] =
        elapsed > this.delay ? b.driver.drive(p, b.view, this.mesh, g.clock, this.frame, selectedTactic(b)) : neutral();
      if (b.driver.snap && b.driver.profile.instantAim) this.core.mem.snapView(p, b.driver.snap);
      this.emit('pad', { ...this.core.pads[slot]!, frame: this.frame, slot });
      const floor = b.driver.floor ? JSON.stringify(b.driver.floor) : null;
      if (floor !== b.lastFloor) {
        if (b.driver.floor) {
          const override = {
            frame: this.frame,
            slot,
            name: 'Fundamentals override',
            detail: `${b.driver.floor.reason}; overriding ${b.setup.strategy ?? 'Rules'} plan`,
          };
          this.emit('reflex', override);
          console.log('[ge:fundamentals]', JSON.stringify({ ...override, pickupId: b.driver.floor.pickupId }));
        }
        b.lastFloor = floor;
      }
    }
    const bots = this.bots.map((b, slot) => ({
      slot,
      label: label(b.setup),
      pilot: b.setup.pilot,
      strategy: selectedTactic(b),
      goal: `${b.driver.phase} · ${b.driver.goal}`,
      route: b.driver.nav.route,
      targetSlot: b.driver.targetSlot,
    }));
    const first = bots[0]!;
    this.current = {
      frame: this.frame,
      phase: finished ? 'finished' : 'fighting',
      arena: 'Temple',
      roundTimeMs: (elapsed * 1000) / 60,
      fighters: ps.map((p, slot) => {
        const tile = tileFor(this.mesh, p, p.tile);
        return {
          slot,
          name: characterName(p.character),
          label: label(this.bots[slot]!.setup),
          role: 'bot',
          health: p.dead ? 0 : Math.max(1, Math.round(p.health * 100)),
          maxHealth: 100,
          weapon: weaponName(p.weapon),
          ammo: p.loaded,
          shielded: p.armour > 0,
          out: false,
          place: null,
          x: p.x,
          z: p.z,
          heading: heading(p),
          level: this.level(tile.y),
          y: floorHeight(tile, p),
        };
      }),
      balloons: this.bots[0]!.view.pickups.map((k) => ({
        id: k.id,
        color: k.kind === 'armour' ? 'yellow' : 'red',
        x: k.x,
        z: k.z,
        level: this.level(k.y),
        ready: props.find((p) => p.id === k.id)?.timer === 0,
      })),
      shots: [],
      goal: first.goal,
      route: first.route,
      targetSlot: first.targetSlot,
      bots,
    };
    if (g.clock - this.lastEmit >= 6 || finished) {
      this.lastEmit = g.clock;
      this.emit('battle', this.current);
      this.emit('fps', {
        frame: this.frame,
        tick: g.clock,
        scores: this.scores(ps, matrix),
        observations: this.bots.map((b, slot) => {
          const visible = b.view.fireTarget;
          const other = visible?.opponent ?? b.view.opponent;
          return {
            slot,
            currentArea: placeName(this.mesh, ps[slot]!, ps[slot]!.tile),
            seesOpponent: !!visible,
            opponent:
              other && !other.dead
                ? {
                    slot: other.slot,
                    at: { x: other.x, y: other.floorY, z: other.z },
                    area: placeName(this.mesh, other, other.tile),
                    summary: opponentSummary(ps[slot]!, other),
                  }
                : null,
            own: {
              weapon: weaponName(ps[slot]!.weapon),
              loaded: ps[slot]!.loaded,
              reserve: ps[slot]!.reserve,
              health: Math.max(0, ps[slot]!.health),
              armour: Math.max(0, ps[slot]!.armour),
              dead: ps[slot]!.dead,
              owned: ps[slot]!.ownedWeapons.map(weaponName),
            },
            pickups: b.view.pickups.map((k) => ({
              id: k.id,
              available: k.available,
              observedAtTick: k.observedAt,
              expectedReturnTick: k.due,
            })),
          };
        }),
        plans: this.bots.map((b, slot) => ({
          slot,
          goal: b.driver.goal,
          phase: b.driver.phase,
          liveQuestions:
            b.setup.pilot === 'script' || ps[slot]!.dead || !b.view.opponent
              ? []
              : b.setup.strategy === GEAR_DUELIST || gearDuelistVariant(b.setup.strategy)
                ? b.view.fightTargets.length > 1
                  ? ['fight']
                  : []
                : ['strategy'],
          strategy: selectedTactic(b),
          fire: { ...b.driver.fire },
          decisionSeq: b.brain.latch.lastApplied,
          destinationName: b.driver.target ? placeName(this.mesh, b.driver.target) : 'Holding position',
          fundamentals: b.driver.floor?.reason ?? null,
          nav: {
            doorPresses: b.driver.nav.doorPresses,
            recoveries: b.driver.nav.recoveries,
            reroutes: b.driver.nav.reroutes,
          },
          route: [...b.driver.nav.route],
          target: b.driver.target ? { x: b.driver.target.x, y: b.driver.target.y, z: b.driver.target.z } : null,
          targetSlot: b.driver.targetSlot,
        })),
      });
    }
    if (g.clock - this.lastStats >= 60) {
      this.lastStats = g.clock;
      this.bots.forEach((b, slot) =>
        this.emit('stats', {
          ...stats(b.brain, performance.now() - this.began, this.frame, performance.now() - this.began, 0),
          slot,
        }),
      );
    }
    if (this.frame % 120 === 0)
      console.log(
        '[ge:trace]',
        JSON.stringify({
          frame: this.frame,
          tick: g.clock,
          players: ps,
          bots: this.bots.map((b) => ({
            goal: b.driver.goal,
            target: b.driver.target,
            visible: b.driver.fire.visible,
            aim: b.driver.lastAim,
            phase: b.driver.phase,
            fire: b.driver.fire,
            opponentArea: b.view.opponent?.room ?? null,
            strategy: selectedTactic(b),
            stuck: b.driver.nav.stuckFrames,
          })),
          matrix,
        }),
      );
    this.previous = ps;
    this.previousMatrix = matrix;
    this.previousTick = g.clock;
    if (finished) {
      const scores = this.scores(ps, matrix);
      const results = this.bots.map((b, slot) => ({
        slot,
        label: label(b.setup),
        pilot: b.setup.pilot,
        strategy: b.setup.strategy ?? null,
        place: 1 + scores.filter((s) => s.score > scores[slot]!.score).length,
        healthLeft: Math.round(Math.max(0, ps[slot]!.health) * 100),
        hitsLanded: ps[slot]!.hits,
        hitsTaken: b.hitsTaken,
        shotsFired: ps[slot]!.shots,
        stats: stats(b.brain, performance.now() - this.began, this.frame, performance.now() - this.began, 0),
      }));
      const f = results[0]!,
        battle: MultiBattleFinished = {
          pilot: f.pilot,
          arena: 'Temple',
          place: f.place,
          roundTimeMs: this.current.roundTimeMs,
          healthLeft: f.healthLeft,
          hitsLanded: f.hitsLanded,
          hitsTaken: f.hitsTaken,
          shotsFired: f.shotsFired,
          stats: f.stats,
          bots: results,
        };
      this.emit('battleFinished', battle);
      this.emit('fpsFinished', {
        botVersion: GE_BOT_VERSION,
        battle,
        scores,
        setup: this.setup,
        termination: g.over ? 'native-game-over' : 'evaluation-time-limit',
      });
      this.stop();
    }
  }
}
const OPENING_KEY = 'kn-dojo-ge-opening';
/** The page fetches one private opening state at a time, as the round-robin reaches it. */
export async function createBattle(
  container: HTMLElement,
  rom: ArrayBuffer,
  setups?: BotSetup[],
): Promise<GoldenEyeBattle> {
  const bots = validateBots(
    setups ?? [
      { pilot: 'script', strategy: GEAR_DUELIST },
      { pilot: 'script', strategy: GEAR_DUELIST },
    ],
  );
  const seats = bots.length;
  const storageKey = seats === 4 ? `${OPENING_KEY}-ffa` : OPENING_KEY;
  let next = 0;
  try {
    const stored = Number(localStorage.getItem(storageKey));
    if (Number.isInteger(stored) && stored >= 0 && stored < openingsFor(seats).length) next = stored;
  } catch {
    /* storage blocked: start the rotation at the first opening */
  }
  const fetchState = async (opening: Opening): Promise<Uint8Array | null> => {
    const identity = await coreIdentity();
    // Local trainers intercept this URL with a file from their own machine.
    // Production has no state endpoint; a 404 takes the existing menu route.
    const response = await fetch(
      `/api/dojo/states/${ROM_SHA1}/${identity.hash}?slots=${seats}&characters=${opening.order}&start=${opening.start}`,
      { headers: await authorizationHeaders(), cache: 'no-store' },
    );
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  };
  const first = openingAt(next, seats);
  let bytes: Uint8Array | undefined;
  try {
    bytes = (await fetchState(first)) ?? undefined;
  } catch (e) {
    console.log('[ge:state-fallback]', String(e));
  }
  const loaded = await create(container, rom, bytes, first);
  loaded.run.stateSource = fetchState;
  console.log('[ge:boot]', JSON.stringify({ source: loaded.source, fallback: loaded.fallback }));
  const battle = new GoldenEyeBattle(loaded.run, bots);
  battle.openingIndex = next;
  battle.onOpeningAdvance = (n) => {
    try {
      localStorage.setItem(storageKey, String(n));
    } catch {
      /* the rotation restarts next visit */
    }
  };
  return battle;
}
