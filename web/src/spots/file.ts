/**
 * The spot file: what goes up to the account and comes back on Continue
 * (docs/solo-spots-spec.md). One gzip of
 *
 *   offset 0   "LCSPOT"                 6 bytes, ASCII
 *   offset 6   header version           u16 little endian (SPOT_HEADER_VERSION)
 *   offset 8   header length            u32 little endian, at most SPOT_MAX_HEADER_BYTES
 *   offset 12  header                   UTF-8 JSON, SpotHeader
 *   then       the save state           header.stateBytes, as gm.getState() returns it
 *   then       the game's own save      header.saveBytes, the cartridge save memory
 *
 * and nothing after it. One file means one fetch on Continue. The header says
 * which core layout wrote the state (stateFormat), which build (coreHash),
 * which cartridge (romHash), how long this run has been played and the
 * state's SHA-256, so a spot is checked before the core ever reads it:
 * kn_load_state_immediate doesn't check block lengths, so a damaged state
 * would read past its end.
 *
 * Gzip goes through the browser's CompressionStream, which works in workers
 * too. Both directions take the compressor as a dependency so the play page
 * can run it in a worker (the spec measured 2–6 dropped frames on the main
 * thread).
 */
import { Option, Schema } from 'effect';

export const SPOT_MAGIC = 'LCSPOT';
/** The layout above. A new layout gets a new number; old pages then refuse it as 'unknown-version'. */
export const SPOT_HEADER_VERSION = 1;
const PREFIX_BYTES = 12;

/** Largest spot file we write or read, compressed. The largest measured was 1.8 MB. */
export const SPOT_MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Largest JSON header. A real one is about 300 bytes. */
export const SPOT_MAX_HEADER_BYTES = 4096;
/** Largest save state. Every one measured is 16,793,440 bytes (all 8 MB of RDRAM, plus devices). */
export const SPOT_MAX_STATE_BYTES = 24 * 1024 * 1024;
/** Largest game save. RETRO_MEMORY_SAVE_RAM is 296,960 bytes for every save type. */
export const SPOT_MAX_SAVE_BYTES = 1024 * 1024;
/** Largest a spot file may grow when unzipped; reading stops there. */
export const SPOT_MAX_RAW_BYTES = PREFIX_BYTES + SPOT_MAX_HEADER_BYTES + SPOT_MAX_STATE_BYTES + SPOT_MAX_SAVE_BYTES;

const count = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const hex = (length: number) => Schema.String.check(Schema.isPattern(new RegExp(`^[0-9a-f]{${length}}$`)));

/** A cartridge's identity as play.js and hashCartridgeRom make it: SHA-256, or the plain-HTTP fallback. */
export const SpotRomHash = Schema.String.check(Schema.isPattern(/^(?:S[0-9a-f]{64}|F[0-9a-f]{16})$/));
/** The core archive's hash as /api/core-info serves it (window._knCoreHash). */
export const SpotCoreHash = hex(16);
/** KN_STATE_FORMAT, as /api/core-info serves it (stateFormat). */
export const SpotStateFormat = count(1, 0xffff);

export const SpotHeader = Schema.Struct({
  stateFormat: SpotStateFormat,
  coreHash: SpotCoreHash,
  romHash: SpotRomHash,
  /** Emulated play time of this run, from Start from the beginning, across Continues (play-time.ts). */
  playedMs: count(0, Number.MAX_SAFE_INTEGER),
  /** When the state was taken, ms since the epoch. */
  capturedAt: count(0, Number.MAX_SAFE_INTEGER),
  /** SHA-256 of the raw state, lowercase hex. */
  stateSha256: hex(64),
  stateBytes: count(1, SPOT_MAX_STATE_BYTES),
  saveBytes: count(0, SPOT_MAX_SAVE_BYTES),
});
export type SpotHeader = typeof SpotHeader.Type;
const decodeHeader = Schema.decodeUnknownOption(SpotHeader);

/** A decoded spot. `state` and `save` are views into one buffer. */
export interface Spot {
  readonly header: SpotHeader;
  readonly state: Uint8Array<ArrayBuffer>;
  readonly save: Uint8Array<ArrayBuffer>;
}

/** What the play page hands over when it takes a spot. */
export interface SpotCapture {
  readonly stateFormat: number;
  readonly coreHash: string;
  readonly romHash: string;
  readonly playedMs: number;
  readonly capturedAt: number;
  readonly state: Uint8Array<ArrayBuffer>;
  readonly save: Uint8Array<ArrayBuffer>;
}

/** Why a spot file can't be read. */
export type SpotDamage =
  /** Compressed or unzipped past the limits above. */
  | 'too-big'
  /** Not a gzip stream, or one cut short. */
  | 'corrupt'
  | 'bad-magic'
  | 'unknown-version'
  /** The JSON header is missing, unreadable or out of range. */
  | 'bad-header'
  /** Shorter than its header says. */
  | 'truncated'
  /** Longer than its header says. */
  | 'extra-bytes'
  /** The state isn't the one that was saved. */
  | 'sha-mismatch';

export type SpotDecode =
  | { readonly ok: true; readonly spot: Spot }
  | { readonly ok: false; readonly damage: SpotDamage };

export type SpotEncode =
  | { readonly ok: true; readonly file: Uint8Array<ArrayBuffer>; readonly header: SpotHeader }
  /** 'bad-capture': a field the header can't carry. 'too-big': past SPOT_MAX_FILE_BYTES once zipped. */
  | { readonly ok: false; readonly reason: 'bad-capture' | 'too-big' | 'no-crypto' };

