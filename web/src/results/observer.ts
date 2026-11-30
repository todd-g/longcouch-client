/**
 * Turns polls of a game's memory into one result per match.
 *
 * The engine calls `observe` every few frames, and only on frames whose state
 * is settled: no replay pending and every input that built it is a real one,
 * not a prediction (netplay-rollback.js, `_liveStateConfirmed`). On top of
 * that, a result must read the same for `settleFrames` before it is emitted:
 * games keep crediting stats for a moment after the match-over signal (Mario
 * Tennis adds the winning ace about 30 frames after the set). And a match must
 * have been seen in play first, so a results screen left over from before the
 * page joined is never reported.
 *
 * It only reads RDRAM and reports. Nothing here changes the game.
 */
import { createMem, Unreadable, type Read32 } from './memory.ts';
import { TIMELINE_MAX } from './reading.ts';
import type { GameReader, Moment, Observation, ResultEvent } from './types.ts';

/** About 1.5 s. Every results screen we checked holds for far longer. */
export const SETTLE_FRAMES = 90;

export interface ResultsObserver {
  readonly game: string;
  /** Poll at `frame`. Call only with settled (confirmed) frames. */
  readonly observe: (frame: number, read32: Read32) => void;
}

export const createResultsObserver = (
  reader: GameReader,
  emit: (event: ResultEvent) => void,
  settleFrames: number = SETTLE_FRAMES,
): ResultsObserver => {
  let armed = false;
  let pendingKey: string | null = null;
  let pendingFrame = 0;
  const memo = new Map<string, number>();
  // The match being watched: when it started, what the reader saw last, and what happened.
  let startFrame = 0;
  const seen = new Map<string, number>();
  let timeline: Moment[] = [];
  let cut = false;
  const start = (frame: number) => {
    startFrame = frame;
    seen.clear();
    timeline = [];
    cut = false;
  };
  const watch = (mem: ReturnType<typeof createMem>, frame: number, again = true): void => {
    if (!reader.watch) return;
    const f = frame - startFrame;
    try {
      const said = reader.watch(mem, seen, (m) => {
        if (timeline.length < TIMELINE_MAX) timeline.push({ f, ...m });
        else cut = true;
      });
      if (said === 'restart' && again) {
        // A new match began before the last one finished: start its timeline over.
        start(frame);
        pendingKey = null;
        watch(mem, frame, false);
      }
    } catch (err) {
      if (!(err instanceof Unreadable)) throw err;
    }
  };
  return {
    game: reader.game,
    observe: (frame, read32) => {
      const mem = createMem(read32);
      let observation: Observation | null;
      try {
        const matches = reader.signature.every(([addr, word]) => mem.u32(addr) === word);
        observation = matches ? reader.observe(mem, memo) : null;
      } catch (err) {
        if (err instanceof Unreadable) return;
        throw err;
      }
      if (observation?.phase !== 'final') {
        pendingKey = null;
        if (observation?.phase === 'play') {
          if (!armed) start(frame);
          armed = true;
          memo.clear();
          watch(mem, frame);
        }
        return;
      }
      if (!armed) return;
      // Keep watching while the result settles: a race goes straight to final
      // when the last person crosses the line, so their last lap and finish
      // are only seen here. Readers never report past the end of a match.
      watch(mem, frame);
      const key = JSON.stringify(observation.result);
      if (key !== pendingKey) {
        pendingKey = key;
        pendingFrame = frame;
        return;
      }
      if (frame - pendingFrame < settleFrames) return;
      armed = false;
      pendingKey = null;
      const result = reader.watch
        ? { ...observation.result, timeline, ...(cut ? { timelineCut: true } : {}) }
        : observation.result;
      emit({ frame, result });
    },
  };
};
