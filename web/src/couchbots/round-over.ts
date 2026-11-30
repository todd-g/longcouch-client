/*
 * The round-over card: over the dimmed game after a round against CouchBots.
 * Who won (verdict.ts), this round's standings with each CouchBot's face and
 * bars, the ways on as chunky keys, a friend's challenge link, and a quiet way
 * back to the room. play.css styles it (.cb-round). Beside a level change
 * ("Try Unfair"), a quiet "What's Unfair like?" opens the level dialog
 * (explain.ts) there, and its "Play against" changes the level the same way.
 * While the dialog is open the game reads no keys (holdInput).
 *
 * Keyboard: Enter runs the primary key, Esc closes the card. Focus starts on
 * the primary key. The game keeps its own keys meanwhile: the room's key
 * tracking listens on the window, so Enter still reaches it as START.
 */
import { type LevelsDialog, openLevels } from './explain.ts';
import { type Level, levelName } from './levels.ts';
import { bars, face } from './marks.ts';
import { levelStep, type NextStep, pickStep, type Standing, type Verdict } from './verdict.ts';

export interface RoundOverOptions {
  readonly verdict: Verdict;
  /** Each player's seat (0–3) for its colour, by the verdict's player index. */
  readonly seats: readonly (number | null)[];
  /** The friend's challenge link, or null to leave it out. */
  readonly link: string | null;
  /** The link's key: the system share sheet ("share"), or the clipboard ("copy"). */
  readonly send: 'share' | 'copy';
  /** Shares or copies the link: true once it's on the clipboard, so the key can say Copied. */
  share(url: string): Promise<boolean>;
  /** A way on was picked. The card has closed. */
  onStep(step: NextStep): void;
  /** "Back to the room". The card has closed. */
  onBack(): void;
  /** Closed without picking: by Esc, or by the page (the next round started, a controller button). */
  onClose?(how: 'esc' | 'page'): void;
  /**
   * The level dialog is opening over the game: stop the game reading the keyboard (the room's key
   * tracking listens on the window, ahead of the dialog). Returns the function that lets go.
   */
  holdInput?(): () => void;
}

export interface RoundOverCard {
  readonly element: HTMLElement;
  /** Closes the card without a step. Safe to call twice. */
  close(): void;
}

let open: RoundOverCard | null = null;

/**
 * Enter does nothing this long after the card appears: someone mashing START
 * on the keyboard as the round ends shouldn't pick a way on they never saw.
 */
export const ARM_MS = 700;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** An SVG mark from marks.ts, which builds it from our own constants: nothing from a player goes in. */
const mark = (className: string, svg: string): HTMLElement => {
  const span = el('span', className);
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = svg;
  return span;
};

/** "CouchBot · Hard" and its bars, in the text colour. Unfair's word is stamped on. */
function botName(level: Level): Node[] {
  const word = el('span', level === 'unfair' ? 'cb-word cb-stamp' : 'cb-word', levelName(level));
  return [document.createTextNode('CouchBot · '), word, mark('cb-round-bars', bars(level))];
}

/** What a standing's number counts, for screen readers: kills or games. Mario Kart's is a time. */
const UNITS: Readonly<Partial<Record<Verdict['game'], readonly [string, string]>>> = {
  goldeneye: [' kill', ' kills'],
  'mario-tennis': [' game', ' games'],
};

function row(standing: Standing, seat: number | null, unit: readonly [string, string] | undefined): HTMLLIElement {
  const li = el('li', 'cb-round-row');
  if (seat !== null && seat >= 0 && seat < 4) li.dataset.seat = String(seat);
  if (standing.you) li.dataset.you = '';
  li.append(el('span', 'cb-round-place', String(standing.place)));
  if (standing.level) {
    li.append(mark('cb-round-face', face(standing.level)));
  } else {
    const avatar = el('span', 'cb-round-avatar', [...standing.name][0]?.toUpperCase() ?? '');
    avatar.setAttribute('aria-hidden', 'true');
    li.append(avatar);
  }
  const who = el('span', 'cb-round-name');
  if (standing.level) who.append(...botName(standing.level));
  else who.textContent = standing.name;
  li.append(who);
  const score = el('span', 'cb-round-score', standing.score);
  if (unit && standing.score) score.append(el('span', 'vh', standing.score === '1' ? unit[0] : unit[1]));
  li.append(score);
  return li;
}

function key(step: NextStep, primary: boolean): HTMLButtonElement {
  const button = el('button', primary ? 'cb-round-key' : 'cb-round-key ghost');
  button.type = 'button';
  button.dataset.step = step.kind;
  button.append(el('span', 'cb-round-key-label', step.label));
  if (step.mark) button.append(mark('cb-round-key-bars', bars(step.mark)));
  if (primary) {
    const kbd = el('kbd', 'cb-round-kbd', 'Enter');
    kbd.setAttribute('aria-hidden', 'true');
    button.append(kbd);
    button.setAttribute('aria-keyshortcuts', 'Enter');
  }
  return button;
}

