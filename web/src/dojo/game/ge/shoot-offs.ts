import type { FpsShootOff } from '../../fps-types.ts';
import type { Player } from './memory.ts';

type ShotTotals = { shots: number; hits: number };

/** Observer only. Use sight before the frame so a lethal shot still counts. */
export class ShootOffCounter {
  private previous: readonly [Player, Player] | null = null;
  private mutualSight = false;
  private lastShot: [number, number] = [-Infinity, -Infinity];
  private totals: [ShotTotals, ShotTotals] = [
    { shots: 0, hits: 0 },
    { shots: 0, hits: 0 },
  ];

  observe(tick: number, players: readonly [Player, Player], mutualSight: boolean): void {
    const prior = this.previous;
    const hadSight = this.mutualSight;
    this.previous = players;
    this.mutualSight = mutualSight;
    if (!prior || prior.some((p) => p.dead)) {
      this.lastShot = [-Infinity, -Infinity];
      return;
    }
    const slots = [0, 1] as const;
    const shots = [Math.max(0, players[0].shots - prior[0].shots), Math.max(0, players[1].shots - prior[1].shots)];
    for (const slot of slots) if (shots[slot]) this.lastShot[slot] = tick;
    if (!hadSight || this.lastShot.some((last) => tick - last > 30)) return;
    for (const slot of slots) {
      this.totals[slot].shots += shots[slot]!;
      this.totals[slot].hits += Math.max(0, players[slot].hits - prior[slot].hits);
    }
  }

  score(slot: 0 | 1): FpsShootOff {
    const own = this.totals[slot];
    const rival = this.totals[1 - slot]!;
    return {
      shotsDealt: own.shots,
      hitsDealt: own.hits,
      shotsTaken: rival.shots,
      hitsTaken: rival.hits,
    };
  }
}
