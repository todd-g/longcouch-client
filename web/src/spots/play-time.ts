/**
 * "40 min in": the emulated play time of this run. It counts from Start from
 * the beginning (0 ms) and carries on across Continues (the loaded spot's
 * playedMs), so it's frames the core ran, not wall-clock time: a pause or a
 * hidden tab doesn't count.
 */

/** One frame of the deterministic core (kn_set_frame_time steps 1000/60 ms). */
export const SPOT_FRAME_MS = 1000 / 60;

export interface PlayClock {
  /** Play time this run had when it began here: 0 from the beginning, the spot's playedMs on Continue. */
  readonly carriedMs: number;
  /** The frame count when it began here. */
  readonly startFrame: number;
}

const whole = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** Start counting at `frame`, carrying `carriedMs` (0, or the loaded spot's header.playedMs). */
export const startPlayClock = (carriedMs: number, frame: number): PlayClock => ({
  carriedMs: whole(carriedMs),
  startFrame: whole(frame),
});

/** Play time at `frame`, in whole milliseconds. A frame count that went backwards counts as no play. */
export const playedMs = (clock: PlayClock, frame: number, frameMs: number = SPOT_FRAME_MS): number =>
  clock.carriedMs + Math.round(Math.max(0, whole(frame) - clock.startFrame) * frameMs);
