/*
 * The CouchBot challenge a link carries from the front door to the lobby: a
 * level (or `all`, three at once) and, if one was picked, a game.
 *
 * - The public link is /couchbot/<level>?game=<game> (next-app/app/couchbot
 *   redirects it to /start).
 * - /start carries it through sign-in as ?couchbot=<level>&couchbot_game=<game>,
 *   then puts the same two on the room's play_url. The signed-in home does too.
 * - The lobby (play.js) reads them, seats the CouchBots and drops them.
 *
 * Never game=: play_url already has game=n64.
 */
import {
  type CouchBotGame,
  gameName,
  gameNames,
  type Level,
  levelName,
  mostBots,
  parseGame,
  parseLevel,
} from './levels.ts';

/** One level, or `all`: Medium, Hard and Unfair at once. */
export type ChallengeLevel = Level | 'all';

export interface Challenge {
  readonly level: ChallengeLevel;
  /** Null when no game was picked: the lobby takes either. */
  readonly game: CouchBotGame | null;
}

/** A challenge level from a URL, in any case: a level, `all`, or null. */
export function parseChallengeLevel(value: string | null | undefined): ChallengeLevel | null {
  if (value?.trim().toLowerCase() === 'all') return 'all';
  return parseLevel(value);
}

/**
 * A challenge's level in `game`: `all` is three CouchBots, so a game that takes
 * one (Mario Tennis, singles) plays Hard instead.
 */
export function challengeLevelIn(level: ChallengeLevel, game: CouchBotGame | null): ChallengeLevel {
  return level === 'all' && game && mostBots(game) === 1 ? 'hard' : level;
}

/** The challenge in a query string (couchbot=, couchbot_game=); null without a level. */
export function readChallenge(query: URLSearchParams | string): Challenge | null {
  const params = typeof query === 'string' ? new URLSearchParams(query) : query;
  const level = parseChallengeLevel(params.get('couchbot'));
  const game = parseGame(params.get('couchbot_game'));
  return level ? { level: challengeLevelIn(level, game), game } : null;
}

/** The public link: /couchbot/hard, /couchbot/all?game=mk64 (Mario Tennis has no `all`). */
export function challengePath(challenge: Challenge): string {
  const level = challengeLevelIn(challenge.level, challenge.game);
  return `/couchbot/${level}${challenge.game ? `?game=${challenge.game}` : ''}`;
}

const NOWHERE = 'https://challenge.invalid';

/**
 * `url` with the challenge on it: couchbot=<level>, and couchbot_game=<game>
 * when there is one. A relative url stays relative. Null leaves it alone.
 */
export function withChallenge(url: string, challenge: Challenge | null): string {
  if (!challenge) return url;
  const next = new URL(url, NOWHERE);
  next.searchParams.set('couchbot', challenge.level);
  if (challenge.game) next.searchParams.set('couchbot_game', challenge.game);
  else next.searchParams.delete('couchbot_game');
  return next.origin === NOWHERE ? next.pathname + next.search + next.hash : next.href;
}

/** Who's waiting: "CouchBot · Hard", or "three CouchBots". */
export function challengeName(challenge: Challenge): string {
  return challenge.level === 'all' ? 'three CouchBots' : `CouchBot · ${levelName(challenge.level)}`;
}

/** What to load: "GoldenEye 007", or every CouchBot game ("GoldenEye 007, Mario Kart 64 or Mario Tennis") with no game picked. */
export function challengeGames(challenge: Challenge): string {
  return challenge.game ? gameName(challenge.game) : gameNames();
}
