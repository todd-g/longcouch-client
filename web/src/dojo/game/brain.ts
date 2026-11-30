import type { Decision, DecisionSent, Pilot } from '../types.ts';
import { BASE_INTENT, decodeAnswers, evenOdds, QUESTIONS, randomAnswers, scriptAnswers, TUNING } from './questions.ts';
import type { BrainState, Intent, JevAnswers } from './questions.ts';
let headers: () => Promise<Record<string, string>> = async () => ({});
// Both seats use one five-call proxy pool; per-seat ceilings alone permit ten.
const requestPool = new Set<AbortController>();
/** The page's signer for Jev's requests (the admin's bearer in production). */
export function authorize(next: () => Promise<Record<string, string>>): void {
  headers = next;
}
/** Sequence order is the only ordering authority; completion order is deliberately unrestricted. */
export class SequenceLatch {
  lastApplied = 0;
  accept(seq: number): boolean {
    if (seq <= this.lastApplied) return false;
    this.lastApplied = seq;
    return true;
  }
}
export interface BrainPolicy<I> {
  initial: I;
  intervalMs: number;
  /** Capture questions and decoder together: answers must use the question that was sent. */
  prepare(state: BrainState): {
    questions: object;
    script: () => JevAnswers;
    random: () => JevAnswers;
    decode: (answers: JevAnswers) => { intent: I; results: import('../types.ts').QuestionResult[] };
  };
}
const racingPolicy: BrainPolicy<Intent> = {
  initial: BASE_INTENT,
  intervalMs: TUNING.intervalMs,
  prepare: () => ({ questions: QUESTIONS, script: scriptAnswers, random: randomAnswers, decode: decodeAnswers }),
};
export async function authorizationHeaders(): Promise<Record<string, string>> {
  return headers();
}
export class DecisionBrain<I> {
  intent: I;
  readonly latch = new SequenceLatch();
  applied = 0;
  stale = 0;
  failed = 0;
  inputTokens = 0;
  readonly latencies: number[] = [];
  readonly requests = new Set<AbortController>();
  peakInFlight = 0;
  peakSharedInFlight = 0;
  private sequence = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingTriggers = new Set<string>();
  private lastDispatch = -Infinity;
  private active = false;
  readonly pilot: Pilot;
  readonly frame: () => number;
  readonly state: () => BrainState | null;
  readonly sent: (d: DecisionSent) => void;
  readonly answered: (d: Decision) => void;
  readonly policy: BrainPolicy<I>;
  private readonly now: () => number;
  constructor(
    pilot: Pilot,
    frame: () => number,
    state: () => BrainState | null,
    sent: (d: DecisionSent) => void,
    answered: (d: Decision) => void,
    policy: BrainPolicy<I>,
    now: () => number = () => performance.now(),
  ) {
    this.now = now;
    this.policy = policy;
    this.intent = { ...policy.initial };
    this.pilot = pilot;
    this.frame = frame;
    this.state = state;
    this.sent = sent;
    this.answered = answered;
  }
  start(): void {
    this.active = true;
    // Every bot answers the same questions on the same clock, so the stream is never empty:
    // the script with its fixed intent, random with even odds, Jev from the model.
    if (this.pilot !== 'human')
      this.timer = setInterval(() => {
        this.requestNow(['cadence']);
      }, this.policy.intervalMs);
  }
  /** Events bypass the cadence; nearby edges coalesce into one fresh request.
   * At most ten dispatches/s per bot, with the existing five-request ceiling. */
  requestNow(triggers: readonly string[]): void {
    if (!this.active || this.pilot === 'human') return;
    for (const trigger of triggers) this.pendingTriggers.add(trigger);
    const wait = Math.max(0, 100 - (this.now() - this.lastDispatch));
    if (wait > 0 || requestPool.size >= TUNING.maxInFlight) {
      if (this.wakeTimer === undefined)
        this.wakeTimer = setTimeout(
          () => {
            this.wakeTimer = undefined;
            this.requestNow([]);
          },
          Math.max(1, wait, requestPool.size >= TUNING.maxInFlight ? 100 : 0),
        );
      return;
    }
    clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    const captured = [...this.pendingTriggers];
    this.pendingTriggers.clear();
    this.lastDispatch = this.now();
    void this.tick(captured);
  }
  stop(): void {
    this.active = false;
    clearInterval(this.timer);
    clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    this.pendingTriggers.clear();
    for (const controller of this.requests) {
      controller.abort();
      requestPool.delete(controller);
    }
    this.requests.clear();
  }
  async tick(triggers: readonly string[] = []): Promise<void> {
    if (!this.active || requestPool.size >= TUNING.maxInFlight) return;
    const state = this.state();
    if (!state) return;
    const prepared = this.policy.prepare(state);
    // Some battle phases are entirely handled by code; do not bill empty judgments.
    if (Object.keys(prepared.questions).length === 0) return;
    const seq = ++this.sequence;
    const frameSent = this.frame();
    const started = performance.now();
    const controller = new AbortController();
    this.requests.add(controller);
    requestPool.add(controller);
    this.peakInFlight = Math.max(this.peakInFlight, this.requests.size);
    this.peakSharedInFlight = Math.max(this.peakSharedInFlight, requestPool.size);
    const timeout = setTimeout(() => controller.abort(), TUNING.timeoutMs);
    const payload = { model: 'jev-1.14.0', state, questions: prepared.questions };
    console.debug('[dojo:payload]', JSON.stringify({ seq, payload }));
    this.sent({ seq, frame: frameSent, sentAtMs: started, triggers });
    const decision: Decision = {
      seq,
      frameSent,
      frameAnswered: frameSent,
      latencyMs: 0,
      status: 'failed',
      pilot: this.pilot,
      state,
      questions: [],
      summary: '',
      inputTokens: 0,
      triggers,
    };
    try {
      let answers: JevAnswers;
      let usage: { input_tokens?: number } | undefined;
      if (this.pilot === 'random') answers = prepared.random();
      else if (this.pilot === 'script') answers = prepared.script();
      else {
        const response = await fetch('/api/dojo/decide', {
          method: 'POST',
          headers: { ...(await headers()), 'Content-Type': 'application/json' },
          body: JSON.stringify({ state, questions: prepared.questions }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Decision HTTP ${response.status}`);
        // SAFETY: decodeAnswers validates each JSON answer and its probabilities before any intent is latched.
        const body = (await response.json()) as { answers: JevAnswers; usage?: { input_tokens?: number } };
        answers = body.answers;
        usage = body.usage;
      }
      if (!this.active) return;
      const decoded = prepared.decode(answers);
      decision.questions = this.pilot === 'random' ? evenOdds(decoded.results) : decoded.results;
      decision.inputTokens = Math.max(0, usage?.input_tokens ?? 0);
      this.inputTokens += decision.inputTokens;
      decision.status = this.latch.accept(seq) ? 'applied' : 'stale';
      if (decision.status === 'applied') {
        this.intent = decoded.intent;
        this.applied++;
      } else this.stale++;
      decision.summary = decoded.results
        .map((q) => (q.id === 'drift' ? (q.picked === 'yes' ? 'drift' : 'grip') : q.picked.replaceAll('_', ' ')))
        .join(' · ');
    } catch (error) {
      if (!this.active) return;
      this.failed++;
      decision.summary = error instanceof Error ? error.message : 'Decision failed';
    } finally {
      clearTimeout(timeout);
      this.requests.delete(controller);
      requestPool.delete(controller);
      if (this.active) {
        decision.frameAnswered = this.frame();
        decision.latencyMs = performance.now() - started;
        this.latencies.push(decision.latencyMs);
        this.answered(decision);
      }
    }
  }
}

/** Mario Kart retains its existing constructor while both games share the request loop. */
export class Brain extends DecisionBrain<Intent> {
  constructor(
    pilot: Pilot,
    frame: () => number,
    state: () => BrainState | null,
    sent: (d: DecisionSent) => void,
    answered: (d: Decision) => void,
  ) {
    super(pilot, frame, state, sent, answered, racingPolicy);
  }
}
