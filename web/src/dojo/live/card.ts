import { setText } from '../ui/dom.ts';
import type { MindSample } from './mind.ts';
import { type IntentEvent, type MindAt, decisionPath, intentRule, kindOf, stepText } from './words.ts';

interface Stats {
  weapon: string;
  ammo: string;
  health: number | null;
  armour: number | null;
  room: string;
}

interface Target extends Stats {
  slot: number;
  facing: string;
  movement: string;
}

interface MindCard {
  self: Stats;
  target: Target | null;
  reason: string;
  action: string;
  down: boolean;
}

type CardMoment = Omit<MindAt, 'sample' | 'opponent'> & { botVersion?: number | undefined };

const currentRoom = (sample: MindSample | null): string => {
  const room = sample?.opponent?.area ?? (sample?.sees ? sample.seenArea : null);
  return room && room !== 'unknown' ? room : '';
};

const stats = (sample: MindSample | null, health: number | undefined, room: string): Stats => ({
  weapon: sample?.weapon === 'none' ? 'Bare hands' : (sample?.weapon ?? ''),
  ammo: sample ? `${sample.loaded}+${sample.reserve}` : '',
  health: sample?.health ?? health ?? null,
  armour: sample?.armour ?? null,
  room,
});

/** Current target, including two-seat recordings that did not store the target's slot. */
function targetSlot(slot: number, sample: MindSample | null, seats: number): number | null {
  const target = sample?.opponentSlot ?? (seats === 2 ? 1 - slot : null);
  return target !== null && target >= 0 && target < seats && target !== slot ? target : null;
}

const FACING = new Map([
  ['away', 'facing away'],
  ['us', 'facing you'],
  ['toward us', 'facing you'],
  ['across us', 'facing across'],
]);

/** Facing and movement relative to this bot were only saved in the split-screen summary. */
function targetDetails(summary: string): Pick<Target, 'facing' | 'movement'> {
  const facing = /\bfacing (away|toward us|across us|us)\b/.exec(summary)?.[1];
  const movement = /\bmoving (north(?:east|west)?|south(?:east|west)?|east|west)\b/.exec(summary)?.[1];
  return {
    facing: FACING.get(facing ?? '') ?? '',
    movement: movement ?? (/\bstationary\b/.test(summary) ? 'still' : ''),
  };
}

export function cardRooms(samples: readonly (MindSample | null)[]): string[] {
  const rooms = samples.map(() => '');
  const observedAt = samples.map(() => -Infinity);
  for (const [slot, sample] of samples.entries()) {
    if (!sample) continue;
    const target = targetSlot(slot, sample, samples.length);
    const room = currentRoom(sample);
    if (target === null || !room || sample.t <= observedAt[target]!) continue;
    // Use the newest direct observation when several bots are looking at the same seat.
    rooms[target] = room;
    observedAt[target] = sample.t;
  }
  return rooms;
}

/** `names`: what the page calls each slot ("Hard"); "Bot 2" without. */
export function mindCard(
  m: CardMoment,
  slot: number,
  samples: readonly (MindSample | null)[],
  health: readonly (number | undefined)[],
  rooms: readonly string[],
  names: readonly string[] = [],
): MindCard {
  const sample = samples[slot] ?? null;
  const own = stats(sample, health[slot], rooms[slot] ?? '');
  const chosen = targetSlot(slot, sample, samples.length);
  const target =
    chosen === null
      ? null
      : {
          slot: chosen,
          ...stats(samples[chosen] ?? null, health[chosen], currentRoom(sample) || (rooms[chosen] ?? '')),
          ...targetDetails(sample?.opponent?.summary ?? ''),
        };
  const kind = m.intent ? kindOf(m.intent) : null;
  const down = kind === 'respawn' || (sample?.dead ?? own.health === 0);
  if (down) return { self: own, target, reason: '', action: 'DOWN · respawning', down };

  const opponent = target ? (names[target.slot] ?? `Bot ${target.slot + 1}`) : 'the opponent';
  const path = decisionPath({ ...m, sample, opponent }, false);
  // Passed checks and the opponent's HUD already have their own rows. Keep the branch that decided.
  const branch = path.steps.filter((step) => step.label !== 'Armed' && step.label !== 'Ammo').at(-1);
  const reason = branch
    ? stepText(branch)
    : m.intent
      ? decisionReason(m.intent, sample, opponent, m.botVersion === 8 && samples.length > 2)
      : (path.note ?? '');
  const head = kind === 'engage' ? 'Engaging' : path.outcome.head;
  const detail = kind === 'engage' ? '' : kind === 'pursue' && target ? opponent : path.outcome.detail;
  const action = `${head.toUpperCase()}${detail ? ` · ${detail}` : ''}`;
  return { self: own, target, reason, action, down };
}

