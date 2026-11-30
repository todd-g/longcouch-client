import type { Level } from '../../../couchbots/levels.ts';
import type { Point } from '../memory.ts';
import { character } from './intent.ts';
import { RAM, type DkrMemory, type Racer } from './memory.ts';
import { DKR_BOT_VERSION } from './version.ts';

interface BotStart {
  level: Level;
  character: string;
  /** Physical controller port, numbered 1 through 4. */
  port: number;
  spawn: Point;
}

export interface DkrRound {
  version: number;
  round: number;
  bots: readonly BotStart[];
}

export interface DkrBattleResult extends DkrRound {
  bots: readonly (BotStart & { place: number; health: number })[];
}

const physicalPort = (mem: DkrMemory, racer: Racer) => mem.u8(RAM.playerIds + racer.playerIndex) + 1;

export function recordDkrRound(
  mem: DkrMemory,
  seats: readonly { racer: Racer; level: Level }[],
  round: number,
): DkrRound {
  return {
    version: DKR_BOT_VERSION,
    round,
    bots: seats.map(({ racer, level }) => ({
      level,
      character: character(mem.s8(racer.racer + 3)),
      port: physicalPort(mem, racer),
      spawn: { x: racer.x, y: racer.y, z: racer.z },
    })),
  };
}

export function recordDkrResult(mem: DkrMemory, round: DkrRound, racers = mem.racers()): DkrBattleResult {
  return {
    ...round,
    bots: round.bots.map((bot) => {
      const racer = racers.find((r) => r.playerIndex >= 0 && physicalPort(mem, r) === bot.port);
      if (!racer || racer.place < 1 || racer.place > 4) throw Error(`Missing final DKR place on port ${bot.port}.`);
      return { ...bot, place: racer.place, health: Math.max(0, racer.health) };
    }),
  };
}
