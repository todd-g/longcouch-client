import type { Mem } from '../../../results/memory.ts';
import { TENNIS_RAM, type TennisSlot } from './memory.ts';

export const TENNIS_POINT_OUTCOMES = ['winner', 'out', 'net', 'ace', 'double-fault', 'miss', 'unknown'] as const;
export type TennisPointOutcome = (typeof TENNIS_POINT_OUTCOMES)[number];

type PointMemory = Pick<Mem, 'u8' | 'u16' | 'u32'>;

/** The native match-results counters for untouched service returns and smashes. */
export function tennisWinners(mem: PointMemory, slot: TennisSlot): number {
  return mem.u16(0x80153464 + 2 * slot) + mem.u16(0x8015346c + 2 * slot);
}

/** Read at the score transition. The next serve clears the ball's collision state. */
export function tennisPointOutcome(mem: PointMemory, winner: TennisSlot, winnersBefore: number): TennisPointOutcome {
  const hitter = mem.u8(TENNIS_RAM.lastHitter);
  const stage = mem.u8(TENNIS_RAM.ballStage);
  const flags = mem.u32(0x8015b18c);
  const bouncedOnOwnSide = (flags & 0x10) !== 0;

  // The scoring routine changes the stage to 2 for a serve's bounce. It
  // awards a double fault on the second fault, even before the stats update.
  if (stage === 2) {
    if (winner !== hitter && mem.u8(0x80153444) === 2) return 'double-fault';
    if (winner === hitter && (flags === 0 || flags === 0x20)) return 'ace';
  }

  // The scoring branch writes 0x08 for a court boundary and 0x10 for
  // the hitter's half. The flight code latches contact with the net.
  if (winner !== hitter && flags & 0x18) {
    return bouncedOnOwnSide && mem.u8(0x8015b16e) === 1 ? 'net' : 'out';
  }

  if (stage === 0 && winner === hitter) {
    if (tennisWinners(mem, winner) > winnersBefore) return 'winner';
    if (flags === 0x20 || (flags === 0 && mem.u32(TENNIS_RAM.bounceCount) >= 2)) return 'miss';
  }
  return 'unknown';
}
