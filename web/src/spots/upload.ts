/**
 * A spot going up to the account (next-app/app/api/spots, docs/solo-spots-spec.md
 * "Storage"): reserve with the room grant, PUT the state file and the
 * snapshot straight to the private store, then done. The server checks the
 * account, that this page's seat is alone in the room, and that the room is
 * playing this game; the page's own check is only a first filter.
 *
 * One try, no loop: the page decides what a failure means (rules.ts counts
 * them for the ⋯ menu, the local copy waits for the next page load).
 */
import { Option, Schema } from 'effect';
import type { SpotHeader } from './file.ts';

/** The room grant (window.KNGetClipPresence), as reserve takes it. */
export const SpotGrant = Schema.Struct({
  memberId: Schema.String,
  generation: Schema.Number,
  sessionSecret: Schema.String,
});
export type SpotGrant = typeof SpotGrant.Type;
export const isSpotGrant = Schema.is(SpotGrant);

export interface SpotUpload {
  /** The room grant, taken while the seat was live. */
  readonly auth: SpotGrant;
  readonly header: SpotHeader;
  /** The gzipped spot file (file.ts). */
  readonly file: Uint8Array<ArrayBuffer>;
  /** The JPEG snapshot. */
  readonly shot: Uint8Array<ArrayBuffer>;
}

export type SpotUploadOutcome =
  /** On the account. */
  | 'saved'
  /** No account behind this browser (401): the spot stays in the browser only. */
  | 'signed-out'
  /** The server says this seat isn't alone, or the grant is gone (403). */
  | 'not-alone'
  /** The room is playing another game now (409 at reserve). */
  | 'other-game'
  /** A no for good: bad or oversized metadata, too old (400, 404, 413, 422). */
  | 'refused'
  /** The hourly limit (429). */
  | 'limited'
  /** Network, storage or server trouble: worth another try later. */
  | 'failed';

/** Outcomes the ⋯ menu counts as "couldn't save your spot just now". */
export const isUploadFailure = (outcome: SpotUploadOutcome): boolean => outcome === 'failed' || outcome === 'limited';

/** Outcomes after which the local copy is still worth uploading on a later page. */
export const keepsPending = (outcome: SpotUploadOutcome): boolean => outcome !== 'saved' && outcome !== 'refused';

const Reserved = Schema.Struct({
  spot_id: Schema.String,
  state_upload_url: Schema.String,
  shot_upload_url: Schema.String,
});
const reserved = Schema.decodeUnknownOption(Reserved);

const reserveOutcome = (status: number): SpotUploadOutcome => {
  if (status === 401) return 'signed-out';
  if (status === 403) return 'not-alone';
  if (status === 409) return 'other-game';
  if (status === 429) return 'limited';
  if (status === 400 || status === 404 || status === 413 || status === 422) return 'refused';
  return 'failed';
};

export interface SpotUploadResult {
  readonly outcome: SpotUploadOutcome;
  readonly spotId?: string | undefined;
  /** The status that decided it, when a response did. */
  readonly status?: number | undefined;
}

const put = (call: typeof fetch, url: string, type: string, bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal) =>
  // The storage URL gets no cookies or identity of ours: it carries its own grant.
  call(url, {
    method: 'PUT',
    headers: { 'Content-Type': type },
    body: new Blob([bytes], { type }),
    ...signalOf(signal),
  }).then(
    (response) => response.ok,
    () => false,
  );

/** RequestInit's signal, present only when there is one (exactOptionalPropertyTypes). */
const signalOf = (signal: AbortSignal | undefined): Pick<RequestInit, 'signal'> => (signal ? { signal } : {});

/** Reserve, both PUTs, done. Never throws; `signal` (a timeout) ends it as 'failed'. */
export const uploadSpot = async (
  spot: SpotUpload,
  call: typeof fetch = fetch.bind(globalThis),
  signal?: AbortSignal,
): Promise<SpotUploadResult> => {
  const { header, file, shot } = spot;
  try {
    const made = await call('/api/spots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auth: spot.auth,
        romHash: header.romHash,
        coreHash: header.coreHash,
        stateFormat: header.stateFormat,
        stateBytes: file.length,
        shotBytes: shot.length,
        playedMs: header.playedMs,
        capturedAt: header.capturedAt,
      }),
      credentials: 'same-origin',
      cache: 'no-store',
      ...signalOf(signal),
    });
    if (!made.ok) return { outcome: reserveOutcome(made.status), status: made.status };
    const answer = reserved(await made.json().catch(() => null));
    if (Option.isNone(answer)) return { outcome: 'failed', status: made.status };
    const { spot_id: spotId, state_upload_url: stateUrl, shot_upload_url: shotUrl } = answer.value;
    const [stateOk, shotOk] = await Promise.all([
      put(call, stateUrl, 'application/gzip', file, signal),
      put(call, shotUrl, 'image/jpeg', shot, signal),
    ]);
    // Each reservation has fresh paths, so a failed PUT can't already be there: no done.
    if (!stateOk || !shotOk) return { outcome: 'failed', spotId };
    const done = await call(`/api/spots/${encodeURIComponent(spotId)}/done`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      credentials: 'same-origin',
      cache: 'no-store',
      ...signalOf(signal),
    });
    if (done.ok) return { outcome: 'saved', spotId, status: done.status };
    return { outcome: done.status === 401 ? 'signed-out' : 'failed', spotId, status: done.status };
  } catch {
    return { outcome: 'failed' };
  }
};
