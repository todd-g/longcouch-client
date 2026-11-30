import type { BrainPolicy } from '../brain.ts';
import type { BrainState, JevAnswers } from '../questions.ts';
import type { Player } from './memory.ts';
import type { Opponent, Perception } from './perception.ts';
import { weaponName, resourceTargets, outgunned } from './pilot.ts';
import type { Intent } from './pilot.ts';
import { distance } from './navigation.ts';
import { placeName } from './temple.ts';
import { heading } from './controller.ts';
import { facingError } from './pursuit.ts';
import { ambushOpportunity, canPush, flankOpportunity, motionBearing } from './tactics.ts';
import { DEFAULT_TACTIC, TACTICS } from './modes.ts';

const compass = (radians: number): string =>
  ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][
    (Math.round(radians / (Math.PI / 4)) + 8) % 8
  ]!;
const pct = (n: number) => Math.round(Math.max(0, n) * 100);
export function opponentSummary(p: Player, other: Opponent): string {
  const error = facingError(other, p);
  const facing = error > Math.PI / 2 ? 'away' : error < Math.PI / 5 ? 'toward us' : 'across us';
  const motion =
    other.speed > 0.4
      ? `moving ${compass(motionBearing(other))} at ${Math.round(other.speed * 60)} units/s`
      : 'stationary';
  const status = other.unarmed ? 'unarmed' : other.empty ? 'empty' : other.reloading ? 'reloading' : null;
  const yaw = compass(heading(other));
  return `Bot ${other.slot + 1}: ${weaponName(other.weapon)}, ${other.loaded}+${other.reserve} ammo, ${pct(other.health)} health, ${pct(other.armour)} armour, ${[status, `facing ${facing} (${yaw}, pitch ${Math.round(other.pitch)}°)`, motion].filter(Boolean).join(', ')}`;
}

export function words(p: Player, view: Perception, tick: number): BrainState | null {
  const rival = view.opponent;
  if (p.dead || !rival) return null;
  const mesh = view.sight.mesh;
  const ambush = ambushOpportunity(p, rival, mesh);
  const flank = flankOpportunity(p, rival, view);
  const { d5k, armour } = resourceTargets(p, view, tick);
  const area = placeName(mesh, rival, rival.tile);
  const facts = `${opponentSummary(p, rival)}; ${area}, floor height ${Math.round(rival.floorY)}; ${view.visible ? 'on screen' : 'out of sight'}.`;
  const own = `We have ${weaponName(p.weapon)}, ${p.loaded}+${p.reserve} ammo, ${pct(p.health)} health and ${pct(p.armour)} armour.`;
  const supply = (point: { x: number; y: number; z: number; tile?: number }) =>
    `${placeName(mesh, point, point.tile)} (${Math.round(distance(p, point))} units away)`;
  const tactical = {
    Ambusher: ambush
      ? `Hold the incoming opening from ${placeName(mesh, ambush.stand, ambush.tile)}.`
      : 'No opening on their current path toward us; close until an ambush is available.',
    Flanker: flank
      ? `Approach from cover via ${placeName(mesh, flank.stand, flank.stand.id)}.`
      : 'There is no covered side route from here; close and push if they turn away.',
    'Gear-first': `D5K: ${p.ownedWeapons.includes(10) || p.weapon === 10 ? 'already carried' : d5k ? supply(d5k) : 'no known available spawn'}. Armour: ${armour ? supply(armour) : 'no known available spawn'}. ${canPush(rival) ? 'They cannot return fire right now.' : outgunned(p, rival) ? 'Their loaded gun is stronger; keep distance.' : 'Acquire gear before closing in.'}`,
    Duelist: `Close the ${Math.round(distance(p, rival))}-unit gap, circle and aim for a clear head shot. ${p.health < 0.35 && armour ? `We are hurt; get armour at ${supply(armour)}.` : 'Keep pressure on the chosen target.'}`,
  };
  return {
    opponent: facts,
    own,
    options: Object.fromEntries(Object.entries(tactical).map(([key, action]) => [key, `${action} ${own} ${facts}`])),
  };
}

const INSTRUCTIONS =
  'Which strategy should we use right now against the chosen opponent? Choose Ambusher, Flanker, Gear-first or Duelist from the current facts. Code controls all movement and fire, including the requirement to see the target.';
