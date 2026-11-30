/*
 * The Mario Tennis Dojo's scoreboards (/dojo/live?game=tennis):
 *
 * - the score bug on the video, as on a broadcast: a row per player in its
 *   colour, a ball by whoever's serving, the games, the points (or the
 *   tiebreak's count), a tab over it when there's something to call
 *   ("Break point", "Match point", "Deuce", "Tiebreak"), and the rally's
 *   shot count beside it while the ball's in play;
 * - the players beside the court: face, player chip, "CouchBot · Hard"
 *   with its bars, its character, serving or receiving and which end it's
 *   at, and its games;
 * - the match stats under them, a broadcast's side-by-side: points won,
 *   winners, aces, NICE serves, break points won, the longest rally.
 *
 * The level's name opens how it plays, and "Play this one" opens the Jump in
 * sheet at that level (jump.ts).
 */
import { levelName } from '../../../couchbots/levels.ts';
import { bars, face } from '../../../couchbots/marks.ts';
import { h, reducedMotion, setText } from '../../ui/dom.ts';
import { playerColor } from '../standings.ts';
import type { BugState, Slot, Stats } from './match.ts';
import { type TennisSeat, shotsWords } from './words.ts';

const bump = (el: HTMLElement): void => {
  if (reducedMotion()) return;
  el.classList.remove('dl-bump');
  void el.offsetWidth;
  el.classList.add('dl-bump');
};

type Seats = readonly [TennisSeat, TennisSeat];
const SLOTS: readonly Slot[] = [0, 1];

/** The seats top to bottom: P1 first, as the game's own scoreboard lists them. */
const byPort = ([a, b]: Seats): [TennisSeat, TennisSeat] => (a.player <= b.player ? [a, b] : [b, a]);

export interface Bug {
  paint(state: BugState, quiet: boolean): void;
}

export function mountBug(host: HTMLElement, seats: Seats): Bug {
  host.replaceChildren();
  const call = h('p', 'dl-bug-call');
  const board = h('div', 'dl-bug-board');
  const said = h('p', 'dl-sr');
  said.setAttribute('aria-live', 'off');
  const rows = new Map<Slot, { el: HTMLElement; games: HTMLElement; points: HTMLElement }>();
  for (const seat of byPort(seats)) {
    const el = h('div', 'dl-bug-row');
    el.style.setProperty('--seat', playerColor(seat.player));
    const name = h('span', 'dl-bug-name');
    // SAFETY: bars() is the shared module's SVG from our own constants.
    name.innerHTML = bars(seat.level);
    name.append(h('span', '', seat.name));
    const games = h('b', 'dl-bug-games');
    const points = h('b', 'dl-bug-points');
    el.append(h('span', 'dl-bug-serve'), name, games, points);
    board.append(el);
    rows.set(seat.slot, { el, games, points });
  }
  const rally = h('div', 'dl-bug-rally');
  const rallyN = h('b');
  rally.append(h('small', '', 'Rally'), rallyN, h('small', 'dl-bug-shots', 'shots'));
  host.append(call, board, rally, said);
  const nameOf = (slot: Slot): string => seats.find((s) => s.slot === slot)?.name ?? `P${slot + 1}`;
  let shown = '';

  return {
    paint(state, quiet) {
      for (const [slot, row] of rows) {
        const games = String(state.games[slot]);
        if (row.games.textContent !== games && !quiet && row.games.textContent) bump(row.games);
        setText(row.games, games);
        setText(row.points, state.points[slot]);
        row.el.toggleAttribute('data-serving', state.server === slot);
        row.el.toggleAttribute('data-won', state.won === slot);
      }
      host.dataset.over = String(state.won !== null);
      host.dataset.tiebreak = String(state.tiebreak);
      call.hidden = !state.call;
      setText(call, state.call?.text ?? '');
      if (state.call?.slot != null) call.style.setProperty('--seat', playerColor(seatOf(seats, state.call.slot)));
      else call.style.removeProperty('--seat');
      rally.hidden = state.rally === null;
      setText(rallyN, String(state.rally ?? ''));
      // One sentence for a screen reader, rewritten only when the score changes.
      const text =
        state.won !== null
          ? `${nameOf(state.won)} wins the set, ${state.games[state.won]} games to ${state.games[state.won === 0 ? 1 : 0]}.`
          : SLOTS.map((slot) => `${nameOf(slot)} ${state.games[slot]} games, ${state.points[slot]}`).join('; ') +
            (state.server === null ? '' : `. ${nameOf(state.server)} serving.`);
      if (text !== shown) setText(said, (shown = text));
    },
  };
}

const seatOf = (seats: readonly TennisSeat[], slot: Slot): number =>
  seats.find((s) => s.slot === slot)?.player ?? slot + 1;

export interface PlayerRowState {
  slot: Slot;
  games: number;
  serving: boolean | null;
  /** Which end it's at, from the near camera: "near" is the bottom of the video. */
  end: 'near' | 'far';
}

