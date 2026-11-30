import type { Decision, DecisionSent, ReflexEvent } from '../types.ts';

/*
 * The last few seconds of decisions, in frames, for the live timeline and the
 * stats the screen works out itself. Every question sent is a span from the
 * frame it was asked to the frame its answer came back (open while it's in
 * flight). Each applied answer stays in use until the next applied one, which
 * is the band of colour along the top of the timeline. Frames, not wall time,
 * so a relayed run draws the same as a live one.
 */

export const WINDOW_FRAMES = 360; // 6 seconds at 60 fps
/** A question with no answer this long is drawn as lost; the game side times them out sooner. */
export const LOST_FRAMES = 120;

export type SpanStatus = 'waiting' | Decision['status'];

export interface Span {
  seq: number;
  from: number;
  /** null while waiting. */
  to: number | null;
  status: SpanStatus;
  /** The first question's pick, which colours the timeline. */
  action: string | null;
  latencyMs: number | null;
}

export interface Band {
  from: number;
  /** null: still in use. */
  to: number | null;
  action: string;
  seq: number;
}

export interface DecisionWindow {
  sent(event: DecisionSent): void;
  answered(decision: Decision): void;
  reflex(event: ReflexEvent): void;
  /** Drops what scrolled out of view behind `frame`. */
  advance(frame: number): void;
  readonly spans: readonly Span[];
  readonly bands: readonly Band[];
  readonly reflexes: readonly ReflexEvent[];
  /** Goes up on every change, so a painter knows to repaint without a new frame. */
  readonly version: number;
  /** Questions still waiting for an answer (and not yet given up on). */
  waiting(frame: number): number;
  clear(): void;
}

export const firstPick = (decision: Decision): string | null => decision.questions[0]?.picked ?? null;

export function createDecisionWindow(windowFrames = WINDOW_FRAMES): DecisionWindow {
  let spans: Span[] = [];
  let bands: Band[] = [];
  let reflexes: ReflexEvent[] = [];
  const bySeq = new Map<number, Span>();
  let version = 0;
  return {
    get version() {
      return version;
    },
    get spans() {
      return spans;
    },
    get bands() {
      return bands;
    },
    get reflexes() {
      return reflexes;
    },
    sent(event) {
      version++;
      const span: Span = {
        seq: event.seq,
        from: event.frame,
        to: null,
        status: 'waiting',
        action: null,
        latencyMs: null,
      };
      spans.push(span);
      bySeq.set(event.seq, span);
    },
    answered(decision) {
      version++;
      let span = bySeq.get(decision.seq);
      if (!span) {
        // The answer without its "sent" (a relayed run joined late): draw it from what the answer says.
        span = {
          seq: decision.seq,
          from: decision.frameSent,
          to: null,
          status: 'waiting',
          action: null,
          latencyMs: null,
        };
        spans.push(span);
        bySeq.set(decision.seq, span);
      }
      span.to = decision.frameAnswered;
      span.status = decision.status;
      span.action = firstPick(decision);
      span.latencyMs = decision.latencyMs;
      if (decision.status !== 'applied' || span.action === null) return;
      const open = bands.at(-1);
      if (open && open.to === null) open.to = decision.frameAnswered;
      bands.push({ from: decision.frameAnswered, to: null, action: span.action, seq: decision.seq });
    },
    reflex(event) {
      version++;
      reflexes.push(event);
    },
    advance(frame) {
      const edge = frame - windowFrames;
      if (spans.length && (spans[0]!.to ?? spans[0]!.from + LOST_FRAMES) < edge) {
        spans = spans.filter((span) => {
          const keep = (span.to ?? span.from + LOST_FRAMES) >= edge;
          if (!keep) bySeq.delete(span.seq);
          return keep;
        });
      }
      if (bands.length > 1 && (bands[0]!.to ?? frame) < edge)
        bands = bands.filter((band) => (band.to ?? frame) >= edge);
      if (reflexes.length && reflexes[0]!.frame < edge) reflexes = reflexes.filter((event) => event.frame >= edge);
    },
    waiting(frame) {
      let n = 0;
      for (const span of spans) if (span.to === null && frame - span.from < LOST_FRAMES) n++;
      return n;
    },
    clear() {
      version++;
      spans = [];
      bands = [];
      reflexes = [];
      bySeq.clear();
    },
  };
}
