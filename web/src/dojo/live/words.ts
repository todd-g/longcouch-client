/*
 * The words on /dojo/live for what a bot is thinking: each bot's decision
 * path (the pilot's checks in its own order, the branch that decided, and
 * what it chose), and a "trigger → choice" sentence for each decision in the
 * feed. Everything here reads the recorded timeline (mind.ts events and
 * samples) and nothing else, for someone who just wants to watch.
 */
import { type FireReason, type IntentKind, type MindEvent, type MindSample, goalItem, goalKind } from './mind.ts';
import type { Phase } from './timeline.ts';

export type IntentEvent = Extract<MindEvent, { type: 'intent' }>;
export type FireEvent = Extract<MindEvent, { type: 'fire' }>;

/** One bot's mind at a moment: the latest of each record at or before `t`. */
export interface MindAt {
  t: number;
  intent: IntentEvent | null;
  sample: MindSample | null;
  phase: Phase | null;
  /** "Bot 2". */
  opponent: string;
}

export interface Line {
  /** The short verb ("Hunting", "Getting a gun"), drawn bold. */
  head: string;
  /** The rest, or "" when the head says it all. */
  detail: string;
}

export const PHASE_WORDS: Record<Phase, string> = { ARM: 'Arming', FIND: 'Hunting', ENGAGE: 'Fighting' };

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

/** A bearing (radians, 0 north, clockwise seen from above) as a compass word. */
export const compass = (radians: number): string => COMPASS[((Math.round(radians / (Math.PI / 4)) % 8) + 8) % 8]!;

/** "just now", "3 s ago", "1 min ago". */
export function ageWords(ms: number): string {
  if (ms < 1500) return 'just now';
  if (ms < 60_000) return `${Math.round(ms / 1000)} s ago`;
  return `${Math.round(ms / 60_000)} min ago`;
}

/** "the west pistol room"; null stays null. */
const the = (place: string | null | undefined): string | null => (place ? `the ${place}` : null);

const join = (...parts: (string | null | false | undefined)[]): string => parts.filter(Boolean).join(' ');

const rounds = (s: MindSample | null): number | null => (s ? s.loaded + s.reserve : null);

function radarWords(r: NonNullable<MindSample['radar']>): string {
  const range = r.range === 'close' ? 'close' : r.range === 'far' ? 'far off' : 'mid-range';
  return r.bearing === null
    ? `radar blip ${range}, direction unclear`
    : `radar blip to the ${compass(r.bearing)}, ${range}`;
}

/**
 * The goal's kind. Rounds recorded before mind.ts knew some of the pilot's goals
 * (sweeps, radar on top, tracking a lost sighting, pre-aims) stored them as
 * `other` with the goal's own words: those still read as their kind.
 */
export const kindOf = (i: IntentEvent): IntentKind => (i.kind === 'other' ? goalKind(i.goal) : i.kind);
/** The gun the goal names, for those older rounds too. */
const itemOf = (i: IntentEvent): string | null => i.item ?? goalItem(i.goal);

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** ✓ passed, ✗ failed (what the tree acts on), ! close to failing, none: a fact, not a check. */
export type Mark = 'yes' | 'no' | 'warn' | null;

/** One question the pilot asks every frame, in its order, with this moment's answer. */
export interface PathStep {
  label: string;
  value: string;
  mark: Mark;
}

/**
 * The pilot's decision tree at a moment (game/ge/pilot.ts PilotDriver.drive),
 * as the branches it took: dead → respawn; the ARM checks (armed, ammo); the
 * opponent in sight → ENGAGE; else FIND (the supply rules, Jev's questions,
 * the track). `steps` are the checks it made, in order; the last one is the
 * branch that decided, and `outcome` is what it chose. A check the recording
 * has no data for is left out, never shown blank.
 */
export interface DecisionPath {
  steps: PathStep[];
  outcome: Line;
  /** Said once, plainly, when the recording predates the state the checks read. */
  note: string | null;
}

const GLYPH: Record<'yes' | 'no' | 'warn', string> = { yes: '✓', no: '✗', warn: '!' };

