// Your clips and your sessions, one page (web/sessions.html):
//   /clips            your newest clips; each tile opens its clip's page
//   /clips/<id>       one clip: the player, Share and Download, the rest of
//                     its session and more of its game
//   /sessions         every session (/sessions#sessions, the old tab, too)
//   /sessions/<id>    one night: the phone QR and Download all, its snaps
//                     and clips in one row, and its results (beta); each part
//                     only when the night has it, since not every game reports
//                     results (KNResults: static/dist/results.js)
// The list's two tabs are /clips and /sessions. Links between these paths
// stay on this page. The header and its Sign out are static/lc-shell.js; its
// data-current ("clips" or "sessions") says which of the two this is: the
// server sets it for the first paint and markNav keeps it right after that.
//
// Who you are comes from lc-account.js: always this browser's identity, and
// the Clerk account as well when signed in, so the server answers for every
// browser the account has claimed. Without Clerk (sign-in off, or it didn't
// load in time) the page works on the identity alone.
//
// Every session opens, clips or not, and every view ends with somewhere to
// go: the room it was in, home.
(() => {
  const VIEWS = ['loading', 'list', 'detail', 'clip', 'missing', 'error'];

  const C = window.LCClips;
  const A = window.LCAccount;
  const $ = (id) => document.getElementById(id);
  let signInMounted = false;

  const signedIn = () => Boolean(A.user());

  // ── Where we are ────────────────────────────────────────────────────────

  // { section: 'clips' | 'sessions', clip?: id, session?: id }, or null for
  // a path this page doesn't draw.
  const parse = (path) => {
    const one = /^\/(clips|sessions)\/([^/]+)\/?$/.exec(path);
    if (one) {
      const id = decodeURIComponent(one[2]);
      return one[1] === 'clips' ? { section: 'clips', clip: id } : { section: 'sessions', session: id };
    }
    const list = /^\/(clips|sessions)\/?$/.exec(path);
    return list ? { section: list[1] } : null;
  };
  const here = () => parse(location.pathname) || { section: 'sessions' };

  // The header's nav: Clips or Sessions is this page.
  const markNav = (section) => {
    const shell = $('lc-shell');
    if (!shell) return;
    shell.dataset.current = section;
    for (const a of shell.querySelectorAll('a[href]')) {
      const path = new URL(a.href, location.origin).pathname;
      if (path !== '/clips' && path !== '/sessions') continue;
      if (path === `/${section}`) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  };
  markNav(here().section);

  const show = (view) => {
    for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
    window.scrollTo(0, 0);
  };

  const note = (el, text, tone = '') => {
    el.textContent = text;
    el.dataset.tone = tone;
  };

  // ── Crest (Clubhouse rooms) ─────────────────────────────────────────────
  // The room's door says how it looks (GET /api/door/{key}, key: r/xxxx-xxxx).

  const doors = new Map();
  const doorOf = (url) => {
    const key = /^\/(r\/[a-z0-9]{4}-[a-z0-9]{4}|[a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(url || '')?.[1];
    if (!key) return Promise.resolve(null);
    if (!doors.has(key)) {
      doors.set(
        key,
        fetch(`/api/door/${key}`, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      );
    }
    return doors.get(key);
  };

  // The room's crest in el, when it's a Clubhouse room. still(): the page
  // hasn't moved on since.
  const crest = (el, s, still) => {
    el.hidden = true;
    el.replaceChildren();
    doorOf(s.room_url).then((room) => {
      if (room?.kind !== 'clubhouse' || !still() || !window.N65Crest) return;
      el.innerHTML = window.N65Crest.svg({
        name: room.name,
        year: room.est_year,
        initials: room.initials,
        colors: room.colors,
        size: 72,
      });
      el.hidden = false;
    });
  };

  // ── Words ───────────────────────────────────────────────────────────────

  // The server names a room: its own name, or "Todd's room" after its host.
  const roomName = (s) => s.room_name || 'A room';
  const openRoom = (s) => (s.room_name ? `Open ${s.room_name}` : 'Open the room');
  // The game is the headline when we know it; the room says where.
  const headline = (s) => s.game_name || roomName(s);
  const clipDay = (clip) => C.dayLabel({ started_at: clip.recorded_at });

  // How long these clips stay. Free rooms keep them for less time than paid
  // ones, so say when they go and what keeps them longer.
  const keepLine = (s, clips) => {
    const ends = clips
      .map((c) => c.expires_at)
      .filter(Boolean)
      .sort()[0];
    if (!ends) return clips.length ? 'Kept while the room has Clubhouse.' : '';
    const day = new Date(ends).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    if (s.plan === 'free') {
      const which = clips.length > 1 ? 'any you want' : 'it if you want';
      return `Kept until ${day}. Download ${which} to keep for good. 3-day pass and Clubhouse rooms keep clips longer.`;
    }
    return `Kept until ${day}.`;
  };

  // ── Lists ───────────────────────────────────────────────────────────────

  let sessions = null; // GET /api/me/sessions
  // Its prints' picture links last 15 minutes: a list older than this is asked for again.
  const SESSIONS_FRESH_MS = 10 * 60_000;
  let sessionsAt = 0;
  let clips = null; // GET /api/me/clips: the newest, across sessions
  const CLIPS = 48; // the most it hands over

  const clipHref = (clip) => `/clips/${encodeURIComponent(clip.id)}`;
  const sessionHref = (id) => `/sessions/${encodeURIComponent(id)}`;

  // New links for one clip once its old ones have run out (they last 15
  // minutes): GET /api/me/clips/<id>, which only reads.
  const freshOne = (clipId) => async () => {
    const again = await A.api('GET', `/api/me/clips/${encodeURIComponent(clipId)}`).catch(() => null);
    return again?.clip || null;
  };

  const tabs = window.LCShell.tabs($('list-tabs'), {
    onChange: (tab) => {
      if (here().clip || here().session) return;
      history.pushState(null, '', `/${tab}`);
      markNav(tab);
      listWords(tab);
    },
  });

  // The session's results (beta), in one quiet line marked Beta like the
  // room's: "4 races". Its snaps and clips show as prints (LCClips.sessionRow).
  const resultsLine = (s) => {
    const words = window.KNResults?.contentsLine({ clips: 0, snaps: 0 }, s.results).words;
    if (!words) return null;
    const line = document.createElement('span');
    line.className = 'session-contents';
    const tag = document.createElement('span');
    tag.className = 'results-beta';
    tag.textContent = 'Beta';
    line.append(words, tag);
    return line;
  };

  const sessionRow = (s) => C.sessionRow(s, { extra: resultsLine(s) });

  // A clip from any session: a link to its own page; under it, what it is.
  const clipCard = (clip, words = clip.game_name || clip.room_name || 'Clip') => {
    const fig = C.tile(clip, {
      href: clipHref(clip),
      label: `Watch ${words}, ${clipDay(clip)}`,
      fresh: freshOne(clip.id),
    });
    const cap = document.createElement('figcaption');
    const a = document.createElement('a');
    a.href = clipHref(clip);
    a.textContent = words;
    a.tabIndex = -1; // the tile above is the same link
    const when = document.createElement('span');
    when.textContent = [clipDay(clip), C.timeLabel(clip.recorded_at)].filter(Boolean).join(' · ');
    cap.append(a, when);
    fig.append(cap);
    return fig;
  };

  // The list's title says which tab this is.
  const listWords = (section) => {
    const name = section === 'clips' ? 'Clips' : 'Sessions';
    $('list-title').textContent = signedIn() ? name : `${name} on this computer`;
    document.title = `${name} · Long Couch`;
  };

  // A list that didn't load, in its own tab, with a retry for just that.
  const failed = (what, tag) => {
    const line = document.createElement(tag);
    line.className = 'load-error';
    line.textContent = `Couldn't load ${what}. `;
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'link';
    again.textContent = 'Try again';
    again.addEventListener('click', () => route());
    line.append(again);
    return line;
  };

  const renderList = (section) => {
    const mine = signedIn();
    listWords(section);
    $('list-lede').textContent = mine ? 'From every browser you’ve signed in on.' : '';
    $('list-lede').hidden = !mine;
    $('signin-line').hidden = mine || !A.clerk() || !$('signin').hidden;
    if (mine) $('signin').hidden = true;

    $('clip-list').replaceChildren(...(clips ? clips.map((clip) => clipCard(clip)) : [failed('your clips', 'p')]));
    $('clips-empty').hidden = !clips || clips.length > 0;
    $('clips-older').hidden = !clips || clips.length < CLIPS;

    $('session-list').replaceChildren(...(sessions ? sessions.map(sessionRow) : [failed('your sessions', 'li')]));
    $('sessions-count').textContent = sessions?.length ? String(sessions.length) : '';
    $('list-empty').hidden = !sessions || sessions.length > 0;
    $('list-empty-hint').textContent = mine
      ? 'Games you play in a room while signed in show up here.'
      : 'Games you play in a room on this computer show up here.';
    tabs.select(section, { quiet: true });
    show('list');
  };

  // ── One session ─────────────────────────────────────────────────────────

  const qrSvg = (text) => {
    if (typeof window.qrcode !== 'function') return '';
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const pad = 4;
    let d = '';
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) d += `M${c + pad} ${r + pad}h1v1h-1z`;
    }
    const size = n + pad * 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#0e1218"/></svg>`;
  };

  let detail = null;
  let detailStale = false; // a clip landed since it was fetched
  // Clips saved on this computer that haven't landed yet. The room holds
  // uploads until the game ends and then sends you here, so they're often
  // still on their way when this page opens.
  let uploading = 0;

  const freshClip = (sessionId, clipId) => async () => {
    const again = await A.api('GET', `/api/me/sessions/${encodeURIComponent(sessionId)}`).catch(() => null);
    if (again && detail?.session?.id === sessionId) detail.clips = again.clips;
    return again?.clips?.find((c) => c.id === clipId) || null;
  };

  // Where to next: every room keeps its link, so open it; and home.
  const renderNext = (s) => {
    const room = $('next-room');
    room.hidden = !s.room_url;
    if (s.room_url) {
      room.href = s.room_url;
      room.textContent = openRoom(s);
    }
    $('next-home').className = s.room_url ? 'button ghost' : 'button';
  };

  // What the night's page drew: its results, their games, its snaps.
  let drawn = { results: 0, games: [], snaps: [] };

  // Each part shows only when the night has it (KNResults.nightSections): a
  // game without results has only clips, and only results get snaps.
  const renderParts = (s, clips) => {
    const R = window.KNResults;
    const n = clips.length;
    const has = { clips: n, snaps: drawn.snaps.length, results: drawn.results, uploading };
    const parts = R?.nightSections(has) ?? {
      take: n > 0,
      moments: n + uploading > 0,
      results: false,
      nothing: n + uploading === 0,
    };

    const link = detail.link ? new URL(detail.link, location.origin).href : '';
    $('phone-card').hidden = !(parts.take && link);
    if (parts.take && link) {
      $('qr').innerHTML = qrSvg(link);
      $('phone-open').href = link;
    }
    note($('download-note'), '');
    $('download-all').disabled = false;
    $('download-all').textContent = n + has.snaps > 1 ? 'Download all' : 'Download';

    $('detail-moments').hidden = !parts.moments;
    $('detail-moments-count').textContent = [
      R ? R.momentsLabel(has) : n ? C.plural(n, 'clip') : '',
      uploading ? `${uploading} uploading` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const keep = $('detail-keep');
    keep.textContent = n ? keepLine(s, clips) : '';
    keep.hidden = !keep.textContent;
    $('detail-empty').hidden = !parts.nothing;

    $('detail-results').hidden = !parts.results;
    $('detail-results-count').textContent = parts.results && R ? R.resultsLabel(drawn.games) : '';
  };

  const renderDetail = (id) => {
    const s = detail.session || {};
    const clips = Array.isArray(detail.clips) ? detail.clips : [];
    const races = Array.isArray(detail.results) ? detail.results : [];
    const n = clips.length;

    $('detail-day').textContent = C.dayLabel(s);
    $('detail-title').textContent = headline(s);
    $('detail-line').textContent = [
      s.game_name ? roomName(s) : '',
      C.playersLabel(s.players),
      C.timeRange(s.started_at, s.ended_at),
    ]
      .filter(Boolean)
      .join(' · ');
    document.title = `${headline(s)} · ${C.dayLabel(s)} · Long Couch`;
    crest($('detail-crest'), s, () => detail?.session === s);

    // Each clip opens its own page; under it, its own Share / Save /
    // Download, so a phone can post one straight from here.
    const clipTile = (i) => {
      const clip = clips[i];
      const fresh = freshClip(id, clip.id);
      const fig = C.tile(clip, {
        caption: C.timeLabel(clip.recorded_at),
        fresh,
        href: clipHref(clip),
        label: n > 1 ? `Watch clip ${i + 1}` : 'Watch the clip',
      });
      fig.append(C.actions(clip, { fresh, n: n > 1 ? i + 1 : 0 }));
      return fig;
    };

    // The night's snaps and clips in one row, then its races, each linking
    // the clips saved during it. Without the results bundle, just the clips.
    const R = window.KNResults;
    if (R) {
      drawn = R.renderNight($('detail-results-list'), races, {
        moments: $('detail-moments-list'),
        clips,
        clipTile,
        clipHref: (i) => clipHref(clips[i]),
        pending: uploading,
        view: R.snapViewer?.open,
        remove: (snapId) => A.api('DELETE', `/api/snaps/${encodeURIComponent(snapId)}`).then(() => true),
        onChange: (again) => {
          drawn = again;
          renderParts(s, clips);
        },
      });
    } else {
      drawn = { results: 0, games: [], snaps: [] };
      $('detail-moments-list').replaceChildren(...clips.map((_, i) => clipTile(i)));
    }
    renderParts(s, clips);
    renderNext(s);
    show('detail');
  };

  // One file at a time, so the browser doesn't drop any: the clips, then
  // the snaps as their prints.
  $('download-all').addEventListener('click', async () => {
    const btn = $('download-all');
    const out = $('download-note');
    const clips = detail?.clips || [];
    const snaps = drawn.snaps;
    const id = detail?.session?.id;
    const total = clips.length + snaps.length;
    btn.disabled = true;
    const items = [
      ...clips.map((clip, i) => ({
        what: `clip ${i + 1}`,
        save: async () =>
          C.saveBlob(await C.fetchBlob(clip, freshClip(id, clip.id)), C.fileName(clip, clips.length > 1 ? i + 1 : 0)),
      })),
      ...snaps.map((snap, i) => ({
        what: `snap ${i + 1}`,
        save: async () =>
          C.saveBlob(
            await window.KNResults.snapFile(snap),
            snaps.length > 1 ? snap.file.replace(/\.jpg$/, `-${i + 1}.jpg`) : snap.file,
          ),
      })),
    ];
    for (const [i, item] of items.entries()) {
      note(out, total > 1 ? `Downloading ${i + 1} of ${total}…` : 'Downloading…');
      try {
        await item.save();
        await new Promise((r) => setTimeout(r, 400));
      } catch {
        note(out, `Couldn't download ${item.what}. Try again.`, 'bad');
        btn.disabled = false;
        return;
      }
    }
    const done = [
      clips.length ? C.plural(clips.length, 'clip') : '',
      snaps.length ? C.plural(snaps.length, 'snap') : '',
    ]
      .filter(Boolean)
      .join(' and ');
    note(out, total > 1 ? `Downloaded ${done}.` : 'Downloaded.', 'ok');
    btn.disabled = false;
  });

  // ── One clip ────────────────────────────────────────────────────────────

  // GET /api/me/clips/<id>: { session, clip, clips (the viewer's, from that session) }
  let one = null;
  const MORE_OF_GAME = 6;

  const renderClip = () => {
    const s = one.session || {};
    const clip = one.clip;
    const all = Array.isArray(one.clips) ? one.clips : [clip];
    const i = Math.max(
      0,
      all.findIndex((c) => c.id === clip.id),
    );
    const n = all.length;
    const fresh = freshOne(clip.id);

    $('clip-day').textContent = [clipDay(clip), C.timeLabel(clip.recorded_at)].filter(Boolean).join(' · ');
    $('clip-title').textContent = headline(s);
    $('clip-line').textContent = [
      s.game_name ? roomName(s) : '',
      C.playersLabel(s.players),
      n > 1 ? `Clip ${i + 1} of ${n}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    document.title = `${headline(s)} clip · ${clipDay(clip)} · Long Couch`;
    crest($('clip-crest'), s, () => one?.session === s);

    const player = C.tile(clip, { fresh, onPlay: () => C.warm(clip, fresh) });
    $('clip-stage').replaceChildren(player);
    $('clip-acts').replaceChildren(C.actions(clip, { fresh, n: n > 1 ? i + 1 : 0 }));
    const keep = $('clip-keep');
    keep.textContent = keepLine(s, [clip]);
    keep.hidden = !keep.textContent;

    $('clip-session').href = sessionHref(s.id);
    $('clip-session').textContent = n > 1 ? `See all ${n} from this session` : 'See the whole session';
    const room = $('clip-room');
    room.hidden = !s.room_url;
    if (s.room_url) {
      room.href = s.room_url;
      room.textContent = openRoom(s);
    }

    const others = all.filter((c) => c.id !== clip.id);
    $('clip-siblings').replaceChildren(
      ...others.map((c) =>
        C.tile(c, {
          href: clipHref(c),
          label: `Watch the clip from ${C.timeLabel(c.recorded_at)}`,
          caption: C.timeLabel(c.recorded_at),
          fresh: freshOne(c.id),
        }),
      ),
    );
    $('clip-siblings-sec').hidden = !others.length;
    $('clip-game-sec').hidden = true;
    show('clip');
  };

  // More of the same game from other sessions, out of your newest clips.
  // Drawn after the clip, so the player never waits on it.
  const moreOfGame = async (me) => {
    const s = one?.session;
    if (!s?.game_name) return;
    if (!clips) {
      const newest = await A.api('GET', `/api/me/clips?limit=${CLIPS}`).catch(() => null);
      if (me !== routing) return;
      if (!Array.isArray(newest?.clips)) return;
      clips = newest.clips;
    }
    const same = clips.filter((c) => c.game_name === s.game_name && c.session_id !== s.id).slice(0, MORE_OF_GAME);
    if (!same.length) return;
    $('clip-game-title').textContent = `More ${s.game_name}`;
    $('clip-game').replaceChildren(...same.map((c) => clipCard(c, c.room_name || c.game_name || 'Clip')));
    $('clip-game-sec').hidden = false;
  };

  // ── Routing ─────────────────────────────────────────────────────────────

  let routing = 0;
  // Clips saved in the room upload after the game (clips-upload.js holds them
  // mid-race), often while this page is open: show each one as it lands.
  let refreshTimer = null;
  // A refused or dropped clip changes the count still uploading too.
  window.KNClipUpload?.onChange?.((e) => {
    if (!['uploaded', 'refused', 'dropped'].includes(e?.type)) return;
    if (e.type === 'uploaded') detailStale = true; // before the debounce, which a later event resets
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      sessions = null;
      clips = null;
      if (!here().clip) route();
    }, 500);
  });

  const missing = (at) => {
    const what = at.clip ? 'clip' : 'session';
    $('missing-lede').textContent = signedIn()
      ? `This ${what} isn’t on your account${at.clip ? ', or it’s past its keep date' : ''}.`
      : A.clerk()
        ? `This ${what} isn’t from this computer. Sign in to see the ones from your other computers.`
        : `This ${what} isn’t from this computer.`;
    const list = at.clip ? 'clips' : 'sessions';
    $('missing-back').href = `/${list}`;
    $('missing-back').textContent = at.clip ? 'Clips' : 'Sessions';
    $('missing-all').href = `/${list}`;
    $('missing-all').textContent = at.clip ? 'All clips' : 'All sessions';
    document.title = 'Not here · Long Couch';
    show('missing');
  };

  const route = async () => {
    const me = ++routing;
    const at = here();
    markNav(at.section);
    try {
      if (at.clip) {
        if (one?.clip?.id !== at.clip) {
          show('loading');
          const data = await A.api('GET', `/api/me/clips/${encodeURIComponent(at.clip)}`);
          if (me !== routing) return;
          one = data;
        }
        renderClip();
        moreOfGame(me);
      } else if (at.session) {
        const id = at.session;
        if (detailStale || detail?.session?.id !== id) {
          if (!detail) show('loading');
          const data = await A.api('GET', `/api/me/sessions/${encodeURIComponent(id)}`);
          if (me !== routing) return;
          detail = data;
          detailStale = false;
          if (detail?.session && detail.session.id == null) detail.session.id = id;
        }
        uploading = (await window.KNClipUpload?.pending?.(id).catch(() => 0)) || 0;
        if (me !== routing) return;
        renderDetail(id);
      } else {
        if (sessions && Date.now() - sessionsAt > SESSIONS_FRESH_MS) sessions = null;
        if (!sessions || !clips) {
          // Each list on its own: only a missing one is asked for again, one
          // that fails says so in its own tab (null here), and a list that
          // loaded stays. Nothing at all to show is the error page.
          if (!sessions && !clips) show('loading');
          const [data, newest] = await Promise.allSettled([
            sessions ? null : A.sessionHistory(),
            clips ? null : A.api('GET', `/api/me/clips?limit=${CLIPS}`),
          ]);
          if (me !== routing) return;
          if (!sessions && data.status === 'fulfilled') {
            sessions = Array.isArray(data.value?.sessions) ? data.value.sessions : [];
            sessionsAt = Date.now();
          }
          if (!clips && newest.status === 'fulfilled')
            clips = Array.isArray(newest.value?.clips) ? newest.value.clips : [];
          if (!sessions && !clips) throw data.reason || newest.reason;
        }
        renderList(at.section);
      }
    } catch (err) {
      if (me !== routing) return;
      if ((at.clip || at.session) && (err.status === 404 || err.status === 403)) {
        missing(at);
        return;
      }
      show('error');
    }
  };

  // Fresh answers on every move: clip links only last 15 minutes.
  const forget = () => {
    detail = null;
    one = null;
    $('clip-stage')?.replaceChildren(); // a playing clip stops when its page goes
    window.KNResults?.snapViewer?.close();
  };
  const go = (path) => {
    history.pushState(null, '', path);
    forget();
    route();
  };
  window.addEventListener('popstate', () => {
    forget();
    route();
  });
  // A link to another of this page's paths stays on the page.
  $('view-list').parentElement.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    const a = e.target.closest?.('a[href]');
    if (!a || a.target || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || !parse(url.pathname)) return;
    // A link within this page (#race-2) just scrolls.
    if (url.pathname === location.pathname && url.hash) return;
    e.preventDefault();
    go(url.pathname);
  });
  $('retry').addEventListener('click', route);

  // ── Account ─────────────────────────────────────────────────────────────

  $('signin-open').addEventListener('click', () => {
    $('signin-line').hidden = true;
    $('signin').hidden = false;
    if (!signInMounted) {
      signInMounted = true;
      A.mountSignIn($('signin'), {
        withSignUp: true,
        forceRedirectUrl: location.pathname,
        signUpForceRedirectUrl: location.pathname,
      });
    }
  });

  const start = async () => {
    show('loading');
    await A.start();
    // Signing in or out changes whose clips and sessions these are: ask again.
    A.onChange(async () => {
      sessions = null;
      clips = null;
      forget();
      await A.claim();
      route();
    });
    route();
  };

  start();
})();
