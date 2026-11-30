/**
 * One result on the page: the game, its details, the headline, the game's
 * scorecard and a little of how it went, as the lobby (play.js
 * renderResults) and the sessions pages (results/night.ts) show it. Every
 * cell arrives as text from the view (view.ts, scorecard.ts), so this only
 * lays it out; nothing goes in as HTML but a CouchBot's heat bars, our own
 * SVG (couchbots/marks.ts). Seat colours come from data-port.
 * The styles are web/static/results.css, and couchbots.css for the bars.
 */
import { type Level, levelName } from '../couchbots/levels.ts';
import { bars } from '../couchbots/marks.ts';
import {
  advancedCount,
  type BattleCard,
  type Card,
  type FightCard,
  type GolfCard,
  type GolfMark,
  type ListCard,
  type RaceCard,
  type ShooterCard,
  type TennisCard,
} from './scorecard.ts';

/** A card's parts: what everyone sees, and what folds under "Advanced stats". */
interface Parts {
  readonly basic: Node[];
  readonly advanced: Node[];
}
const basicOnly = (basic: Node[]): Parts => ({ basic, advanced: [] });
import type { BoardView } from './view.ts';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** A column head: its text, and optionally a class and a title. */
type Head = string | readonly [text: string, className?: string, title?: string];

const table = (kind: string, label: string, heads: readonly Head[]) => {
  const node = el('table', `sc-table sc-${kind}`);
  node.setAttribute('aria-label', label);
  const row = el('tr');
  for (const head of heads) {
    const [text, className, title] = typeof head === 'string' ? [head] : head;
    const th = el('th', className ?? '', text);
    th.scope = 'col';
    if (title) th.title = title;
    row.append(th);
  }
  const thead = el('thead');
  thead.append(row);
  const tbody = el('tbody');
  node.append(thead, tbody);
  return { table: node, tbody };
};

const seatRow = (port: number | null, won: boolean) => {
  const tr = el('tr', 'sc-row');
  if (port !== null && Number.isInteger(port)) tr.dataset.port = String(port);
  if (won) tr.dataset.won = '1';
  return tr;
};

const cell = (className: string, text = '') => el('td', className, text);

/** Someone in a result: their name, and a CouchBot's level. */
interface Person {
  readonly name: string;
  readonly character: string | null;
  readonly bot?: Level | null;
}

/**
 * A name as it reads in a result. A CouchBot's is "CouchBot · Hard" and its
 * heat bars, in the text colour (the lobby's seats say it the same way);
 * Unfair's word is stamped on.
 */
const nameIn = (node: HTMLElement, person: Person): HTMLElement => {
  if (!person.bot) {
    node.textContent = person.name;
    return node;
  }
  node.classList.add('is-bot');
  const word = el('span', person.bot === 'unfair' ? 'cb-word cb-stamp' : 'cb-word', levelName(person.bot));
  const mark = el('span', 'sc-bot-bars');
  mark.innerHTML = bars(person.bot);
  node.append('CouchBot · ', word, mark);
  return node;
};

/** The name cell: name, a winner mark, what they played as, and anything under it (stock pips). */
const who = (person: Person, won: boolean, extra?: Node | null) => {
  const td = cell('sc-who');
  const name = nameIn(el('span', 'sc-name'), person);
  if (won) name.append(el('span', 'sc-won', 'won'));
  td.append(name);
  if (person.character) td.append(el('span', 'sc-char', person.character));
  if (extra) td.append(extra);
  return td;
};

/** Most pips drawn: past this (only a bad report would say so) the count is written out instead. */
const PIPS_MAX = 10;

const pips = (left: number, of: number, label: string) => {
  const node = el('span', 'sc-pips');
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', label);
  // Reports come from players' browsers: never let one size the page.
  if (!Number.isInteger(of) || of < 0 || of > PIPS_MAX) {
    node.textContent = `${left}/${of}`;
    return node;
  }
  for (let i = 0; i < of; i++) node.append(el('span', i < left ? 'sc-pip on' : 'sc-pip'));
  return node;
};

