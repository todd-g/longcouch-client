/*
 * What each bot's code decided, for /dojo/live: the recorder's half. The run's
 * `fps` status already says what each bot's code is doing (its goal and where
 * it's going, whether it sees the opponent, its trigger, its track of the
 * opponent, its own HUD); this turns a stream of those snapshots into the
 * timeline's decision events, recorded only when something changes, plus a
 * low-rate sample of each bot's state. It reads the status and nothing else,
 * so a recorded round plays exactly as an unrecorded one.
 *
 * Every event carries a short machine-readable kind and reason; the page's
 * words (words.ts) turn them into sentences. Goals are the pilot's own
 * strings (game/ge/pilot.ts PilotDriver.goal), read by their wording here.
 */
import type { FpsStatus } from '../fps-types.ts';

/** What the code is doing, by its goal. */
export type IntentKind =
  | 'start'
  | 'respawn'
  | 'defend'
  | 'equip'
  | 'reload'
  | 'rearm'
  | 'ammo'
  | 'weapon'
  | 'armour'
  | 'wait-pickup'
  | 'engage'
  | 'retreat'
  | 'unstick'
  | 'pursue'
  | 'flank'
  | 'hold'
  | 'opponent-respawn'
  | 'chase-seen'
  | 'chase-radar'
  | 'stairs'
  | 'glance'
  | 'cut-off'
  | 'search'
  | 'sweep'
  | 'on-top'
  | 'reacquire'
  | 'pre-aim'
  | 'other';

/** Why the trigger is held or not. */
export type FireReason =
  | 'firing'
  | 'reaction'
  | 'aim'
  | 'pitch'
  | 'reloading'
  | 'switching'
  | 'holstered'
  | 'no-ammo'
  | 'unarmed'
  | 'no-sight'
  | 'dead'
  | 'other';

const GOALS: [RegExp, IntentKind][] = [
  [/^Learning Temple/, 'start'],
  [/^Waiting to respawn/, 'respawn'],
  [/^Defending at point-blank/, 'defend'],
  [/^Equipping an owned gun/, 'equip'],
  [/^Reloading/, 'reload'],
  [/^Re-arming at the /, 'rearm'],
  [/^Getting ammunition/, 'ammo'],
  [/^(Getting body armour|Recovering at the nearest armour)/, 'armour'],
  [/^Getting the /, 'weapon'],
  [/^(Waiting outside the |Timing a pickup respawn)/, 'wait-pickup'],
  [
    /^(Closing in and shooting|Pressing a vulnerable opponent|Holding the doorway while shooting|Aiming for the head|Firing from a corner peek|Finishing a weakened opponent)/,
    'engage',
  ],
  [/^(Pursuing the opponent|Peeking out of cover|Joining a fight)/, 'pursue'],
  [/^Flanking the opponent/, 'flank'],
  [
    /^(Holding outside a covered doorway|Holding an angle|Moving to hold|Holding cover while recovering|Waiting behind the corner|Waiting on the predicted respawn)/,
    'hold',
  ],
  [/^Waiting for the opponent to respawn/, 'opponent-respawn'],
  [/^(Backing off while returning fire|Disengaging while|Returning to cover after firing)/, 'retreat'],
  [/^Strafing out from a wall/, 'unstick'],
  [/^Following the remembered route/, 'chase-seen'],
  [/^Following radar/, 'chase-radar'],
  [/^Taking stairs to the radar/, 'stairs'],
  [/^Turning (toward|to find) the (very )?close radar contact/, 'glance'],
  [/^Cutting off the armour route/, 'cut-off'],
  [/^(Searching weapon routes|Checking nearby routes|Patrolling for a sighting)/, 'search'],
  [/^Sweeping the room/, 'sweep'],
  [/^Radar has them (right here|on top of us)/, 'on-top'],
  [/^Tracking where the opponent just went/, 'reacquire'],
  [/^Pre-aiming (the corner|through the opening)/, 'pre-aim'],
];

