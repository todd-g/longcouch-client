/**
 * Watches a result reader while it runs, for the lab's readers panel. The
 * production observer (results/observer.ts, KNCore.results.observer) does the
 * work exactly as the rollback engine runs it; this only taps the reader it
 * is given, to show what the observer keeps to itself until a match ends: the
 * phase of each poll and each moment as it's noticed.
 */
import type { Read32 } from '../results/memory.ts';
import type { ResultsObserver } from '../results/observer.ts';
import type { GameReader, Moment, ResultEvent } from '../results/types.ts';

/** What the last poll said. 'unmatched': the reader's code signature isn't in this ROM, so it stays idle. */
export type LivePhase = 'idle' | 'play' | 'final' | 'unmatched' | 'unreadable' | 'none';

export interface LiveMoment extends Moment {
  /** The lab frame it was polled on. */
  readonly frame: number;
}

export interface LiveResults {
  readonly game: string | null;
  readonly observe: (frame: number, read32: Read32) => void;
  readonly phase: () => LivePhase;
  /** Moments of the match in play (or the last one), oldest first. */
  readonly moments: () => readonly LiveMoment[];
  /** Every result emitted since the page loaded, oldest first. */
  readonly results: () => readonly ResultEvent[];
  /** Polls by phase, since load. */
  readonly counts: () => Readonly<Record<LivePhase, number>>;
  readonly error: () => string | null;
  /** Forget the match in progress (after a state load): results and counts stay. */
  readonly reset: () => void;
}

export type ObserverFactory = (reader: GameReader, emit: (event: ResultEvent) => void) => ResultsObserver;

export interface LiveHooks {
  readonly onMoment?: (moment: LiveMoment) => void;
  readonly onResult?: (event: ResultEvent) => void;
  readonly onPhase?: (phase: LivePhase, was: LivePhase) => void;
}

export const createLiveResults = (
  reader: GameReader | null,
  makeObserver: ObserverFactory,
  hooks: LiveHooks = {},
): LiveResults => {
  let phase: LivePhase = 'none';
  let polled = false;
  let moments: LiveMoment[] = [];
  const results: ResultEvent[] = [];
  const counts: Record<LivePhase, number> = { idle: 0, play: 0, final: 0, unmatched: 0, unreadable: 0, none: 0 };
  let error: string | null = null;
  // The observer's own bookkeeping, mirrored: a match starts at its first
  // 'play' poll and ends when its result is emitted.
  let armed = false;
  let startFrame = 0;
  let frame = 0;

  const setPhase = (next: LivePhase) => {
    counts[next] += 1;
    if (next === phase) return;
    const was = phase;
    phase = next;
    hooks.onPhase?.(next, was);
  };

  if (!reader) {
    return {
      game: null,
      observe: () => setPhase('none'),
      phase: () => phase,
      moments: () => moments,
      results: () => results,
      counts: () => counts,
      error: () => error,
      reset: () => {},
    };
  }

  const observe: GameReader['observe'] = (mem, memo) => {
    const observation = reader.observe(mem, memo);
    polled = true;
    if (observation.phase === 'play' && !armed) {
      armed = true;
      startFrame = frame;
      moments = [];
    }
    setPhase(observation.phase);
    return observation;
  };
  const watch = reader.watch;
  const tapped: GameReader = watch
    ? {
        ...reader,
        observe,
        watch: (mem, seen, emit) =>
          watch(mem, seen, (draft) => {
            emit(draft);
            const moment: LiveMoment = { f: frame - startFrame, frame, ...draft };
            moments.push(moment);
            hooks.onMoment?.(moment);
          }),
      }
    : { ...reader, observe };
  const emit = (event: ResultEvent) => {
    armed = false;
    results.push(event);
    hooks.onResult?.(event);
  };
  let observer = makeObserver(tapped, emit);

  return {
    game: reader.game,
    observe: (at, read32) => {
      if (error) return;
      frame = at;
      polled = false;
      try {
        observer.observe(at, read32);
      } catch (err) {
        // Same rule as the engine: a reader that throws is stopped, not retried.
        error = err instanceof Error ? err.message : String(err);
        return;
      }
      if (!polled) {
        // The observer skipped the reader: either the signature didn't match
        // or a word was unreadable before the reader ran.
        setPhase(read32(0x80000000) === null ? 'unreadable' : 'unmatched');
      }
    },
    phase: () => phase,
    moments: () => moments,
    results: () => results,
    counts: () => counts,
    error: () => error,
    reset: () => {
      observer = makeObserver(tapped, emit);
      armed = false;
      moments = [];
    },
  };
};
