/*
 * The race-order tower beside the map (/dojo/live?game=mk64), and the tag on
 * each quarter of the split-screen video ("P1 ▮ Easy"). One row per CouchBot,
 * in race order: its face in a ring of its player's colour with its player
 * chip, "CouchBot · Unfair" and its bars in the text colour, its character,
 * its lap, its gap to the leader, its item, and what it's doing in plain
 * words. Rows slide when the order changes. The level's name opens how it
 * plays, and "Play this one" opens the Jump in sheet at that level (jump.ts).
 */
import { levelName } from '../../../couchbots/levels.ts';
import { bars, face } from '../../../couchbots/marks.ts';
import { h, reducedMotion, setText } from '../../ui/dom.ts';
import { playerColor } from '../standings.ts';
import { ITEM_COUNT, itemIcon } from './items.ts';
import type { TowerRow } from './race.ts';
import { type KartSeat, itemWords } from './words.ts';

interface Row {
  el: HTMLLIElement;
  rank: HTMLElement;
  gap: HTMLElement;
  gapUnit: HTMLElement;
  gapSaid: HTMLElement;
  item: HTMLElement;
  lap: HTMLElement;
  doing: HTMLElement;
  shown: { item: string; position: number };
}

export interface KartTower {
  /** `quiet`: no flourishes (a new race, a seek, a loop). */
  paint(rows: readonly TowerRow[], quiet: boolean): void;
}

const bump = (el: HTMLElement, className: string): void => {
  if (reducedMotion()) return;
  el.classList.remove(className);
  void el.offsetWidth;
  el.classList.add(className);
};

export function mountKartTower(list: HTMLOListElement, quads: HTMLElement, seats: readonly KartSeat[]): KartTower {
  list.replaceChildren();
  quads.replaceChildren();
  const rows = new Map<number, Row>();
  for (const seat of seats) {
    const el = h('li', 'dl-row dl-krow');
    el.style.setProperty('--seat', playerColor(seat.player));
    el.dataset.slot = String(seat.slot);
    const rank = h('span', 'dl-rank');
    const mark = h('span', 'dl-face');
    // SAFETY: face() and bars() are the shared module's SVG from our own constants.
    mark.innerHTML = face(seat.level ?? 'medium');
    mark.append(h('span', 'dl-chip', `P${seat.player}`));
    const who = h('span', 'dl-who');
    if (seat.level) {
      const name = h('button', 'dl-who-name dl-who-how', `CouchBot · ${levelName(seat.level)}`);
      name.type = 'button';
      name.title = 'How it drives';
      name.dataset.how = seat.level;
      name.dataset.howFrom = 'row';
      who.append(name);
      who.insertAdjacentHTML('beforeend', bars(seat.level));
    } else who.append(h('span', 'dl-who-name', `CouchBot · ${seat.name}`));
    who.append(h('span', 'dl-as', `as ${seat.character}`));
    // The gap to the leader, and the lap under it.
    const gapBox = h('span', 'dl-kgap');
    const gapLine = h('span', 'dl-kgap-n');
    const gap = h('b');
    const gapUnit = h('small', '', 's');
    const gapSaid = h('span', 'dl-sr');
    gapLine.append(gap, gapUnit, gapSaid);
    const lap = h('span', 'dl-klap');
    gapBox.append(gapLine, lap);
    const item = h('span', 'dl-kitem');
    item.setAttribute('role', 'img');
    item.setAttribute('aria-label', 'No item');
    const now = h('span', 'dl-now');
    const doing = h('span', 'dl-doing');
    now.append(doing);
    el.append(rank, mark, who, gapBox, item, now);
    if (seat.level) {
      const play = h('button', 'dl-play-one', 'Play this one');
      play.type = 'button';
      play.dataset.jump = seat.level;
      play.dataset.jumpFrom = 'row';
      play.setAttribute('aria-label', `Play CouchBot · ${levelName(seat.level)}`);
      el.append(play);
    }
    list.append(el);

    // Its quarter of the split screen: P1 top left, P2 top right, P3 bottom left, P4 bottom right.
    const quad = h('div', 'dl-quad');
    quad.dataset.view = String(seat.player - 1);
    quad.style.setProperty('--seat', playerColor(seat.player));
    const tab = h('div', 'dl-qtab');
    const tag = h('span', 'dl-qwho', `P${seat.player}`);
    if (seat.level) {
      tag.insertAdjacentHTML('beforeend', bars(seat.level));
      tag.append(h('span', 'dl-qname', levelName(seat.level)));
    }
    tab.append(tag);
    quad.append(tab);
    quads.append(quad);
    rows.set(seat.slot, { el, rank, gap, gapUnit, gapSaid, item, lap, doing, shown: { item: '', position: 0 } });
  }
  let shownOrder = '';

  return {
    paint(states, quiet) {
      for (const s of states) {
        const row = rows.get(s.slot);
        if (!row) continue;
        setText(row.gap, s.gap.text);
        row.el.dataset.gap = s.gap.kind;
        row.gapUnit.hidden = s.gap.kind !== 'behind';
        setText(
          row.gapSaid,
          s.gap.kind === 'behind' ? ' seconds behind the leader' : s.gap.kind === 'time' ? ' race time' : '',
        );
        setText(row.lap, s.lap);
        setText(row.doing, s.doing);
        row.el.classList.toggle('dl-home', s.finished);
        if (s.item !== row.shown.item) {
          row.shown.item = s.item;
          const count = ITEM_COUNT[s.item];
          // SAFETY: itemIcon() is our own SVG from constants.
          row.item.innerHTML = itemIcon(s.item);
          if (count) row.item.append(h('i', '', `×${count}`));
          row.item.dataset.empty = String(s.item === 'none');
          row.item.setAttribute('aria-label', s.item === 'none' ? 'No item' : `Holding ${itemWords(s.item)}`);
          if (!quiet && s.item !== 'none') bump(row.item, 'dl-bump');
        }
        // Moving up a place lights the row in its colour for a moment.
        if (!quiet && row.shown.position && s.position < row.shown.position) bump(row.el, 'dl-flash');
        row.shown.position = s.position;
      }
      const key = states.map((s) => s.slot).join(',');
      if (key === shownOrder) return;
      // Re-rank, and slide each row from where it was (FLIP).
      const before = new Map([...rows.values()].map((r) => [r.el, r.el.getBoundingClientRect().top]));
      states.forEach((s, i) => {
        const row = rows.get(s.slot);
        if (!row) return;
        setText(row.rank, String(i + 1));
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