export const stepText = (s: PathStep): string =>
  s.mark ? join(s.label, GLYPH[s.mark], s.value) : s.value ? `${s.label}: ${s.value}` : s.label;

/** The whole path as one line: "Armed ✓ D5K · Ammo ✓ 30+100 · Opponent: in sight → Firing: aim 4° off". */
export function pathText(p: DecisionPath): string {
  const out = p.outcome.detail ? `${p.outcome.head}: ${p.outcome.detail}` : p.outcome.head;
  const steps = p.steps.map(stepText).join(' · ');
  return [steps ? `${steps} → ${out}` : out, p.note].filter(Boolean).join(' · ');
}

const unarmedWeapon = (s: MindSample): boolean => s.weapon === 'none' || s.weapon === 'slappers';

function armedStep(s: MindSample | null, weak = false): PathStep | null {
  if (!s) return null;
  if (unarmedWeapon(s)) return { label: 'Armed', mark: 'no', value: 'bare hands' };
  // A weak gun is the supply rule's to say (its own step); here it's only marked.
  return { label: 'Armed', mark: weak ? 'warn' : 'yes', value: s.weapon };
}

function ammoStep(s: MindSample | null, low = false): PathStep | null {
  if (!s || unarmedWeapon(s)) return null;
  if (s.loaded + s.reserve <= 0) return { label: 'Ammo', mark: 'no', value: '0' };
  if (s.loaded <= 0) return { label: 'Ammo', mark: 'no', value: `magazine empty, ${s.reserve} spare` };
  return { label: 'Ammo', mark: low ? 'warn' : 'yes', value: `${s.loaded}+${s.reserve}` };
}

/** 0–1 or 0–100, as a whole percentage. */
const percent = (n: number): number => Math.round(n <= 1 ? n * 100 : n);

/**
 * What the bot knows about the opponent: in sight, a belief, a recent sighting,
 * the radar. `radarFirst`: the branch that decided read the radar, so a fresh
 * blip comes before a sighting.
 */
export function opponentWords(s: MindSample, t: number, radarFirst = false): string {
  if (s.opponent !== undefined) return s.opponent ? `${s.opponent.area} · ${s.opponent.summary}` : 'respawning';
  if (s.sees) return 'in sight';
  const b = s.belief;
  const where = b?.area || s.predicted;
  if (b && where) {
    const sure = typeof b.confidence === 'number' ? `${percent(b.confidence)}%` : null;
    return `thinks ${[where, b.floor, sure, b.source && `from ${b.source}`].filter(Boolean).join(', ')}`;
  }
  const seenAge = s.seenT === null ? Infinity : t - s.seenT;
  const radarAge = s.radar ? t - s.radar.t : Infinity;
  const seen = () =>
    `last seen ${ageWords(seenAge)}${s.seenArea ? `, ${s.seenArea}` : ''}${s.heading !== null ? ` heading ${compass(s.heading)}` : ''}`;
  const blip = s.radar && radarAge <= 5000 ? radarWords(s.radar) : null;
  if (radarFirst && blip) return blip;
  if (seenAge < 10_000) return seen();
  if (blip) return blip;
  if (s.seenT !== null) return seen();
  return 'not seen yet';
}

const RADAR_KINDS: ReadonlySet<IntentKind> = new Set(['chase-radar', 'stairs', 'glance', 'on-top']);

function opponentStep(m: MindAt, kind: IntentKind): PathStep | null {
  return m.sample
    ? { label: 'Opponent', mark: null, value: opponentWords(m.sample, m.t, RADAR_KINDS.has(kind)) }
    : null;
}

const FIRE_OUTCOME: Partial<Record<FireReason, Line>> = {
  reaction: { head: 'Reacting', detail: 'just spotted them' },
  pitch: { head: 'Lining up', detail: 'adjusting aim up or down' },
  reloading: { head: 'Holding', detail: 'reloading' },
  switching: { head: 'Holding', detail: 'switching guns' },
  holstered: { head: 'Holding', detail: 'gun put away' },
  'no-ammo': { head: 'Holding', detail: 'no ammo' },
  unarmed: { head: 'Holding', detail: 'no gun' },
};

