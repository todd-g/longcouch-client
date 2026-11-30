import type { Point } from '../memory.ts';
import type { Player, Prop } from './memory.ts';
import { floorAt } from './navigation.ts';
import type { Mesh } from './navigation.ts';
interface ControlPickup extends Point {
  id: number;
}
/** Observer-only scoring against actual respawns. None of this state is passed to a pilot. */
export class PickupArrivalCounter {
  readonly controls: readonly ControlPickup[];
  arrivals = 0;
  timed = 0;
  private ready = new Map<number, boolean>();
  private returnedAt = new Map<number, number>();
  private arrivedAt = new Map<number, number>();
  private near = new Set<number>();
  private countedReturn = new Map<number, number>();
  constructor(controls: readonly ControlPickup[]) {
    this.controls = controls;
  }
  observe(tick: number, player: Point, alive: boolean, ready: ReadonlySet<number>) {
    for (const k of this.controls) {
      const available = ready.has(k.id);
      if (available && this.ready.get(k.id) === false) this.returnedAt.set(k.id, tick);
      const close = alive && Math.hypot(player.x - k.x, player.z - k.z) < 150 && Math.abs(player.y - k.y) < 210;
      if (close && !this.near.has(k.id)) {
        this.arrivals++;
        this.arrivedAt.set(k.id, tick);
        this.near.add(k.id);
      }
      if (!close) this.near.delete(k.id);
      const returned = this.returnedAt.get(k.id),
        arrived = this.arrivedAt.get(k.id);
      if (
        close &&
        returned !== undefined &&
        arrived !== undefined &&
        Math.abs(returned - arrived) <= 90 &&
        this.countedReturn.get(k.id) !== returned
      ) {
        this.timed++;
        this.countedReturn.set(k.id, returned);
      }
      this.ready.set(k.id, available);
    }
  }
}

interface PickupCounts {
  pickupsCollected: number;
  gunAmmoCollected: number;
  passedPickups: number;
  passedPickupsReachedByOpponent: number;
  passedPickupsTakenByOpponent: number;
}

/** Observer only. One pass per bot per spawn cycle, from entering and leaving the
 * same-floor pickup neighbourhood while it was ready. */
export class PickupSweepCounter {
  private readonly spawns = new Map<
    number,
    { floor: number; ready: boolean; near: number[]; passed: Set<number>; reached: Set<number> }
  >();
  private readonly counts = new Map<number, PickupCounts>();
  private readonly mesh: Mesh;

  constructor(mesh: Mesh, props: readonly Prop[]) {
    this.mesh = mesh;
    for (const q of props) {
      if (![7, 8, 20, 21].includes(q.def)) continue;
      this.spawns.set(q.id, {
        floor: floorAt(mesh, q, q.tile),
        ready: q.timer <= 0,
        near: [],
        passed: new Set(),
        reached: new Set(),
      });
    }
  }

  score(slot: number): PickupCounts {
    let counts = this.counts.get(slot);
    if (!counts) {
      counts = {
        pickupsCollected: 0,
        gunAmmoCollected: 0,
        passedPickups: 0,
        passedPickupsReachedByOpponent: 0,
        passedPickupsTakenByOpponent: 0,
      };
      this.counts.set(slot, counts);
    }
    return counts;
  }

  observe(players: readonly Player[], props: readonly Prop[]): void {
    const locations = players.flatMap((p) =>
      p.dead ? [] : [{ slot: p.slot, x: p.x, z: p.z, floor: floorAt(this.mesh, p, p.tile) }],
    );
    for (const q of props) {
      const spawn = this.spawns.get(q.id);
      if (!spawn || (!spawn.ready && q.timer > 0)) continue;
      const ready = q.timer <= 0;
      const gunAmmo = q.def !== 21;
      const nearby = locations.flatMap((p) => {
        const range = Math.hypot(p.x - q.x, p.z - q.z);
        return range < 200 && Math.abs(p.floor - spawn.floor) < 75 ? [{ slot: p.slot, range }] : [];
      });
      if (spawn.ready && gunAmmo) {
        for (const p of locations) {
          if (spawn.near.includes(p.slot) && !spawn.passed.has(p.slot) && !nearby.some((n) => n.slot === p.slot)) {
            spawn.passed.add(p.slot);
            this.score(p.slot).passedPickups++;
          }
        }
        for (const slot of spawn.passed) {
          if (!spawn.reached.has(slot) && nearby.some((p) => p.slot !== slot)) {
            spawn.reached.add(slot);
            this.score(slot).passedPickupsReachedByOpponent++;
          }
        }
      }
      if (spawn.ready && !ready) {
        const taker = nearby.sort((a, b) => a.range - b.range)[0]?.slot;
        if (taker !== undefined) {
          const counts = this.score(taker);
          counts.pickupsCollected++;
          if (gunAmmo) counts.gunAmmoCollected++;
          for (const slot of spawn.passed) if (slot !== taker) this.score(slot).passedPickupsTakenByOpponent++;
        }
        spawn.passed.clear();
        spawn.reached.clear();
      }
      spawn.near = ready ? nearby.map((p) => p.slot) : [];
      spawn.ready = ready;
    }
  }
}
