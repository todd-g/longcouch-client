// The door of a permanent room (docs/rooms-spec.md). Every signed-in host has
// one: /r/xxxx-xxxx always reaches it, and a Clubhouse room can also have its
// own link, /<slug>. Both serve this same gate (the server's last routes);
// anywhere else this file does nothing.
//
// GET /api/door/{key} (key: the slug, or r/xxxx-xxxx) says which room is
// behind the link, whether it's open (a lapsed Clubhouse room is "closed for
// now"), its plan, and whether there's a door code. A Clubhouse room's name,
// year, colors and crest go on top of the gate; a free or 3-day pass room
// looks like any room. gate.js reads window.LCDoor for the room and whether
// the door is open, and re-renders on the 'lc-door' event. The server checks
// the door code again when the room is opened or joined (signaling.py), so
// this page only saves friends a trip. The room's owner carries a host pass
// (localStorage 'lc-host:<room id>'), which skips the door code.
//
// An invite link carries the code (/<slug>?code=K7QX9): it's remembered in
// localStorage per room ('lc-door-code:<room id>', which play.js sends with
// the join) and taken out of the address bar. The lookup is remembered too
// ('lc-door:<key>'), so a return visit is branded before the server wakes,
// and so is the room's name and address for the room itself
// ('lc-room:<room id>', which play.js shows and goes back to on Leave).
(() => {
  const path = location.pathname.replace(/\/+$/, '').toLowerCase();
  const short = path.match(/^\/r\/([a-z0-9]{4})-([a-z0-9]{4})$/);
  const slug = short ? null : path.match(/^\/([a-z0-9]+(?:-[a-z0-9]+)*)$/)?.[1] || null;
  if (!short && !slug) return;

  // The lookup's key, as it goes in the URL: r/xxxx-xxxx keeps its slash.
  const key = short ? `r/${short[1]}-${short[2]}` : slug;
  const apiPath = short ? `/api/door/${key}` : `/api/door/${encodeURIComponent(slug)}`;
  const LOOK_KEY = `lc-door:${key}`;
  const codeKey = (room) => `lc-door-code:${room}`;
  const RETRY_MS = 3000; // while the server wakes
  const SLOW_RETRY_MS = 30000; // sign-in is down, so rooms can't be looked up
  const MANY_RETRY_MS = 60000; // after "too many": let them try again (the server decides)

  const $ = (id) => document.getElementById(id);
  const local = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    // false when the browser won't store it (blocked storage, full quota).
    set: (k, value) => {
      try {
        if (value === null) localStorage.removeItem(k);
        else localStorage.setItem(k, value);
        return true;
      } catch {
        return false;
      }
    },
  };
  // Codes are letters and digits only, so anything else (spaces, dashes, the
  // period a texting app leaves on a link's ?code=) goes.
  const normalize = (code) =>
    String(code || '')
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase();

  let remembered = null;
  try {
    remembered = JSON.parse(local.get(LOOK_KEY) || 'null');
  } catch {}
  if (!remembered || typeof remembered !== 'object') remembered = null;

  const state = {
    status: 'loading', // loading | ready | missing | inactive | unavailable
    room: remembered, // the lookup: {room, name, est_year, initials, colors, door, active, kind, owner_name}
    door: 'unknown', // unknown | open | needed | checking | wrong | changed | many
  };

  // The room's id: a short link names it ('rm' + its code); a slug needs the lookup.
  const knownId = () => state.room?.room || (short ? `rm${short[1]}${short[2]}` : null);

  // The invite's code, kept here too so blocked storage doesn't lose it. A
  // code this browser couldn't remember rides along in the room URL instead,
  // for play.js to send (it takes it out of the address bar).
  let invited = null;
  let unstored = null;
  const keepCode = (code) => {
    const id = knownId();
    unstored = id && local.set(codeKey(id), code) ? null : code;
  };
  const params = new URLSearchParams(location.search);
  if (params.has('code')) {
    invited = normalize(params.get('code')) || null;
    if (invited) keepCode(invited);
    params.delete('code');
    const rest = params.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
  // An invite's code wins over one saved before it (the code may have changed).
  const savedCode = () => {
    const id = knownId();
    return invited || (id && local.get(codeKey(id))) || unstored || '';
  };

  // The owner's browser holds the room's host pass: no door code for them.
  const ownerHere = () => {
    const id = knownId();
    if (typeof state.room?.is_owner === 'boolean') return state.room.is_owner;
    return !!(id && local.get(`lc-host:${id}`));
  };

  const clubhouse = () => state.room?.kind === 'clubhouse';
  const roomName = () => String(state.room?.name || '').trim();
  // The owner's first name, from the lookup (gate/room.js adds what the room says).
  const ownerName = () => String(state.room?.owner_name || '').trim();
  const hostName = () => window.LCRoom?.hostName() || ownerName();

  // ── Server ──────────────────────────────────────────────────────────────

  const lookup = async () => {
    let res;
    try {
      res = await fetch(apiPath, { cache: 'no-store' });
    } catch {
      return setTimeout(lookup, RETRY_MS);
    }
    const json = (res.headers.get('content-type') || '').includes('application/json');
    if (res.status === 404 && json) {
      state.status = 'missing';
      state.room = null;
      local.set(LOOK_KEY, null);
      return changed();
    }
    // Anything but the server's own answer is Render's waking page.
    if (!json || res.status === 429 || res.status >= 500) {
      if (json && res.status === 503) {
        state.status = 'unavailable';
        changed();
        return setTimeout(lookup, SLOW_RETRY_MS);
      }
      return setTimeout(lookup, RETRY_MS);
    }
    const room = await res.json().catch(() => null);
    if (!room?.room) return setTimeout(lookup, RETRY_MS);
    state.room = room;
    state.status = room.active === false ? 'inactive' : 'ready';
    const look = {
      room: room.room,
      name: room.name,
      est_year: room.est_year,
      initials: room.initials,
      colors: room.colors,
      kind: room.kind,
      owner_name: room.owner_name,
    };
    local.set(LOOK_KEY, JSON.stringify(look));
    // The room itself shows this name and comes back to this address on Leave.
    local.set(
      `lc-room:${room.room}`,
      JSON.stringify({
        name: room.name,
        path,
        kind: room.kind,
        colors: room.colors,
        est_year: room.est_year,
        initials: room.initials,
      }),
    );
    // A code that arrived before the room's id was known.
    if (invited) keepCode(invited);
    if (!room.door || state.status !== 'ready') {
      state.door = 'open';
    } else if (ownerHere()) {
      state.door = 'open';
    } else {
      const code = savedCode();
      if (code) return tryCode(code, { remembered: true });
      state.door = 'needed';
    }
    changed();
  };

  const tryCode = async (code, { remembered = false } = {}) => {
    state.door = 'checking';
    changed();
    let res;
    try {
      res = await fetch(`${apiPath}/code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
        cache: 'no-store',
      });
    } catch {
      return couldntCheck(code, remembered);
    }
    const json = (res.headers.get('content-type') || '').includes('application/json');
    if (res.ok) {
      keepCode(normalize(code));
      state.door = 'open';
    } else if (res.status === 429) {
      state.door = 'many';
      setTimeout(() => {
        if (state.door !== 'many') return;
        state.door = 'needed';
        changed();
      }, MANY_RETRY_MS);
    } else if (res.status === 403 && json) {
      // Only the server's own "wrong code" forgets a saved code.
      const id = knownId();
      if (id) local.set(codeKey(id), null);
      if (invited === normalize(code)) invited = null;
      if (unstored === normalize(code)) unstored = null;
      state.door = remembered ? 'changed' : 'wrong';
    } else {
      // Render's waking page, a 5xx, a hiccup: keep the code and try again.
      return couldntCheck(code, remembered);
    }
    changed();
  };

  // The check didn't get an answer. A saved or invited code is retried on its
  // own; a typed one waits for the player to press Enter again.
  const couldntCheck = (code, remembered) => {
    state.door = 'needed';
    changed();
    $('door-note').textContent = remembered ? 'Reconnecting…' : "Couldn't check the code. Try again.";
    if (remembered) setTimeout(() => tryCode(code, { remembered: true }), RETRY_MS);
  };

  // ── Who plays here ──────────────────────────────────────────────────────
  // A Clubhouse room, once the door's open: everyone who has played in it.
  // Asked once; if the server can't say, the list just isn't there.

  let regulars = null; // null: not asked yet

  const askRegulars = async () => {
    regulars = [];
    try {
      const res = await fetch(`${apiPath}/regulars`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: savedCode() }),
        cache: 'no-store',
      });
      if (res.ok) regulars = (await res.json()).regulars || [];
    } catch {}
    renderRegulars();
  };

  const regular = (person) => {
    const initial = (person.name || '?').trim().charAt(0).toUpperCase();
    const face = document.createElement('span');
    face.className = 'regular-face';
    face.setAttribute('aria-hidden', 'true');
    face.textContent = initial;
    if (person.photo) {
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => (face.textContent = initial), { once: true });
      img.src = person.photo;
      face.replaceChildren(img);
    }
    const name = document.createElement('span');
    name.className = 'regular-name';
    name.textContent = person.name;
    const games = document.createElement('span');
    games.className = 'regular-games';
    games.textContent = person.games === 1 ? '1 game' : `${person.games} games`;
    const item = document.createElement('li');
    item.className = 'regular';
    item.append(face, name, games);
    return item;
  };

  const showRegulars = () => clubhouse() && state.status === 'ready' && state.door === 'open';

  const renderRegulars = () => {
    const shown = showRegulars() && regulars?.length > 0;
    $('regulars').hidden = !shown;
    if (shown) $('regulars-list').replaceChildren(...regulars.map(regular));
  };

  // ── Render ──────────────────────────────────────────────────────────────

  const DOOR_NOTES = {
    needed: 'Ask whoever invited you, or use their invite link.',
    checking: 'Checking…',
    wrong: () =>
      `That's not the code. Check with ${hostName() || 'whoever invited you'}. It's 4 to 6 letters and numbers.`,
    changed: 'The door code changed. Ask for the new one.',
    many: 'Too many wrong codes. Wait a few minutes.',
  };

  const render = () => {
    const { room, status, door } = state;
    // The room's own look, for a Clubhouse room only.
    const branded = clubhouse() && (status === 'ready' || status === 'loading');
    document.body.classList.toggle('is-crew', branded);
    $('crew-head').hidden = !branded;
    if (branded) {
      $('crew-crest').innerHTML = window.N65Crest
        ? window.N65Crest.svg({
            name: room.name,
            year: room.est_year,
            initials: room.initials,
            colors: room.colors,
            size: 96,
          })
        : '';
      $('crew-name').textContent = room.name || '';
      const year = room.est_year ? window.N65Crest?.shortYear(room.est_year) || room.est_year : '';
      $('crew-est').textContent = year ? `EST. ${year}` : '';
      $('crew-stripe').hidden = false;
      $('crew-head').style.setProperty('--crew-1', room.colors?.[0] || 'transparent');
      $('crew-head').style.setProperty('--crew-2', room.colors?.[1] || 'transparent');
    }
    if (roomName() && status !== 'missing') document.title = `${roomName()} · Long Couch`;
    else document.title = 'Long Couch';

    const form = $('door');
    const asking = status === 'ready' && door !== 'open' && door !== 'unknown';
    form.hidden = !asking;
    const input = $('door-code');
    input.setAttribute('aria-invalid', String(door === 'wrong' || door === 'changed'));
    input.disabled = door === 'checking' || door === 'many';
    $('door-submit').disabled = input.disabled;
    const noteEl = $('door-note');
    noteEl.dataset.tone = door === 'wrong' || door === 'changed' || door === 'many' ? 'bad' : '';
    const doorNote = typeof DOOR_NOTES[door] === 'function' ? DOOR_NOTES[door]() : DOOR_NOTES[door];
    if (asking && doorNote) noteEl.textContent = doorNote;
  };

  const changed = () => {
    render();
    if (showRegulars() && regulars === null) askRegulars();
    renderRegulars();
    document.dispatchEvent(new Event('lc-door'));
  };

  // ── For the gate ────────────────────────────────────────────────────────

  const roomId = () => (state.status === 'ready' && state.room?.room) || null;

  window.LCDoor = {
    key,
    slug,
    // The room's id once the door's answered (null while loading, or closed).
    roomId,
    knownId,
    portOwner: () => state.room?.is_owner,
    // free | day | clubhouse ('' until the lookup answers).
    kind: () => state.room?.kind || '',
    name: roomName,
    ownerName,
    status: () => state.status,
    // The remembered door code ('' when there's none, or the door is open).
    code: () => (state.room?.door ? savedCode() : ''),
    // The game page. play.js (auto=1) joins the room, or opens it when it may.
    roomUrl: () =>
      state.room?.is_owner && state.room?.needs_terms
        ? `/start?room=${encodeURIComponent(knownId())}`
        : roomId()
          ? `/play.html?room=${encodeURIComponent(roomId())}&mode=rollback&game=n64&auto=1${state.room?.is_owner ? '&host=1' : ''}${
              unstored && !ownerHere() ? `&door=${encodeURIComponent(unstored)}` : ''
            }`
          : null,
    // Still to do, in the checklist's words.
    todo: () => (state.status === 'ready' && state.door !== 'open' && !ownerHere() ? 'door code' : null),
    // Why going in can't work at all yet, if not the checklist.
    blocker: () =>
      ({
        loading: 'Finding the room…',
        unavailable: "Can't look up rooms right now. This page keeps trying.",
      })[state.status] || null,
    // A link that leads nowhere, or a room that's closed for now: {title, body}.
    closed: () => {
      if (state.status === 'missing') {
        return { kind: 'missing', title: 'No room at this link', body: 'Check the link with whoever sent it.' };
      }
      if (state.status === 'inactive') {
        const name = roomName() || 'This room';
        const owner = hostName();
        return {
          kind: 'inactive',
          title: `${name} is closed for now`,
          body: owner ? `Ask ${owner} to reopen it.` : 'Ask whoever sent the link to reopen it.',
        };
      }
      return null;
    },
  };

  // ── Start ───────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', () => {
    $('door').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = normalize($('door-code').value);
      if (!code) {
        $('door-code').focus();
        return;
      }
      tryCode(code);
    });
    render();
    lookup();
  });
})();
