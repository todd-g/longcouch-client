/*
 * CouchBot levels for the plain-script pages: window.KNCore.couchbots (play.js,
 * through kn-core.js) and window.KNCouchBots (couchbots-entry.ts, for pages
 * without kn-core.js). TypeScript bundles import levels.ts, marks.ts,
 * challenge.ts (the ?couchbot= link from the front door to the lobby) and
 * explain.ts (the level dialog) and copies.ts (which games this browser has a
 * copy of) directly.
 */
import {
  easier,
  GAMES,
  gameName,
  harder,
  LEVELS,
  levelCopy,
  levelName,
  levelNumber,
  matchNote,
  mostBots,
  parseGame,
  parseLevel,
} from './levels.ts';
import { bars, face, label, picker } from './marks.ts';
import { dojoPath, openLevels } from './explain.ts';
import {
  challengeGames,
  challengeName,
  challengePath,
  parseChallengeLevel,
  readChallenge,
  withChallenge,
} from './challenge.ts';
import { copiesHere, readyFirst } from './copies.ts';

export const couchbots = {
  LEVELS,
  GAMES,
  levelName,
  levelNumber,
  gameName,
  /** How many CouchBots a game takes at once (Mario Tennis: 1). */
  mostBots,
  /** Mario Tennis's short set and how long it takes; empty for the other games. */
  matchNote,
  parseLevel,
  parseGame,
  harder,
  easier,
  levelCopy,
  bars,
  face,
  label,
  picker,
  parseChallengeLevel,
  readChallenge,
  challengePath,
  withChallenge,
  challengeName,
  challengeGames,
  /** How each level plays, in a dialog that opens on one level (explain.ts). */
  openLevels,
  /** Where a game's CouchBots train: its own tab of the Dojo (explain.ts). */
  dojoPath,
  copiesHere,
  readyFirst,
};
