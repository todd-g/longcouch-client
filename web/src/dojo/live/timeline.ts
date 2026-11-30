import { geBotLabel } from '../game/ge/modes.ts';
import { GE_BOT_VERSION } from '../game/ge/version.ts';
import type { SkillLevel } from '../game/ge/reflexes.ts';
/*
 * A recorded GoldenEye round's timeline: everything /dojo/live draws beside the
 * video (Jev's answers, phases, shots, hits, kills and deaths, the score, both
 * bots' positions and pads, and from version 2 what each bot's code decided and
 * a few-times-a-second sample of its state), each stamped in ms from the
 * video's first frame.
 *
 * The trainer's recorder (record.ts) fills this from the run's own events.
 * Recording is an observer: positions and headings are the battle status's
 * observer copies and the pads are what the bots already pressed; nothing
 * here is read back by a bot.
 */
import type { Decision, InputSource, PadButton, PadFrame } from '../types.ts';
import type { FpsArena, FpsHit, FpsMatchSetup, FpsScore, FpsShot, FpsStatus } from '../fps-types.ts';
import type { MultiBattleStatus } from '../multi-types.ts';
import { type MindEvent, type MindSample, MindRecorder } from './mind.ts';

/**
 * 2 added the code's decisions (intent, fire, sight, track, nav and supply
 * events) and `minds`. Version 1 rounds (#87) still play: they just have none.
 * 3 added heights for the map's 3/4 view: the floor tiles' corners, each bot's
 * floor in its samples, and the track's sighting and prediction. Older rounds
 * place each floor at its band's height (floors.ts).
 * 4 adds round.players, with one seat record per active port.
 */
export const TIMELINE_VERSION = 4;
/** Position samples land at most this often (10 Hz). */
export const SAMPLE_MS = 100;

export type Phase = 'ARM' | 'FIND' | 'ENGAGE';

export interface RoundBot {
  slot: number;
  port: number;
  character: string;
  pilot: string;
  strategy: string | null;
  level?: SkillLevel;
  /** "Jev · Map control", "Rules only". */
  label: string;
  /** The Temple start pad this port began on, when known. */
  startPad: string | null;
}

export interface RoundInfo {
  id: string;
  /** ISO time the round finished recording. */
  recordedAt: string;
  commit: string;
  /** Absent from rounds recorded before bot versions were stamped. */
  botVersion?: number;
  seed?: number;
  startDelayFrames?: number;
  /** "dave-shaun-start2", when the round began from a named opening. */
  opening: string | null;
  players?: RoundBot[];
  /** Versions 1–3. */
  bots?: RoundBot[];
}
export const roundPlayers = (round: RoundInfo): RoundBot[] => round.players ?? round.bots ?? [];

export interface LiveArena {
  /**
   * Temple's floor tiles, as rounded x/z outlines with the floor's height band (0 lower, 1 middle, 2 upper),
   * and from version 3 each corner's height.
   */
  tiles: { level: number; points: [number, number][]; heights?: number[] }[];
  /** Weapon, ammo and armour spots; `y` from version 3. */
  pickups: { kind: string; x: number; z: number; y?: number }[];
}

export interface QuestionOptionLine {
  /** The option's stable id ("last-seen-route"). */
  name: string;
  /** What it meant in this request ("Follow south to northwest DD44 room; seen just now"). */
  text: string;
  /** Jev's probability for it, 0–1, two places. */
  p: number;
}

export interface QuestionLine {
  label: string;
  /** The picked option's id. */
  picked: string;
  options: QuestionOptionLine[];
}

export interface LiveScore {
  slot: number;
  score: number;
  kills: number;
  deaths: number;
  suicides: number;
}

export type LiveEvent =
  | {
      t: number;
      type: 'question';
      slot: number;
      latencyMs: number;
      status: Decision['status'];
      questions: QuestionLine[];
    }
  | { t: number; type: 'phase'; slot: number; phase: Phase }
  | { t: number; type: 'shot'; slot: number; weapon: string }
  | { t: number; type: 'hit'; by: number | null; on: number; weapon: string; healthLeft: number }
  | { t: number; type: 'kill'; slot: number; victim: number }
  | { t: number; type: 'death'; slot: number; by: number | null }
  | { t: number; type: 'score'; scores: LiveScore[] }
  | MindEvent;

