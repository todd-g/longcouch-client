import { type BrandPick, pageBrand, randomFraction, wordmarkById } from './brand-pick.ts';
import { COUCHES } from './couch-data.ts';
import { posterUrl, setCouch, setWord } from './lockup.ts';
import { WORDMARKS } from './wordmark-data.ts';

/*
 * Every page gets a fresh couch and LONGCOUCH style on each load. The front
 * page's header (data-brand-flip) shuffles through a few of each first and
 * lands on its pick; everywhere else shows the pick straight away.
 */

const pick = pageBrand();

// The beats of the shuffle, in ms: quick at first, settling into the pick.
const BEATS = [55, 55, 60, 65, 75, 90, 110, 135, 170, 220, 290];
// Past this, the shuffle is skipped rather than shown half-loaded.
const PRELOAD_MS = 1200;

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(randomFraction() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** A decoded image, or null if it failed: a failed beat would flash an empty slot. */
function preload(src: string): Promise<HTMLImageElement | null> {
  const image = new Image();
  image.alt = '';
  image.src = src;
  return image.decode().then(
    () => image,
    () => null,
  );
}

const loaded = (images: (HTMLImageElement | null)[]): images is HTMLImageElement[] =>
  images.every((image) => image !== null);

function land(lockup: HTMLElement, final: BrandPick): void {
  setCouch(lockup.querySelector<HTMLElement>('.lc-couch')!, final.couchId);
  setWord(lockup.querySelector<HTMLElement>('.lc-word')!, wordmarkById(final.styleId) ?? WORDMARKS[0]);
  lockup.style.removeProperty('--lc-fit');
  if (lockup.dataset.flip) lockup.dataset.flip = 'done';
}

async function shuffleInto(lockup: HTMLElement, final: BrandPick): Promise<void> {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return land(lockup, final);
  const couchSlot = lockup.querySelector<HTMLElement>('.lc-couch')!;
  const wordSlot = lockup.querySelector<HTMLElement>('.lc-word')!;
  // Five other couches and five other styles; the couch turns every other beat.
  const couches = shuffled(COUCHES.filter((couch) => couch.id !== final.couchId))
    .slice(0, 5)
    .map((couch) => couch.id);
  const styles = shuffled(WORDMARKS.filter((style) => style.id !== final.styleId)).slice(0, 5);
  const finalStyle = wordmarkById(final.styleId) ?? WORDMARKS[0];
  // Hold the height the widest style allows, so a narrow screen doesn't jump.
  lockup.style.setProperty('--lc-fit', String(Math.max(finalStyle.width, ...styles.map((style) => style.width))));
  lockup.dataset.flip = 'loading';

  const loads = Promise.all([
    Promise.all([...couches, final.couchId].map((id) => preload(posterUrl(id)))),
    Promise.all([...styles, finalStyle].map((style) => preload(style.svg))),
  ]);
  const ready = await Promise.race([
    loads,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), PRELOAD_MS)),
  ]);
  // Too slow or any artwork missing: show the pick without the shuffle.
  if (!ready || !loaded(ready[0]) || !loaded(ready[1])) return land(lockup, final);
  const [couchImages, wordImages] = ready;

  lockup.dataset.flip = 'running';
  for (let beat = 0; beat < BEATS.length; beat++) {
    const c = Math.floor(beat / 2) % couches.length;
    const s = beat % styles.length;
    couchSlot.replaceChildren(couchImages[c]!);
    couchSlot.dataset.couchId = String(couches[c]);
    wordSlot.replaceChildren(wordImages[s]!);
    setWord(wordSlot, styles[s]!);
    await new Promise((resolve) => setTimeout(resolve, BEATS[beat]));
  }
  couchSlot.replaceChildren(couchImages[couchImages.length - 1]!);
  wordSlot.replaceChildren(wordImages[wordImages.length - 1]!);
  land(lockup, final);
}

// A lockup that isn't drawn (the front page's pitch, under a signed-in
// browser's home) skips the shuffle no one would see, and its art waits until
// it's on screen. Measured before any of them change, so layout runs once.
const targets = [...document.querySelectorAll<HTMLElement>('.brand:not(#brand), .brand-sm')];
const drawn = targets.map((target) => target.getClientRects().length > 0);

targets.forEach((target, i) => {
  if (!drawn[i]) target.dataset.lcLazy = '';
  target.classList.add('longcouch-brand', 'lc-lockup');
  target.setAttribute('aria-label', 'Longcouch');
  const couch = document.createElement('span');
  couch.className = 'lc-couch';
  const word = document.createElement('span');
  word.className = 'lc-word';
  target.replaceChildren(couch, word);
  if (drawn[i] && target.hasAttribute('data-brand-flip')) void shuffleInto(target, pick);
  else land(target, pick);
});

// A couch slot that brings its own 3D mount (the front page's send-off) gets
// this load's still now; the page swaps in the live couch when it's needed.
for (const slot of document.querySelectorAll<HTMLElement>('.lc-couch[data-lc-couch]')) {
  setCouch(slot, pick.couchId);
}

// Markup that already holds its couch (the room gate's live 3D couch) only needs the word.
for (const slot of document.querySelectorAll<HTMLElement>('.lc-word[data-lc-word]')) {
  setWord(slot, wordmarkById(pick.styleId) ?? WORDMARKS[0]);
}
