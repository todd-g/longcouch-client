import { randomFraction } from './brand-pick.ts';

/** One tip per loading screen, chosen independently each time. */
const TIPS = [
  {
    id: 'controller',
    title: 'Your controller works here.',
    body: 'PS4, PS5, Xbox or Switch Pro. Connect by Bluetooth or USB, then press any button.',
  },
  {
    id: 'clip',
    title: 'Save the last 20 seconds.',
    body: 'Tap “Save clip” in the bottom bar, or press the ` key on your keyboard (top left, near the numbers). Download and share your clips from your dashboard.',
  },
  {
    id: 'cheats',
    title: 'Skip the unlocking.',
    body: 'Long Couch loads common-sense cheats for popular games, so you don’t have to unlock tracks, courts or special characters.',
  },
] as const;

interface LoadingTip {
  id: string;
  title: string;
  body: string;
  requires_clips: boolean;
  image_url: string | null;
  image_alt: string;
}

const DEFAULT_TIPS: readonly LoadingTip[] = TIPS.map((tip) => ({
  ...tip,
  requires_clips: tip.id === 'clip',
  image_url: null,
  image_alt: '',
}));

function isTip(value: unknown): value is LoadingTip {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    /^[a-z0-9_-]{1,64}$/.test(value.id) &&
    'title' in value &&
    typeof value.title === 'string' &&
    value.title.trim().length > 0 &&
    value.title.length <= 80 &&
    'body' in value &&
    typeof value.body === 'string' &&
    value.body.trim().length > 0 &&
    value.body.length <= 240 &&
    'requires_clips' in value &&
    typeof value.requires_clips === 'boolean' &&
    'image_url' in value &&
    (value.image_url === null ||
      (typeof value.image_url === 'string' &&
        /^\/api\/loading-tip-images\/[a-f0-9]{32}\.webp$/.test(value.image_url))) &&
    'image_alt' in value &&
    typeof value.image_alt === 'string' &&
    value.image_alt.length <= 160
  );
}

declare global {
  interface Window {
    KNClips?: { canSave?(): boolean };
  }
}

export function mountLoadingTips(content: Element) {
  let catalogue = DEFAULT_TIPS;
  let fetching: Promise<void> | null = null;
  const refresh = (): Promise<void> => {
    if (fetching) return fetching;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    fetching = fetch('/api/loading-tips', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const data: unknown = await response.json();
        if (
          typeof data === 'object' &&
          data !== null &&
          'tips' in data &&
          Array.isArray(data.tips) &&
          data.tips.length <= 50 &&
          data.tips.every(isTip)
        )
          catalogue = data.tips;
      })
      .catch(() => {
        /* Keep the last good catalogue or the bundled defaults. */
      })
      .finally(() => {
        clearTimeout(timeout);
        fetching = null;
      });
    return fetching;
  };
  void refresh();
  const lobby = document.getElementById('overlay');
  const observer = new MutationObserver(() => {
    if (lobby && !lobby.classList.contains('hidden')) void refresh();
  });
  if (lobby) observer.observe(lobby, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true });

  const panel = document.createElement('section');
  panel.className = 'game-loading-tip';
  panel.setAttribute('aria-label', 'Did you know?');
  const kicker = document.createElement('p');
  kicker.className = 'game-loading-tip-kicker';
  kicker.textContent = 'Did you know?';
  const title = document.createElement('h2');
  const body = document.createElement('p');
  body.className = 'game-loading-tip-body';
  const artwork = document.createElement('img');
  artwork.className = 'game-loading-tip-image';
  artwork.hidden = true;
  artwork.decoding = 'async';
  artwork.onerror = () => {
    artwork.hidden = true;
  };
  panel.append(artwork, kicker, title, body);
  content.append(panel);

  let active = false;
  return {
    setActive(value: boolean) {
      if (value === active) return;
      active = value;
      if (!active) return;
      const tips = catalogue.filter((tip) => !tip.requires_clips || window.KNClips?.canSave?.());
      const tip = tips[Math.floor(randomFraction() * tips.length)];
      panel.hidden = !tip;
      void refresh(); // Refresh the next screen; never replace a tip while someone is reading.
      if (!tip) return;
      panel.dataset.tip = tip.id;
      title.textContent = tip.title;
      body.textContent = tip.body;
      artwork.hidden = !tip.image_url;
      artwork.alt = tip.image_alt;
      if (tip.image_url) artwork.src = tip.image_url;
      else artwork.removeAttribute('src');
      const keyAt = tip.body.indexOf('`');
      if (keyAt !== -1) {
        const key = document.createElement('kbd');
        key.textContent = '`';
        key.setAttribute('aria-label', 'backtick');
        body.replaceChildren(tip.body.slice(0, keyAt), key, tip.body.slice(keyAt + 1));
      }
    },
  };
}
