import type { Fighter, Hit } from '../../battle-types.ts';
import type { BattleSample } from './battle-sample.ts';
import type { Sample } from './probe.ts';
import type { Weapon } from './memory.ts';
import { heading, level } from './navigation.ts';
import { character } from './intent.ts';
export function weaponName(balloon: number, upgrade: number, ammo: number): string {
  if (ammo <= 0) return 'none';
  return balloon === 1
    ? upgrade > 0
      ? 'homing missile'
      : 'missile'
    : balloon === 2
      ? 'mine'
      : balloon === 3
        ? 'shield'
        : balloon === 4
          ? 'boost'
          : balloon === 5
            ? 'magnet'
            : 'none';
}
export function fighters(s: Sample, botSlots?: readonly number[]): Fighter[] {
  return s.racers.map((r) => ({
    slot: r.racerIndex,
    name: character(r.character),
    role: (botSlots ? botSlots.includes(r.racerIndex) : r.playerIndex >= 0) ? 'bot' : 'cpu',
    health: Math.max(0, r.health),
    maxHealth: 8,
    weapon: weaponName(r.balloon, r.level, r.ammo),
    ammo: r.ammo,
    shielded: r.shieldTime > 0,
    out: r.health <= 0,
    place: (r.health <= 0 || s.gates.result === 1) && r.place >= 1 && r.place <= 4 ? r.place : null,
    x: r.x,
    z: r.z,
    heading: heading(r),
    level: level(r.elevation),
  }));
}
/** Health is authoritative. Credit a shooter only with a RAM collision target; unknown stays null. */
export function detectHits(
  previous: BattleSample,
  current: BattleSample,
  frame: number,
  evidence: Weapon[] = previous.weapons,
): Hit[] {
  return current.racers.flatMap((r) => {
    const old = previous.racers.find((p) => p.object === r.object);
    if (!old || r.health >= old.health) return [];
    const weapons = evidence.filter(
      (w) =>
        w.hit === r.object &&
        !current.weapons.some((live) => live.object === w.object) &&
        Math.hypot(w.x - old.x, w.y - old.y, w.z - old.z) < 100,
    );
    const owners = new Set(weapons.map((w) => w.owner));
    const weapon = owners.size === 1 ? weapons[0] : undefined;
    const owner = current.racers.find((p) => p.object === weapon?.owner);
    return [
      {
        frame,
        by: owner?.racerIndex ?? null,
        on: r.racerIndex,
        kind: weapon ? (weapon.id === 0 ? 'homing missile' : weapon.id === 2 ? 'mine' : 'missile') : 'damage',
        healthLeft: Math.max(0, r.health),
      },
    ];
  });
}
