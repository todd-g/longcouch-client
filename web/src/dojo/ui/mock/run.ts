import type {
  Decision,
  DojoEvents,
  DojoRun,
  DojoStats,
  InputSource,
  PadButton,
  PadFrame,
  Pilot,
  QuestionResult,
  RaceStatus,
} from '../../types.ts';
import { PAD_BUTTONS } from '../lamps.ts';
import { clamp, createRandom, question, softmax, yesNo } from './shared.ts';
import { HALF_WIDTH_M, TRACK_NAME, type Track, createTrack } from './track.ts';
import { type PracticeView, createPracticeView } from './view.ts';

/*
 * The mock run: a believable race on the practice track, emitting exactly
 * what the game side will (types.ts), so the screen can be built, reviewed and
 * demoed without a ROM. It steps a small kart model at 60 frames a second off
 * requestAnimationFrame. Questions go out every 7 frames; their answers come
 * back after a jittered 80-400 ms (counted in frames, so a slow tab slows the
 * whole race rather than reordering it), sometimes after a newer answer
 * (stale) and sometimes never (failed). Plain-code reflexes save it from the
 * grass, wiggle the stick for mini-turbos and recover from shell hits.
 */

const FPS = 60;
const FRAME_MS = 1000 / FPS;
const ASK_EVERY = 7;
const TIMEOUT_MS = 450;
const TOP_SPEED = 17.6; // m/s, about 63 km/h
/** How hard a turn pushes the kart wide, and how far the stick moves it across: m/s per (1/m · m²/s²) and per (m/s). */
const LATERAL_PUSH = 0.13;
const STEER = 0.17;
const RACERS = 8;
const TOKEN_USD = 0.25 / 1e6; // a made-up rate: the mock's cost is illustrative only
const ITEMS = ['Green shell', 'Red shell', 'Banana', 'Mushroom', 'Triple mushrooms', 'Star', 'Fake item box'];

type Line = 'inside' | 'middle' | 'outside';
type Pace = 'full throttle' | 'lift' | 'brake';
type ItemUse = 'use now' | 'hold' | 'drag behind';

interface Answer {
  line: Line;
  pace: Pace;
  drift: boolean;
  item: ItemUse;
}

interface Pending {
  seq: number;
  frameSent: number;
  arriveFrame: number;
  latencyMs: number;
  fails: boolean;
  state: Record<string, string | number | boolean | Record<string, string | number>>;
  questions: QuestionResult[];
  answer: Answer;
}

interface Opponent {
  s: number;
  base: number;
  phase: number;
}

const LINE_OPTIONS: readonly { name: Line; description: string }[] = [
  { name: 'inside', description: 'Hug the inside of the next turn: shortest way round.' },
  { name: 'middle', description: 'Stay in the middle of the road.' },
  { name: 'outside', description: 'Swing wide to carry speed through the turn.' },
];
const PACE_OPTIONS: readonly { name: Pace; description: string }[] = [
  { name: 'full throttle', description: 'Hold A.' },
  { name: 'lift', description: 'Let go of A for a moment.' },
  { name: 'brake', description: 'Let go of A and hold B.' },
];
const ITEM_OPTIONS: readonly { name: ItemUse; description: string }[] = [
  { name: 'use now', description: 'Tap Z to use the item.' },
  { name: 'hold', description: 'Keep it for later.' },
  { name: 'drag behind', description: 'Hold Z to keep a shell or banana behind as a shield.' },
];

const summarize = (a: Answer, hasItem: boolean): string =>
  [
    `${a.line} line`,
    a.pace,
    a.drift ? 'drift' : 'no drift',
    hasItem ? (a.item === 'use now' ? 'use item' : a.item === 'hold' ? 'hold item' : 'drag item') : 'no item',
  ].join(' · ');

type Listeners = { [K in keyof DojoEvents]: Set<(payload: DojoEvents[K]) => void> };

export interface MockOptions {
  laps?: number;
  seed?: number;
}

