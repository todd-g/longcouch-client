import { pageBrand } from './brand-pick.ts';
import * as Brand from './couch-mark.ts';
import { buildLockup } from './lockup.ts';
import { mountLoadingTips } from './loading-tips.ts';
import { trimFor } from './trim/page.ts';

/** Enhance both current markup and game pages served by an older backend. */
export function mountGameBranding(): void {
  const loading = document.getElementById('game-loading');
  const content = loading?.querySelector('.game-loading-content');
  if (!loading || !content || loading.dataset.couchBrand === 'ready') return;
  loading.dataset.couchBrand = 'ready';
  // Older game pages still contain the port bars or the stock spinner.
  for (const old of content.querySelectorAll('.ms-boot, .game-loading-spinner')) old.remove();
  const trim = trimFor(pageBrand().couchId);
  if (trim) {
    loading.style.setProperty('--loading-accent', trim.accent);
    loading.style.setProperty('--loading-body', trim.body);
  }
  const tips = mountLoadingTips(content);
  window.KNCore = Object.assign(window.KNCore ?? {}, { Brand });

  let stage = document.getElementById('game-loading-couch');
  if (!stage) {
    stage = document.createElement('div');
    stage.id = 'game-loading-couch';
    stage.className = 'couch-mark game-loading-couch';
    stage.setAttribute('aria-hidden', 'true');
    const poster = document.createElement('img');
    poster.src = '/static/couch-fallback.webp';
    poster.alt = '';
    const canvas = document.createElement('canvas');
    canvas.hidden = true;
    stage.append(poster, canvas);
    content.prepend(stage);
  }
  const couch = Brand.mountCouchMark(stage, '/static/couch');
  const poster = stage.querySelector('img');
  if (!poster) return;
  const applyPoster = (image: HTMLImageElement) => {
    image.src = poster.src;
    image.dataset.couchId = stage.dataset.couchId;
    image.onerror = () => {
      image.onerror = null;
      image.src = '/static/couch-fallback.webp';
    };
  };
  for (const image of document.querySelectorAll<HTMLImageElement>('img.crew-mark')) applyPoster(image);

  // The game bar carries the full lockup: this load's couch, then its LONGCOUCH style.
  const toolbar = document.getElementById('toolbar');
  const current = document.getElementById('toolbar-couch');
  if (toolbar && !current?.classList.contains('lc-lockup')) {
    const lockup = buildLockup(document, pageBrand());
    lockup.id = 'toolbar-couch';
    lockup.classList.add('toolbar-couch');
    lockup.setAttribute('role', 'img');
    lockup.setAttribute('aria-label', 'Longcouch');
    if (current) current.replaceWith(lockup);
    else toolbar.prepend(lockup);
  }
  // The lobby's header carries the same lockup.
  const lobbySlot = document.getElementById('lobby-couch');
  if (lobbySlot && !lobbySlot.classList.contains('lc-lockup')) {
    const lockup = buildLockup(document, pageBrand());
    lockup.id = 'lobby-couch';
    lockup.classList.add('lobby-couch');
    lockup.setAttribute('role', 'img');
    lockup.setAttribute('aria-label', 'Longcouch');
    lobbySlot.replaceWith(lockup);
  }

  const update = () => {
    const visible = !loading.classList.contains('hidden') && !loading.classList.contains('fade-out');
    couch.setRotating(visible);
    stage.dataset.loading = visible ? 'busy' : loading.classList.contains('fade-out') ? 'complete' : 'idle';
    // Readiness is reported by play.js from the actual roster and peer
    // connections. Leave headroom until the game really starts; time alone
    // never fills the couch. Older backends use the faint, breathing state.
    const readiness = Math.max(0, Math.min(1, Number(loading.dataset.bootReady) || 0));
    stage.style.setProperty('--loading-opacity', String(0.35 + 0.45 * readiness));
    tips.setActive(visible);
  };
  const observer = new MutationObserver(update);
  observer.observe(loading, { attributes: true, attributeFilter: ['class', 'data-boot-ready'] });
  update();
  window.addEventListener(
    'pagehide',
    () => {
      observer.disconnect();
      tips.setActive(false);
    },
    { once: true },
  );
}