const sub = (text: string) => el('h4', 'sc-sub', text);

/** A wide table scrolls inside the card rather than the page. */
const scroll = (node: Node) => {
  const wrap = el('div', 'sc-scroll');
  wrap.append(node);
  return wrap;
};

const race = (card: RaceCard): Parts => {
  const heads: Head[] = [['Pos', 'sc-pos'], 'Driver', ['Time', 'sc-num'], ['Gap', 'sc-num sc-gap']];
  if (card.bestLaps) heads.push(['Best lap', 'sc-num']);
  const { table: node, tbody } = table('race', 'Race result', heads);
  for (const r of card.rows) {
    if (r.kind === 'computers') {
      const tr = el('tr', 'sc-row sc-cpu');
      const label = cell('sc-who', r.label);
      label.colSpan = heads.length - 1;
      tr.append(cell('sc-pos', r.pos), label);
      tbody.append(tr);
      continue;
    }
    const tr = seatRow(r.port, r.won);
    if (r.dnf) tr.dataset.dnf = '1';
    const time = cell('sc-num sc-time', r.time);
    if (r.dnf) time.title = "Didn't finish";
    if (r.gap) time.append(el('span', 'sc-gap-under', r.gap));
    tr.append(cell('sc-pos', r.pos), who(r, r.won), time, cell('sc-num sc-gap', r.gap ?? ''));
    if (card.bestLaps) {
      const lap = cell('sc-num sc-lap', r.bestLap ?? '');
      if (r.fastest) {
        lap.dataset.fastest = '1';
        lap.title = 'Fastest lap';
        lap.append(el('span', 'sr-only', ', fastest lap'));
      }
      tr.append(lap);
    }
    tbody.append(tr);
  }
  const parts: Node[] = [scroll(node)];
  if (card.cup) {
    const cup = table('cup', card.cup.title, [['', 'sc-pos'], 'Driver', ['Points', 'sc-num']]);
    for (const r of card.cup.rows) {
      const tr = seatRow(r.port, false);
      tr.append(cell('sc-pos sc-place', r.place), who(r, false), cell('sc-num', r.points));
      cup.tbody.append(tr);
    }
    parts.push(sub(card.cup.title), cup.table);
  }
  return basicOnly(parts);
};

const battle = (card: BattleCard): Parts => {
  const { table: node, tbody } = table('battle', 'Battle result', ['Driver', ['Balloons', 'sc-num'], 'Result']);
  for (const r of card.rows) {
    const tr = seatRow(r.port, r.won);
    const left = cell('sc-num');
    left.append(pips(r.balloons, card.balloonsMax, `${r.balloons} of ${card.balloonsMax} balloons left`));
    tr.append(who(r, r.won), left, cell('sc-status', r.status));
    tbody.append(tr);
  }
  return basicOnly([node]);
};

const tennis = (card: TennisCard): Parts => {
  const heads: Head[] = [
    ['', 'sc-who-head'],
    ...card.setLabels.map((n): Head => [n, 'sc-num sc-set', `Set ${n}`]),
    ['Sets', 'sc-num sc-sets'],
  ];
  const { table: node, tbody } = table('tennis', 'Score by set', heads);
  for (const side of card.sides) {
    const tr = seatRow(side.ports.length === 1 ? (side.ports[0] ?? null) : null, side.won);
    if (side.ports.length === 0) tr.classList.add('sc-cpu');
    // Doubles: both partners' seat colours down the edge.
    if (side.ports.length === 2) tr.classList.add('sc-pair', `sc-a${side.ports[0]}`, `sc-b${side.ports[1]}`);
    tr.append(who(side, side.won));
    side.games.forEach((g, i) => {
      const td = cell('sc-num sc-set', g);
      if (side.tookSet[i]) td.dataset.took = '1';
      tr.append(td);
    });
    tr.append(cell('sc-num sc-sets', side.sets));
    tbody.append(tr);
  }
  const [a, b] = card.sides;
  const stats = table('tennis-stats', 'Match stats', [
    ['', 'sc-stat-label'],
    [a.code, 'sc-num', a.name],
    [b.code, 'sc-num', b.name],
  ]);
  for (const s of card.stats) {
    const tr = el('tr', 'sc-row');
    const label = el('th', 'sc-stat-label', s.label);
    label.scope = 'row';
    tr.append(label, cell('sc-num', s.values[0]), cell('sc-num', s.values[1]));
    stats.tbody.append(tr);
  }
  return { basic: [scroll(node)], advanced: card.stats.length ? [sub('Match stats'), stats.table] : [] };
};

