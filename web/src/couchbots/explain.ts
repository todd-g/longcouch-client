/*
 * How the CouchBots play: a dialog that opens straight onto one level, with
 * all four a tab away, GoldenEye 007 or Mario Kart 64, a table of all four,
 * and how they were "trained". The words are explained.ts; the marks are
 * marks.ts; the styles are couchbots.css (.cb-x).
 *
 * openLevels({ level, game, onPick, link }) is on window.KNCore.couchbots and
 * window.KNCouchBots. With onPick (the lobby, the round-over card), the footer
 * says "Play against Hard" and hands the level back; without it, the footer is
 * a link: the game's own tab of the Dojo, unless `link` says otherwise. A `link` function follows
 * the level and game shown (the front page's "Play GoldenEye 007 · Unfair").
 * A native <dialog>: Escape, the X or the dimmed page behind it closes it, Tab
 * stays inside, and focus goes back where it was. The HTML builders are pure,
 * for the tests.
 */
import { compareRows, levelStory, RULE_AND_JEV, TRAINED_INTRO, training } from './explained.ts';
import { type CouchBotGame, GAMES, gameName, LEVELS, type Level, levelName, parseGame, parseLevel } from './levels.ts';
import { bars, face, label } from './marks.ts';

/** A tab: one level, or all four side by side. */
export type LevelsView = Level | 'compare';
export const VIEWS: readonly LevelsView[] = [...LEVELS, 'compare'];

export interface LevelsLink {
  readonly href: string;
  readonly text: string;
}

/** A footer link for the level and game on show, redrawn as they change; null for none. */
export type LevelsLinkFor = (level: Level, game: CouchBotGame) => LevelsLink | null;

export interface OpenLevelsOptions {
  /** The level it opens on; "all" opens the table of all four. Anything else: Medium. */
  readonly level?: Level | 'all' | null;
  /** The game it opens on. Anything else: GoldenEye 007. */
  readonly game?: CouchBotGame | null;
  /** In a room: the footer's "Play against Hard" hands back the level shown, then closes. */
  readonly onPick?: ((level: Level, game: CouchBotGame) => void) | null;
  /** Without onPick, the footer's link, or a function of the level and game shown. Default: the game's Dojo tab. null: no link. */
  readonly link?: LevelsLink | LevelsLinkFor | null;
  /** Once, when this opening is over: the dialog closed, or another openLevels took it over. */
  readonly onClose?: (() => void) | null;
}

export interface LevelsState {
  readonly game: CouchBotGame;
  /** The level shown, or the one "Play against" picks from the table. */
  readonly level: Level;
  readonly view: 'level' | 'compare';
}

export interface LevelsDialog {
  close(): void;
}

/** Each game's Dojo channel, its ?game= on /dojo/live (web/src/dojo/live/parts.ts liveGame); GoldenEye's is the page's own. */
const DOJO_CHANNELS: Readonly<Record<CouchBotGame, string | null>> = {
  goldeneye: null,
  mk64: 'mk64',
  'mario-tennis': 'tennis',
  dkr: 'dkr',
};

/** Where `game`'s CouchBots train: its own tab of the Dojo. */
export const dojoPath = (game: CouchBotGame): string => {
  const channel = DOJO_CHANNELS[game];
  return channel ? `/dojo/live?game=${channel}` : '/dojo/live';
};

const dojoLink = (game: CouchBotGame): LevelsLink => ({ href: dojoPath(game), text: 'Watch them train' });

/** The games whose Dojo feed says who made each decision, Rule or Jev. */
const RULE_AND_JEV_GAMES: ReadonlySet<CouchBotGame> = new Set(['goldeneye', 'mk64']);

/** Where the dialog opens, from whatever a page passes: plain-script pages pass any string. */
export function openingState(
  options: { readonly level?: string | null; readonly game?: string | null } = {},
): LevelsState {
  const raw = typeof options.level === 'string' ? options.level.trim().toLowerCase() : '';
  return {
    game: parseGame(typeof options.game === 'string' ? options.game : null) ?? 'goldeneye',
    level: parseLevel(raw) ?? 'medium',
    view: raw === 'all' ? 'compare' : 'level',
  };
}

