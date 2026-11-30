/*
 * The name a cartridge gives itself (20 bytes at 0x20 of the header), read in
 * any of the three byte orders ROM files come in, so the page can say "this
 * is Super Smash Bros., not Mario Kart 64" before booting anything.
 */

export type RomOrder = 'z64' | 'v64' | 'n64';

export function romOrder(bytes: Uint8Array): RomOrder | null {
  const [a, b, c, d] = bytes;
  if (a === 0x80 && b === 0x37 && c === 0x12 && d === 0x40) return 'z64';
  if (a === 0x37 && b === 0x80 && c === 0x40 && d === 0x12) return 'v64';
  if (a === 0x40 && b === 0x12 && c === 0x37 && d === 0x80) return 'n64';
  return null;
}

/** The header's internal name, trimmed, or null if this isn't a ROM we can read. */
export function romTitle(bytes: Uint8Array): string | null {
  const order = romOrder(bytes);
  if (!order || bytes.length < 0x40) return null;
  let out = '';
  for (let i = 0x20; i < 0x34; i++) {
    const at = order === 'z64' ? i : order === 'v64' ? i ^ 1 : (i & ~3) + (3 - (i & 3));
    out += String.fromCharCode(bytes[at] ?? 32);
  }
  return out.replace(/[^\x20-\x7e]/g, ' ').trim();
}

export const isMarioKart64 = (title: string | null): boolean => !!title && /MARIO\s*KART\s*64/i.test(title);
export const isDiddyKongRacing = (title: string | null): boolean => !!title && /DIDDY\s*KONG\s*RAC/i.test(title);