export function goalKind(goal: string): IntentKind {
  for (const [pattern, kind] of GOALS) if (pattern.test(goal)) return kind;
  return 'other';
}

/** The weapon a goal names ("Getting the Klobb", "Re-arming at the DD44 spawn", "Sweeping the room: DD44"), else null. */
export function goalItem(goal: string): string | null {
  const swept = /^Sweeping the room: (.+)$/.exec(goal)?.[1];
  if (swept) return swept === 'ammo' || swept === 'armour' ? null : swept;
  return /^Getting the (.+)$/.exec(goal)?.[1] ?? /^Re-arming at the (.+) spawn$/.exec(goal)?.[1] ?? null;
}

/** The supply floor's reasons (pilot.ts fundamentals / supplyFloor), as codes. */
const FLOORS: [RegExp, string][] = [
  [/^point-blank/, 'point-blank'],
  [/^unarmed: equip/, 'unarmed-owned'],
  [/^empty magazine/, 'empty-mag'],
  [/^unarmed/, 'unarmed'],
  [/^out of ammo/, 'out-of-ammo'],
  [/^weak gun/, 'weak-gun'],
  [/^under one magazine/, 'low-ammo'],
  [/^better gun on the way/, 'better-gun-near'],
  [/^body armour on the way/, 'armour-near'],
];

type Plan = FpsStatus['plans'][number];
type Observation = FpsStatus['observations'][number];

/**
 * Why the code chose this goal: the supply floor's reason when one applies,
 * else what drove it (Jev's pick, the strategy's habit, the track).
 */
export function intentReason(kind: IntentKind, plan: Plan, view: Observation | undefined, jev: boolean): string {
  if (plan.fundamentals) {
    for (const [pattern, code] of FLOORS) if (pattern.test(plan.fundamentals)) return code;
    return 'floor';
  }
  switch (kind) {
    case 'engage':
      return 'in-sight';
    case 'retreat':
      return 'hurt';
    case 'unstick':
      return 'blocked';
    case 'ammo':
    case 'weapon':
    case 'armour':
    case 'wait-pickup':
      if (jev && (plan.resource === 're-arm' || plan.resource === 'armour')) return `pick-${plan.resource}`;
      if (view?.track?.stale) return 'track-cold';
      if (view?.own && view.own.health < 0.35) return 'hurt';
      return 'supply';
    case 'pursue':
    case 'flank':
    case 'hold':
      return view?.opponent ? 'opponent-position' : 'none';
    case 'chase-seen':
      return jev && plan.candidate === 'last-seen-route' ? 'pick-route' : 'last-seen';
    case 'chase-radar':
    case 'stairs':
    case 'glance':
      return 'radar';
    case 'cut-off':
      return jev ? 'pick-cut-off' : 'cut-off';
    case 'search':
      return view?.track?.stale ? 'track-cold' : 'no-floor';
    case 'sweep':
      return 'in-room';
    case 'on-top':
      return 'radar';
    case 'reacquire':
    case 'pre-aim':
      return view?.opponent ? 'opening-ahead' : 'just-lost';
    case 'respawn':
      return 'dead';
    default:
      return 'none';
  }
}

export function fireReason(fire: Plan['fire'], own: Observation['own'] | undefined): FireReason {
  if (!fire) return 'other';
  if (fire.triggerHeld) return 'firing';
  const b = fire.blockedBy ?? '';
  if (b.startsWith('dead')) return 'dead';
  if (!fire.visible || b.startsWith('opponent not visible')) return 'no-sight';
  if (b === 'reaction delay') return 'reaction';
  if (b === 'turning toward opponent') return 'aim';
  if (b === 'correcting pitch') return 'pitch';
  if (b === 'weapon switching') return 'switching';
  if (b.includes('reload')) return 'reloading';
  if (b.startsWith('weapon holstered')) return 'holstered';
  if (b.startsWith('unarmed')) return 'unarmed';
  if (b.includes('ammo') || (own && own.loaded <= 0)) return 'no-ammo';
  return 'other';
}