const fight = (card: FightCard): Parts => {
  // A time match is decided by its score, so it comes first.
  const heads: Head[] = [['', 'sc-pos'], 'Fighter'];
  if (!card.stock) heads.push(['Score', 'sc-num sc-score', 'KOs minus falls']);
  heads.push(
    ['KOs', 'sc-num'],
    ['Falls', 'sc-num'],
    ['SDs', 'sc-num', 'Self-destructs'],
    ['Damage', 'sc-num sc-dmg', 'Damage dealt'],
  );
  const { table: node, tbody } = table('fight', 'Fight result', heads);
  for (const r of card.rows) {
    const tr = seatRow(r.port, r.won);
    const stocks = r.stocks ? pips(r.stocks.left, r.stocks.of, `${r.stocks.left} of ${r.stocks.of} stocks left`) : null;
    tr.append(cell('sc-pos sc-place', r.place), who(r, r.won, stocks));
    if (!card.stock) tr.append(cell('sc-num sc-score', r.score ?? ''));
    tr.append(cell('sc-num', r.kos), cell('sc-num', r.falls), cell('sc-num', r.sds), cell('sc-num sc-dmg', r.damage));
    tbody.append(tr);
  }
  const advanced: Node[] = [];
  if (card.kos.length) {
    const list = el('ol', 'sc-plays');
    for (const ko of card.kos) {
      const li = el('li', 'sc-play');
      if (ko.port !== null && Number.isInteger(ko.port)) li.dataset.port = String(ko.port);
      li.append(
        el('span', 'sc-play-at', ko.at),
        el('span', 'sc-play-what', ko.text),
        el('span', 'sc-play-n', ko.percent),
      );
      list.append(li);
    }
    advanced.push(sub('KO by KO'), list);
  }
  return { basic: [scroll(node)], advanced };
};