/**
 * One 10 Hz sample: per bot [x, z, heading (radians, 2 dp), height band, health 0–100], and from
 * version 3 the height of the floor under it.
 */
export type BotSample = [number, number, number, number, number] | [number, number, number, number, number, number];

export interface PositionSample {
  t: number;
  bots: BotSample[];
}

/**
 * A pad change: [t, slot, stick x, stick y (both −100..100), held, stick source].
 * `held` is "A.s,Z.r": each held button with who pressed it (SOURCE_CODES).
 * Only frames where something changed are kept.
 */
export type PadSample = [number, number, number, number, string, string];

export const SOURCE_CODES: Readonly<Record<InputSource, string>> = {
  jev: 'j',
  script: 's',
  reflex: 'r',
  random: 'n',
  human: 'h',
};

/** The picked option's words, or its id when the request didn't describe it. */
export const pickedText = (q: QuestionLine): string => q.options.find((o) => o.name === q.picked)?.text || q.picked;

/** Ms into the video: never negative, whole ms. */
export const stamp = (origin: number, now: number): number => Math.max(0, Math.round(now - origin));

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function botLabel(pilot: string, strategy: string | null, level?: SkillLevel): string {
  return geBotLabel(pilot, strategy, level);
}

export function roundBots(setup: readonly FpsMatchSetup[]): RoundBot[] {
  return setup.map((s) => {
    const bot: RoundBot = {
      slot: s.slot,
      port: s.port,
      character: s.character.name,
      pilot: s.pilot,
      strategy: s.strategy,
      label: botLabel(s.pilot, s.strategy, s.level),
      startPad: s.spawn.name ?? null,
    };
    if (s.level) bot.level = s.level;
    return bot;
  });
}

export function liveArena(arena: FpsArena): LiveArena {
  const band = (y: number): number => (y < -180 ? 0 : y < 220 ? 1 : 2);
  return {
    tiles: arena.tiles.map((t) => ({
      level: band(t.points.reduce((n, p) => n + p.y, 0) / Math.max(1, t.points.length)),
      points: t.points.map((p): [number, number] => [Math.round(p.x), Math.round(p.z)]),
      heights: t.points.map((p) => Math.round(p.y)),
    })),
    pickups: arena.pickups.map((k) => ({
      kind: k.weapon ?? k.kind,
      x: Math.round(k.x),
      z: Math.round(k.z),
      y: Math.round(k.y),
    })),
  };
}

const BUTTON_ORDER: readonly PadButton[] = [
  'A',
  'B',
  'Z',
  'START',
  'L',
  'R',
  'DU',
  'DD',
  'DL',
  'DR',
  'CU',
  'CD',
  'CL',
  'CR',
];

/** A pad frame as stored: stick in hundredths, held buttons with their source. */
export function packPad(
  t: number,
  slot: number,
  pad: Pick<PadFrame, 'held' | 'stickX' | 'stickY' | 'stickSource'>,
): PadSample {
  const held = BUTTON_ORDER.flatMap((b) => {
    const source = pad.held[b];
    return source ? [`${b}.${SOURCE_CODES[source]}`] : [];
  }).join(',');
  return [t, slot, Math.round(pad.stickX * 100), Math.round(pad.stickY * 100), held, SOURCE_CODES[pad.stickSource]];
}

const SOURCE_BY_CODE = new Map<string, InputSource>(
  (['jev', 'script', 'reflex', 'random', 'human'] as const).map((source) => [SOURCE_CODES[source], source]),
);

