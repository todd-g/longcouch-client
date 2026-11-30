import type { Strategy } from '../../multi-types.ts';
import type { SkillLevel } from './reflexes.ts';

export const TACTICS = [
  { id: 'ambusher', label: 'Ambusher', blurb: 'Pre-aims at the opening the opponent is moving toward.' },
  { id: 'flanker', label: 'Flanker', blurb: 'Takes a covered route to the opponent’s side or rear.' },
  {
    id: 'gear-first',
    label: 'Gear-first',
    blurb: 'Gets the D5K and armour, then pushes opponents who cannot return fire.',
  },
  {
    id: 'duelist',
    label: 'Duelist',
    blurb: 'Closes directly, circles while aiming for the head, and leaves for armour when hurt.',
  },
] as const satisfies readonly Strategy[];

export const GEAR_DUELIST_VARIANTS = [
  { id: 'gear-duelist', label: 'Baseline', blurb: 'Gear Duelist: arm up, then close and aim for the head.' },
  { id: 'survivor', label: 'Survivor', blurb: 'Gear Duelist: breaks contact when low on health and armour.' },
  { id: 'mover', label: 'Mover', blurb: 'Gear Duelist: crouches, varies its strafe and peeks from cover.' },
  { id: 'vulture', label: 'Vulture', blurb: 'Gear Duelist: joins fights to finish off weakened opponents.' },
] as const satisfies readonly Strategy[];

export type GearDuelistVariant = (typeof GEAR_DUELIST_VARIANTS)[number]['id'];
export const GEAR_DUELIST = 'gear-duelist-v10';
export type Tactic = (typeof TACTICS)[number]['id'] | GearDuelistVariant | typeof GEAR_DUELIST;
export const gearDuelistVariant = (id: string | null | undefined): GearDuelistVariant | undefined =>
  GEAR_DUELIST_VARIANTS.find((v) => v.id === id)?.id;
export const DEFAULT_TACTIC: Tactic = 'duelist';
export const STRATEGIES: readonly Strategy[] = [
  { id: GEAR_DUELIST, label: 'Gear Duelist', blurb: 'Gears up, sweeps, fires on sight, and crashes fights.' },
];
export const tacticFor = (id: string | null | undefined): Tactic | null =>
  id === GEAR_DUELIST ? id : (gearDuelistVariant(id) ?? TACTICS.find((t) => t.id === id)?.id ?? null);

export function geModeName(pilot: string, strategy: string | null | undefined): string {
  if (strategy === GEAR_DUELIST) return 'Gear Duelist';
  const variant = GEAR_DUELIST_VARIANTS.find((v) => v.id === strategy);
  if (variant) return variant.label;
  if (pilot === 'jev') {
    if (strategy === 'map-control') return 'Map control';
    if (strategy === 'hunter') return 'Hunter';
    return 'Jev picks';
  }
  if (pilot === 'random') return 'Random';
  return TACTICS.find((t) => t.id === strategy)?.label ?? 'Rules';
}

export function geBotLabel(pilot: string, strategy: string | null | undefined, level?: SkillLevel): string {
  const name = geModeName(pilot, strategy);
  if (level) return `${name} · ${level.toUpperCase()}`;
  if (pilot === 'jev' && name !== 'Jev picks') return `Jev · ${name}`;
  return name === 'Rules' ? 'Rules only' : name;
}