/** The tab selected in `state`. */
export const currentView = (state: LevelsState): LevelsView => (state.view === 'compare' ? 'compare' : state.level);

/** The tab a key moves to from `view` (arrows wrap; Home and End), or null for any other key. */
export function moveTab(view: LevelsView, key: string): LevelsView | null {
  const at = VIEWS.indexOf(view);
  const last = VIEWS.length - 1;
  const to =
    key === 'ArrowRight'
      ? at === last
        ? 0
        : at + 1
      : key === 'ArrowLeft'
        ? at === 0
          ? last
          : at - 1
        : key === 'Home'
          ? 0
          : key === 'End'
            ? last
            : -1;
  return VIEWS[to] ?? null;
}

/** The state after picking a tab. The table keeps the last level, for "Play against". */
export const selectView = (state: LevelsState, view: LevelsView): LevelsState =>
  view === 'compare' ? { ...state, view: 'compare' } : { ...state, level: view, view: 'level' };

/** "Play against Hard". */
export const pickLabel = (level: Level): string => `Play against ${levelName(level)}`;

// ── HTML ─────────────────────────────────────────────────────────────────

const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);
const esc = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES.get(c) ?? c);

const tabId = (view: LevelsView): string => `cb-x-tab-${view}`;
const PANEL = 'cb-x-panel';

/** Four faces in a square: all four levels at once. */
const ALL_FOUR =
  '<svg class="cb-x-four" viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"' +
  ' focusable="false"><rect x="2" y="2" width="9" height="9" rx="2"/><rect x="13" y="2" width="9" height="9" rx="2"/>' +
  '<rect x="2" y="13" width="9" height="9" rx="2"/><rect x="13" y="13" width="9" height="9" rx="2"/></svg>';

/** The game switch: GoldenEye 007 or Mario Kart 64. */
export function gamesHtml(game: CouchBotGame): string {
  const buttons = GAMES.map(
    (known) =>
      `<button type="button" class="cb-x-game" data-game="${known}" aria-pressed="${known === game}">` +
      `${esc(gameName(known))}</button>`,
  );
  return `<div class="cb-x-games" role="group" aria-label="Game">${buttons.join('')}</div>`;
}

/** The tabs: the four levels (face, bars, name), then all four. */
export function tabsHtml(state: LevelsState): string {
  const selected = currentView(state);
  const tab = (view: LevelsView, mark: string, name: string): string => {
    const on = view === selected;
    return (
      `<button type="button" role="tab" class="cb-x-tab" id="${tabId(view)}" data-view="${view}"` +
      ` aria-controls="${PANEL}" aria-selected="${on}" tabindex="${on ? 0 : -1}">${mark}` +
      `<span class="cb-x-tab-name">${name}</span></button>`
    );
  };
  const levels = LEVELS.map((level) =>
    tab(level, `<span class="cb-x-tab-face">${face(level)}</span>`, `${bars(level)}${esc(levelName(level))}`),
  );
  const all = tab('compare', `<span class="cb-x-tab-face">${ALL_FOUR}</span>`, 'All four');
  return `<div class="cb-x-tabs" role="tablist" aria-label="CouchBot levels">${levels.join('')}${all}</div>`;
}

const list = (lines: readonly string[]): string => `<ul>${lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`;

/** One level: who it is, how it plays, and what you'll notice. */
export function levelHtml(game: CouchBotGame, level: Level): string {
  const story = levelStory(game, level);
  return (
    `<div class="cb-x-level" data-level="${level}">` +
    `<div class="cb-x-hero"><span class="cb-x-face">${face(level)}</span><div class="cb-x-hero-words">` +
    `<p class="cb-x-kicker">CouchBot in ${esc(gameName(game))}</p>` +
    `<h3 class="cb-x-name">${label(level)}</h3>` +
    `<p class="cb-x-sketch">${esc(story.sketch)}</p></div></div>` +
    `<div class="cb-x-cols">` +
    `<section class="cb-x-sec"><h4 class="cb-x-h">How it plays</h4>${list(story.plays)}</section>` +
    `<section class="cb-x-sec"><h4 class="cb-x-h">What you’ll notice</h4>${list(story.notice)}</section>` +
    `</div></div>`
  );
}