/** Shows the card; any card already up closes first. */
export function showRoundOver(options: RoundOverOptions): RoundOverCard {
  open?.close();
  const { verdict } = options;

  const overlay = el('div', 'cb-round');
  overlay.dataset.outcome = verdict.outcome;
  const card = el('section', 'cb-round-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', 'cb-round-head');
  overlay.append(card);

  card.append(el('p', 'cb-round-kicker', verdict.kicker));
  const head = el('h2', 'cb-round-head', verdict.headline);
  head.id = 'cb-round-head';
  card.append(head);
  if (verdict.sub) {
    const sub = el('p', verdict.cheer ? 'cb-round-sub cheer' : 'cb-round-sub', verdict.sub);
    sub.id = 'cb-round-sub';
    card.setAttribute('aria-describedby', sub.id);
    card.append(sub);
  }

  const table = el('ol', 'cb-round-table');
  table.setAttribute('aria-label', 'This round');
  const unit = UNITS[verdict.game];
  for (const standing of verdict.standings) table.append(row(standing, options.seats[standing.index] ?? null, unit));
  card.append(table);

  const acts = el('div', 'cb-round-acts');
  const primary = key(verdict.primary, true);
  acts.append(primary);
  if (verdict.secondary) acts.append(key(verdict.secondary, false));
  // "What's Unfair like?": the level the change goes to, in the level dialog.
  const change = levelStep(verdict)?.mark ?? null;
  const about = change ? el('button', 'cb-round-about', `What's ${levelName(change)} like?`) : null;
  if (about) {
    about.type = 'button';
    acts.append(about);
  }
  card.append(acts);
  if (verdict.note) card.append(el('p', 'cb-round-note', verdict.note));

  const { link } = options;
  if (verdict.challenge && link) {
    const dave = el('div', 'cb-round-dave');
    const line = el('p', 'cb-round-dave-line', verdict.challenge.line);
    line.id = 'cb-round-dave-line';
    const box = el('div', 'cb-round-copy');
    const input = el('input');
    input.type = 'text';
    input.readOnly = true;
    input.value = link;
    input.setAttribute('aria-labelledby', line.id);
    input.addEventListener('focus', () => input.select());
    const send = el('button', 'cb-round-send', options.send === 'share' ? 'Share' : 'Copy');
    send.type = 'button';
    let reset: ReturnType<typeof setTimeout> | undefined;
    send.addEventListener('click', () => {
      void options.share(link).then((copied) => {
        if (!copied || !send.isConnected) return;
        send.textContent = 'Copied';
        clearTimeout(reset);
        reset = setTimeout(() => {
          send.textContent = 'Copy';
        }, 2000);
      });
    });
    box.append(input, send);
    dave.append(line, box);
    card.append(dave);
  }

  const back = el('button', 'cb-round-back', 'Back to the room');
  back.type = 'button';
  card.append(back);

  let closed = false;
  let levels: LevelsDialog | null = null;
  const armedAt = performance.now() + ARM_MS;
  const finish = (then: () => void) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    // The level dialog goes with the card (the next round started, a controller button).
    levels?.close();
    levels = null;
    overlay.remove();
    if (open === handle) open = null;
    then();
  };
  const pick = (step: NextStep) => finish(() => options.onStep(step));
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(() => options.onClose?.('esc'));
      return;
    }
    if (event.key !== 'Enter') return;
    if (event.repeat || performance.now() < armedAt) {
      event.preventDefault();
      return;
    }
    // A focused key, link or field (the card's or the toolbar's) answers Enter itself.
    const target = event.target;
    if (target instanceof Element && target.closest('button, a, input, textarea, select, [contenteditable]')) return;
    event.preventDefault();
    pick(verdict.primary);
  };

  primary.addEventListener('click', () => pick(verdict.primary));
  const second = verdict.secondary;
  if (second) acts.querySelector<HTMLButtonElement>('.ghost')?.addEventListener('click', () => pick(second));
  back.addEventListener('click', () => finish(() => options.onBack()));
  // The dialog keeps its keys from the card, so Esc there closes only the dialog, and the
  // game reads no keys while it's open. The room's game stays as it is; the dialog's game
  // switch is only for reading.
  about?.addEventListener('click', () => {
    let release: (() => void) | null = null;
    levels = openLevels({
      level: change,
      game: verdict.game,
      onPick: (level) => pick(pickStep(verdict, level)),
      onClose: () => {
        release?.();
        release = null;
      },
    });
    release = options.holdInput?.() ?? null;
  });
  document.addEventListener('keydown', onKey);

  const handle: RoundOverCard = { element: overlay, close: () => finish(() => options.onClose?.('page')) };
  open = handle;
  document.body.append(overlay);
  primary.focus({ preventScroll: true });
  return handle;
}
