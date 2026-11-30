import type { Hit } from '../battle-types.ts';
import type { BotSetup, BotStatus, MultiBattleStatus, Strategy } from '../multi-types.ts';
import type { Pilot } from '../types.ts';
import { goalHeadline, hitTime, roundClock } from './battle.ts';
import { h, setText } from './dom.ts';
import { type BotIdentity, type CompareQuestion, botColor, duelHitLine } from './duel.ts';
import type { HeadToHead, SideTally } from './duel-runs.ts';
import { dollars, ordinal, percent } from './format.ts';
import { BOT_PILOTS, type LineUp, botSetup, setupLabel } from './lineup.ts';
import { pilotName } from './sources.ts';

/*
 * The two-bot screen (duel.ts has the arithmetic). The scoreboard is the top
 * of the page: what each bot is doing right now, side by side in its colour,
 * and who it is after. Their answers are one mirrored chart, Bot 1's bars
 * growing left and Bot 2's right from the options between them, so where they
 * disagree shows at a glance. The hit log tells the duel; the head-to-head
 * table sums every two-bot round per pairing. The line-up dialog picks how
 * many bots and who drives each.
 */

/** A part of the page's markup (dojo.html) these views fill; missing markup is a bug, said loudly. */
function part<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} missing`);
  return el;
}

// ── The scoreboard ────────────────────────────────────────────────────────

interface Headline {
  root: HTMLElement;
  who: HTMLElement;
  goal: HTMLElement;
  after: HTMLElement;
  afterName: HTMLElement;
}

export interface Scoreboard {
  setBots(ids: readonly BotIdentity[]): void;
  paint(status: MultiBattleStatus): void;
}

const PHASES: Record<MultiBattleStatus['phase'], string> = {
  booting: 'Starting the game',
  menus: 'In the menus',
  countdown: 'Countdown',
  fighting: 'Fighting',
  finished: 'Round over',
};

export function createScoreboard(root: HTMLElement, clock: HTMLElement, phase: HTMLElement): Scoreboard {
  const cells = [...root.querySelectorAll<HTMLElement>('[data-bot]')].map((cell): Headline => ({
    root: cell,
    who: part<HTMLElement>(cell, '.dj-head-who'),
    goal: part<HTMLElement>(cell, '.dj-head-goal'),
    after: part<HTMLElement>(cell, '.dj-head-after'),
    afterName: part<HTMLElement>(cell, '.dj-head-after b'),
  }));
  let ids: readonly BotIdentity[] = [];
  return {
    setBots(next) {
      ids = next;
      cells.forEach((cell, i) => {
        const id = next[i];
        cell.root.style.setProperty('--bot', botColor(i));
        setText(cell.who, id?.full ?? `Bot ${i + 1}`);
      });
    },
    paint(status) {
      root.dataset.phase = status.phase;
      setText(clock, roundClock(status.roundTimeMs));
      setText(phase, PHASES[status.phase]);
      const bots: readonly BotStatus[] = status.bots ?? [];
      cells.forEach((cell, i) => {
        const bot = bots[i];
        const id = ids[i];
        const fighter = bot ? status.fighters.find((f) => f.slot === bot.slot) : undefined;
        // Each bot's own words, through the same headline rules as one bot's.
        const words = bot
          ? goalHeadline({
              ...status,
              goal: bot.goal,
              fighters: status.fighters.map((f) => ({ ...f, role: f.slot === bot.slot ? 'bot' : 'cpu' })),
            })
          : goalHeadline(status);
        const out = !!fighter?.out && status.phase === 'fighting';
        setText(cell.goal, out ? `Out, ${ordinal(fighter.place ?? 4)}` : words);
        cell.root.dataset.state =
          status.phase === 'finished' && fighter?.place === 1 ? 'won' : fighter?.out ? 'out' : status.phase;
        const target =
          bot?.targetSlot !== null && bot?.targetSlot !== undefined && status.phase === 'fighting' && !fighter?.out
            ? status.fighters.find((f) => f.slot === bot.targetSlot && !f.out)
            : undefined;
        // Kept in the layout either way, so the headline doesn't jump when a target comes and goes.
        cell.after.classList.toggle('is-off', !target);
        if (target) {
          const rival = ids.find((x) => x.slot === target.slot);
          setText(cell.afterName, rival ? `${rival.short} (${rival.name})` : target.name);
          cell.after.style.setProperty('--c', rival ? rival.color : 'var(--text)');
          cell.after.dataset.rival = String(!!rival);
        }
        if (id) cell.root.title = id.full;
      });
    },
  };
}

// ── Their answers, mirrored ───────────────────────────────────────────────

interface CompareRowEls {
  li: HTMLLIElement;
  lPct: HTMLElement;
  lFill: HTMLElement;
  rFill: HTMLElement;
  rPct: HTMLElement;
  name: HTMLElement;
}

interface CompareBlock {
  key: string;
  root: HTMLElement;
  lPick: HTMLElement;
  rPick: HTMLElement;
  rows: Map<string, CompareRowEls>;
  evidence: HTMLElement;
}

export interface CompareView {
  setBots(ids: readonly BotIdentity[]): void;
  /** Each side's answer time, or null with no answer yet. */
  paint(questions: readonly CompareQuestion[], latency: readonly [number | null, number | null]): void;
  empty(say: string): void;
}

const ms = (value: number | null): string => (value === null ? '' : value < 1 ? '<1 ms' : `${Math.round(value)} ms`);

export function createCompareView(card: HTMLElement): CompareView {
  const list = part<HTMLElement>(card, '.dj-cmp-list');
  const note = part<HTMLElement>(card, '.dj-cmp-note');
  const sides = [...card.querySelectorAll<HTMLElement>('.dj-cmp-side')];
  const blocks = new Map<string, CompareBlock>();

  const structure = (q: CompareQuestion): string => `${q.id}|${q.rows.map((r) => r.key).join('|')}`;
  const pct = (value: number | null): string => (value === null ? '–' : percent(value));

  const build = (q: CompareQuestion): CompareBlock => {
    const root = h('section', 'dj-cmp-q');
    const head = h('header', 'dj-cmp-head');
    const lPick = h('span', 'dj-cmp-pick dj-cmp-l');
    const rPick = h('span', 'dj-cmp-pick dj-cmp-r');
    head.append(lPick, h('h3', 'dj-q-label', q.label), rPick);
    const ol = h('ol', 'dj-cmp-rows');
    const rows = new Map<string, CompareRowEls>();
    for (const row of q.rows) {
      const li = h('li', 'dj-cmp-row');
      const lPct = h('span', 'dj-pct');
      const lBar = h('span', 'dj-bar dj-bar-l');
      const lFill = h('i');
      lBar.append(lFill);
      const name = h('span', 'dj-cmp-name', row.label);
      const rBar = h('span', 'dj-bar');
      const rFill = h('i');
      rBar.append(rFill);
      const rPct = h('span', 'dj-pct');
      li.append(lPct, lBar, name, rBar, rPct);
      ol.append(li);
      rows.set(row.key, { li, lPct, lFill, rFill, rPct, name });
    }
    const evidence = h('div', 'dj-route-evidence');
    root.append(head, ol, evidence);
    return { key: structure(q), root, lPick, rPick, rows, evidence };
  };

  return {
    setBots(ids) {
      sides.forEach((side, i) => {
        side.style.setProperty('--bot', botColor(i));
        setText(part(side, 'b'), ids[i]?.short ?? `Bot ${i + 1}`);
        side.title = ids[i]?.full ?? '';
      });
    },
    paint(questions, latency) {
      note.hidden = true;
      list.hidden = false;
      sides.forEach((side, i) => {
        setText(part(side, '.dj-cmp-ms'), ms(latency[i] ?? null));
      });
      const seen = new Set<string>();
      questions.forEach((q, index) => {
        seen.add(q.id);
        let block = blocks.get(q.id);
        if (!block || block.key !== structure(q)) {
          const fresh = build(q);
          if (block) block.root.replaceWith(fresh.root);
          else {
            const after = list.children[index] ?? null;
            list.insertBefore(fresh.root, after);
          }
          block = fresh;
          blocks.set(q.id, block);
        }
        block.root.classList.toggle('is-differ', q.differ);
        setText(block.lPick, q.leftPick ?? '–');
        setText(block.rPick, q.rightPick ?? '–');
        block.evidence.replaceChildren(
          ...[q.leftEvidence, q.rightEvidence].flatMap((lines, i) => {
            if (!lines) return [];
            const side = h('div');
            side.append(h('b', '', `Bot ${i + 1} · evidence sent`), ...lines.map((line) => h('p', '', line)));
            return [side];
          }),
        );
        block.evidence.hidden = !q.leftEvidence && !q.rightEvidence;
        for (const row of q.rows) {
          const els = block.rows.get(row.key);
          if (!els) continue;
          els.li.classList.toggle('is-detailed', !!(row.leftMeaning || row.rightMeaning));
          if (row.leftMeaning || row.rightMeaning) {
            els.name.replaceChildren(
              ...[row.leftMeaning, row.rightMeaning].flatMap((meaning, i) =>
                meaning ? [h('small', '', `Bot ${i + 1}: ${meaning}`)] : [],
              ),
            );
          } else setText(els.name, row.label);
          els.lFill.style.transform = `scaleX(${row.left ?? 0})`;
          els.rFill.style.transform = `scaleX(${row.right ?? 0})`;
          setText(els.lPct, pct(row.left));
          setText(els.rPct, pct(row.right));
          els.li.classList.toggle('is-l', row.leftPicked);
          els.li.classList.toggle('is-r', row.rightPicked);
        }
      });
      for (const [id, block] of blocks) {
        if (seen.has(id)) continue;
        block.root.remove();
        blocks.delete(id);
      }
    },
    empty(say) {
      setText(note, say);
      note.hidden = false;
      list.hidden = true;
      for (const side of sides) setText(part(side, '.dj-cmp-ms'), '');
    },
  };
}

// ── The duel's hits ───────────────────────────────────────────────────────

export const DUEL_HIT_ROWS = 7;

export interface DuelHitLog {
  add(hit: Hit, status: MultiBattleStatus | null, ids: readonly BotIdentity[], animate: boolean): void;
  clear(): void;
}

export function createDuelHitLog(list: HTMLOListElement, empty: HTMLElement): DuelHitLog {
  let shown = 0;
  return {
    add(hit, status, ids, animate) {
      const names = new Map((status?.fighters ?? []).map((f) => [f.slot, f.name]));
      const line = duelHitLine(hit, names, ids);
      const li = h('li', 'dj-hit');
      li.dataset.side = line.side;
      if (line.out) li.classList.add('is-out');
      if (line.by !== null) li.style.setProperty('--by', botColor(line.by));
      if (line.on !== null) li.style.setProperty('--on', botColor(line.on));
      li.append(h('span', 'dj-hit-time', hitTime(hit, status)), h('span', 'dj-hit-text', line.text));
      list.prepend(li);
      shown++;
      while (list.children.length > DUEL_HIT_ROWS) list.lastElementChild?.remove();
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

// ── Head to head ──────────────────────────────────────────────────────────

const one = (n: number): string => (Math.round(n * 10) / 10).toFixed(1);

export function paintHeadToHead(body: HTMLTableSectionElement, empty: HTMLElement, rows: readonly HeadToHead[]): void {
  empty.hidden = rows.length > 0;
  body.replaceChildren(
    ...rows.flatMap((row) => {
      const ahead =
        row.sides[0].placedHigher === row.sides[1].placedHigher
          ? -1
          : row.sides[0].placedHigher > row.sides[1].placedHigher
            ? 0
            : 1;
      return row.sides.map((side: SideTally, i) => {
        const tr = h('tr', i === 0 ? 'dj-h2h-first' : 'dj-h2h-second');
        if (i === ahead) tr.classList.add('is-ahead');
        if (i === 0) {
          const pairing = h('th', 'dj-h2h-pairing');
          pairing.scope = 'rowgroup';
          pairing.rowSpan = 2;
          pairing.append(h('span', '', row.sides[0].label), h('small', '', 'vs'), h('span', '', row.sides[1].label));
          const rounds = h('td', 'num dj-h2h-rounds', String(row.rounds));
          rounds.rowSpan = 2;
          tr.append(pairing, rounds);
        }
        const higher = h('td', 'num dj-h2h-higher');
        higher.append(h('b', '', String(side.placedHigher)), h('small', '', ` of ${row.rounds}`));
        tr.append(
          h('td', 'dj-h2h-side', side.label),
          higher,
          h('td', 'num', one(side.meanPlace)),
          h('td', 'num', one(side.meanHealthLeft)),
          h('td', 'num', one(side.meanHitsOnRival)),
          h('td', 'num', side.jev ? dollars(side.meanCostUsd) : '–'),
        );
        return tr;
      });
    }),
  );
}

// ── The line-up ───────────────────────────────────────────────────────────

export interface LineupDialog {
  open(lineup: LineUp, alonePilot: Pilot, jevOff: string | null): void;
}

/**
 * The line-up dialog: one bot or two, and for each who drives and, for Jev,
 * its strategy (label and one-line blurb). `apply` gets the new line-up only
 * when it differs; the page decides whether that needs a reload.
 */
export function createLineupDialog(
  dialog: HTMLDialogElement,
  strategies: readonly Strategy[],
  counts: readonly number[],
  apply: (lineup: LineUp) => void,
  fixedStrategies = false,
): LineupDialog {
  const form = part<HTMLFormElement>(dialog, 'form');
  const columns = part<HTMLElement>(dialog, '.dj-lu-bots');
  const countBox = part<HTMLElement>(dialog, '.dj-lu-count');
  let current: LineUp | null = null;
  let jevOff: string | null = null;
  let alone: Pilot = 'jev';

  const read = (): LineUp => {
    const data = new FormData(form);
    const count = Number(data.get('count')) === 2 ? 2 : 1;
    const bot = (i: 0 | 1): BotSetup => {
      const was = current?.bots[i] ?? { pilot: 'jev' };
      const pilot = BOT_PILOTS.find((p) => p === data.get(`pilot-${i}`)) ?? was.pilot;
      if (fixedStrategies && pilot !== 'script') return botSetup(pilot, null);
      const strategy = String(data.get(`strategy-${i}`) ?? (fixedStrategies ? 'rules' : was.strategy) ?? '');
      return botSetup(pilot, strategies.some((s) => s.id === strategy) ? strategy : was.strategy);
    };
    return { count, bots: [bot(0), bot(1)] };
  };

  const render = (lineup: LineUp): void => {
    dialog.dataset.count = String(lineup.count);
    const columnsFor = lineup.count >= 2 ? [0, 1] : [0];
    columns.replaceChildren(
      ...columnsFor.map((i) => {
        const setup = i === 0 ? lineup.bots[0] : lineup.bots[1];
        const col = h('fieldset', 'dj-lu-bot');
        col.style.setProperty('--bot', botColor(i));
        const legend = h('legend');
        legend.append(
          h('b', '', lineup.count >= 2 ? `Bot ${i + 1}` : 'The bot'),
          h('span', '', lineup.count >= 2 ? setupLabel(setup, strategies) : 'Who drives is set in the header'),
        );
        col.append(legend);
        if (lineup.count >= 2) {
          const pilots = h('div', 'dj-lu-pilots');
          pilots.setAttribute('role', 'radiogroup');
          pilots.setAttribute('aria-label', `Who drives Bot ${i + 1}`);
          for (const pilot of BOT_PILOTS) {
            const label = h('label', 'dj-pilot');
            label.style.setProperty('--pilot', `var(--src-${pilot})`);
            const input = h('input');
            input.type = 'radio';
            input.name = `pilot-${i}`;
            input.value = pilot;
            input.checked = setup.pilot === pilot;
            const off = pilot === 'jev' ? jevOff : null;
            input.disabled = !!off;
            if (off) label.title = off;
            const name = fixedStrategies && pilot === 'script' ? 'Fixed strategy' : pilotName(pilot, true);
            label.append(input, h('span', '', name));
            pilots.append(label);
          }
          col.append(pilots);
        }
        const driver = lineup.count >= 2 ? setup.pilot : alone;
        if (fixedStrategies && driver !== 'script') {
          if (driver === 'jev')
            col.append(h('p', 'dj-lu-k', 'Jev can switch between the four strategies during the round.'));
          return col;
        }
        const enabled = fixedStrategies || driver === 'jev';
        const title = fixedStrategies ? 'Fixed strategy' : "Jev's strategy";
        const list = h('div', 'dj-lu-strategies');
        list.setAttribute('role', 'radiogroup');
        list.setAttribute('aria-label', `${title}${lineup.count >= 2 ? ` for Bot ${i + 1}` : ''}`);
        list.dataset.off = String(!enabled);
        list.append(h('p', 'dj-lu-k', enabled ? title : "Jev's strategy (only when Jev drives)"));
        for (const strategy of strategies) {
          const label = h('label', 'dj-lu-strategy');
          const input = h('input');
          input.type = 'radio';
          input.name = `strategy-${i}`;
          input.value = strategy.id;
          input.checked = (setup.strategy ?? (fixedStrategies ? 'rules' : null)) === strategy.id;
          input.disabled = !enabled;
          const text = h('span');
          text.append(h('b', '', strategy.label), h('span', '', strategy.blurb));
          label.append(input, text);
          list.append(label);
        }
        col.append(list);
        return col;
      }),
    );
    for (const input of countBox.querySelectorAll<HTMLInputElement>('input[name="count"]')) {
      input.checked = Number(input.value) === lineup.count;
      input.disabled = !counts.includes(Number(input.value));
    }
  };

  form.addEventListener('change', () => render(read()));
  form.addEventListener('submit', (event) => {
    const submitter = event instanceof SubmitEvent ? event.submitter : null;
    if (!(submitter instanceof HTMLButtonElement) || submitter.value !== 'use') return;
    const next = read();
    if (current && JSON.stringify(next) !== JSON.stringify(current)) apply(next);
  });

  return {
    open(lineup, alonePilot, off) {
      current = lineup;
      alone = alonePilot;
      jevOff = off;
      render(lineup);
      dialog.showModal();
    },
  };
}
