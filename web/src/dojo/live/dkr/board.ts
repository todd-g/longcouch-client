/*
 * The health board beside the arena (/dojo/live?game=dkr), and the tag on
 * each quarter of the split-screen video ("P1 ▮ Easy").
 *
 * One row per CouchBot: its face in a ring of its player's colour with its
 * player chip, "CouchBot · Unfair" and its bars, its character, its bananas
 * (the count and eight pips, as the game counts them), its floor and what's
 * happening to it in plain words. Karts still in rank by bananas left; a kart
 * that's out drops below them with its place. Rows slide when the order
 * changes. The level's name opens how it plays, and "Play this one" opens the
 * Jump in sheet at that level (jump.ts).
 */
import { levelName } from '../../../couchbots/levels.ts';
import { bars, face } from '../../../couchbots/marks.ts';
import { h, reducedMotion, setText } from '../../ui/dom.ts';
import { ordinal } from '../kart/words.ts';
import { playerColor } from '../standings.ts';
import { BANANAS, type DkrSeat, type Slot, type Standing, floorName } from './battle.ts';

interface Row {
  el: HTMLLIElement;
  rank: HTMLElement;
  count: HTMLElement;
  said: HTMLElement;
  pips: HTMLElement[];
  doing: HTMLElement;
  tab: HTMLElement;
  shown: { bananas: number };
}

export interface HealthBoard {
  /** `quiet`: no flourishes (a new battle, a seek, a loop). */
  paint(rows: readonly Standing[], quiet: boolean): void;
}

const bump = (el: HTMLElement, className: string): void => {
  if (reducedMotion()) return;
  el.classList.remove(className);
  void el.offsetWidth;
  el.classList.add(className);
};

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What's happening to a kart, in a few words: "Dropping off a ledge, away from Hard". */
export function doingWords(s: Standing, name: (slot: Slot) => string): string {
  if (s.outPlace !== null) return `Out · ${ordinal(s.outPlace)}`;
  if (s.won) return 'Last kart standing';
  const floor = capital(floorName(s.floor));
  const away = s.escaping?.chaser != null ? `, away from ${name(s.escaping.chaser)}` : '';
  if (s.escaping?.kind === 'drop') return `${floor} · Dropping off a ledge${away}`;
  if (s.escaping?.kind === 'ramp') return `${floor} · Taking a ramp${away}`;
  if (s.escaping) return `${floor} · Ducking round a corner${away}`;
  if (s.hitBy)
    return `${floor} · ${s.hitBy.by === null || s.hitBy.by === s.slot ? 'Hit' : `Hit by ${name(s.hitBy.by)}`}`;
  return floor;
}

export function mountHealthBoard(list: HTMLOListElement, quads: HTMLElement, seats: readonly DkrSeat[]): HealthBoard {
  list.replaceChildren();
  quads.replaceChildren();
  const rows = new Map<Slot, Row>();
  const name = (slot: Slot): string => seats.find((s) => s.slot === slot)?.name ?? `P${slot + 1}`;
  for (const seat of seats) {
    const el = h('li', 'dl-row dl-drow');
    el.style.setProperty('--seat', playerColor(seat.player));
    el.dataset.slot = String(seat.slot);
    const rank = h('span', 'dl-rank');
    const mark = h('span', 'dl-face');
    // SAFETY: face() and bars() are the shared module's SVG from our own constants.
    mark.innerHTML = face(seat.level);
    mark.append(h('span', 'dl-chip', `P${seat.player}`));
    const who = h('span', 'dl-who');
    const level = h('button', 'dl-who-name dl-who-how', `CouchBot · ${levelName(seat.level)}`);
    level.type = 'button';
    level.title = 'How it plays';
    level.dataset.how = seat.level;
    level.dataset.howFrom = 'row';
    who.append(level);
    who.insertAdjacentHTML('beforeend', bars(seat.level));
    who.append(h('span', 'dl-as', `as ${seat.character}`));
    // Bananas: the count over eight pips.
    const box = h('span', 'dl-dbananas');
    const line = h('span', 'dl-dcount');
    const count = h('b');
    const said = h('span', 'dl-sr');
    line.append(h('i', 'dl-banana'), count, said);
    const pipBox = h('span', 'dl-dpips');
    pipBox.setAttribute('aria-hidden', 'true');
    const pips = Array.from({ length: BANANAS }, () => h('i'));
    pipBox.append(...pips);
    box.append(line, pipBox);
    const now = h('span', 'dl-now');
    const doing = h('span', 'dl-doing');
    now.append(doing);
    const play = h('button', 'dl-play-one', 'Play this one');
    play.type = 'button';
    play.dataset.jump = seat.level;
    play.dataset.jumpFrom = 'row';
    play.setAttribute('aria-label', `Play CouchBot · ${levelName(seat.level)}`);
    el.append(rank, mark, who, box, now, play);
    list.append(el);

    // Its quarter of the split screen: P1 top left, P2 top right, P3 bottom left, P4 bottom right.
    const quad = h('div', 'dl-quad');
    quad.dataset.view = String(seat.player - 1);
    quad.style.setProperty('--seat', playerColor(seat.player));
    const tab = h('div', 'dl-qtab');
    const tag = h('span', 'dl-qwho', `P${seat.player}`);
    tag.insertAdjacentHTML('beforeend', bars(seat.level));
    tag.append(h('span', 'dl-qname', levelName(seat.level)));
    tab.append(tag);
    quad.append(tab);
    quads.append(quad);
    rows.set(seat.slot, { el, rank, count, said, pips, doing, tab, shown: { bananas: BANANAS } });
  }
  let shownOrder = '';

  return {
    paint(states, quiet) {
      for (const s of states) {
        const row = rows.get(s.slot);
        if (!row) continue;
        setText(row.count, String(s.bananas));
        setText(row.said, ` bananas left`);
        row.pips.forEach((pip, i) => pip.classList.toggle('dl-on', i < s.bananas));
        setText(row.doing, doingWords(s, name));
        row.el.classList.toggle('dl-out', s.outPlace !== null);
        row.el.classList.toggle('dl-won', s.won);
        row.tab.classList.toggle('dl-qout', s.outPlace !== null);
        if (!quiet && s.bananas < row.shown.bananas) bump(row.el, 'dl-flash');
        row.shown.bananas = s.bananas;
      }
      const key = states.map((s) => s.slot).join(',');
      if (key === shownOrder) return;
      // Re-rank, and slide each row from where it was (FLIP).
      const before = new Map([...rows.values()].map((r) => [r.el, r.el.getBoundingClientRect().top]));
      states.forEach((s, i) => {
        const row = rows.get(s.slot);
        if (!row) return;
        setText(row.rank, String(s.outPlace ?? i + 1));
        list.append(row.el);
      });
      if (shownOrder && !quiet && !reducedMotion())
        for (const [el, top] of before) {
          const dy = top - el.getBoundingClientRect().top;
          if (dy)
            el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
              duration: 650,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            });
        }
      shownOrder = key;
    },
  };
}
