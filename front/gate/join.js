// A guest's way in. First "can you get in?" from GET /room/{id} and the
// device (docs/onboarding-spec.md, guest pre-checks), each its own short
// screen; then the Join screen: who invited you, what's playing, a name, and
// "Join the room". Everything else is set up in the room.
//
//   no room at the link,       the door's notice (gate/door.js): "No room at
//   or closed for now          this link", "<Room> is closed for now"
//   full, paid                 All 4 players are in   → in when someone leaves
//   full, free                 the knock: the server holds this browser at
//                              the door over Socket.IO (join-room → waiting-room),
//                              its ack is {waiting, waiting_id}), tells the host
//                              (knock), and answers knock-declined or lets it in
//                              (room-joined). One nudge {waiting_id} after a "not now".
//   host not here              the Join screen says so; in a free or 3-day pass
//                              room, Join waits and goes in when they arrive
//
// A phone or tablet (touch only) plays with a controller. The Join screen says
// so until it sees one, and never holds anyone at the door: they can connect it
// in the room, or come in to chat and watch.
//
// The copy check matches by content: the host's ROM hash against this
// browser's library (gate/library.js). It never holds anyone at the door: a
// guest without the game (or with another version) is told which file to
// bring and loads it in the room, where everyone is on video to help.
(() => {
  const room = window.LCRoom;
  if (!room || room.isHost) return;

  const NAME_MAX = 24; // the room's name field (play.html #player-name-input)

  const $ = (id) => document.getElementById(id);
  const door = () => window.LCDoor || null;
  const lib = () => window.LCLibrary;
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
  const session = {
    get: (key) => {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        sessionStorage.setItem(key, value);
      } catch {}
    },
  };
  const setText = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };

  // A laptop has a fine pointer; a phone or tablet has only a finger.
  const touchOnly = () => {
    try {
      return matchMedia('(any-pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
    } catch {
      return false;
    }
  };
  // Browsers only report a controller once a button on it is pressed on the page
  // (the gamepadconnected listener below).
  let padSeen = false;
  const hasPad = () => {
    if (!padSeen) {
      try {
        padSeen = [...(navigator.getGamepads?.() || [])].some(Boolean);
      } catch {}
    }
    return padSeen;
  };

  const state = {
    armed: false, // pressed Join while the host is away: in as soon as they arrive
    name: (local.get('kaillera-name') || '').slice(0, NAME_MAX),
    library: null, // [{ hash, name, size, meta }] once read
  };

  // ── Names ───────────────────────────────────────────────────────────────

  const host = () => room.hostName();
  const Host = () => host() || 'The host';
  const hostObj = () => host() || 'the host';
  const hosts = () => (host() ? `${host()}'s` : "the host's");

  // ── The copy check ──────────────────────────────────────────────────────

  const readLibrary = async () => {
    state.library = lib() ? await lib().list() : [];
    changed();
  };

  // { kind: 'unknown' | 'match' | 'version' | 'nofile', entry? }
  const copyCheck = () => {
    const rom = room.info?.rom;
    if (!rom?.hash || !state.library) return { kind: 'unknown' };
    const exact = state.library.find((e) => e.hash === rom.hash);
    if (exact) return { kind: 'match', entry: exact };
    // Hashes of another kind (a browser without SHA-256) can't be compared.
    if (rom.hash[0] !== 'S') return { kind: 'unknown' };
    const near = state.library.find((e) => lib().sameGame(e.meta, rom.meta));
    if (near) return { kind: 'version', entry: near };
    return { kind: 'nofile' };
  };

  // ── The knock (a full free room) ────────────────────────────────────────

  const knock = {
    state: 'idle', // idle | asking (needs a name) | connecting | waiting | declined | final | admitted | error
    nudged: false,
    socket: null,
    waitingId: null,
  };

  const loadSocketIo = () =>
    new Promise((resolve, reject) => {
      if (window.io) return resolve(window.io);
      const s = document.createElement('script');
      s.src = '/static/socket.io.min.js';
      s.onload = () => (window.io ? resolve(window.io) : reject(new Error('no io')));
      s.onerror = () => reject(new Error('socket.io failed to load'));
      document.head.append(s);
    });

  // play.js's identity in this tab, so a guest let in here is the same player there.
  const persistentId = () => {
    let id = session.get('kn-player-id');
    if (!id) {
      id = crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      session.set('kn-player-id', id);
    }
    return id;
  };

  const portKnock = () => typeof door()?.portOwner?.() === 'boolean';
  // Still at the door: keep asking for the answer (gate/poll.js says how often).
  const held = () => ['waiting', 'declined', 'final'].includes(knock.state);
  const knockPoll = window.LCPoll.create({
    check: async () => {
      const before = knock.state;
      await requestKnock('status');
      return { ok: knock.state !== 'error', changed: knock.state !== before, done: !held() };
    },
    cadence: () => (knock.state === 'waiting' ? window.LCPoll.TIMING.knock : window.LCPoll.TIMING.knockDeclined),
  });
  let waitSecret = '';
  const requestKnock = async (op) => {
    const id = room.roomId();
    if (!id) return;
    if (!waitSecret) {
      const key = `lc-knock:${id}`;
      waitSecret = session.get(key) || crypto.randomUUID();
      session.set(key, waitSecret);
    }
    // The next ask waits on this one: give up after 10 s.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const answer = await fetch(`/api/rooms/${encodeURIComponent(id)}/knock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op, secret: waitSecret, name: state.name.trim(), code: room.doorCode() }),
        cache: 'no-store',
        signal: abort.signal,
      });
      const { status } = await answer.json();
      knock.state = status === 'ready' ? 'admitted' : status || 'error';
    } catch {
      knock.state = 'error';
    } finally {
      clearTimeout(timer);
    }
    changed();
  };
  // start and nudge: the first status ask comes one wait later.
  const knockOnce = async (op) => {
    knockPoll.stop();
    await requestKnock(op);
    if (held()) knockPoll.start({ immediate: false });
  };

  const startKnock = async () => {
    if (knock.socket || knock.state === 'connecting') return;
    const name = state.name.trim();
    if (!name) {
      knock.state = 'asking';
      return changed();
    }
    local.set('kaillera-name', name);
    knock.state = 'connecting';
    changed();
    if (portKnock()) return knockOnce('start');
    let io;
    try {
      io = await loadSocketIo();
    } catch {
      knock.state = 'error';
      return changed();
    }
    const socket = io(location.origin, { transports: ['websocket', 'polling'] });
    knock.socket = socket;
    const set = (s) => {
      knock.state = s;
      changed();
    };
    socket.on('reconnect-token', (d) => d?.token && session.set('kn-reconnect-token', d.token));
    socket.on('waiting-room', (d) => {
      if (d?.waiting_id) knock.waitingId = d.waiting_id;
      if (knock.state === 'connecting') set('waiting');
    });
    socket.on('knock-declined', () => set(knock.nudged ? 'final' : 'declined'));
    // Let in without asking again (a spot opened, or the room upgraded).
    socket.on('room-joined', () => set('admitted'));
    socket.on('room-closed', () => set('error'));
    socket.on('connect', () => {
      socket.emit(
        'join-room',
        {
          extra: {
            sessionid: room.roomId(),
            persistentId: persistentId(),
            reconnectToken: session.get('kn-reconnect-token') || '',
            player_name: name,
            spectate: false,
          },
        },
        (err, reply) => {
          // Held at the door: {waiting: true, waiting_id} (and a waiting-room event).
          if (!err && reply?.waiting) {
            if (reply.waiting_id) knock.waitingId = reply.waiting_id;
            if (knock.state === 'connecting') set('waiting');
          } else if (!err) set('admitted');
          else set('error');
        },
      );
    });
  };

  const nudge = () => {
    if (knock.nudged) return;
    if (portKnock()) return knockOnce('nudge');
    if (!knock.socket) return;
    knock.nudged = true;
    knock.socket.emit('nudge', knock.waitingId ? { waiting_id: knock.waitingId } : {});
    knock.state = 'waiting';
    changed();
  };

  // ── Which screen ────────────────────────────────────────────────────────

  // door | closed | wait | full | knock | join
  const phase = () => {
    const d = door();
    if (d?.closed()) return 'closed';
    if (d && (d.blocker() || d.todo() === 'door code')) return 'door';
    if (knock.state === 'admitted') return 'join';
    const info = room.info;
    if (!info) return room.status === 'empty' ? 'join' : 'wait';
    if (info.full) return room.plan() === 'free' ? 'knock' : 'full';
    return 'join';
  };

  const button = (label, onClick, kind = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (kind) b.className = kind;
    b.addEventListener('click', onClick);
    return b;
  };
  const linkButton = (label, href) => {
    const a = document.createElement('a');
    a.className = 'button';
    a.href = href;
    a.textContent = label;
    return a;
  };

  const notice = ({ title, body, more = '', acts = [], key = title, askName = false, note = '' }) => {
    setText($('notice-title'), title);
    setText($('notice-body'), body);
    $('notice-more').hidden = !more;
    setText($('notice-more'), more);
    $('notice-name').hidden = !askName;
    setText($('notice-note'), note);
    const box = $('notice-acts');
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.replaceChildren(...acts.map((make) => make()));
    }
  };

  // Everyone who signs in has a room of their own.
  const startOwn = () => linkButton('Get your own room', '/start');

  const renderNotice = (p) => {
    const max = room.features().max_players || 4;
    if (p === 'closed') {
      const closed = door().closed();
      return notice({ title: closed.title, body: closed.body, acts: [startOwn], key: closed.kind });
    }
    if (p === 'full') {
      return notice({ title: `All ${max} players are in`, body: "We'll let you in if someone leaves." });
    }
    if (p === 'knock') {
      // Knock straight away when we know who's knocking; ask once otherwise.
      if (knock.state === 'idle' && state.name.trim()) queueMicrotask(startKnock);
      else if (knock.state === 'idle') knock.state = 'asking';
      if (knock.state === 'asking') {
        return notice({
          title: 'This room holds 2 players',
          body: `${Host()} can make room for more. Tell them who's knocking.`,
          askName: true,
          acts: [() => button(`Let ${hostObj()} know`, startKnock)],
          key: 'ask',
        });
      }
      if (knock.state === 'declined' || knock.state === 'final') {
        return notice({
          title: host() ? `${host()}'s keeping it to 2 for now` : "The host's keeping it to 2 for now",
          body: "You'll go straight in if a spot opens. Or get your own room. It's free for 2.",
          acts: [
            ...(knock.state === 'declined' ? [() => button(`Nudge ${hostObj()} again`, nudge, 'ghost')] : []),
            startOwn,
          ],
          key: knock.state,
        });
      }
      if (knock.state === 'error') {
        return notice({
          title: 'This room holds 2 players',
          body: `We couldn't reach ${hostObj()} just now. This page keeps checking for a free spot.`,
          acts: [startOwn],
        });
      }
      return notice({
        title: 'This room holds 2 players',
        body: `${Host()} can make room for more. We've let them know${knock.nudged ? ' again' : ''}.`,
        more: "You'll go straight in if a spot opens.",
        key: 'waiting',
      });
    }
  };

  // Free and 3-day pass rooms open only when their owner does, so Join waits
  // here and goes in when they arrive. A Clubhouse room lets you in to wait.
  const hostAway = () => room.hostOnly() && room.status !== 'unknown' && !room.info?.hostPresent;
  const nobodyIn = () => !room.info || (!room.info.hostPresent && !room.info.players);

  const renderJoin = () => {
    setText($('join-title'), host() ? `${host()} invited you` : "You're invited");

    // Host not here yet: said once, near the top.
    const away = hostAway()
      ? state.armed
        ? `${Host()} isn't here yet. We'll let you in when they arrive.`
        : `${Host()} isn't here yet. Join now and we'll let you in when they arrive.`
      : !room.hostOnly() && nobodyIn()
        ? "Nobody's in yet. You'll be the first one there."
        : '';
    $('join-away').hidden = !away;
    setText($('join-away'), away);

    const info = room.info;
    const rom = info?.rom;
    const meta = rom?.meta;
    const title = meta || rom?.known ? lib().release(rom.known, meta).title : '';
    $('join-now').hidden = !title;
    setText($('join-game'), title);
    // The host's version, not their file's name (often something like mk64(1).z64).
    const mb = rom?.size ? `${Math.max(1, Math.round(rom.size / 1048576))} MB` : '';
    const version = meta ? lib().detail(meta) : '';
    setText(
      $('join-using'),
      version ? `${host() ? `${host()}'s` : "The host's"} copy: ${[version, mb].filter(Boolean).join(' · ')}` : '',
    );

    // The one thing to bring: their own copy of this exact game.
    const check = copyCheck();
    let copy = '';
    let tone = '';
    if (info?.streaming && !info.full) {
      // Only the host's computer runs the game; guests play from its video.
      copy = `No game file needed: ${Host()} is streaming the game, and you play from a video of it.`;
      tone = 'ok';
    } else if (check.kind === 'match') {
      copy = 'You have this game on this device.';
      tone = 'ok';
    } else if (check.kind === 'nofile') {
      copy = `Bring your own copy of this game, the same version as ${hosts()}. You'll load it in the room—or just come in to chat and watch.`;
      tone = 'todo';
    } else if (check.kind === 'version') {
      copy = `Your copy is a different version (${lib().detail(check.entry.meta)}). Bring the same one as ${hosts()}. You'll load it in the room.`;
      tone = 'todo';
    } else if (!title) {
      // No game picked yet: still the one thing to bring.
      copy =
        "Everyone plays from their own copy of the game. You'll load yours in the room—or just come in to chat and watch.";
      tone = 'todo';
    }
    $('copy-note').hidden = !copy;
    $('copy-note').dataset.tone = tone;
    setText($('copy-text'), copy);
    $('copy-more').hidden = tone !== 'todo';

    const pad = hasPad();
    $('pad-note').hidden = !touchOnly();
    $('pad-note').dataset.tone = pad ? 'ok' : 'todo';
    setText(
      $('pad-text'),
      pad
        ? 'Your controller is connected.'
        : 'You play with a controller. Pair it in your Bluetooth settings, then press any button on it. You can join now and connect it in the room.',
    );
    $('pad-more').hidden = pad;

    if ($('your-name').value !== state.name && document.activeElement !== $('your-name'))
      $('your-name').value = state.name;

    const free = room.plan() === 'free' && room.kind === 'room';
    $('free-note').hidden = !free;
    // What's left of the host's allowance today when the server says, else the plan's minutes.
    const rawLeft = room.info?.clock?.remaining_s;
    const left = rawLeft == null ? NaN : Number(rawLeft);
    const n = Number.isFinite(left) ? Math.max(0, Math.round(left / 60)) : (room.features().clock_minutes ?? 60);
    setText(
      $('free-note'),
      n === 0
        ? "Today's free play time is used up for this room. You can still come in to chat."
        : `Free room: ${n === 1 ? '1 minute' : `${n} minutes`} of play. The clock only runs while you're both in a game.`,
    );
  };

  let focusedName = false;
  const render = () => {
    const p = phase();
    const isNotice = ['closed', 'full', 'knock'].includes(p);
    $('notice').hidden = !isNotice;
    $('join').hidden = p !== 'join';
    if (p !== 'join') $('free-note').hidden = true;
    room.fast(['full', 'knock'].includes(p) || (p === 'join' && hostAway()));
    if (isNotice) renderNotice(p);
    if (p === 'join') {
      renderJoin();
      if (!focusedName) {
        focusedName = true;
        const input = $('your-name');
        if (!touchOnly() && !input.value.trim() && document.activeElement === document.body) input.focus();
      }
    }
  };

  window.LCLane = {
    lane: 'guest',
    screen: () => {
      const p = phase();
      return p === 'join' ? 'join' : p === 'door' ? 'door' : p === 'wait' ? 'wait' : 'notice';
    },
    render,
    label: () => (state.armed && hostAway() ? `Waiting for ${hostObj()}…` : 'Join the room'),
    holding: () => state.armed && hostAway(),
    todo: () => (state.name.trim() ? [] : ['your name']),
    todoNote: () => (state.name.trim() ? '' : 'Type your name to join.'),
    enter: (go) => {
      local.set('kaillera-name', state.name.trim());
      if (hostAway()) {
        state.armed = true;
        return changed();
      }
      knock.socket?.disconnect();
      go(room.enterUrl());
    },
  };

  const changed = () => window.LCGate?.render();

  window.addEventListener('gamepadconnected', () => {
    padSeen = true;
    changed();
  });
  window.addEventListener('gamepaddisconnected', () => {
    padSeen = false;
    changed();
  });

  // The host arrived (or a spot opened) while this guest was waiting to go in.
  document.addEventListener('lc-room', () => {
    if (window.LCLane?.lane !== 'guest') return; // it was the owner after all (gate/host.js)
    if (!state.armed || hostAway() || phase() !== 'join') return;
    window.LCGate?.render();
    const button = $('enter');
    if (button.disabled) state.armed = false;
    else button.click();
  });

  document.addEventListener('DOMContentLoaded', () => {
    const nameInput = $('your-name');
    nameInput.value = state.name;
    const onName = (e) => {
      state.name = e.target.value.slice(0, NAME_MAX);
      if (e.target !== nameInput) nameInput.value = state.name;
      if (e.target !== $('knock-name')) $('knock-name').value = state.name;
      changed();
    };
    nameInput.addEventListener('input', onName);
    nameInput.addEventListener('change', () => local.set('kaillera-name', state.name.trim()));
    // Enter in the name field joins.
    $('join').addEventListener('submit', (e) => {
      e.preventDefault();
      $('enter').click();
    });
    $('knock-name').value = state.name;
    $('knock-name').addEventListener('input', onName);
    $('knock-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') startKnock();
    });

    readLibrary();
  });
})();
