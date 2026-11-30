/** Viewer-facing descriptions of the GoldenEye pilots and their strategies.
 * Update the relevant entry when strategy behaviour changes. */
import { GEAR_DUELIST } from './game/ge/modes.ts';
import { SKILL_PROFILES } from './game/ge/reflexes.ts';
import type { SkillLevel } from './game/ge/reflexes.ts';

interface StrategyDescription {
  name: string;
  summary: string;
  how: readonly string[];
  lineage: string;
  introducedIn: number;
}
export type StrategyInfo = StrategyDescription & ({ status: 'current' } | { status: 'retired'; retiredIn: number });

const sweepAndReload = 'Sweeps each room for guns and ammo unless under fire. Tops up the magazine out of sight.';
const gearOpening = 'Opens by sweeping rooms and going for the D5K and body armour.';
const gearDuel =
  'Closes to fighting range, strafes and aims at a visible head. Fires on sight along any route and fights against stronger guns.';
const gearLineage = 'Evolved from Gear-first + Duelist';
const mergedLineage = 'Gear Duelist merged Baseline, Survivor, Mover and Vulture.';

export const GE_STRATEGIES_INFO: ReadonlyMap<string, StrategyInfo> = new Map([
  [
    'rules',
    {
      name: 'Rules',
      status: 'retired',
      introducedIn: 1,
      retiredIn: 9,
      lineage: 'The original code-only pilot.',
      summary: 'Gets equipped, reads live positions from split-screen, and commits to a route.',
      how: [
        sweepAndReload,
        'Chooses an opponent and uses their floor and movement to pick an intercept. Keeps the route until contact, arrival, a floor change or a blockage.',
        'After 3½ seconds of pursuit without closing the gap, reverses around the obstruction or holds a pre-aimed angle.',
        'Strafes while firing and varies when it changes direction. Backs away while returning fire when outgunned.',
      ],
    },
  ],
  [
    'map-control',
    {
      name: 'Map control',
      status: 'retired',
      introducedIn: 1,
      retiredIn: 7,
      lineage: 'Built on Rules with Jev choosing supply routes.',
      summary: 'A strategy from v2–v6 that favoured better equipment and a good position.',
      how: [
        'Asked Jev whether to detour for a weapon or armour.',
        'Could reroute or hold an angle along the opponent’s path.',
        'Fired on sight and kept more distance from armed opponents.',
      ],
    },
  ],
  [
    'hunter',
    {
      name: 'Hunter',
      status: 'retired',
      introducedIn: 1,
      retiredIn: 7,
      lineage: 'Built on Rules with Jev guiding the chase.',
      summary: 'A strategy from v2–v6 that kept pressure on the opponent while armed.',
      how: [
        'Asked Jev how to continue pursuit and when to detour for supplies.',
        'Closed, strafed and fired on sight.',
      ],
    },
  ],
  [
    'random',
    {
      name: 'Random',
      status: 'retired',
      introducedIn: 7,
      retiredIn: 9,
      lineage: 'Random selection among the four v7 tactics.',
      summary: 'Randomly switches among the four v7 tactics.',
      how: [
        'Makes the same four-way strategy choice as Jev without calling a model.',
        sweepAndReload,
        'Uses the selected tactic’s movement and strafes while firing on sight.',
      ],
    },
  ],
  [
    'jev-picks',
    {
      name: 'Jev picks',
      status: 'retired',
      introducedIn: 7,
      retiredIn: 9,
      lineage: 'Evolved from Jev-guided Map control and Hunter.',
      summary: 'Chooses Ambusher, Flanker, Gear-first or Duelist as the situation changes.',
      how: [
        'Gets one question with the chosen opponent’s live gun, ammo, health, armour, facing and motion, and the openings or supplies each tactic can use.',
        'Can switch during play. The bot keeps a pickup run until it is resolved or interrupted by incoming fire.',
        sweepAndReload,
        'Strafes while firing with any of the four tactics.',
      ],
    },
  ],
  [
    'ambusher',
    {
      name: 'Ambusher',
      status: 'retired',
      introducedIn: 7,
      retiredIn: 9,
      lineage: 'Built on Rules pursuit with a pre-aimed intercept.',
      summary: 'Meets the opponent at an incoming opening.',
      how: [
        sweepAndReload,
        'Reads the opponent’s motion and commits to a reachable spot on the near side of the opening.',
        'Holds a pre-aimed angle and lets them walk in. Strafes while firing once the opponent enters its own view.',
      ],
    },
  ],
  [
    'flanker',
    {
      name: 'Flanker',
      status: 'retired',
      introducedIn: 7,
      retiredIn: 9,
      lineage: 'Built on Rules pursuit with a covered side approach.',
      summary: 'Approaches from a side the opponent’s camera cannot see.',
      how: [
        sweepAndReload,
        'Looks for a covered alternative entrance to the opponent’s side or rear and follows it to the opening.',
        'Pushes when the opponent turns away or cannot return fire. Strafes as it shoots.',
      ],
    },
  ],
  [
    'gear-first',
    {
      name: 'Gear-first',
      status: 'retired',
      introducedIn: 7,
      retiredIn: 9,
      lineage: 'Carried forward Map control’s focus on guns and armour.',
      summary: 'Tries to get the D5K and body armour before taking an even fight.',
      how: [
        sweepAndReload,
        'Commits to the D5K and armour runs and equips the D5K.',
        'Keeps its distance against a clearly stronger gun and presses an opponent who is reloading, empty or unarmed.',
        'Strafes while firing, including while backing away.',
      ],
    },
  ],
  [
    'duelist',
    {
      name: 'Duelist',
      status: 'retired',
      introducedIn: 7,
      retiredIn: 9,
      lineage: 'Carried forward Hunter’s chase with close-range head aim.',
      summary: 'Commits to the close fight and aims for the head.',
      how: [
        sweepAndReload,
        'Moves in closer than Rules, aims at a visible head, and shoots as soon as the normal firing window allows.',
        'Strafes while firing and breaks off for body armour when hurt.',
      ],
    },
  ],
  [
    'gear-duelist',
    {
      name: 'Baseline',
      status: 'retired',
      introducedIn: 9,
      retiredIn: 10,
      lineage: `${gearLineage}. ${mergedLineage}`,
      summary: 'Gear Duelist arms up, then hunts.',
      how: [gearOpening, gearDuel],
    },
  ],
  [
    'survivor',
    {
      name: 'Survivor',
      status: 'retired',
      introducedIn: 9,
      retiredIn: 10,
      lineage: `${gearLineage}. Adds a low-health retreat. ${mergedLineage}`,
      summary: 'Gear Duelist with a low-health escape.',
      how: [
        gearOpening,
        gearDuel,
        'Disengages while firing below 40% combined health and armour. Breaks sight, then gets armour or holds a doorway.',
        'Returns after topping up or when an opponent turns away or reloads.',
      ],
    },
  ],
  [
    'mover',
    {
      name: 'Mover',
      status: 'retired',
      introducedIn: 9,
      retiredIn: 10,
      lineage: `${gearLineage}. Adds crouching and corner peeks. ${mergedLineage}`,
      summary: 'Gear Duelist with extra movement in fights.',
      how: [
        gearOpening,
        gearDuel,
        'Crouches while firing beyond close range and varies strafe direction more often.',
        'Steps out from corners with cover, fires, then steps back.',
      ],
    },
  ],
  [
    'vulture',
    {
      name: 'Vulture',
      status: 'retired',
      introducedIn: 9,
      retiredIn: 10,
      lineage: `${gearLineage}. Adds a preference for weakened opponents in active fights. ${mergedLineage}`,
      summary: 'Gear Duelist that joins fights already in progress.',
      how: [
        gearOpening,
        gearDuel,
        'Reads recent shots, damage and opponent positions to find a fight. Heads for the weakened bot and shoots other visible opponents on the way.',
        'With Jev enabled, it asks only when multiple comparably weak targets are available.',
      ],
    },
  ],
  [
    GEAR_DUELIST,
    {
      name: 'Gear Duelist',
      status: 'current',
      introducedIn: 10,
      lineage: mergedLineage,
      summary: 'Arms up, fights on the move and goes after opponents already taking damage.',
      how: [
        'Hunts for stronger equipment and sweeps pickups when its level allows a detour.',
        'Fires on sight while picking up items, pursuing or falling back.',
        'Skill levels tune aiming, movement in fights, map awareness, supplies and retreat.',
      ],
    },
  ],
]);

