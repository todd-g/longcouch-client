import type { DkrRun } from './bootstrap.ts';
import { neutral } from './bootstrap.ts';
import type { PadFrame } from '../../types.ts';
import type { Balloon, Racer } from './memory.ts';
import { targeting } from './targeting.ts';
import { sampleBattle } from './battle-sample.ts';
export { sampleBattle } from './battle-sample.ts';
export type { BattleSample } from './battle-sample.ts';

/** Input-only experiments. All checkpoints are core save states kept in memory. */
export function sample(run: DkrRun) {
  const battle = sampleBattle(run.mem);
  return {
    frame: run.frame,
    coreFrame: run.gm.Module._get_current_frame_count(),
    rng: run.mem.u32(0x800dd434),
    gates: run.mem.gates(),
    ...battle,
    interactions: battle.balloons.map((b) => {
      const p = run.mem.pointer(b.object + 0x4c, 0x18);
      return { object: b.object, nearest: p ? run.mem.u32(p) : null, distance: p ? run.mem.u8(p + 0x13) : null };
    }),
  };
}

export type Sample = ReturnType<typeof sample>;
export function pad(held: ('A' | 'B' | 'Z' | 'R')[] = [], stickX = 0, stickY = 0): PadFrame {
  return { ...neutral(), held: Object.fromEntries(held.map((b) => [b, 'script'])), stickX, stickY };
}
/** Stop at an observed frame boundary; bounded in frames and wall time. */
export async function advance(
  run: DkrRun,
  frames: number,
  input = neutral(),
  until?: (s: Sample) => boolean,
): Promise<Sample[]> {
  return new Promise((resolve, reject) => {
    const samples: Sample[] = [];
    const timer = setTimeout(
      () => {
        run.pause();
        run.onFrame = undefined;
        reject(new Error('Experiment frame deadline'));
      },
      Math.max(10000, frames * 50),
    );
    run.pad = input;
    run.onFrame = () => {
      try {
        const s = sample(run);
        samples.push(s);
        if (samples.length >= frames || until?.(s)) {
          run.pause();
          run.onFrame = undefined;
          clearTimeout(timer);
          resolve(samples);
        }
      } catch (error) {
        run.pause();
        run.onFrame = undefined;
        clearTimeout(timer);
        reject(error);
      }
    };
    run.resume();
  });
}
export const human = (s: Sample): Racer => s.racers.find((r) => r.playerIndex === 0)!;
export const distance = (r: Racer, b: Balloon): number => Math.hypot(r.x - b.x, r.y - b.y, r.z - b.z);

export async function slowRed(run: DkrRun) {
  run.restart();
  const countdown = await advance(run, 500, neutral(), (s) => s.gates.countdown === 0);
  const approach = await advance(run, 200, pad(['A']), (s) => human(s).x < 650);
  const brake = await advance(run, 160, pad(['B']), (s) => human(s).ammo > 0);
  const last = brake.at(-1)!;
  if (human(last).balloon !== 1 || human(last).ammo !== 1 || human(last).level !== 0)
    throw new Error('Slow first red pickup failed');
  return {
    samples: [...countdown, ...approach, ...brake],
    balloon: last.balloons.find((b) => b.type === 1 && distance(human(last), b) < 50)!,
  };
}
export async function fireTrial(run: DkrRun, label: string) {
  const before = sample(run);
  const press = await advance(run, 16, pad(['B', 'Z']));
  const release = await advance(run, 30, pad(['B']));
  const flight = await advance(run, 120, pad(['B']));
  const samples = [...press, ...release, ...flight];
  const owner = human(before).object;
  const first = samples.find((s) => s.weapons.some((w) => w.owner === owner));
  const shot = first?.weapons.find((w) => w.owner === owner);
  const shooter = first?.racers.find((r) => r.object === owner);
  return {
    label,
    before,
    press,
    release,
    flight,
    firstWeapon: shot ?? null,
    targeting: shooter && first ? targeting(shooter, first.racers) : null,
    launchedAt: first?.frame ?? null,
  };
}

/** Essential live check: collect one red through inputs, then hold and release Z. */
export async function verifyPickupAndFire(run: DkrRun) {
  const pickup = await slowRed(run);
  const stop = await advance(run, 60, pad(['B']));
  const shot = await fireTrial(run, 'one red: straight missile');
  run.restart();
  return { pickup, stop, shot };
}

export function readSnapshot(run: DkrRun) {
  return { ...sample(run), graph: run.mem.graph(), result: run.mem.result() };
}
export interface CarInput {
  gas?: boolean;
  brake?: boolean;
  fire?: boolean;
  handbrake?: boolean;
  steer?: number;
  stickY?: number;
}
/** Latch input for physical controller port 1 (core port index 0). Call resume once to play. */
export function injectPad(run: DkrRun, input: CarInput): void {
  const clamp = (value = 0) => {
    if (!Number.isFinite(value)) throw new Error('Invalid car axis');
    return Math.max(-1, Math.min(1, value));
  };
  const held: ('A' | 'B' | 'Z' | 'R')[] = [];
  if (input.gas) held.push('A');
  if (input.brake) held.push('B');
  if (input.fire) held.push('Z');
  if (input.handbrake) held.push('R');
  run.pad = pad(held, clamp(input.steer), clamp(input.stickY));
}
