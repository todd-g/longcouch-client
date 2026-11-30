import type { Player } from './memory.ts';
import type { Perception } from './perception.ts';

interface Snapshot {
  visible: boolean;
  rivalSlot: number | null;
  rivalRoom: number;
  rivalWeapon: number;
  rivalVulnerable: boolean;
  health: number;
  armour: number;
  empty: boolean;
  weapon: number;
}

/** Wake Jev on changes it can act on, without sending its own changing camera angle. */
export class SituationEdges {
  private previous: Snapshot | null = null;
  update(own: Player, view: Pick<Perception, 'visible' | 'opponent' | 'opponents'>): string[] {
    const rival = view.opponent;
    if (own.dead) {
      this.previous = null;
      return [];
    }
    const next: Snapshot = {
      visible: view.visible,
      rivalSlot: rival?.slot ?? null,
      rivalRoom: rival?.room ?? -1,
      rivalWeapon: rival?.weapon ?? 0,
      rivalVulnerable: !!rival && (rival.unarmed || rival.empty || rival.reloading),
      health: own.health,
      armour: own.armour,
      empty: own.loaded <= 0,
      weapon: own.weapon,
    };
    const old = this.previous;
    this.previous = next;
    const events: string[] = [];
    if (next.visible !== (old?.visible ?? false)) events.push(next.visible ? 'opponent-seen' : 'opponent-lost');
    if (!old) return events;
    if (next.rivalSlot !== old.rivalSlot) {
      if (view.opponents.some((p) => p.slot === old.rivalSlot && p.dead)) events.push('opponent-killed');
      if (old.rivalSlot === null && next.rivalSlot !== null) events.push('opponent-respawned');
      else if (next.rivalSlot !== null) events.push('target-changed');
    }
    if (next.rivalSlot !== null && next.rivalSlot === old.rivalSlot) {
      if (next.rivalRoom !== old.rivalRoom) events.push('opponent-changed-room');
      if (next.rivalWeapon !== old.rivalWeapon) events.push('opponent-weapon-changed');
      if (next.rivalVulnerable !== old.rivalVulnerable)
        events.push(next.rivalVulnerable ? 'opponent-vulnerable' : 'opponent-ready');
    }
    if (next.health < old.health - 0.00001 || next.armour < old.armour - 0.00001) events.push('took-damage');
    if (next.empty !== old.empty) events.push(next.empty ? 'ammo-empty' : 'ammo-ready');
    if (next.weapon !== old.weapon) events.push('weapon-changed');
    return events;
  }
}
