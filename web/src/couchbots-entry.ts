/*
 * The CouchBot levels bundle (web/static/dist/couchbots.js), exposed as
 * window.KNCouchBots: the level marks, the level picker, each level's copy
 * and the level dialog, for pages that show CouchBots but don't load kn-core.js (the front
 * page, the signed-in home). The same object is window.KNCore.couchbots.
 * Pair it with web/static/couchbots.css.
 */
import { couchbots } from './couchbots/index.ts';

declare global {
  interface Window {
    KNCouchBots?: typeof couchbots;
  }
}

window.KNCouchBots = couchbots;
