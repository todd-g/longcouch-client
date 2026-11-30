import type { DkrMemory } from './memory.ts';

export function sampleBattle(mem: DkrMemory, all = mem.racers()) {
  const racers = all.map((r) => ({
    ...r,
    character: mem.s8(r.racer + 3),
    heldTarget: mem.u32(r.racer + 0x140),
    forwardBasis: mem.point(r.racer + 0x38),
    sideBasis: mem.point(r.racer + 0x50),
  }));
  return { racers, ...mem.objects() };
}
export type BattleSample = ReturnType<typeof sampleBattle>;
