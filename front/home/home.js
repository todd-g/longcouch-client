// The games in the room picture play while it's on screen. Reduced motion,
// signed in (the picture isn't shown) or a browser that won't play it: the still.
(() => {
  const video = document.getElementById('rp-video');
  if (!video || !('IntersectionObserver' in window)) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let seen = false;
  const sync = () => {
    if (seen && !reduce.matches) video.play().catch(() => {});
    else video.pause();
  };
  new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting;
    sync();
  }).observe(video);
  reduce.addEventListener('change', sync);
})();

// The send-off above the footer: the still is already this load's couch
// (longcouch-brand.min.js). As it nears the screen, the live 3D couch
// (/gate/couch-mark.js, loaded only then) takes over, and its four seats
// press like a full couch sitting down. Reduced motion or no WebGL: the still.
(() => {
  const marks = [...document.querySelectorAll('.sendoff .couch-mark')];
  if (!marks.length || !('IntersectionObserver' in window)) return;
  let script = null;
  const load = () =>
    (script ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/gate/couch-mark.js';
      s.onload = resolve;
      s.onerror = reject;
      document.head.append(s);
    }));
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        load()
          .then(() => {
            const mark = window.KNCore?.Brand?.mountCouchMark(entry.target, '/static/couch');
            mark?.ready.then(() => mark.setPlayers(4));
          })
          .catch(() => {});
      }
    },
    { rootMargin: '0px 0px 200px' },
  );
  for (const mark of marks) io.observe(mark);
})();

