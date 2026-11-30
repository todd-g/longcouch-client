/*
 * The first look around a room (play.html's lobby): a short tour that
 * lights up one spot at a time, with the rest of the room dimmed, and a card
 * beside it that says what to do there.
 *
 *   1. Load your game     the game file box (#rom-section)
 *   2. Check your controls the controller and keyboard step (#gamepad-area)
 *   3. Invite a friend    the invite link in the next open seat, or Invite
 *                         (the host's tour only)
 *
 * Who sees it, once per browser, whether they finish or skip:
 *  - host: a new account. /start marks the browser after a sign-up
 *    (localStorage 'lc-tour:first-room' = 'pending', static/start.js).
 *  - guest: a player (not watching) who had never loaded a game in this
 *    browser when the page opened (no 'kaillera-rom-hash' then: play.js drops
 *    it later when the cached game isn't the room's) and hasn't had the
 *    guest tour ('lc-tour:guest').
 * The room's page asks (`offer`) on its first room update in the lobby, once
 * it knows whether it hosts. Tutorial in the lobby's header runs it again
 * (`start`), as does ?tour=1 on the room's page.
 *
 * The lit spot stays live: a click there reaches the room (the file picker,
 * Configure Controller), and the tour waits. Clicks on the dim do nothing.
 * Next, Skip, Esc. A step whose spot isn't on the page is passed over; if the
 * lobby goes away (the game starts), the tour ends.
 */

export type Role = 'host' | 'guest';

const KEYS: Record<Role, string> = { host: 'lc-tour:first-room', guest: 'lc-tour:guest' };
const PLAYED_KEY = 'kaillera-rom-hash'; // play.js: set the first time a game file loads here
const START_DELAY_MS = 700;
const GAP = 16; // between the lit spot and the card
const EDGE = 16; // the card's least distance from the window's edge
const PAD = 8; // the lit spot's margin around its target
const DOCK_BELOW = 760; // narrower windows: the card sits along the bottom

type Part = string | { readonly b: string } | { readonly guide: string; readonly text: string };

interface Step {
  readonly id: string;
  /** Only in this role's tour; both when unset. */
  readonly only?: Role;
  readonly target: () => HTMLElement | null;
  readonly title: string;
  readonly lines: readonly (readonly Part[])[];
  /** Smaller, under the lines: the fine print. */
  readonly note?: readonly Part[];
}

const shown = (el: HTMLElement | null): el is HTMLElement => {
  if (!el || el.hidden) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
const byId = (id: string) => () => document.getElementById(id);

// One goal a step. Links open the guide over the room ([data-guide], guides/modal.ts).
const ROM_HELP: readonly Part[] = [{ guide: 'your-game', text: 'More about ROMs' }];

const STEPS: readonly Step[] = [
  {
    id: 'game',
    only: 'host',
    target: byId('rom-section'),
    title: 'Load your game',
    lines: [
      [
        'A ROM is a game saved as a file. Drop yours onto the dashed box, then tick the box to confirm it’s your own copy.',
      ],
    ],
    note: ROM_HELP,
  },
  {
    id: 'game',
    only: 'guest',
    target: byId('rom-section'),
    title: 'Load your game',
    lines: [
      [
        'A ROM is a game saved as a file. Drop the same one your friend picked onto the dashed box, then tick the box to confirm it’s your own copy.',
      ],
    ],
    note: ROM_HELP,
  },
  {
    id: 'controls',
    target: byId('gamepad-area'),
    title: 'Use your controller',
    lines: [
      [
        'The controller you already have works: PlayStation, Xbox or Switch. Plug it in and press a button. No controller? Use your keyboard.',
      ],
    ],
    note: [{ guide: 'controller', text: 'Connecting a controller' }],
  },
  {
    id: 'invite',
    only: 'host',
    target: () => {
      const seat = document.getElementById('seat-invite');
      return shown(seat) ? seat : document.getElementById('copy-link');
    },
    title: 'Invite a friend',
    lines: [['Send this link to a friend. They don’t need an account.']],
  },
];

const store = {
  get: (key: string): string | null => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: (key: string, value: string): void => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* blocked storage: they may see it again, which is fine */
    }
  },
};

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const render = (parts: readonly Part[]): (Node | string)[] =>
  parts.map((part) => {
    if (typeof part === 'string') return part;
    if ('b' in part) return el('strong', '', part.b);
    const a = el('a', 'tour-link', part.text);
    a.href = `/guides/${part.guide}`;
    a.dataset.guide = part.guide;
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  });

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

let running: { end: () => void } | null = null;

