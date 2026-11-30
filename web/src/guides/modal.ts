/*
 * The guides in the room: a dialog over the game (play.html), opened from
 * Guides in the toolbar or the lobby, and from the "?" buttons beside the
 * room's controls ([data-guide], at their page). The game keeps running
 * behind it; the room holds the player's input while it's open, the same
 * way the keys helper does (RoomHooks.hold, play.js).
 *
 * Content is web/static/dist/guides.json (scripts/build-guides.mjs), fetched
 * the first time the dialog opens. Links to /guides/... stay in the dialog;
 * any other link opens in a new tab, so nothing here can take you out of
 * the room. The keyboard page mounts the keys guide (window.KNKeys, loaded by
 * play.html) and the controller page loads the pad guide (dist/pad-guide.js)
 * and mounts it for the player's own slot, read-only. Styles: guides.css.
 */

export interface GuideLink {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
}

export interface GuidesData {
  readonly sections: readonly { readonly id: string; readonly title: string; readonly pages: readonly GuideLink[] }[];
  readonly pages: Readonly<
    Record<
      string,
      { readonly title: string; readonly section: string; readonly html: string; readonly interactive?: string }
    >
  >;
}

export type RoomState = 'playing' | 'watching' | 'lobby';

/** What the room tells the dialog (play.js). */
export interface RoomHooks {
  /** The room's game (known_roms.json game_id), for the keyboard guide. */
  gameId(): string | null;
  /** The player's slot: the controller guide shows the pad assigned to it. */
  slot(): number;
  /** What the header says is going on behind the dialog. */
  state(): RoomState;
  /** Hold the player's input while the dialog is open; returns the release. */
  hold(): () => void;
  /** A keyboard layout was saved: the room re-reads the keymap. */
  onKeysChange(): void;
}

interface Mounted {
  destroy(): void;
}

const DATA_URL = '/static/dist/guides.json';
const PAD_SCRIPT = '/static/dist/pad-guide.js';
const PAD_STYLE = '/static/pad-guide.css';

const NOTE: Record<RoomState, string> = {
  playing: 'Game still running. Your buttons are paused until you close this.',
  watching: 'Game still running behind this.',
  lobby: 'You’re still in the room.',
};

let hooks: RoomHooks | null = null;
let data: Promise<GuidesData> | null = null;
let padGuide: Promise<void> | null = null;

/** The room's side of the dialog; until it's called, "?" links just open their page. */
export function configureRoom(room: RoomHooks): void {
  hooks = room;
}

// ── Data ─────────────────────────────────────────────────────────────────

type GuidePage = GuidesData['pages'][string];
type Section = GuidesData['sections'][number];

/** guides.json (our own build), checked field by field; null if it isn't what the build writes. */
export function parseGuidesData(text: string): GuidesData | null {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof root !== 'object' || root === null || !('sections' in root) || !('pages' in root)) return null;
  const { sections: rawSections, pages: rawPages } = root;
  if (!Array.isArray(rawSections) || typeof rawPages !== 'object' || rawPages === null) return null;
  const sections: Section[] = [];
  for (const s of rawSections) {
    if (typeof s !== 'object' || s === null || !('id' in s) || !('title' in s) || !('pages' in s)) return null;
    const { id, title, pages: list } = s;
    if (typeof id !== 'string' || typeof title !== 'string' || !Array.isArray(list)) return null;
    const links: GuideLink[] = [];
    for (const p of list) {
      if (typeof p !== 'object' || p === null || !('slug' in p) || !('title' in p)) return null;
      const { slug, title: pageTitle } = p;
      const summary = 'summary' in p && typeof p.summary === 'string' ? p.summary : '';
      if (typeof slug !== 'string' || typeof pageTitle !== 'string') return null;
      links.push({ slug, title: pageTitle, summary });
    }
    sections.push({ id, title, pages: links });
  }
  const pages: Record<string, GuidePage> = {};
  for (const [slug, p] of Object.entries(rawPages)) {
    if (typeof p !== 'object' || p === null || !('title' in p) || !('section' in p) || !('html' in p)) return null;
    const { title, section, html } = p;
    if (typeof title !== 'string' || typeof section !== 'string' || typeof html !== 'string') return null;
    const interactive = 'interactive' in p && typeof p.interactive === 'string' ? p.interactive : null;
    pages[slug] = interactive === null ? { title, section, html } : { title, section, html, interactive };
  }
  return { sections, pages };
}

/** guides.json, fetched once (and again after a failed load). Also the front door's answers (answer.ts). */
export function loadData(): Promise<GuidesData> {
  data ??= fetch(DATA_URL)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`guides ${r.status}`))))
    .then((text) => parseGuidesData(text) ?? Promise.reject(new Error('guides: bad data')));
  // A failed load is tried again next time.
  data.catch(() => {
    data = null;
  });
  return data;
}

