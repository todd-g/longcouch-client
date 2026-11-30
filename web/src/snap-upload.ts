/**
 * The winner's own browser keeps their snap with the night, so the sessions
 * pages (and the night's shared link) show it beside its race. play.js hands
 * the shot here with what it knew when the result came in: the match, the
 * result, its frame and the room grant. The server (next-app/app/api/snaps)
 * checks that this member's own report of that frame says they won outright,
 * then hands back a private storage URL: reserve, PUT, done.
 *
 * The snap carries its report so the server can record it before the log
 * arrives (against CouchBots, the only way it arrives), and the CouchBots'
 * levels when there were some. A missing or rejected report still gets a
 * retryable 425. A race keeps one snap (409), and a no for good (403, 400,
 * 413) is final. Exposed as `KNCore.snaps.upload`.
 */
import { Option, Schema } from 'effect';

export interface SnapUpload {
  /** The shot, a JPEG data URL (photobooth.ts). */
  readonly photo: string;
  /** The room grant ({memberId, generation, sessionSecret}), as diagnostics reports carry it. */
  readonly auth: unknown;
  readonly matchId: string;
  /** The result's frame: with the match and the member, it names their report. */
  readonly frame: number;
  /** The reader's result, as received by play.js. */
  readonly result: unknown;
  /** Against CouchBots: each one's level by game port ("1" → "hard"), as kept with the result. */
  readonly bots?: unknown;
}

export interface SnapDeps {
  /** This browser's identity headers (X-LC-Id, X-LC-Key), for our own server only. */
  readonly headers: () => Record<string, string>;
  /** Make sure the server knows this browser's identity. */
  readonly ready: () => Promise<boolean>;
  readonly fetch?: typeof fetch;
  readonly wait?: (ms: number) => Promise<void>;
}

export type SnapOutcome = 'saved' | 'taken' | 'refused' | 'gave-up';

/** Waits between tries: the report usually lands within the first few. About three minutes in all. */
export const RETRY_MS = [2000, 4000, 8000, 15000, 30000, 60000, 60000] as const;

/** Statuses that are a no for good. */
const FINAL = new Set([400, 401, 403, 404, 413]);

/** The bytes of a base64 data URL. Not fetch(): the room's CSP keeps data: out of connect-src. */
export const dataUrlBytes = (dataUrl: string): Uint8Array<ArrayBuffer> | null => {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !dataUrl.slice(0, comma).endsWith(';base64')) return null;
  try {
    const text = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
};

/** The server's answer to a reservation. */
const Reserved = Schema.Struct({ snap_id: Schema.String, upload_url: Schema.String });
const reserved = Schema.decodeUnknownOption(Reserved);

/** One try: 'saved', a final answer, or 'again'. */
const attempt = async (
  snap: SnapUpload,
  bytes: Uint8Array<ArrayBuffer>,
  deps: SnapDeps,
  call: typeof fetch,
): Promise<SnapOutcome | 'again'> => {
  if (!(await deps.ready())) return 'again';
  const own = (extra: Record<string, string> = {}) => ({ ...deps.headers(), ...extra });
  const made = await call('/api/snaps', {
    method: 'POST',
    headers: own({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      auth: snap.auth,
      matchId: snap.matchId,
      frame: snap.frame,
      bytes: bytes.length,
      ...(snap.result && typeof snap.result === 'object' ? { result: { ...snap.result, frame: snap.frame } } : {}),
      ...(snap.bots && typeof snap.bots === 'object' ? { bots: snap.bots } : {}),
    }),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (made.status === 409) return 'taken';
  if (FINAL.has(made.status)) return 'refused';
  if (!made.ok) return 'again';
  const answer = reserved(await made.json().catch(() => null));
  if (Option.isNone(answer)) return 'again';
  const { snap_id: id, upload_url: url } = answer.value;
  // The storage URL gets no identity headers: they're for our own server.
  // A PUT can fail because an earlier try already stored the image (storage
  // won't overwrite it) and only its done went missing: say done anyway, and
  // the server checks the image is there.
  const put = await call(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/jpeg' },
    body: new Blob([bytes]),
  }).catch(() => null);
  const done = await call(`/api/snaps/${encodeURIComponent(id)}/done`, {
    method: 'POST',
    headers: own({ 'Content-Type': 'application/json' }),
    body: '{}',
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (done.ok) return 'saved';
  // Without the image, the server's no to done (409) only means "not uploaded yet".
  if (!put?.ok) return 'again';
  return FINAL.has(done.status) ? 'refused' : 'again';
};

/** Upload the winner's snap, trying again while the server isn't ready for it. */
export const uploadSnap = async (snap: SnapUpload, deps: SnapDeps): Promise<SnapOutcome> => {
  const bytes = dataUrlBytes(snap.photo);
  if (!bytes || !snap.matchId || !Number.isFinite(snap.frame) || !snap.auth) return 'refused';
  const call = deps.fetch ?? fetch.bind(globalThis);
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; ; i++) {
    const outcome = await attempt(snap, bytes, deps, call).catch((): 'again' => 'again');
    if (outcome !== 'again') return outcome;
    const delay = RETRY_MS[i];
    if (delay === undefined) return 'gave-up';
    await wait(delay);
  }
};

export const snaps = { upload: uploadSnap };
