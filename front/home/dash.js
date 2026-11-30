// The signed-in home (#dash in front/home.html): your rooms, your plan in
// one line, your latest clips, your recent sessions. Shown when
// home/account-flag.js thinks this browser is signed in; web/static/lc-account.js
// confirms it (our sign-in cookie, or Clerk when there's none), and if it
// says otherwise the pitch comes back. The header (nav, account menu, Sign
// out) and the footer are the signed-in pages' own, static/lc-shell.js; the
// looks, static/lc-app.css.
//
// Data, all with this browser's identity and the sign-in cookie (lc-account.js):
//   GET /api/me/account   name, plan, your rooms (oldest first; the first is
//                         "your room"), the room limit, 3-day pass end, free
//                         minutes left, a live room (docs/rooms-spec.md)
//   GET /api/me/billing   only on Clubhouse: when it renews (or ends)
//   GET /api/me/clips     the newest clips across every browser on the account
//   GET /api/me/sessions  every session, newest first
// Each section draws as its answer arrives; one failing leaves the others.
//
// Going to a room is straight into its lobby: POST /api/rooms/{id}/enter,
// keep the host pass (static/lc-enter.js), then play_url. No gate, no
// loading page. A room's settings are its own page, /rooms/<slug or code>.
//
// Play a CouchBot (#dash-couchbot, under the rooms): a level (Hard to start
// with), then a game key, GoldenEye 007 or Mario Kart 64, into your room the
// same way, with ?couchbot=<level>&couchbot_game=<game> on play_url so the
// lobby seats it and loads that game (KNCouchBots, static/dist/couchbots.js).
// It's in the markup and needs nothing from the server until it's pressed, so
// it's there at first paint. A game this browser has a copy of (the room's
// game library; only its keys are read) says so and moves first.
//
// Loading: the markup holds placeholder shapes. This browser keeps the last
// home it drew (localStorage 'lc-home': name, plan, rooms, recent sessions,
// how many clips; never clip URLs, which expire), so a return visit shows it
// at once and then refreshes. It's dropped on sign-out and when a different
// account signs in.
(() => {
  const root = document.documentElement;
  if (!root.classList.contains('signed-in')) return;

  const A = window.LCAccount;
  const C = window.LCClips;
  const CB = window.KNCouchBots;
  const $ = (id) => document.getElementById(id);
  const CLIPS = 6; // one row on a laptop; the rest live under Clips (/clips)
  const SESSIONS = 5;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const link = (href, text, cls = 'button') => {
    const a = el('a', cls, text);
    a.href = href;
    return a;
  };

  // ── The last home this browser drew ────────────────────────────────────

  const CACHE_KEY = 'lc-home';
  const cache = {
    read: () => {
      try {
        const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        return c && c.v === 2 ? c : null;
      } catch {
        return null;
      }
    },
    write: (patch) => {
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ ...cache.read(), ...patch, v: 2 }));
      } catch {}
    },
    clear: () => {
      try {
        localStorage.removeItem(CACHE_KEY);
      } catch {}
    },
  };

  // The placeholder shapes, to put back if the cache turns out to be someone else's.
  const blank = Object.fromEntries(
    ['hello', 'dash-rooms', 'plan-words', 'plan-acts', 'dash-clips', 'dash-sessions'].map((id) => [
      id,
      $(id).innerHTML,
    ]),
  );
  const unrender = () => {
    for (const [id, html] of Object.entries(blank)) $(id).innerHTML = html;
    $('plan-strip').hidden = false;
    $('plan-strip').setAttribute('data-loading', '');
    for (const id of ['clips-empty', 'sessions-empty', 'clips-more', 'sessions-more']) $(id).hidden = true;
  };

  // Bumped by every load and by signing out: an answer from an older one is dropped.
  let generation = 0;

  const pitch = () => {
    generation += 1;
    cache.clear();
    root.classList.remove('signed-in');
  };

  // ── Your rooms ─────────────────────────────────────────────────────────

  const shortLink = (url) => new URL(url, location.origin).href.replace(/^https?:\/\//, '').replace(/\/$/, '');

  // A room's own page: /rooms/<slug>, or /rooms/xxxx-xxxx by its code.
  const roomPage = (room) =>
    `/rooms/${encodeURIComponent(room.slug || `${String(room.code).slice(0, 4)}-${String(room.code).slice(4)}`)}`;
  // Clubhouse rooms have settings; a free room's page is just its sessions.
  const settingsLink = (room, clubhouse = true) => {
    const a = link(roomPage(room), null, 'room-card-settings');
    if (!clubhouse) {
      a.append('Past sessions');
      a.setAttribute('aria-label', `Past sessions in ${room.display_name || 'your room'}`);
      return a;
    }
    const gear = el('span', '', '⚙');
    gear.setAttribute('aria-hidden', 'true');
    a.append(gear, 'Settings');
    a.setAttribute('aria-label', `Settings for ${room.display_name || 'your room'}`);
    return a;
  };

  // Into the room as its host, straight to the lobby, with a CouchBot
  // waiting if `challenge` says so. The Terms not on record yet: /start
  // asks, then takes them in (and the challenge with them). No room: "your
  // room", which the server makes if there isn't one yet.
  const enterRoom = async (room, button, status, challenge = null) => {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    status.textContent = '';
    try {
      window.LCEnter.seedName(A.user());
      const answer = await window.LCEnter.enter(A.api, room);
      location.assign(challenge ? CB.withChallenge(answer.play_url, challenge) : answer.play_url);
    } catch (err) {
      button.removeAttribute('aria-busy');
      if (err?.status === 403 && /terms/i.test(err.message || '')) {
        const start = new URLSearchParams(room ? { room: room.id } : {});
        if (challenge) start.set('couchbot', challenge.level);
        if (challenge?.game) start.set('couchbot_game', challenge.game);
        location.assign(`/start?${start}`);
        return;
      }
      status.textContent =
        err?.plain || (err?.status && err.message && !err.message.startsWith('HTTP '))
          ? err.message
          : "Couldn't open your room. Try again.";
    }
  };

  // A room's `live` (GET /api/me/account): `players` is everyone in but you,
  // `you` says a page of yours is in there right now (another tab, another
  // computer). A seat your closed page left behind counts as neither, so
  // your own leftovers never say "Join them".
  const liveLine = (live) => {
    const n = Number(live.players) || 0;
    const people = live.you
      ? n && `${n} other ${n === 1 ? 'player' : 'players'} in`
      : `${n === 1 ? '1 player' : `${n} players`} in`;
    return [live.game_name, people].filter(Boolean).join(' · ');
  };

  const roomCard = (room, { several, live, clubhouse }) => {
    const card = el('article', `room-card${several || room.active === false ? '' : ' solo'}`);
    const head = el('div', 'room-card-head');
    if (clubhouse && room.active !== false && window.N65Crest) {
      const crest = el('span', 'room-card-crest');
      crest.setAttribute('aria-hidden', 'true');
      crest.innerHTML = window.N65Crest.svg({
        name: room.display_name,
        year: room.est_year,
        initials: room.initials,
        colors: room.colors,
        size: 44,
      });
      head.append(crest);
    }
    const words = el('div', 'room-card-words');
    words.append(el('h2', 'room-card-name', room.display_name || 'Your room'));
    // A closed room's link, just said; an open one's goes in the copy box below.
    if (room.url && room.active === false) words.append(el('p', 'room-card-link', shortLink(room.url)));
    head.append(words);
    card.append(head);

    if (room.active === false) {
      card.dataset.state = 'closed';
      card.append(el('p', 'room-card-more', 'Closed for now. It opens again, just as it was, with Clubhouse.'));
      const acts = el('div', 'room-card-acts');
      acts.append(link('/checkout?plan=clubhouse', 'Reopen with Clubhouse', 'button ghost'), settingsLink(room));
      card.append(acts);
      return card;
    }

    // Nobody in but a seat of yours that's gone: the room isn't open.
    if (live && !live.you && !(Number(live.players) > 0)) live = null;
    if (live) {
      card.dataset.state = 'live';
      const line = el('p', 'room-card-live');
      const dot = el('span', 'live-dot');
      dot.setAttribute('aria-hidden', 'true');
      const words = el('span');
      words.append(el('b', '', live.you ? "You're in there now. " : 'Open now. '), liveLine(live));
      line.append(dot, words);
      card.append(line);
    }

    const acts = el('div', 'room-card-acts');
    const label = live?.you ? 'Go back in' : live ? 'Join them' : several ? 'Open' : 'Go to your room';
    const go = el('button', `button${several ? '' : ' big'}`, label);
    go.type = 'button';
    const status = el('p', 'room-card-note');
    status.setAttribute('role', 'status');
    go.addEventListener('click', () => enterRoom(room, go, status));
    acts.append(go, settingsLink(room, clubhouse || several));
    const share = el('div', 'room-card-share');
    share.append(window.LCShell.copyBox(room.invite_url || room.url));
    card.append(share, acts, status);
    return card;
  };

  // Where room 2 would be: Clubhouse under its limit, a new room.
  const moreCard = (account, rooms) => {
    const clubhouse = account.plan === 'clubhouse';
    if (clubhouse) {
      if (rooms.length >= (Number(account.room_limit) || 5)) return null;
      const card = el('a', 'room-card room-card-new');
      card.href = '/rooms/new';
      card.append(
        el('span', 'room-card-name', 'New room'),
        el('span', 'room-card-more', 'Another group of friends? Give them a room of their own.'),
      );
      return card;
    }
    // Free or 3-day pass: nothing beside the room. What a paid plan adds is
    // one quiet line in the plan strip below, not a card level with his room.
    return null;
  };

  const renderRooms = (account) => {
    const box = $('dash-rooms');
    const rooms = Array.isArray(account?.rooms) ? account.rooms : [];
    if (!rooms.length) {
      // No answer (or no rooms yet): one way in, through /start, which makes your room.
      const card = el('article', 'room-card');
      card.append(el('h2', 'room-card-name', 'Your room'));
      const acts = el('div', 'room-card-acts');
      acts.append(link('/start', 'Go to your room', 'button big'));
      card.append(acts);
      box.replaceChildren(card);
      return;
    }
    const clubhouse = account.plan === 'clubhouse';
    const liveId = account.live_room?.room_id || null;
    const liveOf = (r) => r.live || (r.id === liveId ? account.live_room : null);
    // The live room first; otherwise the server's order (oldest first).
    const sorted = [...rooms].sort((a, b) => Boolean(liveOf(b)) - Boolean(liveOf(a)));
    const open = rooms.filter((r) => r.active !== false);
    const several = open.length > 1;
    const cards = sorted.map((r) => roomCard(r, { several, live: liveOf(r), clubhouse }));
    const more = moreCard(account, rooms);
    if (more) cards.push(more);
    box.replaceChildren(...cards);
  };

  // ── The top: hello and your rooms ──────────────────────────────────────

  const clerkName = () => A.user()?.firstName || A.user()?.username || '';
  const setHello = (name) => {
    $('hello').textContent = name ? `Hey, ${name}.` : 'Hey.';
  };

  // The account as last drawn (the cache, then the server): which room a CouchBot goes to.
  let shownAccount = null;

  const renderTop = (account) => {
    shownAccount = account;
    if (account?.name) A.named(account.name); // renamed on another device
    setHello(account?.name || clerkName());
    document.title = 'Home · Long Couch';
    renderRooms(account);
  };

  // ── Play a CouchBot ────────────────────────────────────────────────────

  // The level picker (KNCouchBots.picker), then a key per game: your first open
  // room (or "your room" before the server has said which), with the CouchBot
  // at the picked level waiting in it and the game named for the lobby to load.
  // Every key carries the level ("vs CouchBot · Hard" and its bars); a phone's
  // keys send the link instead (home/home.js). "How the levels differ", by the
  // picker, opens the level dialog at the pick, in the first game's key; its
  // "Play against Hard" picks that level and presses that game's key. A phone
  // can't run the game, so there the dialog says watch them train instead.
  const couchbotCard = () => {
    const card = $('dash-couchbot');
    if (!CB || !card) {
      if (card) card.hidden = true;
      return;
    }
    const status = $('cb-dash-note');
    const face = card.querySelector('[data-cb-face]');
    const levelNow = () => CB.parseLevel(card.querySelector('input:checked')?.value) || 'hard';
    $('cb-dash-pick').innerHTML = CB.picker('hard', { name: 'cb-dash-level', label: 'CouchBot level' });
    const sync = () => {
      const level = levelNow();
      face.innerHTML = CB.face(level);
      for (const el of card.querySelectorAll('[data-cb-key-level]'))
        el.textContent = `vs CouchBot · ${CB.levelName(level)}`;
      for (const el of card.querySelectorAll('[data-cb-key-bars]')) el.innerHTML = CB.bars(level);
      for (const el of card.querySelectorAll('button[data-level]')) el.dataset.level = level;
    };
    card.addEventListener('change', sync);
    const games = $('cb-dash-games');
    const play = (key, where = 'home') => {
      if (!key || card.querySelector('[aria-busy="true"]')) return;
      const level = levelNow();
      const game = CB.parseGame(key.dataset.game);
      window.LCStats?.track?.('couchbot_cta', { where, level, game });
      const rooms = Array.isArray(shownAccount?.rooms) ? shownAccount.rooms : [];
      const room = rooms.find((r) => r.active !== false) || null;
      enterRoom(room, key, status, { level, game });
    };
    games.addEventListener('click', (e) => play(e.target.closest('button[data-game]')));
    const pickLevel = (level) => {
      const radio = card.querySelector(`input[name="cb-dash-level"][value="${level}"]`);
      if (radio) radio.checked = true;
      sync();
    };
    $('cb-dash-how')?.addEventListener('click', () => {
      const level = levelNow();
      // The first key's game: the one this browser has a copy of, when it has one.
      const game = CB.parseGame(games.querySelector('button[data-game]')?.dataset.game) || 'goldeneye';
      window.LCStats?.track?.('couchbot_levels', { where: 'home', level, game });
      if (root.classList.contains('lc-phone')) {
        CB.openLevels({ level, game });
        return;
      }
      CB.openLevels({
        level,
        game,
        onPick: (picked, shown) => {
          pickLevel(picked);
          play(games.querySelector(`button[data-game="${shown}"]`), 'home-levels');
        },
      });
    });
    sync();
    // "Your copy is ready": games this browser has loaded before go first.
    CB.copiesHere?.()
      .then((ready) => {
        if (!ready.length) return;
        const box = $('cb-dash-games');
        box.classList.add('has-ready');
        for (const game of CB.readyFirst(ready)) {
          const key = box.querySelector(`[data-game="${game}"]`);
          if (!key) continue;
          key.toggleAttribute('data-ready', ready.includes(game));
          box.append(key);
        }
      })
      .catch(() => {});
  };

  // ── Your plan ──────────────────────────────────────────────────────────

  const untilLabel = (epoch) => {
    const d = C.toDate(epoch);
    if (!d) return '';
    const time = C.timeLabel(d);
    const today = new Date().toDateString() === d.toDateString();
    if (today) return `today at ${time}`;
    // Passes add up: past the coming week, a weekday alone could be either one.
    const far = d.getTime() - Date.now() > 6 * 24 * 60 * 60 * 1000;
    const day = far ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'short' };
    return `${d.toLocaleDateString('en-US', day)} at ${time}`;
  };
  const dayLabel = (epoch) => {
    const d = C.toDate(epoch);
    return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
  };

  // One quiet line under the rooms: the plan, what it comes with, and the
  // step up. Clubhouse: when it renews or ends, from Plan & billing's own answer.
  let billing = null; // GET /api/me/billing, or null
  const clubhouseWords = (account) => {
    const n = account.rooms?.length || 0;
    const base = `4 players, no time limit, ${n} of ${Number(account.room_limit) || 5} rooms`;
    const sub = billing?.subscription?.current_period_end ? billing.subscription : null;
    if (!sub) return billing?.comp ? `${base} · on the house` : base;
    const when = dayLabel(sub.current_period_end);
    if (sub.cancel_at_period_end) return `${base} · ends ${when}`;
    if (sub.status === 'past_due') return `${base} · your last payment didn't go through`;
    return `${base} · renews ${when}`;
  };

  let planAccount = null;
  const renderPlan = (account) => {
    const strip = $('plan-strip');
    strip.removeAttribute('data-loading');
    planAccount = account;
    if (!account?.plan) {
      strip.hidden = true;
      return;
    }
    const acts = [];
    let name = '';
    let words = '';
    if (account.plan === 'clubhouse') {
      name = 'Clubhouse';
      words = clubhouseWords(account);
    } else if (account.plan === 'day') {
      name = '3-day pass';
      const until = untilLabel(account.day_pass_until);
      words = `4 players, no time limit${until ? ` · ends ${until}` : ''}`;
      acts.push(link('/checkout?plan=clubhouse', 'Clubhouse · $4.99/mo', 'button ghost'));
    } else {
      name = 'Free';
      const per = account.free?.minutes_per_day;
      const left = Math.max(0, Math.floor(Number(account.free?.minutes_left) || 0));
      words = per
        ? `2 players, ${per} minutes a day · ${left ? `${left} left today` : 'used up for today'}`
        : '2 players';
      // One way up, in what it gets him; checkout shows both plans side by side.
      acts.push(link('/checkout?plan=day', '4 players, no time limit', 'button ghost'));
    }
    $('plan-words').replaceChildren(el('b', '', name), ` · ${words}`);
    $('plan-acts').replaceChildren(...acts);
    strip.dataset.plan = account.plan;
    strip.hidden = false;
  };

  const loadBilling = async (account, current) => {
    if (account?.plan !== 'clubhouse') return;
    try {
      const answer = await A.api('GET', '/api/me/billing');
      if (!current()) return;
      billing = answer;
      if (planAccount === account) renderPlan(account);
    } catch {}
  };

  // ── Your clips ─────────────────────────────────────────────────────────

  // New links for a clip once its old ones have run out (they last 15
  // minutes): GET /api/me/clips/<id>, which only reads.
  const freshClip = (clip) => async () => {
    const again = await A.api('GET', `/api/me/clips/${encodeURIComponent(clip.id)}`).catch(() => null);
    return again?.clip || null;
  };

  // Each clip opens its own page (/clips/<id>); nothing plays here.
  const renderClips = (clips, account) => {
    const list = Array.isArray(clips) ? clips : [];
    const tiles = list.slice(0, CLIPS).map((clip) => {
      const href = `/clips/${encodeURIComponent(clip.id)}`;
      const words = clip.game_name || clip.room_name || 'Clip';
      const day = C.dayLabel({ started_at: clip.recorded_at });
      const fig = C.tile(clip, { href, label: `Watch ${words}, ${day}`, fresh: freshClip(clip) });
      const cap = el('figcaption');
      const a = link(href, words, '');
      a.tabIndex = -1; // the tile above is the same link
      cap.append(a, el('span', '', day));
      fig.append(cap);
      return fig;
    });
    $('dash-clips').replaceChildren(...tiles);
    $('clips-more').hidden = !list.length;
    $('clips-empty').hidden = list.length > 0;
    if (!list.length) {
      $('clips-empty').textContent =
        'Press Save clip (or the ` key) in a room to keep the last 20 seconds. They land here.';
    }
  };

  // ── Recent sessions ────────────────────────────────────────────────────

  // Each a row with its first few snaps and clips as prints (LCClips.sessionRow).
  const sessionRow = (s) => C.sessionRow(s);

  const renderSessions = (sessions) => {
    const list = Array.isArray(sessions) ? sessions : [];
    $('dash-sessions').replaceChildren(...list.slice(0, SESSIONS).map(sessionRow));
    $('sessions-more').hidden = list.length <= SESSIONS;
    $('sessions-empty').hidden = list.length > 0;
  };

  // ── Load ───────────────────────────────────────────────────────────────

  const settle = (p) => p.then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, e }));
  // What's on screen so far: the cache or a fresh answer (false: still placeholders).
  const drawn = { account: false, clips: false, sessions: false };

  // The cached home, drawn before the server has answered.
  const drawCached = () => {
    let signedIn = false;
    try {
      signedIn = localStorage.getItem('lc-account') === '1';
    } catch {}
    if (!signedIn) return;
    const c = cache.read();
    if (!c?.account) return;
    renderTop(c.account);
    renderPlan(c.account);
    drawn.account = true;
    if (Array.isArray(c.sessions)) {
      renderSessions(c.sessions);
      drawn.sessions = true;
    }
    // Clips: as many shapes as there were clips (their URLs don't keep), or the empty note.
    const n = Number(c.clipCount);
    if (n === 0) {
      renderClips([], c.account);
      drawn.clips = true;
    } else if (n > 0) {
      const placeholders = [...$('dash-clips').children];
      while (placeholders.length > Math.min(n, CLIPS)) placeholders.pop().remove();
    }
  };

  // A list that didn't load: nothing drawn yet, the line takes its place;
  // rows already drawn (this browser's copy) stay, with the line just after
  // the list, where it can't scroll away with a row of clips.
  const clearFailed = (box) => {
    for (const old of box.querySelectorAll(':scope > .load-error')) old.remove();
    if (box.nextElementSibling?.classList.contains('load-error')) box.nextElementSibling.remove();
  };
  const listFailed = (box, drawnBefore, what, retry) => {
    clearFailed(box);
    const line = el(drawnBefore || box.tagName !== 'UL' ? 'p' : 'li', 'load-error', `Couldn't load ${what}. `);
    line.setAttribute('role', 'status');
    const again = el('button', 'link', 'Try again');
    again.type = 'button';
    again.addEventListener('click', () => {
      again.disabled = true;
      retry();
    });
    line.append(again);
    if (drawnBefore) box.after(line);
    else box.replaceChildren(line);
  };

  // Sessions and clips each load on their own, so a list's Try again asks for
  // just that list (its own generation check: a full reload still wins).
  const scoped = () => {
    const mine = generation;
    return () => mine === generation;
  };
  const loadSessions = (current) =>
    settle(A.api('GET', '/api/me/sessions')).then((r) => {
      if (!current()) return r;
      if (r.ok) {
        const list = Array.isArray(r.v?.sessions) ? r.v.sessions : [];
        renderSessions(list);
        cache.write({ sessions: list.slice(0, SESSIONS + 1) }); // one extra: "See all" shows
        drawn.sessions = true;
        clearFailed($('dash-sessions'));
      } else {
        $('sessions-empty').hidden = true; // "no games yet" may not be true any more
        listFailed($('dash-sessions'), drawn.sessions, 'your sessions', () => loadSessions(scoped()));
      }
      return r;
    });
  const loadClips = (current, account) =>
    settle(A.api('GET', `/api/me/clips?limit=${CLIPS}`)).then((r) => {
      if (!current()) return r;
      if (r.ok) {
        const list = Array.isArray(r.v?.clips) ? r.v.clips : [];
        renderClips(list, account());
        cache.write({ clipCount: Math.min(list.length, CLIPS) });
        drawn.clips = true;
        clearFailed($('dash-clips'));
        return { ...r, list };
      }
      $('clips-empty').hidden = true;
      listFailed($('dash-clips'), drawn.clips, 'your clips', () => loadClips(scoped(), account));
      return r;
    });

  const load = async () => {
    const mine = ++generation;
    const current = () => mine === generation;
    $('dash-error').hidden = true;
    let acct = cache.read()?.account || null; // for the clips' empty note until the account answers
    let clipList = null;
    const account = settle(A.api('GET', '/api/me/account')).then((r) => {
      if (!current()) return r;
      if (r.ok) {
        acct = r.v;
        renderTop(r.v);
        renderPlan(r.v);
        loadBilling(r.v, current);
        cache.write({ account: r.v });
        drawn.account = true;
        if (clipList && !clipList.length) renderClips(clipList, acct); // the empty note depends on the plan
      } else if (!drawn.account) {
        renderTop(null);
        renderPlan(null);
      }
      return r;
    });
    const sessions = loadSessions(current);
    const clips = loadClips(current, () => acct).then((r) => {
      if (r.ok) clipList = r.list;
      return r;
    });
    const [a] = await Promise.all([account, clips, sessions]);
    if (!current()) return;
    // Clips and sessions say so where they'd be; the line at the end is for the rest.
    $('dash-error').hidden = a.ok;
    $('dash-main').removeAttribute('aria-busy');
  };

  const start = async () => {
    drawCached();
    const user = (await A.start()) && A.user();
    if (!user) return pitch(); // signed out after all (or sign-in didn't load)
    // Someone else's home was cached here: put the shapes back.
    const c = cache.read();
    if (c && c.user !== user.id) {
      cache.clear();
      if (drawn.account) {
        unrender();
        drawn.account = drawn.clips = drawn.sessions = false;
      }
    }
    cache.write({ user: user.id });
    // The name from sign-in, before the server answers.
    if (!drawn.account && clerkName()) setHello(clerkName());
    A.onChange((now) => {
      if (!now) pitch();
      else if (now.id !== user.id) location.reload(); // someone else signed in: their home
    });
    await load();
  };

  $('dash-retry').addEventListener('click', load);
  couchbotCard();
  // Back from the room (the back/forward cache): the way in works again.
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    for (const b of document.querySelectorAll('#dash-rooms [aria-busy], #dash-couchbot [aria-busy]')) {
      b.removeAttribute('aria-busy');
    }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