function decisionReason(
  intent: IntentEvent,
  sample: MindSample | null,
  opponent: string,
  nearestInV8: boolean,
): string {
  switch (kindOf(intent)) {
    case 'pursue':
      if (sample?.sees) return 'Target in sight';
      // V8 picks visible opponents first, then the nearest living opponent (Perception.update).
      return nearestInV8 && sample?.opponentSlot !== undefined ? 'Nearest opponent' : '';
    case 'hold':
      return intent.goal === 'Holding an angle to break the chase' ? 'Breaking a stalled chase' : '';
    case 'glance':
    case 'opponent-respawn':
      return '';
    default:
      return intentRule(intent, { sample: null, sight: null, opponent })?.trigger ?? '';
  }
}

const SHORT_WEAPONS = new Map([
  ['D5K Deutsche', 'D5K'],
  ['silenced PP7', 'PP7 (s)'],
  ['silenced D5K', 'D5K (s)'],
  ['KF7 Soviet', 'KF7'],
  ['Bare hands', 'Hands'],
  ['slappers', 'Hands'],
]);

/** Short callouts for the table, keyed by the recorded Temple room names. */
const SHORT_ROOMS = new Map([
  ['east D5K stairs', 'E D5K stairs'],
  ['armour passage', 'armour hall'],
  ['lower east passage', 'lower E hall'],
  ['lower central D5K room', 'lower D5K'],
  ['south central stairs', 'S centre stairs'],
  ['southeast stairs', 'SE stairs'],
  ['southwest stairs', 'SW stairs'],
  ['upper southeast passage', 'upper SE hall'],
  ['upper southwest passage', 'upper SW hall'],
  ['upper central gallery', 'gallery'],
  ['west south stairs', 'W south stairs'],
  ['west pistol room', 'W pistols'],
  ['west middle stairs', 'W mid stairs'],
  ['northwest DD44 room', 'NW DD44'],
  ['lower northwest stairs', 'lower NW stairs'],
  ['upper northwest stairs', 'upper NW stairs'],
  ['upper northeast stairs', 'upper NE stairs'],
  ['northeast Klobb room', 'NE Klobb'],
  ['upper east hall', 'upper E hall'],
  ['upper east corner', 'upper E corner'],
  ['upper east DD44 room', 'upper E DD44'],
  ['east middle stairs', 'E mid stairs'],
  ['Temple passage', 'passage'],
]);

const DIRECTIONS = new Map([
  ['north', '↑'],
  ['northeast', '↗'],
  ['east', '→'],
  ['southeast', '↘'],
  ['south', '↓'],
  ['southwest', '↙'],
  ['west', '←'],
  ['northwest', '↖'],
  ['still', '•'],
]);

function titledText(el: HTMLElement, text: string, title = text): void {
  setText(el, text);
  if (el.title !== title) el.title = title;
}