/** In sight: what the trigger is doing, from the sample. */
function fightOutcome(s: MindSample | null, opp: string): Line {
  const fire = s?.fire ?? null;
  const off = s?.aim != null ? `aim ${s.aim}° off` : '';
  if (fire === 'firing') return { head: 'Firing', detail: off };
  if (fire === 'aim') return { head: 'Lining up', detail: off };
  return (fire && FIRE_OUTCOME[fire]) || { head: 'Closing in', detail: `on ${opp}` };
}

/** "the Klobb, northeast Klobb room"; either part may be missing. */
const where = (item: string | null, dest: string | null): string =>
  [item && `the ${item}`, dest].filter(Boolean).join(', ');

/** The supply rule or Jev's pick that decided, by the intent's reason code (mind.ts intentReason). */
const SUPPLY_WHY = new Map<string, PathStep>([
  ['weak-gun', { label: 'Supply rule', mark: null, value: 'weak gun' }],
  ['low-ammo', { label: 'Supply rule', mark: null, value: 'under one magazine' }],
  ['better-gun-near', { label: 'Supply rule', mark: null, value: 'better gun on the way' }],
  ['armour-near', { label: 'Supply rule', mark: null, value: 'armour on the way' }],
  ['in-room', { label: 'Supply rule', mark: null, value: 'lying in this room' }],
  ['pick-re-arm', { label: 'Jev', mark: null, value: 're-arm first' }],
  ['pick-armour', { label: 'Jev', mark: null, value: 'armour first' }],
  ['pick-cut-off', { label: 'Jev', mark: null, value: 'cut them off' }],
  ['pick-route', { label: 'Jev', mark: null, value: 'follow the trail' }],
  ['track-cold', { label: 'Map control', mark: null, value: 'trail cold' }],
]);

