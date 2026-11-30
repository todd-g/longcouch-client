import type { Decision, QuestionResult } from '../types.ts';
import type { Kart } from './memory.ts';
import type { Pursuit } from './driver.ts';
/** All judgment wording, choices, and tuning thresholds live here. Code supplies geometry. */
export const TUNING = {
  intervalMs: 120,
  timeoutMs: 1000,
  maxInFlight: 5,
  fastKmh: 45,
  slowKmh: 20,
  sharpRadians: 0.65,
  gentleRadians: 0.12,
  nearKart: 140,
  closeKart: 50,
  lineOffset: 30,
  driftMinKmh: 30,
  driftMinRadians: 0.75,
  brakeAboveKmh: 30,
  liftAboveKmh: 40,
  stuckFrames: 180,
  stuckKmh: 4,
  recoveryFrames: 75,
  inputUsdPerMillion: 0.042,
  lookaheadBase: 80,
  lookaheadSpeed: 1.1,
  headingGain: 1.6,
  lineTangentPoints: 5,
  turnNearPoints: 2,
  turnFarPoints: 12,
  yesProbability: 0.5,
  paceCycleFrames: 12,
  liftFrames: 6,
  brakeFrames: 4,
  itemIntervalFrames: 60,
} as const;
export const QUESTIONS = {
  line: {
    type: 'choice',
    instructions: 'Which line should the kart take through the upcoming turn?',
    criteria: {
      inside_line: 'Take the inside of the upcoming turn when the road is clear.',
      middle_line: 'Follow the middle of the track for a safe stable line.',
      outside_line: 'Take the outside of the turn to avoid nearby traffic or prepare for it.',
    },
  },
  pace: {
    type: 'choice',
    instructions: 'Choose the throttle intent for the immediate road conditions.',
    criteria: {
      flat_out: 'Accelerate at full throttle on clear road or when slow.',
      lift: 'Ease off the throttle briefly when a sharp turn or traffic needs caution.',
      brake: 'Brake for immediate danger when already moving fast.',
    },
  },
  drift: { type: 'noul', instructions: 'Is this a sharp turn with enough speed and clear road to start a drift?' },
  item: {
    type: 'choice',
    instructions: 'How should the kart use its held item right now?',
    criteria: {
      use_now: 'Use a speed boost on clear road, or fire a weapon at a close kart ahead.',
      hold_item: 'Keep the item for a more useful moment, or if no item is held.',
      trail_defensively: 'Hold a shell or banana behind the kart to protect from a close pursuer.',
    },
  },
} as const;
const LABELS = { line: 'Racing line', pace: 'Pace', drift: 'Drift', item: 'Item use' } as const;
export type QuestionId = keyof typeof QUESTIONS;
export interface Intent {
  line: string;
  pace: string;
  drift: boolean;
  item: string;
}
export const BASE_INTENT: Intent = { line: 'middle_line', pace: 'flat_out', drift: false, item: 'hold_item' };
export const ITEMS = [
  'none',
  'banana',
  'banana bunch',
  'green shell',
  'triple green shells',
  'red shell',
  'triple red shells',
  'blue shell',
  'lightning',
  'fake item box',
  'star',
  'boo',
  'mushroom',
  'double mushroom',
  'triple mushroom',
  'golden mushroom',
];
export const itemName = (id: number): string => ITEMS[id] ?? `unknown item ${id}`;
export function perception(k: Kart, p: Pursuit, others: readonly Kart[]) {
  const traffic = (behind: boolean): string => {
    const distances = others.flatMap((o) => {
      if (!(o.type & 0x8000)) return [];
      const forward = (o.x - k.x) * Math.sin(k.heading) - (o.z - k.z) * Math.cos(k.heading);
      const side = Math.abs((o.x - k.x) * Math.cos(k.heading) + (o.z - k.z) * Math.sin(k.heading));
      return (behind ? forward < 0 : forward > 0) && side < TUNING.closeKart ? [Math.hypot(o.x - k.x, o.z - k.z)] : [];
    });
    const d = Math.min(...distances);
    return d < TUNING.closeKart ? 'very close' : d < TUNING.nearKart ? 'close' : 'clear';
  };
  const magnitude = Math.abs(p.turn);
  return {
    speed: k.speed > TUNING.fastKmh ? 'fast' : k.speed < TUNING.slowKmh ? 'slow' : 'cruising',
    upcoming_turn:
      magnitude < TUNING.gentleRadians
        ? 'straight'
        : `${magnitude > TUNING.sharpRadians ? 'sharp' : 'gentle'} ${p.turn > 0 ? 'right' : 'left'}`,
    road: k.surface === 8 ? 'off road grass' : 'on road',
    direction: k.wrongWay ? 'wrong way' : 'forward',
    kart_ahead: traffic(false),
    kart_behind: traffic(true),
    held_item: itemName(k.item),
    race_position: k.rank === 1 ? 'leading' : k.rank <= 3 ? 'near the front' : 'chasing',
    lap: k.lap >= 2 ? 'final lap' : 'early race',
  };
}
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JevAnswers = Record<string, Json>;
export type BrainState = Decision['state'];
export interface DecodedDecision {
  intent: Intent;
  results: QuestionResult[];
}
export function decodeAnswers(answers: JevAnswers): DecodedDecision {
  const intent = { ...BASE_INTENT };
  const results = (['line', 'pace', 'drift', 'item'] as const).map((id) => {
    const q = QUESTIONS[id];
    const a = answers[id];
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error(`Missing answer ${id}`);
    let picked: string;
    let options: QuestionResult['options'];
    if (q.type === 'noul') {
      if (typeof a.noul !== 'number' || !Number.isFinite(a.noul) || a.noul < 0 || a.noul > 1)
        throw new Error('Invalid probability');
      picked = a.noul >= TUNING.yesProbability ? 'yes' : 'no';
      options = [
        { name: 'yes', description: 'Start a drift', probability: a.noul },
        { name: 'no', description: 'Keep normal grip', probability: 1 - a.noul },
      ];
      intent.drift = picked === 'yes';
    } else {
      if (typeof a.choice !== 'string' || !Object.hasOwn(q.criteria, a.choice)) throw new Error(`Invalid choice ${id}`);
      picked = a.choice;
      const probabilities = a.probabilities;
      if (!probabilities || typeof probabilities !== 'object' || Array.isArray(probabilities))
        throw new Error('Missing probabilities');
      options = Object.entries(q.criteria).map(([name, description]) => {
        const probability = probabilities[name];
        if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1)
          throw new Error('Invalid choice probabilities');
        return { name, description, probability };
      });
      if (id === 'line' || id === 'pace' || id === 'item') intent[id] = picked;
    }
    return { id, label: LABELS[id], type: q.type, instructions: q.instructions, options, picked };
  });
  return { intent, results };
}
export function randomAnswers(random: () => number = Math.random): JevAnswers {
  return Object.fromEntries(
    Object.entries(QUESTIONS).map(([id, q]) => {
      if (q.type === 'noul') return [id, { noul: random() < TUNING.yesProbability ? 0 : 1 }];
      const names = Object.keys(q.criteria);
      return [
        id,
        {
          choice: names[Math.floor(random() * names.length)],
          probabilities: Object.fromEntries(names.map((n) => [n, 1 / names.length])),
        },
      ];
    }),
  );
}

/** The script's fixed intent as answers: the base intent, certain. */
export function scriptAnswers(): JevAnswers {
  const picks = new Map([
    ['line', BASE_INTENT.line],
    ['pace', BASE_INTENT.pace],
    ['item', BASE_INTENT.item],
  ]);
  return Object.fromEntries(
    Object.entries(QUESTIONS).map(([id, q]) => {
      if (q.type === 'noul') return [id, { noul: BASE_INTENT.drift ? 1 : 0 }];
      const picked = picks.get(id) ?? '';
      return [
        id,
        {
          choice: picked,
          probabilities: Object.fromEntries(Object.keys(q.criteria).map((n) => [n, n === picked ? 1 : 0])),
        },
      ];
    }),
  );
}

/** Random's picks shown as what they are: every option equally likely. */
export function evenOdds(results: QuestionResult[]): QuestionResult[] {
  return results.map((q) => ({
    ...q,
    options: q.options.map((o) => ({ ...o, probability: 1 / q.options.length })),
  }));
}
