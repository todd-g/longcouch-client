import type { QuestionResult, Pilot } from '../../types.ts';
import type { BrainPolicy } from '../brain.ts';
import type { BrainState, JevAnswers } from '../questions.ts';
import { BASE_BATTLE_INTENT, character } from './intent.ts';
import type { BattleIntent } from './intent.ts';
import type { Sample } from './probe.ts';
import { distance, nearestOpponent, nodeFor, shortestPath, redTravelCost } from './navigation.ts';
import type { Graph } from './memory.ts';
import { tacticalOptions } from './tactics.ts';
import { targeting } from './targeting.ts';

import { TUNING } from './tuning.ts';
export { TUNING } from './tuning.ts';

const choices = {
  target: {
    type: 'choice',
    instructions:
      'Which living opponent should we attack? Stay aggressive against CPUs. Shoot whoever is nearest unless there is a clear better opportunity.',
    criteria: {
      nearest_kart: 'Attack the nearest living kart.',
      weakest_kart: 'Finish the living kart with least health.',
      kart_aiming_at_me: 'Attack a kart whose weapon is aimed at us, or the nearest if nobody is.',
    },
  },
  action: {
    type: 'choice',
    instructions:
      'Choose our immediate next step from the feasible options. Winning recipe: Red, red, chase, shoot, repeat. Never run from CPUs.',
    criteria: {
      collect_red: 'Drive to a red balloon to arm a missile.',
      second_pass_same_red: 'Back over the same red again to upgrade to homing.',
      chase_target: 'Keep chasing the chosen kart aggressively.',
      fire_at_target: 'Steady the aim briefly and fire at the chosen kart.',
      chase_with_basic_missile:
        'Chase and shoot with one red now if a good nearby shot beats waiting for the second red.',
      use_pickup_on_way: 'Use a shield or mine already held; collect one only if directly on our current route.',
    },
  },
  red: {
    type: 'choice',
    instructions:
      'Which red should we collect next? Keep the trip short so we can resume fighting. Never take a long detour to avoid CPUs. Choose an alternate only when its trip is similarly short; prefer fewer open junctions when trips are close.',
    criteria: {
      closest_red: 'Take the closest red by graph route.',
      next_closest_red: 'Take the second closest red by graph route.',
      quieter_red:
        'The red with fewer nearby karts. Pick it only if its travel cost is close to the nearest red; do not run from CPUs.',
    },
  },
  fire: {
    type: 'noul',
    instructions:
      'Is this a good moment to shoot? Say yes when a weapon is ready and a same-floor opponent is ahead within useful range. Prefer homing after the second red. Stay aggressive; do not wait for perfect aim.',
  },
} as const;
const labels = { target: 'Attack target', action: 'Battle plan', red: 'Red balloon', fire: 'Fire now' };
function label(id: string): string {
  if (id === 'target' || id === 'action' || id === 'red' || id === 'fire') return labels[id];
  throw Error(`Unknown question ${id}`);
}
export function perception(s: Sample, graph: Graph, slot = 0): BrainState {
  const bot = s.racers.find((r) => r.racerIndex === slot)!;
  const living = s.racers.filter((r) => r.object !== bot.object && r.health > 0);
  const describe = (r: typeof bot | undefined) =>
    r
      ? `${character(r.character)}, ${r.health <= 2 ? 'one hit left' : r.health <= 4 ? 'hurt' : 'healthy'}, ${distance(bot, r) < TUNING.near ? 'nearby' : 'far away'}, ${r.elevation === bot.elevation ? 'same floor' : 'different floor'}`
      : 'none';
  const nearest = nearestOpponent(bot, living);
  const weakest = [...living].sort((a, b) => a.health - b.health || distance(bot, a) - distance(bot, b))[0];
  const attacker = living
    .filter((r) => r.heldTarget === bot.object)
    .sort((a, b) => distance(bot, a) - distance(bot, b))[0];
  const lock = targeting(bot, s.racers).selected;
  const ready = bot.ammo > 0;
  const reds = s.balloons
    .filter((b) => b.type === 1)
    .map((b) => {
      const path = shortestPath(graph, nodeFor(bot, graph, bot.elevation).id, nodeFor(b, graph).id);
      return {
        id: b.object,
        cost: redTravelCost(bot, b, graph),
        nearby: living.filter((r) => distance(r, b) < TUNING.near && r.elevation === nodeFor(b, graph).elevation)
          .length,
        floor: nodeFor(b, graph).elevation === bot.elevation ? 'same floor' : 'via a ramp',
        junctions: path.some((id) => graph.nodes.find((n) => n.id === id)!.neighbours.length >= 4)
          ? 'through an open junction'
          : 'along narrower graph links',
      };
    })
    .sort((a, b) => a.cost - b.cost);
  const quiet = [...reds].sort((a, b) => a.nearby - b.nearby || a.cost - b.cost)[0];
  const describeRed = (red: typeof quiet) => {
    if (!red) return 'none ready';
    const ratio = red.cost / Math.max(1, reds[0]!.cost);
    const trip =
      ratio <= TUNING.closeRedRatio
        ? 'about the shortest trip'
        : ratio <= TUNING.farRedRatio
          ? 'a slightly longer trip'
          : 'a much longer trip';
    return `${trip}, ${red.floor}, ${red.nearby ? 'opponents nearby' : 'clear'}, ${red.junctions}`;
  };
  return {
    our_health: bot.health <= 2 ? 'one hit left' : bot.health <= 4 ? 'hurt' : 'healthy',
    weapon: !ready
      ? 'none'
      : bot.balloon === 1
        ? bot.level > 0
          ? 'homing missile'
          : 'basic missile, needs second red'
        : bot.balloon === 2
          ? 'mine'
          : 'shield',
    ammo: ready ? 'ready' : 'empty',
    nearest_kart: describe(nearest),
    weakest_kart: describe(weakest),
    kart_aiming_at_me: describe(attacker),
    firing_opportunity:
      ready &&
      lock &&
      distance(
        bot,
        s.racers.find((r) => r.object === lock)!,
      ) < TUNING.firingRange
        ? 'same floor, ahead, in range'
        : 'no useful forward target',
    closest_red: describeRed(reds[0]),
    next_closest_red: describeRed(reds[1]),
    quieter_red: describeRed(quiet),
  };
}
type Question =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'noul'; instructions: string };
interface Questions {
  target: Question;
  action: Question;
  red: Question;
  fire: Question;
}
export function questionsFor(state: BrainState): Questions {
  const allowed =
    state.weapon === 'none'
      ? ['collect_red', 'use_pickup_on_way']
      : state.weapon === 'basic missile, needs second red'
        ? ['second_pass_same_red', 'chase_with_basic_missile']
        : state.weapon === 'homing missile'
          ? ['chase_target', 'fire_at_target']
          : ['use_pickup_on_way', 'collect_red'];
  return {
    ...choices,
    action: {
      ...choices.action,
      criteria: Object.fromEntries(Object.entries(choices.action.criteria).filter(([name]) => allowed.includes(name))),
    },
  };
}
function answers(picks: BattleIntent, questions: Questions, random?: () => number): JevAnswers {
  return Object.fromEntries(
    (['target', 'action', 'red', 'fire'] as const).map((id) => {
      const q = questions[id];
      if (q.type === 'noul') return [id, { noul: random ? (random() < 0.5 ? 0 : 1) : picks.fire ? 1 : 0 }];
      if (id !== 'target' && id !== 'action' && id !== 'red') throw Error(`Unknown question ${id}`);
      const names = Object.keys(q.criteria),
        pick = random ? names[Math.floor(random() * names.length)]! : picks[id];
      return [
        id,
        {
          choice: pick,
          probabilities: Object.fromEntries(names.map((n) => [n, random ? 1 / names.length : n === pick ? 1 : 0])),
        },
      ];
    }),
  );
}
export function scriptIntent(state: BrainState): BattleIntent {
  const action =
    state.weapon === 'none'
      ? 'collect_red'
      : state.weapon === 'basic missile, needs second red'
        ? 'second_pass_same_red'
        : state.weapon === 'homing missile'
          ? state.firing_opportunity === 'same floor, ahead, in range'
            ? 'fire_at_target'
            : 'chase_target'
          : 'use_pickup_on_way';
  return {
    ...BASE_BATTLE_INTENT,
    action,
    fire:
      state.firing_opportunity === 'same floor, ahead, in range' ||
      state.weapon === 'shield' ||
      state.weapon === 'mine',
  };
}
export interface DecodedBattleDecision {
  intent: BattleIntent;
  results: QuestionResult[];
}
export function decode(answers: JevAnswers, questions: Questions = choices): DecodedBattleDecision {
  const intent = { ...BASE_BATTLE_INTENT };
  const results = (['target', 'action', 'red', 'fire'] as const).map((id) => {
    const q = questions[id];
    const a = answers[id];
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error(`Missing answer ${id}`);
    let picked: string, options: QuestionResult['options'];
    if (q.type === 'noul') {
      if (typeof a.noul !== 'number' || !Number.isFinite(a.noul) || a.noul < 0 || a.noul > 1)
        throw Error('Invalid fire probability');
      picked = a.noul >= 0.5 ? 'yes' : 'no';
      intent.fire = picked === 'yes';
      options = [
        { name: 'yes', description: 'Fire at the available opponent', probability: a.noul },
        { name: 'no', description: 'Hold fire briefly', probability: 1 - a.noul },
      ];
    } else {
      if (typeof a.choice !== 'string' || !Object.hasOwn(q.criteria, a.choice)) throw Error(`Invalid ${id} choice`);
      picked = a.choice;
      const p = a.probabilities;
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error('Missing probabilities');
      options = Object.entries(q.criteria).map(([name, description]) => {
        const probability = p[name];
        if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1)
          throw Error('Invalid probability');
        return { name, description, probability };
      });
      if (id === 'target' || id === 'action' || id === 'red') intent[id] = picked;
    }
    return {
      id,
      label: label(id),
      type: q.type,
      instructions: q.instructions,
      options,
      picked,
    };
  });
  return { intent, results };
}
export const battlePolicy: BrainPolicy<BattleIntent> = {
  initial: BASE_BATTLE_INTENT,
  intervalMs: TUNING.intervalMs,
  prepare: (state) => {
    const questions = questionsFor(state);
    return {
      questions,
      script: () => answers(scriptIntent(state), questions),
      random: () => answers(BASE_BATTLE_INTENT, questions, Math.random),
      decode: (answers) => decode(answers, questions),
    };
  },
};