/** The bot's decision path at a moment (see DecisionPath). */
export function decisionPath(m: MindAt, includeOpponentDetails = true): DecisionPath {
  const { intent: i, sample: s, opponent: opp } = m;
  if (!i) {
    const head = m.phase ? PHASE_WORDS[m.phase] : 'Getting ready';
    // Version 1 rounds (#87) kept only the phase: say so once instead of blank checks.
    return {
      steps: [],
      outcome: { head, detail: '' },
      note: !s && m.phase ? 'older recording: only the phase was saved' : null,
    };
  }
  const kind = kindOf(i);
  const path = (outcome: Line, ...steps: (PathStep | null)[]): DecisionPath => ({
    steps: steps.filter((x): x is PathStep => x !== null),
    outcome,
    note: null,
  });
  if (kind === 'respawn' || s?.dead) return path({ head: 'Down', detail: 'waiting to respawn' }, null);
  const item = itemOf(i);
  const dest = i.dest;
  // ARM: the fundamentals come before anything the bot sees.
  switch (kind) {
    case 'start':
      return path({ head: 'Getting ready', detail: 'the round is starting' });
    case 'defend':
      return path({ head: 'Point-blank', detail: `fighting back at ${opp}` }, armedStep(s), ammoStep(s), {
        label: 'Opponent',
        mark: null,
        value: 'point-blank',
      });
    case 'equip':
      return path(
        { head: 'Switching guns', detail: 'to one it carries' },
        s ? { label: 'Armed', mark: 'no', value: 'gun not in hand' } : null,
      );
    case 'rearm':
      return path(
        { head: 'Getting a gun', detail: where(item, dest) },
        s ? armedStep(s) : { label: 'Armed', mark: 'no', value: '' },
      );
    case 'reload':
      return path(
        { head: 'Reloading', detail: '' },
        armedStep(s),
        ammoStep(s) ?? { label: 'Ammo', mark: 'no', value: 'magazine empty' },
      );
    case 'ammo':
      if (i.reason === 'out-of-ammo')
        return path(
          { head: 'Getting ammo', detail: dest ?? '' },
          armedStep(s),
          ammoStep(s) ?? { label: 'Ammo', mark: 'no', value: '0' },
        );
  }
  const armed = armedStep(s, i.reason === 'weak-gun');
  const ammo = ammoStep(s, i.reason === 'low-ammo');
  const seen = includeOpponentDetails ? opponentStep(m, kind) : null;
  // ENGAGE: the opponent in sight.
  switch (kind) {
    case 'engage':
      return path(fightOutcome(s, opp), armed, ammo, seen ?? { label: 'Opponent', mark: null, value: 'in sight' });
    case 'unstick':
      return path({ head: 'Strafing off a wall', detail: 'still firing' }, armed, ammo, seen);
    case 'retreat':
      return path(
        { head: 'Backing off', detail: 'still firing' },
        armed,
        ammo,
        seen,
        s ? { label: 'Health', mark: 'no', value: String(s.health) } : null,
      );
  }
  // FIND: the supply rules and Jev, then the track.
  const why = SUPPLY_WHY.get(i.reason) ?? null;
  const hurt = i.reason === 'hurt' && s ? { label: 'Health', mark: 'no' as const, value: String(s.health) } : null;
  switch (kind) {
    case 'weapon':
      if (i.reason === 'low-ammo' || i.reason === 'out-of-ammo')
        return path({ head: 'Getting ammo', detail: `${where(item, dest)}, for its rounds` }, armed, ammo, seen, why);
      return path({ head: 'Getting a gun', detail: where(item, dest) }, armed, ammo, seen, why);
    case 'ammo':
      return path({ head: 'Getting ammo', detail: dest ?? '' }, armed, ammo, seen, why);
    case 'armour':
      return path({ head: 'Getting armour', detail: dest ?? '' }, armed, ammo, seen, hurt ?? why);
    case 'wait-pickup': {
      const what = /armour/.test(i.goal) ? 'armour' : /D5K/.test(i.goal) ? 'D5K' : 'pickup';
      return path({ head: 'Camping', detail: `near ${dest ?? 'the spawn'}` }, armed, ammo, seen, hurt ?? why, {
        label: `The ${what}`,
        mark: null,
        value: 'not back yet',
      });
    }
    case 'sweep': {
      const what = item ? `the ${item}` : i.goal.endsWith('armour') ? 'the armour' : 'the ammo';
      return path({ head: 'Picking up', detail: what }, armed, ammo, seen, why);
    }
    case 'pursue':
      return path({ head: 'Pursuing', detail: dest ?? '' }, armed, ammo, seen);
    case 'flank':
      return path({ head: 'Flanking', detail: dest ?? '' }, armed, ammo, seen);
    case 'hold':
      return path(
        { head: 'Holding an angle', detail: i.goal.includes('doorway') ? 'opponent covering the door' : (dest ?? '') },
        armed,
        ammo,
        seen,
      );
    case 'opponent-respawn':
      return path({ head: 'Waiting', detail: 'opponent respawning' }, armed, ammo, seen);
    case 'chase-seen':
      return path(
        { head: 'Chasing', detail: dest ? `to ${dest}` : 'the last-seen route' },
        armed,
        ammo,
        seen,
        i.reason === 'pick-route' ? why : null,
      );
    case 'chase-radar':
      return path({ head: 'Following radar', detail: dest ? `to ${dest}` : '' }, armed, ammo, seen);
    case 'stairs':
      return path(
        { head: 'Taking the stairs', detail: dest ? `to ${dest}` : 'radar floor unknown' },
        armed,
        ammo,
        seen,
      );
    case 'glance':
    case 'on-top':
      return path({ head: 'Turning to look', detail: 'radar contact close' }, armed, ammo, seen);
    case 'reacquire':
      return path({ head: 'Tracking', detail: 'where they just went' }, armed, ammo, seen);
    case 'pre-aim':
      return path(
        {
          head: 'Pre-aiming',
          detail: i.reason === 'opening-ahead' ? 'through the opening' : 'the corner they went round',
        },
        armed,
        ammo,
        seen,
      );
    case 'cut-off':
      return path(
        { head: 'Ambushing', detail: dest ? `the armour route at ${dest}` : 'the armour route' },
        armed,
        ammo,
        seen,
        why ?? { label: 'Opponent', mark: null, value: 'trail quiet' },
      );
    case 'search':
      return path(
        { head: 'Searching', detail: i.reason === 'track-cold' ? 'the weapon routes' : 'nearby routes' },
        armed,
        ammo,
        seen,
      );
    default:
      return path({ head: m.phase ? PHASE_WORDS[m.phase] : 'Thinking', detail: i.goal }, armed, ammo, seen);
  }
}

