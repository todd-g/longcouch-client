import type { BattleStatus, Fighter, Hit } from '../battle-types.ts';
import type { BattleRecord } from './battle-runs.ts';
import { pilotRecords } from './battle-runs.ts';
import {
  type HitLine,
  botOf,
  fighterColors,
  fighterOrder,
  goalHeadline,
  healthPips,
  hitLine,
  hitTime,
  roundClock,
  weaponColor,
  weaponLabel,
} from './battle.ts';
import { h, setText } from './dom.ts';
import { type BotIdentity, duelColors, duelOrder } from './duel.ts';
import type { MultiBattleStatus } from '../multi-types.ts';
import { dollars, ordinal } from './format.ts';
import { SOURCE_COLORS, pilotName } from './sources.ts';
import { when } from './views.ts';

// ── The fighters: the battle's lower third ────────────────────────────────

interface FighterRow {
  li: HTMLLIElement;
  name: HTMLElement;
  /** Two bots: a mark per bot that's after this kart. */
  aims: HTMLElement;
  aimKey: string;
  pips: HTMLElement;
  pipCount: number;
  lit: number;
  weapon: HTMLElement;
  weaponText: HTMLElement;
  state: HTMLElement;
}

export interface BattleStripFields {
  root: HTMLElement;
  goal: HTMLElement;
  clock: HTMLElement;
  phase: HTMLElement;
  list: HTMLOListElement;
  arena: HTMLElement;
}

export interface BattleStrip {
  paint(status: MultiBattleStatus): void;
  /** Two bots: rows and marks name and colour each bot (null: one bot, as before). */
  setDuel(ids: readonly BotIdentity[] | null): void;
  clear(): void;
}

const PHASES: Record<BattleStatus['phase'], string> = {
  booting: 'Starting the game',
  menus: 'In the menus',
  countdown: 'Countdown',
  fighting: 'Fighting',
  finished: 'Round over',
};

export function createBattleStrip(f: BattleStripFields): BattleStrip {
  const rows = new Map<number, FighterRow>();
  let order = '';
  let duel: readonly BotIdentity[] | null = null;

  const build = (fighter: Fighter): FighterRow => {
    const li = h('li', 'dj-fighter');
    const name = h('span', 'dj-f-name');
    const label = h('b', '', fighter.name);
    name.append(label);
    const id = duel?.find((b) => b.slot === fighter.slot);
    if (id) {
      const chip = h('span', 'dj-chip dj-chip-duel', `${id.name} · ${id.short}`);
      chip.title = id.full;
      chip.style.setProperty('--bot', id.color);
      name.append(chip);
    } else if (fighter.role === 'bot') name.append(h('span', 'dj-chip dj-chip-bot', 'Bot'));
    name.append(h('span', 'dj-chip dj-chip-target', 'Target'));
    const aims = h('span', 'dj-aims');
    name.append(aims);
    const pips = h('span', 'dj-pips');
    pips.setAttribute('role', 'img');
    const weapon = h('span', 'dj-f-weapon');
    const weaponText = h('span');
    weapon.append(weaponText);
    const state = h('span', 'dj-f-state');
    li.append(name, pips, weapon, state);
    return { li, name: label, aims, aimKey: '', pips, pipCount: 0, lit: -1, weapon, weaponText, state };
  };

  return {
    paint(status) {
      f.root.dataset.phase = status.phase;
      f.root.dataset.won = String(status.phase === 'finished' && botOf(status.fighters)?.place === 1);
      setText(f.goal, goalHeadline(status));
      setText(f.clock, roundClock(status.roundTimeMs));
      setText(f.phase, PHASES[status.phase]);
      setText(f.arena, status.arena);
      const bots = status.bots ?? [];
      const sorted = duel
        ? duelOrder(
            status.fighters,
            duel.map((b) => b.slot),
          )
        : fighterOrder(status.fighters);
      const colors = duel ? duelColors(status.fighters, duel) : fighterColors(status.fighters);
      const key =
        sorted.map((x) => `${x.slot}:${x.name}:${x.role}`).join('|') +
        (duel ? `#${duel.map((b) => b.full).join('|')}` : '');
      if (key !== order) {
        order = key;
        rows.clear();
        f.list.replaceChildren(
          ...sorted.map((fighter) => {
            const row = build(fighter);
            rows.set(fighter.slot, row);
            row.li.style.setProperty('--kart', colors.get(fighter.slot) ?? '#a0a8b8');
            return row.li;
          }),
        );
      }
      for (const fighter of sorted) {
        const row = rows.get(fighter.slot);
        if (!row) continue;
        row.li.dataset.role = fighter.role;
        if (duel) {
          // Each bot that's after this kart marks it in its own colour.
          const after = fighter.out
            ? []
            : duel.filter((id) => bots.find((b) => b.slot === id.slot)?.targetSlot === fighter.slot);
          const aimKey = after.map((id) => id.index).join(',');
          if (aimKey !== row.aimKey) {
            row.aimKey = aimKey;
            row.aims.replaceChildren(
              ...after.map((id) => {
                const aim = h('span', 'dj-aim', String(id.index + 1));
                aim.style.setProperty('--bot', id.color);
                aim.title = `${id.full} is after this kart`;
                aim.setAttribute('aria-label', `${id.name}'s target`);
                return aim;
              }),
            );
          }
          row.li.dataset.duelBot = String(duel.findIndex((id) => id.slot === fighter.slot));
        } else row.li.classList.toggle('is-target', status.targetSlot === fighter.slot && !fighter.out);
        row.li.classList.toggle('is-out', fighter.out);
        const pips = healthPips(fighter.health, fighter.maxHealth);
        if (pips.total !== row.pipCount) {
          row.pips.replaceChildren(...Array.from({ length: pips.total }, () => h('i')));
          row.pipCount = pips.total;
          row.lit = -1;
        }
        if (pips.lit !== row.lit) {
          [...row.pips.children].forEach((pip, i) => pip.classList.toggle('is-lit', i < pips.lit));
          row.lit = pips.lit;
        }
        row.pips.dataset.level = pips.level;
        row.pips.setAttribute('aria-label', `${fighter.health} of ${fighter.maxHealth} health`);
        setText(row.weaponText, fighter.out ? '' : weaponLabel(fighter.weapon, fighter.ammo));
        const swatch = weaponColor(fighter.weapon);
        row.weapon.classList.toggle('is-empty', !swatch || fighter.out);
        if (swatch) row.weapon.style.setProperty('--weapon', swatch);
        const state = fighter.out
          ? fighter.place
            ? `Out · ${ordinal(fighter.place)}`
            : 'Out'
          : fighter.place
            ? ordinal(fighter.place)
            : fighter.shielded
              ? 'Shield'
              : '';
        setText(row.state, state);
        row.state.dataset.state = fighter.out ? 'out' : fighter.place === 1 ? 'won' : fighter.shielded ? 'shield' : '';
      }
    },
    setDuel(ids) {
      duel = ids;
      order = '';
    },
    clear() {
      order = '';
      rows.clear();
      f.list.replaceChildren();
    },
  };
}