/** Zips the whole file. The page can pass one that runs in a worker. */
export type SpotGzip = (raw: Blob) => Promise<Uint8Array<ArrayBuffer>>;
/** Unzips at most `maxBytes`: 'too-big' past that, 'corrupt' when the stream fails. */
export type SpotGunzip = (
  file: Uint8Array<ArrayBuffer>,
  maxBytes: number,
) => Promise<Uint8Array<ArrayBuffer> | 'too-big' | 'corrupt'>;

export interface SpotCodecDeps {
  readonly gzip?: SpotGzip;
  readonly gunzip?: SpotGunzip;
  /** Null on plain-HTTP pages; spots then don't work. */
  readonly subtle?: SubtleCrypto | null;
}

export const gzipSpot: SpotGzip = async (raw) =>
  new Uint8Array(await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

export const gunzipSpot: SpotGunzip = async (file, maxBytes) => {
  const reader = new Blob([file]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        // Stop unzipping: a small file can unzip to gigabytes.
        await reader.cancel().catch(() => undefined);
        return 'too-big';
      }
      chunks.push(value);
    }
  } catch {
    return 'corrupt';
  }
  const raw = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.length;
  }
  return raw;
};

export const sha256Hex = async (subtle: SubtleCrypto, bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );

const defaultSubtle = (): SubtleCrypto | null => globalThis.crypto?.subtle ?? null;

export const encodeSpot = async (capture: SpotCapture, deps: SpotCodecDeps = {}): Promise<SpotEncode> => {
  const subtle = deps.subtle === undefined ? defaultSubtle() : deps.subtle;
  if (!subtle) return { ok: false, reason: 'no-crypto' };
  const header = decodeHeader({
    stateFormat: capture.stateFormat,
    coreHash: capture.coreHash,
    romHash: capture.romHash,
    playedMs: capture.playedMs,
    capturedAt: capture.capturedAt,
    stateSha256: await sha256Hex(subtle, capture.state),
    stateBytes: capture.state.length,
    saveBytes: capture.save.length,
  });
  // The same check decode makes, so we never upload a spot we couldn't read back.
  if (Option.isNone(header)) return { ok: false, reason: 'bad-capture' };
  const json = new TextEncoder().encode(JSON.stringify(header.value));
  if (json.length > SPOT_MAX_HEADER_BYTES) return { ok: false, reason: 'bad-capture' };
  const prefix = new Uint8Array(PREFIX_BYTES);
  for (let i = 0; i < SPOT_MAGIC.length; i++) prefix[i] = SPOT_MAGIC.charCodeAt(i);
  const view = new DataView(prefix.buffer);
  view.setUint16(6, SPOT_HEADER_VERSION, true);
  view.setUint32(8, json.length, true);
  const file = await (deps.gzip ?? gzipSpot)(new Blob([prefix, json, capture.state, capture.save]));
  if (file.length > SPOT_MAX_FILE_BYTES) return { ok: false, reason: 'too-big' };
  return { ok: true, file, header: header.value };
};

const readHeader = (bytes: Uint8Array): Option.Option<SpotHeader> => {
  try {
    return decodeHeader(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    return Option.none();
  }
};

/**
 * Reads a spot file and checks it is whole: the limits, the magic, the header
 * version, the header, the lengths and the state's SHA-256. Whether this
 * spot may load into the running game is check.ts.
 */
export const decodeSpot = async (file: Uint8Array<ArrayBuffer>, deps: SpotCodecDeps = {}): Promise<SpotDecode> => {
  const fail = (damage: SpotDamage): SpotDecode => ({ ok: false, damage });
  const subtle = deps.subtle === undefined ? defaultSubtle() : deps.subtle;
  if (!subtle) throw new Error('decodeSpot needs WebCrypto; check spotCoreRefusal first');
  if (file.length > SPOT_MAX_FILE_BYTES) return fail('too-big');
  const raw = await (deps.gunzip ?? gunzipSpot)(file, SPOT_MAX_RAW_BYTES);
  if (raw === 'too-big' || raw === 'corrupt') return fail(raw);
  for (let i = 0; i < SPOT_MAGIC.length; i++) if (raw[i] !== SPOT_MAGIC.charCodeAt(i)) return fail('bad-magic');
  if (raw.length < PREFIX_BYTES) return fail('truncated');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint16(6, true) !== SPOT_HEADER_VERSION) return fail('unknown-version');
  const headerBytes = view.getUint32(8, true);
  if (headerBytes > SPOT_MAX_HEADER_BYTES) return fail('bad-header');
  const stateStart = PREFIX_BYTES + headerBytes;
  if (raw.length < stateStart) return fail('truncated');
  const header = readHeader(raw.subarray(PREFIX_BYTES, stateStart));
  if (Option.isNone(header)) return fail('bad-header');
  const { stateBytes, saveBytes } = header.value;
  const end = stateStart + stateBytes + saveBytes;
  if (raw.length < end) return fail('truncated');
  if (raw.length > end) return fail('extra-bytes');
  const state = raw.subarray(stateStart, stateStart + stateBytes);
  if ((await sha256Hex(subtle, state)) !== header.value.stateSha256) return fail('sha-mismatch');
  return { ok: true, spot: { header: header.value, state, save: raw.subarray(stateStart + stateBytes, end) } };
};
