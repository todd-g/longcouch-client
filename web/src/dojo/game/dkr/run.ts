import { DrivingDiagnostics } from './diagnostics.ts';
import type { ArenaMap, DojoBattleEvents, DojoBattleRun } from '../../battle-types.ts';
import type {
  BotSetup,
  BotResult,
  BotStatus,
  MultiBattleStatus,
  MultiBattleFinished,
  FromBot,
} from '../../multi-types.ts';
import type { DojoStats, Pilot } from '../../types.ts';
import { authorizationHeaders, DecisionBrain as Brain } from '../brain.ts';
import { stats } from '../stats.ts';
import { bootFromState, create, neutral } from './bootstrap.ts';
import type { DkrRun } from './bootstrap.ts';
import { BattleDriver } from './driver.ts';
import {
  battlePolicy,
  perception,
  multiPerception,
  multiPolicy,
  strategyLabel,
  STRATEGIES,
  TUNING,
  usesStrategy,
} from './questions.ts';
import type { BattleIntent } from './intent.ts';
import { detectHits, fighters } from './events.ts';
import type { Graph, Weapon } from './memory.ts';
import { level, nodeFor } from './navigation.ts';
import { sample } from './probe.ts';
import type { Sample } from './probe.ts';
import { coreIdentity, ROM_SHA1 } from './state.ts';
import { targeting } from './targeting.ts';