/** Engaging aims at the opponent, so its destination is wherever they are: not a decision. */
const TARGETS_OPPONENT: ReadonlySet<IntentKind> = new Set([
  'engage',
  'retreat',
  'unstick',
  'defend',
  'glance',
  'on-top',
  'reacquire',
]);

export type MindEvent =
  | {
      t: number;
      type: 'intent';
      slot: number;
      kind: IntentKind;
      reason: string;
      /** The pilot's own words for the goal. */
      goal: string;
      /** Where it's going (a Temple callout), when that's part of the decision. */
      dest: string | null;
      /** The gun it's going for, when it names one. */
      item: string | null;
    }
  | { t: number; type: 'fire'; slot: number; on: boolean; reason: FireReason; yaw: number | null }
  | {
      t: number;
      type: 'sight';
      slot: number;
      seen: boolean;
      /** Where the opponent was (seen) or was last seen (lost). */
      area: string | null;
      /** Lost: which way they were going (radians, 0 north, clockwise), when known. */
      heading: number | null;
    }
  | { t: number; type: 'track'; slot: number; area: string; stale: boolean }
  | { t: number; type: 'nav'; slot: number; what: 'door' | 'back-off' | 'reroute'; dest: string | null }
  | {
      t: number;
      type: 'supply';
      slot: number;
      what: 'weapon' | 'ammo' | 'armour';
      item: string | null;
      /** Rounds gained (ammo), or armour points 0–100 (armour). */
      amount: number;
    };

/** One bot's state, a few times a second. */
export interface MindSample {
  t: number;
  slot: number;
  weapon: string;
  loaded: number;
  reserve: number;
  /** 0–100. */
  health: number;
  /** 0–100. */
  armour: number;
  dead: boolean;
  sees: boolean;
  opponentSlot?: number;
  /** Current opponent location and HUD in the other split screen (v6 onward). */
  opponent?: { area: string; summary: string } | null;
  /** The trigger: firing, or why it's held (null when the status had no fire record). */
  fire: FireReason | null;
  /** How far off the aim is, whole degrees left or right, while the opponent is in sight. */
  aim: number | null;
  /** Timeline ms the opponent was last seen (so its age counts up between samples), or null. */
  seenT: number | null;
  seenArea: string | null;
  /** Where last seen, [x, z], and from timeline v3 the height they were at. */
  seenAt: [number, number] | [number, number, number] | null;
  /** Which way the opponent was going when last seen (radians, 2 dp), or null. */
  heading: number | null;
  /** The remembered radar blip: world bearing (radians, 2 dp, null unresolved), when (timeline ms), range. */
  radar: { bearing: number | null; t: number; range: 'close' | 'medium' | 'far' } | null;
  /** Where the bot believes the opponent is now: a callout and [x, z]. */
  predicted: string | null;
  predictedAt: [number, number] | [number, number, number] | null;
  stale: boolean;
  /**
   * Where the bot believes the opponent is, when the recording carries it (newer
   * rounds; the page reads it if it's there and never needs it). Every field is
   * optional: confidence is 0–1 or 0–100.
   */
  belief?: MindBelief | null;
}

export interface MindBelief {
  /** A Temple callout or a short place ("behind north wall"). */
  area?: string | null;
  floor?: string | null;
  confidence?: number | null;
  /** What it rests on: sight, radar, sound, a guess. */
  source?: string | null;
}

/** Bot state is sampled at most this often (3 Hz). */
export const MIND_MS = 333;

const round2 = (n: number): number => Math.round(n * 100) / 100;
const pct = (n: number): number => Math.round(Math.max(0, Math.min(1, n)) * 100);
/** A point as [x, z], with its height when the run sent one (timeline v3). */
const xzy = (p: { x: number; y?: number; z: number }): [number, number] | [number, number, number] =>
  p.y === undefined ? [Math.round(p.x), Math.round(p.z)] : [Math.round(p.x), Math.round(p.z), Math.round(p.y)];