/** All four in one table; a level's name goes to its tab. `current` is the level "Play against" picks. */
export function compareHtml(game: CouchBotGame, current: Level): string {
  const mine = (level: Level): string => (level === current ? ' data-current=""' : '');
  const head = LEVELS.map(
    (level) =>
      `<th scope="col" data-level="${level}"${mine(level)}><button type="button" class="cb-x-goto" data-goto="${level}">` +
      `${bars(level)}<span>${esc(levelName(level))}</span></button></th>`,
  ).join('');
  const rows = compareRows(game)
    .map(
      (row) =>
        `<tr><th scope="row">${esc(row.label)}</th>` +
        LEVELS.map((level) => `<td data-level="${level}"${mine(level)}>${esc(row.cells[level])}</td>`).join('') +
        `</tr>`,
    )
    .join('');
  return (
    `<div class="cb-x-compare"><table class="cb-x-table">` +
    `<caption>How the four levels play ${esc(gameName(game))}, side by side.</caption>` +
    `<thead><tr><td></td>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
  );
}

/** What the tab panel shows. */
export const panelHtml = (state: LevelsState): string =>
  state.view === 'compare' ? compareHtml(state.game, state.level) : levelHtml(state.game, state.level);

const linkHtml = (link: LevelsLink, newTab: boolean, className: string): string =>
  `<a class="${className}" href="${esc(link.href)}"${newTab ? ' target="_blank" rel="noopener"' : ''}>` +
  `${esc(link.text)}${newTab ? '<span class="cb-x-sr"> (opens in a new tab)</span>' : ''}</a>`;

/**
 * How they were trained, for `game`: what they are, their history, what's
 * been measured, and what the Dojo's Rule and Jev mean. `newTab` sends the
 * Dojo link to a new tab, so nothing here takes a player out of their room.
 */
export function trainingHtml(game: CouchBotGame, newTab: boolean): string {
  const { lead, history, results } = training(game);
  const paragraphs = [TRAINED_INTRO, ...lead].map((line) => `<p>${esc(line)}</p>`).join('');
  const steps = history
    .map(
      ({ when, what }) =>
        `<li><span class="cb-x-when">${esc(when)}</span><span class="cb-x-what">${esc(what)}</span></li>`,
    )
    .join('');
  const measured = results
    ? `<table class="cb-x-results"><caption>${esc(results.caption)}</caption>` +
      `<thead><tr><th scope="col">Level</th><th scope="col">Kills</th><th scope="col">Deaths</th></tr></thead><tbody>` +
      results.rows
        .map(
          (row) =>
            `<tr data-level="${row.level}"><th scope="row">${label(row.level)}</th>` +
            `<td>${row.kills.toFixed(1)}</td><td>${row.deaths.toFixed(1)}</td></tr>`,
        )
        .join('') +
      `</tbody></table>${results.notes.map((note) => `<p class="cb-x-note">${esc(note)}</p>`).join('')}`
    : '';
  const terms = RULE_AND_JEV.map(
    ({ term, means }) =>
      `<div class="cb-x-term"><dt><span class="cb-x-tag" data-by="${esc(term.toLowerCase())}">${esc(term)}</span></dt>` +
      `<dd>${esc(means)}</dd></div>`,
  ).join('');
  // Rule and Jev only where the Dojo's feed tags decisions with them; the link, to the game's own tab, everywhere.
  const tags = RULE_AND_JEV_GAMES.has(game)
    ? `<h4 class="cb-x-h">Rule and Jev</h4><p>In the Dojo, every decision a bot makes says who made it.</p>` +
      `<dl class="cb-x-terms">${terms}</dl>`
    : '';
  const dojo = `<p class="cb-x-dojo">${linkHtml(dojoLink(game), newTab, 'cb-x-link')}</p>`;
  return `${paragraphs}<h4 class="cb-x-h">Version by version</h4><ol class="cb-x-history">${steps}</ol>${measured}${tags}${dojo}`;
}

/** The footer: "Play against Hard" in a room, otherwise the page's link (or nothing). */
export function footerHtml(state: LevelsState, options: OpenLevelsOptions): string {
  if (options.onPick) {
    // Reads "Play against Hard"; the bars between are hidden from screen readers.
    return (
      `<button type="button" class="cb-x-pick" data-pick="${state.level}">Play against ${bars(state.level)}` +
      `<span>${esc(levelName(state.level))}</span></button>`
    );
  }
  const { link: given } = options;
  const link =
    given === undefined ? dojoLink(state.game) : typeof given === 'function' ? given(state.level, state.game) : given;
  return link ? linkHtml(link, false, 'cb-x-pick') : '';
}

/** Everything that doesn't change while the dialog is open. */
function skeletonHtml(): string {
  return (
    `<div class="cb-x-sheet">` +
    `<header class="cb-x-head"><h2 class="cb-x-title" id="cb-x-title">How the CouchBots play</h2>` +
    `<div class="cb-x-games-box"></div>` +
    `<button type="button" class="cb-x-close" aria-label="Close">` +
    `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"` +
    ` fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></header>` +
    `<div class="cb-x-tabs-box"></div>` +
    `<div class="cb-x-body">` +
    `<div class="cb-x-panel" id="${PANEL}" role="tabpanel" tabindex="0"></div>` +
    `<details class="cb-x-trained"><summary><span class="cb-x-sum-title">How they were trained</span>` +
    `<span class="cb-x-sum-say">Code we wrote, tuned by watching them play</span></summary>` +
    `<div class="cb-x-trained-body"></div></details>` +
    `</div>` +
    `<footer class="cb-x-foot"></footer>` +
    `</div>`
  );
}

