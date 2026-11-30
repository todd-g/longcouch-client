import { Memory } from '../memory.ts';
import { DEFAULT_ORDER, charactersFor } from './characters.ts';
import type { CharacterOrder } from './characters.ts';
import { nextTempleSpawn } from './openings.ts';
import type { Point } from '../memory.ts';
export const RAM = {
  players: 0x80079ee0,
  data: 0x80079ef0,
  menu: 0x8002a8c0,
  stage: 0x80048364,
  locked: 0x80048370,
  frameTicks: 0x80048378,
  clock: 0x80048394,
  tick: 0x80048380,
  over: 0x8008c704,
  props: 0x80069c38,
  stan: 0x80040f58,
  first: 0x80040f5c,
  last: 0x80040f60,
} as const;
export interface Player extends Point {
  slot: number;
  character: number;
  handicap: number;
  controlStyle: number;
  /** Voluntary stance as requested by style 1.1: squat 0, half 1, standing 2. */
  crouch?: number;
  pointer: number;
  prop: number;
  tile: number;
  eye: Point;
  yaw: number;
  pitch: number;
  /** Horizontal velocity in world units per game tick, from the game's collision positions. */
  velocity: Pick<Point, 'x' | 'z'>;
  health: number;
  armour: number;
  dead: boolean;
  weapon: number;
  ownedWeapons: number[];
  weaponState?: number;
  weaponAnimation?: number;
  loaded: number;
  reserve: number;
  autoaim: number;
  sight: number;
  shots: number;
  hits: number;
}
export interface Prop extends Point {
  tile?: number;
  id: number;
  type: number;
  object: number;
  def: number;
  item: number;
  timer: number;
  hidden: boolean;
  owner: number | null;
}
export function scoreMatrix(matrix: number[][]) {
  return matrix.map((row, i) => ({
    kills: row.reduce((a, n, j) => a + (j === i ? 0 : n), 0),
    suicides: row[i] ?? 0,
    deaths: matrix.reduce((a, r) => a + (r[i] ?? 0), 0),
    score: row.reduce((a, n, j) => a + (j === i ? -n : n), 0),
  }));
}
/** bondview.h: inventory at player+0x11E0; 0x14-byte circular InvItem nodes. Own-state input only. */
export function readInventory(m: Pick<GeMemory, 'ptr' | 's32'>, player: number): number[] {
  const first = m.ptr(player + 0x11e0, 0x14),
    seen = new Set<number>(),
    weapons = new Set<number>();
  let item = first;
  while (item && !seen.has(item) && seen.size < 128) {
    seen.add(item);
    const type = m.s32(item);
    if (type === 1 || type === 3) weapons.add(m.s32(item + 4));
    if (type === 3) weapons.add(m.s32(item + 8));
    item = m.ptr(item + 0xc, 0x14);
  }
  return [...weapons].filter((w) => w >= 1 && w <= 32);
}
export class GeMemory extends Memory {
  /** The Unfair profile is the only caller. Native gun and collision code still runs. */
  snapView(player: Player, aim: Pick<Player, 'yaw' | 'pitch'>): void {
    if (player.dead || !player.pointer) return;
    this.setF32(player.pointer + 0x148, aim.yaw);
    this.setF32(player.pointer + 0x158, aim.pitch);
  }
  respawnPad(player: Player, players: readonly Player[]): Point {
    return nextTempleSpawn(Math.max(0, this.s32(player.pointer + 0x29e0)), player.slot, players);
  }
  u8(a: number): number {
    return (this.u32((a & ~3) >>> 0) >>> ((3 - (a & 3)) * 8)) & 255;
  }
  ptr(a: number, size = 4): number {
    const p = this.u32(a);
    return p >= 0x80000000 && p + size < 0x80800000 && !(p & 3) ? p : 0;
  }
  gates() {
    return {
      menu: this.s32(RAM.menu),
      stage: this.s32(RAM.stage),
      locked: this.s32(RAM.locked),
      tick: this.s32(RAM.tick),
      clock: this.s32(RAM.clock),
      over: this.s32(RAM.over),
      x: this.f32(0x8002a908),
      y: this.f32(0x8002a90c),
      count: this.s32(0x8002b520),
      map: this.s32(0x8002b534),
      length: this.s32(0x8002b538),
      aim: this.s32(0x8002b53c),
      scenario: this.s32(0x8002b540),
      weapons: this.s32(0x80049160),
      charactersAvailable: this.s32(0x8002b194),
      characters: Array.from({ length: 4 }, (_, i) => this.s32(0x8002b524 + i * 4)),
    };
  }
  players(count = 2): Player[] {
    const ticks = this.f32(RAM.frameTicks);
    return Array.from({ length: count }, (_, i) => i).flatMap((slot) => {
      const p = this.ptr(RAM.players + slot * 4, 0x29e4);
      if (!p) return [];
      const prop = this.ptr(p + 0xa8, 0x34);
      if (!prop) return [];
      const d = RAM.data + slot * 0x70;
      const selectedCharacter = this.s32(0x8002b524 + slot * 4);
      const position = this.point(prop + 8),
        previousPosition = this.point(p + 0x408), // bondprevpos, saved before collision movement
        dead = this.s32(p + 0xd8) !== 0,
        weapon = this.s32(p + 0x870),
        moving = !dead && ticks > 0;
      return [
        {
          slot,
          character: selectedCharacter < 0 ? slot : selectedCharacter,
          handicap: this.s32(0x800697a8 + slot * 4),
          controlStyle: this.s32(0x800697b8 + slot * 4),
          crouch: this.s32(p + 0x9c),
          pointer: p,
          prop,
          ...position,
          tile: this.u32(prop + 0x14),
          eye: this.point(p + 0x4b4),
          yaw: this.f32(p + 0x148),
          pitch: this.f32(p + 0x158),
          health: this.f32(p + 0xdc),
          armour: this.f32(p + 0xe0),
          velocity: {
            x: moving ? (position.x - previousPosition.x) / ticks : 0,
            z: moving ? (position.z - previousPosition.z) / ticks : 0,
          },
          dead,
          weapon,
          ownedWeapons: readInventory(this, p),
          weaponState: this.s32(p + 0x894),
          weaponAnimation: this.s32(p + 0x898),
          // Temple Automatics (silenced PP7, DD44, Klobb, D5K) all use ammo pool 1 (9mm).
          loaded: weapon > 1 ? this.s32(p + 0x89c) : 0,
          reserve: weapon > 1 ? this.s32(p + 0x1134) : 0,
          autoaim: this.u8(d + 0x6a),
          sight: this.u8(d + 0x6b),
          shots: this.s32(d),
          hits: this.s32(d + 4) + this.s32(d + 8) + this.s32(d + 12),
        },
      ];
    });
  }
  matrix(count = 2): number[][] {
    return Array.from({ length: count }, (_, i) =>
      Array.from({ length: count }, (_, j) => this.s32(RAM.data + i * 0x70 + 0x24 + j * 4)),
    );
  }
  props(): Prop[] {
    const out: Prop[] = [];
    for (let i = 0; i < 600; i++) {
      const p = RAM.props + i * 0x34,
        type = this.u8(p);
      if (![1, 2, 4].includes(type)) continue;
      const object = this.ptr(p + 4, 0x84);
      if (!object) continue;
      const def = this.u8(object + 3),
        flags = this.u32(object + 0x64);
      out.push({
        id: p,
        tile: this.u32(p + 0x14),
        type,
        object,
        def,
        item: def === 8 ? this.u8(object + 0x80) : 0,
        ...this.point(p + 8),
        timer: this.s16(p + 2),
        hidden: this.s16(p + 2) > 0,
        owner: flags & 0x80 ? (flags & 0x60000) >>> 17 : null,
      });
    }
    return out;
  }
  /** explosion.h: active explosion props point to Explosion, not ObjectRecord. Observer only. */
  explosions(count = 2): (Point & { id: number; age: number; owner: number | null })[] {
    const out = [];
    for (let i = 0; i < 600; i++) {
      const p = RAM.props + i * 0x34;
      if (this.u8(p) !== 7) continue;
      const explosion = this.ptr(p + 4, 0x3d0);
      if (!explosion) continue;
      const owner = this.u8(explosion + 0x3ce);
      out.push({ id: p, age: this.s16(explosion + 0x3c8), owner: owner < count ? owner : null, ...this.point(p + 8) });
    }
    return out;
  }
  settingsValid(order: CharacterOrder = DEFAULT_ORDER): boolean {
    const characters = charactersFor(order);
    const g = this.gates(),
      ps = this.players(characters.length);
    return (
      g.stage === 38 &&
      g.menu === 11 &&
      g.count === characters.length &&
      g.map === 1 &&
      g.length === 2 &&
      g.aim === 1 &&
      g.scenario === 0 &&
      g.weapons === 3 &&
      ps.length === characters.length &&
      ps.every((p) => p.autoaim === 0 && p.sight === 1) &&
      characters.every(
        (id, i) =>
          this.s32(0x800697a8 + i * 4) === 5 &&
          this.s32(0x800697b8 + i * 4) === 0 &&
          this.s32(0x8002b524 + i * 4) === id,
      )
    );
  }
}
