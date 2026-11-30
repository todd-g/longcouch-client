import { COUCHES } from './couch-data.ts';
import { type BrandPick, type Wordmark, wordmarkById } from './brand-pick.ts';
import { WORDMARKS } from './wordmark-data.ts';

/**
 * The lockup: the couch, then LONGCOUCH on one line, the letters exactly as
 * tall as the couch. Sizing lives in longcouch-brand.css and follows the lockup width; the art inside each slot
 * overhangs it (the poster's padding and shadow, a style's drop or outline).
 */

const FALLBACK_POSTER = '/static/couch-fallback.webp';

/**
 * An empty slot's image. Art the page marks data-lc-lazy (the front page's
 * send-off, far below the fold, or a lockup that isn't drawn yet) loads when
 * it nears the screen, not with what's on it.
 */
function newImage(slot: HTMLElement): HTMLImageElement {
  const image = slot.ownerDocument.createElement('img');
  image.alt = '';
  image.decoding = 'async';
  if (slot.closest('[data-lc-lazy]')) image.loading = 'lazy';
  slot.replaceChildren(image);
  return image;
}

export function posterUrl(couchId: number): string {
  const couch = COUCHES.find((entry) => entry.id === couchId) ?? COUCHES[0];
  return couch.poster.replace('/gate/couch/', '/static/couch/');
}

/** Fill a couch slot with that couch's still. */
export function setCouch(slot: HTMLElement, couchId: number): void {
  const image = slot.querySelector<HTMLImageElement>('img') ?? newImage(slot);
  image.src = posterUrl(couchId);
  image.onerror = () => {
    image.onerror = null;
    image.src = FALLBACK_POSTER;
  };
  slot.dataset.couchId = String(couchId);
}

/** Fill a word slot with a style, and size its lockup to that style's width. */
export function setWord(slot: HTMLElement, style: Wordmark): void {
  const image = slot.querySelector<HTMLImageElement>('img') ?? newImage(slot);
  const [x, y, w, h] = style.box;
  image.src = style.svg;
  slot.style.setProperty('--lc-bx', String(x));
  slot.style.setProperty('--lc-by', String(y));
  slot.style.setProperty('--lc-bw', String(w));
  slot.style.setProperty('--lc-bh', String(h));
  slot.dataset.wordmark = style.id;
  const lockup = slot.closest<HTMLElement>('.lc-lockup');
  lockup?.style.setProperty('--lc-w', String(style.width));
}

/** A complete lockup for a pick. */
export function buildLockup(doc: Document, pick: BrandPick): HTMLElement {
  const lockup = doc.createElement('span');
  lockup.className = 'lc-lockup';
  const couch = doc.createElement('span');
  couch.className = 'lc-couch';
  const word = doc.createElement('span');
  word.className = 'lc-word';
  lockup.append(couch, word);
  setCouch(couch, pick.couchId);
  setWord(word, wordmarkById(pick.styleId) ?? WORDMARKS[0]);
  return lockup;
}
