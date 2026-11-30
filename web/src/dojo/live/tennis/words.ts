/*
 * The words of the Mario Tennis Dojo (/dojo/live?game=tennis): who's on
 * court, how a score is called and the shot names. What each level does is
 * the shared CouchBot copy (couchbots/levels.ts, game 'mario-tennis').
 */
import type { Level } from '../../../couchbots/levels.ts';
import type { ShotName, Slot, TennisPoint } from './match.ts';
import type { TennisTimeline } from './timeline.ts';

export interface TennisSeat {
  slot: Slot;
  /** The controller port, 1-based: its colour (P1 red, P2 blue). */
  player: number;
  level: Level;
  /** "Hard". */
  name: string;
  /** "Luigi". */
  character: string;
}

const LEVEL_NAMES: Readonly<Record<Level, string>> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
  unfair: 'Unfair',
};

export function tennisSeats(round: TennisTimeline['round']): [TennisSeat, TennisSeat] {
  const seat = (p: TennisTimeline['round']['players'][number]): TennisSeat => ({
    slot: p.slot,
    player: p.port + 1,
    level: p.level,
    name: LEVEL_NAMES[p.level],
    character: p.characterName,
  });
  return [seat(round.players[0]), seat(round.players[1])];
}

/** "topspin", "slice", "flat", "lob", "drop shot", "smash", "serve". */
export function shotWord(shot: ShotName): string {
  switch (shot) {
    case 'drop':
      return 'drop shot';
    case 'flat-serve':
      return 'flat serve';
    case 'slice-serve':
      return 'slice serve';
    case 'topspin-serve':
      return 'topspin serve';
    case 'other':
      return 'shot';
    default:
      return shot;
  }
}

/** "a" or "an". */
export const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a');

const CALL = ['Love', '15', '30', '40'] as const;

/**
 * The umpire's call after a point, the server's score first: "15–30",
 * "30 all", "Deuce", "Ad in" (the server's advantage), "Ad out", or a
 * tiebreak's count. A game's last point is "Game", the set's "Set".
 */
export function scoreCall(p: Pick<TennisPoint, 'after' | 'server' | 'ends' | 'tiebreak'>): string {
  if (p.ends === 'set') return 'Set';
  if (p.ends === 'game') return 'Game';
  const s = p.after.points[p.server];
  const r = p.after.points[p.server === 0 ? 1 : 0];
  if (p.tiebreak) return `${s}–${r}`;
  if (s >= 3 && r >= 3) return s === r ? 'Deuce' : s > r ? 'Ad in' : 'Ad out';
  if (s === r) return `${CALL[s]} all`;
  return `${CALL[Math.min(s, 3)]}–${CALL[Math.min(r, 3)]}`;
}

/** "2–1" with the leader's games first; "1–1" when level. */
export const gamesWords = (games: readonly [number, number]): string => `${Math.max(...games)}–${Math.min(...games)}`;

/** "1 shot", "14 shots". */
export const shotsWords = (n: number): string => `${n} shot${n === 1 ? '' : 's'}`;

/** m:ss. */
export const matchClock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