/** Run this role's tour now (it replaces one already running). */
export function start(role: Role = 'host'): void {
  running?.end();
  const steps = STEPS.filter((s) => (!s.only || s.only === role) && shown(s.target()));
  if (!steps.length) return;

  const root = el('div', 'lobby-tour');
  const spot = el('div', 'tour-spot');
  const above = el('div', 'tour-block');
  const below = el('div', 'tour-block');
  const before = el('div', 'tour-block');
  const after = el('div', 'tour-block');
  const blocks = [above, below, before, after];
  const count = el('p', 'tour-count');
  const title = el('h2', 'tour-title');
  title.id = 'tour-title';
  const body = el('div', 'tour-body');
  body.id = 'tour-body';
  const skip = el('button', 'tour-skip', 'Skip tour');
  skip.type = 'button';
  const next = el('button', 'tour-next', 'Next');
  next.type = 'button';
  const card = el('div', 'tour-card', count, title, body, el('div', 'tour-acts', skip, next));
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', title.id);
  card.setAttribute('aria-describedby', body.id);
  card.tabIndex = -1;
  root.append(spot, ...blocks, card);
  document.body.append(root);

  let index = -1;
  let frame = 0;
  let last = '';
  let moveTimer = 0;
  let scrolled = false;

  const place = (): void => {
    frame = requestAnimationFrame(place);
    const target = steps[index]?.target() ?? null;
    if (!shown(target)) {
      // The lobby went away (the game started) or this spot did.
      end();
      return;
    }
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const r = target.getBoundingClientRect();
    const hole: Box = {
      x: Math.max(0, r.left - PAD),
      y: Math.max(0, r.top - PAD),
      w: Math.min(vw, r.right + PAD) - Math.max(0, r.left - PAD),
      h: Math.min(vh, r.bottom + PAD) - Math.max(0, r.top - PAD),
    };
    // The card's size is its size beside a spot, measured once per step and
    // window size: docked, it's wider and shorter, which would flip the choice.
    const key = [hole.x, hole.y, hole.w, hole.h, vw, vh, index].map(Math.round).join();
    if (key === last) return;
    last = key;
    card.classList.remove('docked');
    card.style.cssText = '';
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;

    spot.style.cssText = `left:${hole.x}px;top:${hole.y}px;width:${hole.w}px;height:${hole.h}px`;
    above.style.cssText = `left:0;top:0;width:100%;height:${hole.y}px`;
    below.style.cssText = `left:0;top:${hole.y + hole.h}px;width:100%;bottom:0`;
    before.style.cssText = `left:0;top:${hole.y}px;width:${hole.x}px;height:${hole.h}px`;
    after.style.cssText = `left:${hole.x + hole.w}px;top:${hole.y}px;right:0;height:${hole.h}px`;

    const clampX = (x: number) => Math.min(Math.max(EDGE, x), vw - cw - EDGE);
    const clampY = (y: number) => Math.min(Math.max(EDGE, y), vh - ch - EDGE);
    let at: { x: number; y: number } | null = null;
    if (vw >= DOCK_BELOW) {
      if (hole.x - GAP - cw >= EDGE) at = { x: hole.x - GAP - cw, y: clampY(hole.y) };
      else if (hole.x + hole.w + GAP + cw <= vw - EDGE) at = { x: hole.x + hole.w + GAP, y: clampY(hole.y) };
      else if (hole.y + hole.h + GAP + ch <= vh - EDGE) at = { x: clampX(hole.x), y: hole.y + hole.h + GAP };
      else if (hole.y - GAP - ch >= EDGE) at = { x: clampX(hole.x), y: hole.y - GAP - ch };
    }
    card.classList.toggle('docked', !at);
    card.style.cssText = at ? `left:${at.x}px;top:${at.y}px` : '';
    // Docked along the bottom (its height is capped, it scrolls), the lit spot
    // goes to the top of the window, above the card.
    if (!at && !scrolled && hole.y + hole.h > vh - card.offsetHeight - EDGE - GAP) {
      scrolled = true;
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  };

  const show = (i: number): void => {
    const step = steps[i];
    if (!step) return;
    index = i;
    count.textContent = `${i + 1} of ${steps.length}`;
    title.textContent = step.title;
    body.replaceChildren(
      ...step.lines.map((line) => el('p', '', ...render(line))),
      ...(step.note ? [el('p', 'tour-note', ...render(step.note))] : []),
    );
    const lastStep = i === steps.length - 1;
    next.textContent = lastStep ? 'Got it' : 'Next';
    skip.hidden = lastStep;
    root.dataset.step = step.id;
    scrolled = false;
    const target = step.target();
    if (target) {
      const r = target.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) {
        target.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
      }
    }
    // Glide from the last spot to this one; otherwise follow the page exactly.
    if (i > 0 && !reducedMotion()) {
      root.classList.add('moving');
      clearTimeout(moveTimer);
      moveTimer = window.setTimeout(() => root.classList.remove('moving'), 420);
    }
    card.focus({ preventScroll: true });
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Esc in a dialog over the room (a guide, Configure Controller) is that dialog's.
    if (document.querySelector('dialog[open]')) return;
    end();
  };

  const end = (): void => {
    if (running !== handle) return;
    running = null;
    cancelAnimationFrame(frame);
    clearTimeout(moveTimer);
    document.removeEventListener('keydown', onKey, true);
    store.set(KEYS[role], 'done');
    root.classList.add('leaving');
    const remove = () => root.remove();
    if (reducedMotion()) remove();
    else setTimeout(remove, 200);
  };

  next.addEventListener('click', () => {
    if (index < steps.length - 1) show(index + 1);
    else end();
  });
  skip.addEventListener('click', () => end());
  // The dim covers the room, which scrolls on its own: the wheel still moves it.
  for (const block of blocks) {
    block.addEventListener('wheel', (e) => document.getElementById('overlay')?.scrollBy(0, e.deltaY), {
      passive: true,
    });
  }
  document.addEventListener('keydown', onKey, true);

  const handle = { end };
  running = handle;
  show(0);
  place();
}

let offered = false;
// Read as the page loads, before the room can clear it.
const playedHere = store.get(PLAYED_KEY) !== null;

/** The room's page, in the lobby, once it knows its role: runs the tour if this is their first time. */
export function offer(role: Role): void {
  if (offered) return;
  offered = true;
  const forced = new URLSearchParams(location.search).get('tour') === '1';
  const first = role === 'host' ? store.get(KEYS.host) === 'pending' : store.get(KEYS.guest) === null && !playedHere;
  if (forced || first) setTimeout(() => start(role), START_DELAY_MS);
}

/** Stop it, as Skip does (the game is starting, say). */
export function stop(): void {
  running?.end();
}

export const lobbyTour = { start, offer, stop };
