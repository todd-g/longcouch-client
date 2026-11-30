/** Temple multiplayer openings: which start pad each port begins on.
 *
 * n64decomp/007 c4356466: Ump_setupdishZ lists five INTROTYPE_SPAWN pads (1, 3, 4,
 * 9, 15). player.c seeds every player's `field_29E0` from one RNG byte r (P1 = r,
 * P2 = r + 1), and bondview.c:bondviewGetRandomSpawnPadIndex increments it before
 * taking `% startpadcount`, skipping pads within 1000 units of another player.
 * So P1 starts on pad (r + 1) % 5 and P2 on the next one: five openings, a cycle.
 * Across all five, each pad is used once by each port. Crossed with both
 * character orders, ten openings put every character on every pad from every port.
 *
 * r depends on how many times the game's RNG ran before the stage loaded, so the
 * menu route picks an opening by waiting a different number of frames before the
 * final START (input timing only; no RAM writes). */
import type { Point } from '../memory.ts';
import { CHARACTER_ORDERS } from './characters.ts';
import type { CharacterOrder } from './characters.ts';
/** bg.c: Temple's setup units × 1 / 0.47142857 = world units. */
const SCALE = 1 / 0.47142857;
const pad = (start: number, padIndex: number, x: number, z: number, name: string, y = 0) => ({
  start,
  pad: padIndex,
  x: x * SCALE,
  z: z * SCALE,
  y,
  name,
});
export const TEMPLE_STARTS = [
  pad(0, 1, -1246, -128, 'west pistol room'),
  pad(1, 3, -1032, -1321, 'northwest DD44 room'),
  pad(2, 4, 805, -1032, 'northeast Klobb room'),
  pad(3, 9, 1621, -654, 'east D5K stairs', -312),
  pad(4, 15, -89, 398, 'upper central gallery', 468.79),
] as const;
export const START_COUNT = TEMPLE_STARTS.length;

/** Predict the native spawn choice using its counter and current occupancy. */
export function nextTempleSpawn(counter: number, slot: number, players: readonly (Point & { slot: number })[]) {
  let choice = TEMPLE_STARTS[counter % START_COUNT]!;
  for (let step = 1; step <= START_COUNT; step++) {
    choice = TEMPLE_STARTS[(counter + step) % START_COUNT]!;
    if (players.every((p) => p.slot === slot || Math.hypot(p.x - choice.x, p.z - choice.z) >= 1000)) break;
  }
  return choice;
}
export interface Opening {
  order: CharacterOrder;
  /** P1's start pad (0–4); P2 normally starts on the next one. */
  start: number;
}
export const openingKey = (o: Opening) => `${o.order}-start${o.start}`;
export const sameOpening = (a: Opening, b: Opening) => a.order === b.order && a.start === b.start;
export function parseOpening(key: string): Opening {
  const m = /^(dave-shaun|shaun-dave|temple-duel|temple-trio|temple-ffa)-start([0-4])$/.exec(key);
  if (!m) throw Error('Unknown GoldenEye opening');
  // SAFETY: the pattern admits only the supported character orders.
  return { order: m[1] as CharacterOrder, start: Number(m[2]) };
}
/** Round-robin order: each start pad with both character orders back to back, so
 * any two consecutive rounds swap characters on the same pads, and every ten rounds
 * cover each character on each pad from each port exactly once. */
export const OPENINGS: readonly Opening[] = TEMPLE_STARTS.flatMap(({ start }) =>
  CHARACTER_ORDERS.map((order) => ({ order, start })),
);
export const DEFAULT_OPENING: Opening = OPENINGS[0]!;
export const FFA_OPENINGS: readonly Opening[] = TEMPLE_STARTS.map(({ start }) => ({ order: 'temple-ffa', start }));
const TRIO_OPENINGS: readonly Opening[] = TEMPLE_STARTS.map(({ start }) => ({ order: 'temple-trio', start }));
export const openingsFor = (seats: number) => (seats === 4 ? FFA_OPENINGS : seats === 3 ? TRIO_OPENINGS : OPENINGS);
export const openingAt = (n: number, seats = 2): Opening => {
  const openings = openingsFor(seats);
  return openings[((n % openings.length) + openings.length) % openings.length]!;
};
/** The start pad a player stands on, by horizontal distance; -1 when none is close.
 * Only used on the first frame of a match (and by the observer), never by a pilot. */
export function startIndexAt(p: Pick<Point, 'x' | 'z'>): number {
  let best = -1,
    bestD = 150;
  for (const s of TEMPLE_STARTS) {
    const d = Math.hypot(p.x - s.x, p.z - s.z);
    if (d < bestD) {
      best = s.start;
      bestD = d;
    }
  }
  return best;
}
export const startName = (start: number) => TEMPLE_STARTS[start]?.name ?? 'unknown start';
