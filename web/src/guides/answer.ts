/*
 * One answer from the guides, in a small dialog. The front door's help links
 * carry data-answer="slug#heading-id" and open just that part of the guide
 * (the heading and what's under it, up to the next heading), with a link to
 * the whole guide at the bottom. Without this script, or with a modifier key
 * held, they're plain links to the guide page.
 *
 * Content is guides.json, shared with the room's dialog (loadData, modal.ts).
 * Styles are guides.css (.gm, .gm-answer), loaded the first time one opens.
 */
import { loadData } from './modal.ts';

const STYLE = '/static/guides.css';

/** A section of a guide page: its heading's HTML (anchor link dropped) and the HTML under it. */
export interface Answer {
  readonly title: string;
  readonly html: string;
}

const H2 = /<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g;
// The "#" beside each heading: it points into the guide page, not this one.
const ANCHOR = /<a class="gd-anchor"[\s\S]*?<\/a>/g;

/**
 * The section of a page's HTML (our own build's, scripts/build-guides.mjs)
 * under the h2 with this id. An empty id is the page's opening, before its
 * first heading; it has no title of its own. Null if there's no such heading.
 */
export function answerFrom(pageHtml: string, id: string): Answer | null {
  const heads = [...pageHtml.matchAll(H2)];
  if (!id) {
    const end = heads[0]?.index ?? pageHtml.length;
    const html = pageHtml.slice(0, end).replace(ANCHOR, '').trim();
    return html ? { title: '', html } : null;
  }
  const i = heads.findIndex((m) => m[1] === id);
  const head = heads[i];
  if (!head) return null;
  const start = head.index + head[0].length;
  const end = heads[i + 1]?.index ?? pageHtml.length;
  const title = head[2]!.replace(ANCHOR, '').trim();
  return { title, html: pageHtml.slice(start, end).replace(ANCHOR, '').trim() };
}

// ── The dialog ───────────────────────────────────────────────────────────

interface View {
  readonly dialog: HTMLDialogElement;
  readonly kicker: HTMLParagraphElement;
  readonly title: HTMLHeadingElement;
  readonly body: HTMLDivElement;
  readonly more: HTMLAnchorElement;
}

let view: View | null = null;
let style: Promise<void> | null = null;
let returnTo: HTMLElement | null = null;
let showing = 0;

function loadStyle(): Promise<void> {
  style ??= new Promise<void>((resolve) => {
    const have = document.querySelector<HTMLLinkElement>(`link[href^="${STYLE}"]`);
    if (have?.sheet) return resolve();
    const link = have ?? document.createElement('link');
    // Unstyled is still readable: open either way.
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => resolve(), { once: true });
    if (!have) {
      link.rel = 'stylesheet';
      link.href = STYLE;
      document.head.append(link);
    }
  });
  return style;
}

function build(): View {
  const dialog = document.createElement('dialog');
  dialog.className = 'gm gm-answer';
  dialog.setAttribute('aria-labelledby', 'gma-title');
  dialog.innerHTML = `
    <header class="gm-answer-head">
      <div class="gm-titles">
        <p class="gm-kicker" id="gma-kicker"></p>
        <h2 class="gm-answer-title" id="gma-title" tabindex="-1"></h2>
      </div>
      <button type="button" class="gm-x" aria-label="Close">×</button>
    </header>
    <div class="gm-answer-main">
      <div class="gm-doc-body"></div>
    </div>
    <footer class="gm-answer-foot">
      <a class="gm-answer-more" href="/guides"></a>
      <button type="button" class="gm-answer-done">Got it</button>
    </footer>`;
  document.body.append(dialog);
  const close = (): void => dialog.close();
  dialog.querySelector('.gm-x')!.addEventListener('click', close);
  dialog.querySelector('.gm-answer-done')!.addEventListener('click', close);
  // A click on the page behind it closes it.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener('close', () => {
    showing++;
    const to = returnTo;
    returnTo = null;
    if (to?.isConnected) to.focus({ preventScroll: true });
  });
  return {
    dialog,
    kicker: dialog.querySelector('.gm-kicker')!,
    title: dialog.querySelector('.gm-answer-title')!,
    body: dialog.querySelector('.gm-doc-body')!,
    more: dialog.querySelector('.gm-answer-more')!,
  };
}

/**
 * Open one answer: the section `id` of the guide `slug` (empty: its opening).
 * Resolves false when the guides or that section can't be had, so the caller
 * can go to the page instead.
 */
export async function openAnswer(slug: string, id = ''): Promise<boolean> {
  const token = ++showing;
  let page;
  try {
    [page] = await Promise.all([loadData().then((d) => d.pages[slug]), loadStyle()]);
  } catch {
    return false;
  }
  const answer = page ? answerFrom(page.html, id) : null;
  if (!page || !answer) return false;
  if (token !== showing) return true;
  view ??= build();
  view.kicker.textContent = answer.title ? page.title : 'Guide';
  // Our own build's HTML (scripts/build-guides.mjs), from the same origin as this page.
  view.title.innerHTML = answer.title || page.title;
  view.body.innerHTML = answer.html;
  view.more.href = `/guides/${slug}${id ? `#${id}` : ''}`;
  view.more.textContent = `Read the whole guide: ${page.title}`;
  if (!view.dialog.open) {
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    view.dialog.showModal();
  }
  view.body.parentElement!.scrollTop = 0;
  view.title.focus({ preventScroll: true });
  return true;
}

/** Links with data-answer="slug#id" open their answer; held modifier keys keep the plain link. */
export function wireAnswerLinks(): void {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!(e.target instanceof Element)) return;
    const link = e.target.closest<HTMLAnchorElement>('a[data-answer]');
    if (!link || view?.dialog.contains(link)) return;
    const [slug = '', id = ''] = (link.dataset.answer ?? '').split('#');
    if (!slug) return;
    e.preventDefault();
    void openAnswer(slug, id).then((ok) => {
      if (!ok) location.href = link.href;
    });
  });
}
