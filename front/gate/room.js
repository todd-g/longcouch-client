// Which room this page is the way into, what the server says about it, and
// whether this browser is its host.
//
//   /r/k7f3-pine   anyone's permanent room (id 'rmk7f3pine', docs/rooms-spec.md)
//   /<slug>        a Clubhouse room's own link (gate/door.js knows its id once it answers)
//   /              the friends' one open room ('crew'), as before
//
// The host is the room's owner: home (front/home/dash.js) and /start keep the
// host pass from POST /api/rooms/…/enter in localStorage 'lc-host:<room_id>'
// (play.js sends it when it opens the room), and mark the room's address
// ('lc-host-path:<path>') for both its links. A ?host=1 also counts,
// remembered per address and taken out of the address bar, so a copied link
// never makes a guest a host.
//
// The room comes with each answer from /health?room=…&info=1 (gate.js asks,
// on gate/poll.js's clock, and hands it to take()); a server that doesn't
// send it gets GET /room/{id} instead, while someone's in the room. ready.js
// and join.js re-render on 'lc-room'. Fields (plan, features, plan_ends_at,
// clock, host_present, host_name, full, not_set_up) are optional here:
// without them the room's plan is the one its door said.
(() => {
  const FREE = { max_players: 2, video_chat: true, clips: true, clock_minutes: 60 };
  const PAID = { max_players: 4, video_chat: true, clips: true, clock_minutes: null };

  const local = {
    get: (key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        localStorage.setItem(key, value);
      } catch {}
    },
  };

  const door = () => window.LCDoor || null;
  const path = location.pathname.replace(/\/+$/, '').toLowerCase();
  const kind = door() ? 'room' : 'open';

  const params = new URLSearchParams(location.search);
  const pathKey = `lc-host-path:${path || '/'}`;
  const hinted = params.get('host') === '1'; // counts for this page even if storage refuses it
  if (hinted) {
    local.set(pathKey, '1');
    params.delete('host');
    const rest = params.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
  const knownRoomId = () => door()?.knownId() || null;
  // Asked again once the door knows the room: a /<slug> link learns its id
  // from the lookup, and a browser holding that room's pass is its host.
  const isHost = () =>
    kind !== 'open' &&
    (typeof door()?.portOwner() === 'boolean'
      ? door().portOwner()
      : hinted || local.get(pathKey) === '1' || (!!knownRoomId() && !!local.get(`lc-host:${knownRoomId()}`)));

  // The host's name, remembered per room: an empty room's 404 doesn't say.
  const nameKey = `lc-room-host:${path || '/'}`;

  const roomId = () => (kind === 'open' ? 'crew' : door()?.roomId() || null);

  const state = {
    status: 'unknown', // unknown | ok | empty (nobody's in) | error
    info: null,
    server: false,
    fast: false,
  };

  // The friends' open room at / predates plans: 4 players, voice, no clips.
  const OPEN = { max_players: 4, video_chat: true, clips: false, clock_minutes: null };

  // free | day | clubhouse, from the door until the room itself says.
  const doorPlan = () => (kind === 'open' ? 'open' : door()?.kind() || 'free');

  const normalize = (r) => {
    const meta = r.rom_meta || r.romMeta || r.hostRom?.meta || null;
    const plan = r.plan || doorPlan();
    const base = plan === 'free' ? FREE : plan === 'open' ? { ...OPEN, max_players: r.max_players || 4 } : PAID;
    const features = { ...base, ...r.features };
    const players = Number(r.player_count) || 0;
    return {
      plan,
      features,
      planEndsAt: r.plan_ends_at ?? null,
      clock: r.clock || null,
      hostPresent: typeof r.host_present === 'boolean' ? r.host_present : players > 0,
      hostName: String(r.host_name || '').trim(),
      players,
      playerNames: Array.isArray(r.players) ? r.players.map((p) => String(p?.name ?? p ?? '')) : null,
      full: typeof r.full === 'boolean' ? r.full : players >= features.max_players,
      rom: {
        hash: r.rom_hash || r.hostRom?.hash || null,
        file: r.rom_name || r.romName || r.hostRom?.name || '',
        size: Number(r.rom_size ?? r.romSize ?? r.hostRom?.size) || 0,
        meta,
        // { game, file } when the server knows this release, else null.
        known: typeof r.known_rom?.game === 'string' ? { game: r.known_rom.game, file: r.known_rom.file || '' } : null,
      },
      notSetUp: Array.isArray(r.not_set_up) ? r.not_set_up : [],
      closed: !!r.closed,
      // The host streams the game (Room settings, Stream the game): guests need no file.
      streaming: r.mode === 'streaming',
    };
  };

  const changed = () => document.dispatchEvent(new Event('lc-room'));

  const setEmpty = () => {
    state.status = 'empty';
    state.info = null;
  };
  // What counts as the room changing, for how often the gate asks: not the
  // free clock, which ticks on every answer during a game.
  const visible = (r) =>
    r ? [r.status, r.player_count, r.host_present, r.full, r.plan, r.closed, r.rom_hash].join('|') : 'none';
  let lastSeen = '';

  // Servers before info=1 answer /health without the room: read GET /room/{id}.
  let inflight = null;
  // The gate's next ask waits on this one: never longer than its own timeout.
  const fetchRoom = async (id) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const res = await fetch(`/room/${encodeURIComponent(id)}`, { cache: 'no-store', signal: abort.signal });
      const json = (res.headers.get('content-type') || '').includes('application/json');
      if (res.status === 404 && json) {
        setEmpty();
        // The answer may still say whose it is.
        const gone = await res.json().catch(() => null);
        if (gone?.host_name) local.set(nameKey, String(gone.host_name).slice(0, 32));
        return null;
      }
      if (res.ok && json) {
        const r = await res.json();
        state.status = 'ok';
        state.info = normalize(r);
        if (state.info.hostName) local.set(nameKey, state.info.hostName);
        return r;
      }
      // Anything else (waking page, 429, 5xx, no answer in time): keep what we had.
    } catch {
    } finally {
      clearTimeout(timer);
    }
    return undefined;
  };

  // One answer from /health: true when the room changed.
  const take = async (health) => {
    const id = roomId();
    if (!id) return false;
    let raw;
    if (!(window.LCGate?.state.players > 0)) {
      // Nobody's in: the room is empty, whatever else the answer says. (A
      // room nobody's in isn't on the server, and 404s are rate-limited hard:
      // GET /room/{id} is asked only when the head count says it's open.)
      raw = null;
      setEmpty();
    } else if (health && 'room' in health) {
      raw = health.room;
      if (raw) {
        state.status = 'ok';
        state.info = normalize(raw);
        if (state.info.hostName) local.set(nameKey, state.info.hostName);
      } else setEmpty();
    } else {
      inflight ||= fetchRoom(id).finally(() => (inflight = null));
      raw = await inflight;
      if (raw === undefined) return false;
    }
    changed();
    const now = visible(raw);
    const moved = lastSeen !== '' && now !== lastSeen;
    lastSeen = now;
    return moved;
  };

  // Ask now rather than on the next tick (gate.js holds the clock).
  const refresh = () => window.LCGate?.check();

  document.addEventListener('lc-server', (e) => {
    state.server = !!e.detail?.up;
  });
  // The door knows the room now: ask about it straight away.
  document.addEventListener('lc-door', () => {
    if (state.server && roomId()) refresh();
  });

  const plan = () => state.info?.plan || doorPlan();

  window.LCRoom = {
    kind,
    get isHost() {
      return isHost();
    },
    roomId,
    get status() {
      return state.status;
    },
    get info() {
      return state.info;
    },
    plan,
    // A free or 3-day pass room opens only when its owner does: guests wait.
    hostOnly: () => kind === 'room' && plan() !== 'clubhouse',
    features: () => state.info?.features || { free: FREE, open: OPEN }[plan()] || PAID,
    // "Todd", or '' when nobody has said.
    hostName: () => state.info?.hostName || door()?.ownerName() || local.get(nameKey) || '',
    refresh,
    take,
    // Someone is waiting on the room (host away, full, a knock): the gate
    // asks at its waiting rate (gate/poll.js).
    fast: (on) => {
      if (state.fast === !!on) return;
      state.fast = !!on;
      window.LCGate?.changed();
    },
    waiting: () => state.fast,
    // What a friend should open: this room's address (with its door code, if it has one).
    inviteUrl: () => {
      if (kind === 'open') return `${location.origin}/`;
      const code = door()?.code();
      return `${location.origin}${path}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    },
    doorCode: () => door()?.code() || '',
    // The game page. play.js (auto=1) joins the room, or opens it when it's
    // the first one in and may; the server says who hosts.
    enterUrl: () => {
      if (kind === 'room') return door()?.roomUrl() || null;
      return `/play.html?room=${encodeURIComponent(roomId())}&mode=rollback&game=n64&auto=1`;
    },
  };
})();