export interface Players {
  paint(rows: readonly PlayerRowState[], quiet: boolean): void;
}

export function mountPlayers(list: HTMLOListElement, seats: Seats): Players {
  list.replaceChildren();
  const rows = new Map<Slot, { games: HTMLElement; doing: HTMLElement; el: HTMLElement }>();
  for (const seat of byPort(seats)) {
    const el = h('li', 'dl-row dl-trow');
    el.style.setProperty('--seat', playerColor(seat.player));
    const serve = h('span', 'dl-tserve');
    serve.setAttribute('aria-hidden', 'true');
    const mark = h('span', 'dl-face');
    // SAFETY: face() and bars() are the shared module's SVG from our own constants.
    mark.innerHTML = face(seat.level);
    mark.append(h('span', 'dl-chip', `P${seat.player}`));
    const who = h('span', 'dl-who');
    const name = h('button', 'dl-who-name dl-who-how', `CouchBot · ${levelName(seat.level)}`);
    name.type = 'button';
    name.title = 'How it plays';
    name.dataset.how = seat.level;
    name.dataset.howFrom = 'row';
    who.append(name);
    who.insertAdjacentHTML('beforeend', bars(seat.level));
    who.append(h('span', 'dl-as', `as ${seat.character}`));
    const games = h('b', 'dl-score dl-tgames');
    const now = h('span', 'dl-now');
    const doing = h('span', 'dl-doing');
    now.append(doing);
    el.append(serve, mark, who, games, now);
    const play = h('button', 'dl-play-one', 'Play this one');
    play.type = 'button';
    play.dataset.jump = seat.level;
    play.dataset.jumpFrom = 'row';
    play.setAttribute('aria-label', `Play CouchBot · ${levelName(seat.level)}`);
    el.append(play);
    list.append(el);
    rows.set(seat.slot, { games, doing, el });
  }
  return {
    paint(states, quiet) {
      for (const s of states) {
        const row = rows.get(s.slot);
        if (!row) continue;
        const games = String(s.games);
        if (row.games.textContent && row.games.textContent !== games && !quiet) bump(row.games);
        setText(row.games, games);
        row.el.toggleAttribute('data-serving', s.serving === true);
        const end = s.end === 'near' ? 'near end' : 'far end';
        setText(row.doing, s.serving === null ? `At the ${end}` : `${s.serving ? 'Serving' : 'Receiving'} · ${end}`);
      }
    },
  };
}

export interface StatsTable {
  paint(stats: Stats): void;
}

/** A broadcast's side-by-side: P1's number, what it counts, P2's, and a bar split between them. */
export function mountStats(host: HTMLElement, seats: Seats): StatsTable {
  host.replaceChildren();
  const [left, right] = byPort(seats);
  const head = h('div', 'dl-tstat dl-tstat-head');
  head.style.setProperty('--a', playerColor(left.player));
  head.style.setProperty('--b', playerColor(right.player));
  head.append(
    h('span', 'dl-tstat-a', left.name),
    h('span', 'dl-tstat-k', 'Match stats'),
    h('span', 'dl-tstat-b', right.name),
  );
  host.append(head);
  type Pick = (s: Stats, slot: Slot) => { n: number; text: string };
  const count =
    (key: 'points' | 'winners' | 'aces' | 'nice'): Pick =>
    (s, slot) => ({ n: s[key][slot], text: String(s[key][slot]) });
  const lines: [string, Pick][] = [
    ['Points won', count('points')],
    ['Winners', count('winners')],
    ['Aces', count('aces')],
    ['NICE serves', count('nice')],
    ['Break points won', (s, slot) => ({ n: s.breaks[slot].won, text: `${s.breaks[slot].won}/${s.breaks[slot].of}` })],
  ];
  const cells = lines.map(([label, pick]) => {
    const row = h('div', 'dl-tstat');
    row.style.setProperty('--a', playerColor(left.player));
    row.style.setProperty('--b', playerColor(right.player));
    const a = h('b', 'dl-tstat-a');
    const b = h('b', 'dl-tstat-b');
    const bar = h('span', 'dl-tstat-bar');
    row.append(a, h('span', 'dl-tstat-k', label), b, bar);
    host.append(row);
    return { a, b, row, pick };
  });
  const longest = h('p', 'dl-tstat-long');
  host.append(longest);
  return {
    paint(stats) {
      for (const cell of cells) {
        const a = cell.pick(stats, left.slot);
        const b = cell.pick(stats, right.slot);
        setText(cell.a, a.text);
        setText(cell.b, b.text);
        const total = a.n + b.n;
        cell.row.style.setProperty('--share', total ? `${(a.n / total) * 100}%` : '50%');
        cell.row.dataset.empty = String(!total);
      }
      setText(longest, stats.longest ? `Longest rally so far: ${shotsWords(stats.longest)}` : '');
    },
  };
}