interface Previous {
  intent: string | null;
  fire: string | null;
  sees: boolean | null;
  track: string | null;
  nav: { doorPresses: number; recoveries: number; reroutes: number } | null;
  own: NonNullable<Observation['own']> | null;
  mindAt: number;
}

const fresh = (): Previous => ({
  intent: null,
  fire: null,
  sees: null,
  track: null,
  nav: null,
  own: null,
  mindAt: -Infinity,
});

/** Turns successive `fps` statuses into change events and samples. One per round. */
export class MindRecorder {
  readonly events: MindEvent[] = [];
  readonly samples: MindSample[] = [];
  private prev: Previous[] = [];
  /** Each status's game tick and recording time, to put a game-clock age on the recording's clock. */
  private clock: { tick: number; t: number }[] = [];

  /**
   * The recording time of game tick `tick`. Ages in the status are game time
   * (60 ticks a second), and the game can run slower than the recording's
   * clock, so an age is turned into the tick it happened on and that tick
   * into the time the recording reached it.
   */
  private timeOfTick(tick: number): number {
    const c = this.clock;
    const first = c[0];
    if (!first) return 0;
    if (tick <= first.tick) return Math.max(0, first.t - ((first.tick - tick) * 1000) / 60);
    let lo = 0;
    let hi = c.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c[mid]!.tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const a = c[lo]!;
    const b = c[lo + 1];
    if (!b || b.tick === a.tick) return a.t;
    return a.t + ((tick - a.tick) / (b.tick - a.tick)) * (b.t - a.t);
  }

  /** A game-clock age (ms) at this status, as a recording time. */
  private when(status: FpsStatus, ageMs: number): number {
    return Math.max(0, Math.round(this.timeOfTick(status.tick - (ageMs * 60) / 1000)));
  }

  /** `jev[slot]`: that bot asks Jev (so a route or supply it follows may be Jev's pick). */
  onStatus(t: number, status: FpsStatus, jev: readonly boolean[] = []): void {
    const last = this.clock[this.clock.length - 1];
    if (!last || status.tick > last.tick) this.clock.push({ tick: status.tick, t });
    for (const plan of status.plans) {
      const slot = plan.slot;
      const view = status.observations.find((o) => o.slot === slot);
      this.step(t, slot, plan, view, (this.prev[slot] ??= fresh()), jev[slot] ?? false, (ageMs) =>
        this.when(status, ageMs),
      );
    }
  }

