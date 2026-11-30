/** How results words and numbers are written, shared by board.ts and scorecard.ts. */

const SHOUT = new Set(['vs', 'gp', 'cpu', 'ko', 'cc']);

/** "koopa-troopa-beach" → "Koopa Troopa Beach"; "vs" → "VS"; "150cc" stays. */
export const titleSlug = (slug: string): string =>
  slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (SHOUT.has(w) ? w.toUpperCase() : /^\d/.test(w) ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join(' ');

/** 1 → "1st", 2 → "2nd", 11 → "11th", 22 → "22nd". */
export const ordinal = (n: number): string => {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
};

/** A race time: 148850 → "2:28.85". */
export const raceTime = (ms: number): string => {
  const cs = Math.round(ms / 10);
  const minutes = Math.floor(cs / 6000);
  const seconds = Math.floor((cs % 6000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

/** A gap behind the leader: 170 → "+0.17", 61230 → "+1:01.23". */
export const raceGap = (ms: number): string => {
  if (ms < 60_000) return `+${(Math.round(ms / 10) / 100).toFixed(2)}`;
  return `+${raceTime(ms)}`;
};

/** A held time, to the second: 65000 → "1:05". */
export const clockTime = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Frames since the match started (60 a second) to "1:42". */
export const matchClock = (frames: number): string => {
  const s = Math.floor(frames / 60);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "Dave", "Dave and Sam", "Dave, Sam and Ann". */
export const names = (list: readonly string[]): string =>
  list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
