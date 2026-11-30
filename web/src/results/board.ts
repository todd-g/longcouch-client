/**
 * The lobby's results (beta): today's list for this room, and what each
 * result says (view.ts, re-exported here).
 *
 * A result names players by controller port and things by slug; `view`
 * turns it into the lines the lobby shows, using the seat names taken when
 * the result came in and the reader's display names (falling back to a
 * title-cased slug while a reader has no name for it), with a line or two
 * of how it went (story.ts). `createTonight` keeps today's results in
 * sessionStorage, newest first, so a reload keeps them. A day runs until
 * DAY_STARTS_AT o'clock the next morning on the player's own clock, so a late
 * game is still part of the evening it started in, and a tab left open
 * overnight starts the next day empty. Nothing here adds up wins: the readers
 * are still being checked.
 */
import { Schema } from 'effect';
import { MatchResult } from './types.ts';

/** One result as the lobby keeps it. */
export const BoardEntry = Schema.Struct({
  /** Unique per result, so one heard twice is kept once. */
  key: Schema.String,
  /** When it came in (ms since epoch). */
  at: Schema.Number,
  /** Seat names by port ("0" → "Dave"), as they were when it came in. */
  seats: Schema.Record(Schema.String, Schema.String),
  /**
   * The CouchBots by port and the level each one played this result at
   * ("1" → "hard"). Absent without CouchBots, and on results kept before
   * their levels were. A value that isn't a level is ignored (view.ts).
   */
  bots: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  result: MatchResult,
  /** The winner's photobooth shot (a small JPEG data URL), when there was one. */
  photo: Schema.optional(Schema.String),
});
export type BoardEntry = typeof BoardEntry.Type;
const isEntry = Schema.is(BoardEntry);

export { view, type BoardRow, type BoardView } from './view.ts';
export { ordinal, raceTime, titleSlug } from './format.ts';
export { keyStat } from './scorecard.ts';

/** Where tonight's list is kept: KNStorage's sessionStorage, or a Map in tests. */
export interface BoardStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export interface Tonight {
  /** Keep a result. False when it was already kept. */
  add(entry: BoardEntry): boolean;
  /** Newest first. */
  list(): BoardEntry[];
  /** Put the winner's photobooth shot on a kept result. False when the result isn't kept, or the photo didn't fit. */
  setPhoto(key: string, photo: string): boolean;
}

/** About 240 KB as a data URL: far above a 640-pixel-wide JPEG, far below what would crowd out tonight's list. */
export const PHOTO_MAX = 320_000;
/** Older results keep their photos up to this many; past it the oldest photos go, the results stay. */
export const PHOTOS_KEPT = 8;

/** A photo we made: a JPEG data URL, nothing else. */
export const isPhoto = (photo: unknown): photo is string =>
  typeof photo === 'string' && photo.startsWith('data:image/jpeg;base64,') && photo.length <= PHOTO_MAX;

export const TONIGHT_CAP = 20;

/** The hour a new day starts, on the player's own clock: games until 5 in the morning count with the evening before. */
export const DAY_STARTS_AT = 5;

/** When the day `now` falls in began (ms): the last DAY_STARTS_AT o'clock at or before it, local time. */
export const dayStart = (now: number): number => {
  const start = new Date(now);
  start.setHours(DAY_STARTS_AT, 0, 0, 0);
  if (start.getTime() > now) {
    start.setDate(start.getDate() - 1);
    start.setHours(DAY_STARTS_AT, 0, 0, 0);
  }
  return start.getTime();
};

/** When the day after the one `now` falls in begins (ms). */
export const nextDayStart = (now: number): number => {
  const next = new Date(dayStart(now));
  next.setDate(next.getDate() + 1);
  next.setHours(DAY_STARTS_AT, 0, 0, 0);
  return next.getTime();
};

const withoutTimeline = (entry: BoardEntry): BoardEntry => {
  const { timeline: _timeline, timelineCut: _cut, ...result } = entry.result;
  return { ...entry, result };
};

export const createTonight = (
  store: BoardStore,
  room: string,
  cap: number = TONIGHT_CAP,
  now: () => number = Date.now,
): Tonight => {
  const key = `lc-results:${room}`;
  // Only today's: a result from before this morning's DAY_STARTS_AT is gone.
  const read = (): BoardEntry[] => {
    try {
      const parsed: unknown = JSON.parse(store.get(key) ?? '[]');
      const since = dayStart(now());
      return Array.isArray(parsed) ? parsed.filter(isEntry).filter((e) => e.at >= since) : [];
    } catch {
      return [];
    }
  };
  const write = (entries: BoardEntry[]): boolean => {
    try {
      store.set(key, JSON.stringify(entries));
      return true;
    } catch {
      /* storage full or blocked: this visit just won't keep it */
      return false;
    }
  };
  // Only the newest PHOTOS_KEPT results keep their photos.
  const trimPhotos = (entries: BoardEntry[]): BoardEntry[] => {
    let seen = 0;
    return entries.map((e) => {
      if (e.photo === undefined) return e;
      if (++seen <= PHOTOS_KEPT) return e;
      const { photo: _photo, ...rest } = e;
      return rest;
    });
  };
  return {
    add: (entry) => {
      const kept = read();
      if (kept.some((e) => e.key === entry.key)) return false;
      // Only the newest result tells its story: the older ones drop their timelines.
      const next = trimPhotos([entry, ...kept.map(withoutTimeline)].slice(0, cap));
      write(next);
      return true;
    },
    list: read,
    setPhoto: (entryKey, photo) => {
      if (!isPhoto(photo)) return false;
      const kept = read();
      if (!kept.some((e) => e.key === entryKey)) return false;
      return write(trimPhotos(kept.map((e) => (e.key === entryKey ? { ...e, photo } : e))));
    },
  };
};
