import type { ArenaMap, BalloonColor } from '../../battle-types.ts';

/*
 * The practice arena the battle mock fights in: a made-up pyramid of three
 * square tiers seen from above, ground ring outside, a middle ring, and a
 * small diamond on top, joined by ramps (two up from the ground, two more to
 * the top). Units are the game's sort (about 2,400 across), x right and z
 * down the screen. Balloons sit on nodes: 7 red, 4 green, 4 yellow, the way
 * Icicle Pyramid lays them out in spirit, not in place.
 */

export const PRACTICE_ARENA = 'Practice Pyramid';

export interface Node {
  id: number;
  x: number;
  z: number;
  level: number;
}

function ring(start: number, half: number, step: number, level: number): Node[] {
  // Clockwise from the top-left corner, a node every `step` along each side.
  const nodes: Node[] = [];
  const per = Math.round((half * 2) / step);
  const sides: [number, number, number, number][] = [
    [-half, -half, 1, 0],
    [half, -half, 0, 1],
    [half, half, -1, 0],
    [-half, half, 0, -1],
  ];
  for (const [x0, z0, dx, dz] of sides) {
    for (let i = 0; i < per; i++)
      nodes.push({ id: start + nodes.length, x: x0 + dx * step * i, z: z0 + dz * step * i, level });
  }
  return nodes;
}

const ringLinks = (nodes: readonly Node[]): [number, number][] =>
  nodes.map((n, i) => [n.id, nodes[(i + 1) % nodes.length]!.id]);

const ground = ring(0, 1100, 550, 0); // 16 nodes, ids 0..15
const middle = ring(16, 650, 650, 1); // 8 nodes, ids 16..23
const top: Node[] = [
  { id: 24, x: 0, z: -260, level: 2 },
  { id: 25, x: 260, z: 0, level: 2 },
  { id: 26, x: 0, z: 260, level: 2 },
  { id: 27, x: -260, z: 0, level: 2 },
  { id: 28, x: 0, z: 0, level: 2 },
];

const at = (x: number, z: number, level: number): number => {
  const node = [...ground, ...middle, ...top].find((n) => n.x === x && n.z === z && n.level === level);
  if (!node) throw new Error(`no node at ${x},${z} on ${level}`);
  return node.id;
};

export function createPracticeArena(): ArenaMap {
  const nodes = [...ground, ...middle, ...top];
  const links: [number, number][] = [
    ...ringLinks(ground),
    ...ringLinks(middle),
    ...ringLinks(top.slice(0, 4)),
    ...top.slice(0, 4).map((n): [number, number] => [n.id, 28]),
    // Ramps: ground to middle on the north and south faces, middle to top on east and west.
    [at(0, -1100, 0), at(0, -650, 1)],
    [at(0, 1100, 0), at(0, 650, 1)],
    [at(650, 0, 1), at(260, 0, 2)],
    [at(-650, 0, 1), at(-260, 0, 2)],
  ];
  return { arena: PRACTICE_ARENA, nodes: nodes.map((n) => ({ ...n })), links };
}

export interface BalloonSpot {
  id: number;
  color: BalloonColor;
  node: number;
}

/** Where the balloons sit, by node. */
export function practiceBalloons(): BalloonSpot[] {
  const spots: [BalloonColor, number][] = [
    ['red', at(-1100, -1100, 0)],
    ['red', at(1100, -1100, 0)],
    ['red', at(1100, 1100, 0)],
    ['red', at(-1100, 1100, 0)],
    ['red', at(650, -650, 1)],
    ['red', at(-650, 650, 1)],
    ['red', 28],
    ['green', at(1100, 0, 0)],
    ['green', at(-1100, 0, 0)],
    ['green', at(-650, -650, 1)],
    ['green', at(650, 650, 1)],
    ['yellow', at(550, -1100, 0)],
    ['yellow', at(-550, 1100, 0)],
    ['yellow', at(1100, 550, 0)],
    ['yellow', at(-1100, -550, 0)],
  ];
  return spots.map(([color, node], id) => ({ id, color, node }));
}

/** Where the four karts start: on the ground ring, a quarter in from each corner. */
export const SPAWNS: readonly { node: number; heading: number }[] = [
  { node: at(-1100, 550, 0), heading: 0 },
  { node: at(1100, -550, 0), heading: Math.PI },
  { node: at(-550, -1100, 0), heading: Math.PI / 2 },
  { node: at(550, 1100, 0), heading: -Math.PI / 2 },
];

// ── Routes ────────────────────────────────────────────────────────────────

/** Neighbours with the straight-line length of each link. */
export function adjacency(arena: ArenaMap): Map<number, { to: number; length: number }[]> {
  const byId = new Map(arena.nodes.map((n) => [n.id, n]));
  const adj = new Map<number, { to: number; length: number }[]>();
  for (const n of arena.nodes) adj.set(n.id, []);
  for (const [a, b] of arena.links) {
    const na = byId.get(a);
    const nb = byId.get(b);
    if (!na || !nb) continue;
    const length = Math.hypot(na.x - nb.x, na.z - nb.z);
    adj.get(a)?.push({ to: b, length });
    adj.get(b)?.push({ to: a, length });
  }
  return adj;
}

/**
 * The shortest way along the links from one node to another, as the node ids
 * after `from` up to and including `to`. Empty when they're the same node or
 * there's no way.
 */
export function shortestPath(
  adj: ReadonlyMap<number, readonly { to: number; length: number }[]>,
  from: number,
  to: number,
): number[] {
  if (from === to || !adj.has(from) || !adj.has(to)) return [];
  const dist = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, number>();
  const open = new Set<number>([from]);
  while (open.size) {
    let best = -1;
    let bestD = Infinity;
    for (const id of open) {
      const d = dist.get(id) ?? Infinity;
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    open.delete(best);
    if (best === to) break;
    for (const { to: next, length } of adj.get(best) ?? []) {
      const d = bestD + length;
      if (d < (dist.get(next) ?? Infinity)) {
        dist.set(next, d);
        prev.set(next, best);
        open.add(next);
      }
    }
  }
  if (!prev.has(to)) return [];
  const path: number[] = [];
  for (let at = to; at !== from; at = prev.get(at)!) path.unshift(at);
  return path;
}

/** The nearest node to a point, on its level when that level has any. */
export function nearestNode(arena: ArenaMap, x: number, z: number, level: number): number {
  let best = arena.nodes[0]?.id ?? 0;
  let bestD = Infinity;
  const onLevel = arena.nodes.some((n) => n.level === level);
  for (const n of arena.nodes) {
    if (onLevel && n.level !== level) continue;
    const d = Math.hypot(n.x - x, n.z - z);
    if (d < bestD) {
      bestD = d;
      best = n.id;
    }
  }
  return best;
}