const shooter = (card: ShooterCard): Parts => {
  const flag = card.rows.some((r) => r.flag);
  // The score decides the places, so it comes first.
  const heads: Head[] = [
    ['', 'sc-pos'],
    'Player',
    flag ? ['Flag', 'sc-num sc-score', 'Time holding the flag'] : ['Score', 'sc-num sc-score'],
    ['Kills', 'sc-num'],
    ['Deaths', 'sc-num'],
    ['Suicides', 'sc-num'],
  ];
  const { table: node, tbody } = table('shooter', 'Match scoreboard', heads);
  for (const r of card.rows) {
    const tr = seatRow(r.port, r.won);
    tr.append(
      cell('sc-pos sc-place', r.place),
      who(r, r.won),
      cell('sc-num sc-score', flag ? (r.flag ?? '') : r.score),
      cell('sc-num', r.kills),
      cell('sc-num', r.deaths),
      cell('sc-num', r.suicides),
    );
    tbody.append(tr);
  }
  const parts: Node[] = [scroll(node)];
  const advanced: Node[] = [];
  if (card.grid) {
    const g = card.grid;
    const grid = table('grid', 'Who killed whom', [
      ['', 'sc-grid-corner'],
      ...g.players.map((p): Head => [p.code, `sc-num sc-grid-head sc-seat-${p.port}`, `${p.name} went down`]),
    ]);
    g.players.forEach((p, i) => {
      const tr = seatRow(p.port, false);
      const head = el('th', 'sc-grid-who', p.code);
      head.scope = 'row';
      head.title = `${p.name}'s kills`;
      tr.append(head);
      (g.cells[i] ?? []).forEach((n, j) => {
        const td = cell(i === j ? 'sc-num sc-grid-cell sc-diag' : 'sc-num sc-grid-cell', n);
        td.title = i === j ? `${p.name}: ${n || 0} suicides` : `${p.name} got ${g.players[j]?.name} ${n || 0} times`;
        tr.append(td);
      });
      grid.tbody.append(tr);
    });
    advanced.push(
      sub('Who killed whom'),
      grid.table,
      el('p', 'sc-note', 'Each row is who got the kill, each column who went down. The shaded squares are suicides.'),
    );
  }
  if (card.shooting) {
    const t = card.shooting;
    const stats = table('shooting', 'Shooting', [
      ['', 'sc-stat-label'],
      ...t.players.map((p): Head => [p.code, `sc-num sc-seat-${p.port}`, p.name]),
    ]);
    for (const row of t.rows) {
      const tr = el('tr', 'sc-row');
      const label = el('th', 'sc-stat-label', row.label);
      label.scope = 'row';
      label.title = row.title;
      tr.append(label, ...row.values.map((v) => cell('sc-num', v)));
      stats.tbody.append(tr);
    }
    advanced.unshift(sub('Shooting'), scroll(stats.table));
  }
  if (card.awards.length) {
    // The game's own awards page: what each player was known for, and their weapon of choice.
    // The scoreboard above already says who played as whom.
    const { table: node, tbody } = table('awards', 'Awards', ['Player', 'Awards']);
    for (const r of card.awards) {
      const tr = seatRow(r.port, false);
      const list = cell('sc-award-list');
      for (const a of r.awards) list.append(el('span', 'sc-award', a));
      if (r.weapon) list.append(el('span', 'sc-weapon', `Weapon of choice: ${r.weapon}`));
      tr.append(who({ name: r.name, character: null, bot: r.bot ?? null }, false), list);
      tbody.append(tr);
    }
    parts.push(sub('Awards'), node);
  }
  return { basic: parts, advanced };
};

/** One hole on the card: an ace or a birdie circled, an eagle circled twice, as a paper card is marked. */
const holeCell = (strokes: string, mark: GolfMark) => {
  const ace = strokes === '1';
  const td = cell(ace ? 'sc-num sc-hole sc-ace' : mark ? `sc-num sc-hole sc-${mark}` : 'sc-num sc-hole', strokes);
  if (ace) td.title = 'Hole in one';
  else if (mark) td.title = mark === 'birdie' ? 'Birdie' : 'Eagle';
  return td;
};

const golf = (card: GolfCard): Parts => {
  // A leaderboard leads with score to par, strokes beside it; older results
  // without par keep strokes and holes played.
  const { table: node, tbody } = table(
    'golf',
    'Leaderboard',
    card.toPar
      ? [['', 'sc-pos'], 'Golfer', ['To par', 'sc-num'], ['Strokes', 'sc-num']]
      : [['', 'sc-pos'], 'Golfer', ['Strokes', 'sc-num'], ['Holes', 'sc-num']],
  );
  for (const r of card.rows) {
    const tr = seatRow(r.port, r.won);
    tr.append(cell('sc-pos sc-place', r.place), who(r, r.won));
    if (card.toPar)
      tr.append(cell(r.under ? 'sc-num sc-score sc-under' : 'sc-num sc-score', r.toPar), cell('sc-num', r.strokes));
    else tr.append(cell('sc-num sc-score', r.strokes), cell('sc-num sc-holes', r.holes));
    tbody.append(tr);
  }
  const advanced: Node[] = [];
  for (const nine of card.scorecard) {
    const numbered = nine.label !== null;
    const heads: Head[] = [
      [numbered ? 'Hole' : '', 'sc-card-who'],
      ...nine.holes.map((h): Head => [h, 'sc-num sc-hole']),
    ];
    if (nine.label !== null) heads.push([nine.label, 'sc-num sc-card-total']);
    const sheet = table(
      'card',
      numbered ? `Holes ${nine.holes[0]} to ${nine.holes.at(-1)}` : 'Strokes per hole',
      heads,
    );
    if (!numbered) {
      if (sheet.table.tHead) sheet.table.tHead.hidden = true;
      sheet.table.classList.add('sc-strip');
    }
    for (const r of nine.rows) {
      const tr = seatRow(r.port, false);
      const head = el('th', 'sc-card-who', r.code);
      head.scope = 'row';
      head.title = r.name;
      tr.append(head, ...r.strokes.map((n, k) => holeCell(n, r.marks[k] ?? null)));
      if (numbered) tr.append(cell('sc-num sc-card-total', r.total ?? ''));
      sheet.tbody.append(tr);
    }
    if (nine === card.scorecard[0])
      advanced.push(sub(numbered ? 'Scorecard' : 'Strokes per hole, in the order played'));
    advanced.push(scroll(sheet.table));
  }
  return { basic: [node], advanced };
};

