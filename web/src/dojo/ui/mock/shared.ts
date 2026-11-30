import type { QuestionOption, QuestionResult } from '../../types.ts';

/* What both mocks (run.ts races, battle.ts battles) share: a seeded random and the shape of a question's answer. */

/** A small seeded random, so two runs differ but each is reproducible in a test. */
export function createRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
export const softmax = (logits: readonly number[]): number[] => {
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
};

/** A question's result and its pick, typed as the option names. */
export interface Asked<T extends string> {
  result: QuestionResult;
  picked: T;
}

export function question<T extends string>(
  id: string,
  label: string,
  instructions: string,
  options: readonly { name: T; description: string }[],
  probabilities: readonly number[],
): Asked<T> {
  let best = 0;
  probabilities.forEach((p, i) => {
    if (p > (probabilities[best] ?? 0)) best = i;
  });
  const picked = options[best]!.name;
  const list: QuestionOption[] = options.map((o, i) => ({
    name: o.name,
    description: o.description,
    probability: probabilities[i] ?? 0,
  }));
  return { result: { id, label, type: 'choice', instructions, options: list, picked }, picked };
}

export function yesNo(id: string, label: string, instructions: string, yes: number): QuestionResult {
  return {
    id,
    label,
    type: 'noul',
    instructions,
    options: [
      { name: 'yes', description: 'Yes.', probability: yes },
      { name: 'no', description: 'No.', probability: 1 - yes },
    ],
    picked: yes >= 0.5 ? 'yes' : 'no',
  };
}
