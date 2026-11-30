/*
 * The Dojo's scoreboard (/dojo/live): the standings beside the map, ranked by
 * kills, and the tag on each quarter of the split-screen video ("P1 · Unfair
 * ⌖ 6"). Each CouchBot wears its room player colour: its face, its tag and its
 * line in the play-by-play. Its level marks next to it stay in the text colour.
 * Its name ("CouchBot · Hard") opens how that level plays (jump.ts [data-how]).
 */
import { levelName } from '../../couchbots/levels.ts';
import { bars, face } from '../../couchbots/marks.ts';
import { h, reducedMotion, setText } from '../ui/dom.ts';
import type { Seat } from './story.ts';

/** One CouchBot at a moment. */
export interface Standing {
  slot: number;
  kills: number;
  deaths: number;
  /** 0–100. */
  health: number;
  dead: boolean;
  /** "D5K"; empty with bare hands. */
  gun: string;
  /** "Going after Hard, who's hurt". */
  doing: string;
}

interface Row {
  el: HTMLLIElement;
  rank: HTMLElement;
  kills: HTMLElement;
  deaths: HTMLElement;
  hp: HTMLElement;
  hpText: HTMLElement;
  gun: HTMLElement;
  doing: HTMLElement;
  quad: HTMLElement | null;
  quadKills: HTMLElement | null;
  shown: { kills: number; deaths: number };
}

/** A CSS custom property's value for a player's colour. */
export const playerColor = (player: number): string => `var(--p${player})`;

const bump = (el: HTMLElement, className: string): void => {
  if (reducedMotion()) return;
  el.classList.remove(className);
  // Reading a layout value restarts the animation.
  void el.offsetWidth;
  el.classList.add(className);
};

export interface Standings {
  /** `order`: slots, best first. `quiet`: no flourishes (a new round, a seek, a loop). */
  paint(rows: readonly Standing[], order: readonly number[], quiet: boolean): void;
}

export function mountStandings(list: HTMLOListElement, quads: HTMLElement, seats: readonly Seat[]): Standings {
  list.replaceChildren();
  quads.replaceChildren();
  const rows = new Map<number, Row>();
  for (const seat of seats) {
    const el = h('li', 'dl-row');
    el.style.setProperty('--seat', playerColor(seat.player));
    el.dataset.slot = String(seat.slot);
    const rank = h('span', 'dl-rank');
    const mark = h('span', 'dl-face');
    // SAFETY: face() and bars() are the shared module's SVG from our own constants.
    mark.innerHTML = face(seat.level ?? 'medium');
    const who = h('span', 'dl-who');
    if (seat.level) {
      // The level's name is the way to how it plays: the level dialog, at this level (jump.ts).
      const name = h('button', 'dl-who-name dl-who-how', `CouchBot · ${levelName(seat.level)}`);
      name.type = 'button';
      name.title = 'How it plays';
      name.dataset.how = seat.level;
      name.dataset.howFrom = 'row';
      who.append(name);
      who.insertAdjacentHTML('beforeend', bars(seat.level));
    } else who.append(h('span', 'dl-who-name', `CouchBot · ${seat.name}`));
    who.append(h('span', 'dl-as', `as ${seat.character}`));
    const score = (cls: string, what: string): [HTMLElement, HTMLElement] => {
      const box = h('span', `dl-score ${cls}`);
      const n = h('b', '', '0');
      box.append(n, h('span', 'dl-sr', ` ${what}`));
      return [box, n];
    };
    const [killBox, kills] = score('dl-kills', 'kills');
    const [deathBox, deaths] = score('dl-deaths', 'deaths');
    const now = h('span', 'dl-now');
    const hp = h('span', 'dl-hp');
    const hpText = h('i', '', '100');
    hp.append(h('b'), hpText, h('span', 'dl-sr', ' health'));
    const gun = h('span', 'dl-gun');
    const doing = h('span', 'dl-doing');
    now.append(hp, gun, doing);
    el.append(rank, mark, who, killBox, deathBox, now);
    if (seat.level) {
      const play = h('button', 'dl-play-one', 'Play this one');
      play.type = 'button';
      play.dataset.jump = seat.level;
      play.dataset.jumpFrom = 'row';
      play.setAttribute('aria-label', `Play CouchBot · ${levelName(seat.level)}`);
      el.append(play);
    }
    list.append(el);

    // Its quarter of the split screen.
    const quad = h('div', 'dl-quad');
    quad.dataset.view = String(seat.player - 1);
    quad.style.setProperty('--seat', playerColor(seat.player));
    const tab = h('div', 'dl-qtab');
    const who2 = h('span', 'dl-qwho', `P${seat.player}`);
    if (seat.level) {
      who2.insertAdjacentHTML('beforeend', bars(seat.level));
      who2.append(h('span', 'dl-qname', levelName(seat.level)));
    }
    const quadKills = h('b', 'dl-qkills', '0');
    quadKills.setAttribute('aria-label', 'kills');
    tab.append(who2, quadKills);
    quad.append(tab);
    quads.append(quad);
    rows.set(seat.slot, {
      el,
      rank,
      kills,
      deaths,
      hp,
      hpText,
      gun,
      doing,
      quad,
      quadKills,
      shown: { kills: 0, deaths: 0 },
    });
  }
  let shownOrder = '';

  return {
    paint(states, order, quiet) {
      for (const s of states) {
        const row = rows.get(s.slot);
        if (!row) continue;
        if (s.kills !== row.shown.kills) {
          if (!quiet && s.kills > row.shown.kills) {
            bump(row.kills, 'dl-bump');
            bump(row.el, 'dl-flash');
            if (row.quadKills) bump(row.quadKills, 'dl-bump');
          }
          row.shown.kills = s.kills;
          setText(row.kills, String(s.kills));
          if (row.quadKills) setText(row.quadKills, String(s.kills));
        }
        if (s.deaths !== row.shown.deaths) {
          row.shown.deaths = s.deaths;
          setText(row.deaths, String(s.deaths));
        }
        row.el.classList.toggle('dl-dead', s.dead);
        row.quad?.classList.toggle('dl-down', s.dead);
        const hp = Math.max(0, Math.min(100, Math.round(s.health)));
        row.hp.style.setProperty('--hp', `${hp}%`);
        const tone = hp >= 70 ? 'ok' : hp >= 35 ? 'mid' : 'low';
        if (row.hp.dataset.tone !== tone) row.hp.dataset.tone = tone;
        setText(row.hpText, String(hp));
        setText(row.gun, s.dead ? '' : s.gun);
        setText(row.doing, s.doing);
      }
      const key = order.join(',');
      if (key === shownOrder) return;
      // Re-rank, and slide each row from where it was (FLIP).
      const before = new Map([...rows.values()].map((r) => [r.el, r.el.getBoundingClientRect().top]));
      order.forEach((slot, i) => {
        const row = rows.get(slot);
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
