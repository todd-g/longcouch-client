import type { Level } from '../../../couchbots/levels.ts';
import type { CourtPoint } from './trajectory.ts';

export type TennisShot = 'topspin' | 'slice' | 'lob' | 'drop' | 'smash';

export const TENNIS_LEVELS = {
  easy: {
    pace: 0.77,
    reaction: 12,
    chargeEvery: 6,
    chargeLead: 10,
    approach: false,
    aim: 0,
    misread: { every: 4, width: 190 },
  },
  medium: {
    pace: 0.87,
    reaction: 7,
    chargeEvery: 2,
    chargeLead: 14,
    approach: false,
    aim: 0.44,
    misread: { every: 8, width: 175 },
  },
  hard: {
    pace: 0.98,
    reaction: 3,
    chargeEvery: 1,
    chargeLead: 19,
    approach: true,
    aim: 0.76,
    misread: { every: 12, width: 165 },
  },
  unfair: { pace: 1, reaction: 0, chargeEvery: 1, chargeLead: 21, approach: true, aim: 0.96, misread: null },
} as const satisfies Record<
  Level,
  {
    pace: number;
    reaction: number;
    chargeEvery: number;
    chargeLead: number;
    approach: boolean;
    aim: number;
    misread: { every: number; width: number } | null;
  }
>;

export function chooseShot(
  level: Level,
  self: CourtPoint,
  opponent: CourtPoint,
  shotNumber: number,
  canSmash: boolean,
): TennisShot {
  if (level === 'unfair' && canSmash) return 'smash';
  if (Math.abs(opponent.z) < 275) return 'lob';
  // A drop from inside the baseline can catch a deep opponent. Mix it with
  // topspin so it does not replace every backcourt exchange.
  if (TENNIS_LEVELS[level].approach && Math.abs(opponent.z) >= 685 && Math.abs(self.z) < 565 && shotNumber % 3 === 0)
    return 'drop';
  return shotNumber % 5 === 4 ? 'slice' : 'topspin';
}

export function aimShot(level: Level, opponent: CourtPoint, shotNumber: number, opponentDrift = 0): number {
  const towardOpenSide = Math.abs(opponent.x) < 30 ? (shotNumber % 2 === 0 ? 1 : -1) : -Math.sign(opponent.x);
  const wrongFoot = level === 'unfair' && Math.abs(opponentDrift) > 25 && shotNumber % 3 === 2;
  return (wrongFoot ? -Math.sign(opponentDrift) : towardOpenSide) * TENNIS_LEVELS[level].aim;
}
