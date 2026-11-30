/** USA ROM only (SHA-1 579c48e211ae952530ffc8738709f078d5dd215e).
 * Symbol provenance and live checks are recorded in tools/dojo/README.md. */
export const RAM = {
  players: 0x800f6990,
  playerStride: 0xdd8,
  gameState: 0x800dc50c,
  raceState: 0x800dc510,
  courseTimer: 0x800dc598,
  menu: 0x800e86a0,
  course: 0x800dc5a0,
  laps: 0x80164390,
  nearest: 0x80164438,
  paths: 0x80164550,
  pathCounts: 0x801645c8,
  finishTimes: 0x8015f898,
} as const;
export interface CoreMemory {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF32: Float32Array;
  _kn_get_rdram_ptr(): number;
}
export interface Point {
  x: number;
  y: number;
  z: number;
}
export class Memory {
  readonly core: CoreMemory;
  constructor(core: CoreMemory) {
    this.core = core;
  }
  private offset(address: number): number {
    if (address < 0x80000000 || address >= 0x80800000) throw new Error('Invalid RDRAM address');
    return this.core._kn_get_rdram_ptr() + (address - 0x80000000);
  }
  u32(a: number): number {
    return this.core.HEAPU32[this.offset(a) >>> 2]!;
  }
  s32(a: number): number {
    return this.u32(a) | 0;
  }
  // Mupen stores big-endian N64 words in native little-endian WASM words.
  u16(a: number): number {
    return (this.u32((a & ~3) >>> 0) >>> (a & 2 ? 0 : 16)) & 65535;
  }
  s16(a: number): number {
    return (this.u16(a) << 16) >> 16;
  }
  f32(a: number): number {
    return this.core.HEAPF32[this.offset(a) >>> 2]!;
  }
  protected setF32(a: number, value: number): void {
    this.core.HEAPF32[this.offset(a) >>> 2] = value;
  }
  point(a: number): Point {
    return { x: this.f32(a), y: this.f32(a + 4), z: this.f32(a + 8) };
  }
  path(): Point[] {
    const p = this.u32(RAM.paths);
    const n = this.u16(RAM.pathCounts);
    if (p < 0x80000000 || p + n * 8 >= 0x80800000 || n < 50 || n > 5000) throw new Error('Track path is not ready');
    return Array.from({ length: n }, (_, i) => ({
      x: this.s16(p + i * 8),
      y: this.s16(p + i * 8 + 2),
      z: this.s16(p + i * 8 + 4),
    }));
  }
}
export interface Kart extends Point {
  heading: number;
  speed: number;
  rank: number;
  lap: number;
  item: number;
  surface: number;
  wrongWay: boolean;
  type: number;
}
export function readKart(m: Memory, i = 0): Kart {
  const p = RAM.players + RAM.playerStride * i;
  return {
    ...m.point(p + 0x14),
    heading: Math.atan2(
      Math.sin((m.s16(p + 0x2e) * Math.PI) / 32768 + Math.PI),
      Math.cos((m.s16(p + 0x2e) * Math.PI) / 32768 + Math.PI),
    ),
    speed: m.f32(p + 0x94) * 12,
    rank: m.s16(p + 4) + 1,
    lap: m.s32(RAM.laps + i * 4),
    item: m.s16(p + 0x10),
    surface: m.u16(p + 0xf8),
    wrongWay: !!(m.u32(p + 0xbc) & 0x400000),
    type: m.u16(p),
  };
}