// ── The dialog ───────────────────────────────────────────────────────────

let dialog: HTMLDialogElement | null = null;
let state: LevelsState = openingState();
let options: OpenLevelsOptions = {};
let returnTo: HTMLElement | null = null;
/** The current opening's onClose, until it's called. */
let closed: (() => void) | null = null;
let shownGame: CouchBotGame | null = null;
let shownNewTab = false;

const part = <T extends Element>(selector: string, kind: new () => T): T => {
  const el = dialog?.querySelector(selector);
  if (!(el instanceof kind)) throw Error(`couchbots dialog: no ${selector}`);
  return el;
};

/** Draw `state` into the dialog. The tabs and game buttons are redrawn in place, so focus stays put. */
function draw(): void {
  if (!dialog) return;
  const view = currentView(state);
  dialog.dataset.game = state.game;
  dialog.dataset.view = view;
  const games = part('.cb-x-games-box', HTMLElement);
  if (!games.firstElementChild) games.innerHTML = gamesHtml(state.game);
  for (const button of games.querySelectorAll<HTMLButtonElement>('[data-game]')) {
    button.setAttribute('aria-pressed', String(button.dataset.game === state.game));
  }
  const tabs = part('.cb-x-tabs-box', HTMLElement);
  if (!tabs.firstElementChild) tabs.innerHTML = tabsHtml(state);
  for (const tab of tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
    const on = tab.dataset.view === view;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  const panel = part(`#${PANEL}`, HTMLElement);
  panel.setAttribute('aria-labelledby', tabId(view));
  panel.innerHTML = panelHtml(state);
  const newTab = !!options.onPick;
  if (shownGame !== state.game || shownNewTab !== newTab) {
    part('.cb-x-trained-body', HTMLElement).innerHTML = trainingHtml(state.game, newTab);
    shownGame = state.game;
    shownNewTab = newTab;
  }
  const foot = part('.cb-x-foot', HTMLElement);
  foot.innerHTML = footerHtml(state, options);
  foot.hidden = !foot.firstElementChild;
}

function go(next: LevelsState, focusTab: boolean): void {
  const moved = next.view !== state.view || next.level !== state.level;
  state = next;
  draw();
  if (moved) part('.cb-x-body', HTMLElement).scrollTop = 0;
  if (focusTab) dialog?.querySelector<HTMLElement>(`#${tabId(currentView(state))}`)?.focus();
}

function onClick(event: MouseEvent): void {
  if (!dialog) return;
  // The dimmed page behind it: the sheet fills the dialog, so only the backdrop is the dialog itself.
  if (event.target === dialog) {
    dialog.close();
    return;
  }
  if (!(event.target instanceof Element)) return;
  // By class: the dialog itself carries data-game and data-view too.
  const control = event.target.closest<HTMLElement>('.cb-x-close, .cb-x-tab, .cb-x-game, .cb-x-goto, .cb-x-pick');
  if (!control) return;
  if (control.classList.contains('cb-x-close')) dialog.close();
  else if (control.classList.contains('cb-x-tab')) {
    const view = VIEWS.find((known) => known === control.dataset.view);
    if (view) go(selectView(state, view), false);
  } else if (control.dataset.game) {
    const game = parseGame(control.dataset.game);
    if (game && game !== state.game) go({ ...state, game }, false);
  } else if (control.dataset.goto) {
    const level = parseLevel(control.dataset.goto);
    if (level) go(selectView(state, level), true);
  } else if (control.dataset.pick) {
    const level = parseLevel(control.dataset.pick);
    const pick = options.onPick;
    const game = state.game;
    dialog.close();
    if (level && pick) pick(level, game);
  }
}

const focusable = (root: Element): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>('button, a[href], summary, [tabindex]:not([tabindex="-1"])')).filter(
    (el) => !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0 && el.tabIndex >= 0,
  );

