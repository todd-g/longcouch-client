// One of your rooms (/rooms/<slug or xxxx-xxxx code>) and a new one
// (/rooms/new), web/rooms.html; docs/rooms-spec.md. Your rooms are listed on
// the signed-in home (front/home.html), whose cards link here.
//
// A room's page: its name and link, Open (straight into its lobby,
// static/lc-enter.js) and Copy invite link, then two tabs.
//   Settings     with Clubhouse: name, its own link (longcouch.com/<slug>), the
//                crest's letters, a friends-since year (EST. 'YY on the
//                crest), two colors, a
//                door code; delete any room but the last. A free account sees
//                the invite link and what Clubhouse would add (one button). A
//                lapsed Clubhouse account's other rooms are "closed for now".
//   Nights here  this room's sessions, newest first, each with its clips
//                (#nights in the address opens it).
//
// Who's here is static/lc-account.js (Clerk); the header and its Sign out are
// static/lc-shell.js. Every change goes through the server with the Clerk
// session token:
//   GET    /api/me/account                    plan, room_limit, rooms[] (RoomView)
//   POST   /api/my-rooms                      {name?, slug?, est_year?, initials?, colors?} → {room}
//   PATCH  /api/my-rooms/{id}                 the same (null clears) → {room}
//   POST   /api/my-rooms/{id}/door            {action: new | set | off, code?} → {room}
//   DELETE /api/my-rooms/{id}                 → {ok}
//   POST   /api/rooms/{id}/enter              → {play_url, host_token, …}
//   GET    /api/me/sessions, /api/me/clips    Nights here: sessions carry room_id
(() => {
  const A = window.LCAccount;
  const C = window.LCClips;
  const DEFAULT_COLORS = window.N65Crest?.DEFAULT_COLORS || ['#e5484d', '#f5c518'];
  const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const YEAR_MIN = 1950;
  const VIEWS = ['loading', 'unset', 'signin', 'missing', 'room', 'create'];

  const $ = (id) => document.getElementById(id);
  let account = null; // GET /api/me/account
  let room = null; // the RoomView this page is about
  let signInMounted = false;

  // /rooms/new, or /rooms/<slug> or /rooms/<xxxx-xxxx>.
  const pathKey = () => {
    const m = /^\/rooms\/([^/]+)\/?$/.exec(location.pathname);
    return m ? decodeURIComponent(m[1]).toLowerCase() : '';
  };
  const codeLink = (code) => `${String(code).slice(0, 4)}-${String(code).slice(4)}`;
  const keyOf = (r) => r.slug || codeLink(r.code);
  const pageOf = (r) => `/rooms/${encodeURIComponent(keyOf(r))}`;

  const show = (view) => {
    for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  };

  const note = (el, text, tone = '') => {
    el.textContent = text;
    el.dataset.tone = tone;
  };

  const crestSvg = (name, year, colors, size, initials = null) =>
    window.N65Crest ? window.N65Crest.svg({ name, year, initials, colors, size }) : '';
  // The letters a crest shows when none are picked: the name's initials.
  const autoLetters = (name) => window.N65Crest?.initials(name) || '';
  const absolute = (path) => new URL(path, location.origin).href;
  const bare = (url) => url.replace(/^https?:\/\//, '');

  // ── Server ──────────────────────────────────────────────────────────────

  // LCAccount.api, with words for people when the server gave none.
  const api = async (method, path, body) => {
    try {
      return await A.api(method, path, body);
    } catch (err) {
      if (!err?.status) {
        throw Object.assign(new Error("Couldn't reach Long Couch. Check your connection and try again."), {
          status: 0,
        });
      }
      if (/^HTTP \d+$/.test(err.message)) {
        err.message = err.status === 422 ? 'Check the fields and try again.' : 'Something went wrong. Try again.';
      }
      throw err;
    }
  };

  const clubhouse = () => account?.plan === 'clubhouse';
  const rooms = () => (Array.isArray(account?.rooms) ? account.rooms : []);
  const limit = () => Number(account?.room_limit) || 1;

  // ── A room form: name, link, crest letters, year, two colors ────────────

  const slugProblem = (slug) => {
    if (slug.length < 3 || slug.length > 32) return 'Use 3 to 32 characters for the link.';
    if (!SLUG_RE.test(slug)) return 'Links use lowercase letters, numbers and single dashes.';
    return null;
  };

  const slugify = (name) =>
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/^the\s+/, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
      .replace(/-+$/, '');

  // crestEl shows the crest as it's being set: the new room's preview, or the
  // room page's own crest above its settings.
  const roomForm = (form, { crestEl = null, crestSize = 132, suggestSlug = false } = {}) => {
    const f = form.elements;
    const swatches = [...form.querySelectorAll('.swatch')];
    const thisYear = new Date().getFullYear();
    let slugTouched = false;
    f.est_year.max = String(thisYear);
    for (const el of form.querySelectorAll('[data-host]')) el.textContent = `${location.host}/`;

    const values = () => {
      const year = f.est_year.value.trim();
      return {
        name: f.name.value.trim().replace(/\s+/g, ' '),
        slug: f.slug.value.trim().toLowerCase(),
        est_year: year ? Number.parseInt(year, 10) : null,
        initials: window.N65Crest ? window.N65Crest.letters(f.initials.value) : f.initials.value.trim().toUpperCase(),
        colors: [f.color1.value, f.color2.value],
      };
    };

    const paint = () => {
      const v = values();
      swatches.forEach((s, i) => {
        s.querySelector('i').style.background = v.colors[i];
        s.querySelector('code').textContent = v.colors[i];
      });
      const name = v.name || f.name.placeholder || 'New room';
      // Empty, the crest takes the name's letters: say which.
      const auto = autoLetters(name);
      f.initials.placeholder = auto;
      form.querySelector('[data-letters-hint]').textContent = auto
        ? `Up to 3 letters or numbers. Leave it empty to use ${auto}, from the room name.`
        : 'Up to 3 letters or numbers.';
      if (crestEl) crestEl.innerHTML = crestSvg(name, v.est_year, v.colors, crestSize, v.initials);
    };

    const fill = (r) => {
      f.name.value = r?.name || '';
      f.slug.value = r?.slug || '';
      f.est_year.value = r?.est_year ? String(r.est_year) : '';
      f.initials.value = r?.initials || '';
      f.color1.value = r?.colors?.[0] || DEFAULT_COLORS[0];
      f.color2.value = r?.colors?.[1] || DEFAULT_COLORS[1];
      f.name.placeholder = r?.display_name || '';
      slugTouched = Boolean(r?.slug);
      for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
      note(form.querySelector('[data-note]'), '');
      paint();
    };

    f.name.addEventListener('input', () => {
      if (suggestSlug && !slugTouched) f.slug.value = slugify(f.name.value);
      paint();
    });
    f.slug.addEventListener('input', () => {
      slugTouched = true;
      f.slug.removeAttribute('aria-invalid');
    });
    for (const el of [f.initials, f.est_year, f.color1, f.color2]) el.addEventListener('input', paint);

    // The first problem, or null, marking the field it's about.
    const problem = ({ needName = false } = {}) => {
      const v = values();
      for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
      const bad = (el, text) => {
        el.setAttribute('aria-invalid', 'true');
        el.focus();
        return text;
      };
      if (needName && !v.name) return bad(f.name, 'Give the room a name.');
      if (v.slug) {
        const slug = slugProblem(v.slug);
        if (slug) return bad(f.slug, slug);
      }
      if (v.est_year !== null && (!Number.isInteger(v.est_year) || v.est_year < YEAR_MIN || v.est_year > thisYear))
        return bad(f.est_year, `Pick a year from ${YEAR_MIN} to ${thisYear}, or leave it empty.`);
      return null;
    };

    return { fill, values, problem, paint };
  };

  const busy = (scope, on) => {
    for (const b of scope.querySelectorAll('button')) b.disabled = on;
  };

  const button = (label, onClick, kind) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (kind) b.className = kind;
    b.addEventListener('click', onClick);
    return b;
  };

  // ── The room ────────────────────────────────────────────────────────────

  const details = roomForm($('details'), { crestEl: $('room-crest'), crestSize: 84 });
  const tabs = window.LCShell.tabs($('room-tabs'), {
    onChange: (tab) => {
      history.replaceState(history.state, '', location.pathname + (tab === 'nights' ? '#nights' : ''));
      if (tab === 'nights') loadNights();
    },
  });

  // The server's new copy of this room: redraw, keep this browser's copy for
  // the lobby current (its name, Leave's link, the invite's door code), and
  // follow the room to its new address if its link changed.
  const replaceRoom = (saved) => {
    window.LCEnter.update(saved);
    const list = rooms();
    const i = list.findIndex((r) => r.id === saved.id);
    if (i >= 0) list[i] = saved;
    else list.push(saved);
    room = saved;
    history.replaceState(history.state, '', pageOf(saved) + location.hash);
    renderRoom();
  };

  let plainRoom = false; // nothing to set: the nights, no tabs
  const renderRoom = () => {
    const active = room.active !== false;
    const custom = clubhouse() && active; // name, link, year, colors, door code
    const name = room.display_name || 'Your room';
    document.title = `${name} · Long Couch`;

    $('room-crest').innerHTML = custom ? crestSvg(name, room.est_year, room.colors, 84, room.initials) : '';
    $('room-name').textContent = name;
    // Open: the link sits in its copy box; closed: just said.
    $('room-link').textContent = active ? '' : bare(absolute(room.url));
    const pill = $('room-pill');
    pill.textContent = !active ? 'Closed for now' : room.live ? 'Open now' : '';
    pill.className = !active ? 'pill quiet' : 'pill live';
    $('room-acts').hidden = !active;
    $('room-share').hidden = !active;
    // room.live: players is everyone but you; you, a page of yours is in there now.
    $('room-open').textContent = room.live?.you ? 'Go back in' : room.live ? 'Join them' : 'Go to your room';
    $('room-open').disabled = false;
    note($('room-note'), '');

    // Settings: what this account can change about it.
    $('closed-card').hidden = active;
    $('details').hidden = !custom;
    $('door-card').hidden = !custom;
    // What Clubhouse would add; a lapsed account's closed rooms already say how they come back.
    $('locked').hidden = clubhouse() || rooms().some((r) => r.active === false);
    $('locked-host').textContent = `${location.host}/`;

    if (active) {
      $('room-share-box').replaceChildren(window.LCShell.copyBox(room.invite_url || room.url));
      $('invite-hint').textContent = room.door
        ? 'It carries the door code, so friends walk straight in.'
        : 'Anyone with the link can come in.';
    }
    if (custom) {
      closeLinkConfirm(); // a redraw puts the fields back, so the question goes too
      renderDoor();
      details.fill(room);
      busy($('details'), false);
      $('short-link').textContent =
        `Without one, the link is ${bare(absolute(`/r/${codeLink(room.code)}`))}. That one always works too.`;
    }

    // Nothing to set (a free account's one open room): no tabs, one line on
    // what Clubhouse adds, and the room's nights.
    plainRoom = !custom && active && rooms().length <= 1 && !rooms().some((r) => r.active === false);
    $('room-tabs').hidden = plainRoom;
    $('room-free-nights').hidden = !plainRoom;
    // Without its tab, the nights panel is labelled by this heading.
    $('panel-nights').setAttribute('aria-labelledby', plainRoom ? 'room-free-nights' : 'tab-nights');
    $('room-free-line').hidden = !plainRoom;
    $('room-free-extra').hidden = account?.plan === 'day'; // a 3-day pass has 4 players and no clock already
    if (plainRoom) tabs.select('nights', { quiet: true });

    // Delete: never the last room.
    $('delete-card').hidden = rooms().length <= 1;
    $('delete-confirm').hidden = true;
    $('delete-acts').hidden = false;
    busy($('delete-card'), false);
    note($('delete-note'), '');
  };

  // Into the room as its host, straight to the lobby. The Terms not on
  // record yet: /start asks, then takes them in.
  $('room-open').addEventListener('click', async () => {
    const go = $('room-open');
    go.disabled = true;
    note($('room-note'), 'Opening the room…');
    try {
      window.LCEnter.seedName(A.user());
      const answer = await window.LCEnter.enter(api, room);
      location.assign(answer.play_url);
    } catch (err) {
      go.disabled = false;
      if (err.status === 403 && /terms/i.test(err.message)) {
        location.assign(`/start?room=${encodeURIComponent(room.id)}`);
        return;
      }
      note($('room-note'), err.message, 'bad');
    }
  });

  // The link question: a yes counts for the one save it answers, and only
  // that one. Every other way out (Never mind, a redraw, a save that stops
  // early) puts the question away and forgets the yes.
  let linkConfirmed = false;
  const closeLinkConfirm = () => {
    linkConfirmed = false;
    $('details-confirm').hidden = true;
    $('details-acts').hidden = false;
  };
  $('details-confirm-yes').addEventListener('click', () => {
    linkConfirmed = true;
    $('details').requestSubmit();
  });
  $('details-confirm-no').addEventListener('click', closeLinkConfirm);

  $('details').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const out = form.querySelector('[data-note]');
    const confirmed = linkConfirmed; // this save's answer, used up here
    closeLinkConfirm();
    const bad = details.problem();
    if (bad) return note(out, bad, 'bad');
    const v = details.values();
    const before = room;
    const changes = {};
    if ((v.name || null) !== (before.name || null)) changes.name = v.name || null;
    if ((v.slug || null) !== (before.slug || null)) changes.slug = v.slug || null;
    if (v.est_year !== (before.est_year ?? null)) changes.est_year = v.est_year;
    if ((v.initials || null) !== (before.initials || null)) changes.initials = v.initials || null;
    if (v.colors.join() !== (before.colors || DEFAULT_COLORS).join()) changes.colors = v.colors;
    if (!Object.keys(changes).length) return note(out, 'Nothing to save.');
    // A link people already have stops working: say so, and wait for a yes.
    if ('slug' in changes && before.slug && !confirmed) {
      $('details-confirm-text').textContent =
        `${bare(absolute(`/${before.slug}`))} stops working. Anyone you've sent it to will need the new link.`;
      note(out, '');
      $('details-confirm').hidden = false;
      $('details-acts').hidden = true;
      $('details-confirm-no').focus();
      return;
    }
    busy(form, true);
    note(out, 'Saving…');
    try {
      replaceRoom((await api('PATCH', `/api/my-rooms/${encodeURIComponent(before.id)}`, changes)).room);
      note(
        out,
        'slug' in changes && before.slug
          ? `Saved. ${bare(absolute(`/${before.slug}`))} no longer works: copy the new invite link above and send it to everyone.`
          : 'Saved.',
        'ok',
      );
    } catch (err) {
      note(out, err.message, 'bad');
      busy(form, false);
    }
  });

  // ── Door code ───────────────────────────────────────────────────────────

  const changeDoor = async (body, done) => {
    busy($('door-card'), true);
    note($('door-note'), '');
    try {
      replaceRoom((await api('POST', `/api/my-rooms/${encodeURIComponent(room.id)}/door`, body)).room);
      note($('door-note'), done, 'ok');
    } catch (err) {
      note($('door-note'), err.message, 'bad');
    } finally {
      busy($('door-card'), false);
    }
  };

  // Ask once before a change that stops the links people already have.
  const confirmDoor = (text, yes, then) => {
    $('door-confirm-text').textContent = text;
    $('door-confirm-yes').textContent = yes;
    $('door-confirm-yes').onclick = () => {
      $('door-confirm').hidden = true;
      $('door-acts').hidden = false;
      then();
    };
    $('door-acts').hidden = true;
    $('door-confirm').hidden = false;
    $('door-confirm-no').focus();
  };
  $('door-confirm-no').addEventListener('click', () => {
    $('door-confirm').hidden = true;
    $('door-acts').hidden = false;
  });

  const renderDoor = () => {
    $('door-confirm').hidden = true;
    const code = $('door-code');
    const acts = $('door-acts');
    const form = $('door-form');
    code.classList.toggle('off', !room.door_code);
    code.textContent = room.door_code || 'Off';
    $('door-hint').textContent = room.door_code
      ? 'Friends without the invite link type this in. A new code stops old links working.'
      : 'Anyone with the link can come in.';
    form.hidden = true;
    acts.hidden = false;
    note($('door-note'), '');
    acts.replaceChildren(
      ...(room.door_code
        ? [
            button(
              'New code',
              () =>
                confirmDoor(
                  "A new code stops every invite link you've already sent. Anyone who has one will need the new link.",
                  'Yes, new code',
                  () =>
                    changeDoor({ action: 'new' }, 'New code. Copy the new invite link above and send it to everyone.'),
                ),
              'ghost',
            ),
            button(
              'Set my own',
              () => {
                form.hidden = false;
                acts.hidden = true;
                form.elements.code.value = '';
                form.elements.code.focus();
              },
              'ghost',
            ),
            button(
              'Turn off',
              () => changeDoor({ action: 'off' }, 'Door code off. Anyone with the link can come in.'),
              'ghost',
            ),
          ]
        : [button('Turn on', () => changeDoor({ action: 'new' }, 'Door code on. Share the new invite link.'))]),
    );
  };
  $('door-cancel').addEventListener('click', () => {
    $('door-form').hidden = true;
    $('door-acts').hidden = false;
    note($('door-note'), '');
  });
  $('door-form').addEventListener('submit', (e) => {
    e.preventDefault();
    changeDoor(
      { action: 'set', code: e.currentTarget.elements.code.value },
      'Code changed. Copy the new invite link above and send it to everyone.',
    );
  });

  // ── Delete ──────────────────────────────────────────────────────────────

  $('delete').addEventListener('click', () => {
    $('delete-text').textContent =
      `Delete ${room.display_name}? Its link stops working for good. Your clips and sessions stay.`;
    $('delete-confirm').hidden = false;
    $('delete-acts').hidden = true;
    $('delete-no').focus();
  });
  $('delete-no').addEventListener('click', () => {
    $('delete-confirm').hidden = true;
    $('delete-acts').hidden = false;
  });
  $('delete-yes').addEventListener('click', async () => {
    busy($('delete-card'), true);
    note($('delete-note'), 'Deleting…');
    try {
      await api('DELETE', `/api/my-rooms/${encodeURIComponent(room.id)}`);
      location.assign('/'); // back to your rooms
    } catch (err) {
      busy($('delete-card'), false);
      note($('delete-note'), err.message, 'bad');
    }
  });

  // ── Nights here ─────────────────────────────────────────────────────────

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // A session here: when, what, who, its first few snaps and clips as
  // prints (LCClips.sessionRow; the room goes without saying).
  const night = (s) => C.sessionRow(s, { room: false });

  // The room a session was in: its id ("rm" + code), or its /r/ link on older answers.
  const wasHere = (s, r) => (s.room_id ? s.room_id === r.id : s.room_url === `/r/${codeLink(r.code)}`);

  let nightsFor = null; // the room id the list on screen (or on its way) is for
  const loadNights = async () => {
    if (!room || nightsFor === room.id) return;
    const mine = room.id;
    nightsFor = mine;
    const box = $('nights');
    box.setAttribute('aria-busy', 'true');
    try {
      const sessions = await A.sessionHistory();
      if (room?.id !== mine) return;
      const here = (sessions?.sessions || []).filter((s) => wasHere(s, room));
      $('nights-count').textContent = here.length ? String(here.length) : '';
      const list = el('ul', 'sessions');
      list.append(...here.map(night));
      box.replaceChildren(
        ...(here.length
          ? [list]
          : [
              el(
                'p',
                'empty-line',
                'No sessions here yet. Go to your room, send the link, and the games you play here show up with their clips.',
              ),
            ]),
      );
    } catch {
      if (room?.id !== mine) return;
      nightsFor = null;
      const p = el('p', 'empty-line', "Couldn't load this room's sessions. ");
      p.append(button('Try again', loadNights, 'link'));
      box.replaceChildren(p);
    } finally {
      box.removeAttribute('aria-busy');
    }
  };

  // Clips saved in the room upload after the game (static/clips-upload.js),
  // often while this page is open: show each one as it lands, as /sessions does.
  let nightsTimer = null;
  window.KNClipUpload?.onChange?.((e) => {
    if (e?.type !== 'uploaded') return;
    clearTimeout(nightsTimer);
    nightsTimer = setTimeout(() => {
      nightsFor = null;
      loadNights();
    }, 500);
  });

  // ── New room ────────────────────────────────────────────────────────────

  const createForm = roomForm($('create-form'), { crestEl: $('create-crest'), suggestSlug: true });

  const linkButton = (href, text, cls = 'button') => {
    const a = el('a', cls, text);
    a.href = href;
    return a;
  };

  const renderCreate = () => {
    document.title = 'New room · Long Couch';
    const n = rooms().length;
    const can = clubhouse() && n < limit();
    $('create-cols').hidden = !can;
    $('create-no').hidden = can;
    if (can) {
      $('create-lede').textContent =
        `Another group of friends? Give them a room of their own. Room for ${limit() - n} more.`;
      createForm.fill(null);
      $('create-form').elements.name.focus();
      return;
    }
    if (clubhouse()) {
      $('create-lede').textContent = `You have ${n} of ${limit()} rooms.`;
      $('create-no-text').textContent = 'Delete one to make another. A room is deleted from its Settings.';
      $('create-no-acts').replaceChildren(linkButton('/', 'Your rooms'));
    } else {
      $('create-lede').textContent = 'Another group of friends?';
      $('create-no-text').textContent =
        'Give each group its own room, with its own name, link and door code. Up to 5, with Clubhouse.';
      $('create-no-acts').replaceChildren(
        linkButton('/checkout?plan=clubhouse', 'Clubhouse · $4.99/mo'),
        linkButton('/', 'Your rooms', 'button ghost'),
      );
    }
  };

  $('create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const out = form.querySelector('[data-note]');
    const bad = createForm.problem({ needName: true });
    if (bad) return note(out, bad, 'bad');
    const v = createForm.values();
    const body = { name: v.name, colors: v.colors };
    if (v.slug) body.slug = v.slug;
    if (v.est_year !== null) body.est_year = v.est_year;
    if (v.initials) body.initials = v.initials;
    busy(form, true);
    note(out, 'Making the room…');
    try {
      const made = (await api('POST', '/api/my-rooms', body)).room;
      account.rooms = [...rooms(), made];
      room = made;
      // The new room's own page, in place of the form.
      history.replaceState(history.state, '', pageOf(made));
      nightsFor = null;
      renderRoom();
      loadNights();
      tabs.select('settings', { quiet: true });
      show('room');
      window.scrollTo(0, 0);
    } catch (err) {
      note(out, err.message, 'bad');
    } finally {
      busy(form, false);
    }
  });

  // ── Routing ─────────────────────────────────────────────────────────────

  let routing = 0;
  const route = async () => {
    const me = ++routing;
    if (!A.user()) {
      show('signin');
      if (!signInMounted) {
        signInMounted = true;
        const back = location.pathname + location.hash;
        A.mountSignIn($('signin'), { withSignUp: true, forceRedirectUrl: back, signUpForceRedirectUrl: back });
      }
      return;
    }
    show('loading');
    try {
      account = await api('GET', '/api/me/account');
      if (me !== routing) return;
      const key = pathKey();
      if (key === 'new') {
        show('create');
        renderCreate();
        return;
      }
      room =
        rooms().find((r) => r.slug && r.slug.toLowerCase() === key) ||
        rooms().find((r) => codeLink(r.code) === key || r.code === key || r.id === key) ||
        null;
      if (!room) return show('missing');
      nightsFor = null;
      renderRoom();
      show('room');
      tabs.select(plainRoom || location.hash === '#nights' ? 'nights' : 'settings', { quiet: true });
      // The count on the tab, and the list ready before it's asked for.
      loadNights();
    } catch (err) {
      if (me !== routing) return;
      note($('unset-note'), err.message);
      $('unset-acts').hidden = false; // a hiccup, usually: one click to try again
      show('unset');
    }
  };
  $('unset-retry').addEventListener('click', () => {
    $('unset-acts').hidden = true;
    route();
  });

  const start = async () => {
    const meta = document.querySelector('meta[name="n65-clerk"]');
    if (!(await A.start())) {
      if (meta?.content) note($('unset-note'), "Couldn't load sign-in. Check your connection and reload.");
      show('unset');
      return;
    }
    A.onChange(route);
    route();
  };

  start();
})();