const ARENA = 'Icicle Pyramid';
export function validateBots(bots: BotSetup[]): BotSetup[] {
  if (bots.length < 1 || bots.length > 2) throw Error('DKR supports one or two bots');
  return bots.map((b) => {
    if (!['script', 'jev', 'random'].includes(b.pilot)) throw Error('DKR supports bot pilots only');
    const strategy = b.strategy ?? 'hunter';
    if (b.pilot === 'jev' && !STRATEGIES.some((s) => s.id === strategy)) throw Error(`Unknown strategy ${strategy}`);
    return { pilot: b.pilot, ...(b.pilot === 'jev' ? { strategy } : {}) };
  });
}
interface Bot {
  port: number;
  slot: number;
  pilot: Pilot;
  strategy: string | null;
  preferredStrategy: string;
  driver: BattleDriver;
  diagnostics: DrivingDiagnostics;
  brain: Brain<BattleIntent>;
  firstRed?: { frame: number; id: number } | undefined;
  shotsFired: number;
  hitsTaken: number;
  hitsLanded: number;
  reflexFrames: number;
  lastStats: DojoStats;
  endedAt?: number | undefined;
}
export class BattleRun implements DojoBattleRun {
  readonly mode = 'battle';
  private listeners = new Map<keyof DojoBattleEvents, Set<(value: never) => void>>();
  private running = false;
  private frame = 0;
  private fightingFrames = 0;
  private delay = 0;
  private bots: Bot[];
  private previous: Sample | undefined;
  private graph: Graph;
  private seenShots = new Map<number, number>();
  private nextShot = 0;
  private collisionEvidence: { weapon: Weapon; frame: number }[] = [];
  private startedAt = 0;
  private statsAt = 0;
  private lastBattleEmit = 0;
  private statsFrame = 0;
  private battle: MultiBattleStatus | undefined;
  get pilot(): Pilot {
    return this.bots[0]!.pilot;
  }
  // Kept for the existing diagnostic runner.
  get driver(): BattleDriver {
    return this.bots[0]!.driver;
  }
  constructor(
    readonly core: DkrRun,
    setups: BotSetup[] = [{ pilot: 'script' }],
    readonly configured = false,
  ) {
    this.graph = core.mem.graph();
    this.bots = validateBots(setups).map((setup, port) => {
      const slot = core.mem.racers().find((r) => r.playerIndex === port)?.racerIndex;
      if (slot === undefined) throw Error(`Missing human port ${port + 1}`);
      const preferred = setups[port]?.strategy ?? 'hunter';
      const brain = new Brain<BattleIntent>(
        'script',
        () => 0,
        () => null,
        () => {},
        () => {},
        battlePolicy,
      );
      return {
        port,
        slot,
        pilot: setup.pilot,
        strategy: setup.pilot === 'jev' ? setup.strategy! : null,
        preferredStrategy: STRATEGIES.some((s) => s.id === preferred) ? preferred : 'hunter',
        driver: new BattleDriver(
          slot,
          core.mem
            .racers()
            .filter((r) => r.playerIndex >= 0)
            .map((r) => r.racerIndex),
        ),
        diagnostics: new DrivingDiagnostics(),
        brain,
        shotsFired: 0,
        hitsTaken: 0,
        hitsLanded: 0,
        reflexFrames: 0,
        lastStats: stats(brain, 0, 0, 1, 0),
      };
    });
    for (const bot of this.bots) bot.brain = this.makeBrain(bot);
    core.onFrame = () => this.after();
    window.addEventListener('pagehide', () => this.stop(), { once: true });
  }
  on<K extends keyof DojoBattleEvents>(event: K, handler: (payload: DojoBattleEvents[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    // SAFETY: keyed registration and dispatch preserve the payload type.
    const fn = handler as (value: never) => void;
    set.add(fn);
    return () => set.delete(fn);
  }
  private emit<K extends keyof DojoBattleEvents>(event: K, payload: DojoBattleEvents[K]): void {
    // SAFETY: the same key indexes registration and dispatch.
    const value = payload as never;
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        fn(value);
      } catch (error) {
        console.error('[dojo:listener]', error);
      }
    }
  }
  private fromBot<T extends object>(bot: Bot, value: T): FromBot<T> {
    return this.bots.length > 1 ? { ...value, slot: bot.slot } : value;
  }
  setPilot(pilot: Pilot): void {
    const bot = this.bots[0]!;
    validateBots([{ pilot, strategy: bot.strategy ?? 'hunter' }]);
    bot.brain.stop();
    bot.pilot = pilot;
    bot.strategy = pilot === 'jev' ? bot.preferredStrategy : null;
    bot.brain = this.makeBrain(bot);
    if (this.running && bot.endedAt === undefined) bot.brain.start();
  }
  private makeBrain(bot: Bot): Brain<BattleIntent> {
    const strategic = usesStrategy(this.bots.length, this.configured, bot.pilot);
    return new Brain(
      bot.pilot,
      () => this.frame,
      () =>
        this.battle?.phase === 'fighting' && this.previous && bot.endedAt === undefined
          ? strategic
            ? multiPerception(
                this.previous,
                this.graph,
                bot.slot,
                bot.pilot === 'jev' ? bot.strategy! : 'hunter',
                this.bots.map((b) => b.slot),
              )
            : perception(this.previous, this.graph, bot.slot)
          : null,
      (d) => this.emit('decisionSent', this.fromBot(bot, d)),
      (d) => this.emit('decision', this.fromBot(bot, d)),
      strategic ? multiPolicy(bot.pilot === 'jev' ? bot.strategy! : 'hunter') : battlePolicy,
    );
  }
  async start(): Promise<void> {
    this.stop();
    this.core.restart();
    this.graph = this.core.mem.graph();
    this.frame = this.fightingFrames = this.statsFrame = this.lastBattleEmit = 0;
    this.previous = undefined;
    this.seenShots.clear();
    this.nextShot = 0;
    this.collisionEvidence = [];
    this.battle = undefined;
    this.startedAt = this.statsAt = performance.now();
    this.delay = crypto.getRandomValues(new Uint32Array(1))[0]! % 61;
    console.log(
      '[dkr:round]',
      JSON.stringify({
        pilot: this.pilot,
        startDelayFrames: this.delay,
        ...(this.bots.length > 1
          ? { bots: this.bots.map((b) => ({ slot: b.slot, pilot: b.pilot, strategy: b.strategy })) }
          : {}),
      }),
    );
    for (const bot of this.bots) {
      bot.driver = new BattleDriver(
        bot.slot,
        this.bots.map((b) => b.slot),
      );
      bot.diagnostics = new DrivingDiagnostics();
      bot.firstRed = undefined;
      bot.shotsFired = bot.hitsTaken = bot.hitsLanded = bot.reflexFrames = 0;
      bot.endedAt = undefined;
      bot.brain = this.makeBrain(bot);
      bot.lastStats = stats(bot.brain, 0, 0, 1, 0);
    }
    this.running = true;
    const arena: ArenaMap = {
      arena: ARENA,
      nodes: this.graph.nodes.map((n) => ({ id: n.id, x: n.x, z: n.z, level: level(n.elevation) })),
      links: this.graph.edges,
    };
    this.emit('arena', arena);
    for (const bot of this.bots) bot.brain.start();
    this.after(false);
    this.core.resume();
  }
  stop(): void {
    this.running = false;
    for (const bot of this.bots) bot.brain.stop();
    this.core.pause();
    this.core.pad = neutral();
    this.core.portPads = [neutral(), neutral(), neutral()];
  }
  private after(advance = true): void {
    if (!this.running) return;
    if (advance) {
      this.frame++;
      for (const bot of this.bots) {
        const pad = bot.port === 0 ? this.core.pad : this.core.portPads[bot.port - 1]!;
        if (pad.stickSource === 'reflex' || Object.values(pad.held).includes('reflex')) bot.reflexFrames++;
        this.emit('pad', this.fromBot(bot, { ...pad, frame: this.frame }));
      }
    }
    const current = sample(this.core);
    const fighting = current.gates.countdown === 0;
    if (fighting && advance) this.fightingFrames++;
    const final = current.gates.result === 1;
    const now = performance.now();
    for (const w of current.weapons) {
      if (!this.seenShots.has(w.object)) {
        this.seenShots.set(w.object, ++this.nextShot);
        const shooter = current.racers.find((r) => r.object === w.owner);
        const bot = this.bots.find((b) => b.slot === shooter?.racerIndex);
        if (bot && shooter) {
          bot.shotsFired++;
          const acquisition = targeting(shooter, current.racers);
          console.debug(
            '[dkr:shot]',
            JSON.stringify({
              frame: this.frame,
              ...this.slotTag(bot),
              kind: w.id,
              actualTarget: current.racers.find((r) => r.object === w.target)?.racerIndex ?? null,
              expectedTarget: current.racers.find((r) => r.object === acquisition.selected)?.racerIndex ?? null,
              nearest: current.racers.find((r) => r.object === acquisition.nearest)?.racerIndex ?? null,
              candidates: acquisition.candidates,
            }),
          );
        }
      }
      if (w.hit && current.racers.some((r) => r.object === w.hit))
        this.collisionEvidence.push({ weapon: w, frame: this.frame });
    }
    if (this.bots.length > 1 && this.previous)
      for (const w of this.previous.weapons) {
        if (!current.weapons.some((live) => live.object === w.object)) {
          const collision = this.core.mem.removedCollision(w);
          if (collision && current.racers.some((r) => r.object === collision.hit))
            this.collisionEvidence.push({ weapon: collision, frame: this.frame });
        }
      }
    this.collisionEvidence = this.collisionEvidence.filter((e) => this.frame - e.frame <= 8);
    if (this.previous)
      for (const hit of detectHits(
        this.previous,
        current,
        this.frame,
        this.collisionEvidence.map((e) => e.weapon),
      )) {
        this.emit('hit', hit);
        for (const bot of this.bots) {
          if (hit.on === bot.slot) bot.hitsTaken++;
          if (hit.by === bot.slot && hit.on !== bot.slot) bot.hitsLanded++;
        }
        this.collisionEvidence = this.collisionEvidence.filter(
          (e) => e.weapon.hit !== current.racers.find((r) => r.racerIndex === hit.on)?.object,
        );
      }
    const living = new Set(current.weapons.map((w) => w.object));
    for (const ptr of this.seenShots.keys()) if (!living.has(ptr)) this.seenShots.delete(ptr);
    for (const b of this.bots) {
      const bot = current.racers.find((r) => r.racerIndex === b.slot)!;
      const old = this.previous?.racers.find((r) => r.racerIndex === b.slot);
      if (
        old &&
        bot.balloon === 1 &&
        bot.ammo > 0 &&
        (bot.ammo > old.ammo || bot.level > old.level || old.balloon !== 1)
      ) {
        const red = current.balloons
          .filter((r) => r.type === 1)
          .sort(
            (a, c) =>
              Math.hypot(a.x - bot.x, a.y - bot.y, a.z - bot.z) - Math.hypot(c.x - bot.x, c.y - bot.y, c.z - bot.z),
          )[0];
        if (red && bot.level === 0) b.firstRed = { frame: this.frame, id: red.object };
        console.debug(
          '[dkr:pickup]',
          JSON.stringify({
            frame: this.frame,
            ...this.slotTag(b),
            id: red?.object ?? null,
            upgrade: bot.level,
            doublePassFrames: bot.level > 0 && b.firstRed ? this.frame - b.firstRed.frame : null,
            sameBalloon: bot.level > 0 && b.firstRed ? red?.object === b.firstRed.id : null,
          }),
        );
      }
      if (bot.health <= 0 && b.endedAt === undefined) {
        b.endedAt = now;
        b.brain.stop();
        console.debug(
          '[dkr:eliminated]',
          JSON.stringify({
            frame: this.frame,
            slot: b.slot,
            result: current.gates.result,
            racers: current.racers.map((r) => ({ slot: r.racerIndex, health: r.health, place: r.place })),
          }),
        );
      }
      if (fighting && advance) {
        const objective =
          bot.balloon === 1 && bot.ammo > 0 && bot.level >= 1
            ? current.racers.find((r) => r.racerIndex === b.driver.targetSlot)
            : b.driver.red;
        b.diagnostics.observe(
          bot,
          this.graph.nodes.find((n) => n.id === b.driver.route[0]),
          objective ? nodeFor(objective, this.graph).elevation : undefined,
          (this.fightingFrames * 1000) / 60,
        );
      }
      const pad =
        fighting && !final && this.fightingFrames > this.delay
          ? b.driver.drive(current, this.graph, this.frame, b.pilot, b.brain.intent)
          : neutral();
      if (b.port === 0) this.core.pad = pad;
      else this.core.portPads[b.port - 1] = pad;
      if (b.driver.reflex)
        this.emit('reflex', this.fromBot(b, { frame: this.frame, name: 'Recovery', detail: b.driver.reflex }));
    }
    if (fighting && advance && this.frame % 60 === 0)
      console.debug(
        '[dkr:trace]',
        JSON.stringify({
          frame: this.frame,
          timeMs: (this.fightingFrames * 1000) / 60,
          rng: current.rng,
          route: this.driver.route,
          goal: this.driver.goal,
          pad: this.core.pad,
          ...(this.bots.length > 1
            ? {
                bots: this.bots.map((b) => ({
                  slot: b.slot,
                  route: b.driver.route,
                  goal: b.driver.goal,
                  intent: b.brain.intent,
                })),
              }
            : {}),
          racers: current.racers.map((r) => ({
            slot: r.racerIndex,
            x: r.x,
            y: r.y,
            z: r.z,
            elevation: r.elevation,
            speed: r.forwardVelocity,
            rotation: r.rotation,
            heading: r.heading,
            health: r.health,
            ammo: r.ammo,
            balloon: r.balloon,
            upgrade: r.level,
            node: this.core.mem.pointer(r.racer + 0x154),
            nextNode: this.core.mem.pointer(r.racer + 0x158),
          })),
        }),
      );
    this.previous = current;
    const statuses: BotStatus[] = this.bots.map((b) => ({
      slot: b.slot,
      label: strategyLabel(b.pilot, b.strategy),
      pilot: b.pilot,
      strategy: b.strategy,
      goal: current.racers.find((r) => r.racerIndex === b.slot)!.health <= 0 ? 'Out of the round' : b.driver.goal,
      route: [...b.driver.route],
      targetSlot: b.driver.targetSlot,
    }));
    const first = statuses[0]!;
    this.battle = {
      frame: this.frame,
      phase: final ? 'finished' : fighting ? 'fighting' : 'countdown',
      arena: ARENA,
      roundTimeMs: (this.fightingFrames * 1000) / 60,
      fighters: fighters(
        current,
        this.bots.map((b) => b.slot),
      ).map((f) => {
        const b = statuses.find((b) => b.slot === f.slot);
        return { ...f, ...(this.bots.length > 1 && b ? { label: b.label } : {}) };
      }),
      balloons: current.balloons.map((b) => ({
        id: b.object,
        color:
          b.type === 1 ? 'red' : b.type === 2 ? 'green' : b.type === 3 ? 'yellow' : b.type === 4 ? 'blue' : 'rainbow',
        x: b.x,
        z: b.z,
        level: level(nodeFor(b, this.graph).elevation),
        ready: b.timer === 0,
      })),
      shots: current.weapons.flatMap((w) => {
        const owner = current.racers.find((r) => r.object === w.owner);
        return owner
          ? [
              {
                id: this.seenShots.get(w.object)!,
                kind: w.id === 0 ? ('homing missile' as const) : w.id === 2 ? ('mine' as const) : ('missile' as const),
                x: w.x,
                z: w.z,
                level: level(nodeFor(w, this.graph).elevation),
                owner: owner.racerIndex,
                target: current.racers.find((r) => r.object === w.target)?.racerIndex ?? null,
              },
            ]
          : [];
      }),
      goal: first.goal,
      route: first.route,
      targetSlot: first.targetSlot,
      ...(this.bots.length > 1 ? { bots: statuses } : {}),
    };
    if (now - this.lastBattleEmit >= TUNING.statusIntervalMs || final) {
      this.lastBattleEmit = now;
      this.emit('battle', this.battle);
    }
    if (now - this.statsAt >= 1000 || final) {
      for (const b of this.bots) {
        b.lastStats = stats(
          b.brain,
          (b.endedAt ?? now) - this.startedAt,
          this.frame - this.statsFrame,
          now - this.statsAt,
          b.reflexFrames,
        );
        b.reflexFrames = 0;
        this.emit('stats', this.fromBot(b, b.lastStats));
      }
      this.statsAt = now;
      this.statsFrame = this.frame;
    }
    if (final) {
      const results: BotResult[] = this.bots.map((b) => {
        const bot = current.racers.find((r) => r.racerIndex === b.slot)!;
        if (bot.place < 1 || bot.place > 4) throw Error('Final DKR place missing');
        console.debug('[dkr:driving]', JSON.stringify({ ...b.diagnostics.summary(), ...this.slotTag(b) }));
        return {
          slot: b.slot,
          label: strategyLabel(b.pilot, b.strategy),
          pilot: b.pilot,
          strategy: b.strategy,
          place: bot.place,
          healthLeft: Math.max(0, bot.health),
          hitsLanded: b.hitsLanded,
          hitsTaken: b.hitsTaken,
          shotsFired: b.shotsFired,
          stats: b.lastStats,
        };
      });
      const first = results[0]!;
      const result: MultiBattleFinished = {
        pilot: first.pilot,
        arena: ARENA,
        place: first.place,
        roundTimeMs: this.battle.roundTimeMs,
        healthLeft: first.healthLeft,
        hitsLanded: first.hitsLanded,
        hitsTaken: first.hitsTaken,
        shotsFired: first.shotsFired,
        stats: first.stats,
        ...(this.bots.length > 1 ? { bots: results } : {}),
      };
      this.emit('battleFinished', result);
      this.stop();
    }
  }
  private slotTag(b: Bot): { slot?: number } {
    return this.bots.length > 1 ? { slot: b.slot } : {};
  }
}
export async function createBattle(
  container: HTMLElement,
  rom: ArrayBuffer,
  setups?: BotSetup[],
): Promise<DojoBattleRun> {
  const bots = validateBots(setups ?? [{ pilot: 'script' }]);
  let bytes: Uint8Array | undefined;
  try {
    const core = await coreIdentity();
    // Local trainers intercept this URL with a file from their own machine.
    // Production has no state endpoint; a 404 takes the existing menu route.
    const response = await fetch(
      `/api/dojo/states/${ROM_SHA1}/${core.hash}${bots.length > 1 ? `?slots=${bots.length}` : ''}`,
      { headers: await authorizationHeaders(), cache: 'no-store' },
    );
    if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
    else console.info('[dkr:state]', `No private countdown (${response.status}); using menus`);
  } catch (error) {
    console.info('[dkr:state]', String(error));
  }
  let run: DkrRun;
  if (bytes) {
    const loaded = await bootFromState(container, rom, bytes, bots.length);
    run = loaded.run;
    console.info('[dkr:state]', JSON.stringify({ source: loaded.source, fallback: loaded.fallback }));
  } else {
    run = await create(container, rom, bots.length);
    await run.ready();
  }
  return new BattleRun(run, setups ?? bots, setups !== undefined);
}