export function skillDials(level: SkillLevel): readonly string[] {
  const p = SKILL_PROFILES[level];
  const reaction = Math.round((p.reactionDelayTicks * 1000) / 60);
  if (p.instantAim)
    return [
      `${reaction} ms reaction, instant head aim, and no aim noise. Walls and doors block shots.`,
      'Reads every player and exact pickup timers. Pre-aims at intercepts and predicts respawn pads.',
      'Sweeps rooms, tops up after fights, strafes, crouches, peeks and retreats when low.',
    ];
  const aim =
    p.headAimChance === 1
      ? 'fast turns and tight head aim'
      : p.headAimChance > 0
        ? 'normal turns and head aim about half the time'
        : 'slow turns, overshoot and noisy body aim';
  const awareness = p.ownContactsOnly
    ? 'Remembers opponents it sees or hears and updates the memory about every three seconds.'
    : p.awarenessTicks
      ? 'Refreshes off-screen positions about once a second.'
      : 'Reads split-screen positions every tick.';
  const fights = p.peek
    ? 'Strafes, crouches, peeks and retreats when low.'
    : p.crouchChance
      ? 'Strafes, sometimes crouches or retreats, and occasionally reacts late.'
      : 'Rarely strafes. Sometimes hesitates or takes a wrong turn and fights to the death.';
  const supplies =
    p.pickups === 'room'
      ? 'Sweeps rooms and tops up after fights.'
      : p.pickups === 'route'
        ? 'Grabs nearby items and reloads below 30%.'
        : 'Takes supplies on its path or when unarmed. Reloads when empty.';
  return [`${reaction} ms reaction, ${aim}.`, awareness, fights, supplies];
}

export const getStrategyInfo = (id: string): StrategyInfo | undefined => GE_STRATEGIES_INFO.get(id);

export function roundStrategyId(bot: { pilot: string; strategy: string | null }): string {
  const id = bot.strategy?.trim();
  if (id) return id;
  if (bot.pilot === 'script') return 'rules';
  if (bot.pilot === 'jev') return 'hunter'; // Default for early recordings.
  return bot.pilot.trim() || 'unknown';
}

export function strategyDisplayName(id: string): string {
  const name = id.replace(/[-_]+/g, ' ').trim() || id;
  return getStrategyInfo(id)?.name ?? name.charAt(0).toUpperCase() + name.slice(1);
}