/** Multi-bot strategies: wording and answer mappings live here with the legacy policy. */
export const STRATEGIES = [
  {
    id: 'hunter',
    label: 'Hunter',
    blurb: 'Double up reds and press the nearest kart, choosing when to stop and shoot.',
  },
  {
    id: 'duelist',
    label: 'Duelist',
    blurb: 'Hunt the other bot and choose shields or a mined escape when it threatens from behind.',
  },
  {
    id: 'opportunist',
    label: 'Opportunist',
    blurb: 'Finish weak or distracted karts and race opponents to a red when there is time to win it.',
  },
] as const;
const strategyConfig = {
  hunter: {
    state: ['weapon', 'our_health', 'nearest_kart', 'shot'],
    instructions:
      'Attack the nearest kart relentlessly. Red, red, chase, shoot, repeat. Judge whether to steady for an available shot or close distance for a better attack. Do not flee.',
    target: { nearest_kart: 'Press the nearest living kart without switching to a more distant victim.' },
    action: {
      attack: 'Keep pressing and release safe homing shots.',
      close_distance: 'Keep moving to close distance before shooting.',
    },
    red: { closest_red: 'Use the shortest rearming trip.' },
  },
  duelist: {
    state: ['weapon', 'our_health', 'nearest_kart', 'other_bot', 'pursuit', 'shield_trip', 'green_trip', 'shot'],
    instructions:
      'The other bot is the real threat. Prefer it when armed or weak. Balance attacking it against a quick CPU finish. When its homing missile threatens from behind, consider a yellow shield or an escape through turning graph links; green mines belong on that escape. The escape is a cover proxy, not verified line of sight.',
    target: {
      other_bot: 'Commit to the other bot, especially when it is armed or weak.',
      nearest_kart: 'Take the nearer CPU opportunity before dueling.',
    },
    action: {
      attack: 'Press the chosen opponent and release safe homing shots.',
      break_pursuit: 'Escape through turning links away from the armed bot.',
      seek_shield: 'Trade rearming time for a yellow shield against the bot behind.',
      lay_escape_mine: 'Collect green then drop a mine on our escape route.',
    },
    red: { closest_red: 'Rearm by the shortest trip.' },
  },
  opportunist: {
    state: ['weapon', 'our_health', 'nearest_kart', 'weakest_kart', 'engaged_kart', 'contest_red', 'shot'],
    instructions:
      'Win cheap fights. Weigh finishing the weakest kart against attacking a distracted kart already engaged with someone else. Contest a red another kart is approaching only when our computed arrival advantage makes stealing it worthwhile; otherwise rearm locally.',
    target: {
      weakest_kart: 'Finish the weakest living kart.',
      engaged_kart: 'Ambush the kart already occupied fighting another opponent.',
      nearest_kart: 'Take the immediate nearest opportunity instead of a detour.',
    },
    action: {
      attack: 'Steady for safe homing shots now.',
      close_distance: 'Close distance first to improve the next attack.',
    },
    red: {
      closest_red: 'Rearm by the shortest trip.',
      contest_red: 'Win the race to the red an opponent is approaching.',
    },
  },
} as const;
export function strategyLabel(pilot: import('../../types.ts').Pilot, strategy: string | null): string {
  return pilot === 'jev'
    ? `Jev · ${STRATEGIES.find((s) => s.id === strategy)?.label ?? 'Hunter'}`
    : pilot === 'script'
      ? 'Rules only'
      : 'Random';
}
export function multiPerception(
  s: Sample,
  graph: Graph,
  slot: number,
  strategy?: string,
  botSlots?: readonly number[],
): BrainState {
  const o = tacticalOptions(s, graph, slot, botSlots);
  const describe = (r: typeof o.rival) =>
    r
      ? {
          health: r.health <= 2 ? 'one hit left' : r.health <= 4 ? 'hurt' : 'healthy',
          range: distance(o.bot, r) < 700 ? 'nearby' : 'far',
          floor: r.elevation === o.bot.elevation ? 'same floor' : 'via a ramp',
          weapon:
            r.ammo <= 0
              ? 'unarmed'
              : r.balloon === 1 && r.level > 0
                ? 'homing missile'
                : r.balloon === 1
                  ? 'basic missile'
                  : 'pickup',
        }
      : 'none';
  const base = perception(s, graph, slot);
  const state: BrainState = {
    weapon: base.weapon,
    our_health: base.our_health,
    nearest_kart: describe(o.nearest),
    other_bot: describe(o.rival),
    weakest_kart: describe(o.weakest),
    engaged_kart: describe(o.engaged),
    pursuit: o.threatened ? 'homing threat from other bot behind us on our floor' : 'no homing pursuit from behind',
    shield_trip: o.shield && redTravelCost(o.bot, o.shield, graph) < 1100 ? 'short detour' : 'long detour',
    green_trip: o.mine && redTravelCost(o.bot, o.mine, graph) < 1100 ? 'short detour' : 'long detour',
    contest_red: o.contest ? 'opponent approaching; we can arrive first' : 'no winnable contest',
    shot: base.firing_opportunity,
  };
  const config =
    strategy === 'hunter'
      ? strategyConfig.hunter
      : strategy === 'duelist'
        ? strategyConfig.duelist
        : strategy === 'opportunist'
          ? strategyConfig.opportunist
          : null;
  return config
    ? Object.fromEntries(Object.entries(state).filter(([key]) => config.state.some((field) => field === key)))
    : state;
}
export function multiPolicy(strategy: string): BrainPolicy<BattleIntent> {
  const config =
    strategy === 'hunter'
      ? strategyConfig.hunter
      : strategy === 'duelist'
        ? strategyConfig.duelist
        : strategy === 'opportunist'
          ? strategyConfig.opportunist
          : undefined;
  if (!config) throw Error(`Unknown strategy ${strategy}`);
  return {
    initial: { ...BASE_BATTLE_INTENT, action: 'attack' },
    intervalMs: 500,
    prepare(state) {
      const question = (label: string, criteria: Record<string, string>) => ({
        type: 'choice' as const,
        instructions: `${config.instructions} ${label}`,
        criteria,
      });
      const target = question('Which fight is worth committing to?', config.target);
      const actions = Object.fromEntries(
        Object.entries(config.action).filter(
          ([id]) =>
            id === 'attack' ||
            id === 'close_distance' ||
            (state.pursuit !== 'no homing pursuit from behind' &&
              (id !== 'seek_shield' || state.shield_trip === 'short detour') &&
              (id !== 'lay_escape_mine' || state.green_trip === 'short detour')),
        ),
      );
      const action = question('Is pressure worth the risk right now?', actions);
      const red = question(
        'Is denying this red worth delaying our own rearm?',
        Object.fromEntries(
          Object.entries(config.red).filter(
            ([id]) => id !== 'contest_red' || state.contest_red !== 'no winnable contest',
          ),
        ),
      );
      const armed = state.weapon === 'homing missile';
      const defending = state.pursuit === 'homing threat from other bot behind us on our floor';
      const questions = Object.fromEntries(
        Object.entries({ target, action, red }).filter(
          ([id, q]) =>
            Object.keys(q.criteria).length > 1 &&
            (id === 'target' ? armed : id === 'action' ? armed || defending : !armed),
        ),
      );

      const fixed = { target: 'nearest_kart', action: 'attack', red: 'closest_red' };
      const answer = (random: boolean): JevAnswers =>
        Object.fromEntries(
          Object.entries(questions).map(([id, q]) => {
            const names = Object.keys(q.criteria);
            const pick = random
              ? names[Math.floor(Math.random() * names.length)]!
              : id === 'target'
                ? fixed.target
                : id === 'action'
                  ? fixed.action
                  : fixed.red;
            return [
              id,
              {
                choice: pick,
                probabilities: Object.fromEntries(
                  names.map((n) => [n, random ? 1 / names.length : n === pick ? 1 : 0]),
                ),
              },
            ];
          }),
        );
      return {
        questions,
        script: () => answer(false),
        random: () => answer(true),
        decode(answers) {
          const intent: BattleIntent = {
            ...BASE_BATTLE_INTENT,
            target: Object.keys(config.target)[0]!,
            action: 'attack',
          };
          const results = Object.entries(questions).map(([id, q]) => {
            const a = answers[id];
            if (
              !a ||
              typeof a !== 'object' ||
              Array.isArray(a) ||
              typeof a.choice !== 'string' ||
              !Object.hasOwn(q.criteria, a.choice)
            )
              throw Error(`Invalid ${id}`);
            const options = Object.entries(q.criteria).map(([name, description]) => {
              const p = a.probabilities;
              const probability = p && typeof p === 'object' && !Array.isArray(p) ? p[name] : undefined;
              if (
                typeof probability !== 'number' ||
                !Number.isFinite(probability) ||
                probability < 0 ||
                probability > 1
              )
                throw Error('Invalid probability');
              return { name, description, probability };
            });
            if (id === 'target' || id === 'action' || id === 'red') intent[id] = a.choice;
            return {
              id,
              label: id === 'target' ? 'Choose fight' : id === 'action' ? 'Pressure or defence' : 'Rearm or deny',
              type: q.type,
              instructions: q.instructions,
              options,
              picked: a.choice,
            };
          });
          intent.fire = intent.action !== 'close_distance';
          return { intent, results };
        },
      };
    },
  };
}

/** No setup call preserves the original solo policy; an explicit Jev setup uses its named strategy. */
export function usesStrategy(botCount: number, configured: boolean, pilot: Pilot): boolean {
  return botCount > 1 || (configured && pilot === 'jev');
}