  private step(
    t: number,
    slot: number,
    plan: Plan,
    view: Observation | undefined,
    p: Previous,
    jev: boolean,
    /** A game-clock age at this status, as a recording time. */
    when: (ageMs: number) => number,
  ): void {
    const push = (e: MindEvent): void => {
      this.events.push(e);
    };
    const kind = goalKind(plan.goal);
    const sees = view?.seesOpponent ?? false;

    // Sight first: it's what changes the plan.
    if (p.sees !== null && sees !== p.sees)
      push({
        t,
        type: 'sight',
        slot,
        seen: sees,
        area: view?.opponent?.area ?? view?.track?.seenArea ?? null,
        heading: sees || view?.track?.heading == null ? null : round2(view.track.heading),
      });
    p.sees = sees;

    const reason = intentReason(kind, plan, view, jev);
    const dest = TARGETS_OPPONENT.has(kind) ? null : (plan.destinationName ?? null);
    const intentKey = `${plan.goal}\u0000${dest ?? ''}\u0000${reason}`;
    if (intentKey !== p.intent)
      push({ t, type: 'intent', slot, kind, reason, goal: plan.goal, dest, item: goalItem(plan.goal) });
    p.intent = intentKey;

    if (plan.fire) {
      const why = fireReason(plan.fire, view?.own);
      const on = why === 'firing';
      const key = `${on}:${why}`;
      if (key !== p.fire)
        push({
          t,
          type: 'fire',
          slot,
          on,
          reason: why,
          yaw: plan.fire.yawError === null ? null : Math.round(Math.abs(plan.fire.yawError)),
        });
      p.fire = key;
    }

    const track = view?.track;
    if (track && !sees) {
      const key = `${track.predictedArea}:${track.stale}`;
      // The first status after a sighting is where the chase starts, not a new belief.
      if (p.track !== null && key !== p.track && track.predictedArea !== 'unknown')
        push({ t, type: 'track', slot, area: track.predictedArea, stale: track.stale });
      p.track = key;
    } else if (sees) p.track = null;

    if (plan.nav) {
      const n = plan.nav;
      if (p.nav) {
        if (n.reroutes > p.nav.reroutes) push({ t, type: 'nav', slot, what: 'reroute', dest });
        else if (n.recoveries > p.nav.recoveries) push({ t, type: 'nav', slot, what: 'back-off', dest });
        if (n.doorPresses > p.nav.doorPresses) push({ t, type: 'nav', slot, what: 'door', dest });
      }
      p.nav = { ...n };
    }

    const own = view?.own;
    if (own) {
      const old = p.own;
      if (old && !old.dead && !own.dead) {
        // A gun is picked up when it joins the inventory; switching between carried guns isn't one.
        const gained = (own.owned ?? []).filter(
          (w) => w !== 'none' && w !== 'slappers' && old.owned && !old.owned.includes(w),
        );
        for (const w of gained)
          push({
            t,
            type: 'supply',
            slot,
            what: 'weapon',
            item: w,
            amount: w === own.weapon ? own.loaded + own.reserve : 0,
          });
        if (!gained.length && own.weapon === old.weapon && own.loaded + own.reserve > old.loaded + old.reserve)
          push({
            t,
            type: 'supply',
            slot,
            what: 'ammo',
            item: own.weapon,
            amount: own.loaded + own.reserve - old.loaded - old.reserve,
          });
        if (pct(own.armour) > pct(old.armour) + 1)
          push({ t, type: 'supply', slot, what: 'armour', item: null, amount: pct(own.armour) });
      }
      p.own = own.owned ? { ...own, owned: [...own.owned] } : { ...own };
    }

    if (t - p.mindAt >= MIND_MS && own) {
      p.mindAt = t;
      const seen = view?.lastSeen ?? null;
      this.samples.push({
        t,
        slot,
        weapon: own.weapon,
        loaded: own.loaded,
        reserve: own.reserve,
        health: pct(own.health),
        armour: pct(own.armour),
        dead: own.dead,
        sees,
        ...(view?.opponent !== undefined && {
          opponent: view.opponent ? { area: view.opponent.area, summary: view.opponent.summary } : null,
        }),
        ...(view?.opponent?.slot !== undefined && { opponentSlot: view.opponent.slot }),
        fire: plan.fire ? fireReason(plan.fire, own) : null,
        aim: sees && plan.fire?.yawError != null ? Math.round(Math.abs(plan.fire.yawError)) : null,
        seenT: seen ? when(seen.ageMs) : null,
        seenArea: track?.seenArea ?? null,
        seenAt: seen ? [Math.round(seen.x), Math.round(seen.z), Math.round(seen.y)] : null,
        heading: track?.heading == null ? null : round2(track.heading),
        radar:
          track?.radarRange && track.radarAgeMs != null
            ? {
                bearing: track.radarBearing == null ? null : round2(track.radarBearing),
                t: when(track.radarAgeMs),
                range: track.radarRange,
              }
            : null,
        predicted: track && track.predictedArea !== 'unknown' ? track.predictedArea : null,
        predictedAt: track?.predictedAt ? xzy(track.predictedAt) : null,
        stale: track?.stale ?? true,
      });
    }
  }
}