/** Back to the pad view's shape. */
export function unpackPad(p: PadSample): Pick<PadFrame, 'held' | 'stickX' | 'stickY' | 'stickSource'> {
  const held: Partial<Record<PadButton, InputSource>> = {};
  for (const part of p[4] ? p[4].split(',') : []) {
    const [button, code] = part.split('.');
    // SAFETY: packPad writes only PadButton names and SOURCE_CODES letters.
    held[button as PadButton] = SOURCE_BY_CODE.get(code ?? '') ?? 'script';
  }
  return { held, stickX: p[2] / 100, stickY: p[3] / 100, stickSource: SOURCE_BY_CODE.get(p[5]) ?? 'script' };
}

export interface LiveTimeline {
  /** 1: #87's rounds, without decisions or minds. 2: no heights. */
  version: 1 | 2 | 3 | typeof TIMELINE_VERSION;
  round: RoundInfo;
  durationMs: number;
  arena: LiveArena | null;
  events: LiveEvent[];
  samples: PositionSample[];
  pads: PadSample[];
  /** Each bot's state a few times a second (MIND_MS), from version 2. */
  minds?: MindSample[];
}

/**
 * Builds a round's timeline from the run's events. `now` is the clock the
 * video runs on (performance.now in the page); begin() marks its first frame.
 */
export class TimelineBuilder {
  private origin: number | null = null;
  private events: LiveEvent[] = [];
  private samples: PositionSample[] = [];
  private pads: PadSample[] = [];
  private lastSample = -Infinity;
  private phases: (Phase | null)[] = [];
  private lastScores: LiveScore[] | null = null;
  private lastKillTargets: number[][] = [];
  private lastPads: PadSample[] = [];
  private setup: FpsMatchSetup[] = [];
  private arena: LiveArena | null = null;
  private mind = new MindRecorder();

  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  get started(): boolean {
    return this.origin !== null;
  }

  begin(): void {
    this.origin = this.now();
  }

  /** Round time now, or null before begin(). */
  t(): number | null {
    return this.origin === null ? null : stamp(this.origin, this.now());
  }

  onSetup(setup: FpsMatchSetup[]): void {
    this.setup = setup;
  }

  onArena(arena: FpsArena): void {
    this.arena = liveArena(arena);
  }

  /** A Jev answer. Rules-only bots never ask, and an answer with no questions isn't shown. */
  onDecision(d: Decision & { slot: number }): void {
    const t = this.t();
    if (t === null || d.pilot !== 'jev' || !d.questions.length) return;
    this.events.push({
      t,
      type: 'question',
      slot: d.slot,
      latencyMs: Math.round(d.latencyMs),
      status: d.status,
      questions: d.questions.map((q) => ({
        label: q.label,
        picked: q.picked,
        options: q.options.map((o) => ({ name: o.name, text: o.description, p: round2(o.probability) })),
      })),
    });
  }

  /**
   * The run's status (about 10 a second): phases, the score, and whatever each
   * bot's code decided since the last one.
   */
  onFps(status: FpsStatus): void {
    // SAFETY: the GoldenEye pilot's phase is one of the three (pilot.ts PilotDriver.phase).
    this.onPhases(status.plans.flatMap((p) => (p.phase ? [{ slot: p.slot, phase: p.phase as Phase }] : [])));
    this.onScores(status.scores);
    const t = this.t();
    if (t === null) return;
    this.mind.onStatus(
      t,
      status,
      status.plans.map(({ slot }) => this.setup.find((s) => s.slot === slot)?.pilot === 'jev'),
    );
  }

  onPhases(phases: readonly { slot: number; phase: Phase }[]): void {
    const t = this.t();
    if (t === null) return;
    for (const { slot, phase } of phases) {
      if (this.phases[slot] === phase) continue;
      this.phases[slot] = phase;
      this.events.push({ t, type: 'phase', slot, phase });
    }
  }

  onShot(shot: FpsShot): void {
    const t = this.t();
    if (t === null || shot.kind !== 'bullet' || shot.owner === null) return;
    this.events.push({ t, type: 'shot', slot: shot.owner, weapon: shot.weapon });
  }

  onHit(hit: FpsHit): void {
    const t = this.t();
    if (t === null) return;
    this.events.push({ t, type: 'hit', by: hit.by, on: hit.on, weapon: hit.kind, healthLeft: hit.healthLeft });
  }