/** A feed line: what happened, and what the code chose because of it. */
export interface RuleWords {
  trigger: string;
  choice: string;
}

/** Context for a feed line: the bot's state then, and what it saw just before. */
export interface RuleContext {
  sample: MindSample | null;
  /** A sight change of this bot's in the second before, if any. */
  sight: Extract<MindEvent, { type: 'sight' }> | null;
  opponent: string;
}

/** The feed's sentence for an intent change (null: not worth a line). */
export function intentRule(i: IntentEvent, c: RuleContext): RuleWords | null {
  const dest = the(i.dest);
  const opp = c.opponent;
  const named = itemOf(i);
  const item = named ? `the ${named}` : 'a gun';
  const at = (d: string | null) => (d ? ` in ${d}` : '');
  const lost = c.sight && !c.sight.seen ? c.sight : null;
  const left = rounds(c.sample);
  switch (kindOf(i)) {
    case 'engage':
      return { trigger: `${opp} in sight`, choice: 'closing in and firing' };
    case 'retreat':
      return { trigger: c.sample ? `Hurt (${c.sample.health} health)` : 'Hurt', choice: 'backing off, still firing' };
    case 'unstick':
      return { trigger: 'Pinned on a wall', choice: 'strafing out, still firing' };
    case 'defend':
      return { trigger: `No ammo, ${opp} right there`, choice: 'fighting back at point-blank' };
    case 'equip':
      return { trigger: 'Bare hands, carrying a gun', choice: 'switching to it' };
    case 'reload':
      return { trigger: 'Magazine empty', choice: 'reloading' };
    case 'rearm':
      return { trigger: 'Unarmed', choice: `re-arming: ${item}${at(dest)}` };
    case 'weapon':
      if (i.reason === 'low-ammo' || i.reason === 'out-of-ammo')
        return {
          trigger:
            i.reason === 'out-of-ammo' ? 'Out of ammo' : left !== null ? `Low on ammo (${left} left)` : 'Low on ammo',
          choice: `${item}${at(dest)}, for its rounds`,
        };
      return {
        trigger:
          i.reason === 'weak-gun'
            ? 'Weak gun'
            : i.reason === 'better-gun-near'
              ? 'Better gun on the way'
              : i.reason === 'pick-re-arm'
                ? 'Jev: re-arm first'
                : i.reason === 'track-cold'
                  ? 'Trail gone cold'
                  : 'Wants a better gun',
        choice: `going for ${item}${at(dest)}`,
      };
    case 'ammo':
      return {
        trigger:
          i.reason === 'out-of-ammo'
            ? 'Out of ammo'
            : i.reason === 'pick-re-arm'
              ? 'Jev: re-arm first'
              : left !== null
                ? `Low on ammo (${left} left)`
                : 'Low on ammo',
        choice: dest ? `ammo at ${dest}` : 'getting ammo',
      };
    case 'armour':
      return {
        trigger:
          i.reason === 'armour-near'
            ? 'Armour on the way'
            : i.reason === 'pick-armour'
              ? 'Jev: armour first'
              : i.reason === 'hurt'
                ? c.sample
                  ? `Hurt (${c.sample.health} health)`
                  : 'Hurt'
                : i.reason === 'track-cold'
                  ? 'Trail gone cold'
                  : 'No armour',
        choice: `body armour${at(dest)}`,
      };
    case 'wait-pickup':
      return {
        trigger: /armour/.test(i.goal) ? 'Armour not back yet' : 'D5K not back yet',
        choice: `waiting near ${dest ?? 'the spawn'}`,
      };
    case 'pursue':
      return { trigger: `${opp}'s current position`, choice: dest ? `pursuing toward ${dest}` : 'pursuing' };
    case 'flank':
      return { trigger: 'Alternate route available', choice: dest ? `flanking toward ${dest}` : 'flanking' };
    case 'hold':
      return {
        trigger: i.goal.includes('doorway') ? 'Opponent covering the door' : `${opp}'s path`,
        choice: 'holding an angle',
      };
    case 'opponent-respawn':
      return { trigger: `${opp} down`, choice: 'waiting for respawn' };
    case 'chase-seen':
      return {
        trigger: lost
          ? `Lost sight of ${opp}${lost.heading !== null ? ` heading ${compass(lost.heading)}` : ''}`
          : i.reason === 'pick-route'
            ? 'Jev: follow the trail'
            : `${opp} seen recently`,
        choice: dest ? `chasing toward ${dest}` : 'chasing',
      };
    case 'chase-radar':
      return {
        trigger: lost ? `Lost sight of ${opp}` : c.sample?.radar ? capital(radarWords(c.sample.radar)) : 'Radar blip',
        choice: dest ? `checking ${dest}` : 'following the radar',
      };
    case 'stairs':
      return { trigger: 'Blip maybe on another floor', choice: dest ? `stairs to ${dest}` : 'taking the stairs' };
    case 'glance':
      return { trigger: 'Close radar blip', choice: 'turning to look' };
    case 'cut-off':
      return {
        trigger: i.reason === 'pick-cut-off' ? 'Jev: cut them off' : 'Trail gone quiet',
        choice: `ambushing the armour route${dest ? ` at ${dest}` : ''}`,
      };
    case 'sweep':
      return {
        trigger: 'Pickup lying in this room',
        choice: `picking up ${named ? item : i.goal.endsWith('armour') ? 'the armour' : 'the ammo'}`,
      };
    case 'on-top':
      return { trigger: 'Radar: right on top', choice: 'turning to look' };
    case 'reacquire':
      return { trigger: `Lost sight of ${opp}`, choice: 'tracking where they went' };
    case 'pre-aim':
      return i.reason === 'opening-ahead'
        ? { trigger: `${opp} beyond the opening`, choice: 'pre-aiming at their position' }
        : { trigger: `${opp} went round a corner`, choice: 'pre-aiming it' };
    case 'search':
      return {
        trigger: i.reason === 'track-cold' ? `Lost track of ${opp}` : 'No floor for the blip',
        choice: i.reason === 'track-cold' ? 'sweeping the weapon routes' : 'checking nearby routes',
      };
    default:
      return null;
  }
}

