// clip-kit.js — shared by the phone clips page (s.js), your clips and
// sessions (sessions.js), a room's page (rooms.js) and the signed-in home
// (front/home/dash.js): how dates, lengths and players read, fetching a
// clip's file, saving it, a 9:16 tile (a link to the clip's own page, or one
// that plays in place), and the Share / Save / Download buttons that go under it.
//
// Clip and session shapes are the HTTP API's in docs/clips-v2-spec.md.
// Times may arrive as unix seconds, milliseconds, ISO strings or SQLite's
// zone-less UTC ("2026-11-14 21:12:00"); toDate takes any of them. Defines window.LCClips.
(() => {
  // ── Reading times ───────────────────────────────────────────────────────

  const toDate = (v) => {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v);
    const s = String(v);
    if (/^\d+(\.\d+)?$/.test(s)) return toDate(Number(s));
    // A bare day is a calendar date, not UTC midnight.
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    // SQLite's datetime('now'): "2026-11-14 21:12:00" is UTC. Safari can't
    // parse the space form at all, and Chrome would read it as local time.
    const sql = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(s);
    const d = new Date(sql ? `${sql[1]}T${sql[2]}Z` : s);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  // A day runs to 5 in the morning, as in the room's results
  // (web/src/results/board.ts DAY_STARTS_AT): a game at 12:40 AM is still
  // part of the evening before.
  const DAY_STARTS_AT = 5;

  // "Sat Nov 14", with the year only when it isn't this one.
  const dayLabel = (session) => {
    const at = toDate(session?.started_at);
    const d = at || toDate(session?.date);
    if (!d) return '';
    if (at && at.getHours() < DAY_STARTS_AT) d.setDate(d.getDate() - 1);
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d
      .toLocaleDateString('en-US', opts)
      .replace(/,/g, '')
      .replace(/(\d+) (\d{4})$/, '$1, $2');
  };

  // "9:41 PM" (ICU may put a narrow no-break space before PM; keep a plain one).
  const timeLabel = (v) => {
    const d = toDate(v);
    return d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ') : '';
  };

  // "9:12–10:24 PM", "11:40 PM–12:30 AM", or just the start.
  const timeRange = (start, end) => {
    const a = timeLabel(start);
    const b = timeLabel(end);
    if (!a) return '';
    if (!b || a === b) return a;
    // Word joiners and no-break spaces keep the range on one line.
    const nb = (t) => t.replace(/ /g, '\u00a0');
    const am = a.slice(-2);
    return am === b.slice(-2) ? `${a.slice(0, -3)}\u2060–\u2060${nb(b)}` : `${nb(a)}\u2060–\u2060${nb(b)}`;
  };

  const lengthLabel = (min) => {
    const m = Math.round(Number(min));
    if (!Number.isFinite(m) || m <= 0) return '';
    // No-break spaces: "1 h 12 min" never splits across lines.
    if (m < 60) return `${m}\u00a0min`;
    return m % 60 ? `${Math.floor(m / 60)}\u00a0h\u00a0${m % 60}\u00a0min` : `${m / 60}\u00a0h`;
  };

  const playersLabel = (players) => {
    const names = (Array.isArray(players) ? players : [])
      .map((p) => (typeof p === 'string' ? p : p?.name || p?.player_name))
      .filter(Boolean);
    if (names.length <= 4) return names.join(', ');
    return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  };

  // 20000 → "0:20"
  const clipLength = (ms) => {
    const s = Math.round(Number(ms) / 1000);
    if (!Number.isFinite(s) || s <= 0) return '';
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  // long-couch-2026-11-14-2141.mp4 (local time of the save)
  const fileName = (clip, n) => {
    const d = toDate(clip?.recorded_at) || new Date();
    const p = (x) => String(x).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    return `long-couch-${stamp}${n ? `-${n}` : ''}.mp4`;
  };

  // ── Files ───────────────────────────────────────────────────────────────

  const blobs = new Map(); // clip id → Promise<Blob>

  // The clip's MP4. Video URLs are short-lived; a caller whose URL has run
  // out passes fresh() to get a new one and the fetch is tried once more.
  const fetchBlob = (clip, fresh) => {
    if (!blobs.has(clip.id)) {
      const get = async (url) => {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        return res.blob();
      };
      const p = get(clip.video_url).catch(async (err) => {
        if (!fresh) throw err;
        const again = await fresh();
        if (!again?.video_url) throw err;
        return get(again.video_url);
      });
      p.catch(() => blobs.delete(clip.id));
      blobs.set(clip.id, p);
    }
    return blobs.get(clip.id);
  };

  const fileFor = async (clip, fresh, n) => {
    const blob = await fetchBlob(clip, fresh);
    return new File([blob], fileName(clip, n), { type: 'video/mp4' });
  };

  // Hands the browser a file to save (a real download, not a new tab).
  const saveBlob = (blob, name) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  // ── A tile ──────────────────────────────────────────────────────────────

  // A list can hold dozens of tiles, so a tile costs one small image until
  // someone wants the clip: the JPEG every upload carries (thumb_url), loaded
  // lazily as it scrolls near. No <video> exists before then, so the browser
  // fetches no video bytes for a tile it only shows. Every URL here is
  // short-lived (each one asks the server for a fresh storage link), which is
  // the other reason not to touch them early.
  const still = (clip) => {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    if (clip.thumb_url) img.src = clip.thumb_url;
    return img;
  };

  // <figure> with the poster, the clip's length and a play mark.
  //   href: the tile is a link (to the clip's own page) and plays nothing;
  //         label names it for screen readers ("Watch Mario Kart 64, Sat Nov 14").
  //   Otherwise pressing it puts a <video> in the poster's place that plays
  //   right there, with the browser's own controls.
  // fresh() returns the clip with new URLs when the old ones have run out.
  const tile = (clip, { caption = '', fresh = null, onPlay = null, href = '', label = '' } = {}) => {
    const fig = document.createElement('figure');
    fig.className = 'clip';
    const frame = document.createElement(href ? 'a' : 'div');
    frame.className = 'clip-frame';
    const len = clipLength(clip.duration_ms);

    // One refresh at a time, shared by the poster and the video.
    let refreshing = null;
    const refresh = () => {
      if (!fresh) return Promise.resolve(null);
      refreshing ??= fresh().catch(() => null);
      return refreshing;
    };

    let pic = still(clip);
    let posterRetried = false;
    pic.addEventListener('error', async () => {
      if (posterRetried) return;
      posterRetried = true;
      const again = await refresh();
      if (again?.thumb_url) pic.src = again.thumb_url;
    });

    const badge = document.createElement('span');
    badge.className = 'clip-len';
    badge.textContent = len;
    const play = document.createElement(href ? 'span' : 'button');
    play.className = 'clip-play';
    play.append(document.createElement('i'));

    if (href) {
      frame.href = href;
      frame.setAttribute('aria-label', [label || 'Watch clip', len].filter(Boolean).join(', '));
      play.setAttribute('aria-hidden', 'true');
    } else {
      play.type = 'button';
      play.setAttribute('aria-label', len ? `Play clip, ${len}` : 'Play clip');
      play.addEventListener('click', () => {
        const video = document.createElement('video');
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.disablePictureInPicture = true;
        video.controls = true;
        video.preload = 'auto';
        if (pic.currentSrc || clip.thumb_url) video.poster = pic.currentSrc || clip.thumb_url;
        video.src = clip.video_url;
        let retried = false;
        video.addEventListener('error', async () => {
          if (retried) return;
          retried = true;
          refreshing = null; // the poster may have loaded on links that have run out since
          const again = await refresh();
          if (!again?.video_url) return;
          video.src = again.video_url;
          video.play().catch(() => {});
        });
        pic.replaceWith(video);
        pic = video;
        play.hidden = true;
        badge.hidden = true;
        video.play().catch(() => {});
        onPlay?.();
      });
    }

    frame.append(pic, play, badge);
    fig.append(frame);
    if (caption) {
      const cap = document.createElement('figcaption');
      cap.textContent = caption;
      fig.append(cap);
    }
    return fig;
  };

  // ── Share and save ──────────────────────────────────────────────────────

  // Sharing hands the MP4 itself to the share sheet (navigator.share with a
  // File), so the clip has to be fetched first. Safari only opens the sheet
  // from a fresh tap, so if fetching took too long the button turns into
  // "Share now" for a second tap. Saving: on iPhone and iPad the only way into
  // Photos is that same sheet ("Save Video"), so the button says so; anywhere
  // else it's a plain download.

  const isIOS =
    /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const canShareFiles = (() => {
    try {
      return Boolean(
        navigator.canShare?.({ files: [new File([new Uint8Array(1)], 'clip.mp4', { type: 'video/mp4' })] }),
      );
    } catch {
      return false;
    }
  })();

  const note = (el, text, tone = '') => {
    el.textContent = text;
    el.dataset.tone = tone;
  };

  const shareFile = async (file, btn, label, out) => {
    try {
      await navigator.share({ files: [file] });
      note(out, '');
    } catch (err) {
      if (err?.name === 'AbortError') return note(out, '');
      if (err?.name === 'NotAllowedError') {
        // The tap ran out while the clip downloaded: one more tap.
        btn.textContent = `${label} now`;
        return note(out, 'Ready. Tap once more.');
      }
      saveBlob(file, file.name);
      note(out, "Couldn't open sharing, so it downloaded instead.");
    } finally {
      btn.disabled = false;
    }
  };

  // Share (and, on iPhone, Save to Photos): the file to the share sheet.
  const viaSheet = (clip, fresh, n, btn, label, out) => async () => {
    btn.disabled = true;
    let file;
    try {
      const pending = fileFor(clip, fresh, n);
      // Already fetched: share inside this tap.
      file = await Promise.race([pending, new Promise((r) => setTimeout(r, 0))]);
      if (!file) {
        btn.textContent = 'Getting it ready…';
        file = await pending;
        btn.textContent = label;
        if (navigator.userActivation && !navigator.userActivation.isActive) {
          btn.textContent = `${label} now`;
          btn.disabled = false;
          return note(out, 'Ready. Tap once more.');
        }
      }
    } catch {
      btn.textContent = label;
      btn.disabled = false;
      return note(out, "Couldn't get the clip. Check your connection and try again.", 'bad');
    }
    btn.textContent = label;
    shareFile(file, btn, label, out);
  };

  const download = (clip, fresh, n, btn, out) => async () => {
    btn.disabled = true;
    note(out, 'Downloading…');
    try {
      saveBlob(await fetchBlob(clip, fresh), fileName(clip, n));
      note(out, 'Downloaded.', 'ok');
    } catch {
      note(out, "Couldn't download it. Check your connection and try again.", 'bad');
    } finally {
      btn.disabled = false;
    }
  };

  const button = (label, kind) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (kind) b.className = kind;
    return b;
  };

  // A clip's buttons, to go under its tile: Share where the browser can hand
  // a file to the share sheet, then Save to Photos (iPhone) or Download.
  // n numbers the file name when a session has several clips (0: none).
  const actions = (clip, { fresh = null, n = 0 } = {}) => {
    const acts = document.createElement('div');
    acts.className = 'acts';
    const out = document.createElement('p');
    out.className = 'note';
    out.setAttribute('role', 'status');
    if (canShareFiles) {
      const share = button('Share');
      share.addEventListener('click', viaSheet(clip, fresh, n, share, 'Share', out));
      acts.append(share);
    }
    if (isIOS && canShareFiles) {
      const save = button('Save to Photos', 'ghost');
      save.addEventListener('click', viaSheet(clip, fresh, n, save, 'Save to Photos', out));
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'In the sheet, tap Save Video.';
      acts.append(save, hint);
    } else {
      const dl = button('Download', canShareFiles ? 'ghost' : '');
      dl.addEventListener('click', download(clip, fresh, n, dl, out));
      acts.append(dl);
    }
    acts.append(out);
    return acts;
  };

  // ── A session in a list (/sessions, home, a room's page) ────────────────
  // When, what, who; its first few snaps and clips as little prints, a bit
  // crooked like the prints elsewhere (the API signs each picture: previews);
  // and View session. The whole row is the link to the session's page.
  //   room: name the room (not on the room's own page)
  //   extra: a node under the lines (the results count on /sessions)

  const make = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };

  const sessionPrints = (s) => {
    const items = (Array.isArray(s.previews) ? s.previews : []).filter(
      (p) => p && (p.kind === 'snap' || p.kind === 'clip') && typeof p.url === 'string' && p.url.startsWith('/'),
    );
    if (!items.length) return null;
    const row = make('span', 'session-prints');
    for (const item of items) {
      const print = make('span', `session-print session-print-${item.kind}`);
      if (item.kind === 'snap' && Number.isInteger(item.port)) print.dataset.port = String(item.port);
      const img = make('img');
      img.src = item.url;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      // A picture whose link has run out (a list drawn from the home page's cache) just goes.
      img.addEventListener('error', () => print.remove(), { once: true });
      print.append(img);
      if (item.kind === 'clip') print.append(make('i', 'session-print-play'));
      row.append(print);
    }
    const total = (Number(s.snaps) || 0) + (Number(s.my_clips) || 0);
    if (total > items.length) row.append(make('span', 'session-prints-more', `+${total - items.length}`));
    return row;
  };

  const sessionRow = (s, { room = true, extra = null } = {}) => {
    const li = make('li');
    const a = make('a', 'session');
    a.href = `/sessions/${encodeURIComponent(s.id)}`;
    const body = make('span', 'session-body');
    body.append(
      make('span', 'session-when', [dayLabel(s), timeLabel(s.started_at)].filter(Boolean).join(' · ')),
      make('span', 'session-title', s.game_name || (room && s.room_name) || 'A session'),
    );
    const more = [room && s.game_name ? s.room_name : '', playersLabel(s.players), lengthLabel(s.length_min)]
      .filter(Boolean)
      .join(' · ');
    if (more) body.append(make('span', 'session-more', more));
    if (extra) body.append(extra);
    a.append(body);
    const prints = sessionPrints(s);
    if (prints) a.append(prints);
    a.append(make('span', 'session-view', 'View session'));
    li.append(a);
    return li;
  };

  // Watching a clip downloads it anyway: get the file ready for Share.
  const warm = (clip, fresh) => {
    if (canShareFiles) fetchBlob(clip, fresh).catch(() => {});
  };

  window.LCClips = {
    sessionRow,
    toDate,
    dayLabel,
    timeLabel,
    timeRange,
    lengthLabel,
    playersLabel,
    clipLength,
    plural,
    fileName,
    fetchBlob,
    fileFor,
    saveBlob,
    tile,
    actions,
    warm,
  };
})();
