import type { Point } from '../memory.ts';
import type { Graph, Racer } from './memory.ts';
import { distance, steerToward } from './navigation.ts';

export interface LedgeDrop {
  from: number;
  edge: Point;
  landing: Point & { elevation: number };
  exit: Point;
  expert?: { radius: number; width: number };
}

/** One-way departures from the Icicle Pyramid graph, available only during evasion. */
export const ICICLE_LEDGE_DROPS: readonly LedgeDrop[] = [
  {
    from: 1,
    edge: { x: 700, y: 192, z: -250 },
    landing: { x: 435, y: 5, z: -535, elevation: 0 },
    exit: { x: 637.5, y: 5, z: -485.5 },
  },
  {
    from: 12,
    edge: { x: 600, y: 384, z: -676 },
    landing: { x: 245, y: 5, z: -800, elevation: 0 },
    exit: { x: 293.5, y: 5, z: -847 },
  },
  {
    from: 4,
    edge: { x: -460, y: 192, z: -258 },
    landing: { x: -555, y: 5, z: -377, elevation: 0 },
    exit: { x: -450, y: 5, z: -430 },
    expert: { radius: 270, width: 185 },
  },
  {
    from: 4,
    edge: { x: -493, y: 192, z: 241 },
    landing: { x: -532, y: 5, z: 398, elevation: 0 },
    exit: { x: -450, y: 5, z: 430 },
    expert: { radius: 270, width: 185 },
  },
];

export function ledgeApproach(bot: Racer, graph: Graph, drop: LedgeDrop): number | undefined {
  const from = graph.nodes.find((n) => n.id === drop.from);
  if (!from || from.elevation !== bot.elevation || bot.elevation <= drop.landing.elevation) return;
  if (Math.abs(from.y - bot.y) > 36 || distance(bot, from) > (drop.expert?.radius ?? 185)) return;
  const dx = drop.exit.x - from.x;
  const dz = drop.exit.z - from.z;
  const length = Math.hypot(dx, dz);
  const lateral = Math.abs((bot.x - from.x) * dz - (bot.z - from.z) * dx) / length;
  const turn = Math.abs(steerToward(bot, drop.exit).error);
  if (lateral > (drop.expert?.width ?? 95) || turn > 1.2) return;
  return distance(bot, drop.edge) / 10 + turn * 18 + 17 + Math.max(0, 7 + bot.forwardVelocity) * 3;
}

export function onLanding(bot: Racer, drop: LedgeDrop): boolean {
  return (
    bot.elevation === drop.landing.elevation &&
    Math.abs(bot.y - drop.landing.y) < 42 &&
    distance(bot, drop.landing) < 210 &&
    Math.abs(bot.velocity.y) < 2
  );
}
