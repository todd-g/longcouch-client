/**
 * Whether a spot may come back into the running game, and what the player is
 * told when it can't (docs/solo-spots-spec.md, "What it means for the
 * design" and "Failure copy"). Everything the page knows is passed in: no
 * globals are read here.
 */
import { Schema } from 'effect';
import { decodeSpot, SpotCoreHash, SpotStateFormat, type Spot, type SpotCodecDeps, type SpotDamage } from './file.ts';

/** The core the page is running, from /api/core-info. */
export interface SpotCore {
  /** window._knCoreHash. Unset on the stock CDN fallback core. */
  readonly coreHash: string | null | undefined;
  /** core-info's stateFormat. Unset on a server that doesn't serve it yet. */
  readonly stateFormat: number | null | undefined;
}

/** What KNStateValidator.validate returns (web/static/kn-state-validator.js). */
export interface StateValidation {
  readonly valid: boolean;
  readonly reason?: string;
}

/** The game a spot would load into. */
export interface SpotTarget extends SpotCore {
  readonly romHash: string;
  /** window.KNStateValidator.validate: the page loads it as a plain script. */
  readonly validateState: (state: Uint8Array) => StateValidation;
}

/**
 * Why spots are off on this page altogether: no spot is taken, offered or
 * loaded. 'stock-core': the stock CDN fallback core, whose layout we don't
 * know. 'no-format': a core-info without stateFormat. 'no-crypto': no
 * WebCrypto (a plain-HTTP page), so states can't be hashed.
 */
export type SpotsOff = 'stock-core' | 'no-format' | 'no-crypto';

const isCoreHash = Schema.is(SpotCoreHash);
const isStateFormat = Schema.is(SpotStateFormat);

/** The running core's format and WebCrypto when spots are on, or why they're off. */
const spotsOn = (
  core: SpotCore,
  subtle: SubtleCrypto | null | undefined,
): { readonly off: SpotsOff } | { readonly off: null; readonly stateFormat: number; readonly subtle: SubtleCrypto } => {
  if (!isCoreHash(core.coreHash)) return { off: 'stock-core' };
  if (!isStateFormat(core.stateFormat)) return { off: 'no-format' };
  if (!subtle) return { off: 'no-crypto' };
  return { off: null, stateFormat: core.stateFormat, subtle };
};

export const spotsOff = (core: SpotCore, subtle: SubtleCrypto | null | undefined): SpotsOff | null =>
  spotsOn(core, subtle).off;

/** A spot that can't come back, and why. */
export type SpotRefusal =
  | { readonly reason: SpotsOff }
  /** Saved from another cartridge. Spots are keyed by ROM hash, so this is a bug upstream. */
  | { readonly reason: 'rom-mismatch'; readonly spotRom: string }
  /** Saved by a core with another state layout: "We updated the emulator". Never tried. */
  | { readonly reason: 'format-changed'; readonly spotFormat: number; readonly coreFormat: number }
  /** The file is damaged, or KNStateValidator turned the state down ('invalid-state'). */
  | { readonly reason: 'damaged'; readonly damage: SpotDamage | 'invalid-state'; readonly detail?: string };

export type SpotCheck = { readonly ok: true; readonly spot: Spot } | ({ readonly ok: false } & SpotRefusal);

/**
 * Every check before a spot loads: spots on at all, the file whole (limits,
 * header, SHA-256), the same cartridge, the same state layout (a different
 * core hash is fine when the format matches), and KNStateValidator.
 */
export const checkSpot = async (
  file: Uint8Array<ArrayBuffer>,
  target: SpotTarget,
  deps: SpotCodecDeps = {},
): Promise<SpotCheck> => {
  const subtle = deps.subtle === undefined ? (globalThis.crypto?.subtle ?? null) : deps.subtle;
  const on = spotsOn(target, subtle);
  if (on.off !== null) return { ok: false, reason: on.off };
  const decoded = await decodeSpot(file, { ...deps, subtle: on.subtle });
  if (!decoded.ok) return { ok: false, reason: 'damaged', damage: decoded.damage };
  const { header, state } = decoded.spot;
  if (header.romHash !== target.romHash) return { ok: false, reason: 'rom-mismatch', spotRom: header.romHash };
  const coreFormat = on.stateFormat;
  if (header.stateFormat !== coreFormat) {
    return { ok: false, reason: 'format-changed', spotFormat: header.stateFormat, coreFormat };
  }
  let validation: StateValidation;
  try {
    validation = target.validateState(state);
  } catch (error) {
    validation = { valid: false, reason: String(error) };
  }
  if (!validation.valid) {
    const refusal: SpotCheck = { ok: false, reason: 'damaged', damage: 'invalid-state' };
    if (validation.reason === undefined) return refusal;
    return { ...refusal, detail: validation.reason };
  }
  return decoded;
};

/**
 * What the player is shown, one per line of the spec's failure copy. The
 * words live with the UI (step 5); these name them.
 */
export type SpotNotice =
  /** "Couldn't bring back your spot. Your game's own save is fine." Start from the beginning / Try again. */
  | 'wont-load'
  /** "Your last spot didn't come back, so we used the one before it (Tuesday, 32 min in)." */
  | 'backup-used'
  /** "We updated the emulator, and this spot can't come back. Your game's own save is fine." */
  | 'format-changed'
  /** "Getting your spot…" */
  | 'downloading'
  /** "Saving your spot…" on End game and Leave. */
  | 'saving'
  /** "Couldn't save your spot just now. We'll keep trying." In the ⋯ menu after 2 failures in a row. */
  | 'upload-failing'
  /** "Your spot saves only when you're playing alone." In the ⋯ menu only. */
  | 'not-solo'
  /** "Your game's own save is newer than this spot." On the lobby card. */
  | 'game-save-newer';

/** What Continue does once the current spot (and, if that failed, the backup) has been checked. */
export type SpotChoice =
  | { readonly load: Spot; readonly from: 'current'; readonly notice: null }
  | { readonly load: Spot; readonly from: 'backup'; readonly notice: 'backup-used' }
  | { readonly load: null; readonly notice: 'wont-load' | 'format-changed' }
  /** Spots are off on this page: say nothing, start the game fresh. */
  | { readonly load: null; readonly notice: null };

/**
 * Picks the spot to load. `backup` is null when there is none or it wasn't
 * fetched. The backup is used only when the current spot fails; when neither
 * comes back, a format change says so, since Try again can't help it.
 */
export const pickSpot = (current: SpotCheck, backup: SpotCheck | null): SpotChoice => {
  if (current.ok) return { load: current.spot, from: 'current', notice: null };
  if (current.reason === 'stock-core' || current.reason === 'no-format' || current.reason === 'no-crypto') {
    return { load: null, notice: null };
  }
  if (backup?.ok) return { load: backup.spot, from: 'backup', notice: 'backup-used' };
  return { load: null, notice: current.reason === 'format-changed' ? 'format-changed' : 'wont-load' };
};