export const policy: BrainPolicy<Intent> = {
  initial: { tactic: DEFAULT_TACTIC },
  intervalMs: 900,
  prepare(state) {
    const passage = state.options;
    const options = Object.fromEntries(
      TACTICS.map((t) => {
        const description =
          passage && typeof passage === 'object' && t.label in passage
            ? Object.entries(passage).find(([key]) => key === t.label)?.[1]
            : undefined;
        return [t.label, typeof description === 'string' ? description : t.blurb];
      }),
    );
    const answer = (i: number): JevAnswers => {
      const choice = TACTICS[i]!.label;
      return {
        strategy: {
          choice,
          probabilities: Object.fromEntries(TACTICS.map((t) => [t.label, Number(t.label === choice)])),
        },
      };
    };
    return {
      questions: { strategy: { type: 'choice', instructions: INSTRUCTIONS, criteria: options } },
      script: () => answer(TACTICS.findIndex((t) => t.id === DEFAULT_TACTIC)),
      random: () => answer(Math.floor(Math.random() * TACTICS.length)),
      decode(answers) {
        const response = answers.strategy;
        if (!response || typeof response !== 'object' || Array.isArray(response) || typeof response.choice !== 'string')
          throw Error('Invalid GoldenEye strategy choice');
        const selected = TACTICS.find((t) => t.label === response.choice);
        const probabilities = response.probabilities;
        if (!selected || !probabilities || typeof probabilities !== 'object' || Array.isArray(probabilities))
          throw Error('Missing GoldenEye strategy or probabilities');
        const results = [
          {
            id: 'strategy',
            label: 'Which strategy now?',
            type: 'choice' as const,
            picked: selected.id,
            instructions: INSTRUCTIONS,
            evidence: [state.own, state.opponent].filter((value): value is string => typeof value === 'string'),
            options: TACTICS.map((t) => {
              const probability = probabilities[t.label];
              if (
                typeof probability !== 'number' ||
                !Number.isFinite(probability) ||
                probability < 0 ||
                probability > 1
              )
                throw Error('Invalid GoldenEye strategy probability');
              return { name: t.id, description: options[t.label]!, probability };
            }),
          },
        ];
        return { intent: { tactic: selected.id }, results };
      },
    };
  },
};

/** The fixed Vulture variant can choose between comparably weak fight targets.
 * A single target requires no call. The next frame rechecks eligibility. */
export function vultureWords(p: Player, view: Perception): BrainState | null {
  const weakened = view.fightTargets.filter((other) => other.health + other.armour < 1);
  if (p.dead || weakened.length < 2) return null;
  const mesh = view.sight.mesh;
  return {
    targets: Object.fromEntries(
      weakened.map((other) => [
        `Bot ${other.slot + 1}`,
        `${opponentSummary(p, other)} in ${placeName(mesh, other, other.tile)}, ${Math.round(distance(p, other))} units away.`,
      ]),
    ),
  };
}

const FIGHT_INSTRUCTIONS =
  'Which of these weakened opponents in active fights should Vulture approach? Choose from the live stats, range and room. Code handles movement and sight-gated fire.';
export const vulturePolicy: BrainPolicy<Intent> = {
  initial: { tactic: 'vulture' },
  intervalMs: 1100,
  prepare(state) {
    const targets =
      typeof state.targets === 'object' && state.targets && !Array.isArray(state.targets)
        ? Object.entries(state.targets).flatMap(([name, text]) =>
            typeof text === 'string' ? [[name, text] as const] : [],
          )
        : [];
    const answersFor = (index: number): JevAnswers => ({
      fight: {
        choice: targets[index]?.[0] ?? '',
        probabilities: Object.fromEntries(targets.map(([name], i) => [name, Number(i === index)])),
      },
    });
    return {
      questions:
        targets.length >= 2
          ? { fight: { type: 'choice', instructions: FIGHT_INSTRUCTIONS, criteria: Object.fromEntries(targets) } }
          : {},
      script: () => answersFor(0),
      random: () => answersFor(Math.floor(Math.random() * targets.length)),
      decode(answers) {
        const answer = answers.fight;
        if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw Error('Missing fight choice');
        const choice = targets.find(([name]) => name === answer.choice);
        const odds = answer.probabilities;
        if (!choice || !odds || typeof odds !== 'object' || Array.isArray(odds)) throw Error('Invalid fight choice');
        return {
          intent: { tactic: 'vulture', fightSlot: Number(choice[0].slice(4)) - 1 },
          results: [
            {
              id: 'fight',
              type: 'choice',
              label: 'Which fight target?',
              picked: choice[0],
              instructions: FIGHT_INSTRUCTIONS,
              options: targets.map(([name, description]) => {
                const probability = odds[name];
                if (
                  typeof probability !== 'number' ||
                  !Number.isFinite(probability) ||
                  probability < 0 ||
                  probability > 1
                )
                  throw Error('Invalid fight probability');
                return { name, description, probability };
              }),
            },
          ],
        };
      },
    };
  },
};
