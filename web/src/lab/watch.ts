/**
 * The lab's RAM watch: N64 addresses typed in hex, read as one of seven
 * types, through the same `read32` the result readers get (results/memory.ts).
 * Pure: the page supplies `read32`.
 */
import { createMem, Unreadable, type Read32 } from '../results/memory.ts';

export type WatchType = 'u8' | 's8' | 'u16' | 's16' | 'u32' | 's32' | 'f32';

export const WATCH_TYPES: readonly WatchType[] = ['u8', 's8', 'u16', 's16', 'u32', 's32', 'f32'];

export const isWatchType = (v: unknown): v is WatchType => WATCH_TYPES.some((t) => t === v);

export const typeSize = (type: WatchType): 1 | 2 | 4 => (type.endsWith('8') ? 1 : type.endsWith('16') ? 2 : 4);

/** RDRAM is 8 MiB; KSEG0 (0x80…) and KSEG1 (0xA0…) both map onto it. */
const RDRAM_SIZE = 0x800000;

/**
 * An address as typed ("0x8018EDF3", "8018edf3", "18edf3", "$800DC510") →
 * its KSEG0 address (0x80xxxxxx), or an error to show. A bare physical
 * address (below 8 MiB) is taken as KSEG0. It must sit inside RDRAM and be
 * aligned for the type.
 */
export const parseAddress = (
  text: string,
  type: WatchType = 'u8',
): { readonly addr: number } | { readonly error: string } => {
  const clean = text
    .trim()
    .replace(/^(?:0x|\$)/i, '')
    .replace(/[_\s]/g, '');
  if (!/^[0-9a-f]{1,8}$/i.test(clean)) return { error: 'Type an address in hex, like 0x8018EDF3.' };
  const raw = Number.parseInt(clean, 16) >>> 0;
  const phys = raw < RDRAM_SIZE ? raw : raw & 0x1fffffff;
  const segment = raw >>> 29;
  if (raw >= RDRAM_SIZE && segment !== 4 && segment !== 5) {
    return { error: 'Use a KSEG0 address (0x80000000–0x807FFFFF) or a physical one.' };
  }
  if (phys >= RDRAM_SIZE) return { error: 'That is past the end of RDRAM (8 MiB).' };
  const size = typeSize(type);
  if (phys % size !== 0) return { error: `A ${type} must sit on a ${size}-byte boundary.` };
  return { addr: (0x80000000 | phys) >>> 0 };
};

export const formatAddress = (addr: number): string => '0x' + (addr >>> 0).toString(16).toUpperCase().padStart(8, '0');

const f32 = (bits: number): number => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, bits >>> 0);
  return view.getFloat32(0);
};

/** The value at `addr` as `type`, or null when RDRAM can't be read. */
export const readValue = (read32: Read32, addr: number, type: WatchType): number | null => {
  try {
    const mem = createMem(read32);
    switch (type) {
      case 'u8':
        return mem.u8(addr);
      case 's8':
        return mem.s8(addr);
      case 'u16':
        return mem.u16(addr);
      case 's16':
        return mem.s16(addr);
      case 'u32':
        return mem.u32(addr);
      case 's32':
        return mem.s32(addr);
      case 'f32':
        return f32(mem.u32(addr));
    }
  } catch (err) {
    if (err instanceof Unreadable) return null;
    throw err;
  }
};

/** The raw bits behind a value, for the hex column (f32 shows its IEEE bits). */
export const rawBits = (value: number, type: WatchType): number => {
  if (type === 'f32') {
    const view = new DataView(new ArrayBuffer(4));
    view.setFloat32(0, value);
    return view.getUint32(0);
  }
  const size = typeSize(type);
  return size === 4 ? value >>> 0 : value & (size === 1 ? 0xff : 0xffff);
};

/** A watched value as the table shows it. */
export interface FormattedValue {
  readonly dec: string;
  readonly hex: string;
}

/** A value for the watch table: decimal (floats to 6 significant digits) and hex. */
export const formatValue = (value: number | null, type: WatchType): FormattedValue => {
  if (value === null) return { dec: '—', hex: '' };
  const hex =
    '0x' +
    rawBits(value, type)
      .toString(16)
      .toUpperCase()
      .padStart(typeSize(type) * 2, '0');
  if (type === 'f32')
    return { dec: Number.isFinite(value) ? String(Number(value.toPrecision(6))) : String(value), hex };
  return { dec: String(value), hex };
};

/**
 * The word at `addr & ~3` after writing `value` as `type` into `word` (big
 * endian, like the game sees it). Only the lab's test-only RAM write uses it.
 */
export const spliceWord = (word: number, addr: number, type: WatchType, value: number): number => {
  const size = typeSize(type);
  if (size === 4) return rawBits(type === 'f32' ? value : Math.trunc(value), type) >>> 0;
  const bits = rawBits(Math.trunc(value), type);
  const shift = size === 1 ? 24 - 8 * (addr & 3) : addr & 2 ? 0 : 16;
  const mask = (size === 1 ? 0xff : 0xffff) << shift;
  return ((word & ~mask) | (bits << shift)) >>> 0;
};

/** "8018edf3:s8:players, 800dc510:s32" → watches (the ?watch= URL list). Bad entries are skipped. */
export const parseWatchList = (
  text: string,
): { readonly addr: number; readonly type: WatchType; readonly label: string }[] => {
  const out: { addr: number; type: WatchType; label: string }[] = [];
  for (const item of text.split(/[,\s]+/)) {
    if (!item) continue;
    const [a = '', t = 'u32', ...rest] = item.split(':');
    const type = isWatchType(t) ? t : 'u32';
    const parsed = parseAddress(a, type);
    if ('addr' in parsed) out.push({ addr: parsed.addr, type, label: rest.join(':') });
  }
  return out;
};

/** Frames (60 a second) as m:ss. */
export const clock = (frames: number): string => {
  const s = Math.max(0, Math.floor(frames / 60));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
