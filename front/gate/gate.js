// The way in: connect to the room and let people in.
//
// Nothing here gets anyone ready to play: the game file, controls, video chat
// and clips are all set up in the room, where friends can help. This page only
// stops someone who can't come in yet (a room that's closed for now or full, a
// door code, the host not here yet, or a brief connection hiccup).
// Which screen shows and what the button does belong to the lane: gate/host.js
// for the room's host (straight in once connected), gate/join.js for everyone
// else (a name and "Join the room"), as window.LCLane. gate/room.js says which
// room this is.
(() => {
  const QUIET_MS = 1500; // answered faster than this: never show "waking"
  const PING_TIMEOUT_MS = 10000;
  // How often /health is asked: gate/poll.js (LCPoll.TIMING).
  const SLOW_MS = 75000;
  const STUCK_MS = 180000;

  const $ = (id) => document.getElementById(id);
  const left = new URLSearchParams(location.search).get('left') === '1';

  // A permanent room's link (/r/… or /<slug>): gate/door.js says which room
  // and whether the door is open. gate/room.js knows the room on every page.
  const door = window.LCDoor || null;
  const room = window.LCRoom;
  const roomId = () => room.roomId();
  const lane = () => window.LCLane || null;

  const state = {
    server: 'checking', // checking | waking | slow | stuck | up
    since: performance.now(),
    players: 0,
    left, // back from the room (Leave): never sent straight back in
    going: false, // on the way into the room
  };

  // gate/room.js reads the room once the server answers.
  let saidUp = null;
  const sayServer = () => {
    const up = state.server === 'up';
    if (up === saidUp) return;
    saidUp = up;
    document.dispatchEvent(new CustomEvent('lc-server', { detail: { up } }));
  };

  // ── Server ──────────────────────────────────────────────────────────────

  // info=1: the answer carries the room too (GET /room/<code> minus
  // not_set_up), so one ask keeps both the head count and gate/room.js fresh.
  const ping = async (asked) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), PING_TIMEOUT_MS);
    try {
      const url = asked ? `/health?room=${encodeURIComponent(asked)}&info=1` : '/health';
      const res = await fetch(url, { cache: 'no-store', signal: abort.signal });
      if (!res.ok) return null;
      const body = await res.json();
      return body.status === 'ok' ? body : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  let misses = 0; // failed checks in a row since the server was last up
  const checkServer = async () => {
    const asked = roomId();
    const health = await ping(asked);
    if (health) {
      misses = 0;
      state.server = 'up';
      sayServer();
      // The door said which room this is while that ask was out: ask again.
      if (asked !== roomId()) {
        render();
        poller.now();
        return { ok: true, changed: true };
      }
      const wasPlayers = state.players;
      // room_players: this room's head count (older servers sent only the total).
      const count = asked ? (health.room_players ?? health.players) : 0;
      state.players = Math.max(0, Number(count) || 0);
      const roomChanged = asked ? await room.take(health) : false;
      render();
      return { ok: true, changed: roomChanged || wasPlayers !== state.players };
    }
    if (state.server === 'up' && ++misses >= 2) {
      // It went away (a restart or a nap): wait for it again.
      state.server = 'checking';
      state.since = performance.now();
      sayServer();
      render();
    }
    return { ok: false };
  };
  // Someone is waiting on the room (the host isn't here yet, it's full, a
  // knock): gate/join.js says so through LCRoom.fast().
  const poller = window.LCPoll.create({
    check: checkServer,
    cadence: () => (room.waiting() ? window.LCPoll.TIMING.waiting : window.LCPoll.TIMING.idle),
  });
  const watchServer = () => {
    misses = 0;
    state.server = 'checking';
    state.since = performance.now();
    render();
    poller.start();
  };

  // While waiting, the clock and the copy follow elapsed time, not pings.
  const tick = () => {
    if (state.server === 'up') return;
    const ms = performance.now() - state.since;
    state.server = ms >= STUCK_MS ? 'stuck' : ms >= SLOW_MS ? 'slow' : ms >= QUIET_MS ? 'waking' : 'checking';
    render();
  };

  // ── Going in ────────────────────────────────────────────────────────────

  // replace: the host is taken in without a click, so Back from the room
  // mustn't land here and bounce them straight back in.
  const go = (url, { replace = false } = {}) => {
    if (!url || state.going) return;
    state.going = true;
    render();
    if (replace) location.replace(url);
    else location.assign(url);
  };
  // The lane may hold the way in (a guest waiting for the host to arrive).
  const enter = () => {
    if ($('enter').disabled) return;
    if (lane()?.enter) lane().enter(go);
    else go(room.enterUrl());
  };

  // ── Render ──────────────────────────────────────────────────────────────

  const setText = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };

  const fmt = (ms) => {
    const s = Math.floor(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  // web/static/lc-account.js keeps this '1' while this browser is signed in.
  const signedIn = () => {
    try {
      return localStorage.getItem('lc-account') === '1';
    } catch {
      return false;
    }
  };

  const render = () => {
    const { server } = state;
    const L = lane();
    document.body.dataset.server = server;
    document.dispatchEvent(new CustomEvent('longcouch-players', { detail: state.players }));

    // Only show the clock if connecting takes longer than QUIET_MS.
    const delayed = server === 'waking' || server === 'slow' || server === 'stuck';
    $('label').closest('.status').hidden = !delayed;
    if (delayed) {
      setText($('label'), server === 'stuck' ? 'NO ANSWER YET' : 'OPENING THE ROOM');
      setText($('big'), fmt(performance.now() - state.since));
    }
    setText(
      $('server-note'),
      {
        waking: 'Still connecting. This page keeps trying on its own.',
        slow: 'Taking longer than usual. Still trying…',
        stuck: "Long Couch isn't answering. It may be down for a moment. This page keeps trying.",
      }[server] || '',
    );
    $('server-note').hidden = !delayed;
    $('direct').hidden = server !== 'stuck';

    // A guest who isn't signed in may never have heard of us: say what this is.
    $('about').hidden = L?.lane !== 'guest' || signedIn();

    // The lane decides what shows: a notice, the door code, the Join screen,
    // or (the host) nothing but the way in.
    //   notice | door | wait | join | auto
    const screen = L?.screen() || 'join';
    L?.render?.();

    const todo = [...(L?.todo?.() || []), door?.todo()].filter(Boolean);
    const blocked = L?.blocker?.() || door?.blocker() || '';
    const ready = server === 'up' && todo.length === 0 && !blocked;

    const button = $('enter');
    button.hidden = screen !== 'join';
    button.disabled = !ready || state.going || !!L?.holding?.();
    const label = L?.label?.() || 'Join the room';
    setText(button, state.left && label === 'Join the room' ? 'Rejoin the room' : label);

    let note = '';
    if (screen === 'auto') {
      note = state.going
        ? 'Taking you in…'
        : blocked || (server === 'up' ? 'Opening your room…' : "We'll take you in as soon as the room is ready.");
    } else if (screen === 'join') {
      note = state.going
        ? 'Taking you in…'
        : ready
          ? L?.readyNote?.() || ''
          : server !== 'up'
            ? 'You can go in as soon as the room is ready.'
            : blocked || L?.todoNote?.() || '';
    } else if (screen === 'door' && blocked && server === 'up') {
      // While the server wakes, the clock and its line say it all; the door's
      // own notes (finding the room, can't look rooms up) wait until it's up.
      note = blocked;
    }
    setText($('go-note'), note);
    document.querySelector('.go').hidden = !(screen === 'join' || screen === 'auto' || note);

    // The host's way in: no button, no screen.
    if (screen === 'auto' && ready && !state.going) go(room.enterUrl(), { replace: true });
  };

  window.LCGate = {
    state,
    render,
    // Ask the server now (the door just said which room this is).
    check: () => poller.now(),
    // The room or who's waiting on it changed: back to the fast rate.
    changed: () => poller.changed(),
  };

  // ── Start ───────────────────────────────────────────────────────────────

  $('enter').addEventListener('click', enter);
  document.addEventListener('lc-door', render);
  document.addEventListener('lc-room', render);
  document.addEventListener('lc-lane', render);
  // Back from the room restores this page from the back/forward cache:
  // check the server again rather than trust the old state.
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    state.going = false;
    state.left = true;
    watchServer();
  });

  render();
  watchServer();
  setInterval(tick, 250);
})();
