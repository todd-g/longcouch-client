/**
 * Solo spots: where you are in a game, kept so you can come back to it
 * (docs/solo-spots-spec.md). The spot file, the checks before a spot loads,
 * the play-time count, and the play page taking spots while you play alone
 * (page.ts). Nothing loads them yet. Exposed as `KNCore.spots`.
 */
import { checkSpot, pickSpot, spotsOff } from './check.ts';
import {
  decodeSpot,
  encodeSpot,
  gunzipSpot,
  gzipSpot,
  SPOT_HEADER_VERSION,
  SPOT_MAX_FILE_BYTES,
  SPOT_MAX_RAW_BYTES,
} from './file.ts';
import { canvasSnapshot, createSpotPage, everyMsFrom, rafMeter, SPOT_COPY } from './page.ts';
import { playedMs, SPOT_FRAME_MS, startPlayClock } from './play-time.ts';

export type { SpotCheck, SpotChoice, SpotCore, SpotNotice, SpotRefusal, SpotsOff, SpotTarget } from './check.ts';
export type { Spot, SpotCapture, SpotDamage, SpotDecode, SpotEncode, SpotHeader } from './file.ts';
export type { PlayClock } from './play-time.ts';
export type { SpotPage, SpotPageDeps, SpotReport } from './page.ts';

export const spots = {
  headerVersion: SPOT_HEADER_VERSION,
  maxFileBytes: SPOT_MAX_FILE_BYTES,
  maxRawBytes: SPOT_MAX_RAW_BYTES,
  /** Why spots are off on this page (stock core, no stateFormat, no WebCrypto), or null. */
  off: spotsOff,
  /** Capture → gzipped spot file, or why not. */
  encode: encodeSpot,
  /** Spot file → header, state and game save, or what's damaged. */
  decode: decodeSpot,
  /** Every check before a spot loads into the running game. */
  check: checkSpot,
  /** Current or backup, and what to tell the player. */
  pick: pickSpot,
  /** The default compressors, for a worker to run. */
  gzip: gzipSpot,
  gunzip: gunzipSpot,
  frameMs: SPOT_FRAME_MS,
  startClock: startPlayClock,
  playedMs,
  /** The play page taking spots while you play alone (play.js). */
  page: createSpotPage,
  canvasSnapshot,
  rafMeter,
  everyMsFrom,
  copy: SPOT_COPY,
};
