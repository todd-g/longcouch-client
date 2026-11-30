import type { PadFrame } from '../../types.ts';
import type { Point } from '../memory.ts';
import type { GeMemory, Player, Prop } from './memory.ts';
import { GEAR_DUELIST } from './modes.ts';
import { decodeMesh } from './navigation.ts';
import { Perception, Sight } from './perception.ts';
import { PilotDriver } from './pilot.ts';
import { SKILL_PROFILES, skillLevel, type SkillLevel } from './reflexes.ts';

/** Share the Temple geometry and original pickup positions across all seats. */
export function readGeArena(memory: GeMemory, seats: number) {
  const mesh = decodeMesh(memory);
  const props = memory.props();
  mesh.doors = props.flatMap(({ type, x, y, z }) => (type === 2 ? [{ x, y, z }] : []));
  return { mesh, sight: new Sight(memory, mesh, seats), props };
}

export interface GeBotFrame {
  arena: ReturnType<typeof readGeArena>;
  players: readonly Player[];
  props: Prop[];
  tick: number;
  frame: number;
  respawnPad?(player: Player, players: readonly Player[]): Point;
}

export interface GeBotOptions {
  /** Zero-based controller port. */
  slot: number;
  level: SkillLevel;
  seed?: number;
}

export function createGeBot({ slot, level, seed = 0 }: GeBotOptions) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw Error('Invalid GoldenEye controller port');
  if (!skillLevel(level)) throw Error('Unknown GoldenEye skill level');
  const profile = SKILL_PROFILES[level];
  const driver = new PilotDriver((seed + Math.imul(slot + 1, 0x9e3779b1)) >>> 0, profile);
  let view: Perception | undefined;
  let lastPickupTick = -Infinity;
  let aimOverride: Pick<Player, 'yaw' | 'pitch'> | null = null;
  return {
    slot,
    get aimOverride() {
      return aimOverride;
    },
    step({ arena, players, props, tick, frame, respawnPad }: GeBotFrame): PadFrame {
      aimOverride = null;
      const player = players.find((p) => p.slot === slot);
      if (!player) return { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
      view ??= new Perception(arena.sight, arena.props, profile);
      if (profile.predictRespawn && respawnPad)
        view.predictedSpawns = players.flatMap((p) =>
          p.slot !== slot && p.dead ? [{ slot: p.slot, pad: respawnPad(p, players) }] : [],
        );
      const observePickups = tick - lastPickupTick >= 4;
      view.update(
        player,
        players,
        props,
        tick,
        observePickups,
        profile.raid ? { preferredSlot: undefined } : undefined,
      );
      if (observePickups) lastPickupTick = tick;
      const pad = driver.drive(player, view, arena.mesh, tick, frame, GEAR_DUELIST);
      if (profile.instantAim) aimOverride = driver.snap;
      return pad;
    },
  };
}