function onKeydown(event: KeyboardEvent): void {
  if (!dialog) return;
  // The room's own keys (play.js) stay out of it while it's open; Escape still closes it.
  event.stopPropagation();
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.getAttribute('role') === 'tab') {
    const next = moveTab(currentView(state), event.key);
    if (next) {
      event.preventDefault();
      go(selectView(state, next), true);
      return;
    }
  }
  if (event.key !== 'Tab') return;
  // Keep Tab inside: past the last control, back to the first, and the other way.
  const stops = focusable(dialog);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && (target === first || !dialog.contains(target))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && target === last) {
    event.preventDefault();
    first.focus();
  }
}

function onClose(): void {
  // A close whose event runs after the dialog was opened again isn't this one's.
  if (dialog?.open) return;
  const to = returnTo;
  returnTo = null;
  if (to?.isConnected && to.getClientRects().length > 0) to.focus({ preventScroll: true });
  const done = closed;
  closed = null;
  done?.();
}

function build(): HTMLDialogElement {
  const el = document.createElement('dialog');
  el.className = 'cb-x';
  el.setAttribute('aria-labelledby', 'cb-x-title');
  dialog = el;
  el.innerHTML = skeletonHtml();
  el.addEventListener('click', onClick);
  el.addEventListener('keydown', onKeydown);
  el.addEventListener('close', onClose);
  document.body.append(el);
  return el;
}

/**
 * Open the dialog at a level and game (or move it there, if it's open).
 * Focus lands on that level's tab; the arrow keys move between levels.
 */
export function openLevels(open: OpenLevelsOptions = {}): LevelsDialog {
  const el = dialog ?? build();
  // The opening before this one is over, even if its close event hasn't run yet.
  const before = closed;
  closed = open.onClose ?? null;
  before?.();
  options = open;
  state = openingState(open);
  shownGame = null;
  part('.cb-x-trained', HTMLDetailsElement).open = false;
  draw();
  part('.cb-x-body', HTMLElement).scrollTop = 0;
  if (!el.open) {
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
  }
  el.querySelector<HTMLElement>(`#${tabId(currentView(state))}`)?.focus();
  return { close: () => el.close() };
}