// The plans table's free time, said exactly ("60 minutes" beats "Limited"):
// the server's own setting, from /api/stats/public. Signed out only, since
// that's who sees the table; without an answer the words stay as written.
(() => {
  if (document.documentElement.classList.contains('signed-in')) return;
  const cells = document.querySelectorAll('[data-free-minutes]');
  const words = document.querySelectorAll('[data-free-minutes-words]');
  if (!cells.length && !words.length) return;
  fetch('/api/stats/public', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((stats) => {
      const n = Number(stats?.free_minutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) return;
      const amount = n % 60 === 0 && n >= 120 ? `${n / 60} hours` : n === 1 ? '1 minute' : `${n} minutes`;
      for (const el of cells) el.textContent = amount;
      for (const el of words) el.textContent = `${amount} of play a day`;
    })
    .catch(() => {});
})();

// The plans table's buttons, counted (LCStats.track, /lc-stats.js): which plan
// a visitor reached for. The link itself does the rest.
(() => {
  for (const a of document.querySelectorAll('.plans-go a')) {
    const plan = new URL(a.href, location.href).searchParams.get('plan') || 'free';
    a.addEventListener('click', () => window.LCStats?.track?.('plans_cta', { plan }));
  }
})();

// "Chrome on your Mac works": a small yes beside "Nothing to install", for a
// desktop browser recent enough to run the game. Only ever good news: on a
// phone, a tablet, an in-app browser or anything old, it stays hidden and the
// page says nothing about it. The room does the real check (play.js).
(() => {
  const el = document.getElementById('browser-ok');
  const words = document.getElementById('browser-ok-words');
  if (!el || !words) return;
  const ua = navigator.userAgent;
  // Phones and tablets, including an iPad that says it's a Mac.
  if (navigator.userAgentData?.mobile) return;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return;
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return;
  // Chat and social apps' built-in browsers turn off what the game needs.
  if (/FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Snapchat|Line\/|MicroMessenger|Twitter|TikTok|; wv\)/i.test(ua)) return;
  // What the room can't run without.
  if (typeof WebAssembly !== 'object' || typeof RTCPeerConnection !== 'function') return;
  if (typeof AudioWorkletNode !== 'function') return;

  const version = (re) => Number(re.exec(ua)?.[1] || 0);
  let name = null;
  if (/Edg\//.test(ua)) name = version(/Edg\/(\d+)/) >= 110 ? 'Edge' : null;
  else if (/OPR\//.test(ua)) name = version(/OPR\/(\d+)/) >= 96 ? 'Opera' : null;
  else if (/Firefox\//.test(ua)) name = version(/Firefox\/(\d+)/) >= 115 ? 'Firefox' : null;
  else if (/Chrome\//.test(ua)) name = version(/Chrome\/(\d+)/) >= 110 ? 'Chrome' : null;
  else if (/Safari\//.test(ua)) name = version(/Version\/(\d+)/) >= 16 ? 'Safari' : null;
  if (!name) return;

  const device = /CrOS/.test(ua)
    ? 'your Chromebook'
    : /Macintosh/.test(ua)
      ? 'your Mac'
      : /Windows/.test(ua)
        ? 'your PC'
        : /Linux/.test(ua)
          ? 'Linux'
          : null;
  words.textContent = device ? `${name} on ${device} works` : `${name} works`;
  el.hidden = false;
})();

// ── CouchBots ─────────────────────────────────────────────────────────────
// Every CouchBot on the page: Play a CouchBot (#couchbots), the Dojo card,
// the closer, and the signed-in home's card (home/dash.js). The
// marks and each level's words come from web/src/couchbots (KNCouchBots,
// static/dist/couchbots.js); the slots for them are sized in the markup, so
// they land without moving anything.

// The marks: [data-cb-face] the CouchBot's face, [data-cb-bars] the heat bars,
// each at its level, warmed to the lamp (no player sits here).
(() => {
  const CB = window.KNCouchBots;
  if (!CB) return;
  for (const el of document.querySelectorAll('[data-cb-face], [data-cb-bars]')) {
    const level = CB.parseLevel(el.dataset.cbFace || el.dataset.cbBars);
    if (!level) continue;
    el.innerHTML = el.dataset.cbFace ? CB.face(level) : CB.bars(level);
    el.classList.add('cb-heat');
    el.setAttribute('aria-hidden', 'true');
  }
})();

// Play a CouchBot (#couchbots): a game and a level, and everything follows
// the pick: each card's tell for that game, the Play key's words and link,
// "Or fill the couch" (not for Mario Tennis, which is singles), the Dojo
// links (to that game's own tab), the game in
// the small print, and the link a phone sends itself. Reads the radios as
// they are, so Back keeps a pick.
(() => {
  const CB = window.KNCouchBots;
  const box = document.querySelector('[data-cb-picker]');
  if (!CB || !box) return;
  const picked = (name) => box.querySelector(`input[name="${name}"]:checked`)?.value;
  const sync = () => {
    const game = CB.parseGame(picked('cb-game')) || 'goldeneye';
    const level = CB.parseLevel(picked('cb-level')) || 'hard';
    box.dataset.game = game;
    box.dataset.level = level;
    for (const el of box.querySelectorAll('[data-cb-tell]')) {
      el.textContent = CB.levelCopy(game, CB.parseLevel(el.dataset.cbTell) || level).tell;
    }
    for (const el of box.querySelectorAll('[data-cb-game-name]')) el.textContent = CB.gameName(game);
    // Mario Tennis's short set and how long it takes.
    for (const el of box.querySelectorAll('[data-cb-game-note]')) el.textContent = CB.matchNote?.(game) ?? '';
    const play = box.querySelector('[data-cb-play]');
    play.textContent = `Play ${CB.gameName(game)} · ${CB.levelName(level)}`;
    play.href = CB.challengePath({ level, game });
    const all = box.querySelector('[data-cb-all]');
    all.href = CB.challengePath({ level: 'all', game });
    // Mario Tennis is singles: no "fill the couch". "Watch them train" goes to
    // the picked game's own tab of the Dojo.
    const singles = (CB.mostBots?.(game) ?? 3) === 1;
    box.querySelector('[data-cb-fill]').hidden = singles;
    for (const el of box.querySelectorAll('[data-cb-dojo]')) {
      if (CB.dojoPath) el.href = CB.dojoPath(game);
      el.dataset.game = game;
    }
    for (const el of [play, all, ...box.querySelectorAll('[data-send-later]')]) {
      el.dataset.game = game;
      if (el !== all) el.dataset.level = level;
    }
  };
  box.addEventListener('change', sync);
  sync();
  addEventListener('pageshow', (e) => e.persisted && sync());
})();

// A card's "How it plays" (#couchbots): the level dialog (KNCouchBots.openLevels)
// at that card's level, in the game picked above. Its footer plays the level
// and game it's showing, through the same /couchbot link as the Play key. A
// phone can't run the game, so there it says watch them train instead.
(() => {
  const CB = window.KNCouchBots;
  const box = document.querySelector('[data-cb-picker]');
  if (!CB?.openLevels || !box) return;
  const play = (level, game) => ({
    href: CB.challengePath({ level, game }),
    text: `Play ${CB.gameName(game)} · ${CB.levelName(level)}`,
  });
  box.addEventListener('click', (e) => {
    const how = e.target.closest?.('[data-cb-how]');
    if (!how) return;
    const level = CB.parseLevel(how.dataset.cbHow) || 'hard';
    const game = CB.parseGame(box.querySelector('input[name="cb-game"]:checked')?.value) || 'goldeneye';
    window.LCStats?.track?.('couchbot_levels', { where: 'section', level, game });
    const phone = document.documentElement.classList.contains('lc-phone');
    CB.openLevels(phone ? { level, game } : { level, game, link: play });
  });
})();

// Which CouchBot key was pressed (LCStats.track, /lc-stats.js), like the
// plans table's: where on the page, and the level and game it carried (null
// for none). The link itself does the rest.
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-cb-cta]');
  if (!el) return;
  window.LCStats?.track?.('couchbot_cta', {
    where: el.dataset.cbCta,
    level: el.dataset.level || null,
    game: el.dataset.game || null,
  });
});

// "Send yourself the link for later" (a phone, html.lc-phone): the challenge's
// link, to open on a laptop or desktop. The phone's own share menu, or the
// clipboard where there isn't one, or the link written out to copy by hand.
document.addEventListener('click', async (e) => {
  const button = e.target.closest?.('[data-send-later]');
  const CB = window.KNCouchBots;
  if (!button || !CB) return;
  const level = CB.parseChallengeLevel(button.dataset.level) || 'hard';
  const challenge = { level, game: CB.parseGame(button.dataset.game) };
  const url = new URL(CB.challengePath(challenge), location.origin).href;
  const who = CB.challengeName(challenge);
  const where = challenge.game ? ` in ${CB.gameName(challenge.game)}` : '';
  // A pair of keys (one per game, [data-send-group]) shares one note, under both.
  const anchor = button.closest('[data-send-group]') || button;
  const say = (words) => {
    let note = anchor.nextElementSibling;
    if (!note?.classList.contains('send-note')) {
      note = document.createElement('p');
      note.className = 'send-note';
      note.setAttribute('role', 'status');
      anchor.after(note);
    }
    note.textContent = words;
  };
  if (navigator.share) {
    try {
      await navigator.share({
        title: `Long Couch · ${who}`,
        text: `Take on ${who}${where} on Long Couch. Open it on a laptop or desktop.`,
        url,
      });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // closed the share menu
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    say('Link copied. Open it on your laptop or desktop.');
  } catch {
    say(`Open this on your laptop or desktop: ${url}`);
  }
});

// The Dojo's Temple (home/temple.js): loaded only as a map nears the screen,
// then it runs itself (only while it's on screen, still with reduce motion on).
(() => {
  const canvases = [...document.querySelectorAll('canvas[data-temple]')];
  if (!canvases.length || !('IntersectionObserver' in window)) return;
  let script = null;
  const load = () =>
    (script ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/home/temple.js';
      s.onload = resolve;
      s.onerror = reject;
      document.head.append(s);
    }));
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        const card = entry.target.closest('section');
        load()
          .then(() =>
            window.LCTemple?.mount(entry.target, {
              feed: card?.querySelector('[data-temple-feed]'),
              legend: card?.querySelector('[data-temple-legend]'),
            }),
          )
          .catch(() => {});
      }
    },
    { rootMargin: '0px 0px 300px' },
  );
  for (const canvas of canvases) io.observe(canvas);
})();