const list = (card: ListCard): Parts => {
  const rows = el('ol', 'results-rows');
  for (const r of card.rows) {
    const row = el('li', 'results-row');
    row.dataset.port = String(r.port);
    if (r.won) row.dataset.won = '1';
    const name = el('span', 'results-who');
    name.append(nameIn(el('span', 'results-name'), r));
    if (r.character) name.append(el('span', 'results-char', r.character));
    const stat = el('span', 'results-stat', r.stat ?? '');
    if (r.stat === 'DNF') stat.title = "Didn't finish";
    row.append(el('span', 'results-place', r.place), name, stat);
    rows.append(row);
  }
  return basicOnly([rows]);
};

const partsOf = (card: Card): Parts => {
  switch (card.kind) {
    case 'race':
      return race(card);
    case 'battle':
      return battle(card);
    case 'tennis':
      return tennis(card);
    case 'fight':
      return fight(card);
    case 'shooter':
      return shooter(card);
    case 'golf':
      return golf(card);
    case 'list':
      return list(card);
  }
};

/**
 * The game's own scorecard: a race classification, a box score, a fight
 * card... Deeper numbers fold under "Advanced stats (N)", closed until asked
 * for, so a result stays short for someone who only wants who won.
 */
export const scorecardOf = (card: Card): HTMLElement => {
  const node = el('div', `sc sc-${card.kind}`);
  const { basic, advanced } = partsOf(card);
  node.append(...basic);
  const n = advancedCount(card);
  if (advanced.length && n > 0) {
    const more = el('details', 'sc-advanced');
    const summary = el('summary', 'sc-advanced-toggle', 'Advanced stats');
    summary.append(el('span', 'sc-advanced-count', `(${n})`));
    const body = el('div', 'sc-advanced-body');
    body.append(...advanced);
    more.append(summary, body);
    node.append(more);
  }
  return node;
};

/**
 * One result, top to bottom: the game (marked Unchecked when its reader
 * isn't verified), mode · where · setup, the headline, the scorecard, and
 * how it went. The lobby's game line is a paragraph under its "Results"
 * title; a session page makes it an h3 and says which of the night's races
 * it was instead of the game (`title`), since the page already names it.
 */
export const renderResult = (
  v: BoardView,
  { heading = 'p', title = v.game }: { readonly heading?: 'p' | 'h3'; readonly title?: string } = {},
): HTMLElement[] => {
  const top = el(heading, 'results-game', title);
  if (!v.verified) top.append(el('span', 'results-unchecked', 'Unchecked'));
  const parts: HTMLElement[] = [top];
  if (v.details.length) parts.push(el('p', 'results-details', v.details.join(' · ')));
  const listScore = v.card.kind === 'list' && v.score;
  if (v.headline || listScore) {
    const line = el('p', 'results-headline', v.headline ?? '');
    if (listScore) line.append(el('span', 'results-score', v.score ?? ''));
    parts.push(line);
  }
  parts.push(scorecardOf(v.card));
  if (v.story.length) {
    const story = el('ul', 'results-story');
    for (const line of v.story) story.append(el('li', '', line));
    parts.push(story);
  }
  return parts;
};
