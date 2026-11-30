/**
 * ROM identity for the lab, the way the game page does it (play.js
 * hashArrayBuffer): "S" + SHA-256 of the ROM in z64 byte order, looked up in
 * /api/rom-hashes (server/config/known_roms.json) for its game id.
 */

export type ByteOrder = 'z64' | 'v64' | 'n64' | null;

/** The byte order from the first word (shared.js romByteOrder). */
export const romByteOrder = (head: Uint8Array): ByteOrder => {
  if (head.length < 4) return null;
  const word = ((head[0]! << 24) | (head[1]! << 16) | (head[2]! << 8) | head[3]!) >>> 0;
  if (word === 0x80371240) return 'z64';
  if (word === 0x37804012) return 'v64';
  if (word === 0x40123780) return 'n64';
  return null;
};

/** A copy in z64 (big-endian) order. Unknown orders are copied as they are. */
export const toZ64 = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const order = romByteOrder(bytes);
  const out = new Uint8Array(bytes);
  if (order === 'v64') {
    for (let i = 0; i + 1 < out.length; i += 2) {
      out[i] = bytes[i + 1]!;
      out[i + 1] = bytes[i]!;
    }
  } else if (order === 'n64') {
    for (let i = 0; i + 3 < out.length; i += 4) {
      out[i] = bytes[i + 3]!;
      out[i + 1] = bytes[i + 2]!;
      out[i + 2] = bytes[i + 1]!;
      out[i + 3] = bytes[i]!;
    }
  }
  return out;
};

export const romHash = async (bytes: Uint8Array): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', toZ64(bytes)));
  return 'S' + Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** The internal name in the ROM header (0x20, 20 bytes), trimmed. */
export const headerName = (bytes: Uint8Array): string => {
  const z = toZ64(bytes.subarray(0, 0x40));
  return String.fromCharCode(...z.subarray(0x20, 0x34))
    .replace(/[^\x20-\x7e]/g, '')
    .trim();
};

export interface KnownRom {
  readonly game: string | null;
  readonly game_id: string | null;
}

/** ROM hash → what known_roms.json says about it. */
export type KnownRoms = ReadonlyMap<string, KnownRom>;

/** The body of /api/rom-hashes ({ hash: { game, game_id, … } }) as a map; anything else is skipped. */
export const parseKnownRoms = (body: string): KnownRoms => {
  const out = new Map<string, KnownRom>();
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return out;
  }
  if (typeof json !== 'object' || json === null) return out;
  for (const [hash, info] of Object.entries(json)) {
    if (typeof info !== 'object' || info === null) continue;
    const game = 'game' in info && typeof info.game === 'string' ? info.game : null;
    const gameId = 'game_id' in info && typeof info.game_id === 'string' ? info.game_id : null;
    out.set(hash, { game, game_id: gameId });
  }
  return out;
};