// ── Hits ──────────────────────────────────────────────────────────────────

export const HIT_ROWS = 8;

export interface HitLog {
  add(hit: Hit, status: BattleStatus | null, animate: boolean): void;
  clear(): void;
}

export function createHitLog(list: HTMLOListElement, empty: HTMLElement): HitLog {
  let shown = 0;
  return {
    add(hit, status, animate) {
      const fighters = status?.fighters ?? [];
      const names = new Map(fighters.map((f) => [f.slot, f.name]));
      const bot = fighters.find((f) => f.role === 'bot')?.slot ?? null;
      const line: HitLine = hitLine(hit, names, bot);
      const li = h('li', 'dj-hit');
      li.dataset.side = line.side;
      if (line.out) li.classList.add('is-out');
      li.append(h('span', 'dj-hit-time', hitTime(hit, status)), h('span', 'dj-hit-text', line.text));
      list.prepend(li);
      shown++;
      while (list.children.length > HIT_ROWS) list.lastElementChild?.remove();
      empty.hidden = shown > 0;
      if (animate) li.animate([{ backgroundColor: 'rgba(232,236,241,0.12)' }, { backgroundColor: 'transparent' }], 700);
    },
    clear() {
      shown = 0;
      list.replaceChildren();
      empty.hidden = false;
    },
  };
}

// ── Battles table ─────────────────────────────────────────────────────────

export function paintBattles(
  body: HTMLTableSectionElement,
  empty: HTMLElement,
  summary: HTMLElement,
  records: readonly BattleRecord[],
  practice: boolean,
): void {
  empty.hidden = records.length > 0;
  const tally = pilotRecords(records, practice);
  summary.hidden = !tally.length;
  summary.replaceChildren(
    ...tally.map((p) => {
      const li = h('li');
      li.style.setProperty('--pilot', SOURCE_COLORS[p.pilot]);
      li.append(
        h('b', '', pilotName(p.pilot, true)),
        h('span', '', `${p.wins} of ${p.rounds} won`),
        h('span', '', `typical place ${p.meanPlace.toFixed(1)}`),
        h('span', '', `${p.meanLanded.toFixed(1)} hits a round`),
      );
      return li;
    }),
  );
  body.replaceChildren(
    ...records.map((r) => {
      const tr = h('tr');
      if (r.place === 1) tr.classList.add('is-won');
      tr.style.setProperty('--pilot', SOURCE_COLORS[r.pilot]);
      const arena = h('td', '', r.arena);
      if (r.practice) arena.append(h('span', 'dj-tag', 'practice'));
      tr.append(
        h('td', 'dj-run-pilot', pilotName(r.pilot, true)),
        arena,
        h('td', 'num dj-place', `${ordinal(r.place)} of ${r.fighters}`),
        h('td', 'num', roundClock(r.roundTimeMs)),
        h('td', 'num', `${r.healthLeft} / ${r.maxHealth}`),
        h('td', 'num', `${r.hitsLanded} / ${r.hitsTaken}`),
        h('td', 'num', String(r.shotsFired)),
        h('td', 'num', r.pilot === 'human' ? '–' : r.decisionsPerSecond.toFixed(1)),
        h('td', 'num', r.pilot === 'jev' ? `${Math.round(r.medianLatencyMs)} ms` : '–'),
        h('td', 'num', r.pilot === 'jev' ? dollars(r.estCostUsd) : '–'),
        h('td', 'num dj-run-when', when(r.at)),
      );
      return tr;
    }),
  );
}