export function createMockRun(container: HTMLElement, options: MockOptions = {}): DojoRun {
  const track: Track = createTrack();
  const totalLaps = options.laps ?? 3;
  const listeners: Listeners = {
    pad: new Set(),
    decisionSent: new Set(),
    decision: new Set(),
    reflex: new Set(),
    race: new Set(),
    stats: new Set(),
    lap: new Set(),
    finished: new Set(),
  };
  const emit = <K extends keyof DojoEvents>(event: K, payload: DojoEvents[K]): void => {
    for (const handler of listeners[event]) handler(payload);
  };
  const view: PracticeView = createPracticeView(container, track);
  let random = createRandom(options.seed ?? Date.now());
  const gauss = (): number => (random() + random() + random() - 1.5) * 1.15;

  let pilot: Pilot = 'jev';
  let running = false;
  let raf = 0;
  let lastTick = 0;
  let carry = 0;

  // Race state.
  let frame = 0;
  let phase: RaceStatus['phase'] = 'booting';
  let phaseFrame = 0;
  let s = 0; // distance along the race, metres
  let d = 0; // lateral, half-widths, left positive
  let v = 0;
  let stick = 0;
  let lapStartFrame = 0;
  let raceStartFrame = 0;
  let lapTimes: number[] = [];
  let finishFrame = 0;
  let position = RACERS;
  let item = '';
  let itemUses = 0;
  let rollingUntil = 0;
  let boostFrames = 0;
  let driftFrames = 0;
  let spinFrames = 0;
  let zFrames = 0;
  let zHeld = false;
  let humanZ = false;
  let nextHitFrame = 0;
  let opponents: Opponent[] = [];
  let latched: Answer = { line: 'middle', pace: 'full throttle', drift: false, item: 'hold' };
  let latchedSeq = 0;
  // Reflex state.
  let reflexSteer = 0; // frames left
  let reflexSteerDir = 0;
  let wiggle = 0;
  let wiggles = 0;
  let recoverFrames = 0;
  // Decisions.
  let seq = 0;
  let pending: Pending[] = [];
  let applied = 0;
  let stale = 0;
  let failed = 0;
  let tokens = 0;
  let latencies: number[] = [];
  let answeredFrames: number[] = [];
  const reflexFrames = new Uint8Array(300);
  // Human keys.
  const keys = new Set<string>();
  let fpsFrames = 0;
  let fpsSince = 0;
  let gameFps = 0;

  const reset = (): void => {
    random = createRandom((options.seed ?? Date.now()) + frame);
    frame = 0;
    phase = 'booting';
    phaseFrame = 0;
    s = -6;
    d = -0.35;
    v = 0;
    stick = 0;
    lapStartFrame = 0;
    raceStartFrame = 0;
    lapTimes = [];
    finishFrame = 0;
    position = RACERS;
    item = '';
    itemUses = 0;
    rollingUntil = 0;
    boostFrames = 0;
    driftFrames = 0;
    spinFrames = 0;
    zFrames = 0;
    zHeld = false;
    nextHitFrame = 0;
    latched = { line: 'middle', pace: 'full throttle', drift: false, item: 'hold' };
    latchedSeq = 0;
    reflexSteer = 0;
    wiggle = 0;
    wiggles = 0;
    recoverFrames = 0;
    seq = 0;
    pending = [];
    applied = 0;
    stale = 0;
    failed = 0;
    tokens = 0;
    latencies = [];
    answeredFrames = [];
    reflexFrames.fill(0);
    opponents = Array.from({ length: RACERS - 1 }, (_, i) => ({
      s: 2 + i * 2.2,
      base: 14.2 + random() * 1.7 - i * 0.05,
      phase: random() * 6,
    }));
  };

  const setPhase = (next: RaceStatus['phase']): void => {
    phase = next;
    phaseFrame = frame;
  };

  const lapOf = (): number => clamp(Math.floor(Math.max(0, s) / track.length) + 1, 1, totalLaps);

  const reflex = (name: string, detail: string): void => emit('reflex', { frame, name, detail });

  // ── Questions ───────────────────────────────────────────────────────────

  const ask = (): void => {
    const kNear = track.curvatureAhead(s, 4, 22);
    const kFar = track.curvatureAhead(s, 22, 45);
    const k = Math.abs(kNear) > Math.abs(kFar) ? kNear : kFar;
    const sharp = clamp(Math.abs(k) / 0.035, 0, 1);
    const ahead = opponents.filter((o) => o.s > s).sort((a, b) => a.s - b.s)[0];
    const behind = opponents.filter((o) => o.s <= s).sort((a, b) => b.s - a.s)[0];
    const hasItem = !!item && frame >= rollingUntil;
    const state: Pending['state'] = {
      frame,
      lap: `${lapOf()}/${totalLaps}`,
      position: `${position}/${RACERS}`,
      speedKmh: Math.round(v * 3.6),
      onRoad: Math.abs(d) <= 1,
      lateral: Number(d.toFixed(2)),
      nextTurn: {
        direction: Math.abs(k) < 0.004 ? 'straight' : k > 0 ? 'left' : 'right',
        sharpness: Number(sharp.toFixed(2)),
        inMeters: Math.round(Math.abs(kNear) >= Math.abs(kFar) ? 4 : 22),
      },
      drifting: driftFrames > 0,
      item: hasItem ? item : 'none',
      gapAheadM: ahead ? Number((ahead.s - s).toFixed(1)) : 0,
      gapBehindM: behind ? Number((s - behind.s).toFixed(1)) : 0,
    };
    let line: number[];
    let pace: number[];
    let drift: number;
    let itemP: number[];
    if (pilot === 'random') {
      // Coin flips: every option is as likely as the next.
      line = [1 / 3, 1 / 3, 1 / 3];
      pace = [1 / 3, 1 / 3, 1 / 3];
      drift = 0.5;
      itemP = [1 / 3, 1 / 3, 1 / 3];
    } else if (pilot === 'script') {
      // The script's fixed rules, shown as certainties.
      line = [0, 1, 0];
      pace = sharp > 0.85 && v > TOP_SPEED * 0.9 ? [0, 1, 0] : [1, 0, 0];
      drift = 0;
      itemP = hasItem && item.includes('ushroom') ? [1, 0, 0] : [0, 1, 0];
    } else {
      const fast = v / TOP_SPEED;
      // It leans towards the line it's already on: a model sees its last answer in the state.
      const keep = (name: Line): number => (latched.line === name ? 0.55 : 0);
      line = softmax([
        0.4 + 2.2 * sharp + keep('inside') + gauss() * 0.32,
        1.1 - 1.2 * sharp + keep('middle') + gauss() * 0.3,
        -0.6 + keep('outside') + gauss() * 0.3,
      ]);
      pace = softmax([
        1.9 - 1.7 * sharp * fast + gauss() * 0.35,
        -0.3 + 1.5 * sharp * fast + gauss() * 0.35,
        -2.2 + 2.4 * Math.max(0, sharp - 0.8) * fast + (Math.abs(d) > 1 ? 0.6 : 0) + gauss() * 0.3,
      ]);
      drift = clamp(1 / (1 + Math.exp(-5.5 * (sharp - 0.5) - gauss() * 0.6)), 0.02, 0.98);
      const boostItem = item.includes('ushroom') || item === 'Star';
      const shield = item === 'Banana' || item.includes('shell') || item === 'Fake item box';
      itemP = hasItem
        ? softmax([
            (boostItem ? 1.2 - 1.5 * sharp : position > 1 ? 0.4 : -0.6) + gauss() * 0.5,
            0.6 + gauss() * 0.4,
            (shield ? 1.1 : -1.2) + gauss() * 0.5,
          ])
        : softmax([-2.5 + gauss() * 0.2, 2.5 + gauss() * 0.2, -2.5 + gauss() * 0.2]);
    }
    const q1 = question(
      'line',
      'Racing line',
      'Where on the road should the kart be for the next turn?',
      LINE_OPTIONS,
      line,
    );
    const q2 = question('pace', 'Pace', 'How hard should the kart go right now?', PACE_OPTIONS, pace);
    const q3 = yesNo('drift', 'Drift', 'Should the kart hop and drift through the next turn?', drift);
    const q4 = question('item', 'Item', 'What should the kart do with its item?', ITEM_OPTIONS, itemP);
    if (pilot === 'random') {
      // Random picks are coin flips, not the most likely option.
      const pick = <T extends string>(names: readonly { name: T }[]): T =>
        names[Math.floor(random() * names.length)]!.name;
      q1.result.picked = q1.picked = pick(LINE_OPTIONS);
      q2.result.picked = q2.picked = pick(PACE_OPTIONS);
      q3.picked = random() < 0.5 ? 'yes' : 'no';
      q4.result.picked = q4.picked = pick(ITEM_OPTIONS);
    }
    const answer: Answer = { line: q1.picked, pace: q2.picked, drift: q3.picked === 'yes', item: q4.picked };
    let latencyMs: number;
    let fails = false;
    if (pilot === 'jev') {
      latencyMs = clamp(Math.exp(Math.log(165) + gauss() * 0.42), 78, 640);
      if (latencyMs > TIMEOUT_MS) {
        fails = true;
        latencyMs = TIMEOUT_MS;
      } else if (random() < 0.012) fails = true;
    } else latencyMs = 0.2 + random() * 0.6;
    seq++;
    const sentAtMs = performance.now();
    pending.push({
      seq,
      frameSent: frame,
      arriveFrame: frame + Math.max(1, Math.round(latencyMs / FRAME_MS)),
      latencyMs,
      fails,
      state,
      questions: [q1.result, q2.result, q3, q4.result],
      answer,
    });
    emit('decisionSent', { seq, frame, sentAtMs });
  };

  const deliver = (): void => {
    if (!pending.length) return;
    const due = pending.filter((p) => p.arriveFrame <= frame);
    if (!due.length) return;
    pending = pending.filter((p) => p.arriveFrame > frame);
    for (const p of due) {
      const json = JSON.stringify(p.state);
      const inputTokens = pilot === 'jev' ? Math.round(json.length / 3.6) + 236 : 0;
      tokens += inputTokens;
      let status: Decision['status'];
      if (p.fails) status = 'failed';
      else if (p.seq < latchedSeq) status = 'stale';
      else status = 'applied';
      if (status === 'applied') {
        latched = p.answer;
        latchedSeq = p.seq;
        applied++;
      } else if (status === 'stale') stale++;
      else failed++;
      if (status !== 'failed') latencies.push(p.latencyMs);
      if (latencies.length > 60) latencies.shift();
      answeredFrames.push(frame);
      const hasItem = p.state.item !== 'none';
      emit('decision', {
        seq: p.seq,
        frameSent: p.frameSent,
        frameAnswered: frame,
        latencyMs: Math.round(p.latencyMs),
        status,
        pilot,
        state: p.state,
        questions: p.questions,
        summary: status === 'failed' ? 'no answer (timed out)' : summarize(p.answer, hasItem),
        inputTokens,
      });
    }
  };

  // ── Driving ─────────────────────────────────────────────────────────────

  const held: Partial<Record<PadButton, InputSource>> = {};
  const press = (button: PadButton, source: InputSource): void => {
    held[button] = source;
  };

  /** Scripted taps through the menus and the rocket start in the countdown. */
  const scriptMenus = (): void => {
    const t = frame - phaseFrame;
    if (phase === 'menus') {
      for (const [at, button] of [
        [12, 'START'],
        [34, 'A'],
        [52, 'DD'],
        [60, 'A'],
        [80, 'A'],
        [98, 'A'],
      ] as const) {
        if (t >= at && t < at + 3) press(button, 'script');
      }
    }
    if (phase === 'countdown' && t > 118) press('A', 'script');
  };

  const steerFor = (dTarget: number, k: number, authority: number): number => {
    const push = k * v * v * LATERAL_PUSH;
    const want = clamp((dTarget - d) * 2.4, -1.6, 1.6);
    return clamp((-push - want) / Math.max(2, v * STEER * authority), -1, 1);
  };

  /** Drives one frame; returns who moved the stick. */
  const drive = (): InputSource => {
    const kNow = track.at(s).k;
    const kAhead = track.curvatureAhead(s, 4, 22);
    const human = pilot === 'human';
    const source: InputSource = pilot;
    let gas = false;
    let brake = false;
    let wantDrift = false;
    let target = 0;
    let rawStick = 0;
    let stickSource: InputSource = source;

    if (human) {
      const left = keys.has('ArrowLeft') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('d');
      rawStick = (right ? 1 : 0) - (left ? 1 : 0);
      gas = keys.has('ArrowUp') || keys.has('x') || keys.has('w');
      brake = keys.has('ArrowDown') || keys.has('c') || keys.has('s');
      wantDrift = keys.has('Shift');
      if (keys.has(' ')) {
        press('Z', 'human');
        // Space going down uses the item, once per press.
        if (!humanZ && item && frame >= rollingUntil) useItem();
        humanZ = true;
      } else humanZ = false;
    } else {
      const a = latched;
      const side = Math.abs(kAhead) < 0.004 ? 0 : Math.sign(kAhead);
      target = a.line === 'inside' ? 0.6 * side : a.line === 'outside' ? -0.55 * side : 0;
      gas = a.pace !== 'brake' && a.pace !== 'lift';
      brake = a.pace === 'brake';
      wantDrift = a.drift && Math.abs(kAhead) > 0.012 && v > 9;
      rawStick = steerFor(target, kNow, driftFrames > 0 ? 1.45 : 1);
      if (pilot === 'random') rawStick = clamp(rawStick * 0.5 + gauss() * 0.9, -1, 1);
      // Item use: a tap of Z for "use now", Z held for "drag behind".
      const hasItem = !!item && frame >= rollingUntil;
      if (hasItem && a.item === 'use now' && zFrames === 0 && !zHeld) zFrames = 3;
      zHeld = hasItem && a.item === 'drag behind' && (item === 'Banana' || item.includes('shell'));
      if (pilot === 'random' && random() < 0.01)
        press((['CU', 'CL', 'L', 'CD'] as const)[Math.floor(random() * 4)]!, 'random');
    }

    // Reflexes: plain code that overrides the pilot for a moment.
    if (!human) {
      if (reflexSteer === 0 && Math.abs(d) > 1.04 && spinFrames === 0) {
        reflexSteer = 16;
        reflexSteerDir = d > 0 ? 1 : -1;
        reflex(
          'Back on the road',
          `off the road on the ${d > 0 ? 'left' : 'right'}, steering ${d > 0 ? 'right' : 'left'}`,
        );
      }
      if (reflexSteer > 0) {
        reflexSteer--;
        rawStick = reflexSteerDir;
        stickSource = 'reflex';
      }
      if (driftFrames === 28 || driftFrames === 52) {
        wiggle = 8;
        wiggles++;
        if (driftFrames === 28) reflex('Mini-turbo', 'wiggled the stick during the drift for a boost');
      }
      if (wiggle > 0) {
        wiggle--;
        rawStick = clamp(stick + (wiggle % 4 < 2 ? 0.55 : -0.55), -1, 1);
        stickSource = 'reflex';
      }
    }
    if (frame >= nextHitFrame && phase === 'racing' && !human && random() < 0.0009) {
      spinFrames = 70;
      nextHitFrame = frame + 900;
      v *= 0.25;
      reflex('Hit by a shell', 'spinning out; will hold A to get going again');
    }
    if (spinFrames > 0) {
      spinFrames--;
      rawStick = 0;
      gas = false;
      brake = false;
      if (spinFrames === 0 && !human) recoverFrames = 40;
    }

    // The stick moves like a thumb, not a switch.
    stick += (rawStick - stick) * (stickSource === 'reflex' ? 0.6 : human ? 0.35 : 0.28);
    if (!human) stick = clamp(stick + gauss() * 0.012, -1, 1);

    if (recoverFrames > 0) {
      recoverFrames--;
      press('A', 'reflex');
    } else if (gas) press('A', source);
    if (brake) press('B', source);
    if (wantDrift) {
      press('R', source);
      driftFrames++;
    } else {
      if (driftFrames > 40 && wiggles > 0) boostFrames = Math.max(boostFrames, 30 * wiggles);
      driftFrames = 0;
      wiggles = 0;
    }
    if (zFrames > 0) {
      zFrames--;
      press('Z', source);
      if (zFrames === 0) useItem();
    }
    if (zHeld) press('Z', source);

    return stickSource;
  };

  /** Speed, grip and the kart's place on the road, for one frame. */
  const move = (): void => {
    const kNow = track.at(s).k;
    const onRoad = Math.abs(d) <= 1;
    const boost = boostFrames > 0 ? 1.28 : 1;
    if (boostFrames > 0) boostFrames--;
    if (phase === 'racing') {
      const cap = TOP_SPEED * boost * (onRoad ? 1 : 0.5);
      if (held.B) v = Math.max(0, v - 14 / FPS);
      else if (held.A) v += (v < cap ? 7.5 : -9) / FPS;
      else v = Math.max(0, v - 3.2 / FPS);
      // Past what the tyres hold, the kart scrubs speed: why lifting and drifting pay.
      const over = Math.abs(kNow) * v * v - (driftFrames > 0 ? 11 : 7.5);
      if (over > 0) v = Math.max(0, v - (over * 0.7) / FPS);
    } else {
      v = Math.max(0, v - 2.5 / FPS);
      stick *= 0.85;
    }
    const authority = driftFrames > 0 ? 1.45 : 1;
    const lateral = -kNow * v * v * LATERAL_PUSH - stick * v * STEER * authority;
    d = clamp(d + lateral / HALF_WIDTH_M / FPS, -1.6, 1.6);
    if (Math.abs(d) >= 1.6) v *= 0.96;
    const before = s;
    s += v / FPS;
    if (phase !== 'racing') return;
    const lapBase = Math.floor(s / track.length) * track.length;
    for (const box of track.itemBoxes) {
      if (before < lapBase + box && s >= lapBase + box && !item) {
        item = ITEMS[Math.floor(random() * ITEMS.length)]!;
        itemUses = item === 'Triple mushrooms' ? 3 : 1;
        rollingUntil = frame + 60;
      }
    }
  };

  const useItem = (): void => {
    if (item.includes('ushroom')) boostFrames = Math.max(boostFrames, 70);
    if (item === 'Star') boostFrames = Math.max(boostFrames, 160);
    itemUses--;
    if (itemUses <= 0) item = '';
  };

  // ── The frame ───────────────────────────────────────────────────────────

  const raceStatus = (): RaceStatus => ({
    frame,
    phase,
    track: TRACK_NAME,
    lap: lapOf(),
    totalLaps,
    lapTimeMs:
      phase === 'racing' ? (frame - lapStartFrame) * FRAME_MS : phase === 'finished' ? (lapTimes.at(-1) ?? 0) : 0,
    raceTimeMs:
      phase === 'racing'
        ? (frame - raceStartFrame) * FRAME_MS
        : phase === 'finished'
          ? (finishFrame - raceStartFrame) * FRAME_MS
          : 0,
    position,
    racers: RACERS,
    speedKmh: Math.round(v * 3.6),
    item: frame < rollingUntil ? 'Rolling…' : item || 'none',
    offRoad: Math.abs(d) > 1,
    wrongWay: spinFrames > 20 && spinFrames < 55,
  });

  const stats = (): DojoStats => {
    const recent = answeredFrames.filter((f) => f > frame - 2 * FPS);
    answeredFrames = recent;
    const sorted = [...latencies].sort((a, b) => a - b);
    let reflexCount = 0;
    for (const r of reflexFrames) reflexCount += r;
    return {
      decisionsPerSecond: Number((recent.length / 2).toFixed(1)),
      medianLatencyMs: sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]!) : 0,
      inFlight: pending.length,
      gameFps,
      applied,
      stale,
      failed,
      reflexShare: reflexCount / reflexFrames.length,
      inputTokens: tokens,
      estCostUsd: tokens * TOKEN_USD,
    };
  };

  const step = (): void => {
    for (const button of PAD_BUTTONS) delete held[button];
    if (phase === 'booting' && frame - phaseFrame > 30) setPhase('menus');
    else if (phase === 'menus' && frame - phaseFrame > 120) setPhase('countdown');
    else if (phase === 'countdown' && frame - phaseFrame > 180) {
      setPhase('racing');
      raceStartFrame = frame;
      lapStartFrame = frame;
      // The script held A through "2": a rocket start.
      v = 5;
      boostFrames = 40;
    }
    let frameStickSource: InputSource = 'script';
    if (phase === 'menus' || phase === 'countdown') {
      scriptMenus();
      stick = 0;
    } else if (phase === 'racing') {
      frameStickSource = drive();
      if (pilot !== 'human' && frame % ASK_EVERY === 0) ask();
    }
    if (phase === 'racing' || phase === 'finished') move();
    deliver();

    // Opponents and position.
    if (phase === 'racing') {
      for (const o of opponents) o.s += (o.base * (1 + 0.035 * Math.sin(frame / 140 + o.phase))) / FPS;
    }
    if (phase !== 'finished') position = 1 + opponents.filter((o) => o.s > s).length;

    // Laps.
    if (phase === 'racing') {
      const done = Math.floor(Math.max(0, s) / track.length);
      if (done > lapTimes.length) {
        const timeMs = (frame - lapStartFrame) * FRAME_MS;
        lapTimes.push(timeMs);
        lapStartFrame = frame;
        emit('lap', { lap: lapTimes.length, timeMs });
        if (lapTimes.length >= totalLaps) {
          setPhase('finished');
          finishFrame = frame;
          emit('race', raceStatus());
          emit('finished', {
            pilot,
            track: TRACK_NAME,
            position,
            raceTimeMs: (finishFrame - raceStartFrame) * FRAME_MS,
            lapTimesMs: [...lapTimes],
            stats: stats(),
          });
        }
      }
    }

    reflexFrames[frame % reflexFrames.length] =
      frameStickSource === 'reflex' || Object.values(held).includes('reflex') ? 1 : 0;
    const pad: PadFrame = {
      frame,
      held: { ...held },
      stickX: Number(stick.toFixed(3)),
      stickY: phase === 'racing' ? Number((0.15 + (held.B ? -0.4 : 0) + gauss() * 0.01).toFixed(3)) : 0,
      stickSource: phase === 'racing' ? frameStickSource : 'script',
    };
    emit('pad', pad);
    if (frame % 6 === 0) emit('race', raceStatus());
    if (frame % FPS === 0 && frame > 0) emit('stats', stats());
    frame++;
    fpsFrames++;
  };

  const paint = (): void =>
    view.draw({
      s,
      d,
      opponents: opponents.map((o) => o.s),
      phase,
      phaseFrames: frame - phaseFrame,
      line: latched.line,
      pilot,
      boosting: boostFrames > 0,
      spinning: spinFrames > 0,
      position,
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
    if (pilot !== 'human' || !running) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift', ' ', 'a', 'd', 'w', 's', 'x', 'c'].includes(key))
      return;
    // Letting go always counts, wherever focus went in between.
    if (event.type === 'keyup') {
      keys.delete(key);
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, button, [contenteditable]')) return;
    event.preventDefault();
    keys.add(key);
  };
  addEventListener('keydown', onKey);
  addEventListener('keyup', onKey);
  addEventListener('blur', () => keys.clear());

  reset();
  paint();

  return {
    get pilot() {
      return pilot;
    },
    setPilot(next) {
      pilot = next;
      pending = [];
      keys.clear();
    },
    start() {
      cancelAnimationFrame(raf);
      reset();
      running = true;
      lastTick = 0;
      carry = 0;
      fpsSince = performance.now();
      fpsFrames = 0;
      raf = requestAnimationFrame(tick);
      return Promise.resolve();
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      pending = [];
      keys.clear();
    },
    on(event, handler) {
      const set = listeners[event];
      set.add(handler);
      return () => set.delete(handler);
    },
  };
}