  /** The scoreboard, from the run's own scores: kills and deaths are its increments. */
  onScores(scores: readonly FpsScore[]): void {
    const t = this.t();
    if (t === null) return;
    const next = scores.map(({ slot, score, kills, deaths, suicides }) => ({ slot, score, kills, deaths, suicides }));
    const prev = this.lastScores;
    if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
    // A death counts suicides too (memory.ts scoreMatrix): the rest are the other bot's kills.
    const rows: number[][] = [];
    for (const s of scores) {
      const row =
        s.killTargets ?? (scores.length === 2 ? [0, 1].map((i) => (i === s.slot ? s.suicides : s.kills)) : []);
      rows[s.slot] = row;
      for (const [victim, kills] of row.entries()) {
        const by = victim === s.slot ? null : s.slot;
        const prior = this.lastKillTargets[s.slot]?.[victim] ?? 0;
        for (let k = prior; k < kills; k++) {
          if (by !== null) this.events.push({ t, type: 'kill', slot: by, victim });
          this.events.push({ t, type: 'death', slot: victim, by });
        }
      }
    }
    this.lastKillTargets = rows;
    this.lastScores = next;
    this.events.push({ t, type: 'score', scores: next });
  }

  /** Both bots' observer positions, at most every SAMPLE_MS. */
  onStatus(status: MultiBattleStatus): void {
    const t = this.t();
    if (t === null || t - this.lastSample < SAMPLE_MS) return;
    this.lastSample = t;
    this.samples.push({
      t,
      bots: status.fighters.map((f): BotSample => {
        const bot: BotSample = [Math.round(f.x), Math.round(f.z), round2(f.heading), f.level, f.health];
        return f.y === undefined ? bot : [...bot, Math.round(f.y)];
      }),
    });
  }

  /** One frame of a bot's pad; kept only when it differs from that bot's last. */
  onPad(pad: PadFrame & { slot?: number }): void {
    const t = this.t();
    const slot = pad.slot ?? 0;
    if (t === null || slot < 0 || slot >= Math.max(2, this.setup.length)) return;
    const packed = packPad(t, slot, pad);
    const last = this.lastPads[slot];
    if (last && last[2] === packed[2] && last[3] === packed[3] && last[4] === packed[4] && last[5] === packed[5])
      return;
    this.lastPads[slot] = packed;
    this.pads.push(packed);
  }

  finish(info: { id: string; recordedAt: string; commit: string }): LiveTimeline {
    const opening = this.setup.find((s) => s.spawn.opening)?.spawn.opening ?? null;
    const round: RoundInfo = { ...info, opening, players: roundBots(this.setup), botVersion: GE_BOT_VERSION };
    const setup = this.setup[0];
    if (setup?.seed !== undefined) round.seed = setup.seed;
    if (setup?.startDelayFrames !== undefined) round.startDelayFrames = setup.startDelayFrames;
    return {
      version: TIMELINE_VERSION,
      round,
      durationMs: this.t() ?? 0,
      arena: this.arena,
      // Both streams are in time order; merge them so the events stay that way.
      events: mergeByTime(this.events, this.mind.events),
      samples: this.samples,
      pads: this.pads,
      minds: this.mind.samples,
    };
  }
}

function mergeByTime<A extends { t: number }, B extends { t: number }>(a: readonly A[], b: readonly B[]): (A | B)[] {
  const out: (A | B)[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length)
    out.push(j >= b.length || (i < a.length && a[i]!.t <= b[j]!.t) ? a[i++]! : b[j++]!);
  return out;
}

/** The index of the last item with t <= at (−1 when none): items are in time order. */
export function lastAt<T extends { t: number }>(items: readonly T[], at: number): number {
  return lastAtBy(items, at, (item) => item.t);
}

/** lastAt for items whose time is elsewhere (a pad sample's first entry). */
export function lastAtBy<T>(items: readonly T[], at: number, time: (item: T) => number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (time(items[mid]!) <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}
