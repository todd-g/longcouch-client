/**
 * Site analytics: PostHog (product analytics + session replay) and Google
 * Analytics 4. Served as /lc-stats.js, with the server's settings in place of
 * the placeholder below (server/src/site_stats.py); without settings it does
 * nothing.
 *
 * Replay records a sample of browser sessions (cfg.posthog.replay.sample, a
 * percent), decided once per PostHog session so a visit is recorded whole or
 * not at all, on the pages its scope allows: `all`, or `signed-in` (signed-in
 * visitors, and the room's own page, /play). A private clip link (/s/) is
 * never recorded. Nor is a game in progress: the play page records its lobby
 * and play.js calls LCStats.inGame(true) when a game starts and inGame(false)
 * when it ends.
 *
 * URLs can carry credentials (a clip link's token, a room code, a crew's
 * door code in ?door=), so neither service sees a query string or one of
 * those path segments: see clean(). Elements that show a code carry the
 * ph-no-capture class, which keeps them out of replays and autocapture.
 *
 * A browser sending Global Privacy Control gets neither service.
 *
 * LCStats.track(name, props) records a named step (the checkout funnel:
 * static/checkout.js) in both services. Props are plain words and numbers,
 * never a URL, code or name. Safe before PostHog loads: steps wait for it.
 */
(function () {
  'use strict';

  const cfg = __LC_STATS__;
  let inGame = false;
  let posthog = null;
  const playPage = /^\/(?:g\/[a-f0-9]{16}\/)?play(?:\.html)?$/.test(location.pathname);
  // A private clip link: its token is the whole credential, so no replay.
  const tokenPage = /^\/s\//.test(location.pathname);

  const replay = cfg?.posthog?.replay;
  function signedIn() {
    try {
      return localStorage.getItem('lc-account') === '1'; // lc-account.js
    } catch (_) {
      return false;
    }
  }
  // Asked again whenever replay might change: signing in or out on a page
  // (LCAccount.onChange) moves a signed-in-scope visitor in or out.
  function replayPage() {
    if (tokenPage || !replay) return false;
    return replay.scope === 'all' || (replay.scope === 'signed-in' && (playPage || signedIn()));
  }
  let sampled = false; // this PostHog session is in the sample
  let recording = false;

  // A session is in the sample when its id hashes (FNV-1a) under the percent:
  // the same answer on every page of the visit.
  function inSample(sessionId, percent) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < sessionId.length; i++) {
      hash ^= sessionId.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash % 10000 < percent * 100;
  }

  function applyReplay() {
    if (!posthog) return;
    const on = replayPage() && sampled && !inGame;
    if (on === recording) return;
    recording = on;
    if (on) posthog.startSessionRecording();
    else posthog.stopSessionRecording();
  }

  // Called by play.js; safe before PostHog has loaded.
  function setInGame(on) {
    inGame = !!on;
    applyReplay();
  }
  const waiting = []; // steps tracked before PostHog loaded
  function track(name, props) {
    if (typeof name !== 'string' || !name) return;
    const clean = {};
    for (const [k, v] of Object.entries(props || {})) {
      if (['string', 'number', 'boolean'].includes(typeof v)) clean[k] = typeof v === 'string' ? v.slice(0, 40) : v;
    }
    if (posthog) posthog.capture(name, clean);
    else if (waiting.length < 50) waiting.push([name, clean]);
    if (window.gtag) window.gtag('event', name, clean);
  }
  window.LCStats = { inGame: setInGame, track };

  if (!cfg || navigator.globalPrivacyControl) return;

  // This site's URLs keep their shape and campaign tags only; another site's
  // keep only their origin.
  const SECRET_PATH = /^\/(s|r|sessions)\/[^/]+/;
  function cleanPath(path) {
    return path.replace(SECRET_PATH, '/$1/:id');
  }
  function clean(href) {
    if (!href || typeof href !== 'string') return href;
    let url;
    try {
      url = new URL(href, location.href);
    } catch (_) {
      return '';
    }
    if (url.origin !== location.origin) return `${url.origin}/`;
    const utm = new URLSearchParams();
    for (const [k, v] of url.searchParams) if (k.startsWith('utm_')) utm.set(k, v);
    const query = utm.toString();
    return url.origin + cleanPath(url.pathname) + (query ? `?${query}` : '');
  }
  const here = clean(location.href);
  const referrer = clean(document.referrer);

  function load(src, onload) {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    // The play page is cross-origin isolated (COEP): both CDNs answer CORS.
    s.crossOrigin = 'anonymous';
    if (onload) s.onload = onload;
    document.head.appendChild(s);
  }

  // PostHog's URL-bearing properties ($current_url, $referrer, $pathname,
  // their $initial_/$session_entry_ variants, ...), on the event and on the
  // person.
  function scrub(props) {
    if (!props) return;
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (typeof value !== 'string' || !/(url|referrer|pathname)$/i.test(key)) continue;
      props[key] = value.startsWith('/') ? cleanPath(value) : clean(value);
    }
  }

  if (cfg.posthog) {
    const ph = cfg.posthog;
    load(`${ph.assets}/static/array.js`, () => {
      if (!window.posthog?.init) return;
      window.posthog.init(ph.key, {
        api_host: ph.host,
        ui_host: ph.ui,
        person_profiles: 'identified_only',
        mask_all_element_attributes: true, // link targets can hold invite codes
        // Replay starts off everywhere; applyReplay() turns it on for a
        // session in the sample, on a page in scope, outside a game.
        disable_session_recording: true,
        session_recording: {
          maskAllInputs: true, // nicknames, door codes, emails
        },
        before_send(event) {
          if (!event) return event;
          scrub(event.properties);
          scrub(event.$set);
          scrub(event.$set_once);
          return event;
        },
        loaded(instance) {
          posthog = instance;
          for (const [name, props] of waiting.splice(0)) posthog.capture(name, props);
          // Called now and whenever PostHog starts a new session (idle, or a
          // day old).
          posthog.onSessionId?.((sessionId) => {
            sampled = typeof sessionId === 'string' && !!sessionId && inSample(sessionId, Number(replay?.sample) || 0);
            applyReplay();
          });
          window.LCAccount?.onChange?.(() => applyReplay());
        },
      });
    });
  }

  if (cfg.ga) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () {
      // gtag.js reads the arguments object itself, not an array.
      // biome-ignore lint/complexity/noArguments: required by gtag.js
      window.dataLayer.push(arguments);
    };
    window.gtag('js', new Date());
    window.gtag('config', cfg.ga, { page_location: here, page_referrer: referrer });
    load(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(cfg.ga)}`);
  }
})();