/** The feed's sentence for the other decisions (null: the panel shows it, the feed doesn't). */
export function eventRule(e: MindEvent, c: RuleContext): RuleWords | null {
  switch (e.type) {
    case 'intent':
      return intentRule(e, c);
    case 'nav':
      return e.what === 'door'
        ? { trigger: 'Door in the way', choice: 'pressing it open' }
        : e.what === 'reroute'
          ? { trigger: 'Blocked twice', choice: dest(e.dest, 'finding another way to') ?? 'finding another way' }
          : { trigger: 'Blocked', choice: 'backing off to try again' };
    case 'supply':
      return e.what === 'weapon'
        ? { trigger: `Picked up the ${e.item ?? 'gun'}`, choice: '' }
        : e.what === 'ammo'
          ? { trigger: 'Picked up ammo', choice: `+${e.amount} rounds` }
          : { trigger: 'Picked up body armour', choice: `armour ${e.amount}` };
    case 'fire':
      // Mid-fight holds that aren't aiming: the rest show in the panel's Trigger row.
      if (e.reason === 'reloading') return { trigger: 'Magazine empty mid-fight', choice: 'holding fire to reload' };
      if (e.reason === 'switching') return { trigger: 'Better gun picked up', choice: 'holding fire to switch' };
      if (e.reason === 'no-ammo') return { trigger: 'Out of ammo mid-fight', choice: 'can’t shoot' };
      return null;
    case 'track':
      return e.stale ? null : { trigger: `Thinks ${c.opponent} is in ${the(e.area)}`, choice: '' };
    default:
      return null;
  }
}

const dest = (place: string | null, words: string): string | null => (place ? `${words} ${the(place)}` : null);