function loadPadGuide(): Promise<void> {
  if (window.KNPads) return Promise.resolve();
  padGuide ??= new Promise<void>((resolve, reject) => {
    if (!document.querySelector(`link[href^="${PAD_STYLE}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = PAD_STYLE;
      document.head.append(link);
    }
    const script = document.createElement('script');
    script.src = PAD_SCRIPT;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      padGuide = null;
      reject(new Error('pad guide'));
    };
    document.head.append(script);
  });
  return padGuide;
}

// ── Links ────────────────────────────────────────────────────────────────

/** Where a link inside the dialog goes: a guide (null slug: the index), or out. */
export function guideTarget(href: string, base: string): { slug: string | null; hash: string } | null {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.origin !== new URL(base).origin) return null;
  const hash = decodeURIComponent(url.hash.slice(1));
  if (url.pathname === '/guides' || url.pathname === '/guides/') return { slug: null, hash };
  const m = /^\/guides\/([a-z0-9-]+)\/?$/.exec(url.pathname);
  return m ? { slug: m[1]!, hash } : null;
}

// ── The dialog ───────────────────────────────────────────────────────────

type Child = Node | string | null | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

interface View {
  readonly dialog: HTMLDialogElement;
  readonly note: HTMLParagraphElement;
  readonly back: HTMLButtonElement;
  readonly full: HTMLAnchorElement;
  readonly side: HTMLElement;
  readonly main: HTMLElement;
}

let view: View | null = null;
let current: string | null = null;
let live: Mounted | null = null;
let release: (() => void) | null = null;
let returnTo: HTMLElement | null = null;
let showing = 0; // bumps on every navigation, so a slow load can't draw over a newer page

function build(): View {
  const dialog = h('dialog', { class: 'gm', 'aria-labelledby': 'gm-title' });
  const back = h(
    'button',
    { type: 'button', class: 'gm-back' },
    h('span', { 'aria-hidden': 'true' }, '‹ '),
    'All guides',
  );
  const note = h('p', { class: 'gm-note', id: 'gm-note' });
  const full = h('a', { class: 'gm-full', href: '/guides', target: '_blank', rel: 'noopener' }, 'Open in a new tab');
  const x = h('button', { type: 'button', class: 'gm-x', 'aria-label': 'Close guides' }, '×');
  const head = h(
    'header',
    { class: 'gm-head' },
    back,
    h('div', { class: 'gm-titles' }, h('h2', { class: 'gm-title', id: 'gm-title' }, 'Guides'), note),
    full,
    x,
  );
  const side = h('nav', { class: 'gm-side', 'aria-label': 'Guides' });
  const main = h('div', { class: 'gm-main', tabindex: '-1' });
  dialog.append(head, h('div', { class: 'gm-body' }, side, main));
  dialog.setAttribute('aria-describedby', 'gm-note');
  document.body.append(dialog);

  x.addEventListener('click', () => dialog.close());
  back.addEventListener('click', () => void show(null, ''));
  // A click on the dimmed game behind it closes it, like the keys helper.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('click', onLink);
  // Escape, the X, the backdrop: every way out ends here.
  dialog.addEventListener('close', onClose);
  return { dialog, note, back, full, side, main };
}

function onLink(e: MouseEvent): void {
  if (!(e.target instanceof Element) || e.defaultPrevented) return;
  const a = e.target.closest('a[href]');
  if (!(a instanceof HTMLAnchorElement) || a.classList.contains('gm-full')) return;
  const href = a.getAttribute('href') ?? '';
  e.preventDefault();
  if (href.startsWith('#')) {
    scrollToId(decodeURIComponent(href.slice(1)));
    return;
  }
  const target = guideTarget(href, location.href);
  if (target) void show(target.slug, target.hash);
  else window.open(a.href, '_blank', 'noopener');
}

function scrollToId(id: string): void {
  if (!view || !id) return;
  const el = view.main.querySelector(`#${CSS.escape(id)}`);
  if (el instanceof HTMLElement) el.scrollIntoView({ block: 'start' });
}

function unmount(): void {
  live?.destroy();
  live = null;
}

/** Undo an open: unmount, give input back. Safe to call twice. */
function cleanUp(): void {
  showing++;
  unmount();
  release?.();
  release = null;
  view?.main.replaceChildren();
  current = null;
}

const visible = (el: HTMLElement | null): el is HTMLElement =>
  !!el?.isConnected && (el.checkVisibility?.() ?? el.offsetParent !== null);

function onClose(): void {
  // The close event is queued: if the dialog was opened again before it ran, it isn't ours.
  if (view?.dialog.open) return;
  cleanUp();
  const to = returnTo;
  returnTo = null;
  // Back where it was; if that's gone or hidden (the game ended, a menu closed), the Guides button.
  const fallback = Array.from(document.querySelectorAll<HTMLElement>('[data-guide=""]')).find(visible) ?? null;
  const target = visible(to) ? to : fallback;
  target?.focus({ preventScroll: true });
}

function drawSide(guides: GuidesData): void {
  if (!view) return;
  view.side.replaceChildren(
    h(
      'button',
      { type: 'button', class: 'gm-side-home', 'aria-current': current === null ? 'page' : 'false' },
      'All guides',
    ),
    ...guides.sections.map((s) =>
      h(
        'div',
        { class: 'gm-side-group' },
        h('p', { class: 'gm-side-title' }, s.title),
        h(
          'ul',
          {},
          ...s.pages.map((p) => {
            const link = h('a', { href: `/guides/${p.slug}` }, p.title);
            if (p.slug === current) link.setAttribute('aria-current', 'page');
            return h('li', {}, link);
          }),
        ),
      ),
    ),
  );
  view.side.querySelector('.gm-side-home')?.addEventListener('click', () => void show(null, ''));
}

function drawIndex(guides: GuidesData): void {
  if (!view) return;
  view.main.replaceChildren(
    h(
      'div',
      { class: 'gm-index' },
      h('h3', { class: 'gm-h1', tabindex: '-1' }, 'What do you need?'),
      ...guides.sections.map((s) =>
        h(
          'section',
          { class: 'gm-card' },
          h('h4', { class: 'gm-card-title' }, s.title),
          h(
            'ul',
            {},
            ...s.pages.map((p) =>
              h(
                'li',
                {},
                h(
                  'a',
                  { href: `/guides/${p.slug}` },
                  h('span', { class: 'gm-card-page' }, p.title),
                  h('span', { class: 'gm-card-say' }, p.summary),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

async function mountLive(kind: string, box: HTMLElement, token: number): Promise<void> {
  const room = hooks;
  if (kind === 'keyboard' && window.KNKeys) {
    box.className = 'keys-guide gm-live';
    live = window.KNKeys.mountGuide(box, {
      gameId: room?.gameId() ?? null,
      onChange: () => room?.onKeysChange(),
    });
    return;
  }
  if (kind === 'controller') {
    box.className = 'pad-guide gm-live';
    box.append(h('p', { class: 'gm-wait' }, 'Loading the controller guide…'));
    try {
      await loadPadGuide();
    } catch {
      if (token === showing) box.replaceChildren(h('p', { class: 'gm-wait' }, 'Couldn’t load the controller guide.'));
      return;
    }
    if (token !== showing || !window.KNPads) return;
    // Room-safe: reads the player's own slot, never reassigns or restarts the manager.
    live = window.KNPads.mountPadGuide(box, { slot: room?.slot() ?? 0 });
  }
}

async function show(slug: string | null, hash: string): Promise<void> {
  if (!view) return;
  const token = ++showing;
  unmount();
  let guides: GuidesData;
  try {
    if (!data) view.main.replaceChildren(h('p', { class: 'gm-wait' }, 'Loading…'));
    guides = await loadData();
  } catch {
    if (token !== showing) return;
    const retry = h('button', { type: 'button', class: 'gm-retry' }, 'Try again');
    retry.addEventListener('click', () => void show(slug, hash));
    view.main.replaceChildren(h('p', { class: 'gm-wait' }, 'Couldn’t load the guides. ', retry));
    return;
  }
  if (token !== showing || !view.dialog.open) return;
  const page = slug ? guides.pages[slug] : undefined;
  current = page ? slug : null;
  view.dialog.dataset.view = page ? 'page' : 'index';
  view.full.href = current ? `/guides/${current}` : '/guides';
  drawSide(guides);
  if (!page || !current) {
    drawIndex(guides);
  } else {
    const section = guides.sections.find((s) => s.id === page.section);
    const body = h('div', { class: 'gm-doc-body' });
    // Our own build's HTML (scripts/build-guides.mjs), from the same origin as this page.
    body.innerHTML = page.html;
    const article = h(
      'article',
      { class: 'gm-doc' },
      section ? h('p', { class: 'gm-kicker' }, section.title) : null,
      h('h3', { class: 'gm-h1', tabindex: '-1' }, page.title),
      body,
    );
    view.main.replaceChildren(article);
    if (page.interactive) {
      const box = h('div', {});
      article.append(box);
      void mountLive(page.interactive, box, token);
    }
  }
  view.main.scrollTop = 0;
  if (hash) scrollToId(hash);
  view.main.querySelector<HTMLElement>('.gm-h1')?.focus({ preventScroll: true });
}

/** Open the guides at a page (or the index), over whatever's running. */
export function openGuides(slug: string | null = null, hash = ''): void {
  view ??= build();
  if (!view.dialog.open) {
    // A close whose event hasn't run yet: finish it before holding input again.
    cleanUp();
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    view.note.textContent = hooks ? NOTE[hooks.state()] : '';
    view.note.hidden = !hooks;
    view.dialog.dataset.state = hooks?.state() ?? '';
    view.dialog.showModal();
    release = hooks?.hold() ?? null;
  }
  void show(slug, hash);
}

export function closeGuides(): void {
  if (!view?.dialog.open) return;
  view.dialog.close();
  cleanUp();
}

/** "?" buttons and Guides links ([data-guide]) open the dialog in a room; elsewhere they're plain links. */
export function wireHelpLinks(): void {
  document.addEventListener('click', (e) => {
    if (!hooks || !(e.target instanceof Element)) return;
    const el = e.target.closest<HTMLElement>('[data-guide]');
    if (!el || (view?.dialog.contains(el) ?? false)) return;
    e.preventDefault();
    const [slug = '', hash = ''] = (el.dataset.guide ?? '').split('#');
    openGuides(slug || null, hash);
  });
}
