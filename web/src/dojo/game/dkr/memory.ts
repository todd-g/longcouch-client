import { Memory } from '../memory.ts';
import type { Point } from '../memory.ts';

/** US v77 only. See tools/dojo/DKR.md for the evidence and limitations. */
export const RAM = {
  racers: 0x8011aee4,
  racerCount: 0x8011aef0,
  objects: 0x8011ae58,
  objectCount: 0x8011ae5c,
  nodes: 0x8011af04,
  menu: 0x800df470,
  menuDelay: 0x800df47c,
  menuIndex: 0x800df460,
  menuStage: 0x801263e0,
  ignoreInput: 0x801263c4,
  trackMenuType: 0x801267d0,
  gridX: 0x801269c8,
  gridY: 0x801269cc,
  preview: 0x800df4c4,
  players: 0x800df4bc,
  playerIds: 0x80121150, // sPlayerID, logical player to physical controller port
  map: 0x80121164,
  countdown: 0x8011d540,
  result: 0x8011adb4,
  settings: 0x80123510,
  eepromLow: 0x8012644c,
} as const;
export function isPointer(a: number, size = 4): boolean {
  return Number.isInteger(a) && a >= 0x80000000 && a + size <= 0x80800000 && a % 4 === 0;
}
export class DkrMemory extends Memory {
  u8(a: number): number {
    return (this.u32((a & ~3) >>> 0) >>> ((3 - (a & 3)) * 8)) & 255;
  }
  s8(a: number): number {
    return (this.u8(a) << 24) >> 24;
  }
  pointer(a: number, size = 4): number | null {
    const p = this.u32(a);
    return isPointer(p, size) ? p : null;
  }
  list(address: number, countAddress: number, max: number): number[] {
    const n = this.s32(countAddress);
    if (n < 0 || n > max) throw new Error(`Invalid DKR list count ${n}`);
    if (!n) return [];
    const p = this.pointer(address, n * 4);
    if (!p) throw new Error('DKR list is not ready');
    return Array.from({ length: n }, (_, i) => this.pointer(p + i * 4)).filter((p): p is number => p !== null);
  }
  gates() {
    return {
      menu: this.s32(RAM.menu),
      delay: this.s32(RAM.menuDelay),
      index: this.s32(RAM.menuIndex),
      stage: this.s32(RAM.menuStage),
      ignore: this.s32(RAM.ignoreInput),
      trackType: this.s32(RAM.trackMenuType),
      gridX: this.s32(RAM.gridX),
      gridY: this.s32(RAM.gridY),
      preview: this.s32(RAM.preview),
      players: this.s32(RAM.players),
      map: this.s32(RAM.map),
      countdown: this.s32(RAM.countdown),
      result: this.s32(RAM.result),
    };
  }
  racers(): Racer[] {
    return this.list(RAM.racers, RAM.racerCount, 8).map((object) => {
      const racer = this.pointer(object + 0x64, 0x214);
      if (!racer) throw new Error('Invalid racer pointer');
      return {
        object,
        racer,
        ...this.point(object + 0x0c),
        velocity: this.point(object + 0x1c),
        rotation: this.s16(object),
        heading: this.s16(racer + 0x1a0),
        forwardVelocity: this.f32(racer + 0x2c),
        playerIndex: this.s16(racer),
        racerIndex: this.s8(racer + 2),
        health: this.s8(racer + 0x185),
        balloon: this.s8(racer + 0x172),
        ammo: this.s8(racer + 0x173),
        level: this.s8(racer + 0x174),
        shield: this.s8(racer + 0x189),
        shieldTime: this.s16(racer + 0x18e),
        finished: this.s8(racer + 0x1d8),
        place: this.s16(racer + 0x1ac),
        elevation: this.s8(racer + 0x212),
      };
    });
  }
  objects() {
    const balloons: Balloon[] = [],
      weapons: Weapon[] = [];
    for (const object of this.list(RAM.objects, RAM.objectCount, 2048)) {
      const behavior = this.s16(object + 0x48);
      if (![5, 17, 18].includes(behavior)) continue;
      const data = this.pointer(object + 0x64, 0x20);
      if (!data) continue;
      const point = this.point(object + 0x0c);
      if (behavior === 17)
        balloons.push({ object, ...point, type: this.s32(object + 0x78), timer: this.s16(data + 4) });
      else
        weapons.push({
          object,
          ...point,
          velocity: this.point(object + 0x1c),
          behavior,
          target: this.u32(data),
          owner: this.u32(data + 4),
          hit: this.u32(data + 8),
          id: this.u8(data + 0x18),
          status: this.u8(object + 0x7c),
        });
    }
    return { balloons, weapons };
  }
  /** Read a just-removed weapon before the allocator reuses it. No RAM writes. */
  removedCollision(previous: Weapon): Weapon | null {
    const object = previous.object;
    if (this.s16(object + 0x48) !== previous.behavior) return null;
    const data = this.pointer(object + 0x64, 0x20);
    const interaction = this.pointer(object + 0x4c, 0x18);
    if (!data || !interaction || this.u32(data + 4) !== previous.owner || this.u8(data + 0x18) !== previous.id)
      return null;
    const target = this.u32(interaction);
    const limit = previous.id === 2 ? 34 : previous.id === 0 ? (target === previous.target ? 75 : 20) : 60;
    if (this.u8(interaction + 0x13) >= limit) return null;
    return { ...previous, ...this.point(object + 0x0c), hit: target };
  }
  graph(): Graph {
    const list = this.pointer(RAM.nodes, 128 * 4);
    if (!list) throw new Error('AI nodes are not ready');
    const nodes: Node[] = [];
    for (let i = 0; i < 128; i++) {
      const object = this.pointer(list + i * 4);
      if (!object) continue;
      const entry = this.pointer(object + 0x3c, 0x10);
      if (!entry) continue;
      nodes.push({
        object,
        ...this.point(object + 0x0c),
        id: this.u8(entry + 9),
        neighbours: Array.from({ length: 4 }, (_, j) => this.u8(entry + 10 + j)).filter((n) => n !== 255),
        elevation: this.s8(entry + 14),
      });
    }
    return graph(nodes);
  }
  result() {
    return {
      final: this.s32(RAM.result) === 1,
      placements: this.racers().map(({ racerIndex, playerIndex, place, health, finished }) => ({
        racerIndex,
        playerIndex,
        place,
        health,
        finished,
      })),
    };
  }
}
export interface Racer extends Point {
  object: number;
  racer: number;
  velocity: Point;
  rotation: number;
  heading: number;
  forwardVelocity: number;
  playerIndex: number;
  racerIndex: number;
  health: number;
  balloon: number;
  ammo: number;
  level: number;
  shield: number;
  shieldTime: number;
  finished: number;
  place: number;
  elevation: number;
}
export interface Balloon extends Point {
  object: number;
  type: number;
  timer: number;
}
export interface Weapon extends Point {
  velocity?: Point;
  object: number;
  behavior: number;
  target: number;
  owner: number;
  hit: number;
  id: number;
  status: number;
}
export interface Node extends Point {
  object: number;
  id: number;
  neighbours: number[];
  elevation: number;
}
export interface Graph {
  nodes: Node[];
  edges: [number, number][];
  connected: boolean;
  missingNeighbours: number[];
  perElevation: Record<string, number>;
  coverProxy: { id: number; degree: number; elevation: number }[];
}
export function graph(nodes: Node[]): Graph {
  const ids = new Set(nodes.map((n) => n.id)),
    edges = new Map<string, [number, number]>(),
    missing = new Set<number>();
  if (ids.size !== nodes.length) throw new Error('Duplicate AI node id');
  const perElevation: Record<string, number> = {};
  for (const n of nodes) {
    perElevation[n.elevation] = (perElevation[n.elevation] ?? 0) + 1;
    for (const j of n.neighbours) {
      if (!ids.has(j)) {
        missing.add(j);
        continue;
      }
      const pair: [number, number] = n.id < j ? [n.id, j] : [j, n.id];
      edges.set(pair.join(':'), pair);
    }
  }
  const visited = new Set<number>(),
    queue = nodes.length ? [nodes[0]!.id] : [];
  while (queue.length) {
    const id = queue.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const [a, b] of edges.values()) {
      if (a === id) queue.push(b);
      if (b === id) queue.push(a);
    }
  }
  return {
    nodes,
    edges: [...edges.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
    connected: nodes.length > 0 && visited.size === nodes.length,
    missingNeighbours: [...missing],
    perElevation,
    coverProxy: nodes.map((n) => ({
      id: n.id,
      degree: [...edges.values()].filter(([a, b]) => a === n.id || b === n.id).length,
      elevation: n.elevation,
    })),
  };
}
export function nearestNode(p: Point, nodes: Node[]): number | null {
  return (
    nodes.reduce<Node | null>(
      (best, n) =>
        !best || Math.hypot(n.x - p.x, n.y - p.y, n.z - p.z) < Math.hypot(best.x - p.x, best.y - p.y, best.z - p.z)
          ? n
          : best,
      null,
    )?.id ?? null
  );
}