function tableRow(row: HTMLElement) {
  const who = row.querySelector('th')!;
  const weapon = row.querySelector<HTMLElement>('.dl-cell-weapon')!;
  const ammo = row.querySelector<HTMLElement>('.dl-cell-ammo')!;
  const hp = row.querySelector<HTMLElement>('.dl-cell-hp')!;
  const room = row.querySelector<HTMLElement>('.dl-cell-room')!;
  return (name: string, stats: Stats | null): void => {
    setText(who, name);
    const weaponName = stats?.weapon ?? '';
    const roomName = stats?.room ?? '';
    titledText(weapon, SHORT_WEAPONS.get(weaponName) ?? weaponName, weaponName);
    titledText(ammo, stats?.ammo ?? '');
    const health = stats?.health;
    const armour = stats?.armour;
    titledText(
      hp,
      health == null ? '' : armour ? `${health}/${armour}` : String(health),
      health == null ? '' : `Health ${health}${armour == null ? '' : `, armour ${armour}`}`,
    );
    titledText(room, SHORT_ROOMS.get(roomName) ?? roomName, roomName);
  };
}

function vital(track: HTMLElement, name: string) {
  const label = track.querySelector('span')!;
  return (value: number | null): void => {
    const text = value === null ? '' : `${name} ${value}`;
    if (label.textContent === text) return;
    setText(label, text);
    track.style.setProperty('--fill', `${value ?? 0}%`);
  };
}

export function mountMindCard(template: HTMLTemplateElement, slot: number) {
  const panel = template.content.querySelector('article')?.cloneNode(true);
  if (!(panel instanceof HTMLElement)) throw Error('Invalid Live bot card template');
  const get = (selector: string): HTMLElement => panel.querySelector(selector)!;
  let names: readonly string[] = [];
  let name = `Bot ${slot + 1}`;
  const who = get('.dl-mind-who');
  who.id = `dl-who-${slot}`;
  setText(who, name);
  panel.setAttribute('aria-labelledby', who.id);
  panel.dataset.bot = String(slot);
  panel.style.setProperty('--bot', `var(--bot${slot + 1})`);
  const health = get('.dl-health');
  const paintHealth = vital(health, 'Health');
  const paintArmour = vital(get('.dl-armour'), 'Armour');
  const selfRow = tableRow(get('.dl-mind-self'));
  const target = get('.dl-mind-target');
  const targetRow = tableRow(target);
  const facing = get('.dl-facing');
  const motion = get('.dl-motion');
  const reason = get('.dl-mind-reason');
  const jev = get('.dl-mind-jev');
  const action = get('.dl-mind-action');
  const score = get('.dl-mind-score b');
  let targetSeat: number | undefined;
  setText(score, '0');
  selfRow(name, null);

  return {
    panel,
    label: get('.dl-mind-label'),
    /** What the page calls each slot, this one included. */
    setNames(next: readonly string[]): void {
      names = next;
      name = next[slot] ?? `Bot ${slot + 1}`;
      setText(who, name);
      selfRow(name, null);
      targetSeat = undefined;
    },
    paint(fields: MindCard, kills: number, jevText: string): void {
      panel.toggleAttribute('data-down', fields.down);
      const hp = fields.self.health ?? 100;
      const healthLevel = fields.down || hp < 35 ? 'bad' : hp < 70 ? 'warn' : 'ok';
      if (health.dataset.level !== healthLevel) health.dataset.level = healthLevel;
      paintHealth(fields.self.health);
      paintArmour(fields.self.armour);
      const rival = fields.target;
      if (rival?.slot !== targetSeat) {
        targetSeat = rival?.slot;
        target.style.color = rival ? `var(--bot${rival.slot + 1})` : '';
      }
      selfRow(name, fields.self);
      targetRow(rival ? `→ ${names[rival.slot] ?? `Bot ${rival.slot + 1}`}` : '', rival);
      setText(facing, rival?.facing ?? '');
      const direction = rival?.movement ?? '';
      titledText(motion, DIRECTIONS.get(direction) ?? '', direction);
      if (motion.getAttribute('aria-label') !== direction) motion.setAttribute('aria-label', direction);
      titledText(reason, fields.reason);
      titledText(jev, jevText);
      titledText(action, fields.action);
      setText(score, String(kills));
    },
  };
}
