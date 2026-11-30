/**
 * play.js — Play Page Controller
 *
 * The main orchestrator for the game page. Owns the Socket.IO connection,
 * pre-game overlay, in-game toolbar, and all UI outside the emulator canvas.
 * Delegates actual netplay logic to LockstepEngine or StreamingEngine.
 *
 * ── Page Lifecycle ──────────────────────────────────────────────────────
 *
 *   1. Parse URL params (?room=, &host=1, &name=, &mode=)
 *   2. Connect Socket.IO → on connect, open-room (host) or join-room (guest)
 *   3. Show pre-game overlay: player list, mode select, ROM drop zone
 *   4. Host clicks "Start Game" → server broadcasts game-started
 *   5. onGameStarted(): boot EmulatorJS, create engine (rollback or streaming)
 *   6. Engine runs the game; play.js updates toolbar, info overlay, toasts
 *   7. Host clicks "End Game" → server broadcasts game-ended
 *   8. onGameEnded(): hibernate emulator (keep WASM alive), return to overlay
 *   9. Next game: wake emulator, create new engine — no page reload needed
 *
 * ── Emulator Lifecycle ──────────────────────────────────────────────────
 *
 *   The WASM module is kept alive between same-ROM games via
 *   hibernateEmulator() / wakeEmulator(). Emscripten's main loop corrupts on
 *   repeated EmulatorJS destroy/recreate cycles, so we pause and hide the
 *   emulator for same-ROM restarts and mode switches. When the ROM hash
 *   changes, the old instance is destroyed before booting the new ROM.
 *
 * ── Major Sections ──────────────────────────────────────────────────────
 *
 *   State & URL params .............. ~line 63
 *   Socket.IO connection ............ ~line 228
 *   Users updated handler ........... ~line 687
 *   Game lifecycle (start/end) ...... ~line 831
 *   ROM sharing UI + consent ........ ~line 972
 *   Pre-game ROM preloading ......... ~line 1284
 *   ROM transfer (host sending) ..... ~line 1422
 *   ROM transfer (guest receiving) .. ~line 1577
 *   ZIP extraction .................. ~line 2221
 *   ROM IDB cache ................... ~line 2292
 *   Late-join ROM prompt ............ ~line 2797
 *   UI: Overlay ..................... ~line 2875
 *   UI: Toolbar ..................... ~line 3070
 *   UI: Info overlay ................ ~line 3120
 *   UI: Toasts / errors / share ..... ~line 3207
 *   Gamepad detection + remap wizard  ~line 3417
 *   Delay preference ................ ~line 3928
 *   Init ............................ ~line 3973
 *
 * ── Cross-Module Communication ──────────────────────────────────────────
 *
 *   Reads:  KNState.peers, KNState.frameNum (from engines, for info overlay)
 *   Writes: KNState.remapActive, KNState.delayAutoValue, KNState.romHash
 *   Exposes: window.play_notifyPeerStatus, window.play_notifyDesync,
 *            window.play_notifyResync (engine → play.js callbacks for toasts)
 *   Creates: window.NetplayRollback.init() or window.NetplayStreaming.init()
 */
(function () {
  'use strict';

  const { safeGet: _safeGet, safeSet: _safeSet, safeRemove: _safeRemove } = KNState;

  // No fullscreen. The players' faces (faces.js) float over the game from
  // outside the emulator's element, so fullscreening that element would hide
  // them; and the game already fills the window. EmulatorJS's button goes, and
  // its fullscreen call on #game does nothing.
  window.EJS_Buttons = { ...window.EJS_Buttons, fullscreen: false };
  const blockFullscreen = () => {
    const el = document.getElementById('game');
    if (!el) return;
    for (const name of [
      'requestFullscreen',
      'webkitRequestFullscreen',
      'webkitRequestFullScreen',
      'mozRequestFullScreen',
    ]) {
      try {
        Object.defineProperty(el, name, { value: () => Promise.resolve(), configurable: true, writable: true });
      } catch (_) {}
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', blockFullscreen);
  else blockFullscreen();

  // ── State ──────────────────────────────────────────────────────────────

  let socket = null;
  let roomCode = null;
  let playerName = null;
  let isHost = false;
  let isSpectator = false;
  let mode = 'rollback';
  let mySlot = null;
  let coreFatal = false;

  // A room with a fixed address (?auto=1): someone's permanent room
  // (docs/rooms-spec.md; its link is /r/<code> or a Clubhouse room's /<slug>),
  // or the friends' one open room at /. Nobody picks host: the room's owner
  // (holding its host pass) opens it, and so may anyone in a Clubhouse room;
  // everyone else joins it (the fifth becomes a spectator), and the server's
  // users-updated decides who hosts from then on. See onConnect.
  const ROOM_TITLE = 'Long Couch';
  let _autoRoom = false;
  let _portOwnerHint = false;
  let _autoAdmitting = false; // until the first open-room/join-room succeeds
  let _autoHops = 0; // open-room <-> join-room retries while admitting
  let _doorFromUrl = ''; // only when the door page couldn't store the code (door=)
  // A permanent room's id: 'rm' + its 8-character code, whose link is /r/<first4>-<last4>.
  const ownRoomPath = () =>
    /^rm[a-z0-9]{8}$/.test(roomCode || '') ? `/r/${roomCode.slice(2, 6)}-${roomCode.slice(6)}` : null;
  // What the door page (front/gate/door.js) or home remembered about this
  // room: {name, path} (a Clubhouse room's own /<slug>, or /r/<code>).
  const roomMemo = () => {
    try {
      const memo = JSON.parse(_safeGet('localStorage', `lc-room:${roomCode}`) || 'null');
      return memo && typeof memo === 'object' ? memo : {};
    } catch {
      return {};
    }
  };
  // The room's front door: its own link, or / for the friends' open room.
  // Once the server has said (room_sign, lc-plan.js), a Clubhouse room's
  // /<slug> while it's in use and /r/<code> otherwise, whichever address
  // this browser opened it by; until then, the one it remembered.
  const roomHome = () => {
    const said = window.LCPlan?.roomSign?.();
    if (said !== undefined && ownRoomPath()) return said?.link || ownRoomPath();
    const path = roomMemo().path;
    if (typeof path === 'string' && /^\/[a-z0-9/-]+$/.test(path)) return path;
    return ownRoomPath() || '/';
  };
  const roomDoor = () => (_safeGet('localStorage', `lc-door-code:${roomCode}`) || _doorFromUrl || '').slice(0, 16);
  const doorExtra = () => (roomDoor() ? { door: roomDoor() } : {});
  const hostPass = () => _safeGet('localStorage', `lc-host:${roomCode}`);
  const hostExtra = () => {
    const token = hostPass();
    return token ? { host_token: token } : {};
  };
  // Signed in (lc-account.js keeps 'lc-account'), this browser's identity goes
  // to the room once we're in, and the server puts the account's photo on our
  // seat. Signed out, an empty one takes it off (a reconnect keeps the seat's
  // photo): a shared computer shows nobody's face.
  const sendAccount = () => {
    if (!socket?.connected) return;
    const me = _safeGet('localStorage', 'lc-account') === '1' ? window.KNClipUpload?.identity?.() : null;
    socket.emit('account', me ? { id: me.id, key: me.key } : {});
  };
  const roomTitle = () => {
    const name = roomMemo().name;
    return typeof name === 'string' && name.trim() ? name.trim() : ROOM_TITLE;
  };
  // The server's answers when a room's door stays shut (docs/rooms-spec.md):
  // said as they are, never as "Failed to join".
  const DOOR_REFUSALS = [
    /closed for now/i,
    /^Door code needed/,
    /^Wrong door code/,
    /^Too many wrong codes/,
    /^Couldn't check the (room|door)/,
    /^Room link needed/,
  ];
  const doorRefusal = (err) => typeof err === 'string' && DOOR_REFUSALS.some((re) => re.test(err));
  // Only the room's owner may open a free or 3-day pass room.
  const HOST_ONLY = new Set(['Host token required', 'Only the host can open this room']);
  // Signed in: what the front page itself checks before it paints
  // (front/home/account-flag.js), or this room's host pass (lc-enter.js keeps
  // it only for a signed-in owner).
  const signedIn = () =>
    _safeGet('localStorage', 'lc-account') === '1' ||
    /(?:^|;\s*)__client_uat=(?!0(?:;|$))\d+/.test(document.cookie) ||
    !!(ownRoomPath() && hostPass());
  // The room's door, back from the room (?left=1): its Rejoin button, never
  // straight back in. A Clubhouse room's /<slug> once the server has said,
  // else /r/<code>. Rooms without a door of their own go to the front page.
  const doorUrl = () => (_autoRoom || ownRoomPath() ? `${roomHome()}?left=1` : '/');
  // Home, back from a room. ?left=1 so home never takes them straight back in.
  const HOME_URL = '/?left=1';
  // Leaving: signed in, home (their dashboard); a guest, the room's door.
  const exitUrl = () => (signedIn() ? HOME_URL : doorUrl());

  // Coerce legacy/unknown mode strings to the canonical set. Used at every
  // mode-intake boundary (URL, dropdown, users-updated, game-started, REST,
  // data-message). The compat alias for the pre-rename "lockstep" value
  // becomes "rollback" so cached share links and pre-deploy clients keep
  // working. Removable once cached tabs churn out post-deploy.
  const normalizeMode = (raw) => {
    if (raw === 'lockstep') return 'rollback';
    if (raw === 'rollback' || raw === 'streaming') return raw;
    return 'rollback';
  };

  // The rooms' Stream the game switch shows what #mode-select says.
  const syncStreamingSwitch = () => {
    const box = document.getElementById('opt-streaming');
    if (box) box.checked = normalizeMode(document.getElementById('mode-select')?.value || mode) === 'streaming';
  };

  // A guest in a room the host streams: the host's computer runs the only
  // copy of the game (netplay-streaming.js), so this page needs no game file.
  const roomStreaming = () => normalizeMode(document.getElementById('mode-select')?.value || mode) === 'streaming';
  const streamedGuest = () => !isHost && !isSpectator && roomStreaming();

  // Load the game gives way to "No game file needed" for a streamed guest
  // (lobby.css body.kn-streamed-guest), naming who runs the game.
  const renderStreamedGuest = () => {
    const on = streamedGuest();
    document.body.classList.toggle('kn-streamed-guest', on);
    if (!on) return;
    const owner = lastUsersData?.owner ?? null;
    const host = Object.values(lastUsersData?.players || {}).find((p) => owner && p.socketId === owner);
    const text = `${host?.playerName || 'The host'} is running the game and streaming it to you.`;
    const el = document.getElementById('stream-guest-text');
    if (el && el.textContent !== text) el.textContent = text;
  };

  const emulatorMissing = () => {
    const missing = [];
    if (typeof WebAssembly === 'undefined') missing.push('WebAssembly');
    if (!self.crossOriginIsolated) missing.push('crossOriginIsolated');
    return missing;
  };

  let _unsupportedReleasePending = false;
  let _unsupportedReleaseFailed = false;
  const releaseUnsupportedPlayer = (message) => {
    const missing = emulatorMissing();
    if (!missing.length) return false;
    if (!_unsupportedReleasePending && !_unsupportedReleaseFailed && socket?.connected) {
      _unsupportedReleasePending = true;
      socket.emit('release-slot', {}, (err) => {
        if (err) {
          _unsupportedReleasePending = false;
          _unsupportedReleaseFailed = true;
          socket.emit('leave-room', {});
          socket.disconnect();
          showUnsupportedBrowser(missing);
          return;
        }
        showToast(message);
      });
    }
    return true;
  };
  let lastUsersData = null;
  let engine = null;
  let gameRunning = false;
  // Every change goes through here so site analytics (lc-stats.js) can keep
  // session replay off while a game runs.
  // The room's sounds (web/src/sounds.ts): the door, cameras, a controller,
  // the game starting. This page says what happened; it decides what's heard.
  const _sounds = window.KNCore?.sounds ?? null;
  const setGameRunning = (on) => {
    gameRunning = on;
    window.LCStats?.inGame(on);
    if (on) _sounds?.gameStarted();
    else _sounds?.gameEnded();
  };
  let _endGameInFlight = false;
  let _lastHandledGameEndMatchId = null;
  let _gameResyncEnabled = true;
  let _roomBotMatch = null;
  // A CouchBot challenge from the link that brought the host here (/couchbot →
  // /start → the room: ?couchbot=hard&couchbot_game=goldeneye). `level` is a
  // level or 'all' (Medium, Hard and Unfair); `game` is null when the link named
  // none. `seated` once it's been seated (or couldn't be): it happens once.
  let _couchBotChallenge = null;
  // Couch play: the seats this match's host drives from this screen, each on its
  // own controller (KNCore.couchSeats pairs them; the rollback engine writes them).
  let _matchCouchSlots = [];
  let previousPlayers = {};
  let previousSpectators = {};
  let _lateJoin = false;

  // Page lifecycle state machine from the TypeScript core (web/src/session.ts).
  // Stage 1: it only observes. This page still decides from gameRunning, and
  // _sessionSocketUp reports any disagreement between the two.
  const _session = window.KNCore?.createSession(({ type, ...meta }) => KNEvent(type, '', meta)) ?? null;
  let _sessionLateJoinPoll = null;
  const _sessionStopLateJoinPoll = () => {
    if (_sessionLateJoinPoll) clearInterval(_sessionLateJoinPoll);
    _sessionLateJoinPoll = null;
  };
  // A late join is done once the emulator is advancing frames.
  const _sessionWatchLateJoin = () => {
    if (!_session || _sessionLateJoinPoll) return;
    _sessionLateJoinPoll = setInterval(() => {
      if (!(KNState.frameNum > 0)) return;
      _sessionStopLateJoinPoll();
      _session.send({ type: 'lateJoinSynced' });
    }, 1000);
  };
  let _romBlob = null; // raw ROM Blob for re-creating blob URLs
  let _romBlobUrl = null;
  let _romSource = null;
  let _romHash = null; // SHA-256 hex of loaded ROM
  let _romName = null; // display name for the loaded ROM
  let _romMeta = null; // what the loaded ROM's header says it is (KNShared.romMeta)
  let _romSize = null; // byte size for the loaded ROM
  let _gameId = null; // derived from ROM hash via known_roms table
  let _hostRomHash = null; // host's ROM hash for late-join verification
  let _hostRomName = null; // host's current ROM display name
  let _hostRomMeta = null; // the host ROM's header: the game the room is playing
  let _hostRomSize = null; // host's current ROM byte size
  let _hostRomIdentityResolved = false; // true once join-room/REST has reported host ROM (or confirmed there is none)
  let _pendingRomAutoload = null; // {lastHash, savedRom, drop, statusEl} — guest autoload deferred until host ROM is known
  let _pendingRomAutoloadTimer = null;
  let _hibernated = false; // true when emulator is hibernated between games
  let _hibernatedRomHash = null; // ROM hash at time of hibernate (detect ROM changes)
  let _emulatorBootInFlight = false; // true while ejs-loader is creating a fresh instance
  let _pendingLateJoin = false; // waiting for ROM before late-join init
  // Server-injected feature flag — false when ROM_SHARING_ENABLED=false in env.
  const _ROM_SHARING_FEATURE = window.KN_CONFIG?.romSharingEnabled !== false;

  let _knownRoms = {}; // populated from /api/rom-hashes on load
  let _controlsCheck = null; // the lobby's controls check (setupInputCheck)
  let _controlsSaid = ''; // what the room last heard from it: 'type|checked'
  let _controlsState = null; // the check's last state (KNKeys.mountCheck onChange)
  let renderRomLibrary = () => {}; // replaced with full impl after IDB functions

  const _gameIdHintFromUrl = () => {
    const hint = new URLSearchParams(window.location.search).get('game');
    return /^[a-z0-9-]{1,32}$/.test(hint || '') ? hint : null;
  };

  const _gameIdFromHash = (hash) => {
    if (hash && _knownRoms[hash]?.game_id) return _knownRoms[hash].game_id;
    const hint = _gameIdHintFromUrl();
    if (hint) return hint;
    return 'ssb64'; // default fallback
  };

  // ROM drop-zone status line. Every "Loaded: …" update goes through
  // _setRomStatus so a ROM missing from the known_roms table is flagged no
  // matter how it was loaded (drop, library, host transfer). Only SHA-256
  // hashes can be checked (the FNV fallback on insecure origins never
  // matches), and nothing is flagged until the table has loaded.
  let _romStatusText = '';

  const _isUnsupportedRom = () =>
    !!_romHash && _romHash[0] === 'S' && Object.keys(_knownRoms).length > 0 && !_knownRoms[_romHash];

  const _renderRomStatus = () => {
    const statusEl = document.getElementById('rom-status');
    const unsupported = _isUnsupportedRom();
    if (statusEl) {
      // Any game is welcome; ones outside known_roms just haven't been tried over netplay.
      statusEl.textContent = unsupported ? `${_romStatusText} \u2014 not tested over netplay yet` : _romStatusText;
      statusEl.classList.toggle('rom-unsupported', unsupported);
    }
    renderNowPlaying();
  };

  const _setRomStatus = (text) => {
    _romStatusText = text;
    _renderRomStatus();
  };

  // Wrong-ROM banner (W4 variant) \u2014 persistent, names both games, stays
  // until the guest drops a matching ROM or picks another one.
  // Why a ROM isn't the room's, from both headers: another game, another
  // region, another revision, or the same release dumped differently.
  const romMismatchReason = (mine, theirs) => {
    if (!mine || !theirs) return '';
    const region = (m) => window.KNShared?.romDetail?.({ region: m.region }) || 'another';
    if (mine.code && theirs.code && mine.code.slice(0, 3) !== theirs.code.slice(0, 3)) {
      return `You loaded ${mine.name}, a different game.`;
    }
    if (mine.region !== theirs.region) return `Yours is the ${region(mine)} release; the room needs ${region(theirs)}.`;
    if (mine.version !== theirs.version) return `Yours is v1.${mine.version}; the room needs v1.${theirs.version}.`;
    return 'Same game and version, but the files differ (another dump, or a patched copy).';
  };

  const showRomMismatch = (droppedName, droppedMeta = null) => {
    const el = document.getElementById('rom-mismatch');
    const text = document.getElementById('rom-mismatch-text');
    if (!el || !text) return;
    const hostName = hostRomDisplayName() || 'a different game';
    const reason = romMismatchReason(droppedMeta, _hostRomMeta);
    text.textContent = reason
      ? `That ROM doesn't match the room's. ${reason}`
      : `Your ROM doesn't match. Host is playing ${hostName}; you dropped ${droppedName || 'a different ROM'}.`;
    el.hidden = false;
  };

  const hideRomMismatch = () => {
    const el = document.getElementById('rom-mismatch');
    if (el) el.hidden = true;
  };

  let _romSharingEnabled = false; // room-level: host has sharing toggled on
  let _romSharingDecision = null; // 'accepted', 'declined', or null (page-lifetime)
  let _romTransferState = 'idle'; // 'idle' | 'receiving' | 'paused' | 'resuming' | 'complete'
  let _romTransferStallTimer = null; // setTimeout ID — resets on each chunk
  let _romTransferResumeTimer = null; // setTimeout ID — 15s resume timeout
  let _romTransferRetries = 0; // auto-retry count, capped at 3
  let _romTransferChunks = [];
  let _romTransferHeader = null;
  let _romTransferDC = null; // active rom-transfer DataChannel (receiver side)
  let _romTransferDCs = {}; // active rom-transfer DataChannels (sender side, keyed by sid)
  let _romAcceptPollInterval = null; // polling interval for mid-game accept signaling
  const ROM_MAX_SIZE = 128 * 1024 * 1024; // 128MB
  const _GFX_RECOVERY_PROFILES = ['texrect', 'texrect-unopt', 'webgl1', 'angrylion'];
  let _gfxRecoveryAttempt = 0;
  let _runtimeGfxProfile = null;

  // ── Breadcrumb Trail ────────────────────────────────────────────────
  // Ring buffer of pre-game events — auto-flushed via debug-logs on error.
  const _CRUMB_MAX = 50;
  const _breadcrumbs = [];
  const crumb = (event, detail) => {
    const entry = { t: Date.now(), e: event };
    if (detail !== undefined) entry.d = detail;
    _breadcrumbs.push(entry);
    if (_breadcrumbs.length > _CRUMB_MAX) _breadcrumbs.shift();
  };
  const flushBreadcrumbs = (reason) => {
    if (!socket?.connected || _breadcrumbs.length === 0) return;
    socket.emit('debug-logs', {
      info: { type: 'breadcrumbs', reason, slot: mySlot ?? '?', player: playerName },
      logs: _breadcrumbs.map((c) => `${c.t} [${c.e}]${c.d ? ' ' + JSON.stringify(c.d) : ''}`),
    });
  };
  // An iPad asking for desktop sites says it's a Mac; its touch screen gives it away.
  const _isAppleTouch =
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent));
  const ROM_EXTENSIONS = ['.z64', '.n64', '.v64', '.zip'];
  const _isMobile =
    /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 0 && /Macintosh/i.test(navigator.userAgent)) ||
    navigator.userAgentData?.mobile;

  // Pre-unlock AudioContext within a gesture callstack.
  // Browsers block AudioContext.resume() outside user gestures — desktop
  // included (Chrome autoplay policy). iOS is stricter (~1s window).
  // Must be called from a click/tap handler (Start Game, Accept ROM, ROM drop).
  const _preloadAudioCtx = () => {
    if (mode === 'rollback') window.KNCore?.bootAudio?.prepare();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || (window._kn_preloadedAudioCtx && window._kn_preloadedAudioCtx.state !== 'closed')) return;
    try {
      window._kn_preloadedAudioCtx = new AC({ sampleRate: 44100 });
    } catch (_) {
      window._kn_preloadedAudioCtx = new AC();
    }
    window._kn_preloadedAudioCtx.resume().catch((e) => {
      console.warn(`[kn] preload AudioContext resume: ${e.name}: ${e.message}`);
    });
    const dest = window._kn_preloadedAudioCtx.createMediaStreamDestination();
    const el = document.createElement('audio');
    el.srcObject = dest.stream;
    el.play().catch(() => {});
    window._kn_gestureAudioEl = el;
    window._kn_gestureAudioDest = dest;
    const gain = window._kn_preloadedAudioCtx.createGain();
    gain.gain.value = 0;
    const osc = window._kn_preloadedAudioCtx.createOscillator();
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    window._kn_keepAliveOsc = osc;
  };

  // Any tap in the lobby carries the same permission, so a guest whose ROM was
  // already saved (nothing to tap but Ready, or nothing at all) starts the game
  // without the "tap to start" card. netplay-rollback.js still shows the card
  // when this audio isn't running by then (the iPad was put away, a call took
  // the audio). Only in the lobby: in a game the card handles it.
  const _unlockAudioOnLobbyTap = () => {
    if (gameRunning || isSpectator || mode !== 'rollback') return;
    const pre = window._kn_preloadedAudioCtx;
    if (pre?.state === 'running' && window.KNCore?.bootAudio?.ready()) return;
    if (pre && pre.state !== 'closed' && pre.state !== 'running') pre.resume().catch(() => {});
    _preloadAudioCtx();
  };
  for (const type of ['click', 'touchend', 'keydown']) {
    document.addEventListener(type, _unlockAudioOnLobbyTap, { capture: true, passive: true });
  }

  const applyRuntimeGfxProfile = (profile) => {
    if (!_GFX_RECOVERY_PROFILES.includes(profile) && profile !== 'unpack1' && profile !== 'lowres') return false;
    window.EJS_defaultOptions = window.EJS_defaultOptions || {};
    if (profile === 'texrect') {
      Object.assign(window.EJS_defaultOptions, {
        'mupen64plus-EnableNativeResTexrects': 'Optimized',
        'mupen64plus-EnableTexCoordBounds': 'True',
        'mupen64plus-CorrectTexrectCoords': 'Force',
      });
    } else if (profile === 'texrect-unopt') {
      Object.assign(window.EJS_defaultOptions, {
        'mupen64plus-EnableNativeResTexrects': 'Unoptimized',
        'mupen64plus-EnableTexCoordBounds': 'True',
        'mupen64plus-CorrectTexrectCoords': 'Force',
        'mupen64plus-BackgroundMode': 'Stripped',
      });
    } else if (profile === 'webgl1') {
      window.EJS_forceLegacyCores = true;
      window.EJS_defaultOptions.webgl2Enabled = 'disabled';
    } else if (profile === 'angrylion') {
      window.EJS_defaultOptions['mupen64plus-rdp-plugin'] = 'angrylion';
    } else if (profile === 'lowres') {
      window.EJS_defaultOptions['mupen64plus-43screensize'] = '320x240';
    } else if (profile === 'unpack1') {
      window.__knInstallUnpackAlignmentShim?.();
    }
    _runtimeGfxProfile = profile;
    window.__knRuntimeGfxProfile = profile;
    console.log('[play] applied graphics profile:', profile);
    return true;
  };

  const initialRuntimeGfxProfile =
    new URLSearchParams(window.location.search).get('kngfx') || _safeGet('sessionStorage', 'kn-gfx-recovery-profile');
  if (initialRuntimeGfxProfile) applyRuntimeGfxProfile(initialRuntimeGfxProfile);

  const recoverSolidCanvas = ({ reason = 'solid-pale-canvas', health = null } = {}) => {
    while (_gfxRecoveryAttempt < _GFX_RECOVERY_PROFILES.length) {
      const profile = _GFX_RECOVERY_PROFILES[_gfxRecoveryAttempt++];
      if (profile === _runtimeGfxProfile) continue;
      applyRuntimeGfxProfile(profile);
      _safeSet('sessionStorage', 'kn-gfx-recovery-profile', profile);
      crumb('gfx-recovery', {
        reason,
        profile,
        attempt: _gfxRecoveryAttempt,
        health: health
          ? {
              brightness: health.brightness,
              stdev: health.stdev,
              range: health.range,
              paleRatio: health.paleRatio,
              yellowGreenRatio: health.yellowGreenRatio,
            }
          : null,
      });
      KNEvent('compat', 'Renderer returned a solid pale/yellow frame; retrying with safer graphics profile', {
        reason,
        profile,
        attempt: _gfxRecoveryAttempt,
        health,
      });
      showToast(`Renderer retry: ${profile}`);
      engine?.flushSyncLog?.();
      destroyEmulator();
      _hibernated = false;
      _hibernatedRomHash = null;
      return { profile, attempt: _gfxRecoveryAttempt };
    }
    KNEvent('compat', 'Renderer recovery exhausted all graphics profiles', { reason, health });
    return false;
  };

  window.KNRecoverSolidCanvas = recoverSolidCanvas;

  const ROM_CHUNK_SIZE = 64 * 1024; // 64KB — same for all platforms
  const ROM_BUFFER_THRESHOLD = 1024 * 1024; // 1MB — DC handles this fine on mobile
  let _romTransferBytesReceived = 0;
  let _romTransferLastChunkAt = 0;
  let _funnelRomLoadedSent = false; // P0-1 funnel: fire rom_loaded once per session
  let _preGamePC = null; // guest: pre-game RTCPeerConnection for ROM preload
  let _preGamePCs = {}; // host: pre-game RTCPeerConnections (sid → pc)
  let _romSignalHandler = null; // pre-game rom-signal Socket.IO listener
  let _currentInputType = _isMobile ? 'gamepad' : 'keyboard';
  let _autoSpectated = false; // true if we auto-joined as spectator due to full room
  // HMAC token for sync-log/cache-state uploads. Scoped per-room so a token
  // cached from room A is never replayed against room B (the server checks
  // the token's "room" claim against the request's room param and returns
  // 403 on mismatch). Initialize from cache so KNEvent works before the
  // socket-issued upload-token event arrives.
  const _urlRoomCode = new URLSearchParams(window.location.search).get('room') || '';
  const _uploadTokenKey = _urlRoomCode ? `kn-upload-token:${_urlRoomCode}` : '';
  let _uploadToken = (_uploadTokenKey && _safeGet('localStorage', _uploadTokenKey)) || '';
  KNState.uploadToken = _uploadToken;

  // "I'm using my own copy of this game": every player says so once per room,
  // in the Get ready step (sessionStorage, so a refresh or a reconnect doesn't
  // ask again). Until it's ticked this player doesn't count as having the
  // game: rom-ready waits (notifyRomReady), and so does a late join
  // (dismissLateJoinPrompt). Spectators don't need it.
  const _ownCopyKey = `kn-own-copy:${_urlRoomCode}`;
  let _ownCopy = _safeGet('sessionStorage', _ownCopyKey) === '1';
  const ownCopyMissing = () => !_ownCopy && !isSpectator;
  // The file being hashed and checked right now (loadRomData): a tick can't
  // count it as ready until that's done. Bumped per file, so a slow check of
  // an earlier file can't clear it.
  let _romCheckSeq = 0;
  let _romChecking = false;

  const _persistentId =
    _safeGet('sessionStorage', 'kn-player-id') ||
    (crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
  _safeSet('sessionStorage', 'kn-player-id', _persistentId);
  let _reconnectToken = _safeGet('sessionStorage', 'kn-reconnect-token') || '';

  const _escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => _escapeMap[c]);

  const formatRomSize = (bytes) => {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  };

  const hostRomIdentityKey = (hash, name, size) => {
    if (hash) return `h:${hash}:${size ?? ''}`;
    if (name || size !== null) return `n:${name || ''}:${size ?? ''}`;
    return '';
  };

  const hostRomFromData = (data) => {
    const hostRom = data?.hostRom || {};
    const size = data?.romSize ?? data?.rom_size ?? hostRom.size ?? null;
    return {
      hash: data?.romHash ?? data?.rom_hash ?? hostRom.hash ?? null,
      name: data?.romName ?? data?.rom_name ?? hostRom.name ?? null,
      size: size === null || size === undefined ? null : Number(size),
      gameId: data?.gameId ?? data?.game_id ?? hostRom.gameId ?? hostRom.game_id ?? null,
      meta: data?.romMeta ?? data?.rom_meta ?? hostRom.meta ?? null,
    };
  };

  const hostRomDisplayName = () => {
    if (_hostRomHash && _knownRoms[_hostRomHash]?.game) return _knownRoms[_hostRomHash].game;
    if (_hostRomMeta?.name) return _hostRomMeta.name;
    if (_hostRomName) return _hostRomName;
    if (_hostRomHash) return `Unknown ROM (${_hostRomHash.substring(1, 9)})`;
    return '';
  };

  let _gameTitle = ''; // what "We're playing" calls the game (renderNowPlaying)

  // We're playing (every room): the host's game, named from the known-games
  // table or the ROM's own header, the exact file everyone needs (the release's
  // usual file name when the game is known, else the host's own file name), and
  // where this player stands with it.
  const renderNowPlaying = () => {
    const meta = isHost ? _romMeta : _hostRomMeta;
    const hash = isHost ? _romHash : _hostRomHash;
    const known = (hash && _knownRoms[hash]) || null;
    const fileName = isHost ? _romName : _hostRomName;
    const title = known?.game || meta?.name || fileName || '';
    // The face tiles start where this game's split screen puts each player.
    window.KNFaces?.setGame({ key: hash || '', name: meta?.name || title });
    const el = document.getElementById('now-playing');
    if (!el) return;
    // Said only while you still need the file: once you have it, the title and a check say enough.
    let status = '';
    let tone = '';
    if (!title) {
      status = isHost ? 'Load your game file to pick what we play.' : 'Waiting for the host to pick a game.';
      tone = isHost ? 'todo' : '';
    } else if (isHost) tone = 'ok';
    else if (isSpectator) status = '';
    else if (localRomLoaded() && !hostRomMismatch()) tone = 'ok';
    else if (localRomLoaded()) {
      status = 'Your file is a different version. You need this exact file.';
      tone = 'warn';
    } else {
      status = 'Load your copy below. It has to be this exact file.';
      tone = 'todo';
    }
    el.hidden = false;
    el.dataset.tone = tone;
    el.dataset.empty = title ? '' : '1';
    const set = (sel, text) => {
      const node = el.querySelector(sel);
      if (node && node.textContent !== text) node.textContent = text;
    };
    _gameTitle = title;
    set('.now-playing-title', title || 'Nothing yet');
    set('.now-playing-detail', title ? window.KNShared?.romDetail?.(meta) || '' : '');
    set('.now-playing-status', status);
    const exact = (title && (known?.file || fileName)) || '';
    const fileRow = el.querySelector('.game-file');
    if (fileRow) fileRow.hidden = !exact;
    set('.game-file-name', exact);
    set('.game-file-size', exact ? formatRomSize(isHost ? _romSize : _hostRomSize) : '');
    // A guest's drop zone names the file to drop; once the game is set, the
    // same-game note is only noise for them. A host with CouchBots waiting
    // (or on their way, from a challenge link) is told which copy they play.
    const guestTarget = !isHost && !isSpectator && exact ? exact : '';
    const botTarget =
      isHost &&
      !localRomLoaded() &&
      ((_couchBotChallenge && !_couchBotChallenge.seated) || lastUsersData?.botSeats?.length)
        ? couchBotGameFiles()
        : '';
    const dropTitle = document.querySelector('#rom-drop .rom-drop-title');
    if (dropTitle) {
      const text = guestTarget
        ? `Drop ${guestTarget} here`
        : botTarget
          ? `Drop your copy of ${botTarget} here`
          : 'Drop your game file here';
      if (dropTitle.textContent !== text) dropTitle.textContent = text;
    }
    const supported = document.querySelector('#rom-drop .rom-supported');
    if (supported) {
      supported.hidden = !!guestTarget;
      const note = botTarget
        ? 'CouchBots play the USA version, the one most copies are.'
        : 'Everyone in the room loads their own copy of the same game.';
      if (supported.textContent !== note) supported.textContent = note;
    }
    renderRomStep();
    _controlsCheck?.refresh();
  };

  // ── Results (beta) ─────────────────────────────────────────────────────
  // Who placed where in today's games. The rollback engine reads each
  // result from the game (KNCore.results) and sends `kn-result` after its
  // tick. We name the ports after whoever sat in each seat right then, keep
  // the result for today (sessionStorage, so a reload keeps it; a day runs
  // to 5 in the morning, KNCore.results.board) and show it in the lobby. A reader not yet checked against the real game can
  // be wrong in front of friends, so only verified results show;
  // ?results=all shows every one, for testing.
  const _resultsShowAll = new URLSearchParams(window.location.search).get('results') === 'all';
  let _tonight = null;
  const tonightResults = () => {
    const board = window.KNCore?.results?.board;
    if (!_tonight && board && _urlRoomCode) {
      _tonight = board.tonight(
        { get: (k) => _safeGet('sessionStorage', k), set: (k, v) => _safeSet('sessionStorage', k, v) },
        _urlRoomCode,
      );
    }
    return _tonight;
  };

  const onResult = (e) => {
    const event = e.detail;
    const tonight = tonightResults();
    if (!tonight || !event?.result) return;
    const seats = {};
    for (const p of Object.values(lastUsersData?.players || {})) {
      if (Number.isInteger(p.slot) && p.playerName) seats[p.slot] = String(p.playerName);
    }
    for (const slot of _matchCouchSlots) seats[slot] ||= `Player ${slot + 1}`;
    // Against CouchBots, each one and the level it played this result at, by
    // game port: you are port 0, the CouchBots follow in seat order, even with
    // an open seat between them (KNCore.roomBots.resultBots). Kept with the
    // result, and sent with its snap for the sessions pages.
    const bots = _roomBotMatch ? window.KNCore?.roomBots?.resultBots(_roomBotMatch.seats) : null;
    const levelName = window.KNCore?.couchbots?.levelName;
    if (bots && levelName) {
      for (const [port, level] of Object.entries(bots)) seats[port] = `CouchBot · ${levelName(level)}`;
    }
    const key = `${KNState.matchId || ''}:${event.frame}`;
    const entry = { key, at: Date.now(), seats, result: event.result };
    if (bots && Object.keys(bots).length) entry.bots = bots;
    if (!tonight.add(entry)) return;
    renderResults();
    // The booth only for a result the night keeps: the server saves a snap
    // only for a verified outright win, and the night's page shows only
    // verified results (?results=all shows more here, but never snaps them).
    const booth = event.result.verified ? winnersPhotobooth(entry, event.frame) : null;
    // A race, a Mario Tennis set or a Diddy Kong Racing battle against
    // CouchBots: the round-over card, once the booth is done, unless the next
    // one started meanwhile.
    const match = _roomBotMatch;
    const cardFor = {
      mk64: 'kartRace',
      'mario-tennis': 'tennisMatch',
      dkr: 'dkrBattle',
    }[match?.game];
    if (cardFor && event.result.verified) {
      const race = window.KNCore?.roomBots?.[cardFor]?.(event.result, match.seats, playerName);
      const round = match.round;
      if (race) {
        Promise.resolve(booth).finally(() => {
          if (match.round === round) showCouchBotCard(match, race);
        });
      }
    }
  };

  // ── Winner's photobooth ────────────────────────────────────────────────
  // Right after a win: the winner's camera in the middle of everyone's
  // screen, 3, 2, 1, snap (KNCore.photobooth, web/src/photobooth.ts). Every
  // player's browser runs it off its own result, so they count together; the
  // shot goes on the result in the lobby. One winner outright only. With
  // their camera off nobody sees anything, and the winner is told once a
  // visit what they missed.
  const BOOTH_NUDGE_KEY = 'kn-booth-nudge';
  // The winner's own browser also keeps the shot with the night, for the
  // sessions pages (KNCore.snaps, web/src/snap-upload.ts). What names the
  // race (the match, the result's frame, the room grant) is taken now, before
  // the countdown: the room can move on while it runs.
  const keepSnap = (photo, race) => {
    const upload = window.KNCore?.snaps?.upload;
    const clips = window.KNClipUpload;
    if (!upload || !clips?.identity || !race.matchId || !race.auth) return;
    upload(
      { photo, ...race },
      {
        headers: () => {
          const { id, key } = clips.identity();
          return { 'X-LC-Id': id, 'X-LC-Key': key };
        },
        ready: () => clips.ensureIdentity?.() ?? Promise.resolve(true),
      },
    )
      .then((outcome) => console.log('[snaps] kept with the session:', outcome))
      .catch((err) => console.log('[snaps]', err?.message));
  };

  const winnersPhotobooth = (entry, frame) => {
    const booth = window.KNCore?.photobooth;
    const voice = window.KNVoice;
    if (!booth || !voice) return;
    const port = booth.winner(entry.result);
    if (port === null) return;
    const pid = Object.entries(lastUsersData?.players || {}).find(([, p]) => p?.slot === port)?.[0];
    if (!pid) return;
    if (!voice.face(pid)) {
      const canCam = (window.LCPlan?.has?.('video_chat') ?? true) && !!navigator.mediaDevices?.getUserMedia;
      // Against CouchBots the round-over card says who won; the nudge would cover it.
      if (pid !== voice.selfId() || !canCam || _roomBotMatch || _safeGet('sessionStorage', BOOTH_NUDGE_KEY)) return;
      _safeSet('sessionStorage', BOOTH_NUDGE_KEY, '1');
      booth.nudge({ onCamera: () => voice.setCamera(true) });
      return;
    }
    const view = window.KNCore.results.board.view(entry);
    const row = view.rows.find((r) => r.port === port);
    const race =
      pid === voice.selfId()
        ? { matchId: KNState.matchId || null, frame, auth: window.KNGetClipPresence?.(), result: entry.result }
        : null;
    if (race && entry.bots) race.bots = entry.bots;
    return booth
      .run({
        name: entry.seats[port] || `Player ${port + 1}`,
        caption: [view.game, view.where, row?.stat].filter(Boolean).join(' \u00b7 '),
        place: row?.place || undefined,
        port,
        face: () => voice.face(pid),
        shutter: () => _sounds?.shutter(),
        // In game, the print flies into the toolbar's snaps holder, shown for it if it's the first.
        target: () => {
          const holder = document.getElementById('toolbar-snaps');
          if (!holder || document.getElementById('toolbar')?.classList.contains('hidden')) return null;
          holder.hidden = false;
          return holder.getClientRects().length ? holder : null;
        },
      })
      .then((photo) => {
        if (photo && race) keepSnap(photo, race);
        if (!photo || !tonightResults()?.setPhoto(entry.key, photo)) return;
        renderResults();
        bumpSnapsHolder();
      })
      .catch((err) => console.log('[photobooth]', err?.message));
  };

  // The winner's shot on a result, as a small print.
  const resultsPhoto = (entry, view, className) => {
    const figure = resultsEl('figure', className);
    const img = resultsEl('img');
    img.src = entry.photo;
    const winner = view.rows.find((r) => r.won);
    img.alt = winner ? `${winner.name}, the winner` : 'The winner';
    img.decoding = 'async';
    figure.append(img);
    if (winner) figure.dataset.port = String(winner.port);
    return figure;
  };

  const resultsEl = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  // A lobby left open overnight empties its list when the next day starts.
  let _dayTimer = null;
  const renderResults = () => {
    const section = document.getElementById('lobby-results');
    const board = window.KNCore?.results?.board;
    const tonight = tonightResults();
    if (!section || !board || !tonight) return;
    clearTimeout(_dayTimer);
    if (board.nextDay) _dayTimer = setTimeout(renderResults, Math.max(1000, board.nextDay(Date.now()) - Date.now()));
    const entries = tonight.list().filter((entry) => _resultsShowAll || entry.result.verified);
    const photos = new Map(entries.filter((e) => e.photo).map((e) => [e.key, e]));
    const views = entries.map((entry) => board.view(entry));
    renderSnaps(entries, views);
    section.hidden = views.length === 0;
    const [latest, ...earlier] = views;
    if (!latest) return;

    // The latest in full (KNCore.results.board.render, web/src/results/render.ts),
    // with the winner's photobooth shot beside its title lines.
    const nodes = board.render(latest);
    const shot = photos.get(latest.key);
    if (shot) {
      const top = resultsEl('div', 'results-top');
      const lines = resultsEl('div', 'results-top-lines');
      while (nodes.length && /\bresults-(game|details|headline)\b/.test(nodes[0].className))
        lines.append(nodes.shift());
      top.append(lines, resultsPhoto(shot, latest, 'results-photo'));
      nodes.unshift(top);
    }
    document.getElementById('results-latest').replaceChildren(...nodes);

    const more = document.getElementById('results-earlier');
    const list = document.getElementById('results-earlier-list');
    more.hidden = earlier.length === 0;
    list.replaceChildren(
      ...earlier.map((v) => {
        const item = resultsEl('li', 'results-earlier-item');
        const time = new Date(v.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        const what = (v.where ? `${v.game}, ${v.where}` : v.game) + (v.verified ? '' : ' (unchecked)');
        item.title = [v.game, ...v.details].join(' · ');
        item.append(
          resultsEl('span', 'results-time', time),
          resultsEl('span', 'results-earlier-what', what),
          resultsEl('span', 'results-earlier-brief', v.brief),
        );
        const shot = photos.get(v.key);
        if (shot) item.append(resultsPhoto(shot, v, 'results-photo-mini'));
        return item;
      }),
    );
  };

  // ── Snaps ──────────────────────────────────────────────────────────────
  // Today's photobooth shots: a row of prints in the lobby, and a holder on
  // the toolbar (the latest print and how many) that the booth's print flies
  // into. Either opens the snap viewer: one big, flip through, save. Kept with the
  // results (newest PHOTOS_KEPT), on this computer only.
  let _snaps = [];
  // A result's snap as the viewer and the print take it (KNCore.snapViewer, web/src/snap-viewer.ts).
  const snapOf = (entry, view) => window.KNCore?.snapViewer?.snap(entry.key, entry.photo, view) ?? null;

  const renderSnaps = (entries, views) => {
    _snaps = entries.flatMap((entry, i) => (entry.photo ? [snapOf(entry, views[i])].filter(Boolean) : []));
    const section = document.getElementById('lobby-snaps');
    const list = document.getElementById('snaps-list');
    if (section && list) {
      section.hidden = _snaps.length === 0;
      const count = document.getElementById('snaps-count');
      if (count) count.textContent = _snaps.length > 1 ? String(_snaps.length) : '';
      list.replaceChildren(
        ..._snaps.map((snap, i) => {
          const item = resultsEl('li', 'snaps-item');
          const button = resultsEl('button', 'snap');
          button.type = 'button';
          button.title = snap.about;
          if (Number.isInteger(snap.port)) button.dataset.port = String(snap.port);
          const photo = resultsEl('span', 'snap-photo');
          const img = resultsEl('img');
          img.src = snap.photo;
          img.alt = snap.about;
          img.decoding = 'async';
          photo.append(img);
          if (snap.place) photo.append(resultsEl('span', 'print-place', snap.place));
          button.append(photo, resultsEl('span', 'snap-name', snap.name), resultsEl('span', 'snap-game', snap.game));
          button.addEventListener('click', () => openSnap(i));
          item.append(button);
          return item;
        }),
      );
    }
    const holder = document.getElementById('toolbar-snaps');
    if (holder) {
      const latest = _snaps[0];
      holder.hidden = !latest;
      const img = document.getElementById('toolbar-snaps-img');
      if (img && latest && img.getAttribute('src') !== latest.photo) img.src = latest.photo;
      const count = document.getElementById('toolbar-snaps-count');
      if (count) count.textContent = String(_snaps.length);
      holder.setAttribute('aria-label', `Snaps: ${_snaps.length}`);
    }
  };

  // The print just landed: the holder takes it with a little hop.
  const bumpSnapsHolder = () => {
    const holder = document.getElementById('toolbar-snaps');
    if (!holder || holder.hidden) return;
    holder.classList.remove('bump');
    void holder.offsetWidth;
    holder.classList.add('bump');
  };

  // One snap big, to flip through today's and save (KNCore.snapViewer).
  // As the leave dialog: the game reads no input while it's open.
  let _snapRelease = null;
  let _snapViewer = null;
  const snapViewer = () => {
    const viewer = window.KNCore?.snapViewer;
    if (!_snapViewer && viewer) {
      _snapViewer = viewer.create({
        print: window.KNCore.photobooth?.print,
        classes: { save: 'lc-btn primary', close: 'lc-btn' },
        onOpen: () => {
          closeMoreDropdown();
          const wasSuppressed = KNState.remapActive;
          KNState.remapActive = true;
          _snapRelease = () => {
            _snapRelease = null;
            window.KNShared?.clearHeldKeys?.();
            if (!wasSuppressed) KNState.remapActive = false;
          };
        },
        onClose: () => {
          _snapRelease?.();
          // Focus goes back to the holder; a key meant for the game mustn't press it again.
          setTimeout(() => {
            if (document.activeElement?.id === 'toolbar-snaps') document.activeElement.blur();
          }, 0);
        },
      });
    }
    return _snapViewer;
  };
  const openSnap = (i) => snapViewer()?.open(_snaps, i);
  const setupSnaps = () => {
    document.getElementById('toolbar-snaps')?.addEventListener('click', (e) => {
      openSnap(0);
      if (e.detail > 0) e.currentTarget.blur(); // keys go to the game after, not here
    });
    document.getElementById('toolbar-snaps')?.addEventListener('animationend', (e) => {
      e.currentTarget.classList.remove('bump');
    });
  };

  // Get ready's steps fold to one quiet row a moment after they're done, and
  // open again if they come undone (KNCore.foldStep, web/src/lobby-fold.ts).
  const foldFor = (id, name, onOpen) => {
    const step = document.getElementById(id);
    const make = window.KNCore?.foldStep;
    return step && make ? make(step, { storeKey: `kn-fold:${_urlRoomCode}:${name}`, onOpen }) : null;
  };
  let _gameFold;

  // "Your copy of the game": a one-word state beside the step's label.
  const renderRomStep = () => {
    const el = document.getElementById('rom-step-state');
    if (!el) return;
    const loaded = localRomLoaded();
    const wrong = loaded && !isHost && hostRomMismatch();
    const unticked = loaded && !wrong && ownCopyMissing();
    const text = wrong ? 'Wrong version' : unticked ? 'Tick the box' : loaded ? 'Loaded' : 'Needed';
    if (el.textContent !== text) el.textContent = text;
    el.dataset.tone = wrong ? 'warn' : loaded && !unticked ? 'ok' : 'todo';
    renderOwnCopy();
    // Loaded, the room's exact file, and ticked: "✓ Mario Kart 64 · your copy".
    _gameFold ??= foldFor('rom-section', 'game');
    _gameFold?.set(loaded && !wrong && !unticked && !isSpectator, {
      text: `${_gameTitle || 'The game'} \u00b7 your copy`,
      action: 'Change',
    });
  };

  // What a late joiner still has to do: load the game, or tick the box.
  const renderLateJoinMsg = () => {
    const msg = document.getElementById('late-join-msg');
    if (!msg) return;
    const game = hostRomDisplayName();
    const text =
      localRomLoaded() && !hostRomMismatch() && ownCopyMissing()
        ? 'Game in progress. Tick \u201cI\u2019m using my own copy of this game\u201d to join.'
        : game
          ? `Game in progress. Load your copy of ${game} to join.`
          : 'Game in progress. Load your copy of the game to join.';
    if (msg.textContent !== text) msg.textContent = text;
  };

  // The tick under the drop zone: shown to players, and called out once a
  // game file is loaded and it's the one thing left.
  const renderOwnCopy = () => {
    const row = document.getElementById('own-copy-row');
    const box = document.getElementById('own-copy');
    if (!row || !box) return;
    row.hidden = !!isSpectator;
    box.checked = _ownCopy;
    const loaded = localRomLoaded() && (isHost || !hostRomMismatch());
    row.dataset.need = loaded && !_ownCopy ? '1' : '';
    renderLateJoinMsg();
  };

  // The bar again, for a change only this page knows about (a file loaded but not ticked).
  const refreshReadiness = () => {
    if (lastUsersData?.players)
      renderReadiness(lastUsersData.players, lastUsersData.spectators, lastUsersData.owner ?? null);
  };

  const setOwnCopy = (on) => {
    _ownCopy = !!on;
    if (_ownCopy) _safeSet('sessionStorage', _ownCopyKey, '1');
    else _safeRemove('sessionStorage', _ownCopyKey);
    crumb('own-copy', { on: _ownCopy, loaded: localRomLoaded() });
    renderRomStep();
    refreshReadiness();
    // Still checking the file: loadRomData says ready once it's done.
    if (!localRomLoaded() || _romChecking) return;
    if (!_ownCopy) {
      if (socket?.connected) socket.emit('rom-ready', { ready: false });
      return;
    }
    if (isHost || !hostRomMismatch()) notifyRomReady();
    if (_pendingLateJoin) dismissLateJoinPrompt();
  };

  // The old "Host ROM:" line: "We're playing" says it now, for every room.
  const updateHostRomInfo = () => {
    renderNowPlaying();
    const el = document.getElementById('host-rom-info');
    if (el) el.style.display = 'none';
  };

  const localRomLoaded = () => !!(_romBlob || _romBlobUrl);

  const hostRomMismatch = () => {
    if (!localRomLoaded()) return false;
    if (romHashMismatch(_hostRomHash, _romHash)) return true;
    if (_hostRomSize !== null && _romSize !== null && Number(_hostRomSize) !== Number(_romSize)) return true;
    return false;
  };

  const resetTransferForHostRomChange = () => {
    if (_romTransferState !== 'idle' || _romTransferBytesReceived > 0) {
      resetRomTransfer();
      setRomTransferState('idle');
    }
    if (_romSharingEnabled) _romSharingDecision = null;
    cleanupPreGameConnections();
  };

  const handleHostRomChanged = (hadPrevious, hasNext, toastOnChange) => {
    if (isHost) return;
    if (hadPrevious && toastOnChange) {
      // "Todd switched to Mario Tennis (USA).", pointing back to the gate without a copy (lc-room.js).
      if (hasNext && window.LCRoom?.switched) {
        window.LCRoom.switched({ game: hostRomDisplayName(), hasCopy: () => localRomLoaded() && !hostRomMismatch() });
      } else {
        showToast(hasNext ? 'Host selected a different ROM' : 'Host cleared their ROM');
      }
    }
    if (!hasNext) {
      resetTransferForHostRomChange();
      if (socket?.connected) socket.emit('rom-ready', { ready: false });
      updateRomSharingUI();
      return;
    }

    if (hostRomMismatch()) {
      console.warn(
        '[play] host ROM mismatch - clearing cached ROM',
        'host:',
        _hostRomHash?.substring(0, 16) || _hostRomSize,
        'ours:',
        _romHash?.substring(0, 16) || _romSize,
      );
      clearLoadedRom();
      resetTransferForHostRomChange();
      if (socket?.connected) socket.emit('rom-ready', { ready: false });
      if (_hostRomHash) autoMatchRom(_hostRomHash);
      updateRomSharingUI();
      return;
    }

    if (localRomLoaded()) {
      notifyRomReady();
    } else {
      resetTransferForHostRomChange();
      updateRomSharingUI();
    }
  };

  const applyHostRomFromData = (data, { toastOnChange = false } = {}) => {
    if (!data || isHost) {
      updateHostRomInfo();
      return false;
    }
    const prevKey = hostRomIdentityKey(_hostRomHash, _hostRomName, _hostRomSize);
    const next = hostRomFromData(data);
    const nextKey = hostRomIdentityKey(next.hash, next.name, Number.isFinite(next.size) ? next.size : null);

    _hostRomHash = next.hash || null;
    _hostRomName = next.name || null;
    _hostRomMeta = next.meta?.name ? next.meta : null;
    _hostRomSize = Number.isFinite(next.size) ? next.size : null;
    _hostRomIdentityResolved = true;
    // Flush any deferred autoload now that we know what the host has.
    if (_flushPendingRomAutoload) _flushPendingRomAutoload('host-rom-resolved');
    if (next.gameId) {
      _gameId = next.gameId;
      KNState.gameId = _gameId;
    }
    const cachedHash = _safeGet('localStorage', 'kaillera-rom-hash');
    if (!localRomLoaded() && _hostRomHash && cachedHash && romHashMismatch(_hostRomHash, cachedHash)) {
      console.warn(
        '[play] cached ROM mismatch - clearing before autoload',
        'host:',
        _hostRomHash.substring(0, 16),
        'cached:',
        cachedHash.substring(0, 16),
      );
      _safeRemove('localStorage', 'kaillera-rom-hash');
      if (socket?.connected) socket.emit('rom-ready', { ready: false });
    }

    updateHostRomInfo();
    if (prevKey !== nextKey) {
      handleHostRomChanged(!!prevKey, !!nextKey, toastOnChange);
      return true;
    }
    if (hostRomMismatch()) {
      handleHostRomChanged(false, !!nextKey, false);
      return true;
    }
    return false;
  };

  const getPlayerNameBySlot = (slot) => {
    if (!lastUsersData?.players) return null;
    for (const p of Object.values(lastUsersData.players)) {
      if (p.slot === slot) return escapeHtml(p.playerName);
    }
    return null;
  };

  // ── URL Params ─────────────────────────────────────────────────────────

  const parseParams = () => {
    const params = new URLSearchParams(window.location.search);
    roomCode = params.get('room');
    KNState.room = roomCode;
    _autoRoom = params.get('auto') === '1';
    _autoAdmitting = _autoRoom;
    _portOwnerHint = !!window.LCPortStatus && params.get('host') === '1';
    if (_autoRoom && params.has('door')) {
      _doorFromUrl = (params.get('door') || '').slice(0, 16);
      const rest = new URLSearchParams(window.location.search);
      rest.delete('door');
      history.replaceState(history.state, '', `${window.location.pathname}?${rest}${window.location.hash}`);
    }
    // An auto=1 room ignores host=1: the server says who hosts.
    isHost = !_autoRoom && params.get('host') === '1';
    KNState.isLocalHost = isHost;
    playerName = params.get('name') || _safeGet('localStorage', 'kaillera-name') || 'Player';
    _safeSet('localStorage', 'kaillera-name', playerName);
    mode = _autoRoom ? 'rollback' : normalizeMode(params.get('mode') || 'rollback');
    isSpectator = params.get('spectate') === '1';
    _gameId = _gameIdHintFromUrl();
    KNState.gameId = _gameId;
    const challenge = window.KNCore?.roomBots?.readChallenge(params);
    if (challenge) _couchBotChallenge = { ...challenge, seated: false };
    else if (params.has('couchbot') || params.has('couchbot_game')) forgetCouchBotChallenge();
  };

  // The challenge's words leave the address once they've been read: a reload
  // or a shared link shouldn't seat them again.
  const forgetCouchBotChallenge = () => {
    if (_couchBotChallenge) _couchBotChallenge.seated = true;
    const rest = new URLSearchParams(window.location.search);
    if (!rest.has('couchbot') && !rest.has('couchbot_game')) return;
    rest.delete('couchbot');
    rest.delete('couchbot_game');
    const query = rest.toString();
    history.replaceState(
      history.state,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    );
  };

  // The host alone in the lobby, with no CouchBots yet: the challenge's sit
  // down (KNCore.roomBots.challengeSeats). Asked one after another, so each
  // sees the one before. Either way the challenge is read only once.
  const seatCouchBotChallenge = (data) => {
    const challenge = _couchBotChallenge;
    if (!challenge || challenge.seated || !isHost || gameRunning || data.status === 'playing') return;
    forgetCouchBotChallenge();
    const alone = Object.keys(data.players || {}).length + Object.keys(data.spectators || {}).length === 1;
    const seats = window.KNCore?.roomBots?.challengeSeats(challenge.level, challenge.game) || [];
    if (data.couchBots !== true || !alone || data.botSeats?.length || data.couchSeats?.length) return;
    const next = (i) => {
      const seat = seats[i];
      if (!seat) return;
      socket.emit('set-bot-seat', seat, (error) => {
        if (error) showToast(error);
        else next(i + 1);
      });
    };
    next(0);
  };

  // The copy the host loads to play CouchBots: the challenge's game, or any
  // that takes this many of them (Mario Tennis takes one).
  const couchBotGameFiles = () =>
    window.KNCore?.roomBots?.gameFiles(_couchBotChallenge?.game ?? null, lastUsersData?.botSeats?.length || 1) || '';

  // ── Global error handler ───────────────────────────────────────────────

  const activeEmulatorBoot = () => window.KNCore?.emulatorBoot?.forMatch(KNState.matchId);
  const incompleteEmulatorBoot = () => {
    if (!gameRunning) return;
    const boot = activeEmulatorBoot()?.snapshot();
    if (boot?.phase !== 'emulator-started') return boot;
  };

  window.addEventListener('unhandledrejection', (e) => {
    console.error('[play] unhandled rejection:', e.reason);
    KNEvent('unhandled', String(e.reason)?.slice(0, 500), {
      stack: e.reason?.stack?.slice(0, 500),
      boot: incompleteEmulatorBoot(),
    });
  });

  // Uncaught errors, e.g. a WASM abort (`RuntimeError: unreachable`) thrown
  // from the frame loop. KNEvent adds match_id, and the server keeps a match
  // that reports a crash until someone resolves it.
  // Each distinct error is reported once per page: one thrown every frame
  // would otherwise send an event per frame.
  const _reportedErrors = new Set();
  window.addEventListener('error', (e) => {
    const err = e.error;
    const msg = String(err || e.message)?.slice(0, 500);
    if (_reportedErrors.has(msg) || _reportedErrors.size >= 20) return;
    _reportedErrors.add(msg);
    const type =
      typeof WebAssembly !== 'undefined' && err instanceof WebAssembly.RuntimeError ? 'wasm-fail' : 'unhandled';
    KNEvent(type, msg, { stack: err?.stack?.slice(0, 500), source: e.filename, boot: incompleteEmulatorBoot() });
  });

  // ── Clean tab close ───────────────────────────────────────────────────

  window.addEventListener('pagehide', () => {
    stopRoomBotMatch();
    window.KNCore?.loading?.cancel();
    window.KNCore?.bootAudio?.discard();
    window.KNVoice?.shutdown();
    // Flush session log via HTTP keepalive (survives page close)
    if (engine?.exportSyncLog) {
      try {
        engine.flushSyncLog?.();
      } catch (_) {}
    }
    // Notify peers this is intentional so they skip the 15s reconnect wait
    if (engine && KNState.peers) {
      for (const p of Object.values(KNState.peers)) {
        if (p.dc?.readyState === 'open') {
          try {
            p.dc.send('leaving');
          } catch (_) {}
        }
      }
    }
  });

  // ── Socket.IO ──────────────────────────────────────────────────────────

  // Keepalive (docs/landing-design.md §7.12): a plain HTTP request is
  // unambiguous inbound traffic, so a host that naps when idle stays awake
  // under a live room. Off unless the server sets KEEPALIVE_SECONDS.
  let _keepaliveTimer = null;
  const startKeepalive = () => {
    const seconds = Number(window.KN_CONFIG?.keepaliveSeconds) || 0;
    if (_keepaliveTimer || seconds <= 0) return;
    _keepaliveTimer = setInterval(() => {
      fetch('/health', { cache: 'no-store' }).catch(() => {});
    }, seconds * 1000);
  };

  // ── Solo spots ────────────────────────────────────────────────────────
  // While you play alone, the page keeps your spot in the game (KNCore.spots,
  // web/src/spots/page.ts): every 5 minutes of play, when the tab is hidden,
  // when the ⋯ menu opens, and on End game and Leave. It follows the room's
  // own events; this hands it what only the page knows. Nothing loads spots yet.
  let _spots = null;
  const startSpots = (sock) => {
    const api = window.KNCore?.spots;
    if (!api?.page) return null;
    const nativeNow = () => window.APISandbox?.nativePerfNow?.() ?? performance.now();
    const raf = (cb) => (window.APISandbox?.nativeRAF ? window.APISandbox.nativeRAF(cb) : requestAnimationFrame(cb));
    const page = api.page({
      socket: sock,
      engine: () => engine,
      core: () => ({ coreHash: window._knCoreHash || null, stateFormat: window._knStateFormat ?? null }),
      signedIn,
      grant: () => window.KNGetClipPresence?.(),
      snapshot: api.canvasSnapshot(
        () => document.querySelector('#game canvas'),
        (draw) => engine?.onNextDrawnFrame?.(draw),
      ),
      validateState: window.KNStateValidator?.validate,
      everyMs: api.everyMsFrom(location.search),
      coreReady: () => window._knCoreReady,
      now: nativeNow,
      frameMeter: api.rafMeter(raf, nativeNow),
      report: (r) => {
        console.log('[spots]', r.reason, r.outcome, r);
        KNEvent('spot', `${r.reason} ${r.outcome}`, r);
      },
      notice: (text) => {
        const note = document.getElementById('more-spot-note');
        if (!note) return;
        note.textContent = text || '';
        note.hidden = !text;
      },
    });
    page.attach();
    window.KNSpots = page; // the console's view: KNSpots.state()
    return page;
  };

  const connect = () => {
    // Pages proxied from another origin (longcouch.com) dial the game server
    // directly: the proxy can't carry WebSockets. KN_CONFIG comes from og.py.
    socket = io(window.KN_CONFIG?.socketUrl || window.location.origin, { transports: ['websocket', 'polling'] });
    window._isSpectator = isSpectator;
    window.KNCore?.gameplay?.attach(socket, () => KNState.matchId);
    _spots = startSpots(socket);
    window.KNVoice?.attach(socket, _persistentId);
    window.LCRoom?.attach?.(socket); // the plan's events (lc-plan.js) and the knock (lc-room.js)
    startKeepalive();

    let _reconnectErrorTimer = null;
    let _reconnectDowngradeTimer = null;
    const _reconnectBanner = document.getElementById('reconnecting-banner');
    const _reconnectText = document.getElementById('reconnecting-text');
    const _showReconnecting = () => {
      if (_reconnectBanner) _reconnectBanner.classList.remove('hidden');
      if (_reconnectText) _reconnectText.textContent = 'Reconnecting to server\u2026';
    };
    const _showServerDown = () => {
      if (_reconnectBanner) _reconnectBanner.classList.remove('hidden');
      if (_reconnectText)
        _reconnectText.textContent =
          'Server is unreachable \u2014 your game is unaffected. New players cannot join until the server returns.';
    };
    const _hideReconnecting = () => {
      if (_reconnectBanner) _reconnectBanner.classList.add('hidden');
      if (_reconnectErrorTimer) {
        clearTimeout(_reconnectErrorTimer);
        _reconnectErrorTimer = null;
      }
      if (_reconnectDowngradeTimer) {
        clearTimeout(_reconnectDowngradeTimer);
        _reconnectDowngradeTimer = null;
      }
    };
    // BF7: warn user if initial connection takes >10s
    let _initialConnectTimer = setTimeout(() => {
      if (!socket.connected) {
        showToast('Unable to reach server \u2014 retrying\u2026', 'error');
      }
    }, 10000);
    socket.on('connect', () => {
      // Every (re)connect: Socket.IO v4 emits 'reconnect' on the Manager, not
      // on the socket, so 'connect' is the event that fires here.
      _session?.socketUp({ gameRunning });
      if (_initialConnectTimer) {
        clearTimeout(_initialConnectTimer);
        _initialConnectTimer = null;
      }
      _hideReconnecting();
      if (!socket.admitted) onConnect();
    });
    socket.on('disconnect', (reason) => {
      _session?.send({ type: 'socketDown' });
      console.log('[play] socket disconnected:', reason, 'id was:', socket.id);
      if (reason === 'io client disconnect') return;
      // Show spinner banner after brief delay (lobby and in-game)
      setTimeout(() => {
        if (!socket.connected) _showReconnecting();
      }, 2000);
      if (gameRunning) {
        // In-game: swap spinner text to info message after 15s (game still works P2P)
        if (!_reconnectDowngradeTimer) {
          _reconnectDowngradeTimer = setTimeout(() => {
            if (!socket.connected) _showServerDown();
          }, 15000);
        }
      } else {
        // Lobby: hard error after 30s (can't do anything without server)
        if (!_reconnectErrorTimer) {
          _reconnectErrorTimer = setTimeout(() => {
            if (!socket.connected) showError('Unable to reach server');
          }, 30000);
        }
      }
    });
    socket.on('reconnect', (attempt) => {
      console.log('[play] socket reconnected after', attempt, 'attempts, new id:', socket.id);
      KNEvent('reconnect', `Reconnected after ${attempt} attempt(s)`, { attempts: attempt });
      KNState.sessionStats.reconnects++;
      _hideReconnecting();
      const rejoinEvent = isHost ? 'open-room' : 'join-room';
      const payload = isHost
        ? {
            extra: {
              sessionid: roomCode,
              player_name: playerName,
              room_name: `${playerName}'s room`,
              game_id: _gameId || 'ssb64',
              persistentId: _persistentId,
              reconnectToken: _reconnectToken,
              ...hostExtra(),
              // Only a page with no game running may end a match the server
              // still thinks is on (see open-room in signaling.py).
              fresh: !gameRunning,
            },
            maxPlayers: 4,
          }
        : {
            extra: {
              sessionid: roomCode,
              userid: socket.id,
              player_name: playerName,
              spectate: isSpectator,
              persistentId: _persistentId,
              reconnectToken: _reconnectToken,
              ...hostExtra(),
            },
          };
      socket.emit(rejoinEvent, payload, (err, joinData) => {
        const data = isHost ? undefined : joinData;
        if (err) {
          console.log('[play] rejoin failed:', err);
          if (!gameRunning) {
            showToast('Room is no longer available');
            setTimeout(() => {
              window.location.href = exitUrl();
            }, 2000);
          }
          return;
        }
        console.log('[play] rejoined room after reconnect');
        if (data?.players) {
          for (const entry of Object.values(data.players)) {
            if (entry.socketId === socket.id) {
              mySlot = entry.slot;
              break;
            }
          }
        }
        sendDeviceType();
        // Resume stalled ROM transfer — pre-game WebRTC connections are lost on
        // socket reconnect, so re-register signaling and retry via Socket.IO
        if (
          !isHost &&
          _romSharingDecision === 'accepted' &&
          !_romBlob &&
          (_romTransferState === 'resuming' || _romTransferState === 'paused')
        ) {
          console.log('[play] resuming ROM transfer after reconnect');
          cleanupPreGameConnections();
          registerRomSignalHandler();
          _romTransferRetries = 0;
          _romTransferState = 'resuming';
          clearTimeout(_romTransferResumeTimer);
          _romTransferResumeTimer = null;
          requestResumeTransfer();
          updateRomSharingUI();
        }
      });
    });
    socket.on('connect_error', (e) => {
      console.log('[play] connect_error:', e.message);
      // During games: silent — Socket.IO keeps retrying
      // During lobby: banner handles visibility, just set 30s hard error
      if (!gameRunning) {
        setTimeout(() => {
          if (!socket.connected) _showReconnecting();
        }, 2000);
        if (!_reconnectErrorTimer) {
          _reconnectErrorTimer = setTimeout(() => {
            if (!socket.connected) showError('Unable to reach server');
          }, 30000);
        }
      }
    });
    socket.on('users-updated', onUsersUpdated);
    // Signed in or out in another tab (the "Save your seat" card opens one):
    // the seat's photo follows.
    window.addEventListener('storage', (e) => {
      if (e.key === 'lc-account') sendAccount();
    });
    socket.on('upload-token', (data) => {
      _uploadToken = data?.token || '';
      KNState.uploadToken = _uploadToken;
      sendAccount();
      try {
        if (_uploadTokenKey) _safeSet('localStorage', _uploadTokenKey, _uploadToken);
      } catch (_) {}
      if (!socket?.managesIceServers) {
        fetch(`/ice-servers?token=${encodeURIComponent(_uploadToken)}&room=${encodeURIComponent(roomCode || '')}`)
          .then((r) => r.json())
          .then((s) => {
            window._iceServers = s;
            window.KNVoice?.setIceServers(s);
          })
          .catch(() => window.KNVoice?.setIceServers(null));
      }
    });
    socket.on('reconnect-token', (data) => {
      _reconnectToken = data?.token || '';
      try {
        _safeSet('sessionStorage', 'kn-reconnect-token', _reconnectToken);
      } catch (_) {}
    });
    socket.on('game-started', onGameStarted);
    socket.on('game-ended', onGameEnded);
    socket.on('room-closed', onRoomClosed);
    socket.on('rom-sharing-updated', onRomSharingUpdated);
    socket.on('data-message', onDataMessage);

    // Lockstep peer-phantom notifications — P1-6: replaced with a persistent
    // corner status indicator instead of transient center-screen toasts.
    // The indicator stays visible for as long as the peer is disconnected
    // and clears when they reconnect, so it's much less distracting during
    // gameplay than a flash-toast that disappears in 2.7s.
    window.addEventListener('kn-peer-phantom', (e) => {
      const slot = e.detail?.slot;
      const name = getPlayerNameBySlot(slot) || '';
      addPeerStatusEntry(slot, name, 'unresponsive');
    });
    window.addEventListener('kn-peer-recovered', (e) => {
      const slot = e.detail?.slot;
      removePeerStatusEntry(slot);
    });
    window.addEventListener('kn-menu-lockstep-wait', (e) => {
      showMenuLockstepWait(e.detail || {});
    });
    window.addEventListener('kn-menu-lockstep-clear', () => {
      hideMenuLockstepWait();
    });
  };

  // ── Peer status indicator (P1-6) ───────────────────────────────────────
  // Persistent corner element listing disconnected peers. Replaces the
  // transient phantom-peer toasts that were "more distracting than helpful
  // to the gaming experience" per the launch readiness audit.
  const _peerStatusEntries = new Map(); // slot -> { name, state }
  const _ensurePeerStatusEl = () => {
    let el = document.getElementById('kn-peer-status');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'kn-peer-status';
    el.style.cssText =
      'position:fixed; top:64px; right:12px; z-index:120; ' +
      'display:flex; flex-direction:column; gap:4px; pointer-events:none;';
    document.body.appendChild(el);
    return el;
  };
  const _renderPeerStatus = () => {
    const el = _ensurePeerStatusEl();
    if (_peerStatusEntries.size === 0) {
      el.innerHTML = '';
      return;
    }
    el.innerHTML = [..._peerStatusEntries.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, info]) => {
        const dotColor = info.state === 'unresponsive' ? '#e74c3c' : '#f5c542';
        // Show "P2 jimmy unresponsive" if we have a name, "P2 unresponsive"
        // if we don't (avoids the redundant "P2 P2" when no name is known).
        const label = info.name ? `P${slot} ${escapeHtml(info.name)}` : `P${slot}`;
        return (
          '<div style="background:rgba(15,15,30,0.92); border:1px solid #2a2a40; ' +
          'border-radius:6px; padding:4px 10px; font-size:12px; color:#eee; ' +
          'display:flex; align-items:center; gap:6px; ' +
          'box-shadow:0 2px 8px rgba(0,0,0,0.4)">' +
          `<span style="width:8px; height:8px; border-radius:50%; background:${dotColor}"></span>` +
          `<span>${label} ${escapeHtml(info.state)}</span>` +
          '</div>'
        );
      })
      .join('');
  };
  const addPeerStatusEntry = (slot, name, state) => {
    _peerStatusEntries.set(slot, { name, state });
    _renderPeerStatus();
  };
  const removePeerStatusEntry = (slot) => {
    _peerStatusEntries.delete(slot);
    _renderPeerStatus();
  };
  const formatMenuWaitNames = (detail) => {
    const peers = Array.isArray(detail?.peers) ? detail.peers : [];
    const names = peers
      .map((peer) => {
        const raw = String(peer?.name || '').trim();
        if (raw) return raw;
        const slot = Number(peer?.slot);
        return Number.isFinite(slot) ? `Player ${slot + 1}` : 'Player';
      })
      .filter(Boolean);
    if (names.length <= 1) return names[0] || 'peer';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  };
  const showMenuLockstepWait = (detail) => {
    const overlay = document.getElementById('menu-wait-overlay');
    if (!overlay) return;
    const title = document.getElementById('menu-wait-title');
    const detailEl = document.getElementById('menu-wait-detail');
    if (title) title.textContent = `Waiting on ${formatMenuWaitNames(detail)}`;
    // The same wait covers menus and the match (scene 22 = battle).
    if (detailEl) {
      detailEl.textContent =
        Number(detail?.scene) === 22 ? 'The match is paused to stay in sync.' : 'The menu is paused to stay in sync.';
    }
    overlay.classList.remove('hidden');
  };
  const hideMenuLockstepWait = () => {
    const overlay = document.getElementById('menu-wait-overlay');
    if (overlay) overlay.classList.add('hidden');
  };

  const sendDeviceType = () => {
    if (socket?.connected) {
      socket.emit('device-type', { type: _isMobile ? 'mobile' : 'desktop' });
      socket.emit('input-type', { type: _currentInputType });
      sayControls(true);
    }
  };

  // Room admission (auto=1): a few hops between open-room and join-room settle
  // the races (two arrivals at once, a room closing under us).
  const autoRetry = () => ++_autoHops <= 4;

  const autoAdmitted = () => {
    if (!_autoRoom) return;
    _autoHops = 0;
    _autoAdmitting = false;
    // The ROM library autoload waits for the host's ROM identity, which a
    // page that just became host never receives: run it now. A challenge's
    // copy waited for this too: a guest's runs once the host's copy is known.
    const guestReady = !!_couchBotChallenge?.game && _hostRomIdentityResolved;
    if (_pendingRomAutoload && _flushPendingRomAutoload && (isHost || guestReady))
      _flushPendingRomAutoload(isHost ? 'auto-host' : 'auto-guest');
  };

  // `open` sends open-room, otherwise join-room. A host=1 link opens. A
  // room with a fixed address joins first and opens only when the room is
  // missing, or with `takeover` when nobody is left to play in it (join-room:
  // "Room closed"). So a host's refresh rejoins its live room through
  // join-room: re-opening it from a fresh page would end a running match.
  const onConnect = async ({ open = isHost && !_autoRoom, takeover = false, skipLookup = false } = {}) => {
    // Mid-game reconnect: silently rejoin signaling channel, don't reset UI
    if (gameRunning) {
      const rejoinEvent = isHost ? 'open-room' : 'join-room';
      const payload = isHost
        ? {
            extra: {
              sessionid: roomCode,
              player_name: playerName,
              room_name: `${playerName}'s room`,
              game_id: _gameId || 'ssb64',
              persistentId: _persistentId,
              reconnectToken: _reconnectToken,
              ...hostExtra(),
              ...doorExtra(),
            },
            maxPlayers: 4,
          }
        : {
            extra: {
              sessionid: roomCode,
              userid: socket.id,
              player_name: playerName,
              spectate: isSpectator,
              persistentId: _persistentId,
              reconnectToken: _reconnectToken,
              ...hostExtra(),
              ...doorExtra(),
            },
          };
      socket.emit(rejoinEvent, payload, (err) => {
        if (err) console.log('[play] mid-game rejoin failed:', err);
        else console.log('[play] mid-game rejoin succeeded');
        sendDeviceType();
      });
      return;
    }

    if (open) {
      // A host=1 page checked this at load; an auto=1 room learns here that
      // this page is about to host a rollback room.
      if (_autoRoom) {
        const missing = emulatorMissing();
        if (missing.length) {
          KNEvent('compat', `Missing: ${missing.join(', ')}`, { missing });
          showUnsupportedBrowser(missing);
          socket.disconnect();
          return;
        }
      }
      socket.emit(
        'open-room',
        {
          extra: {
            sessionid: roomCode,
            playerId: socket.id,
            player_name: playerName,
            room_name: `${playerName}'s room`,
            game_id: _gameId || 'ssb64',
            persistentId: _persistentId,
            reconnectToken: _reconnectToken,
            ...hostExtra(),
            fresh: true,
            takeover,
            ...doorExtra(),
          },
          maxPlayers: 4,
        },
        (err) => {
          if (err) {
            // Someone else has it open (a moment earlier, or this page's
            // owner coming back to a room a friend now hosts). Join theirs,
            // as a guest of it: the join path takes host back in the lobby,
            // or joins the game in progress. Not hosting, this page must
            // not try to open it again (the "host refreshed" check).
            if (_autoRoom && err === 'Room already exists' && autoRetry()) {
              _safeSet('sessionStorage', 'kn-auto-host', '0');
              onConnect({ open: false });
              return;
            }
            // A free or 3-day pass room opens only with its owner: join it,
            // and the server lets this page in when they arrive.
            if (_autoRoom && HOST_ONLY.has(err) && !hostPass() && autoRetry()) {
              onConnect({ open: false, skipLookup: true });
              return;
            }
            if (doorRefusal(err)) {
              showError(err.endsWith('.') ? err : `${err}.`);
              return;
            }
            showError(`Failed to create room: ${err}`);
            return;
          }
          if (_autoRoom) {
            isHost = true; // the room this page opened is its to host
            KNState.isLocalHost = true;
          }
          autoAdmitted();
          mySlot = 0;
          _session?.send({ type: 'joined', status: 'lobby', matchId: null, spectator: false });
          KNEvent('room_created', '', { mode });
          sendDeviceType();
          if (mode === 'rollback' || mode === 'streaming') {
            socket.emit('data-message', { type: 'mode-select', mode });
            socket.emit('set-mode', { mode });
          }
          // If ROM was already loaded from cache, notify server immediately
          if (_romBlob || _romBlobUrl) notifyRomReady();
          showOverlay();
        },
      );
    } else {
      // Non-host: check room exists, then join. A free or 3-day pass room
      // whose owner isn't here yet skips the check (skipLookup): join-room
      // keeps this page waiting until they arrive.
      try {
        const response = skipLookup ? null : await fetch(`/room/${encodeURIComponent(roomCode)}`);
        if (response && !response.ok) {
          // Nobody's here yet, so this page opens it: the server lets the
          // owner (or anyone, in a Clubhouse room) and says who may not.
          if (_autoRoom && response.status === 404 && !isSpectator && autoRetry()) {
            onConnect({ open: true });
            return;
          }
          showError('Room not found — it may have expired or the code may be incorrect');
          return;
        }
        const roomData = response ? await response.json() : {};
        if (!roomData) return;
        const roomGameId = roomData.gameId || roomData.game_id;
        if (roomGameId) {
          _gameId = roomGameId;
          KNState.gameId = _gameId;
        }
        applyHostRomFromData(roomData);

        // The host refreshed mid-race. Their emulator is gone and
        // the rollback engine can't bring P1 back into a running game, so end
        // the race: open-room from a fresh page does that server-side, and
        // everyone lands back in the lobby. If the host role has already
        // moved on, open-room answers "Room already exists" and this page
        // joins as a player instead.
        if (
          _autoRoom &&
          roomData.status === 'playing' &&
          _safeGet('sessionStorage', 'kn-auto-host') === '1' &&
          autoRetry()
        ) {
          onConnect({ open: true });
          return;
        }

        // Room full: auto-join as spectator with banner. A full free room
        // instead keeps a player waiting and asks the host (the knock). The
        // room's owner (this browser holds its host pass) takes a seat and
        // host anyway: the server moves the last seat to watching.
        if (
          !isSpectator &&
          !hostPass() &&
          !_portOwnerHint &&
          roomData.plan !== 'free' &&
          roomData.player_count >= roomData.max_players
        ) {
          console.log(
            `[play] auto-spectate: player_count=${roomData.player_count} >= max_players=${roomData.max_players}`,
          );
          isSpectator = true;
          _autoSpectated = true;
        }

        // Guests learn the authoritative room mode only after this lookup.
        // Gate rollback players here, while allowing streaming guests (and
        // spectators) through without emulator-only browser features.
        mode = normalizeMode(roomData.mode || mode);
        if (!isSpectator && mode !== 'streaming') {
          const missing = emulatorMissing();
          if (missing.length) {
            KNEvent('compat', `Missing: ${missing.join(', ')}`, { missing });
            showUnsupportedBrowser(missing);
            socket.disconnect();
            return;
          }
        }

        socket.emit(
          'join-room',
          {
            extra: {
              sessionid: roomCode,
              userid: socket.id,
              player_name: playerName,
              spectate: isSpectator,
              persistentId: _persistentId,
              reconnectToken: _reconnectToken,
              ...hostExtra(),
              ...doorExtra(),
            },
          },
          // A free room that's full (or whose host isn't here yet) keeps this
          // player waiting instead: lc-room.js shows that, and the server's
          // room-joined later carries this same answer.
          function onJoinAck(err, joinData) {
            if (!err && joinData?.waiting) {
              waitForRoom(joinData, (reply) => {
                if (reply?.status) roomData.status = reply.status;
                onJoinAck(null, reply);
              });
              return;
            }
            if (err) {
              // Room filled between REST check and join — auto-spectate
              if (err === 'Room is full') {
                isSpectator = true;
                _autoSpectated = true;
                socket.emit(
                  'join-room',
                  {
                    extra: {
                      sessionid: roomCode,
                      userid: socket.id,
                      player_name: playerName,
                      spectate: true,
                      persistentId: _persistentId,
                      reconnectToken: _reconnectToken,
                      ...hostExtra(),
                      ...doorExtra(),
                    },
                  },
                  (err2, joinData2) => {
                    if (err2) {
                      showError(`Failed to join: ${err2}`);
                      return;
                    }
                    autoAdmitted();
                    mySlot = null;
                    if (joinData2) lastUsersData = joinData2;
                    window.LCPlan?.ingest?.(joinData2); // plan, features, clock (lc-plan.js)
                    window.KNClips?.roomInfo?.(joinData2); // {clips, session_id} when the server says
                    if (joinData2) window.KNVoice?.setRoster(socket.id, joinData2.players, joinData2.spectators);
                    sendDeviceType();
                    KNEvent('peer_joined', '', { slot: -1, is_spectator: true });
                    showRoomFullBanner();
                    showOverlay();
                  },
                );
                return;
              }
              // The room went away between the lookup and the join (open
              // it), or nobody is left to play in it (take it over). A page
              // only watching because the lookup counted four players, gone
              // or not, may open it too; a spectate=1 page may not.
              const mayOpen = _autoRoom && (!isSpectator || _autoSpectated) && !skipLookup;
              if (mayOpen && (err === 'Room not found' || err === 'Room closed') && autoRetry()) {
                isSpectator = false;
                _autoSpectated = false;
                onConnect({ open: true, takeover: err === 'Room closed' });
                return;
              }
              // A free or 3-day pass room its owner hasn't opened yet.
              if (skipLookup && (err === 'Room not found' || err === 'Room closed')) {
                showError(ownerAwayMessage(roomData?.host_name));
                return;
              }
              if (err === 'Room closed') {
                showError(roomClosedMessage(roomData?.host_name));
                return;
              }
              if (doorRefusal(err)) {
                showError(err.endsWith('.') ? err : `${err}.`);
                return;
              }
              // §7.2 M3 #3 — the spectator-cap copy, whichever cap tripped.
              if (err === 'Room spectator limit reached' || err === 'Spectator limit reached for your network') {
                showError('This room is full for spectators.');
                return;
              }
              showError(`Failed to join: ${err}`);
              return;
            }

            // Admission is authoritative if the match or a retained seat changed during lookup.
            if (socket.admitted && joinData) {
              Object.assign(roomData, joinData);
              isHost = joinData.owner === socket.id;
              KNState.isLocalHost = isHost;
              isSpectator = !Object.values(joinData.players || {}).some((entry) => entry.socketId === socket.id);
              window._isSpectator = isSpectator;
            }
            autoAdmitted();
            window.LCPlan?.ingest?.(joinData); // the plan first: video chat may wait for the box (lc-plan.js)
            if (joinData) window.KNVoice?.setRoster(socket.id, joinData.players, joinData.spectators);
            const joinGameId = joinData?.gameId || joinData?.game_id;
            if (joinGameId) {
              _gameId = joinGameId;
              KNState.gameId = _gameId;
            }
            applyHostRomFromData(joinData || roomData);

            if (!isSpectator && joinData?.players) {
              for (const entry of Object.values(joinData.players)) {
                if (entry.socketId === socket.id) {
                  mySlot = entry.slot;
                  break;
                }
              }
            } else if (isSpectator) {
              mySlot = null;
              if (_autoSpectated) showRoomFullBanner();
            }

            sendDeviceType();
            KNEvent('peer_joined', '', {
              slot: mySlot ?? -1,
              is_spectator: !!isSpectator,
            });
            crumb('join-ack', {
              host: isHost,
              spectator: isSpectator,
              status: roomData.status,
              sharing: !!roomData.rom_sharing,
              hasRom: !!(_romBlob || _romBlobUrl),
              romHash: _romHash?.substring(0, 12),
              hostHash: (_hostRomHash ?? '').substring(0, 12),
            });
            // If ROM was already loaded from cache, notify server immediately.
            // Skip for guests if host's ROM hash is known and doesn't match —
            // onUsersUpdated will handle activation once the host hash is verified.
            if (localRomLoaded() && (isHost || !hostRomMismatch())) {
              notifyRomReady();
            } else if (!isHost && !_romSharingEnabled && !roomData.rom_sharing && hostRomMismatch()) {
              // Cached ROM doesn't match host's — clear it now (skip when ROM sharing handles it)
              console.log('[play] join: cached ROM mismatch — clearing');
              clearLoadedRom();
            }

            _session?.send({
              type: 'joined',
              status: roomData.status === 'playing' ? 'playing' : 'lobby',
              matchId: joinData?.matchId ?? null,
              spectator: !!isSpectator,
            });
            // Mid-game join handling
            if (roomData.status === 'playing') {
              crumb('mid-game-join', {
                spectator: isSpectator,
                mode,
                sharing: !!roomData.rom_sharing,
                hasRom: !!(_romBlob || _romBlobUrl),
                romHash: _romHash?.substring(0, 12),
                hostHash: (_hostRomHash ?? '').substring(0, 12),
              });
              console.log(
                `[play] mid-game join: isSpectator=${isSpectator}, mode=${mode}, player_count=${roomData.player_count}, max_players=${roomData.max_players}`,
              );
              setGameRunning(true);
              // Set matchId for late joiners — game-started event doesn't fire
              // for them, so session logging would silently fail without this.
              // roomData (REST) doesn't include matchId — use joinData (Socket.IO ack).
              if (joinData?.matchId) KNState.matchId = joinData.matchId;
              else if (roomData.matchId) KNState.matchId = roomData.matchId;
              // Pick up the game mode — game-started event won't fire
              // since the game is already running. Try REST then join callback.
              if (roomData.mode) mode = roomData.mode;
              else if (joinData?.mode) mode = joinData.mode;
              _lateJoin = !isSpectator || mode === 'streaming';
              if (!isSpectator) {
                // A streaming guest watches the host's video: there is no
                // state to wait for, and no frame counter to watch.
                if (mode === 'streaming') _session?.send({ type: 'lateJoinSynced' });
                else _sessionWatchLateJoin();
              }
              // Use joinData directly — the users-updated socket event may not
              // have arrived yet (ack returns before broadcast is delivered)
              if (joinData) lastUsersData = joinData;
              window.LCPlan?.ingest?.(joinData); // plan, features, clock (lc-plan.js)
              window.KNClips?.roomInfo?.(joinData); // {clips, session_id} when the server says

              // Store host ROM metadata for verification
              applyHostRomFromData(joinData || roomData);

              // Spectators and streaming guests don't need a ROM — they
              // receive a video stream. Skip ROM checks and go to engine init.
              if (isSpectator || mode === 'streaming') {
                hideOverlay();
                showToolbar();
                showGameLoading();
                initEngine();
                return;
              }

              // If no ROM cached, check if host is sharing
              if (!localRomLoaded()) {
                if (roomData.rom_sharing) {
                  // Show accept/decline prompt instead of ROM drop
                  crumb('late-join-sharing-prompt', { sharing: true });
                  _romSharingEnabled = true;
                  _pendingLateJoin = true;
                  showLateJoinRomPrompt();
                  updateRomSharingUI();
                  return;
                }
                crumb('late-join-rom-prompt', { sharing: false });
                _pendingLateJoin = true;
                showLateJoinRomPrompt();
                return;
              }

              // Verify ROM hash if available (skip when ROM came from host via sharing)
              if (hostRomMismatch() && _romSharingDecision !== 'accepted') {
                if (roomData.rom_sharing) {
                  // Cached ROM doesn't match but sharing is available —
                  // show sharing prompt instead of erroring out
                  _romSharingEnabled = true;
                  _pendingLateJoin = true;
                  showLateJoinRomPrompt();
                  updateRomSharingUI();
                  return;
                }
                showError("Your ROM doesn't match the host's game. Drop the correct ROM.");
                return;
              }

              // Their game file is here, but they haven't said it's their own copy yet.
              if (ownCopyMissing()) {
                crumb('late-join-own-copy-prompt');
                _pendingLateJoin = true;
                showLateJoinRomPrompt();
                return;
              }

              hideOverlay();
              showToolbar();
              showGameLoading();
              initEngine();
              return;
            }

            showOverlay();
            // Sync ROM sharing state and refresh UI unconditionally.
            // users-updated may arrive before or after the ack, and only calls
            // updateRomSharingUI() when the value changes. If it already set
            // _romSharingEnabled=true before the ack, the change-guard skips it
            // a second time — so we call it here after showOverlay() to ensure
            // the prompt appears regardless of event ordering.
            if (!isHost && !isSpectator) {
              const sharingFromAck = joinData?.romSharing ?? roomData?.rom_sharing;
              if (sharingFromAck !== undefined) {
                _romSharingEnabled = !!sharingFromAck;
              }
              updateRomSharingUI();
            }
          },
        );
      } catch (_) {
        showError('Failed to connect');
      }
    }
  };

  // Waiting outside a room (docs/onboarding-spec.md, Knock): the server said
  // {waiting: true, waiting_id}. lc-room.js shows where things stand (the
  // host isn't here yet, or a full free room asked the host) and the one
  // nudge; room-joined admits this page with the join answer it would have had.
  let _waitingFor = null;
  const waitForRoom = (data, admit) => {
    window.LCPlan?.ingest?.(data);
    const id = data?.waiting_id || null;
    const first = !_waitingFor;
    _waitingFor = id;
    window.LCRoom?.waiting?.(data, { nudge: () => socket.emit('nudge', { waiting_id: id }) });
    if (!first) return;
    socket.once('room-joined', (reply) => {
      _waitingFor = null;
      window.LCRoom?.admitted?.();
      admit(reply);
    });
  };

  // ── Users Updated ──────────────────────────────────────────────────────

  const roomClosedMessage = (hostName) => {
    const host = (hostName || '').trim();
    return host
      ? `${host}'s room has closed. Ask ${host} to open it again.`
      : 'This room has closed. Ask whoever sent the link to open it again.';
  };
  // A free or 3-day pass room opens only with its owner.
  const ownerAwayMessage = (hostName) => {
    const host = (hostName || '').trim();
    return `${host || 'The host'} isn't here yet. Open the room's link again, and you'll go in when they arrive.`;
  };

  const onUsersUpdated = (data) => {
    lastUsersData = data;
    window.LCPlan?.ingest?.(data);
    window.KNClips?.roomInfo?.(data);
    if (data.listed !== undefined) {
      const listedCb = document.getElementById('opt-listed');
      if (listedCb) listedCb.checked = !!data.listed;
    }
    // Public rooms are off unless the deployment turns them on (PUBLIC_ROOMS in
    // next-app/convex/roomListing.ts): then the listing switch is hidden.
    if (data.public_rooms !== undefined) {
      const listing = document.getElementById('listed-row');
      if (listing) listing.hidden = !data.public_rooms;
    }
    const players = data.players || {};
    const spectators = data.spectators || {};
    const ownerSid = data.owner ?? null;
    window.KNVoice?.setRoster(socket.id, players, spectators);

    // Check if we became the host (ownership transfer)
    const wasHost = isHost;
    if (ownerSid) {
      isHost = ownerSid === socket.id;
      KNState.isLocalHost = isHost;
      // Remember across a refresh whether this tab hosts (onConnect).
      if (_autoRoom) _safeSet('sessionStorage', 'kn-auto-host', isHost ? '1' : '0');
    }
    if (!wasHost && isHost) {
      // An auto=1 page learns it hosts from this broadcast (a host's
      // refresh, say): that's no news to announce.
      if (!_autoAdmitting) showToast('You are now the host');
      renderRomLibrary();
      if (localRomLoaded()) notifyRomReady();
    }

    // Only the host of a listed room sends board-sized screenshots.
    KNState.boardFrame = isHost && !!data.listed;

    // Track room mode from server (set by host's set-mode event)
    if (data.mode) {
      const prevMode = mode;
      mode = normalizeMode(data.mode);
      // Sync mode-select dropdown if we're the host
      const modeSel = document.getElementById('mode-select');
      if (modeSel && !isHost) modeSel.value = mode;
      // Re-emit rom-ready when switching to rollback so the host's "Waiting for ROMs"
      // check clears for guests who had already declared ROM in streaming mode.
      // Skip if ROM hash doesn't match the host's (guest has wrong cached ROM).
      if (prevMode !== 'rollback' && mode === 'rollback' && localRomLoaded() && (isHost || !hostRomMismatch())) {
        notifyRomReady();
      }
    }

    // Update ROM sharing state from users-updated (supplementary to rom-sharing-updated)
    if (_ROM_SHARING_FEATURE && data.romSharing !== undefined) {
      const wasSharing = _romSharingEnabled;
      _romSharingEnabled = !!data.romSharing;
      if (_romSharingEnabled !== wasSharing) {
        console.log('[play] ROM sharing state from users-updated:', _romSharingEnabled);
        if (_romSharingEnabled && !isHost) showToast('Host is sharing their ROM');
        updateRomSharingUI();
      }
    }

    // Track host ROM identity for display, cache verification, and live invalidation.
    applyHostRomFromData(data, { toastOnChange: true });
    if (isHost && data.botSeats?.length && !gameRunning) loadLobbyBots();
    seatCouchBotChallenge(data);

    // Update my slot. Recomputed fresh every broadcast (not just "if found")
    // so a player who releases their slot (Watch instead) or is otherwise
    // removed from `players` doesn't keep a stale mySlot from before.
    let myPlayerEntry = null;
    for (const entry of Object.values(players)) {
      if (entry.socketId === socket.id) {
        myPlayerEntry = entry;
        break;
      }
    }
    mySlot = myPlayerEntry ? myPlayerEntry.slot : null;
    KNState.slot = mySlot;
    KNState.playerName = myPlayerEntry ? myPlayerEntry.playerName : null; // as the server knows it (clips.js)

    // Detect spectator → player transition (via claim-slot)
    const nowPlayer = mySlot !== null && mySlot !== undefined;
    if (isSpectator && nowPlayer) {
      if (
        mode !== 'streaming' &&
        releaseUnsupportedPlayer("This browser can't run the game — you can keep watching.")
      ) {
        return;
      }
      isSpectator = false;
      window._isSpectator = false;
      if (_romSharingEnabled && _romSharingDecision === null) {
        updateRomSharingUI();
      }
      // Restore the ROM drop / gamepad UI that showOverlay() hid for
      // spectators — claiming a slot needs your ROM (§7.2 M3 #3).
      if (!gameRunning) showOverlay();
      if (localRomLoaded() && (isHost || !hostRomMismatch())) notifyRomReady();
    }

    // Detect player → spectator transition ("Watch instead" / release-slot).
    // Symmetric with the claim-slot case above — the room stays put, no
    // reload, no leave-room.
    const nowSpectator = !nowPlayer && Object.values(spectators).some((s) => s.socketId === socket.id);
    const unsupportedReleaseSucceeded = nowSpectator && _unsupportedReleasePending;
    if (nowSpectator) _unsupportedReleasePending = false;
    if (!isSpectator && nowSpectator) {
      isSpectator = true;
      window._isSpectator = true;
      if (!gameRunning) {
        if (!unsupportedReleaseSucceeded) showToast("Watching — you'll see the game when it starts");
        showOverlay();
      }
    }

    if (!isHost && !isSpectator && nowPlayer && mode !== 'streaming') {
      releaseUnsupportedPlayer("The host switched to rollback, which this browser can't run — you're now watching.");
    }

    // Diff for toasts
    diffForToasts(players, spectators);
    _sounds?.roster([...Object.keys(players), ...Object.keys(spectators)], _persistentId, data.status === 'playing');
    previousPlayers = structuredClone(players);
    previousSpectators = structuredClone(spectators);

    // Always keep the player list current (fixes stale input/device type
    // indicators when a mobile player late-joins — the corrected users-updated
    // arrives after gameRunning is set to true)
    updatePlayerList(players, spectators, ownerSid);

    // Update overlay UI if in pre-game
    if (!gameRunning) {
      updateStartButton(players);
      updateGamepadSlot();
      // Show/hide host controls after ownership transfer
      const hostControls = document.getElementById('host-controls');
      const guestStatus = document.getElementById('guest-status');
      const hostStart = document.getElementById('host-start');
      if (isHost) {
        if (hostControls) hostControls.style.display = '';
        if (hostStart) hostStart.style.display = '';
        if (guestStatus) guestStatus.style.display = 'none';
      } else {
        if (hostControls) hostControls.style.display = 'none';
        if (hostStart) hostStart.style.display = 'none';
        if (guestStatus) guestStatus.style.display = '';
      }
      syncDelayPickerPlacement();
      // A first time in a room, hosting or joining: the short tour (web/src/lobby-tour.ts).
      // Here, after the role changes above, so a watcher who takes a seat gets it too.
      if (!isSpectator) window.KNCore?.lobbyTour?.offer(isHost ? 'host' : 'guest');
    }
  };

  const diffForToasts = (players, spectators) => {
    // Skip first update
    if (Object.keys(previousPlayers).length === 0 && Object.keys(previousSpectators).length === 0) return;

    for (const pid in players) {
      if (!previousPlayers[pid] && !previousSpectators[pid]) {
        showToast(`${escapeHtml(players[pid].playerName)} joined`);
      }
    }
    for (const pid in previousPlayers) {
      if (!players[pid] && !spectators[pid]) {
        showToast(`${escapeHtml(previousPlayers[pid].playerName)} left`);
      }
    }
    for (const pid in spectators) {
      if (!previousSpectators[pid] && !previousPlayers[pid]) {
        showToast(`${escapeHtml(spectators[pid].playerName)} is watching`);
      }
    }
    for (const pid in previousSpectators) {
      if (!spectators[pid] && !players[pid]) {
        showToast(`${escapeHtml(previousSpectators[pid].playerName)} left`);
      }
    }
  };

  // ── Game Lifecycle ─────────────────────────────────────────────────────

  const onGameStarted = (data) => {
    // Keep match events from covering the fatal error modal.
    if (coreFatal) return;
    if (_roomBotMatch && data.matchId === KNState.matchId) return;
    // The tutorial is for the lobby; the game starting ends it.
    if (_keysHelperIsTutorial) _keysHelper?.close();
    _sessionStopLateJoinPoll();
    _session?.send({ type: 'gameStarted', matchId: String(data?.matchId ?? '') });
    window.LCPlan?.ingest?.(data);
    window.KNClips?.roomInfo?.(data);
    crumb('game-started', {
      mode: data.mode,
      hasRom: !!(_romBlob || _romBlobUrl),
      romHash: _romHash?.substring(0, 12),
      hostHash: data.romHash?.substring(0, 12),
      gameId: data.gameId || _gameId,
      sharingEnabled: _romSharingEnabled,
      sharingDecision: _romSharingDecision,
    });
    console.log(
      '[play] onGameStarted:',
      JSON.stringify(data),
      `engine=${!!engine}`,
      `EJS=${!!window.EJS_emulator}`,
      `romBlob=${!!_romBlob}`,
      `romBlobUrl=${!!_romBlobUrl}`,
      `gameRunning=${gameRunning}`,
    );
    mode = data.mode || mode;
    _gameResyncEnabled = data.resyncEnabled !== false;
    if (data.gameId) {
      _gameId = data.gameId;
      KNState.gameId = _gameId;
    }
    applyHostRomFromData(data);
    KNState.matchId = data.matchId || null;
    _gfxRecoveryAttempt = 0;

    setGameRunning(true);
    _matchCouchSlots =
      isHost && Array.isArray(data.couchSeats)
        ? data.couchSeats.map(({ slot }) => slot).filter((slot) => Number.isInteger(slot))
        : [];

    if (isHost && data.botSeats?.length) {
      // The menu pilot starts from a fresh emulator, including on a rematch.
      stopRoomBotMatch();
      if (window.EJS_emulator) destroyEmulator();
      _hibernated = false;
      _hibernatedRomHash = null;
      _roomBotMatch = {
        // 'mk64' or 'goldeneye', from the copy of the game, as the room decides it.
        game: window.KNCore?.roomBots?.matchGame(data.gameId, data.romHash || _romHash) || data.gameId,
        seats: [...data.botSeats].sort((a, b) => a.slot - b.slot),
        controller: new AbortController(),
        keys: new Set(),
        keyMap: null,
      };
    }

    // Spectators and streaming-mode guests don't run an emulator — they
    // receive a video stream from the host. Skip ROM checks and boot.
    if (isSpectator || (mode === 'streaming' && !isHost)) {
      hideOverlay();
      showToolbar();
      showGameLoading();
      initEngine();
      return;
    }

    // Verify ROM identity matches host's (skip if ROM sharing — ROM comes from host)
    if (hostRomMismatch() && _romSharingDecision !== 'accepted') {
      if (_romSharingEnabled && _romSharingDecision === null) {
        // Cached ROM doesn't match but sharing available and user hasn't
        // decided — stay in overlay so they can accept the host's ROM
        initEngine();
        updateRomSharingUI();
        return;
      }
      showError("Your ROM doesn't match the host's game. Drop the correct ROM to continue.");
      return;
    }

    // If ROM sharing is enabled and we don't have a ROM yet (regardless of
    // whether the guest accepted, declined, or hasn't decided), stay in overlay.
    // This handles the race where the host starts before the guest finishes
    // downloading or even accepts the sharing prompt.
    if (_romSharingEnabled && !localRomLoaded()) {
      initEngine();
      if (_romSharingDecision === 'accepted') {
        if (_romTransferState === 'idle') {
          _romTransferState = 'resuming';
        }
        updateRomSharingUI();
        if (_preGamePC) {
          console.log('[play] game started — pre-game ROM transfer in progress');
        } else {
          console.log('[play] game started — waiting for ROM transfer');
          waitForDCAndSendRomAccepted();
        }
      } else {
        console.log('[play] game started — waiting for guest to accept ROM sharing');
        updateRomSharingUI();
      }
      return;
    }

    hideOverlay();
    showToolbar();
    showGameLoading();
    // Clear stale status text from previous game
    const toolbarEl = document.getElementById('toolbar-status');
    if (toolbarEl) toolbarEl.textContent = '';
    const loadingText = document.getElementById('game-loading-text');
    if (loadingText) loadingText.textContent = 'Loading...';
    initEngine();
  };

  const onGameEnded = (data = {}) => {
    const endedMatchId = data?.matchId || KNState.matchId || null;
    if (endedMatchId && _lastHandledGameEndMatchId === endedMatchId) return;
    if (!gameRunning && !engine && !_lateJoin && !_pendingLateJoin) return;
    if (endedMatchId) _lastHandledGameEndMatchId = endedMatchId;
    _endGameInFlight = false;
    console.log(
      '[play] onGameEnded:',
      `engine=${!!engine}`,
      `EJS=${!!window.EJS_emulator}`,
      `romBlob=${!!_romBlob}`,
      `romBlobUrl=${!!_romBlobUrl}`,
      `matchId=${endedMatchId || 'none'}`,
    );
    setGameRunning(false);
    _lateJoin = false;
    // A late joiner still loading their copy: back to the whole lobby.
    document.getElementById('overlay')?.classList.remove('late-join');
    document.getElementById('late-join-msg')?.remove();
    _sessionStopLateJoinPoll();
    _session?.send({ type: 'gameEnded' });
    _pendingLateJoin = false;
    // A free room's clock ran out: lc-room.js says so instead.
    if (!window.LCPlan?.clockEnded?.()) showToast('The host has ended the game');
    if (engine) {
      engine.stop();
      engine = null;
    }
    if (stopRoomBotMatch()) destroyEmulator();
    else hibernateEmulator();
    KNState.matchId = null;
    const gameEl = document.getElementById('game');
    if (gameEl) gameEl.classList.remove('kn-playing');
    dismissGameLoading({ immediate: true });
    window.KNCore?.bootAudio?.discard();
    hideToolbar();
    showOverlay();
    // Refresh player list with latest data (device/input types may have
    // been updated during gameplay while updatePlayerList was skipped)
    if (lastUsersData) {
      const p = lastUsersData.players || {};
      const s = lastUsersData.spectators || {};
      updatePlayerList(p, s, lastUsersData.owner ?? null);
    }
    // Clear reconnect overlay (may persist from mid-game reconnect)
    const reconnectOverlay = document.getElementById('reconnect-overlay');
    if (reconnectOverlay) reconnectOverlay.classList.add('hidden');
    // Clear stale engine status
    const statusEl = document.getElementById('engine-status');
    if (statusEl) statusEl.textContent = '';
    // Clean up ROM transfer state (decision persists for page lifetime)
    resetRomTransfer();
    cleanupPreGameConnections();
    // While it's fresh: "Save your seat" to a player who isn't signed in
    // (lc-room.js, at most weekly), else the feedback nudge. Never both.
    setTimeout(() => {
      if (!window.LCRoom?.saveSeat?.()) window.KNFeedback?.prompt?.();
    }, 1500);
  };

  const onRoomClosed = (data) => {
    dismissGameLoading({ immediate: true });
    window.KNCore?.bootAudio?.discard();
    setGameRunning(false);
    if (stopRoomBotMatch()) destroyEmulator();
    _sounds?.leftRoom();
    window.KNVoice?.shutdown();
    if (engine) {
      engine.stop();
      engine = null;
    }
    const reason = data?.reason ?? 'closed';
    const msg = reason === 'host-left' ? 'Host left — returning to lobby...' : 'Room closed';
    showToast(msg);
    setTimeout(() => {
      // After a game: the session page, or "Good game." (lc-room.js).
      if (window.LCRoom?.endOfNight?.({ exitUrl: doorUrl(), homeUrl: HOME_URL, signedIn: signedIn() })) {
        hibernateEmulator();
        hideToolbar();
        return;
      }
      window.location.href = exitUrl();
    }, 2000);
  };

  // ── ROM Sharing ──────────────────────────────────────────────────────

  const onRomSharingUpdated = (data) => {
    if (!_ROM_SHARING_FEATURE) return;
    const wasEnabled = _romSharingEnabled;
    _romSharingEnabled = !!data.romSharing;
    console.log('[play] rom-sharing-updated:', _romSharingEnabled);

    if (!isHost) {
      if (_romSharingEnabled && !wasEnabled) showToast('Host is sharing their ROM');
      if (!_romSharingEnabled && wasEnabled) showToast('Host stopped sharing their ROM');
    }

    // Host disabled sharing — pause transfer but KEEP chunks
    if (wasEnabled && !_romSharingEnabled) {
      if (_romTransferState === 'receiving' || _romTransferState === 'resuming') {
        if (_romTransferDC) {
          try {
            _romTransferDC.close();
          } catch (_) {}
          _romTransferDC = null;
        }
        stopStallTimer();
        clearTimeout(_romTransferResumeTimer);
        _romTransferResumeTimer = null;
        _romTransferState = 'paused';
      }
      cleanupPreGameConnections();
    }

    // Host re-enabled sharing — resume if we have cached progress
    if (!isHost && _romSharingEnabled && !wasEnabled && _romSharingDecision === 'accepted' && !_romBlob) {
      if (_romTransferState === 'paused' && _romTransferBytesReceived > 0) {
        console.log('[play] ROM sharing re-enabled — resuming from offset', _romTransferBytesReceived);
        _romTransferState = 'resuming';
        requestResumeTransfer();
      } else if (_romTransferState === 'idle') {
        console.log('[play] ROM sharing re-enabled — starting fresh transfer');
        _romTransferState = 'resuming';
        requestResumeTransfer();
      }
    }

    updateRomSharingUI();

    if (isHost && lastUsersData) {
      updateStartButton(lastUsersData.players || {});
    }
  };

  const _isKnownPeerSid = (sid) => {
    if (!lastUsersData?.players) return false;
    return Object.values(lastUsersData.players).some((p) => p.socketId === sid);
  };

  const onDataMessage = (data) => {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
    // Host broadcasts mode selection to guests pre-game
    if (data.type === 'mode-select' && !isHost && data.mode) {
      const incoming = normalizeMode(data.mode);
      if (incoming !== 'rollback' && incoming !== 'streaming') return;
      mode = incoming;
      const modeSel = document.getElementById('mode-select');
      if (modeSel) modeSel.value = mode;
      updateRomSharingUI();
      renderStreamedGuest();
      if (lastUsersData) updateStartButton(lastUsersData.players || {});
      if (mode !== 'streaming' && !isHost && !isSpectator) {
        releaseUnsupportedPlayer("The host switched to rollback, which this browser can't run — you're now watching.");
      }
    }
    if (data.type === 'rom-accepted' && isHost && _romSharingEnabled && data.sender) {
      if (typeof data.sender !== 'string' || !_isKnownPeerSid(data.sender)) return;
      // Use engine's peer connection if available, otherwise pre-game connection
      if (engine?.getPeerConnection?.(data.sender)) {
        console.log('[play] peer', data.sender, 'accepted ROM sharing (via engine)');
        startRomTransferTo(data.sender);
      } else {
        console.log('[play] peer', data.sender, 'accepted ROM sharing (pre-game)');
        startPreGameRomTransfer(data.sender);
      }
    }
  };

  const toggleRomSharing = () => {
    const cb = document.getElementById('opt-rom-sharing');
    if (!cb) return;
    const enabled = cb.checked;
    if (enabled && !_romBlob) {
      cb.checked = false;
      showToast('Load a ROM file before sharing');
      return;
    }
    socket.emit('rom-sharing-toggle', { enabled });
    // If disabling, close any active rom-transfer DataChannels
    if (!enabled) {
      for (const sid of Object.keys(_romTransferDCs)) {
        try {
          _romTransferDCs[sid].close();
        } catch (_) {}
      }
      _romTransferDCs = {};
      cleanupPreGameConnections();
    }
  };

  const updateRomSharingUI = () => {
    const romDrop = document.getElementById('rom-drop');
    const prompt = document.getElementById('rom-sharing-prompt');
    const progress = document.getElementById('rom-transfer-progress');
    const retryBtn = document.getElementById('rom-transfer-retry');

    if (isHost) return;
    if (isSpectator) return;

    // Streaming guests don't load a ROM — host streams video. Hide the drop
    // zone and any sharing UI; they just wait for the host to start.
    if (mode === 'streaming') {
      if (romDrop) romDrop.style.display = 'none';
      if (prompt) prompt.hidden = true;
      if (progress) progress.hidden = true;
      if (retryBtn) retryBtn.hidden = true;
      return;
    }

    console.log(
      `[play] updateRomSharingUI: enabled=${_romSharingEnabled}` +
        ` decision=${_romSharingDecision} state=${_romTransferState}` +
        ` hasRom=${!!_romBlob}`,
    );

    // Hide retry button by default — only shown in paused state
    if (retryBtn) retryBtn.hidden = true;

    if (_romSharingEnabled && _romSharingDecision === null && !_romBlob) {
      // Show ROM drop zone with compact "accept from host" option below
      if (romDrop) romDrop.style.display = '';
      if (prompt) prompt.hidden = false;
      if (progress) progress.hidden = true;
    } else if (_romTransferState === 'receiving') {
      // Transfer in progress — show progress bar
      if (romDrop) romDrop.style.display = 'none';
      if (prompt) prompt.hidden = true;
      if (progress) progress.hidden = false;
    } else if (_romTransferState === 'paused') {
      // Paused — show progress bar with retry button
      if (romDrop) romDrop.style.display = 'none';
      if (prompt) prompt.hidden = true;
      if (progress) progress.hidden = false;
      if (retryBtn) retryBtn.hidden = false;
      const text = document.getElementById('rom-progress-text');
      if (text && _romTransferHeader) {
        const pct = Math.round((_romTransferBytesReceived / _romTransferHeader.size) * 100);
        text.textContent = `ROM transfer paused — ${pct}% received`;
      } else if (text) {
        text.textContent = 'ROM transfer failed';
      }
    } else if (_romTransferState === 'resuming') {
      // Resuming — show progress bar with reconnecting text
      if (romDrop) romDrop.style.display = 'none';
      if (prompt) prompt.hidden = true;
      if (progress) progress.hidden = false;
      const text = document.getElementById('rom-progress-text');
      if (text) text.textContent = 'ROM transfer reconnecting...';
    } else if (_romTransferState === 'complete' || (_romSharingDecision === 'accepted' && _romBlob)) {
      // Transfer complete
      if (romDrop) {
        romDrop.style.display = '';
        romDrop.classList.add('loaded');
      }
      if (prompt) prompt.hidden = true;
      if (progress) progress.hidden = true;
    } else {
      // Default: show normal drop zone
      if (romDrop) romDrop.style.display = '';
      if (prompt) prompt.hidden = true;
      if (progress) progress.hidden = true;
    }
  };

  const findHostSid = () => {
    if (!lastUsersData?.players) return null;
    const players = lastUsersData.players;
    for (const pid in players) {
      if (players[pid].slot === 0) return players[pid].socketId;
    }
    return null;
  };

  const acceptRomSharing = () => {
    _preloadAudioCtx(); // gesture — unlock audio for mobile guests
    crumb('rom-sharing-accept');
    _romSharingDecision = 'accepted';
    _romTransferChunks = [];
    _romTransferHeader = null;
    _romTransferBytesReceived = 0;
    _romTransferRetries = 0;
    _romTransferState = 'resuming';
    updateRomSharingUI();

    // Pre-game: initiate early ROM transfer via standalone WebRTC connection
    if (!gameRunning) {
      console.log('[play] ROM sharing accepted pre-game — requesting early transfer');
      registerRomSignalHandler();
      requestResumeTransfer();
      return;
    }

    // Mid-game join: start engine in connect-only mode to get WebRTC
    if (!engine && gameRunning) {
      initEngine();
      waitForDCAndSendRomAccepted();
      return;
    }

    // Engine exists with open DataChannel: signal immediately
    if (engine?.getPeerConnection) {
      const hostSid = findHostSid();
      if (hostSid) {
        const peers = KNState.peers || {};
        const hostPeer = peers[hostSid];
        if (hostPeer?.dc?.readyState === 'open') {
          hostPeer.dc.send(JSON.stringify({ type: 'rom-accepted' }));
          return;
        }
      }
    }
    // Fallback: Socket.IO data-message
    socket.emit('data-message', { type: 'rom-accepted', sender: socket.id });
  };

  const waitForDCAndSendRomAccepted = () => {
    if (_romAcceptPollInterval) clearInterval(_romAcceptPollInterval);
    _romAcceptPollInterval = setInterval(() => {
      const hostSid = findHostSid();
      if (!hostSid) return;
      const peers = KNState.peers || {};
      const hostPeer = peers[hostSid];
      if (hostPeer?.dc?.readyState === 'open') {
        clearInterval(_romAcceptPollInterval);
        _romAcceptPollInterval = null;
        console.log('[play] DC open to host — sending rom-accepted');
        hostPeer.dc.send(JSON.stringify({ type: 'rom-accepted' }));
      }
    }, 200);
    setTimeout(() => {
      if (_romAcceptPollInterval) {
        clearInterval(_romAcceptPollInterval);
        _romAcceptPollInterval = null;
        // DC didn't open in time — fall back to Socket.IO with retry logic
        if (_romTransferState === 'resuming' && !_romBlob) {
          console.log('[play] waitForDCAndSendRomAccepted timed out — falling back to Socket.IO');
          requestResumeTransfer();
        }
      }
    }, 15000);
  };

  const declineRomSharing = () => {
    crumb('rom-sharing-decline');
    _romSharingDecision = 'declined';
    updateRomSharingUI();
  };

  const cancelRomTransfer = () => {
    _romTransferState = 'idle';
    if (_romTransferDC) {
      try {
        _romTransferDC.close();
      } catch (_) {}
      _romTransferDC = null;
    }
    clearTimeout(_romTransferStallTimer);
    _romTransferStallTimer = null;
    clearTimeout(_romTransferResumeTimer);
    _romTransferResumeTimer = null;
    if (_romAcceptPollInterval) {
      clearInterval(_romAcceptPollInterval);
      _romAcceptPollInterval = null;
    }
    _romTransferChunks = [];
    _romTransferHeader = null;
    _romTransferBytesReceived = 0;
    _romTransferRetries = 0;
    cleanupPreGameConnections();
    updateRomSharingUI();
    setRomTransferState('idle');
  };

  const retryRomTransfer = () => {
    if (_romTransferState !== 'paused' && _romTransferState !== 'idle') return;
    _romTransferRetries = 0;
    _romTransferState = 'resuming';
    updateRomSharingUI();
    setRomTransferState('retrying', 'Retrying ROM transfer…');
    requestResumeTransfer();
  };

  const resetRomTransfer = () => {
    // Game-end cleanup — same as cancel but no toast, also closes sender DCs
    _romTransferState = 'idle';
    if (_romTransferDC) {
      try {
        _romTransferDC.close();
      } catch (_) {}
      _romTransferDC = null;
    }
    for (const sid of Object.keys(_romTransferDCs)) {
      try {
        _romTransferDCs[sid].close();
      } catch (_) {}
    }
    _romTransferDCs = {};
    clearTimeout(_romTransferStallTimer);
    _romTransferStallTimer = null;
    clearTimeout(_romTransferResumeTimer);
    _romTransferResumeTimer = null;
    if (_romAcceptPollInterval) {
      clearInterval(_romAcceptPollInterval);
      _romAcceptPollInterval = null;
    }
    _romTransferChunks = [];
    _romTransferHeader = null;
    _romTransferBytesReceived = 0;
    _romTransferRetries = 0;
  };

  // ── Pre-game ROM Preloading ─────────────────────────────────────────

  const registerRomSignalHandler = () => {
    if (_romSignalHandler) return;
    _romSignalHandler = async (data) => {
      const remoteSid = data.sender;
      if (!remoteSid) return;

      if (data.offer && !isHost) {
        // Guest: received offer from host for ROM preload
        const ICE = window._iceServers || KNState.DEFAULT_ICE_SERVERS;
        if (_preGamePC) {
          try {
            _preGamePC.close();
          } catch (_) {}
        }
        _preGamePC = new RTCPeerConnection({ iceServers: ICE });

        _preGamePC.onicecandidate = (e) => {
          if (e.candidate) {
            socket.emit('rom-signal', { target: remoteSid, candidate: e.candidate });
          }
        };

        _preGamePC.ondatachannel = (e) => {
          if (e.channel.label === 'rom-transfer') {
            onExtraDataChannel(remoteSid, e.channel);
          }
        };

        await _preGamePC.setRemoteDescription(data.offer);
        const answer = await _preGamePC.createAnswer();
        await _preGamePC.setLocalDescription(answer);
        socket.emit('rom-signal', { target: remoteSid, answer: _preGamePC.localDescription });
      }

      if (data.answer && isHost) {
        const pc = _preGamePCs[remoteSid];
        if (pc) {
          await pc.setRemoteDescription(data.answer);
        }
      }

      if (data.candidate) {
        const targetPC = isHost ? _preGamePCs[remoteSid] : _preGamePC;
        if (targetPC) {
          try {
            await targetPC.addIceCandidate(data.candidate);
          } catch (_) {}
        }
      }
    };
    socket.on('rom-signal', _romSignalHandler);
  };

  const startPreGameRomTransfer = async (peerSid) => {
    if (!_romBlob || !isHost) return;
    if (_romBlob.size > ROM_MAX_SIZE) {
      console.log('[play] ROM too large to share:', _romBlob.size);
      return;
    }

    registerRomSignalHandler();

    const ICE = window._iceServers || KNState.DEFAULT_ICE_SERVERS;
    const pc = new RTCPeerConnection({ iceServers: ICE });
    _preGamePCs[peerSid] = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit('rom-signal', { target: peerSid, candidate: e.candidate });
      }
    };

    // Create rom-transfer DataChannel (same pattern as startRomTransferTo)
    const dc = pc.createDataChannel('rom-transfer', { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = 256 * 1024;
    _romTransferDCs[peerSid] = dc;

    dc.onopen = () => {
      console.log('[play] pre-game rom-transfer DC open to', peerSid);
      // Always wait for receiver's rom-resume message with offset.
    };
    dc.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'rom-resume' && msg.offset >= 0) {
            console.log('[play] pre-game ROM resume from offset', msg.offset);
            sendRomOverChannel(dc, peerSid, msg.offset);
          }
        } catch (_) {}
      }
    };
    dc.onclose = () => {
      delete _romTransferDCs[peerSid];
      if (_preGamePCs[peerSid]) {
        try {
          _preGamePCs[peerSid].close();
        } catch (_) {}
        delete _preGamePCs[peerSid];
      }
    };
    dc.onerror = () => {
      delete _romTransferDCs[peerSid];
      if (_preGamePCs[peerSid]) {
        try {
          _preGamePCs[peerSid].close();
        } catch (_) {}
        delete _preGamePCs[peerSid];
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('rom-signal', { target: peerSid, offer: pc.localDescription });
  };

  const cleanupPreGameConnections = () => {
    if (_romSignalHandler) {
      socket.off('rom-signal', _romSignalHandler);
      _romSignalHandler = null;
    }
    if (_preGamePC) {
      try {
        _preGamePC.close();
      } catch (_) {}
      _preGamePC = null;
    }
    for (const sid of Object.keys(_preGamePCs)) {
      try {
        _preGamePCs[sid].close();
      } catch (_) {}
    }
    _preGamePCs = {};
  };

  // ── ROM Transfer: Host sending ──────────────────────────────────────

  const startRomTransferTo = (peerSid) => {
    // A server with ROM sharing off never sends a ROM, on any connection.
    if (!_ROM_SHARING_FEATURE || !_romBlob || !isHost) return;
    if (_romBlob.size > ROM_MAX_SIZE) {
      console.log('[play] ROM too large to share:', _romBlob.size);
      return;
    }
    const pc = engine?.getPeerConnection?.(peerSid) ?? null;
    if (!pc) {
      console.log('[play] no peer connection for', peerSid);
      return;
    }

    const dc = pc.createDataChannel('rom-transfer', { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = 256 * 1024;
    _romTransferDCs[peerSid] = dc;

    dc.onopen = () => {
      console.log('[play] rom-transfer DC open to', peerSid);
      // Always wait for receiver's rom-resume message with offset.
      // This prevents double-sending when the guest also signals rom-resume.
    };
    dc.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'rom-resume' && msg.offset >= 0) {
            console.log('[play] ROM resume requested from offset', msg.offset);
            sendRomOverChannel(dc, peerSid, msg.offset);
          }
        } catch (_) {}
      }
    };
    dc.onclose = () => {
      delete _romTransferDCs[peerSid];
    };
    dc.onerror = (e) => {
      console.log('[play] rom-transfer DC error:', peerSid, e);
      delete _romTransferDCs[peerSid];
    };
  };

  const sendRomOverChannel = (dc, peerSid, startOffset) => {
    const romName = _safeGet('localStorage', 'kaillera-rom-name') || 'rom.z64';

    if (!startOffset) {
      // Fresh transfer: send header first
      const header = { type: 'rom-header', name: romName, size: _romBlob.size };
      if (_romHash) header.hash = _romHash;
      dc.send(JSON.stringify(header));
    }

    const reader = new FileReader();
    reader.onload = () => {
      const buffer = reader.result;
      let offset = startOffset || 0;
      let chunkIndex = Math.floor(offset / ROM_CHUNK_SIZE);
      let backpressureRetries = 0;
      const MAX_BACKPRESSURE_RETRIES = 3;

      const sendNextChunk = () => {
        if (dc.readyState !== 'open') {
          console.log('[play] ROM send: DC closed at offset', offset);
          return;
        }
        while (offset < buffer.byteLength) {
          if (dc.bufferedAmount > ROM_BUFFER_THRESHOLD) {
            backpressureRetries = 0;
            waitForDrain();
            return;
          }
          const end = Math.min(offset + ROM_CHUNK_SIZE, buffer.byteLength);
          try {
            dc.send(buffer.slice(offset, end));
          } catch (err) {
            console.log(
              '[play] ROM send error at chunk',
              chunkIndex,
              'offset',
              offset,
              'buffered',
              dc.bufferedAmount,
              'state',
              dc.readyState,
              err,
            );
            retryChunk(offset, end, 0);
            return;
          }
          offset = end;
          chunkIndex++;
        }
        // All chunks sent
        dc.send(JSON.stringify({ type: 'rom-complete' }));
        console.log('[play] ROM transfer complete to', peerSid);
      };

      const waitForDrain = () => {
        const drainTimeout = setTimeout(() => {
          dc.onbufferedamountlow = null;
          if (dc.readyState !== 'open') return;
          if (dc.bufferedAmount <= ROM_BUFFER_THRESHOLD) {
            sendNextChunk();
          } else {
            backpressureRetries++;
            if (backpressureRetries >= MAX_BACKPRESSURE_RETRIES) {
              console.log(
                '[play] ROM send: backpressure timeout after',
                MAX_BACKPRESSURE_RETRIES,
                'retries at offset',
                offset,
              );
              setRomTransferState('failed', 'ROM transfer failed — load ROM manually');
              return;
            }
            console.log('[play] ROM send: backpressure retry', backpressureRetries);
            waitForDrain();
          }
        }, 1000);

        dc.onbufferedamountlow = () => {
          clearTimeout(drainTimeout);
          dc.onbufferedamountlow = null;
          backpressureRetries = 0;
          sendNextChunk();
        };
      };

      const retryChunk = (chunkStart, chunkEnd, attempt) => {
        if (attempt >= 3) {
          console.log('[play] ROM send: chunk retry exhausted at offset', chunkStart);
          setRomTransferState('failed', 'ROM transfer failed — load ROM manually');
          return;
        }
        setTimeout(() => {
          if (dc.readyState !== 'open') return;
          try {
            dc.send(buffer.slice(chunkStart, chunkEnd));
            offset = chunkEnd;
            chunkIndex++;
            sendNextChunk();
          } catch (err) {
            console.log('[play] ROM send: retry', attempt + 1, 'failed:', err);
            retryChunk(chunkStart, chunkEnd, attempt + 1);
          }
        }, 500);
      };

      sendNextChunk();
    };
    reader.readAsArrayBuffer(_romBlob);
  };

  // ── ROM Transfer: Joiner receiving ──────────────────────────────────

  const onExtraDataChannel = (remoteSid, channel) => {
    if (channel.label !== 'rom-transfer') return;
    if (!_ROM_SHARING_FEATURE || _romSharingDecision !== 'accepted') {
      channel.close();
      return;
    }

    console.log('[play] received rom-transfer DataChannel from', remoteSid);
    _romTransferDC = channel;
    channel.binaryType = 'arraybuffer';

    if (_romTransferState === 'resuming' || _romTransferState === 'paused') {
      // Resume: keep cached chunks
      clearTimeout(_romTransferResumeTimer);
      _romTransferResumeTimer = null;
      console.log('[play] resuming ROM transfer from offset', _romTransferBytesReceived);
    } else {
      // Fresh transfer: clear any stale state
      _romTransferChunks = [];
      _romTransferHeader = null;
      _romTransferBytesReceived = 0;
      _romTransferRetries = 0;
    }

    _romTransferState = 'receiving';

    // Always tell the host where to start sending from.
    // offset 0 = fresh (host sends header + all chunks)
    // offset N = resume (host sends chunks from N, no header)
    const resumeOffset = _romTransferBytesReceived;
    const sendResumeMsg = () => {
      console.log('[play] sending rom-resume offset', resumeOffset);
      channel.send(JSON.stringify({ type: 'rom-resume', offset: resumeOffset }));
    };
    if (channel.readyState === 'open') {
      sendResumeMsg();
    } else {
      channel.onopen = sendResumeMsg;
    }

    _romTransferLastChunkAt = Date.now();
    resetStallTimer();

    channel.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'rom-header') {
            if (msg.size > ROM_MAX_SIZE) {
              setRomTransferState('failed', 'ROM too large — loading manually');
              channel.close();
              cancelRomTransfer();
              return;
            }
            // If header differs from cached (host changed ROM), clear chunks
            if (_romTransferHeader && (msg.hash !== _romTransferHeader.hash || msg.size !== _romTransferHeader.size)) {
              console.log('[play] ROM changed — clearing cached chunks');
              _romTransferChunks = [];
              _romTransferBytesReceived = 0;
            }
            _romTransferHeader = msg;
            if (_romTransferBytesReceived === 0) {
              updateRomProgress(0, msg.size);
            }
          } else if (msg.type === 'rom-complete') {
            stopStallTimer();
            _romTransferState = 'complete';
            finishRomTransfer();
          }
        } catch (_) {}
      } else if (e.data instanceof ArrayBuffer) {
        _romTransferChunks.push(new Uint8Array(e.data));
        _romTransferBytesReceived += e.data.byteLength;
        if (_romTransferBytesReceived > ROM_MAX_SIZE) {
          setRomTransferState('failed', 'ROM transfer too large — aborting');
          channel.close();
          cancelRomTransfer();
          return;
        }
        if (_romTransferHeader && _romTransferBytesReceived > _romTransferHeader.size * 1.1) {
          setRomTransferState('failed', 'ROM transfer size mismatch — aborting');
          channel.close();
          cancelRomTransfer();
          return;
        }
        _romTransferLastChunkAt = Date.now();
        resetStallTimer();
        if (_romTransferHeader) {
          updateRomProgress(_romTransferBytesReceived, _romTransferHeader.size);
        }
      }
    };

    channel.onclose = () => {
      if (_romTransferState === 'receiving') {
        _romTransferDC = null;
        stopStallTimer();
        _romTransferRetries++;
        _romTransferState = 'paused';
        console.log('[play] ROM transfer DC closed, retry', _romTransferRetries, '/ 3');

        if (_romTransferRetries <= 3 && _romTransferBytesReceived > 0) {
          setRomTransferState('retrying', `ROM transfer interrupted — retry ${_romTransferRetries}/3`);
          // Auto-retry after backoff
          _romTransferResumeTimer = setTimeout(() => {
            if (_romTransferState !== 'paused') return;
            _romTransferState = 'resuming';
            updateRomSharingUI();
            requestResumeTransfer();
          }, 2000);
        } else if (_romTransferRetries > 3) {
          setRomTransferState('stalled', 'ROM transfer stalled — cancel or wait for host');
        }
        updateRomSharingUI();
      }
    };

    updateRomSharingUI();
  };

  const requestResumeTransfer = () => {
    // Re-request transfer from host via Socket.IO
    socket.emit('data-message', { type: 'rom-accepted', sender: socket.id });
    // Timeout: if no DC arrives in 15s, fall back to paused
    _romTransferResumeTimer = setTimeout(() => {
      if (_romTransferState !== 'resuming') return;
      _romTransferState = 'paused';
      _romTransferRetries++;
      console.log('[play] ROM resume timed out, retry', _romTransferRetries);
      if (_romTransferRetries <= 3) {
        setRomTransferState('retrying', 'ROM transfer resume timed out — will retry');
        // Schedule another attempt
        _romTransferResumeTimer = setTimeout(() => {
          if (_romTransferState !== 'paused') return;
          _romTransferState = 'resuming';
          updateRomSharingUI();
          requestResumeTransfer();
        }, 2000);
      } else {
        setRomTransferState('stalled', 'ROM transfer stalled — cancel or wait for host');
      }
      updateRomSharingUI();
    }, 15000);
  };

  const resetStallTimer = () => {
    clearTimeout(_romTransferStallTimer);
    _romTransferStallTimer = setTimeout(onStallTimeout, 10000);
  };

  const stopStallTimer = () => {
    clearTimeout(_romTransferStallTimer);
    _romTransferStallTimer = null;
  };

  const onStallTimeout = () => {
    if (_romTransferState !== 'receiving') return;
    console.log('[play] ROM transfer stalled — no chunks for 10s');
    // Close DC — onclose will transition to paused
    if (_romTransferDC) {
      try {
        _romTransferDC.close();
      } catch (_) {}
    }
  };

  const updateRomProgress = (received, total) => {
    const bar = document.getElementById('rom-progress-bar');
    const text = document.getElementById('rom-progress-text');
    const pct = total > 0 ? Math.round((received / total) * 100) : 0;
    if (bar) bar.style.width = `${pct}%`;
    if (text) {
      const recMB = (received / (1024 * 1024)).toFixed(1);
      const totMB = (total / (1024 * 1024)).toFixed(1);
      text.textContent = `Receiving ROM... ${pct}% (${recMB} / ${totMB} MB)`;
    }
    setRomTransferState('receiving');
  };

  // P1-5: Single source of truth for ROM transfer status. Replaces the 11+
  // separate showToast calls that flashed during a transfer. The persistent
  // progress UI updates its text/border/buttons in place instead of a stream
  // of disappearing toasts.
  // States: 'receiving', 'paused', 'retrying', 'stalled', 'failed', 'idle'
  const setRomTransferState = (state, message) => {
    const wrap = document.getElementById('rom-transfer-progress');
    const text = document.getElementById('rom-progress-text');
    const retryBtn = document.getElementById('rom-transfer-retry');
    const cancelBtn = document.getElementById('rom-transfer-cancel');
    if (!wrap) return;

    if (state === 'idle') {
      wrap.hidden = true;
      wrap.style.borderColor = '';
      return;
    }

    wrap.hidden = false;
    if (message && text) text.textContent = message;

    // Border color hint by severity (uses inline style so it overrides
    // whatever the existing CSS sets without needing a new class).
    const borderColor =
      state === 'failed'
        ? '#e74c3c'
        : state === 'stalled' || state === 'paused'
          ? '#f5c542'
          : state === 'retrying'
            ? '#4a9eff'
            : '';
    wrap.style.borderColor = borderColor;

    // Retry button visible only when the user can act on it
    if (retryBtn) retryBtn.hidden = !(state === 'failed' || state === 'stalled');
    // Cancel button always visible while a transfer state exists
    if (cancelBtn) cancelBtn.hidden = false;
  };

  const finishRomTransfer = () => {
    let totalSize = 0;
    for (const chunk of _romTransferChunks) {
      totalSize += chunk.byteLength;
    }

    if (_romTransferHeader && _romTransferHeader.size !== totalSize) {
      setRomTransferState('failed', 'ROM transfer size mismatch — load manually');
      _romTransferState = 'idle';
      _romTransferChunks = [];
      updateRomSharingUI();
      return;
    }

    const blob = new Blob(_romTransferChunks);
    const displayName = _romTransferHeader?.name ?? 'rom.z64';
    const expectedHash = _romTransferHeader?.hash ?? null;

    _romBlob = blob;
    _romSource = 'p2p';
    _romName = displayName;
    _romSize = blob.size;
    if (_romBlobUrl) URL.revokeObjectURL(_romBlobUrl);
    _romBlobUrl = URL.createObjectURL(blob);
    window.EJS_gameUrl = _romBlobUrl;
    // Cache received ROM so guests auto-load on future joins without re-downloading
    _safeSet('localStorage', 'kaillera-rom-name', displayName);
    cacheRom(blob, { name: displayName, source: 'p2p' });

    _romTransferState = 'complete';
    _romTransferChunks = [];
    _romTransferDC = null;

    // Use the host's hash directly — the bytes are verified identical (size check
    // passed) and recomputing locally can produce a different hash if the host
    // uses SHA-256 (HTTPS/localhost) while the guest uses FNV-1a (HTTP LAN IP).
    if (expectedHash) {
      discardHibernatedEmulatorForRomChange(expectedHash);
      _romHash = expectedHash;
      _gameId = _gameIdFromHash(expectedHash);
      KNState.romHash = expectedHash;
      KNState.gameId = _gameId;
      window.EJS_gameID = expectedHash;
      afterRomTransferComplete(displayName);
    } else {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const hash = await hashArrayBuffer(reader.result);
          discardHibernatedEmulatorForRomChange(hash);
          _romHash = hash;
          _romMeta = window.KNShared?.romMeta?.(reader.result) || null;
          _gameId = _gameIdFromHash(_romHash);
          KNState.romHash = _romHash;
          KNState.gameId = _gameId;
          window.EJS_gameID = _romHash;
        } catch (_) {}
        afterRomTransferComplete(displayName);
      };
      reader.readAsArrayBuffer(blob);
    }
  };

  const afterRomTransferComplete = (displayName) => {
    console.log('[play] ROM transfer complete:', displayName);
    notifyRomReady();

    // Update drop zone to show loaded state
    const romDrop = document.getElementById('rom-drop');
    const statusEl = document.getElementById('rom-status');
    if (romDrop) romDrop.classList.add('loaded');
    if (statusEl) _setRomStatus(`Loaded: ${displayName} (from host)`);

    updateRomSharingUI();

    // If game is running and we were waiting for the ROM (connect-only mode),
    // hide overlay, show toolbar, and boot the emulator
    if (gameRunning && !window.EJS_emulator && (isHost || mode !== 'rollback')) {
      hideOverlay();
      showToolbar();
      bootEmulator();
    }
    // If we were in a pending late-join, dismiss the prompt
    if (_pendingLateJoin) {
      crumb('rom-transfer-complete-late-join');
      dismissLateJoinPrompt();
    }

    // Success — clear the persistent transfer status. The rom-status (above
    // the progress UI) already shows "Loaded: <name>" so the user knows.
    setRomTransferState('idle');

    // Clean up pre-game WebRTC connections (ROM delivered, no longer needed)
    cleanupPreGameConnections();
  };

  const notifyRomReady = () => {
    // Loaded, but not theirs to play until they tick "I'm using my own copy".
    if (ownCopyMissing()) {
      renderOwnCopy();
      refreshReadiness();
      return;
    }
    if (socket?.connected) {
      socket.emit('rom-ready', {
        ready: true,
        hash: _romHash || undefined,
        name: _romName || _safeGet('localStorage', 'kaillera-rom-name') || undefined,
        size: _romSize ?? _romBlob?.size ?? undefined,
        // The room keeps the host's: it's what the room is playing.
        meta: _romMeta
          ? {
              name: _romMeta.name.slice(0, 32),
              code: _romMeta.code,
              region: _romMeta.region,
              version: _romMeta.version,
            }
          : undefined,
      });
      if (!_funnelRomLoadedSent) {
        _funnelRomLoadedSent = true;
        KNEvent('rom_loaded', '', { bytes: _romBlob?.size || 0 });
      }
      // Let the lobby settle (ROM line, slot status) before the tutorial covers it.
      setTimeout(maybeKeysTutorial, 600);
    }
  };

  const onUnhandledEngineMessage = (remoteSid, msg) => {
    if (msg.type === 'rom-accepted' && isHost && _romSharingEnabled) {
      console.log('[play] peer', remoteSid, 'accepted ROM sharing');
      startRomTransferTo(remoteSid);
    }
  };

  const destroyEmulator = () => {
    console.log('[play] destroyEmulator:', `EJS=${!!window.EJS_emulator}`);
    _emulatorBootInFlight = false;
    window.KNEmulatorResumeContext = null;
    const emu = window.EJS_emulator;
    if (emu) {
      // EmulatorJS saves the game's own save only on its timer and its exit
      // event, and this skips exit: write it before the instance goes away.
      window.KNCore?.flushCartridgeSave?.(emu);
      // Stop the Emscripten main loop to prevent stale rAF callbacks
      // from interfering with the next EmulatorJS instance.
      try {
        const mod = emu.gameManager?.Module;
        if (mod?.pauseMainLoop) mod.pauseMainLoop();
      } catch (_) {}
      // Close ALL emulator AudioContexts to stop lingering audio.
      // The netplay engine's stop() handles its custom audio pipeline;
      // this catches the EJS/SDL2 and OpenAL AudioContexts.
      try {
        const gm = emu.gameManager;
        if (gm?.Module) {
          if (gm.Module.SDL2?.audioContext) {
            gm.Module.SDL2.audioContext.close();
          }
          // OpenAL AudioContexts — lockstep overrides resume() to a no-op
          // to prevent auto-resuming during gameplay. Restore it before closing
          // so mobile WebKit can properly release the audio resources.
          if (gm.Module.AL?.contexts) {
            for (const [id, ctx] of Object.entries(gm.Module.AL.contexts)) {
              if (!ctx) continue;
              // Stop all OpenAL sources before restoring resume() —
              // during lockstep the emulator may set sources to PLAYING
              // even though the context was suspended. Restoring resume()
              // with active sources can briefly play stale audio on mobile.
              if (ctx.sources && gm.Module.AL.setSourceState) {
                for (const [sid, src] of Object.entries(ctx.sources)) {
                  if (src?.state === 0x1012) {
                    try {
                      gm.Module.AL.setSourceState(src, 0x1014);
                    } catch (_) {}
                  }
                }
              }
              if (ctx.audioCtx) {
                try {
                  // Restore native resume() if it was monkey-patched
                  const proto = AudioContext.prototype || webkitAudioContext.prototype;
                  if (proto?.resume) {
                    ctx.audioCtx.resume = proto.resume;
                  }
                  ctx.audioCtx.close();
                } catch (_) {}
              }
            }
          }
        }
      } catch (_) {}
    }
    // Note: fetch/XHR intercepts from core-redirector stay active for the
    // page lifetime — game restart needs them to redirect the core download.

    // Wipe EmulatorJS from the DOM entirely — clean slate for next game
    const gameEl = document.getElementById('game');
    if (gameEl) gameEl.innerHTML = '';
    window.EJS_emulator = undefined;

    try {
      delete window.EJS_emulator;
    } catch (_) {}

    // Revoke the consumed blob URL — bootEmulator() will create a fresh one
    if (_romBlobUrl) {
      URL.revokeObjectURL(_romBlobUrl);
      _romBlobUrl = null;
    }
  };

  const discardHibernatedEmulatorForRomChange = (nextHash) => {
    if (!_hibernated) return;
    if (nextHash && _hibernatedRomHash === nextHash) return;
    console.log(
      '[play] ROM changed while emulator hibernated, destroying old core',
      `${_hibernatedRomHash?.substring(0, 16) || 'unknown'} -> ${nextHash?.substring(0, 16) || 'none'}`,
    );
    destroyEmulator();
    _hibernated = false;
    _hibernatedRomHash = null;
  };

  const markSameRomEmulatorResume = (reason) => {
    const mod = window.EJS_emulator?.gameManager?.Module;
    window.KNEmulatorResumeContext = {
      reused: true,
      sameRom: true,
      mode,
      matchId: window.KNState?.matchId || null,
      romHash: _romHash || null,
      coreFrame: mod?._get_current_frame_count?.() ?? null,
      reason,
      at: Date.now(),
    };
  };

  const hibernateEmulator = () => {
    const emu = window.EJS_emulator;
    if (!emu) return;
    console.log('[play] hibernateEmulator: pausing + hiding');

    const mod = emu.gameManager?.Module;
    if (mod) {
      // Establish a known paused state. stopSync() restores native rAF but
      // never resumes the Emscripten main loop — it's left in limbo (not
      // paused, not running). Calling pauseMainLoop() here gives the next
      // engine start a known state to resume from.
      try {
        mod.pauseMainLoop();
      } catch (_) {}

      // Suspend (not close) OpenAL AudioContexts — lockstep monkey-patches
      // resume() to a no-op, so just suspend without touching resume here.
      // wakeEmulator() will restore native resume() and call it.
      if (mod.AL?.contexts) {
        for (const ctx of Object.values(mod.AL.contexts)) {
          if (ctx?.audioCtx && ctx.audioCtx.state !== 'closed') {
            try {
              ctx.audioCtx.suspend();
            } catch (_) {}
          }
        }
      }

      // Suspend SDL2 AudioContext if present
      if (mod.SDL2?.audioContext && mod.SDL2.audioContext.state !== 'closed') {
        try {
          mod.SDL2.audioContext.suspend();
        } catch (_) {}
      }
    }

    // Hide the game div contents
    const gameEl = document.getElementById('game');
    if (gameEl) gameEl.style.display = 'none';

    _hibernated = true;
    _hibernatedRomHash = _romHash;
  };

  const wakeEmulator = () => {
    const emu = window.EJS_emulator;
    if (!emu) return;
    console.log('[play] wakeEmulator: resuming + showing');

    const mod = emu.gameManager?.Module;
    if (mod) {
      // Clear EJS_PAUSED C flag — without this, emscripten_mainloop() bails
      // at the top (retroarch.c:6126) and retro_run never executes.
      emu.paused = false;
      try {
        mod._platform_emscripten_update_window_hidden_cb?.(0);
      } catch (_) {}
      try {
        mod._toggleMainLoop?.(1);
      } catch (_) {}
      try {
        mod._cmd_unpause?.();
      } catch (_) {}

      // Don't resume the main loop here — let each engine handle it:
      // - Lockstep: enterManualMode() does pause+overrideRAF+resume, capturing
      //   the runner without EJS ever getting free frames to show its UI menus.
      // - Streaming host: initEngine() resumes explicitly after wake.

      // Restore OpenAL AudioContexts — undo lockstep's resume() monkey-patch
      // and unsuspend them so streaming's captureEmulatorAudio() finds live contexts.
      const proto = AudioContext.prototype || webkitAudioContext.prototype;
      const suspendedCtxs = [];
      if (mod.AL?.contexts) {
        for (const ctx of Object.values(mod.AL.contexts)) {
          if (ctx?.audioCtx && ctx.audioCtx.state !== 'closed') {
            try {
              if (proto.resume) ctx.audioCtx.resume = proto.resume;
              ctx.audioCtx.resume().catch(() => {});
              if (ctx.audioCtx.state !== 'running') suspendedCtxs.push(ctx.audioCtx);
            } catch (_) {}
          }
        }
      }

      // Resume SDL2 AudioContext if present
      if (mod.SDL2?.audioContext && mod.SDL2.audioContext.state !== 'closed') {
        try {
          mod.SDL2.audioContext.resume().catch(() => {});
          if (mod.SDL2.audioContext.state !== 'running') suspendedCtxs.push(mod.SDL2.audioContext);
        } catch (_) {}
      }

      // Retry suspended contexts on next user gesture (autoplay policy)
      if (suspendedCtxs.length) {
        const retryResume = () => {
          const still = suspendedCtxs.filter((c) => c.state !== 'running' && c.state !== 'closed');
          if (!still.length) {
            document.removeEventListener('click', retryResume, true);
            document.removeEventListener('keydown', retryResume, true);
            document.removeEventListener('touchstart', retryResume, true);
            return;
          }
          for (const c of still) c.resume().catch(() => {});
        };
        document.addEventListener('click', retryResume, true);
        document.addEventListener('keydown', retryResume, true);
        document.addEventListener('touchstart', retryResume, true);
      }
    }

    // Show the game div (streaming guests use #stream-overlay instead,
    // so #game stays hidden for them — see initEngine).
    const gameEl = document.getElementById('game');
    if (gameEl) gameEl.style.display = '';

    _hibernated = false;
    _hibernatedRomHash = null;
  };

  const resumeStreamingMainLoop = (reason) => {
    const mod = window.EJS_emulator?.gameManager?.Module;
    if (!mod?.resumeMainLoop) return;

    // A same-ROM switch out of lockstep leaves Emscripten paused while the
    // rAF sandbox is being restored. Pause once more after restore, then
    // resume on native rAF so stale captured runners cannot overlap with the
    // streaming loop.
    try {
      mod.pauseMainLoop?.();
    } catch (err) {
      console.warn('[play] streaming main loop pause before resume failed:', err?.message || err);
    }

    const resume = () => {
      if (window.EJS_emulator?.gameManager?.Module !== mod) return;
      try {
        mod.resumeMainLoop();
        console.log(`[play] streaming main loop resumed (${reason})`);
      } catch (err) {
        console.warn('[play] streaming main loop resume failed:', err?.message || err);
      }
    };

    const nativeRAF = window.APISandbox?.nativeRAF;
    if (typeof nativeRAF === 'function') nativeRAF(resume);
    else if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(resume);
    else setTimeout(resume, 0);
  };

  const bootEmulator = ({ forceStartOnLoad = false } = {}) => {
    if (window.__test_skipBoot) return;
    // Re-initialize EmulatorJS if it was destroyed
    if (window.EJS_emulator) {
      console.log('[play] bootEmulator: EJS already exists, skipping');
      return;
    }
    if (_emulatorBootInFlight) {
      console.log('[play] bootEmulator: boot already in flight');
      return;
    }
    if (!_romBlob && !_romBlobUrl) {
      console.log('[play] bootEmulator: no ROM loaded');
      showToast('Please load a ROM file first');
      return;
    }
    // Create a fresh blob URL — the previous one may have been revoked by
    // EmulatorJS internally or by destroyEmulator() cleanup
    if (_romBlob) {
      if (_romBlobUrl) URL.revokeObjectURL(_romBlobUrl);
      _romBlobUrl = URL.createObjectURL(_romBlob);
    }
    // Guests normally wait for the lockstep gesture prompt. When boot is
    // launched from that prompt, force EJS auto-start so the first EJS start
    // path is the same on initial boot and after a ROM swap.
    window.EJS_startOnLoaded = !!(isHost || forceStartOnLoad);
    if (!isHost && !forceStartOnLoad) {
      console.log('[play] bootEmulator: guest — waiting for gesture-gated start');
    } else if (!isHost) {
      console.log('[play] bootEmulator: guest — starting from gesture');
    }

    console.log('[play] bootEmulator: gameUrl:', _romBlobUrl.substring(0, 50));
    window.EJS_gameUrl = _romBlobUrl;
    window.EJS_gameID = _romHash || window.KNState?.romHash || 'kaillera-next';
    window.EJS_gameName = window.KNCore.cartridgeGameName(window.EJS_gameID);
    window.KNEmulatorResumeContext = null;
    KNShared.resetBootState?.();

    const matchId = KNState.matchId;
    const reportBootFailure = (message, boot) => {
      if (gameRunning && KNState.matchId === matchId && activeEmulatorBoot() === bootTrace) {
        KNEvent('wasm-fail', message, { boot }, !!probe);
      }
    };
    // Trace Apple touch devices on ordinary room links. Send each boundary
    // separately because synchronous core startup can delay the event batch.
    const probe =
      _isAppleTouch || new URLSearchParams(location.search).get('knBootProbe') === 'trace'
        ? {
            checkpoint: (phase, boot) => {
              if (gameRunning && KNState.matchId === matchId)
                KNEvent('compat', `Emulator boot: ${phase}`, { boot }, true);
            },
          }
        : undefined;
    const bootTrace = matchId ? window.KNCore?.emulatorBoot?.begin(matchId, reportBootFailure, probe) : undefined;

    // Wait for IDB cache clear (core-redirector) before loading EJS.
    // If the clear hasn't finished, EJS might use stale cached core data.
    const injectLoader = () => {
      if (botBoot?.controller.signal.aborted) return;
      bootTrace?.enter('loader-script');
      _emulatorBootInFlight = true;
      let bootDoneTimer = null;
      const markBootDone = () => {
        _emulatorBootInFlight = false;
        if (bootDoneTimer) {
          clearTimeout(bootDoneTimer);
          bootDoneTimer = null;
        }
        window.removeEventListener('kn-ejs-loader-complete', markBootDone);
        if (botBoot?.controller.signal.aborted && !_roomBotMatch && !gameRunning) destroyEmulator();
      };
      window.addEventListener('kn-ejs-loader-complete', markBootDone);
      bootDoneTimer = setTimeout(markBootDone, 30000);
      const script = document.createElement('script');
      script.src = '/static/ejs-loader.js';
      script.knEmulatorBoot = bootTrace;
      script.onload = () => {
        console.log('[play] loader.js loaded');
      };
      script.onerror = () => {
        console.log('[play] loader.js FAILED to load');
        markBootDone();
        if (botBoot?.controller.signal.aborted) return;
        // BF5: surface EJS loader failure to the user
        window.knShowError?.('Failed to load emulator \u2014 please refresh the page.');
        reportBootFailure('ejs-loader script error', bootTrace?.snapshot());
      };
      document.body.appendChild(script);
    };
    const botBoot = _roomBotMatch;
    if (window._knCoreReady) {
      // BF5: race _knCoreReady against a 15s timeout so boot doesn't hang
      // forever if /api/core-info fetch never resolves.
      let timedOut = false;
      const coreTimeout = new Promise((_, reject) =>
        setTimeout(() => {
          timedOut = true;
          reject(new Error('Core load timeout (15s)'));
        }, 15000),
      );
      Promise.race([window._knCoreReady, coreTimeout]).then(
        () => {
          bootTrace?.setCoreSetup('ready');
          injectLoader();
        },
        (err) => {
          bootTrace?.setCoreSetup(timedOut ? 'timed-out' : 'failed');
          console.warn(`[play] core-ready: ${err.message} — proceeding without cache clear`);
          injectLoader();
        },
      );
    } else {
      injectLoader();
    }
  };

  const ensureEmulatorBooted = ({ forceStartOnLoad = false } = {}) => {
    if (_hibernated && _hibernatedRomHash === _romHash) {
      markSameRomEmulatorResume('same-rom-wake');
      wakeEmulator();
      if (mode === 'streaming') resumeStreamingMainLoop('same-rom-wake');
      return;
    }
    if (_hibernated) {
      // ROM changed — the old WASM instance cannot be reused safely.
      console.log('[play] ensureEmulatorBooted: ROM changed, full restart');
      destroyEmulator();
      _hibernated = false;
      _hibernatedRomHash = null;
    }
    bootEmulator({ forceStartOnLoad });
  };

  window.KNStartEmulatorBoot = ensureEmulatorBooted;

  const setupRomDrop = () => {
    const drop = document.getElementById('rom-drop');
    if (!drop) return;

    const savedRom = _safeGet('localStorage', 'kaillera-rom-name');
    const statusEl = document.getElementById('rom-status');

    // Prevent browser from navigating to dropped files anywhere on the page
    document.body.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    document.body.addEventListener('drop', (e) => {
      e.preventDefault();
    });

    // File input fallback (click to browse)
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    // iPads and iPhones grey out file types they don't know, .z64 among them, so
    // they get no filter here; handleRomFile turns away anything else.
    if (!_isAppleTouch) fileInput.accept = ROM_EXTENSIONS.join(',');
    fileInput.style.display = 'none';
    drop.appendChild(fileInput);

    drop.addEventListener('click', () => {
      fileInput.click();
    });
    // The drop zone is the control: a keyboard reaches it and opens the picker from it.
    drop.tabIndex = 0;
    drop.setAttribute('role', 'button');
    drop.setAttribute('aria-label', 'Choose your game file');
    drop.addEventListener('keydown', (e) => {
      if (e.target !== drop || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      fileInput.click();
    });

    fileInput.addEventListener('change', () => {
      if (fileInput.files.length > 0) handleRomFile(fileInput.files[0]);
    });

    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      drop.classList.add('dragover');
    });

    drop.addEventListener('dragleave', () => {
      drop.classList.remove('dragover');
    });

    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      drop.classList.remove('dragover');
      if (e.dataTransfer.files.length > 0) handleRomFile(e.dataTransfer.files[0]);
    });

    // Auto-load the most recently used ROM from library.
    //
    // Guest race fix: if we don't yet know the host's ROM hash (the join-room
    // ack hasn't returned), don't blindly autoload from localStorage — the
    // cached hash may belong to a different game and we'd briefly load it,
    // emit rom-ready with the wrong hash, and trigger "ROM does not match
    // host". Defer the autoload until applyHostRomFromData runs, then evaluate
    // the cached hash against the host's hash.
    //
    // A CouchBot challenge that names a game picks its own copy instead (below).
    const botGame = _couchBotChallenge?.game ?? null;
    const lastHash = _safeGet('localStorage', 'kaillera-rom-hash');
    if (lastHash || botGame) {
      if (!isHost && !_hostRomIdentityResolved) {
        _pendingRomAutoload = { lastHash, savedRom, drop, statusEl };
        if (statusEl && savedRom && !botGame)
          statusEl.textContent = `Waiting for host ROM info before loading ${savedRom}…`;
        // Failsafe: if no host info ever arrives, fall back to autoload after
        // 8s so we don't strand the user on a "waiting" message indefinitely
        // (REST timeout, room not found, network issue).
        _pendingRomAutoloadTimer = setTimeout(() => {
          if (_pendingRomAutoload) {
            console.log('[play] host ROM identity timeout — running deferred autoload anyway');
            runRomAutoload('timeout-fallback');
          }
        }, 8000);
        // An auto=1 room: the `return` below skips the flush hook set at the
        // end, so its pages would always wait out the 8 s. Hook it up here:
        // the room lookup (applyHostRomFromData) or becoming host
        // (autoAdmitted) runs the pending autoload once.
        if (_autoRoom) {
          _flushPendingRomAutoload = (trigger) => {
            if (_pendingRomAutoload) runRomAutoload(trigger);
          };
        }
        return;
      }
      runRomAutoload('immediate');
    } else {
      if (!isSpectator) renderRomLibrary();
    }

    function runRomAutoload(trigger) {
      if (!_pendingRomAutoload && !lastHash && !botGame) return;
      // A challenge's copy waits for admission (auto=1): until then this page
      // can't tell host from guest, and a room it's coming back to still
      // names the copy it had. autoAdmitted runs it.
      if (botGame && _autoAdmitting && _pendingRomAutoload) return;
      const ctx = _pendingRomAutoload || { lastHash, savedRom, drop, statusEl };
      _pendingRomAutoload = null;
      if (_pendingRomAutoloadTimer) {
        clearTimeout(_pendingRomAutoloadTimer);
        _pendingRomAutoloadTimer = null;
      }
      // The challenge's game (KNCore.roomBots.challengeCopy): its copy from the
      // library, whichever was used last. None here: nothing loads, and the drop
      // zone asks for that game. Never another game's copy.
      if (botGame && (isHost || !_hostRomHash)) {
        getRomLibrary((entries) => {
          // Only your own copies: CouchBots won't play one another player sent (roomBots.supports).
          const library = entries.filter((entry) => entry.source === 'local').map((entry) => entry.hash);
          const hash = window.KNCore?.roomBots?.challengeCopy(botGame, library, null) ?? null;
          crumb('rom-autoload-couchbot', { game: botGame, found: !!hash, trigger });
          if (hash) loadAutoRom({ ...ctx, lastHash: hash }, trigger);
          else if (!isSpectator) renderRomLibrary();
        });
        return;
      }
      if (!ctx.lastHash) {
        if (!isSpectator) renderRomLibrary();
        return;
      }
      if (!isHost && _hostRomHash && romHashMismatch(_hostRomHash, ctx.lastHash)) {
        console.warn(
          '[play] cached ROM mismatch - skipping autoload',
          'host:',
          _hostRomHash.substring(0, 16),
          'cached:',
          ctx.lastHash.substring(0, 16),
          'trigger:',
          trigger,
        );
        // Try to load the host's hash from IDB (autoMatchRom) instead. Don't
        // emit rom-ready:false yet — we may still find a matching ROM.
        if (ctx.statusEl) ctx.statusEl.textContent = `Cached ROM doesn't match host — looking for match…`;
        autoMatchRom(_hostRomHash);
        return;
      }
      loadAutoRom(ctx, trigger);
    }

    function loadAutoRom(ctx, trigger) {
      crumb('rom-autoload-start', { hash: ctx.lastHash.substring(0, 12), trigger });
      loadRomFromLibrary(ctx.lastHash, (ok, name) => {
        crumb('rom-autoload-done', {
          ok,
          name,
          trigger,
          pendingLateJoin: _pendingLateJoin,
          hostHash: _hostRomHash?.substring(0, 12),
          match: !_hostRomHash || !romHashMismatch(_hostRomHash, ctx.lastHash),
        });
        if (ok) {
          ctx.drop.classList.add('loaded');
          if (ctx.statusEl) _setRomStatus(`Loaded: ${name} (drop to change)`);
          if (_pendingLateJoin) dismissLateJoinPrompt();
        } else if (ctx.savedRom && ctx.statusEl) {
          ctx.statusEl.textContent = `Last used: ${ctx.savedRom} (file not cached — drop again)`;
        }
        if (!isSpectator) renderRomLibrary();
      });
    }

    // Expose to applyHostRomFromData so it can flush the deferred autoload
    // once host identity arrives.
    _flushPendingRomAutoload = (trigger) => runRomAutoload(trigger);
  };

  // Set by setupRomDrop; called from applyHostRomFromData when the host's ROM
  // identity is first known. No-op if no autoload is pending.
  let _flushPendingRomAutoload = null;

  const handleRomFile = (file) => {
    _preloadAudioCtx(); // gesture — unlock audio for mobile guests dropping ROM
    const statusEl = document.getElementById('rom-status');
    const lowerName = file.name.toLowerCase();
    // The picker has no filter on iPads and iPhones (setupRomDrop), so check here.
    if (_isAppleTouch && !ROM_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
      if (statusEl) statusEl.textContent = 'That isn\u2019t a game file. Pick one ending in .z64, .n64, .v64 or .zip.';
      return;
    }
    const isZip = lowerName.endsWith('.zip');

    if (isZip) {
      if (statusEl) statusEl.textContent = 'Extracting ROM from zip\u2026';
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const result = await extractRomFromZip(reader.result);
          if (!result) {
            if (statusEl) statusEl.textContent = 'No ROM found in zip (.z64/.n64/.v64)';
            return;
          }
          const romBlob = new Blob([result.data]);
          const romFile = new File([romBlob], result.name);
          loadRomData(romFile, result.name);
        } catch (err) {
          console.log('[play] zip extraction failed:', err);
          if (statusEl) statusEl.textContent = 'Failed to extract ROM from zip';
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      loadRomData(file, file.name);
    }
  };

  const loadRomData = (file, displayName) => {
    hideRomMismatch();
    const checkSeq = ++_romCheckSeq;
    _romChecking = true;
    const checked = () => {
      if (checkSeq === _romCheckSeq) _romChecking = false;
    };
    _romBlob = file;
    _romSource = 'local';
    _romName = displayName;
    _romSize = file.size;
    if (_romBlobUrl) URL.revokeObjectURL(_romBlobUrl);
    _romBlobUrl = URL.createObjectURL(file);
    window.EJS_gameUrl = _romBlobUrl;
    _safeSet('localStorage', 'kaillera-rom-name', displayName);
    cacheRom(file, { name: displayName, source: 'local' });

    const drop = document.getElementById('rom-drop');
    if (drop) drop.classList.add('loaded');
    const statusEl = document.getElementById('rom-status');
    _romStatusText = `Loaded: ${displayName}`;
    if (statusEl) {
      // _romHash still belongs to the previous ROM here; re-rendered once hashed
      statusEl.textContent = _romStatusText;
      statusEl.classList.remove('rom-unsupported');
    }

    // Enable ROM sharing checkbox if host
    const romShareCb = document.getElementById('opt-rom-sharing');
    if (romShareCb && isHost) romShareCb.disabled = false;

    // Compute ROM hash and proceed with any pending late-join.
    // P1-3: ROM hash now has a 15-second timeout and an onerror handler so
    // a stuck FileReader / digest call surfaces a user-visible failure
    // instead of leaving the player on a silent "loaded" state with no hash
    // (which would later block ROM ready broadcasting and game start).
    const reader = new FileReader();
    let _hashTimedOut = false;
    const _hashTimer = setTimeout(() => {
      _hashTimedOut = true;
      checked();
      try {
        reader.abort();
      } catch (_) {}
      console.log('[play] ROM hash timed out after 15s');
      KNEvent('compat', 'ROM hash computation timed out', { size: file.size });
      showToast('ROM hash failed — try a smaller ROM or different browser');
    }, 15000);
    reader.onerror = () => {
      clearTimeout(_hashTimer);
      checked();
      if (_hashTimedOut) return;
      console.log('[play] FileReader error:', reader.error);
      KNEvent('compat', 'ROM FileReader failed', { error: String(reader.error) });
      showToast('Could not read ROM file — try dropping it again');
    };
    reader.onload = async () => {
      clearTimeout(_hashTimer);
      if (_hashTimedOut) return;
      try {
        const hash = await hashArrayBuffer(reader.result);
        discardHibernatedEmulatorForRomChange(hash);
        _romHash = hash;
        _romMeta = window.KNShared?.romMeta?.(reader.result) || null;
        _gameId = _gameIdFromHash(hash);
        KNState.romHash = hash;
        KNState.gameId = _gameId;
        window.EJS_gameID = hash;
        _safeSet('localStorage', 'kaillera-rom-hash', hash);
        console.log(`[play] ROM hash: ${hash.substring(0, 16)}\u2026 game_id: ${_gameId}`);
        if (isHost && _gameId && _gameId !== 'ssb64') {
          socket.emit('set-game-id', { game_id: _gameId });
        }
        _renderRomStatus();
      } catch (err) {
        console.log('[play] hash failed:', err);
        KNEvent('compat', 'ROM hash compute failed', { error: String(err) });
        showToast('ROM hash failed — game may not work');
      }
      checked();
      // Guest ROM mismatch check: if the host's ROM hash is known and
      // this ROM doesn't match, reject it and prompt re-upload.
      if (!isHost && (_hostRomHash || _hostRomSize !== null) && hostRomMismatch()) {
        console.log(
          '[play] ROM mismatch — guest hash:',
          _romHash?.substring(0, 16),
          'host hash:',
          _hostRomHash?.substring(0, 16),
        );
        const droppedName = (_romHash && _knownRoms[_romHash]?.game) || displayName;
        const droppedMeta = _romMeta;
        clearLoadedRom();
        if (socket?.connected) socket.emit('rom-ready', { ready: false });
        showRomMismatch(droppedName, droppedMeta);
        return;
      }
      hideRomMismatch();
      notifyRomReady();
      // Always proceed with late-join, even if hash computation failed
      if (_pendingLateJoin) {
        dismissLateJoinPrompt();
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // ── ZIP extraction ────────────────────────────────────────────────────

  const _ROM_EXTS = ['.z64', '.n64', '.v64', '.ndd'];

  const extractRomFromZip = async (arrayBuffer) => {
    const data = new Uint8Array(arrayBuffer);
    const entries = fflate.unzipSync(data);

    for (const [fileName, fileData] of Object.entries(entries)) {
      const lower = fileName.toLowerCase();
      if (_ROM_EXTS.some((ext) => lower.endsWith(ext)) && fileData.length > 0) {
        const baseName = fileName.split('/').pop();
        return { name: baseName, data: fileData };
      }
    }

    return null;
  };

  // ROM hashes are of the z64 byte order (KNShared.romToZ64), so .z64,
  // .v64 and .n64 copies of the same dump match each other.
  const hashArrayBuffer = async (rom) => {
    const buf = window.KNShared?.romToZ64 ? window.KNShared.romToZ64(rom) : rom;
    // crypto.subtle requires a secure context (HTTPS or localhost).
    // On LAN IPs over HTTP, fall back to FNV-1a.
    // Prefix with algorithm tag so cross-context comparisons can detect
    // mismatched algorithms and skip the check instead of false-alarming.
    if (window.crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', buf);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (const byte of arr) {
        hex += `0${byte.toString(16)}`.slice(-2);
      }
      return `S${hex}`;
    }
    // Fallback: FNV-1a 64-bit (good enough for mismatch detection)
    const bytes = new Uint8Array(buf);
    let h1 = 0x811c9dc5 >>> 0;
    let h2 = 0x811c9dc5 >>> 0;
    for (let i = 0; i < bytes.length; i++) {
      if (i & 1) {
        h1 = (h1 ^ bytes[i]) >>> 0;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
      } else {
        h2 = (h2 ^ bytes[i]) >>> 0;
        h2 = Math.imul(h2, 0x01000193) >>> 0;
      }
    }
    return `F${'00000000'.concat(h1.toString(16)).slice(-8)}${'00000000'.concat(h2.toString(16)).slice(-8)}`;
  };

  // Compare ROM hashes: returns true if they definitely mismatch.
  const clearLoadedRom = () => {
    if (_romBlobUrl) URL.revokeObjectURL(_romBlobUrl);
    discardHibernatedEmulatorForRomChange(null);
    _romBlob = null;
    _romBlobUrl = null;
    _romSource = null;
    _romHash = null;
    _romName = null;
    _romMeta = null;
    _romSize = null;
    _gameId = null;
    KNState.romHash = null;
    KNState.gameId = null;
    window.EJS_gameUrl = undefined;
    window.EJS_gameID = 'kaillera-next';
    const romDrop = document.getElementById('rom-drop');
    const statusEl = document.getElementById('rom-status');
    if (romDrop) romDrop.classList.remove('loaded');
    if (statusEl) _setRomStatus('Drop or click to load ROM');
  };

  // Hashes are prefixed with 'S' (SHA-256) or 'F' (FNV-1a).
  // If algorithms differ (host on localhost, guest on LAN HTTP), skip — can't compare.
  const romHashMismatch = (a, b) => {
    if (!a || !b) return false;
    if (a[0] !== b[0]) return false; // different algorithms, can't compare
    return a !== b;
  };

  // ── ROM IDB Cache (multi-ROM library) ──────────────────────────────────

  const _ROM_DB = 'kaillera-rom-cache';
  const _ROM_STORE = 'roms';
  const _ROM_DB_VERSION = 2;

  const openRomDBRaw = (cb) => {
    if (typeof indexedDB === 'undefined') {
      cb(null);
      return;
    }
    const req = indexedDB.open(_ROM_DB, _ROM_DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      const oldVersion = event.oldVersion;

      if (oldVersion < 1) {
        // Fresh install — create store
        db.createObjectStore(_ROM_STORE);
      }

      if (oldVersion < 2 && oldVersion >= 1) {
        // Migration: move 'current' key to hash-keyed entry.
        // All operations stay synchronous within the upgrade transaction —
        // async calls (like SubtleCrypto) would cause the transaction to
        // auto-commit prematurely. Use the cached hash from localStorage.
        const tx = req.transaction;
        const store = tx.objectStore(_ROM_STORE);
        const getReq = store.get('current');
        getReq.onsuccess = () => {
          if (!getReq.result) return;
          const buf = getReq.result;
          const name = _safeGet('localStorage', 'kaillera-rom-name') || 'Unknown ROM';
          const hash = _safeGet('localStorage', 'kaillera-rom-hash');
          if (hash) {
            store.put(
              {
                blob: buf,
                name,
                size: buf.byteLength,
                source: 'local',
                verified: false,
                gameName: null,
                addedAt: Date.now(),
                lastUsed: Date.now(),
              },
              hash,
            );
          }
          store.delete('current');
        };
      }
    };
    req.onsuccess = () => cb(req.result);
    req.onerror = () => cb(null);
  };

  const cacheRom = (blob, { name, source = 'local' } = {}) => {
    const reader = new FileReader();
    reader.onload = async () => {
      let hash = null;
      try {
        hash = await hashArrayBuffer(reader.result);
      } catch (_) {
        return; // can't cache without a hash
      }
      const verified = !!(hash && _knownRoms[hash]);
      const gameName = verified ? _knownRoms[hash].game : null;
      openRomDB((db) => {
        if (!db) return;
        const tx = db.transaction(_ROM_STORE, 'readwrite');
        tx.objectStore(_ROM_STORE).put(
          {
            blob: reader.result,
            name: gameName || name || 'Unknown ROM',
            size: reader.result.byteLength,
            source,
            verified,
            gameName,
            addedAt: Date.now(),
            lastUsed: Date.now(),
          },
          hash,
        );
        // Re-render after write commits (not before)
        tx.oncomplete = () => {
          if (!isSpectator) renderRomLibrary();
        };
      });
    };
    reader.readAsArrayBuffer(blob instanceof Blob ? blob : new Blob([blob]));
  };

  const getRomLibrary = (cb) => {
    openRomDB((db) => {
      if (!db) {
        cb([]);
        return;
      }
      const tx = db.transaction(_ROM_STORE, 'readonly');
      const store = tx.objectStore(_ROM_STORE);
      const req = store.openCursor();
      const entries = [];
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const val = cursor.value;
          entries.push({
            hash: cursor.key,
            name: val.name,
            size: val.size,
            source: val.source,
            verified: val.verified,
            gameName: val.gameName,
            addedAt: val.addedAt,
            lastUsed: val.lastUsed,
          });
          cursor.continue();
        } else {
          // Sort by lastUsed descending
          entries.sort((a, b) => b.lastUsed - a.lastUsed);
          cb(entries);
        }
      };
      req.onerror = () => cb([]);
    });
  };

  // ROM hashes are of the z64 byte order (hashArrayBuffer), but a .v64 or
  // .n64 ROM saved before that is filed under the hash of its raw bytes, so
  // it would never match a freshly dropped copy. Re-file those once per
  // browser before the library is used; _romKeyMoves maps old keys to new
  // ones for anything still holding an old hash (the last-used one).
  const _ROM_KEYS_FLAG = 'kn-rom-keys-z64';
  const _romKeyMoves = new Map();
  let _romKeysReady = null;
  const migrateRomKeys = () => {
    if (_romKeysReady) return _romKeysReady;
    _romKeysReady = new Promise((resolve) => {
      if (_safeGet('localStorage', _ROM_KEYS_FLAG) === '1' || !window.KNShared?.romByteOrder) {
        resolve();
        return;
      }
      openRomDBRaw(async (db) => {
        if (!db) {
          resolve();
          return;
        }
        try {
          const swapped = await new Promise((done) => {
            const found = [];
            const cursor = db.transaction(_ROM_STORE, 'readonly').objectStore(_ROM_STORE).openCursor();
            cursor.onsuccess = () => {
              const c = cursor.result;
              if (!c) return done(found);
              const blob = c.value?.blob;
              const order =
                blob instanceof ArrayBuffer && blob.byteLength >= 4
                  ? window.KNShared.romByteOrder(new Uint8Array(blob, 0, 4))
                  : null;
              if (order === 'v64' || order === 'n64') found.push({ key: c.key, val: c.value });
              c.continue();
            };
            cursor.onerror = () => done(found);
          });
          const lastHash = _safeGet('localStorage', 'kaillera-rom-hash');
          let allMoved = true;
          for (const { key, val } of swapped) {
            const hash = await hashArrayBuffer(val.blob);
            if (hash === key) continue;
            // Only a committed move counts: if the write fails (a full disk),
            // the ROM stays under its old key, so nothing may point past it,
            // and the next visit tries again.
            const moved = await new Promise((done) => {
              const tx = db.transaction(_ROM_STORE, 'readwrite');
              const store = tx.objectStore(_ROM_STORE);
              store.get(hash).onsuccess = (e) => {
                try {
                  if (!e.target.result) store.put(val, hash);
                  store.delete(key);
                } catch (_) {
                  try {
                    tx.abort(); // reported below as not moved
                  } catch (__) {}
                }
              };
              tx.oncomplete = () => done(true);
              tx.onerror = tx.onabort = () => done(false);
            });
            if (!moved) {
              allMoved = false;
              continue;
            }
            _romKeyMoves.set(key, hash);
            if (lastHash === key) _safeSet('localStorage', 'kaillera-rom-hash', hash);
          }
          if (allMoved) _safeSet('localStorage', _ROM_KEYS_FLAG, '1');
          if (swapped.length) console.log(`[play] re-filed ${swapped.length} byte-swapped ROM(s) under z64 hashes`);
        } catch (err) {
          console.log('[play] ROM library re-key failed:', err);
        }
        db.close();
        resolve();
      });
    });
    return _romKeysReady;
  };

  const openRomDB = (cb) => {
    migrateRomKeys().then(() => openRomDBRaw(cb));
  };

  const loadRomFromLibrary = (requested, cb) => {
    openRomDB((db) => {
      if (!db) {
        cb(false);
        return;
      }
      const hash = _romKeyMoves.get(requested) || requested;
      const tx = db.transaction(_ROM_STORE, 'readwrite');
      const req = tx.objectStore(_ROM_STORE).get(hash);
      req.onsuccess = () => {
        if (!req.result?.blob) {
          cb(false);
          return;
        }
        const val = req.result;
        const blob = new Blob([val.blob]);
        _romBlob = blob;
        _romSource = val.source ?? null;
        _romName = val.name;
        _romSize = val.size || blob.size;
        if (_romBlobUrl) URL.revokeObjectURL(_romBlobUrl);
        _romBlobUrl = URL.createObjectURL(blob);
        window.EJS_gameUrl = _romBlobUrl;
        discardHibernatedEmulatorForRomChange(hash);
        _romHash = hash;
        _romMeta = window.KNShared?.romMeta?.(val.blob) || null;
        _gameId = _gameIdFromHash(hash);
        KNState.romHash = hash;
        KNState.gameId = _gameId;
        window.EJS_gameID = hash;
        _safeSet('localStorage', 'kaillera-rom-name', val.name);
        _safeSet('localStorage', 'kaillera-rom-hash', hash);
        if (isHost && _gameId && _gameId !== 'ssb64') {
          socket.emit('set-game-id', { game_id: _gameId });
        }
        // Update lastUsed
        tx.objectStore(_ROM_STORE).put({ ...val, lastUsed: Date.now() }, hash);
        // Enable ROM sharing checkbox if host
        const romShareCb = document.getElementById('opt-rom-sharing');
        if (romShareCb && isHost) romShareCb.disabled = false;
        if (!isHost && hostRomMismatch()) {
          socket.emit('rom-ready', { ready: false });
          showRomMismatch(val.name, _romMeta);
        } else {
          hideRomMismatch();
          notifyRomReady();
        }
        cb(true, val.name);
      };
      req.onerror = () => cb(false);
    });
  };

  renderRomLibrary = () => {
    const container = document.getElementById('rom-library');
    if (!container) return;

    // Spectators don't load a ROM \u2014 nothing to show.
    if (isSpectator) {
      container.style.display = 'none';
      container.innerHTML = '';
      return;
    }

    getRomLibrary((entries) => {
      if (entries.length === 0) {
        container.style.display = 'none';
        container.innerHTML = '';
        return;
      }

      container.style.display = '';
      container.className = 'rom-library';

      const esc = (s) =>
        s ? s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : '';

      const formatSize = (bytes) => {
        if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
        if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
        return `${bytes} B`;
      };

      const label = 'Your games on this computer';
      let html = `<div class="rom-library-header"><span>${label}</span><span class="rom-count">${entries.length} file${entries.length !== 1 ? 's' : ''}</span></div>`;
      html += '<div class="rom-library-list">';

      for (const entry of entries) {
        const isActive = entry.hash === _romHash;
        // Guest view: name what matches the host's exact game (\u00a77.2 M3 #1 \u2014
        // "cached ROM is auto-matched with the library visible").
        const matchesHost = !isHost && _hostRomHash && entry.hash === _hostRomHash;
        const verifiedLabel = matchesHost
          ? `<span class="verified">Matches host's game</span>`
          : entry.verified
            ? `<span class="verified">Verified \u2014 ${esc(entry.gameName)}</span>`
            : '<span class="unverified">Unverified</span>';
        const sourceLabel = entry.source === 'p2p' ? 'From host' : '';

        html += `<div class="rom-library-item${isActive ? ' active' : ''}${matchesHost ? ' matches-host' : ''}" data-hash="${esc(entry.hash)}">`;
        html += '<span class="rom-check">\u2713</span>';
        html += '<div class="rom-info">';
        html += `<div class="rom-name">${esc(entry.name)}</div>`;
        html += `<div class="rom-meta">${verifiedLabel}<span>${formatSize(entry.size)}</span>${sourceLabel ? `<span>${sourceLabel}</span>` : ''}</div>`;
        html += '</div>';
        if (!isActive)
          html += `<button class="rom-use small-btn" data-hash="${esc(entry.hash)}" type="button">Use</button>`;
        html += `<button class="rom-delete" data-hash="${esc(entry.hash)}" title="Remove from library">\u2715</button>`;
        html += '</div>';
      }

      html += '</div>';
      container.innerHTML = html;

      // Wire click handlers
      for (const item of container.querySelectorAll('.rom-library-item')) {
        item.addEventListener('click', (e) => {
          // Don't trigger load when clicking delete
          if (e.target.closest('.rom-delete')) return;
          const hash = item.dataset.hash;
          if (hash === _romHash) return; // already active
          loadRomFromLibrary(hash, (ok, name) => {
            if (ok) {
              const drop = document.getElementById('rom-drop');
              const statusEl = document.getElementById('rom-status');
              if (drop) drop.classList.add('loaded');
              if (statusEl) _setRomStatus(`Loaded: ${name}`);
              renderRomLibrary();
            }
          });
        });
      }

      for (const btn of container.querySelectorAll('.rom-delete')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteRomFromLibrary(btn.dataset.hash);
        });
      }
    });
  };

  const deleteRomFromLibrary = (hash) => {
    openRomDB((db) => {
      if (!db) return;
      const tx = db.transaction(_ROM_STORE, 'readwrite');
      tx.objectStore(_ROM_STORE).delete(hash);
      // If we deleted the active ROM, clear it
      if (_romHash === hash) clearLoadedRom();
      // Re-render after transaction commits (not before)
      tx.oncomplete = () => renderRomLibrary();
    });
  };

  const _retroVerifyLibrary = () => {
    if (!Object.keys(_knownRoms).length) return;
    openRomDB((db) => {
      if (!db) return;
      const tx = db.transaction(_ROM_STORE, 'readwrite');
      const store = tx.objectStore(_ROM_STORE);
      const req = store.openCursor();
      let updated = false;
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const val = cursor.value;
          const known = _knownRoms[cursor.key];
          if (known && !val.verified) {
            cursor.update({
              ...val,
              verified: true,
              gameName: known.game,
              name: known.game,
            });
            updated = true;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => {
        if (updated && isHost) renderRomLibrary();
      };
    });
  };

  const autoMatchRom = (hostHash) => {
    loadRomFromLibrary(hostHash, (ok, name) => {
      if (ok) {
        const displayName = name || 'cached ROM';
        showToast(`ROM matched \u2014 ${displayName} loaded`);
        const drop = document.getElementById('rom-drop');
        const statusEl = document.getElementById('rom-status');
        if (drop) drop.classList.add('loaded');
        if (statusEl) _setRomStatus(`Loaded: ${displayName}`);
        hideRomMismatch();
        renderRomLibrary();
        if (_pendingLateJoin) dismissLateJoinPrompt();
      }
    });
  };

  let _engineBootRequest = 0;
  const initEngine = () => {
    const request = ++_engineBootRequest;
    const start = () => {
      if (request !== _engineBootRequest || !gameRunning) return;
      initEngineNow();
    };
    if (window.KNCore?.loading) window.KNCore.loading.afterMinimum(start);
    else start();
  };

  const initEngineNow = () => {
    // Guard against double-init (e.g., race between game-started events).
    // Stop the previous engine so its socket listeners are removed first.
    if (engine) {
      engine.stop();
      engine = null;
    }

    // Spectators and streaming guests receive video via #stream-overlay —
    // keep #game hidden so the EJS canvas doesn't bleed through.
    // Only show #game when the emulator is needed (rollback or streaming host).
    // Re-create EmulatorJS if it was destroyed (restart after end-game)
    // Skip boot if no ROM loaded (connect-only mode for ROM sharing)
    const needsEmulator = !isSpectator && !(mode === 'streaming' && !isHost);
    if (needsEmulator && (_romBlob || _romBlobUrl)) {
      // Show #game and suppress EJS overlays via CSS
      const gameEl = document.getElementById('game');
      if (gameEl) {
        gameEl.style.display = '';
        gameEl.classList.add('kn-playing');
      }
      // Mobile: init virtual gamepad BEFORE booting EJS so #game is already at
      // its final (smaller) size when EJS attaches its ResizeObserver.
      // If called after boot, VirtualGamepad.init appending to the body flex
      // layout shrinks #game, triggering a canvas resize mid-session.
      if ('ontouchstart' in window && !isSpectator && window.VirtualGamepad) {
        VirtualGamepad.init();
        const _detected = window.GamepadManager ? GamepadManager.getDetected() : [];
        if (_detected.length > 0) VirtualGamepad.setVisible(false);
      }
      if (mode === 'rollback') {
        // Install the engine's unlocked AudioContext before constructing EJS
        // for hosts too; the original Start click already prepared it.
        console.log(
          isHost
            ? '[play] initEngine: host rollback boot deferred until original Start gesture'
            : '[play] initEngine: guest rollback boot deferred until gesture',
        );
      } else {
        ensureEmulatorBooted();
      }
    } else {
      console.log('[play] initEngine: connect-only mode (spectator or no ROM)');
    }

    if (_roomBotMatch) {
      void startRoomBotGame(_roomBotMatch);
      return;
    }

    const Engine = mode === 'streaming' ? window.NetplayStreaming : window.NetplayRollback;

    if (!Engine) {
      showError('Netplay engine not loaded');
      return;
    }

    const resyncEnabled = _gameResyncEnabled;

    engine = Engine;
    engine.init({
      socket,
      sessionId: roomCode,
      playerSlot: isSpectator ? null : mySlot,
      isSpectator,
      couchSlots: _matchCouchSlots,
      playerName,
      gameElement: document.getElementById('game'),
      resyncEnabled,
      romHash: _romHash ?? null,
      gameId: _gameId ?? null,
      uploadToken: _uploadToken,
      isMobile: _isMobile,
      onStatus: (msg) => {
        // Show in toolbar (visible during gameplay) and overlay (visible pre-game)
        const toolbarEl = document.getElementById('toolbar-status');
        if (window.KNCore?.toolbar) window.KNCore.toolbar.setStatus(msg);
        else if (toolbarEl) toolbarEl.textContent = msg;
        const overlayEl = document.getElementById('engine-status');
        if (overlayEl) overlayEl.textContent = msg;
        // Update game loading overlay
        const loadingText = document.getElementById('game-loading-text');
        if (loadingText) loadingText.textContent = msg;
        // Dismiss loading overlay when game loop starts or stream connects
        if (msg.includes('game on') || msg.includes('Spectating') || msg.includes('streaming')) {
          dismissGameLoading();
        }
      },
      onPlayersChanged: () => {
        // Engine forwards users-updated — supplementary to our direct listener
      },
      onToast: showToast,
      // Clicked out of the window: the controls stop reaching the game (KNCore.focusBlock).
      onControlsFocus: (lost) => {
        const block = window.KNCore?.focusBlock;
        if (block) block.set(lost && !isSpectator);
        else if (lost && !isSpectator) showToast('Game controls lost focus — click the game');
      },
      onFatal: (message = "The emulator crashed and can't continue. Reload the page to rejoin the match.") => {
        coreFatal = true;
        engine?.flushSyncLog?.();
        engine?.dumpLogs?.();
        showError(message);
      },
      onSyncStatus: showSyncStatus,
      onReconnecting: (sid, isReconnecting) => {
        const overlay = document.getElementById('reconnect-overlay');
        if (!overlay) return;

        if (!isReconnecting) {
          // Always hide on false (reconnect resolved, game ended, or cleanup)
          overlay.classList.add('hidden');
          return;
        }

        // Only show overlay if ALL our DCs are down (we're the disconnected one).
        const peers = KNState.peers || {};
        const hasOpenDC = Object.values(peers).some((p) => p.dc?.readyState === 'open');

        if (!hasOpenDC) {
          overlay.classList.remove('hidden');
          const text = document.getElementById('reconnect-text');
          const rejoinBtn = document.getElementById('reconnect-rejoin');
          if (text) text.textContent = 'Connection lost — reconnecting & resyncing...';
          if (rejoinBtn) rejoinBtn.classList.add('hidden');
        }
      },
      onPeerReconnected: (sid) => {
        // Resume ROM transfer if paused — mark DC to wait for receiver's rom-resume
        if (_romTransferState === 'paused' && engine?.getPeerConnection) {
          startRomTransferTo(sid);
        }
      },
      initialPlayers: lastUsersData,
      lateJoin: _lateJoin,
    });
    _lateJoin = false;

    // Connection timeout: if the game-loading overlay is still visible after
    // 30 seconds, the WebRTC handshake likely failed.
    // P1-3: include the specific connection state of each peer in the
    // failure message so the operator (and the user) can tell whether it was
    // NAT traversal failure (state=failed), peer never started (state=new),
    // or signaling stalled (no peers in KNState at all).
    // One timer per start: a new start replaces it, and the game coming up
    // (dismissGameLoading) cancels it, so it never fires into a later game
    // or into the loading screen's fade-out.
    if (_startTimeoutId) clearTimeout(_startTimeoutId);
    _startTimeoutId = setTimeout(() => {
      _startTimeoutId = null;
      if (coreFatal) return;
      const loadingEl = document.getElementById('game-loading');
      if (
        loadingEl &&
        !loadingEl.classList.contains('hidden') &&
        !loadingEl.classList.contains('fade-out') &&
        gameRunning
      ) {
        const text = document.getElementById('game-loading-text');
        // Inspect peer connection states to give a specific reason
        const peers = KNState.peers || {};
        const peerEntries = Object.values(peers);
        let reason = 'Connection timed out';
        let detail = 'check your network or firewall';
        let eventType = 'webrtc-fail';
        const others = Object.keys(lastUsersData?.players || {}).length - 1;
        const states = peerEntries.map((p) => p.pc?.connectionState || 'unknown');
        if (peerEntries.length === 0 && others <= 0) {
          // Playing alone: nobody to wait for, so it's this game that didn't start.
          reason = 'Game boot timed out';
          detail = 'solo — the emulator did not finish starting';
          eventType = 'wasm-fail';
        } else if (peerEntries.length === 0) {
          reason = 'No peers connected';
          detail = 'the other players never showed up — they may have left or the signaling server is unreachable';
        } else {
          const failed = states.filter((s) => s === 'failed').length;
          const stuck = states.filter((s) => s === 'new' || s === 'connecting').length;
          if (failed > 0) {
            reason = 'WebRTC connection failed';
            detail = `${failed} of ${states.length} peer connection${states.length === 1 ? '' : 's'} failed (likely NAT/firewall — try a different network or enable a TURN server)`;
          } else if (stuck > 0) {
            reason = 'WebRTC handshake stalled';
            detail = `${stuck} of ${states.length} peer connection${states.length === 1 ? '' : 's'} stuck in ${states.includes('new') ? 'new' : 'connecting'} state — ICE may not be reaching candidates`;
          } else if (states.every((s) => s === 'connected' || s === 'completed')) {
            reason = 'Game boot timed out';
            detail = 'peer connection is up, but emulator sync did not finish';
            eventType = 'wasm-fail';
          }
        }
        const boot = activeEmulatorBoot()?.snapshot() ?? {
          phase: !needsEmulator
            ? 'waiting-for-stream'
            : window.EJS_emulator?.started
              ? 'emulator-reused'
              : _romBlob || _romBlobUrl
                ? 'waiting-for-boot'
                : 'waiting-for-rom',
        };
        KNEvent(eventType, `${reason}: ${detail}`, { states, boot, mode, game: _gameId });
        // The details stay small, for a screenshot; the words above them are for people.
        if (text) text.textContent = `${reason} — ${detail}`;
        showStuckStart(
          reason === 'WebRTC connection failed'
            ? 'failed'
            : reason === 'Game boot timed out'
              ? others <= 0
                ? 'solo'
                : 'boot'
              : 'silent',
        );
        crumb('connection-timeout', {
          reason,
          detail,
          states: peerEntries.map((p) => ({
            pc: p.pc?.connectionState || 'unknown',
            dc: p.dc?.readyState || 'unknown',
            slot: p.slot ?? null,
          })),
          room: roomCode,
          mode,
          slot: mySlot,
        });
        flushBreadcrumbs(reason);
        engine?.flushSyncLog?.();
        engine?.dumpLogs?.();
        showToast(reason);
      }
    }, 30000);

    // Register ROM sharing delegation hooks
    if (engine.onExtraDataChannel) {
      engine.onExtraDataChannel((remoteSid, channel) => {
        onExtraDataChannel(remoteSid, channel);
      });
    }
    if (engine.onUnhandledMessage) {
      engine.onUnhandledMessage((remoteSid, msg) => {
        onUnhandledEngineMessage(remoteSid, msg);
      });
    }
  };

  const refreshRoomBotKeys = () => {
    if (_roomBotMatch?.keyMap) _roomBotMatch.keyMap = KNShared.setupKeyTracking(null, _roomBotMatch.keys);
  };

  const stopRoomBotMatch = () => {
    const match = _roomBotMatch;
    if (!match) return false;
    _roomBotMatch = null;
    match.card?.close();
    match.controller.abort();
    match.adapter?.stop();
    if (match.keyMap) KNShared.teardownKeyTracking();
    if (match.adapter) window.KNCore?.gameplay?.report(false);
    window.KNFaces?.setScores?.(null);
    return true;
  };

  // ── CouchBots: the round-over card ─────────────────────────────────────
  // After a round against CouchBots: who won, this match only
  // (KNCore.couchbots.verdict), and what next. The card is
  // KNCore.roomBots.roundOver. GoldenEye shows it when the round ends, with
  // the last kills; Mario Kart on the race's result. Run it back carries on as
  // before; a harder or easier CouchBot plays from the next round, in this game.
  const showCouchBotCard = (match, input) => {
    const cb = window.KNCore?.couchbots;
    const api = window.KNCore?.roomBots;
    if (_roomBotMatch !== match || !input || !cb?.verdict || !api?.roundOver) return false;
    let verdict;
    try {
      verdict = cb.verdict(input);
    } catch (err) {
      console.warn('[room bots] no round-over card:', err);
      return false;
    }
    // Colours go by player: Mario Kart's, Mario Tennis's and Diddy Kong Racing's
    // by game port (as the game draws them), GoldenEye's by lobby seat.
    const byPort = match.game !== 'goldeneye';
    const seatOfPort = [mySlot ?? 0, ...match.seats.map(({ slot }) => slot)];
    const link = verdict.challenge
      ? `${window.location.origin}/couchbot/${verdict.challenge.level}?game=${match.game}`
      : null;
    match.card = api.roundOver({
      verdict,
      seats: input.players.map((_, port) => (byPort ? port : (seatOfPort[port] ?? null))),
      link,
      send: _canNativeShare ? 'share' : 'copy',
      share: (url) =>
        _canNativeShare
          ? nativeShare(url, 'Can you beat the CouchBot?').then(() => false)
          : copyToClipboard(url, 'Challenge link', { toast: false }),
      onStep: (step) => {
        match.card = null;
        if (step.kind !== 'again') setCouchBotLevels(match, api.nextSeats(match.seats, step.levels));
        // GoldenEye waits on your START at the stats screen: it's pressed for you, on the bots' beat.
        match.adapter?.runItBack?.();
      },
      onBack: () => {
        match.card = null;
        endGame();
      },
      onClose: (how) => {
        match.card = null;
        // Closed with Esc: GoldenEye still waits on the host's START.
        if (how === 'esc' && match.game === 'goldeneye')
          showToast('Press Start (Enter on a keyboard) to play the next round.');
      },
      // "What's Unfair like?": while the level dialog is open, its keys (and the Enter
      // that opened it) aren't the game's, as with the leave dialog.
      holdInput: () => {
        const wasSuppressed = KNState.remapActive;
        KNState.remapActive = true;
        window.KNShared?.clearHeldKeys?.();
        return () => {
          window.KNShared?.clearHeldKeys?.();
          if (!wasSuppressed) KNState.remapActive = false;
        };
      },
    });
    match.cardAt = performance.now();
    return true;
  };

  // The CouchBots' levels from the next round on, in this game: the bots
  // themselves, the face tiles, and the room (so the lobby has them after).
  // A level the room refuses goes back to what it was.
  const setCouchBotLevels = (match, seats) => {
    const before = match.seats;
    const changed = seats.filter((seat) => before.find((old) => old.slot === seat.slot)?.level !== seat.level);
    if (!changed.length) return;
    match.seats = seats;
    match.adapter?.setLevels(seats);
    refreshSeats();
    const ask = (i) => {
      const seat = changed[i];
      if (!seat || _roomBotMatch !== match) return;
      socket.emit('set-bot-seat', seat, (error) => {
        if (!error) return ask(i + 1);
        console.warn('[room bots] level change refused:', error);
        if (_roomBotMatch !== match) return;
        const kept = new Set(changed.slice(i).map(({ slot }) => slot));
        match.seats = match.seats.map((now) =>
          kept.has(now.slot) ? before.find((old) => old.slot === now.slot) : now,
        );
        match.adapter?.setLevels(match.seats);
        refreshSeats();
        showToast(`Couldn't change the CouchBot's level: ${error}`);
      });
    };
    ask(0);
  };

  // A button on a controller while the card is up: back to the game (Mario
  // Kart's next course is picked behind it). Keyboard keys answer the card.
  const closeCouchBotCardOnPad = (match) => {
    const buttons = window.GamepadManager?.readGamepad?.(0)?.buttons | 0;
    const pressed = buttons !== 0 && !match.padHeld;
    match.padHeld = buttons !== 0;
    if (pressed && match.card && performance.now() - (match.cardAt || 0) > 700) match.card.close();
  };

  const startRoomBotGame = async (match) => {
    if (match.starting) return;
    match.starting = true;
    const { signal } = match.controller;
    // Mario Kart, Mario Tennis and Diddy Kong Racing read their results on the emulator's frames.
    const readsResults = match.game !== 'goldeneye';
    const words = {
      mk64: { failed: 'Could not start or continue the Mario Kart race.', loading: 'Setting up VS racing…' },
      'mario-tennis': {
        failed: 'Could not start or continue the Mario Tennis match.',
        loading: 'Setting up Mario Tennis…',
      },
      dkr: {
        failed: 'Could not start or continue the Diddy Kong Racing battle.',
        loading: 'Setting up Battle on Icicle Pyramid…',
      },
      goldeneye: { failed: 'Could not start or continue the Temple match.', loading: 'Setting up Temple…' },
    }[match.game] || { failed: 'Could not start or continue the game.', loading: 'Setting up the CouchBots…' };
    const fail = (error) => {
      if (signal.aborted || match.failed) return;
      match.failed = true;
      console.warn('[room bots]', error);
      showToast(words.failed);
      endGame();
    };
    const timeout = setTimeout(() => fail(Error('CouchBot setup timed out.')), 200000);
    signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
    try {
      const botApi = window.KNCore.roomBots;
      const [gameManager, available] = await Promise.all([KNShared.waitForEmulator(), botApi.load(_romHash)]);
      if (signal.aborted || match.failed) return;
      if (!available) throw Error('The CouchBots are unavailable.');
      // EmulatorJS can expose Module before it registers the frame scheduler.
      while (readsResults && !gameManager.Module._get_current_frame_count?.()) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        signal.throwIfAborted();
      }
      const loadingText = document.getElementById('game-loading-text');
      if (loadingText) loadingText.textContent = words.loading;
      KNShared.disableEJSInput('room-bots');
      window._playerSlot = 0;
      match.keyMap = KNShared.setupKeyTracking(null, match.keys);
      const emulator = window.EJS_emulator;
      const setVolume = () => emulator.setVolume(window.KNCore.gameVolume.get());
      setVolume();
      document.getElementById('game-volume')?.addEventListener('input', setVolume, { signal });
      // Game ports: the human is port 0, the bots follow in seat order. The faces go by seat.
      const seatOfPort = [mySlot, ...match.seats.map(({ slot }) => slot)];
      match.adapter = await botApi.start(match.seats, {
        gameManager,
        romSource: _romSource,
        romHash: _romHash,
        writePort1: () => {
          if (match.card) closeCouchBotCardOnPad(match);
          KNShared.applyInputToWasm(0, KNShared.readLocalInput(0, match.keyMap, match.keys));
        },
        signal,
        onError: fail,
        onKills: (kills) => {
          match.kills = kills;
          const bySeat = [null, null, null, null];
          kills.forEach((count, port) => {
            const seat = seatOfPort[port];
            if (Number.isInteger(seat) && seat >= 0 && seat < 4) bySeat[seat] = count;
          });
          window.KNFaces?.setScores?.(bySeat);
        },
        onRoundOver: () =>
          setTimeout(() => {
            const round = window.KNCore?.roomBots?.templeRound(match.kills, match.seats, playerName);
            if (!showCouchBotCard(match, round)) {
              showToast('Round over. Press Start (Enter on a keyboard) to play the next one.');
            }
          }),
        onNextRound: () => {
          match.round = (match.round || 0) + 1;
          match.card?.close();
          if (match.game === 'goldeneye') showToast('Next round: back to the Temple.');
        },
      });
      if (signal.aborted || match.failed) {
        match.adapter.stop();
        return;
      }
      window.KNCore?.gameplay?.report(true);
      dismissGameLoading();
    } catch (error) {
      fail(error);
    } finally {
      clearTimeout(timeout);
    }
  };

  const startGame = () => {
    const withBots = !!lastUsersData?.botSeats?.length;
    if (withBots) {
      const reason = botStartBlocked();
      if (reason) {
        showToast(reason);
        return;
      }
    }
    if (!_romBlob && !_romBlobUrl) {
      showToast('Load your game before starting.');
      return;
    }
    _preloadAudioCtx();
    const sel = document.getElementById('mode-select');
    const withCouch = !withBots && !!lastUsersData?.couchSeats?.length;
    const selectedMode = withBots ? 'streaming' : withCouch ? 'rollback' : sel ? sel.value : mode;
    const optResync = document.getElementById('opt-resync');
    const start = {
      mode: selectedMode,
      resyncEnabled: optResync ? optResync.checked : true,
      romHash: _romHash ?? null,
      gameId: _gameId ?? null,
    };
    if (withBots) start.withBots = true;
    if (withCouch) start.withCouch = true;
    crumb('start-game-click', {
      mode: selectedMode,
      romHash: _romHash?.substring(0, 12),
      gameId: _gameId,
      players: lastUsersData?.players ? Object.keys(lastUsersData.players).length : null,
      ready: lastUsersData?.players
        ? Object.values(lastUsersData.players).map((p) => ({ slot: p.slot, romReady: !!p.romReady }))
        : null,
    });
    socket.emit('start-game', start, (err) => {
      if (err) {
        crumb('start-game-error', err);
        window.KNCore?.bootAudio?.discard();
        flushBreadcrumbs(err);
        showToast(err);
      } else {
        crumb('start-game-ack', { mode: selectedMode });
      }
    });
  };

  const endGame = async () => {
    if (_endGameInFlight) return;
    _endGameInFlight = true;
    // Playing alone: keep your spot first ("Saving your spot…", at most 3 s).
    const spotHold = _spots?.leaving('end');
    if (spotHold) {
      showToast(window.KNCore.spots.copy.saving);
      await spotHold;
    }
    const endingMatchId = KNState.matchId || null;
    socket.emit('end-game', {}, (err) => {
      if (err) {
        _endGameInFlight = false;
        console.log('[play] end-game error:', err);
        showToast(`End game failed: ${err}`);
        return;
      }
      // The server emits game-ended to the whole room, but the host should not
      // remain in gameplay if its own self-broadcast is missed. The handler is
      // idempotent, so this is harmless when the normal event arrives first.
      onGameEnded({ matchId: endingMatchId, localAck: true });
    });
    setTimeout(() => {
      if (!_endGameInFlight) return;
      _endGameInFlight = false;
      if (gameRunning || engine) {
        showToast('Ending game locally...');
        onGameEnded({ matchId: endingMatchId, localTimeout: true });
      }
    }, 5000);
  };

  // The game never came up (the connection timeout in initEngine): say so in
  // words, and offer the way back out through the room's door, where Rejoin
  // starts clean. Refreshing here comes straight back to the same wait.
  const STUCK_START = {
    // Nobody answered: in production, a host who had gone back to the lobby.
    silent:
      "The other players' game isn't answering. They may have gone back to the room. Head back and rejoin from there.",
    failed: "Your connection to the other players didn't go through. Head back to the room and rejoin from there.",
    boot: "You're connected, but the game didn't finish starting. Head back to the room and rejoin from there.",
    solo: "Your game didn't finish starting. Head back to the room and start it again.",
  };
  const showStuckStart = (kind) => {
    const panel = document.getElementById('game-loading-stuck');
    const body = document.getElementById('game-loading-stuck-body');
    if (!panel || !body) return;
    body.textContent = STUCK_START[kind] || STUCK_START.silent;
    panel.hidden = false;
    document.getElementById('game-loading-leave')?.focus();
  };
  const hideStuckStart = () => {
    const panel = document.getElementById('game-loading-stuck');
    if (panel) panel.hidden = true;
  };

  // endScreen: false skips "Good game." (the stuck start: no game was played).
  // to: where to go instead of exitUrl (the stuck start: the room's door, to
  // rejoin from there, signed in or not).
  let _leavingForSpot = false;
  const leaveGame = (options) => {
    if (_leavingForSpot) return;
    // Playing alone: keep your spot before the seat goes, since the account
    // takes it only from a seat alone in the room ("Saving your spot…", at
    // most 3 s). An upload still going then finishes on a later visit.
    const spotHold = _spots?.leaving('leave');
    if (!spotHold) {
      leaveGameNow(options);
      return;
    }
    _leavingForSpot = true;
    showToast(window.KNCore.spots.copy.saving);
    void spotHold.then(() => {
      _leavingForSpot = false;
      leaveGameNow(options);
    });
  };
  const leaveGameNow = ({ endScreen = true, to = exitUrl } = {}) => {
    hideStuckStart();
    dismissGameLoading({ immediate: true });
    window.KNCore?.bootAudio?.discard();
    if (stopRoomBotMatch()) destroyEmulator();
    // Notify peers this is intentional (prevents reconnect attempt)
    if (engine && KNState.peers) {
      for (const p of Object.values(KNState.peers)) {
        if (p.dc?.readyState === 'open') {
          try {
            p.dc.send('leaving');
          } catch (_) {}
        }
      }
    }
    window.KNVoice?.shutdown(); // before leave-room: its goodbyes need the room
    _sounds?.leftRoom();
    const hostedDeparture =
      socket.admitted && ownRoomPath() ? new Promise((resolve) => socket.emit('leave-room', {}, resolve)) : null;
    if (!hostedDeparture) socket.emit('leave-room', {});
    if (engine) {
      engine.stop();
      engine = null;
    }
    // Signal homepage to show feedback prompt (a room's own door has none)
    if (!_autoRoom && !hostedDeparture) {
      try {
        localStorage.setItem('kn-feedback-prompt', '1');
      } catch (_) {}
    }
    // After a game: the session page, or "Good game." (lc-room.js).
    if (endScreen && window.LCRoom?.endOfNight?.({ exitUrl: doorUrl(), homeUrl: HOME_URL, signedIn: signedIn() })) {
      setGameRunning(false);
      hibernateEmulator();
      hideToolbar();
      return;
    }
    if (hostedDeparture) {
      void Promise.race([hostedDeparture, new Promise((resolve) => setTimeout(resolve, 2000))]).then(() => {
        window.location.href = to();
      });
    } else window.location.href = to();
  };

  // ── Late-Join ROM Prompt ─────────────────────────────────────────────

  const showLateJoinRomPrompt = () => {
    // Show the overlay with only the ROM drop zone visible
    const overlay = document.getElementById('overlay');
    if (overlay) overlay.classList.remove('hidden');

    // Only the ROM step shows (lobby.css #overlay.late-join), with a line above it.
    overlay.classList.add('late-join');
    const card = document.getElementById('rom-section');
    if (card && !document.getElementById('late-join-msg')) {
      const msg = document.createElement('p');
      msg.id = 'late-join-msg';
      msg.className = 'late-join-msg';
      card.insertBefore(msg, card.firstChild);
    }
    renderLateJoinMsg();
  };

  const dismissLateJoinPrompt = () => {
    crumb('dismiss-late-join', {
      romHash: _romHash?.substring(0, 12),
      hostHash: _hostRomHash?.substring(0, 12),
      sharingEnabled: _romSharingEnabled,
      sharingDecision: _romSharingDecision,
    });
    _pendingLateJoin = false;

    // Not in until they've said it's their own copy: the prompt stays, and
    // says so (setOwnCopy comes back here once it's ticked).
    if (ownCopyMissing()) {
      _pendingLateJoin = true;
      showLateJoinRomPrompt();
      renderOwnCopy();
      return;
    }

    // Verify ROM hash before joining (skip if ROM sharing — ROM comes from host)
    if (hostRomMismatch() && _romSharingDecision !== 'accepted') {
      if (_romSharingEnabled && _romSharingDecision === null) {
        // ROM sharing available but user hasn't decided yet (e.g. auto-loaded
        // a cached ROM from a previous game). Stay on the sharing prompt so
        // they can accept the host's ROM instead of erroring out.
        _pendingLateJoin = true;
        return;
      }
      showError("Your ROM doesn't match the host's game. Drop the correct ROM to rejoin.");
      return;
    }

    // Remove the late-join message
    const msg = document.getElementById('late-join-msg');
    if (msg) msg.parentNode.removeChild(msg);

    // Restore all sections visibility
    const overlay = document.getElementById('overlay');
    if (overlay) {
      overlay.classList.add('hidden');
      overlay.classList.remove('late-join');
    }

    // Ensure _lateJoin is set — dismissLateJoinPrompt only runs for mid-game
    // joins. The flag may have been consumed by a prior initEngine() call
    // (e.g., game-started handler for ROM sharing no-ROM path).
    if (gameRunning) _lateJoin = true;

    // Now proceed with late join
    showToolbar();
    showGameLoading();
    initEngine();
  };

  // ── UI: Overlay ────────────────────────────────────────────────────────

  // The lobby header: a Clubhouse room's sign (its crest in the room's two
  // colors, its name, "Est. 2004"), else the room's plain name. The server
  // says which (room_sign in room info, lc-plan.js), so a lapse mid-evening
  // goes back to the plain name; until it has, what the door page or home
  // remembered about the room. The crest leaves its year off: at 32px it
  // can't be read, so the year is words beside the name.
  let _roomSignKey = null;
  const lobbySign = () => {
    const said = window.LCPlan?.roomSign?.();
    if (said !== undefined) return said;
    const memo = roomMemo();
    if (memo.kind !== 'clubhouse' || typeof memo.name !== 'string' || !memo.name.trim()) return null;
    return {
      name: memo.name.trim(),
      est_year: Number.isInteger(memo.est_year) ? memo.est_year : null,
      initials: typeof memo.initials === 'string' ? memo.initials : null,
      colors: Array.isArray(memo.colors) ? memo.colors : [],
    };
  };
  const renderLobbyRoom = () => {
    const roomDisplay = document.getElementById('room-display');
    if (roomDisplay) roomDisplay.textContent = _autoRoom ? roomTitle() : roomCode;
    const sign = window.N65Crest ? lobbySign() : null;
    // The loading screen wears the same sign (web/src/loading-room.ts).
    window.KNCore?.loadingRoom?.(sign);
    const plain = document.querySelector('.lobby-room');
    const signEl = document.getElementById('room-sign');
    if (!plain || !signEl) return;
    const key = JSON.stringify(sign);
    if (key === _roomSignKey) return;
    _roomSignKey = key;
    plain.hidden = !!sign;
    signEl.hidden = !sign;
    signEl.replaceChildren();
    if (!sign) return;
    const crest = document.createElement('template');
    crest.innerHTML = window.N65Crest.svg({ name: sign.name, initials: sign.initials, colors: sign.colors, size: 32 });
    const svg = crest.content.firstElementChild;
    svg?.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'room-sign-text';
    const name = document.createElement('span');
    name.className = 'room-sign-name';
    name.textContent = sign.name;
    text.append(name);
    if (sign.est_year) {
      const est = document.createElement('span');
      est.className = 'room-sign-est';
      est.textContent = `Est. ${sign.est_year}`;
      text.append(est);
    }
    if (svg) signEl.append(svg);
    signEl.append(text);
    signEl.title = sign.name;
  };

  const showOverlay = () => {
    dismissGameLoading({ immediate: true });
    const overlay = document.getElementById('overlay');
    if (overlay) overlay.classList.remove('hidden');

    renderLobbyRoom();
    updateHostRomInfo();

    const hostControls = document.getElementById('host-controls');
    const guestStatus = document.getElementById('guest-status');

    const hostStart = document.getElementById('host-start');
    if (isHost) {
      if (hostControls) hostControls.style.display = '';
      if (hostStart) hostStart.style.display = '';
      if (guestStatus) guestStatus.style.display = 'none';
    } else {
      if (hostControls) hostControls.style.display = 'none';
      if (hostStart) hostStart.style.display = 'none';
      if (guestStatus) guestStatus.style.display = '';
    }

    // Spectators don't need ROM, gamepad, or player controls — just the player list
    const romDrop = document.getElementById('rom-drop');
    const romSharingPrompt = document.getElementById('rom-sharing-prompt');
    const gamepadArea = document.getElementById('gamepad-area');
    const watchInsteadRow = document.getElementById('watch-instead-row');
    const romLibrary = document.getElementById('rom-library');
    // The room's lobby drops a spectator's ROM section, which is empty (play.css).
    document.body.classList.toggle('kn-watching', !!isSpectator);
    if (isSpectator) {
      if (romDrop) romDrop.style.display = 'none';
      if (romLibrary) {
        romLibrary.style.display = 'none';
        romLibrary.innerHTML = '';
      }
      if (romSharingPrompt) romSharingPrompt.hidden = true;
      if (gamepadArea) gamepadArea.style.display = 'none';
      if (watchInsteadRow) watchInsteadRow.hidden = true;
      hideRomMismatch();
    } else {
      // Restore what spectator mode hid — a claim-slot transition (§7.2 M3
      // #3) re-enters this branch from a spectator's already-rendered page.
      if (romDrop) romDrop.style.display = '';
      if (gamepadArea) gamepadArea.style.display = '';
      if (!isHost) {
        // "Watch instead" (§7.2 M3 #1) — the no-ROM path that doesn't leave
        // the room. Only for a guest still choosing a ROM.
        if (watchInsteadRow) watchInsteadRow.hidden = false;
      } else if (watchInsteadRow) {
        watchInsteadRow.hidden = true;
      }
    }

    if (!isHost && !isSpectator) renderRomLibrary();

    updateNameHint();
    syncDelayPickerPlacement();

    const modeSel = document.getElementById('mode-select');
    if (modeSel) modeSel.value = mode;
    syncStreamingSwitch();
  };

  const hideOverlay = () => {
    const overlay = document.getElementById('overlay');
    if (overlay) overlay.classList.add('hidden');
  };

  // The round face on a seat: a signed-in player's account photo ("photo",
  // from the "account" event), otherwise their initial. A photo that won't
  // load shows the initial and isn't tried again.
  const _brokenPhotos = new Set();
  const setSeatFace = (el, player) => {
    const initial = (player.playerName || '?').trim().charAt(0).toUpperCase();
    const photo = player.photo && !_brokenPhotos.has(player.photo) ? player.photo : '';
    if (!photo) {
      if (el.firstElementChild || el.textContent !== initial) el.textContent = initial;
      return;
    }
    if (el.firstElementChild?.dataset.src === photo) return; // already showing it
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.dataset.src = photo;
    img.addEventListener(
      'error',
      () => {
        _brokenPhotos.add(photo);
        if (img.isConnected) el.textContent = initial;
      },
      { once: true },
    );
    img.src = photo;
    el.replaceChildren(img);
  };

  // The mark by a seat's name: who they are to Long Couch. A guest's is a
  // dashed ring around their initial, a signed-in player's a solid ring around
  // their photo, and a 3-day pass or Clubhouse a gold one ("tier" in users-updated).
  const SEAT_TIERS = {
    guest: 'Guest (not signed in)',
    'signed-in': 'Signed in',
    'day-pass': 'Signed in, with a 3-day pass',
    clubhouse: 'Signed in, with Clubhouse',
  };
  const setSeatMark = (el, player) => {
    if (!player) {
      el.hidden = true;
      delete el.dataset.tier;
      el.removeAttribute('title');
      el.removeAttribute('role');
      el.removeAttribute('aria-label');
      el.replaceChildren();
      return;
    }
    const tier = SEAT_TIERS[player.tier] ? player.tier : 'guest';
    el.hidden = false;
    el.dataset.tier = tier;
    el.title = SEAT_TIERS[tier];
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', SEAT_TIERS[tier]);
    setSeatFace(el, player);
  };

  const updatePlayerList = (players, spectators, ownerSid) => {
    // Seat -> player or bot, for the face tiles (faces.js), whatever the slot DOM holds.
    const faceSeats = [null, null, null, null];
    // In a CouchBot game, the levels playing now (a level change lands here first).
    const botFaceSeats =
      _roomBotMatch && _roomBotMatch.game !== 'goldeneye'
        ? _roomBotMatch.seats.map(({ level }, index) => ({ slot: index + 1, level }))
        : _roomBotMatch?.seats || lastUsersData?.botSeats || [];
    for (const { slot, level } of botFaceSeats) {
      if (Number.isInteger(slot) && slot >= 0 && slot < 4) faceSeats[slot] = { bot: level };
    }
    for (const [pid, entry] of Object.entries(players || {})) {
      if (Number.isInteger(entry?.slot) && entry.slot >= 0 && entry.slot < 4) {
        faceSeats[entry.slot] = {
          pid,
          name: entry.playerName,
          photo: entry.photo,
          self: !!socket?.id && entry.socketId === socket.id,
        };
      }
    }
    window.KNFaces?.setSeats(faceSeats);
    // A free room seats 2 people: the places past its limit say what opens them
    // (lc-room.js copy), or take a CouchBot, which isn't a person.
    const maxSeats = Number(window.LCPlan?.features?.()?.max_players) || 4;
    // CouchBots, on the host's page. Ones already seated keep their Remove
    // whatever game is loaded.
    const botApi = window.KNCore?.roomBots;
    const bots = isHost && !gameRunning && lastUsersData?.couchBots === true ? lastUsersData.botSeats || [] : [];
    const botGame = botApi?.game(_romHash) || _couchBotChallenge?.game || 'goldeneye';
    // Mario Tennis is singles: once its one CouchBot is seated, the other open
    // places say so, and offer neither another CouchBot nor a friend.
    const singles = isHost && !gameRunning && window.KNCore?.couchbots?.mostBots?.(botGame) === 1;
    const botsFull = singles && bots.length >= 1;
    const canAddBots = couchBotsOffered(players, spectators) && !botsFull;
    const changeBot = (slot) => (level, acknowledge) => {
      socket.emit('set-bot-seat', { slot, level }, (error) => {
        if (error) showToast(error);
        acknowledge(error);
      });
    };
    const friendLine = document.getElementById('bot-friend-line');
    if (friendLine) {
      // Said once, under the players, on Free, while a place past the limit is
      // open: a friend there needs a pass, a CouchBot doesn't.
      const taken = new Set([...Object.values(players).map((p) => p.slot), ...bots.map((b) => b.slot)]);
      const openPastLimit = [1, 2, 3].some((slot) => slot >= maxSeats && !taken.has(slot));
      const line = canAddBots && openPastLimit && window.LCPlan?.isFree?.() ? botApi?.friendLine(maxSeats) || '' : '';
      friendLine.hidden = !line;
      if (friendLine.textContent !== line) friendLine.textContent = line;
    }
    // Couch seats: more players on the host's screen. Only the host's page drives
    // them, and only while nobody else is in the room (the server clears them).
    // The way in is under the host's controls (#couch-offer), never an open seat:
    // those are for friends online.
    const couchApi = window.KNCore?.couchSeats;
    const couchSlots = isHost ? (lastUsersData?.couchSeats || []).map(({ slot }) => slot) : [];
    const canManageCouch =
      isHost &&
      !gameRunning &&
      Object.keys(players).length + Object.keys(spectators).length === 1 &&
      !lastUsersData?.botSeats?.length;
    const setCouchSeat = (slot, seated, acknowledge) => {
      socket.emit('set-couch-seat', { slot, seated }, (error) => {
        if (error) showToast(error);
        acknowledge(error);
      });
    };
    // The next open seat a player on this screen would take.
    const couchNext = [1, 2, 3].find(
      (slot) =>
        slot < maxSeats &&
        !couchSlots.includes(slot) &&
        !Object.values(players).some((p) => p.slot === slot) &&
        !(lastUsersData?.botSeats || []).some((seat) => seat.slot === slot),
    );
    couchApi?.sync(couchSlots, refreshSeats, canManageCouch ? { slot: couchNext, change: setCouchSeat } : null);
    const couchOfferEl = document.getElementById('couch-offer');
    if (couchOfferEl) couchApi?.renderOffer(couchOfferEl);
    const ownerName = Object.values(players || {}).find((p) => ownerSid && p.socketId === ownerSid)?.playerName;
    let inviteSeat = null; // the first open seat: it holds the invite link
    const lockedSeats = []; // past the plan's limit: the host's way to them
    for (let i = 0; i < 4; i++) {
      const slotEl = document.querySelector(`.player-slot[data-slot="${i}"]`);
      if (!slotEl) continue;
      const nameEl = slotEl.querySelector('.name');
      if (!nameEl) continue;

      let playerInSlot = null;
      let playerId = null;
      for (const [pid, entry] of Object.entries(players)) {
        if (entry.slot === i) {
          playerInSlot = entry;
          playerId = pid;
          break;
        }
      }
      const bot = bots.find((seat) => seat.slot === i);
      if (bot) playerInSlot = { playerName: `CouchBot · ${bot.level}` };
      const couch = !bot && !playerInSlot && couchSlots.includes(i);
      if (couch) playerInSlot = { playerName: `Player ${i + 1}` };
      const couchPad = couch ? couchApi?.padName(i) : null;
      couchApi?.renderSeat(slotEl, i, {
        seated: couch,
        // A seat past the limit (a pass ran out) can still be removed.
        change: canManageCouch && couch ? (seated, acknowledge) => setCouchSeat(i, seated, acknowledge) : undefined,
      });
      // An open place for a CouchBot: Players 2 to 4 on every plan.
      const botPlace = canAddBots && i > 0 && !playerInSlot;
      // Mario Tennis with its CouchBot seated: nobody else plays.
      const singlesPlace = botsFull && i > 0 && !playerInSlot;
      const voiceEl = slotEl.querySelector('.voice-ind');
      if (voiceEl) {
        if (playerId) voiceEl.dataset.voiceId = playerId;
        else delete voiceEl.dataset.voiceId;
      }

      const gpEl = slotEl.querySelector('.gamepad');
      const devEl = slotEl.querySelector('.device');
      const romEl = slotEl.querySelector('.rom-status');
      const claimBtn = slotEl.querySelector('.claim-slot-btn');
      const tagEl = slotEl.querySelector('.seat-tag');
      const initialEl = slotEl.querySelector('.seat-initial');
      const markEl = slotEl.querySelector('.seat-mark');

      if (playerInSlot) {
        if (claimBtn) claimBtn.hidden = true;
        const isOwner = !!ownerSid && playerInSlot.socketId === ownerSid;
        const isSelf = !!socket && playerInSlot.socketId === socket.id;
        if (isSelf) syncControlsWithRoom(playerInSlot);
        slotEl.dataset.state = 'taken';
        slotEl.classList.toggle('is-self', isSelf);
        slotEl.classList.toggle('is-host', isOwner);
        slotEl.setAttribute('aria-label', `Player ${i + 1}: ${playerInSlot.playerName}${isOwner ? ', host' : ''}`);
        // A CouchBot's name and face are room-bots.ts's (its level's bars and eyes).
        if (!bot) nameEl.textContent = playerInSlot.playerName;
        nameEl.classList.remove('empty');
        if (/\b(a21|agent[- ]?21|atwenty0ne)\b/i.test(playerInSlot.playerName)) nameEl.dataset.a21 = '1';
        else delete nameEl.dataset.a21;
        if (initialEl && !bot) setSeatFace(initialEl, playerInSlot);
        if (markEl) setSeatMark(markEl, bot || couch ? null : playerInSlot);
        if (tagEl) {
          const tags = [];
          if (isSelf) tags.push('You');
          if (isOwner) tags.push('Host');
          if (couch) tags.push('Next to you');
          tagEl.replaceChildren(
            ...tags.map((t) => {
              const tag = document.createElement('span');
              tag.className = `tag tag-${t.toLowerCase().replace(/\s+/g, '-')}`;
              tag.textContent = t;
              return tag;
            }),
          );
        }
        // Has the game (pre-game only). Only the exception is shown: "Needs the
        // game" until they have it; after that the words are for screen readers.
        if (romEl) {
          // A streamed room: only the host plays from a game file.
          if (!gameRunning && !bot && !couch && !(roomStreaming() && !isOwner)) {
            const ready = !!playerInSlot.romReady;
            if (ready) {
              const said = document.createElement('span');
              said.className = 'sr-only';
              said.textContent = 'Game loaded';
              if (romEl.textContent !== 'Game loaded') romEl.replaceChildren(said);
            } else if (romEl.textContent !== 'Needs the game') romEl.textContent = 'Needs the game';
            romEl.className = `rom-status${ready ? ' ready' : ' chip not-ready'}`;
          } else {
            romEl.textContent = '';
            romEl.className = 'rom-status';
          }
        }
        // Controls: what this player plays with (an icon), with a small check once
        // they've tried this game's buttons on it in the lobby (the controls check).
        if (gpEl && couch) {
          // Their own controller: lit once it's theirs.
          gpEl.textContent = '';
          gpEl.className = `gamepad input-icon${couchPad && !gameRunning ? ' ready' : ''}`;
          gpEl.dataset.input = 'gamepad';
          gpEl.title = couchPad ? `Controller: ${couchPad}` : 'Waiting for a button on their controller';
          gpEl.setAttribute('aria-label', gpEl.title);
          gpEl.removeAttribute('aria-hidden');
        } else if (gpEl && bot) {
          gpEl.className = 'gamepad';
          gpEl.title = '';
          gpEl.removeAttribute('aria-label');
          gpEl.setAttribute('aria-hidden', 'true');
        } else if (gpEl) {
          const itype = playerInSlot.inputType || 'keyboard';
          // The input the check passed on (an older server says only true: the current one).
          const checkedType =
            typeof playerInSlot.inputChecked === 'string'
              ? playerInSlot.inputChecked
              : playerInSlot.inputChecked
                ? itype
                : null;
          const shown = checkedType || itype;
          const gpLabel = shown === 'gamepad' ? 'Controller' : 'Keyboard';
          const checked = !!checkedType;
          gpEl.textContent = '';
          gpEl.className = `gamepad input-icon${checked && !gameRunning ? ' ready' : ''}`;
          gpEl.dataset.input = shown === 'gamepad' ? 'gamepad' : 'keyboard';
          gpEl.title = checked
            ? `${gpLabel}: tried this game's buttons`
            : `${gpLabel}: hasn't tried this game's buttons yet`;
          gpEl.setAttribute('aria-label', gameRunning ? gpLabel : gpEl.title);
          gpEl.removeAttribute('aria-hidden');
        }
        // A phone is worth saying; a computer is the usual.
        if (devEl) {
          const phone = playerInSlot.deviceType === 'mobile';
          devEl.textContent = '';
          devEl.className = phone ? 'device input-icon' : 'device';
          devEl.title = phone ? 'On a phone' : '';
          if (phone) {
            devEl.setAttribute('aria-label', 'On a phone');
            devEl.removeAttribute('aria-hidden');
          } else {
            devEl.removeAttribute('aria-label');
            devEl.setAttribute('aria-hidden', 'true');
          }
        }
      } else {
        // Seats past a free room's limit keep their full tile: for the host, what
        // they come with and the way to them (renderSeatUpgrade); for guests, who
        // can add them. While the host is alone they're open for a CouchBot,
        // which doesn't count as a player.
        const locked = i >= maxSeats && !botPlace && !singlesPlace;
        slotEl.dataset.state = locked ? 'locked' : 'empty';
        if (singlesPlace) {
          // Neither the invite link nor the way to more seats: singles.
        } else if (i < maxSeats) inviteSeat ||= slotEl;
        else if (locked) lockedSeats.push(slotEl);
        slotEl.classList.remove('is-self', 'is-host');
        slotEl.classList.toggle('locked-guest', locked && !isHost);
        const lockedText = isHost ? '3-day pass or Clubhouse' : `${ownerName || 'The host'} can add player ${i + 1}`;
        const openFor = !botPlace ? '' : i < maxSeats ? 'for a friend or a CouchBot' : 'for a CouchBot';
        const singlesText = singlesPlace ? botApi?.singlesSeat || 'Singles' : '';
        const openText = singlesText || (openFor ? `Open ${openFor}` : 'Open spot');
        slotEl.setAttribute(
          'aria-label',
          singlesText
            ? `Player ${i + 1}: ${singlesText}`
            : !locked
              ? `Player ${i + 1}: open${openFor ? ` ${openFor}` : ''}`
              : isHost
                ? `Player ${i + 1} comes with a 3-day pass or Clubhouse`
                : lockedText,
        );
        slotEl.removeAttribute('aria-hidden');
        nameEl.textContent = locked ? lockedText : openText;
        nameEl.classList.add('empty');
        delete nameEl.dataset.a21;
        if (initialEl) initialEl.textContent = '';
        if (markEl) setSeatMark(markEl, null);
        if (tagEl) tagEl.replaceChildren();
        if (romEl) {
          romEl.textContent = '';
          romEl.className = 'rom-status';
        }
        // Empty slot: no input/device to report. role="img" with no name is
        // an axe violation (role-img-alt); aria-hidden is correct here since
        // the empty state is already conveyed by the "Open spot" name text.
        if (gpEl) {
          gpEl.textContent = '';
          gpEl.className = 'gamepad';
          gpEl.title = '';
          gpEl.removeAttribute('aria-label');
          gpEl.setAttribute('aria-hidden', 'true');
        }
        if (devEl) {
          devEl.textContent = '';
          devEl.className = 'device';
          devEl.title = '';
          devEl.removeAttribute('aria-label');
          devEl.setAttribute('aria-hidden', 'true');
        }
        // Spectator slot-claim: "Join · needs your copy" (§7.2 M3 #3).
        // Lobby-only — hidden once the game is running.
        if (claimBtn) claimBtn.hidden = i >= maxSeats || !(isSpectator && !gameRunning);
      }
      // Last: a CouchBot's face, name, picker and level line, or an open place's
      // "+ Add a CouchBot" (web/src/room-bots.ts).
      botApi?.renderSeat(slotEl, i, {
        level: bot?.level,
        game: botGame,
        change: bot || botPlace ? changeBot(i) : undefined,
      });
    }

    renderSeatInvite(inviteSeat);
    renderSeatUpgrade(lockedSeats);
    renderReadiness(players, spectators, ownerSid);

    // One element per spectator, so each can carry a voice indicator.
    const specEl = document.getElementById('spectator-list');
    if (specEl) {
      const items = [];
      for (const [pid, s] of Object.entries(spectators)) {
        const item = document.createElement('span');
        item.className = 'spectator';
        const voiceInd = document.createElement('span');
        voiceInd.className = 'voice-ind';
        voiceInd.dataset.voiceId = pid;
        voiceInd.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.textContent = s.playerName;
        item.append(voiceInd, name);
        if (items.length) items.push(', ');
        items.push(item);
      }
      if (items.length) specEl.replaceChildren('Watching: ', ...items);
      else specEl.replaceChildren();
    }
    window.KNVoice?.paint();
  };

  // Who the room is waiting on, in one line.
  const listNames = (names) =>
    names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

  const renderReadiness = (players, _spectators, ownerSid) => {
    renderStreamedGuest();
    const entries = Object.values(players || {});
    const host = entries.find((p) => ownerSid && p.socketId === ownerSid);
    const hostName = host?.playerName || 'The host';
    const summary = document.getElementById('ready-summary');
    if (summary) {
      const streaming = normalizeMode(document.getElementById('mode-select')?.value || mode) === 'streaming';
      // Streaming runs on the host's copy alone.
      const notReady = entries.filter((p) => !p.romReady && (!streaming || (ownerSid && p.socketId === ownerSid)));
      const selfMissing = notReady.some((p) => socket && p.socketId === socket.id);
      const others = notReady.filter((p) => !(socket && p.socketId === socket.id)).map((p) => p.playerName);
      let text;
      let tone = 'wait';
      if (selfMissing) {
        // Said to you first: your file is what you can do something about.
        // Loaded but not ticked: the box is all that's left.
        const tick = localRomLoaded() && (isHost || !hostRomMismatch()) && ownCopyMissing();
        const botsSeated = isHost && !!lastUsersData?.botSeats?.length && !localRomLoaded();
        const mine = tick
          ? 'Tick \u201cI\u2019m using my own copy\u201d to finish loading the game.'
          : botsSeated
            ? window.KNCore?.roomBots?.loadLine(_couchBotChallenge?.game ?? null, lastUsersData.botSeats.length) ||
              'You still need to load the game.'
            : 'You still need to load the game.';
        text = others.length
          ? `${mine} Also waiting on ${listNames(others)}.`
          : isHost || tick
            ? mine
            : `${mine} Stuck? Ask ${host ? hostName : 'the host'}.`;
        tone = 'you';
      } else if (isHost && lastUsersData?.botSeats?.length) {
        const reason = botStartBlocked();
        const botApi = window.KNCore?.roomBots;
        text = reason || botApi?.startLine(botApi.game(_romHash), lastUsersData.botSeats.length) || '';
        tone = reason ? 'wait' : 'ok';
      } else if (isHost && lastUsersData?.couchSeats?.length) {
        // Until the host's own controller is in, the next one pressed is Player 1's.
        const couch = window.KNCore?.couchSeats;
        const waiting = couch ? (couch.hostPad() ? couch.waiting() : [0]) : [];
        text = waiting.length
          ? `Player ${waiting[0] + 1}: press any button on your controller.`
          : 'Press Start. You all play right here on this screen, each on your own controller.';
        tone = waiting.length ? 'wait' : 'ok';
      } else if (entries.length < 2) {
        text = !isHost
          ? 'Waiting for more players.'
          : couchBotsOffered(players, _spectators)
            ? 'Waiting for friends. Send them the link, or add a CouchBot.'
            : 'Waiting for friends. Send them the link in the open seat.';
      } else if (others.length) {
        text = `Waiting on ${listNames(others)} to load the game.`;
      } else {
        // Nobody's blocked: who starts, and what happens then. (The tiles show who
        // hasn't tried their controls; that never holds up Start.)
        text = isHost
          ? 'Everyone has the game. Press Start, then you all pick your players in the game.'
          : isSpectator
            ? `Everyone has the game. ${hostName} starts it.`
            : `Everyone has the game. ${hostName} starts it, then you all pick your players in the game.`;
        tone = 'ok';
      }
      if (summary.textContent !== text) summary.textContent = text;
      summary.dataset.tone = tone;
    }
  };

  // Open places take a CouchBot: for every host, on any plan, while they're
  // alone in the room (nobody else, nobody on their screen), and while no game
  // is loaded yet or the loaded one has CouchBots.
  const couchBotsOffered = (players, spectators) =>
    isHost &&
    !gameRunning &&
    lastUsersData?.couchBots === true &&
    Object.keys(players || {}).length + Object.keys(spectators || {}).length === 1 &&
    !lastUsersData.couchSeats?.length &&
    (!_romHash || !!window.KNCore?.roomBots?.supports(_romSource, _romHash));

  let loadingLobbyBots = null;
  const loadLobbyBots = () => {
    const botApi = window.KNCore?.roomBots;
    const hash = _romHash;
    if (loadingLobbyBots === hash || !botApi?.supports(_romSource, hash) || botApi.available(hash)) return;
    loadingLobbyBots = hash;
    void botApi.load(hash).then(() => {
      if (loadingLobbyBots === hash) loadingLobbyBots = null;
      if (hash !== _romHash || !lastUsersData?.botSeats?.length || gameRunning) return;
      refreshReadiness();
      updateStartButton(lastUsersData.players);
    });
  };

  const botStartBlocked = () => {
    const botApi = window.KNCore?.roomBots;
    if (_romChecking || !botApi?.supports(_romSource, _romHash))
      return `CouchBots need your copy of ${botApi?.gameFiles(null, lastUsersData?.botSeats?.length || 1) || 'the game'}.`;
    // Mario Tennis is singles: one CouchBot.
    const tooMany = botApi.tooManyBots(botApi.game(_romHash), lastUsersData?.botSeats?.length || 0);
    if (tooMany) return tooMany;
    if (!botApi.available(_romHash)) return 'The CouchBots are loading or unavailable.';
    return '';
  };

  const updateStartButton = (players) => {
    const btn = document.getElementById('start-btn');
    if (!btn || !isHost) return;
    const sel = document.getElementById('mode-select');
    const selectedMode = sel ? sel.value : mode;
    const playerCount = Object.keys(players).length;
    const entries = Object.values(players);

    if (lastUsersData?.botSeats?.length) {
      const reason = botStartBlocked();
      btn.disabled = !!reason || !entries.some((p) => p.socketId === socket.id && p.romReady);
      btn.textContent = 'Start game';
      btn.title = reason;
    } else if (lastUsersData?.couchSeats?.length) {
      // Everyone plays on this screen: only the host needs the game.
      btn.disabled = !entries.some((p) => p.socketId === socket.id && p.romReady);
      btn.textContent = 'Start game';
      btn.title = '';
    } else if (playerCount < 1) {
      btn.disabled = true;
      btn.textContent = 'Start game';
      btn.title = '';
    } else if (selectedMode === 'streaming' && playerCount < 2) {
      btn.disabled = true;
      btn.textContent = 'Start game (needs 2 players)';
    } else if (selectedMode === 'streaming') {
      // Streaming: the host runs the only emulator, so only the host's copy
      // counts, loaded and ticked (the server checks the same).
      const hostReady = entries.some((p) => p.socketId === socket.id && p.romReady);
      btn.disabled = !hostReady;
      btn.textContent = 'Start game';
      btn.title = hostReady ? '' : 'Load your game first';
    } else {
      // Rollback: check ROMs loaded
      const allReady = entries.every((p) => p.romReady);
      if (!allReady && !_romSharingEnabled) {
        // The bar beside it names who the room is waiting on (renderReadiness).
        btn.disabled = true;
        const readyCount = entries.filter((p) => p.romReady).length;
        btn.textContent = `Start game \u00b7 waiting on ${playerCount - readyCount}`;
        btn.title = `${readyCount} of ${playerCount} have the game`;
      } else {
        btn.disabled = false;
        btn.textContent = 'Start game';
        btn.title = '';
      }
    }
  };

  // ── UI: Toolbar ────────────────────────────────────────────────────────

  let _loadingTimeoutId = null;
  let _startTimeoutId = null; // initEngine's 30 s "did the game come up?" check
  let _loadingFadeTimer = null;

  const showGameLoading = () => {
    const el = document.getElementById('game-loading');
    hideStuckStart();
    if (_loadingFadeTimer) clearTimeout(_loadingFadeTimer);
    _loadingFadeTimer = null;
    if (el?.classList.contains('fade-out')) window.KNCore?.loading?.cancel();
    window.KNCore?.loading?.begin();
    if (el) {
      el.classList.remove('hidden', 'fade-out');
    }
    // Show a reassurance message if loading takes more than 15 seconds
    if (_loadingTimeoutId) clearTimeout(_loadingTimeoutId);
    _loadingTimeoutId = setTimeout(() => {
      const text = document.getElementById('game-loading-text');
      if (text && !el?.classList.contains('hidden')) {
        text.textContent = 'Still loading — this can take a moment on first boot...';
      }
    }, 15000);
    startBootPorts();
  };

  // Exposed so the rollback engine can re-show the overlay when a late-join
  // state arrives — guarantees the EJS canvas (which may be painting boot
  // frames) stays fully covered until the host's state is loaded.
  window.knShowGameLoading = showGameLoading;

  const dismissGameLoading = ({ immediate = false } = {}) => {
    if (_loadingTimeoutId) {
      clearTimeout(_loadingTimeoutId);
      _loadingTimeoutId = null;
    }
    if (_startTimeoutId) {
      clearTimeout(_startTimeoutId);
      _startTimeoutId = null;
    }
    const el = document.getElementById('game-loading');
    if (immediate) {
      window.KNCore?.loading?.cancel();
      if (_loadingFadeTimer) clearTimeout(_loadingFadeTimer);
      _loadingFadeTimer = null;
      el?.classList.add('hidden');
      el?.classList.remove('fade-out');
      stopBootPorts();
      return;
    }
    if (!el || el.classList.contains('hidden')) return;
    const fade = () => {
      if (el.classList.contains('hidden') || el.classList.contains('fade-out')) return;
      stopBootPorts();
      el.classList.add('fade-out');
      _loadingFadeTimer = setTimeout(() => {
        el.classList.add('hidden');
        el.classList.remove('fade-out');
        _loadingFadeTimer = null;
        window.KNCore?.loading?.cancel();
      }, 400);
    };
    if (window.KNCore?.loading) window.KNCore.loading.afterMinimum(fade);
    else fade();
  };

  const showToolbar = () => {
    const toolbar = document.getElementById('toolbar');
    if (toolbar) toolbar.classList.remove('hidden');

    const roomEl = document.getElementById('toolbar-room');
    // A room shows its name, else the code from its /r/ link (rm k7f3 pine -> k7f3-pine).
    const friendly = /^rm[a-z2-7]{8}$/.test(roomCode) ? `${roomCode.slice(2, 6)}-${roomCode.slice(6)}` : roomCode;
    const named = roomTitle() !== ROOM_TITLE || !ownRoomPath(); // a permanent room's name, or the open room's
    const name = _autoRoom && named ? roomTitle() : friendly;
    // A Clubhouse room wears its crest and colors (the door page remembered them).
    const brand = roomMemo().kind === 'clubhouse' ? roomCode : null;
    if (window.KNCore?.toolbar) window.KNCore.toolbar.setRoom(brand, name);
    else if (roomEl) roomEl.textContent = name;

    const endBtn = document.getElementById('toolbar-end');
    if (endBtn) endBtn.style.display = isHost ? '' : 'none';
  };

  const hideToolbar = () => {
    const toolbar = document.getElementById('toolbar');
    if (toolbar) toolbar.classList.add('hidden');
    hideInfoOverlay();
  };

  // ── UI: Info Overlay ──────────────────────────────────────────────────

  let _infoVisible = false;
  let _infoInterval = null;

  const toggleInfoOverlay = () => {
    _infoVisible = !_infoVisible;
    const el = document.getElementById('info-overlay');
    const btn = document.getElementById('toolbar-info');
    if (_infoVisible) {
      if (el) el.classList.remove('hidden');
      btn?.setAttribute('aria-checked', 'true');
      if (!_infoInterval) _infoInterval = setInterval(updateInfoOverlay, 500);
      updateInfoOverlay();
    } else {
      hideInfoOverlay();
    }
  };

  const hideInfoOverlay = () => {
    _infoVisible = false;
    const el = document.getElementById('info-overlay');
    const btn = document.getElementById('toolbar-info');
    if (el) el.classList.add('hidden');
    btn?.setAttribute('aria-checked', 'false');
    if (_infoInterval) {
      clearInterval(_infoInterval);
      _infoInterval = null;
    }
  };

  const updateInfoOverlay = () => {
    const info = engine?.getInfo?.() ?? null;

    const headerEl = document.getElementById('info-header');
    const statsEl = document.getElementById('info-stats');
    const peersEl = document.getElementById('info-peers');

    if (!info) {
      if (headerEl) headerEl.textContent = '';
      if (statsEl) statsEl.textContent = 'FPS: -- | Ping: --';
      if (peersEl) peersEl.textContent = '';
      return;
    }

    // Header: mode + input type
    const inputType = window.GamepadManager?.hasGamepad?.(mySlot) ? 'Gamepad' : 'Keyboard';
    const engineMode = normalizeMode(info.mode);
    const modeLabel = engineMode === 'streaming' ? 'Streaming' : 'Rollback';
    if (headerEl) headerEl.textContent = `${modeLabel} | ${inputType}`;

    // Stats line
    const parts = [];
    parts.push(`FPS: ${info.fps || 0}`);
    const pingStr = info.ping !== null && info.ping !== undefined ? `${Math.round(info.ping)}ms` : '--';
    parts.push(`Ping: ${pingStr}`);

    if (engineMode === 'rollback') {
      // Felt in both modes: every input, local too, applies at frame + delay (netplay-rollback.js).
      parts.push(`Delay: ${info.frameDelay}f`);
      parts.push(`Players: ${info.playerCount}`);
      if (info.rollback) {
        parts.push(`Rollback: ${info.rollback.rollbacks}/${info.rollback.predictions}`);
      }
      if (info.syncEnabled && info.resyncCount > 0) {
        parts.push(`Resyncs: ${info.resyncCount}`);
      }
    } else {
      // Streaming: codec + resolution
      if (info.codec && info.codec !== '?') parts.push(info.codec);
      if (info.resolution && info.resolution !== '?x?') parts.push(info.resolution);
      parts.push(`Players: ${info.playerCount}`);
    }
    if (statsEl) statsEl.textContent = parts.join(' | ');

    // Peers detail
    const peerLines = [];
    if (engineMode === 'rollback' && info.peers) {
      for (const p of info.peers) {
        const pRtt = p.rtt !== null ? `${Math.round(p.rtt)}ms` : '--';
        peerLines.push(`P${p.slot + 1}: ${pRtt}`);
      }
    } else if (info.mode === 'streaming') {
      // Streaming-specific detail (values are numeric from gatherStats)
      if (info.encodeTime !== null) peerLines.push(`Encode: ${info.encodeTime}ms`);
      if (info.bitrate !== null) peerLines.push(`BW: ${info.bitrate}Mbps`);
      if (info.jitter !== null) peerLines.push(`Jitter: ${info.jitter}ms`);
      if (info.lossRate && info.lossRate > 0) peerLines.push(`Loss: ${info.lossRate}%`);
    }
    if (peersEl) peersEl.textContent = peerLines.join(' | ');
  };

  // ── UI: Toast Notifications ───────────────────────────────────────────

  const showSyncStatus = (_msg) => {
    // Intentionally silent — updating toolbar-status wraps the toolbar on mobile,
    // shrinking #game and triggering EJS ResizeObserver (canvas clear).
  };

  const showToast = (msg) => {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = msg;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('fade-out');
      setTimeout(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    }, 2700);
  };

  // Expose toast/error for cross-module UI surfacing (P1-3). Other modules
  // (shared.js, netplay-rollback.js) can call these to show user-visible
  // messages instead of failing silently.
  window.knShowToast = showToast;

  // ── UI: Error ──────────────────────────────────────────────────────────

  const showError = (msg) => {
    dismissGameLoading({ immediate: true });
    window.KNCore?.bootAudio?.discard();
    crumb('error', msg);
    flushBreadcrumbs(msg);
    const el = document.getElementById('error-msg');
    if (!el) return;
    el.classList.remove('hidden');
    const card = el.querySelector('.error-card');
    if (!card) return;
    card.innerHTML = '';
    const h3 = document.createElement('h3');
    h3.textContent = 'Error';
    const p = document.createElement('p');
    p.textContent = msg;
    const a = document.createElement('a');
    a.href = roomHome();
    a.className = 'error-back';
    // The room's own link leads back into it, so it's a retry.
    a.textContent = _autoRoom ? 'Try again' : 'Back to Lobby';
    card.appendChild(h3);
    card.appendChild(p);
    card.appendChild(a);
    // Say it out loud, and put the keyboard on the way out.
    h3.id = 'error-title';
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-labelledby', 'error-title');
    card.setAttribute('aria-describedby', 'error-detail');
    p.id = 'error-detail';
    a.focus();
  };

  // Expose for cross-module UI surfacing — see knShowToast comment above.
  window.knShowError = showError;

  const showRoomFullBanner = () => {
    const banner = document.createElement('div');
    banner.className = 'room-full-banner';
    banner.innerHTML = '<span>Game is full \u2014 you\u2019ve joined as a spectator</span>';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'banner-close';
    closeBtn.textContent = '\u2715';
    closeBtn.onclick = () => {
      banner.remove();
    };
    banner.appendChild(closeBtn);
    document.body.appendChild(banner);
    setTimeout(() => {
      if (banner.parentNode) banner.remove();
    }, 5000);
  };

  // ── UI: Copy Link ─────────────────────────────────────────────────────

  // Invite links land on the invite page (landing-design §7.2 M2), which
  // wakes the server if needed and says what Join and Watch need before
  // handing off to this page.
  // A room with a fixed address is invited to by that address, its own front
  // door: a Clubhouse room's /<slug> once the server has said (room_sign),
  // else /r/<code> (or / for the open room), with its door code when this
  // browser has it, as the owner's invite link on home does.
  // Other rooms' links go to the invite page, which takes spectate=1.
  const inviteUrl = (spectate) => {
    if (!_autoRoom && !ownRoomPath()) {
      return `${window.location.origin}/join?room=${encodeURIComponent(roomCode)}${spectate ? '&spectate=1' : ''}`;
    }
    const params = new URLSearchParams();
    if (roomDoor()) params.set('code', roomDoor());
    if (spectate && ownRoomPath()) params.set('spectate', '1');
    const query = params.toString();
    return `${window.location.origin}${roomHome()}${query ? `?${query}` : ''}`;
  };
  // The room's link may change once the server says its sign: the seat's
  // invite box shows the new one.
  const refreshSeatInvite = () => {
    const invite = document.getElementById('seat-invite');
    const input = document.getElementById('seat-invite-url');
    if (!invite || !input || invite.hidden) return;
    const url = inviteUrl(false);
    if (input.value === url) return;
    input.value = url;
    requestAnimationFrame(fitSeatInvite);
  };

  // An invite is the link alone: the page it opens says what friends need.
  const copyInvite = () => copyToClipboard(inviteUrl(false), 'Invite link');

  // The invite in the next open seat: the link in a box, scrolled to its end
  // (the part people read out: ".com/r/abcd-efgh"). Every player sees it, not
  // spectators or a late joiner; it moves as seats fill and goes once the game
  // runs. A click anywhere on the box copies the link and says so on its button.
  let _seatInviteDone = null;
  const fitSeatInvite = () => {
    const input = document.getElementById('seat-invite-url');
    if (!input || !input.offsetParent) return;
    input.scrollLeft = input.scrollWidth;
    input.parentElement.classList.toggle('clipped', input.scrollWidth > input.clientWidth + 1);
  };
  // It can be filled in before it's laid out (and moves between tiles), so it
  // fits itself whenever its size changes, including from nothing.
  let _seatInviteFit = null;
  const renderSeatInvite = (seatEl) => {
    const invite = document.getElementById('seat-invite');
    const input = document.getElementById('seat-invite-url');
    if (!invite || !input) return;
    const show = !!seatEl && !isSpectator && !_lateJoin && !gameRunning;
    if (show) {
      const view = seatEl.querySelector('.seat-view');
      if (view && invite.parentElement !== view) view.append(invite);
      const url = inviteUrl(false);
      if (input.value !== url) input.value = url;
    }
    invite.hidden = !show;
    if (!_seatInviteFit && 'ResizeObserver' in window) {
      _seatInviteFit = new ResizeObserver(fitSeatInvite);
      _seatInviteFit.observe(input);
    }
    if (show) requestAnimationFrame(fitSeatInvite);
  };
  const copySeatInvite = async () => {
    const input = document.getElementById('seat-invite-url');
    const btn = document.getElementById('seat-invite-copy');
    const label = btn?.querySelector('.seat-invite-copy-text');
    if (!input || !btn || !label) return;
    input.select();
    if (!(await copyToClipboard(inviteUrl(false), 'Invite link', { toast: false }))) return;
    label.textContent = 'Copied';
    btn.dataset.done = '1';
    btn.setAttribute('aria-label', 'Invite link copied');
    clearTimeout(_seatInviteDone);
    _seatInviteDone = setTimeout(() => {
      label.textContent = 'Copy';
      delete btn.dataset.done;
      btn.setAttribute('aria-label', 'Copy invite link');
    }, 2000);
  };

  // The locked tiles, for a free room's host: what they come with in the first,
  // Upgrade in the last. Upgrade opens the room's own "Fill the couch" card
  // (lc-room.js openCouch), which opens checkout in a new tab so the room stays
  // put; the seats open when the plan changes (LCPlan 'plan').
  const renderSeatUpgrade = (seats) => {
    const pitch = document.getElementById('seat-pitch');
    const buy = document.getElementById('seat-buy');
    if (!pitch || !buy) return;
    const show = seats.length > 0 && isHost && !gameRunning && typeof window.LCRoom?.openCouch === 'function';
    if (show) {
      const first = seats[0].querySelector('.seat-view');
      const last = seats[seats.length - 1].querySelector('.seat-view');
      if (first && pitch.parentElement !== first) first.append(pitch);
      if (last && buy.parentElement !== last) last.append(buy);
    }
    // One locked tile: Upgrade alone.
    pitch.hidden = !show || seats.length < 2;
    buy.hidden = !show;
  };

  const copyLink = () => {
    if (_autoRoom) {
      copyInvite();
      return;
    }
    // Toggle overlay invite dropdown — positioned via JS to escape overflow:auto clipping
    const existing = document.getElementById('kn-invite-dropdown');
    if (existing) {
      existing.remove();
      return;
    }
    const btn = document.getElementById('copy-link');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();

    const dropdown = document.createElement('div');
    dropdown.id = 'kn-invite-dropdown';
    Object.assign(dropdown.style, {
      position: 'fixed',
      top: `${rect.bottom + 6}px`,
      right: `${window.innerWidth - rect.right}px`,
      background: '#1a1a2e',
      border: '1px solid #2a2a40',
      borderRadius: '8px',
      padding: '4px',
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      minWidth: '140px',
      zIndex: '99999',
    });

    const makeOption = (label, url, title, text = url, what = `${label} link`) => {
      const opt = document.createElement('button');
      opt.textContent = label;
      opt.className = 'share-option';
      opt.addEventListener('click', () => {
        shareOrCopy(url, what, title, text);
        dropdown.remove();
      });
      return opt;
    };

    dropdown.append(
      makeOption('Play', inviteUrl(false), 'Play with me on Long Couch', undefined, 'Invite link'),
      makeOption('Watch', inviteUrl(true), 'Watch my game on Long Couch'),
    );

    document.body.appendChild(dropdown);

    // Close on outside click (next tick to avoid immediate self-close)
    setTimeout(() => {
      const close = (e) => {
        if (!dropdown.contains(e.target) && e.target !== btn) {
          dropdown.remove();
          document.removeEventListener('click', close);
        }
      };
      document.addEventListener('click', close);
    }, 0);
  };

  // ── UI: In-Game Share Dropdown ──────────────────────────────────────

  const _canNativeShare = _isMobile && typeof navigator.share === 'function';

  const nativeShare = async (url, title, text = '') => {
    try {
      // A message that carries its own link goes as text, so the link isn't sent twice.
      await navigator.share(text ? { title, text } : { title, url });
    } catch (err) {
      // AbortError = user dismissed; NotAllowedError = permission denied (e.g. no gesture)
      if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        showToast('Share failed');
      }
    }
  };

  const shareOrCopy = async (url, label, title, text = url) => {
    if (_canNativeShare) {
      await nativeShare(url, title, text !== url ? text : '');
    } else {
      await copyToClipboard(text, label);
    }
  };

  // True once it's on the clipboard. { toast: false } for a control that says so itself.
  const copyToClipboard = async (text, label, { toast = true } = {}) => {
    const done = () => {
      if (toast) showToast(`${label} copied.`);
      return true;
    };
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return done();
      } catch (_) {
        /* fall through to execCommand fallback */
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    const focused = document.activeElement;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {}
    document.body.removeChild(ta);
    focused?.focus?.();
    if (ok) return done();
    showToast(`Couldn\u2019t copy. Select the ${label.toLowerCase()} and copy it yourself.`);
    return false;
  };

  // ── UI: More (overflow) Dropdown ──────────────────────────────────────

  const isPopoverOpen = (el) => {
    try {
      return !!el?.matches?.(':popover-open');
    } catch (_) {
      return false;
    }
  };

  const showMoreDropdownTopLayer = (dd) => {
    if (typeof dd?.showPopover !== 'function') return false;
    dd.setAttribute('popover', 'manual');
    try {
      if (!isPopoverOpen(dd)) dd.showPopover();
      return true;
    } catch (_) {
      dd.removeAttribute('popover');
      return false;
    }
  };

  const hideMoreDropdownTopLayer = (dd) => {
    try {
      if (typeof dd?.hidePopover === 'function' && isPopoverOpen(dd)) dd.hidePopover();
    } catch (_) {
      // Best-effort only; the z-index fallback still covers older engines.
    }
    dd?.removeAttribute?.('popover');
  };

  const positionMoreDropdown = (dd, btn) => {
    if (!dd || !btn) return;
    const rect = btn.getBoundingClientRect();
    const gap = 6;
    const edge = 8;
    dd.style.maxHeight = `${Math.max(160, rect.top - edge - gap)}px`;
    dd.style.overflowY = 'auto';
    const menuRect = dd.getBoundingClientRect();
    const left = Math.min(window.innerWidth - menuRect.width - edge, Math.max(edge, rect.right - menuRect.width));
    const top = Math.max(edge, rect.top - menuRect.height - gap);
    dd.style.left = `${left}px`;
    dd.style.top = `${top}px`;
  };

  let _moreResize = null;
  const toggleMoreDropdown = () => {
    const dd = document.getElementById('more-dropdown');
    const btn = document.getElementById('toolbar-more');
    if (!dd) return;
    const isOpen = !dd.classList.contains('hidden') || isPopoverOpen(dd);
    if (isOpen) {
      closeMoreDropdown();
    } else {
      if (btn) {
        document.body.appendChild(dd);
        dd.classList.add('floating');
      }
      dd.classList.remove('hidden');
      if (gameRunning) _spots?.menuOpened();
      const topLayer = showMoreDropdownTopLayer(dd);
      positionMoreDropdown(dd, btn);
      if (topLayer) {
        requestAnimationFrame(() => {
          if (!dd.classList.contains('hidden')) positionMoreDropdown(dd, btn);
        });
      }
      if (btn) {
        btn.classList.add('active');
        btn.setAttribute('aria-expanded', 'true');
      }
      // Switches stay open and can change the menu's height (a hint, a hidden row): keep it above the button.
      if (typeof ResizeObserver === 'function') {
        _moreResize = new ResizeObserver(() => {
          if (!dd.classList.contains('hidden')) positionMoreDropdown(dd, btn);
        });
        _moreResize.observe(dd);
      }
    }
  };

  const closeMoreDropdown = () => {
    _moreResize?.disconnect();
    _moreResize = null;
    const dd = document.getElementById('more-dropdown');
    const btn = document.getElementById('toolbar-more');
    if (dd) {
      hideMoreDropdownTopLayer(dd);
      dd.classList.add('hidden');
      dd.classList.remove('floating');
      dd.removeAttribute('style');
      const home = document.getElementById('more-wrapper');
      if (home && dd.parentElement !== home) home.appendChild(dd);
    }
    if (btn) {
      btn.classList.remove('active');
      btn.setAttribute('aria-expanded', 'false');
    }
  };

  window.KNCloseMoreDropdown = closeMoreDropdown;

  // ── Gamepad Detection ─────────────────────────────────────────────────

  // ── Input Type Detection ─────────────────────────────────────────────

  const setInputType = (type) => {
    if (type === _currentInputType) return;
    _currentInputType = type;
    if (socket?.connected) {
      socket.emit('input-type', { type });
    }
    renderControlsButton();
  };

  const setupInputTypeDetection = () => {
    // Mobile always uses gamepad (virtual touch or real) — no keyboard switching
    if (!_isMobile) {
      document.addEventListener('keydown', () => {
        setInputType('keyboard');
      });
    }

    // Gamepad → set to gamepad (checked via GamepadManager onUpdate)
    // The updateGamepadUI callback already fires on gamepad changes;
    // we piggyback on that in updateGamepadUI below.
  };

  const startGamepadManager = () => {
    if (!window.GamepadManager) return;
    GamepadManager.start({
      playerSlot: mySlot || 0,
      onUpdate: updateGamepadUI,
    });
  };

  const updateGamepadSlot = () => {
    // Re-start with correct slot when mySlot changes (after join/connect)
    if (window.GamepadManager && mySlot !== null) {
      GamepadManager.start({
        playerSlot: mySlot,
        onUpdate: updateGamepadUI,
      });
    }
  };

  // ── Keys helper ───────────────────────────────────────────────────────
  // The keyboard guide (web/src/keys, window.KNKeys) in a dialog. A keyboard
  // player sees it once by itself as a tutorial; anyone can open it from Keys
  // in the toolbar or the lobby. A new layout reaches the running game through
  // the engines' refreshKeyMap, as Configure Controller's edits do.
  const KEYS_TUTORIAL_KEY = 'kn-keys-tutorial'; // '1' once the tutorial has been shown
  let _keysHelper = null;
  let _keysHelperIsTutorial = false;
  const openKeysHelper = (tutorial) => {
    if (!window.KNKeys) return;
    _keysHelper?.close();
    // While it's open, keys are tried, not played: the game reads no local
    // input (KNState.remapActive, as Configure Controller does), and presses
    // made in the helper are dropped before play resumes.
    const wasSuppressed = KNState.remapActive;
    KNState.remapActive = true;
    _keysHelperIsTutorial = tutorial;
    _keysHelper = window.KNKeys.openHelper({
      gameId: _gameId,
      tutorial,
      onController: openControllerPanel,
      // Before the game, the engine reads the saved layout when it starts.
      onChange: () => {
        if (!gameRunning) return;
        window.NetplayRollback?.refreshKeyMap?.();
        window.NetplayStreaming?.refreshKeyMap?.();
        refreshRoomBotKeys();
      },
      onClose: () => {
        _keysHelper = null;
        _keysHelperIsTutorial = false;
        window.KNShared?.clearHeldKeys?.();
        KNState.remapActive = wasSuppressed;
        if (tutorial) _safeSet('localStorage', KEYS_TUTORIAL_KEY, '1');
      },
    });
  };
  // Once per browser: a seated player on a computer, no controller seen, ROM
  // ready, game not started. Browsers only report a pad after a button press,
  // so a quiet one counts as none; the tutorial closes like any dialog.
  const maybeKeysTutorial = () => {
    if (_keysHelper || _isMobile || isSpectator || gameRunning) return;
    if (_safeGet('localStorage', KEYS_TUTORIAL_KEY)) return;
    if (window.GamepadManager?.getDetected?.().length) return;
    if (document.getElementById('overlay')?.classList.contains('hidden')) return;
    // Remapping (the wizard or Configure Controller) owns the keys; wait for it.
    if (KNState.remapActive) {
      setTimeout(maybeKeysTutorial, 2000);
      return;
    }
    openKeysHelper(true);
  };

  // ── Controls: Controller or Keys ──────────────────────────────────────
  // One button in the toolbar for the input in use: "Controller" while a
  // controller is connected and was the last thing pressed, else "Keys" (not
  // on phones: no keyboard). Controller opens the controller panel
  // (controller-settings.js: which pad is yours, check it, change buttons),
  // as the lobby's Configure Controller does; Keys opens the keys helper.
  // Each links across to the other. Phones get it in the ⋯ menu instead.
  const padConnected = () => !!window.GamepadManager?.getDetected?.().length;
  const usingPad = () => padConnected() && (_isMobile || _currentInputType === 'gamepad');
  // Phones always show Controller (in the ⋯ menu): it's where you connect one.
  const openControllerPanel = () => {
    _keysHelper?.close();
    window.ControllerSettings?.open();
  };
  const openControls = () => {
    if (usingPad() || _isMobile || !window.KNKeys) openControllerPanel();
    else openKeysHelper(false);
  };
  let _controlsShown = '';
  const renderControlsButton = () => {
    const pad = usingPad() || _isMobile;
    const show = pad || !!window.KNKeys;
    const label = pad ? 'Controller' : 'Keys';
    const key = `${show}|${label}`;
    if (key === _controlsShown) return;
    _controlsShown = key;
    const btn = document.getElementById('toolbar-controls');
    if (btn) {
      btn.hidden = !show;
      btn.dataset.input = pad ? 'gamepad' : 'keyboard';
      btn.title = pad ? 'Your controller: pick it, check it, change buttons' : 'Your keys: switch layout and try them';
      const text = btn.querySelector('.toolbar-controls-label');
      if (text) text.textContent = label;
    }
    const more = document.getElementById('toolbar-controls-more');
    if (more) {
      more.hidden = !show;
      const text = more.querySelector('.more-option-label') || more;
      text.textContent = label;
    }
  };
  const setupControls = () => {
    window.ControllerSettings?.configure({
      slot: () => mySlot ?? 0,
      gameId: () => _gameId || roomGameId(),
      onKeys: _isMobile || !window.KNKeys ? null : () => openKeysHelper(false),
    });
    document.getElementById('toolbar-controls')?.addEventListener('click', openControls);
    document.getElementById('toolbar-controls-more')?.addEventListener('click', () => {
      closeMoreDropdown();
      openControls();
    });
    const repaint = () => setTimeout(renderControlsButton, 0); // after GamepadManager's own poll
    window.addEventListener('gamepadconnected', repaint);
    window.addEventListener('gamepadconnected', () => _sounds?.controller());
    window.addEventListener('gamepaddisconnected', repaint);
    // A controller press after typing switches the button back to Controller.
    // Browsers send no event for a press, so look a few times a second, only
    // while a game runs (the toolbar only shows then).
    setInterval(() => {
      if (gameRunning && _currentInputType !== 'gamepad' && padConnected() && !isSpectator) {
        const read = window.GamepadManager.readGamepad(mySlot ?? 0);
        const moved = (v) => Math.abs(v) > 40;
        if (read && (read.buttons || moved(read.lx) || moved(read.ly))) setInputType('gamepad');
      }
      renderControlsButton();
    }, 300);
    renderControlsButton();
  };

  // ── Leave, from the toolbar: asks first ───────────────────────────────
  // Says what happens to everyone else (server _leave, signaling.py): the
  // leaver's player slot is freed and the match keeps running; a host's
  // ownership passes to the next player. In rollback the others keep playing
  // and the leaver's input goes to zero (netplay-rollback.js
  // hardDisconnectPeer); in streaming the host runs the only emulator.
  const leaveConsequence = () => {
    if (isSpectator) return 'The game keeps going for the players.';
    const others = Object.values(lastUsersData?.players || {}).filter((p) => p.socketId !== socket?.id);
    if (!others.length) return 'You’re the only player, so this ends the game.';
    if (isHost && mode === 'streaming') return 'The game runs on your computer, so it stops for everyone.';
    if (isHost) {
      const next = others[0]?.playerName;
      return `The others keep playing${next ? ` and ${next} becomes host` : ''}. Your character stands still.`;
    }
    return 'The others keep playing, and your character stands still. You can rejoin with the invite link.';
  };
  let _leaveRelease = null;
  const confirmLeave = () => {
    const dialog = document.getElementById('leave-confirm');
    if (!dialog?.showModal) {
      leaveGame();
      return;
    }
    if (dialog.open) return;
    closeMoreDropdown();
    const body = document.getElementById('leave-confirm-body');
    if (body) body.textContent = leaveConsequence();
    // The game reads no input while this asks (as the guides dialog holds it):
    // Enter or Space here mustn't also press a game button.
    const wasSuppressed = KNState.remapActive;
    KNState.remapActive = true;
    _leaveRelease = () => {
      _leaveRelease = null;
      window.KNShared?.clearHeldKeys?.();
      if (!wasSuppressed) KNState.remapActive = false;
    };
    dialog.showModal();
    document.getElementById('leave-confirm-stay')?.focus();
  };
  const setupLeaveConfirm = () => {
    const dialog = document.getElementById('leave-confirm');
    if (!dialog) return;
    // Esc, Keep playing, and a click outside the card all close it.
    dialog.addEventListener('close', () => _leaveRelease?.());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
    document.getElementById('leave-confirm-stay')?.addEventListener('click', () => dialog.close());
    document.getElementById('leave-confirm-go')?.addEventListener('click', () => {
      dialog.close();
      leaveGame();
    });
  };

  // ── Guides ────────────────────────────────────────────────────────────
  // The guides (web/src/guides, window.KNGuides) as a dialog over the room:
  // Guides in the toolbar and the lobby, and the "?" buttons ([data-guide]).
  // The game keeps running behind it; the player's input is held exactly as
  // the keys helper holds it (KNState.remapActive, then held keys dropped).
  const setupGuides = () => {
    if (!window.KNGuides) return;
    window.KNGuides.configure({
      gameId: () => _gameId,
      // The pad guide reads this slot's pad; it never reassigns it.
      slot: () => mySlot || 0,
      state: () => (gameRunning ? (isSpectator ? 'watching' : 'playing') : 'lobby'),
      // Like the keys helper, except on release: if something else already held
      // input (Configure Controller left open), that owner clears it, not us.
      hold: () => {
        const wasSuppressed = KNState.remapActive;
        KNState.remapActive = true;
        return () => {
          window.KNShared?.clearHeldKeys?.();
          if (!wasSuppressed) KNState.remapActive = false;
        };
      },
      // As the keys helper: before the game, the engine reads the saved layout when it starts.
      onKeysChange: () => {
        if (!gameRunning) return;
        window.NetplayRollback?.refreshKeyMap?.();
        window.NetplayStreaming?.refreshKeyMap?.();
        refreshRoomBotKeys();
      },
    });
    document.getElementById('toolbar-guides-more')?.addEventListener('click', () => closeMoreDropdown());
  };

  // Check your controls (KNKeys.mountCheck, web/src/keys/check.ts): a small
  // controller that lights up, and this game's buttons to try once each. When
  // it's done on an input, the room hears it with that input (input-type
  // {checked}), and every tile can say "Controller ready".
  const roomGameId = () => {
    const hash = isHost ? _romHash : _hostRomHash;
    return (hash && _knownRoms[hash]?.game_id) || null;
  };
  // The controller in your hand, by the name on it: "DualSense", "Xbox controller".
  const padShortName = (id) => {
    if (!id) return 'Controller';
    if (/dualsense/i.test(id)) return 'DualSense';
    if (/dualshock/i.test(id)) return 'DualShock 4';
    if (/xbox/i.test(id)) return 'Xbox controller';
    if (/switch ?2 pro|pro controller 2/i.test(id)) return 'Switch 2 Pro Controller';
    if (/pro controller/i.test(id)) return 'Pro Controller';
    const name = window.GamepadManager?.displayName?.(id) || id;
    return name.length > 28 ? 'Controller' : name;
  };
  // The pad the controls were checked on: a different one starts the check over.
  let _controlsPad = null;
  // The controller assigned to your player, which is the one the check and the game read.
  const connectedPadId = () => window.GamepadManager?.getAssignments?.()[String(mySlot ?? 0)]?.gamepadId || null;

  // The step's state is only "Ready" once it's done: the steps and what you
  // just pressed say the rest. Done, it folds to "✓ Controls · DualSense".
  let _controlsFold;
  const renderInputCheck = () => {
    const state = _controlsState;
    const el = document.getElementById('input-check');
    if (!el || !state) return;
    const pad = connectedPadId();
    const done = state.passed.includes(state.kind) && (state.kind !== 'gamepad' || !!pad);
    const text = done ? 'Ready' : '';
    if (el.textContent !== text) el.textContent = text;
    el.dataset.tone = done ? 'ok' : 'hint';
    _controlsFold ??= foldFor('gamepad-area', 'controls', () => {
      // "Check again": every button gets tried again on what you're using now.
      _controlsCheck?.reset(_controlsState?.kind || 'keyboard');
    });
    _controlsFold?.set(done && !isSpectator, {
      text: `Controls \u00b7 ${state.kind === 'gamepad' ? padShortName(pad) : 'Keyboard'}`,
      action: 'Check again',
    });
  };
  const setupInputCheck = () => {
    const root = document.getElementById('controls-check');
    if (!root || _isMobile || !window.KNKeys?.mountCheck) {
      if (root) root.hidden = true;
      return;
    }
    const lobbyShowing = () => !document.getElementById('overlay')?.classList.contains('hidden');
    _controlsCheck = window.KNKeys.mountCheck(root, {
      gameId: roomGameId,
      slot: () => (isSpectator ? null : (mySlot ?? 0)),
      gameKey: () => (isHost ? _romHash : _hostRomHash) || null,
      active: () => lobbyShowing() && !gameRunning && !isSpectator && !_wizardActive,
      memoryKey: () => `kn-controls-ok:${roomCode}:${(isHost ? _romHash : _hostRomHash) || 'any'}`,
      onChange: (state) => {
        _controlsState = state;
        renderInputCheck();
        sayControls();
      },
    });
  };

  // Tell the room where this player's check stands. Resent when the room's view
  // disagrees (a reconnect, a new game the server reset first), so tiles never lie.
  const sayControls = (force = false) => {
    const state = _controlsState;
    if (!state || isSpectator || !socket?.connected) return;
    const checked = state.passed.length > 0;
    const type = checked && !state.passed.includes(state.kind) ? state.passed[0] : state.kind;
    const say = `${type}|${checked}`;
    if (say === _controlsSaid && !force) return;
    _controlsSaid = say;
    _currentInputType = type;
    socket.emit('input-type', { type, checked });
  };
  const syncControlsWithRoom = (selfEntry) => {
    const state = _controlsState;
    if (!state || !selfEntry || gameRunning || isSpectator) return;
    const roomChecked = !!selfEntry.inputChecked;
    if (roomChecked !== state.passed.length > 0) sayControls(true);
  };

  const updateGamepadUI = () => {
    const detected = window.GamepadManager ? GamepadManager.getDetected() : [];
    const assignments = window.GamepadManager ? GamepadManager.getAssignments() : {};
    const statusEl = document.getElementById('gamepad-status');

    // Update input type based on gamepad detection
    if (detected.length > 0) {
      setInputType('gamepad');
    }
    // A different controller from the one the check was done on: check it again.
    const padId = connectedPadId();
    if (padId && _controlsPad && padId !== _controlsPad && _controlsState?.passed.includes('gamepad')) {
      _controlsCheck?.reset('gamepad');
    }
    if (padId) _controlsPad = padId;
    renderInputCheck();

    if (statusEl && !_wizardActive) {
      // Connected: the icon goes green and the name is on hover (you know what's
      // in your hand); screen readers still hear it.
      const kind = statusEl.closest('.controls-kind');
      if (detected.length > 0) {
        const primary = detected[0];
        const name = `${GamepadManager.displayName(primary.id).substring(0, 40)} (${primary.profileName})`;
        statusEl.textContent = name;
        statusEl.className = 'gamepad-detected';
        if (kind) kind.title = name;
      } else {
        statusEl.textContent = 'Not connected';
        statusEl.className = '';
        if (kind) kind.title = 'Plug one in and press any button';
      }
    }

    // Hide EJS virtual gamepad when a real gamepad is connected (and vice versa)
    const ejs = window.EJS_emulator;
    if (ejs?.virtualGamepad) {
      if (detected.length > 0) {
        ejs.virtualGamepad.style.display = 'none';
      } else if (ejs.touch) {
        ejs.virtualGamepad.style.display = '';
      }
    }

    // Toggle standalone virtual gamepad (streaming mode guests)
    if (window.VirtualGamepad) {
      if (detected.length > 0) {
        VirtualGamepad.setVisible(false);
      } else if ('ontouchstart' in window) {
        VirtualGamepad.setVisible(true);
      }
    }

    // Mobile: constrain game to 4:3 for vertical centering when gamepad hides virtual controls
    const gameEl = document.getElementById('game');
    if (gameEl && 'ontouchstart' in window) {
      gameEl.classList.toggle('gamepad-connected', detected.length > 0);
    }

    // Mobile: show/hide gamepad indicator during gameplay
    const gamepadIndicator = document.getElementById('gamepad-indicator');
    if (gamepadIndicator && 'ontouchstart' in window) {
      gamepadIndicator.classList.toggle('hidden', detected.length === 0);
    }

    // A second controller plugged in (or a couch seat's coming or going): the seats show it.
    if (isHost && !gameRunning && lastUsersData) refreshSeats();
  };

  const refreshSeats = () => {
    if (!lastUsersData) return;
    updatePlayerList(lastUsersData.players || {}, lastUsersData.spectators || {}, lastUsersData.owner ?? null);
  };

  // ── Remap Wizard ──────────────────────────────────────────────────────

  const WIZARD_STEPS = [
    { prompt: 'Press: A', type: 'button', bit: 0 },
    { prompt: 'Press: B', type: 'button', bit: 1 },
    { prompt: 'Press: Start', type: 'button', bit: 3 },
    { prompt: 'Press: Z', type: 'button', bit: 12 },
    { prompt: 'Press: L', type: 'button', bit: 10 },
    { prompt: 'Press: R', type: 'button', bit: 11 },
    { prompt: 'Press: D-Up', type: 'button', bit: 4 },
    { prompt: 'Press: D-Down', type: 'button', bit: 5 },
    { prompt: 'Press: D-Left', type: 'button', bit: 6 },
    { prompt: 'Press: D-Right', type: 'button', bit: 7 },
    { prompt: 'Push stick UP', type: 'axis', bit: 19, axisGroup: 'stickY' },
    { prompt: 'Push stick DOWN', type: 'axis', bit: 18, axisGroup: 'stickY' },
    { prompt: 'Push stick LEFT', type: 'axis', bit: 17, axisGroup: 'stickX' },
    { prompt: 'Push stick RIGHT', type: 'axis', bit: 16, axisGroup: 'stickX' },
    { prompt: 'Press: C-Up', type: 'cbutton', bit: 23 },
    { prompt: 'Press: C-Down', type: 'cbutton', bit: 22 },
    { prompt: 'Press: C-Left', type: 'cbutton', bit: 20 },
    { prompt: 'Press: C-Right', type: 'cbutton', bit: 21 },
  ];

  let _wizardActive = false;
  let _wizardInGame = false; // true when wizard launched from in-game toolbar
  let _wizardStep = 0;
  let _wizardDebounce = 0;
  let _wizardRafId = null;
  let _wizardKeyHandler = null;
  let _wizardGamepadProfile = null;
  let _wizardKeyMap = null;
  let _wizardBaselineButtons = null;
  let _wizardAxisCaptures = {};
  let _wizardSnapshots = []; // state snapshots for go-back
  let _wizardHadGamepad = false;
  let _wizardHotPlugCheck = 0;
  let _wizardGamepadId = null; // whose profile the wizard saves
  let _wizardGamepadIndex = null; // the pad it listens to (null: any)

  const startWizard = (inGame) => {
    // Idempotent: if the wizard is already running, tear it down first so we
    // don't orphan the previous _wizardKeyHandler when overwriting it below.
    if (_wizardActive) cancelWizard();
    const detected = window.GamepadManager ? GamepadManager.getDetected() : [];
    // The player's own pad (picked in the controller panel), else the first one.
    const mine = window.GamepadManager?.getAssignments()[mySlot ?? 0];
    const gamepadId = mine?.gamepadId ?? (detected.length > 0 ? detected[0].id : null);
    _wizardGamepadId = gamepadId;
    _wizardGamepadIndex = mine?.gamepadIndex ?? null;

    // Initialize gamepad profile from current (default or saved)
    if (gamepadId && window.GamepadManager) {
      const current = GamepadManager.hasCustomProfile(gamepadId)
        ? JSON.parse(_safeGet('localStorage', `gamepad-profile:${gamepadId}`))
        : GamepadManager.getDefaultProfile(gamepadId);
      _wizardGamepadProfile = {
        name: 'Custom',
        buttons: { ...current.buttons },
        axes: JSON.parse(JSON.stringify(current.axes)),
        axisButtons: JSON.parse(JSON.stringify(current.axisButtons || {})),
        axisRange: current.axisRange,
        axisCenter: current.axisCenter,
        hat: current.hat ? { ...current.hat } : undefined,
        deadzone: current.deadzone || 0.3,
      };
    } else {
      _wizardGamepadProfile = null;
    }

    // Initialize keyboard map from current (saved or DEFAULT_N64_KEYMAP)
    let savedKb = null;
    try {
      savedKb = JSON.parse(_safeGet('localStorage', 'keyboard-mapping'));
    } catch (_) {}
    if (savedKb && Object.keys(savedKb).length > 0) {
      _wizardKeyMap = { ...savedKb };
    } else {
      _wizardKeyMap = {
        67: 0,
        88: 1,
        86: 3,
        38: 4,
        40: 5,
        37: 6,
        39: 7,
        84: 10,
        89: 11,
        90: 12,
        68: 16,
        65: 17,
        83: 18,
        87: 19,
        74: 20,
        76: 21,
        75: 22,
        73: 23,
      };
    }

    _wizardAxisCaptures = {};
    _wizardSnapshots = [];
    _wizardStep = 0;
    _wizardActive = true;
    KNState.remapActive = true; // exposed for netplay input suppression
    _wizardInGame = !!inGame;
    _wizardDebounce = 0;

    if (_wizardInGame) {
      // Show in-game remap overlay
      const igOverlay = document.getElementById('ingame-remap');
      if (igOverlay) igOverlay.classList.remove('hidden');
    } else {
      // Show wizard UI in pre-game overlay, hide normal controls
      const wizardEl = document.getElementById('remap-wizard');
      const controlsEl = document.getElementById('gamepad-controls');
      const statusEl = document.getElementById('gamepad-status');
      if (wizardEl) wizardEl.style.display = '';
      if (controlsEl) controlsEl.style.display = 'none';
      if (statusEl) statusEl.style.display = 'none';
    }

    // Capture baseline gamepad buttons (ignore already-pressed)
    _wizardBaselineButtons = {};
    if (gamepadId) {
      const gps = GamepadManager.nativeGetGamepads();
      for (let gi = 0; gi < gps.length; gi++) {
        if (gps[gi]) {
          for (let bi = 0; bi < gps[gi].buttons.length; bi++) {
            if (gps[gi].buttons[bi].pressed) _wizardBaselineButtons[`${gi}:${bi}`] = true;
          }
        }
      }
    }

    // Keyboard listener
    _wizardKeyHandler = (e) => {
      if (!_wizardActive) return;
      if (e.keyCode === 27) {
        cancelWizard();
        return;
      } // Escape
      e.preventDefault();
      if (Date.now() < _wizardDebounce) return;
      captureKeyboard(e.keyCode);
    };
    document.addEventListener('keydown', _wizardKeyHandler, true);

    // Track initial gamepad presence for hot-plug notifications
    const initGps = GamepadManager.nativeGetGamepads();
    _wizardHadGamepad = false;
    for (let gi2 = 0; gi2 < initGps.length; gi2++) {
      if (initGps[gi2]) {
        _wizardHadGamepad = true;
        break;
      }
    }
    _wizardHotPlugCheck = 0;

    // Start polling loop
    updateWizardPrompt();
    wizardPoll();
  };

  const cancelWizard = () => {
    const wasInGame = _wizardInGame;
    _wizardActive = false;
    KNState.remapActive = false;
    _wizardInGame = false;
    if (_wizardRafId) {
      clearTimeout(_wizardRafId);
      _wizardRafId = null;
    }
    if (_wizardKeyHandler) {
      document.removeEventListener('keydown', _wizardKeyHandler, true);
      _wizardKeyHandler = null;
    }

    if (wasInGame) {
      const igOverlay = document.getElementById('ingame-remap');
      if (igOverlay) igOverlay.classList.add('hidden');
    } else {
      const wizardEl = document.getElementById('remap-wizard');
      const controlsEl = document.getElementById('gamepad-controls');
      const statusEl = document.getElementById('gamepad-status');
      if (wizardEl) wizardEl.style.display = 'none';
      if (controlsEl) controlsEl.style.display = '';
      if (statusEl) statusEl.style.display = '';
    }
  };

  const saveWizard = () => {
    // Save gamepad profile
    const detected = window.GamepadManager ? GamepadManager.getDetected() : [];
    if (detected.length > 0 && _wizardGamepadProfile) {
      // Assemble axis captures into profile
      for (const groupName in _wizardAxisCaptures) {
        const cap = _wizardAxisCaptures[groupName];
        if (cap.index !== undefined && cap.posBit !== undefined && cap.negBit !== undefined) {
          _wizardGamepadProfile.axes[groupName] = {
            index: cap.index,
            bits: [cap.posBit, cap.negBit],
          };
        }
      }
      GamepadManager.saveGamepadProfile(_wizardGamepadId ?? detected[0].id, _wizardGamepadProfile);
    }

    // Save keyboard mapping
    try {
      _safeSet('localStorage', 'keyboard-mapping', JSON.stringify(_wizardKeyMap));
    } catch (_) {}
    // Tell the netplay engine to re-read its cached keymap so the
    // wizard's binding changes actually reach readLocalInput.
    window.NetplayRollback?.refreshKeyMap?.();
    refreshRoomBotKeys();

    cancelWizard();

    // Refresh settings panel mapping grid if open
    if (window.ControllerSettings?._refreshGrid) ControllerSettings._refreshGrid();
  };

  const resetMappings = () => {
    const detected = window.GamepadManager ? GamepadManager.getDetected() : [];
    if (detected.length > 0 && window.GamepadManager) {
      GamepadManager.clearGamepadProfile(detected[0].id);
    }
    try {
      _safeRemove('localStorage', 'keyboard-mapping');
    } catch (_) {}
    window.NetplayRollback?.refreshKeyMap?.();
    refreshRoomBotKeys();
    updateGamepadUI();
  };

  const updateWizardPrompt = () => {
    const prefix = _wizardInGame ? 'ingame-remap' : 'remap';
    const promptEl = document.getElementById(`${prefix}-prompt`);
    const progressEl = document.getElementById(`${prefix}-progress`);
    const backBtn = document.getElementById(`${prefix}-back`);
    if (promptEl) promptEl.textContent = `${WIZARD_STEPS[_wizardStep].prompt} (gamepad or key)`;
    if (progressEl) progressEl.textContent = `(${_wizardStep + 1}/${WIZARD_STEPS.length})`;
    if (backBtn) backBtn.disabled = _wizardStep === 0;
  };

  const wizardSaveSnapshot = () => {
    _wizardSnapshots.push({
      gamepadProfile: _wizardGamepadProfile ? JSON.parse(JSON.stringify(_wizardGamepadProfile)) : null,
      keyMap: _wizardKeyMap ? { ..._wizardKeyMap } : null,
      axisCaptures: JSON.parse(JSON.stringify(_wizardAxisCaptures)),
    });
  };

  const wizardAdvance = () => {
    _wizardDebounce = Date.now() + 150;
    _wizardStep++;
    if (_wizardStep >= WIZARD_STEPS.length) {
      saveWizard();
      return;
    }
    // Reset baseline for new step
    _wizardBaselineButtons = {};
    const gps = GamepadManager.nativeGetGamepads();
    for (let gi = 0; gi < gps.length; gi++) {
      if (gps[gi]) {
        for (let bi = 0; bi < gps[gi].buttons.length; bi++) {
          if (gps[gi].buttons[bi].pressed) _wizardBaselineButtons[`${gi}:${bi}`] = true;
        }
      }
    }
    updateWizardPrompt();
  };

  const wizardBack = () => {
    if (!_wizardActive || _wizardStep === 0 || _wizardSnapshots.length === 0) return;
    const snap = _wizardSnapshots.pop();
    _wizardStep--;
    _wizardGamepadProfile = snap.gamepadProfile;
    _wizardKeyMap = snap.keyMap;
    _wizardAxisCaptures = snap.axisCaptures;
    _wizardDebounce = Date.now() + 150;
    updateWizardPrompt();
  };

  const wizardSkip = () => {
    if (!_wizardActive) return;
    wizardSaveSnapshot();
    wizardAdvance();
  };

  const wizardPoll = () => {
    if (!_wizardActive) return;
    // Use setTimeout instead of rAF — lockstep overrides rAF and our
    // callback would replace the emulator's frame runner, freezing the game.
    _wizardRafId = setTimeout(wizardPoll, 16);

    if (Date.now() < _wizardDebounce) return;

    const gps = GamepadManager.nativeGetGamepads();

    // Hot-plug detection (check every ~30 frames / 500ms)
    _wizardHotPlugCheck++;
    if (_wizardHotPlugCheck % 30 === 0) {
      let hasNow = false;
      for (let hi = 0; hi < gps.length; hi++) {
        if (gps[hi]) {
          hasNow = true;
          break;
        }
      }
      if (hasNow && !_wizardHadGamepad) {
        showToast('Controller connected');
        _wizardHadGamepad = true;
      } else if (!hasNow && _wizardHadGamepad) {
        showToast('Controller disconnected');
        _wizardHadGamepad = false;
      }
    }

    const step = WIZARD_STEPS[_wizardStep];

    for (let gi = 0; gi < gps.length; gi++) {
      const gp = gps[gi];
      if (!gp) continue;
      // Another controller on the desk mustn't write into this one's buttons.
      if (_wizardGamepadIndex !== null && gi !== _wizardGamepadIndex) continue;

      // Check buttons (for button and cbutton steps)
      if (step.type === 'button' || step.type === 'cbutton') {
        for (let bi = 0; bi < gp.buttons.length; bi++) {
          if (gp.buttons[bi].pressed && !_wizardBaselineButtons[`${gi}:${bi}`]) {
            captureGamepadButton(bi, step);
            return;
          }
        }
      }

      // A hat-switch D-pad (one axis, GamepadManager.hatBits) already answers the D-pad steps:
      // pressing it moves on, keeping the hat.
      const hat = _wizardGamepadProfile?.hat?.index;
      if (step.type === 'button' && step.bit >= 4 && step.bit <= 7 && hat !== undefined) {
        if (window.GamepadManager?.hatBits?.(gp.axes[hat]) & (1 << step.bit)) {
          wizardSaveSnapshot();
          wizardAdvance();
          return;
        }
      }

      // Check axes (for axis and cbutton steps)
      if (step.type === 'axis' || step.type === 'cbutton') {
        const dz = 0.5; // higher than gameplay deadzone to avoid accidental captures
        for (let ai = 0; ai < gp.axes.length; ai++) {
          const val = gp.axes[ai];
          // Past 1 is a hat switch at rest (3.29 on an 8BitDo 64), never a stick.
          if (ai === hat || Math.abs(val) > 1.01) continue;
          if (Math.abs(val) > dz) {
            captureGamepadAxis(ai, val > 0, step);
            return;
          }
        }
      }
    }
  };

  const captureGamepadButton = (buttonIndex, step) => {
    if (!_wizardGamepadProfile) return;
    wizardSaveSnapshot();
    _wizardGamepadProfile.buttons[buttonIndex] = 1 << step.bit;
    wizardAdvance();
  };

  const captureGamepadAxis = (axisIndex, isPositive, step) => {
    if (!_wizardGamepadProfile) return;
    wizardSaveSnapshot();

    if (step.type === 'axis') {
      const group = step.axisGroup;
      if (!_wizardAxisCaptures[group]) {
        _wizardAxisCaptures[group] = {};
      }
      const cap = _wizardAxisCaptures[group];

      // Check if partner direction was already captured on a different axis
      if (cap.index !== undefined && cap.index !== axisIndex) {
        const prefix = _wizardInGame ? 'ingame-remap' : 'remap';
        const promptEl = document.getElementById(`${prefix}-prompt`);
        if (promptEl) {
          const pairName = group === 'stickY' ? 'UP' : 'LEFT';
          promptEl.textContent = `Must use same stick as ${pairName} — try again`;
          setTimeout(() => {
            updateWizardPrompt();
          }, 1000);
        }
        return;
      }

      cap.index = axisIndex;
      if (isPositive) {
        cap.posBit = step.bit;
      } else {
        cap.negBit = step.bit;
      }

      wizardAdvance();
    } else if (step.type === 'cbutton') {
      if (!_wizardGamepadProfile.axisButtons) _wizardGamepadProfile.axisButtons = {};
      if (!_wizardGamepadProfile.axisButtons[axisIndex]) {
        _wizardGamepadProfile.axisButtons[axisIndex] = { pos: 0, neg: 0 };
      }
      if (isPositive) {
        _wizardGamepadProfile.axisButtons[axisIndex].pos |= 1 << step.bit;
      } else {
        _wizardGamepadProfile.axisButtons[axisIndex].neg |= 1 << step.bit;
      }
      wizardAdvance();
    }
  };

  const captureKeyboard = (keyCode) => {
    const step = WIZARD_STEPS[_wizardStep];
    wizardSaveSnapshot();

    // Remove old entry for this keyCode (key can only map to one function)
    for (const k in _wizardKeyMap) {
      if (parseInt(k, 10) === keyCode) {
        delete _wizardKeyMap[k];
      }
    }

    // Add new entry
    _wizardKeyMap[keyCode] = step.bit;
    wizardAdvance();
  };

  // ── Delay Preference ────────────────────────────────────────────────

  const SOLO_FRAME_DELAY = 0;
  const DEFAULT_FRAME_DELAY = 2;
  const MIN_FRAME_DELAY = 1;
  const MAX_FRAME_DELAY = 9;

  const sanitizeFrameDelay = (value, fallback = DEFAULT_FRAME_DELAY, { allowZero = false } = {}) => {
    const parsed = parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    if (allowZero && parsed === SOLO_FRAME_DELAY) return SOLO_FRAME_DELAY;
    if (parsed <= 0) return fallback;
    return Math.min(MAX_FRAME_DELAY, Math.max(MIN_FRAME_DELAY, parsed));
  };

  KNState.delayAutoValue = DEFAULT_FRAME_DELAY;

  const isSoloDelayContext = () => {
    if (isSpectator || !lastUsersData?.players) return false;
    return Object.keys(lastUsersData.players).length <= 1;
  };

  const currentAutoDelayValue = () =>
    isSoloDelayContext() ? SOLO_FRAME_DELAY : sanitizeFrameDelay(KNState.delayAutoValue);

  const getDelayPreference = () => {
    if (isSoloDelayContext()) return SOLO_FRAME_DELAY;
    const autoEl = document.getElementById('delay-auto');
    const selectEl = document.getElementById('delay-select');
    if (autoEl?.checked) {
      return currentAutoDelayValue();
    }
    if (selectEl) {
      return sanitizeFrameDelay(selectEl.value);
    }
    return DEFAULT_FRAME_DELAY;
  };

  window.getDelayPreference = getDelayPreference;

  const setAutoDelay = (value) => {
    KNState.delayAutoValue = sanitizeFrameDelay(value);
    const selectEl = document.getElementById('delay-select');
    const autoEl = document.getElementById('delay-auto');
    if (selectEl && autoEl?.checked) {
      selectEl.value = String(currentAutoDelayValue());
      updateDelayEffectiveHintFromPicker();
    }
  };

  window.setAutoDelay = setAutoDelay;

  const KAILLERA_LABELS = ['LAN', 'Excellent', 'Excellent', 'Good', 'Good', 'Average', 'Average', 'Low', 'Bad', 'Bad'];

  const delayQualityLabel = (delay) => {
    const parsed = parseInt(delay, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return '';
    return KAILLERA_LABELS[Math.min(MAX_FRAME_DELAY, Math.max(MIN_FRAME_DELAY, parsed))] ?? '';
  };

  const updateDelayEffectiveHintFromPicker = () => {
    const el = document.getElementById('delay-effective');
    if (!el) return;
    syncDelaySelectSoloOption();
    syncDelaySelectVisibility();
    const autoEl = document.getElementById('delay-auto');
    const selectEl = document.getElementById('delay-select');
    if (isSoloDelayContext()) {
      if (autoEl?.checked && selectEl) selectEl.value = String(SOLO_FRAME_DELAY);
      const manualDelay = sanitizeFrameDelay(selectEl?.value);
      el.textContent = autoEl?.checked ? '(solo: no delay)' : `(solo: no delay · fixed ${manualDelay} for netplay)`;
      updateAdvancedSummaryStatuses();
      return;
    }
    let delay = selectEl?.value;
    if (autoEl?.checked) {
      delay = currentAutoDelayValue();
      if (selectEl) selectEl.value = String(delay);
    }
    const label = delayQualityLabel(delay);
    el.textContent = label ? `(${label})` : '';
    updateAdvancedSummaryStatuses();
  };

  const directAdvancedOptions = (parent) =>
    Array.from(parent?.children || []).find((el) => el.classList?.contains('advanced-options')) || null;

  const createAdvancedOptions = () => {
    const details = document.createElement('details');
    details.className = 'advanced-options';
    const summary = document.createElement('summary');
    const status = document.createElement('span');
    status.className = 'summary-status';
    summary.append(document.createTextNode('Advanced '), status);
    details.appendChild(summary);
    return details;
  };

  const syncDelaySelectSoloOption = () => {
    const selectEl = document.getElementById('delay-select');
    if (!selectEl) return;
    const autoEl = document.getElementById('delay-auto');
    let zeroOption = selectEl.querySelector('option[value="0"]');
    if (!zeroOption) {
      zeroOption = new Option('0', '0');
      selectEl.prepend(zeroOption);
    }
    zeroOption.textContent = '0';
    zeroOption.disabled = !(isSoloDelayContext() && autoEl?.checked !== false);
    if (zeroOption.disabled && selectEl.value === '0') {
      selectEl.value = String(currentAutoDelayValue() || DEFAULT_FRAME_DELAY);
    }
  };

  const normalizeDelaySelectOptions = () => {
    syncDelaySelectSoloOption();
    syncDelaySelectVisibility();
  };

  const syncDelaySelectVisibility = () => {
    const autoEl = document.getElementById('delay-auto');
    const selectEl = document.getElementById('delay-select');
    if (selectEl) selectEl.hidden = !!autoEl?.checked;
  };

  const selectedModeIsRollback = () =>
    normalizeMode(document.getElementById('mode-select')?.value || mode) === 'rollback';

  const updatePlayerControlsVisibility = (isRollbackMode = selectedModeIsRollback()) => {
    const playerControls = document.getElementById('player-controls');
    if (playerControls) playerControls.style.display = !isHost && !isSpectator && isRollbackMode ? '' : 'none';
  };

  const updateDelayPickerVisibility = (isRollbackMode = selectedModeIsRollback()) => {
    const delayPicker = document.getElementById('delay-picker');
    if (delayPicker) delayPicker.style.display = !isSpectator && isRollbackMode ? '' : 'none';
  };

  const getDelaySummaryText = () => {
    const autoEl = document.getElementById('delay-auto');
    const selectEl = document.getElementById('delay-select');
    if (isSoloDelayContext()) {
      if (autoEl?.checked) return 'Solo · no delay';
      return `Solo · no delay · Fixed ${sanitizeFrameDelay(selectEl?.value)} for netplay`;
    }
    const effective = document.getElementById('delay-effective')?.textContent.trim() || 'pending';
    return autoEl?.checked ? `Auto · effective ${effective}` : `Fixed ${sanitizeFrameDelay(selectEl?.value)}`;
  };

  const syncDelayPickerPlacement = (isRollbackMode = selectedModeIsRollback()) => {
    const hostDetails = document.querySelector('#host-controls .advanced-options');
    const playerDetails = document.querySelector('#player-controls .advanced-options');
    const delayPicker = document.getElementById('delay-picker');
    const targetDetails = isHost ? hostDetails : playerDetails;
    if (delayPicker && targetDetails && delayPicker.parentElement !== targetDetails) {
      targetDetails.appendChild(delayPicker);
    }
    updatePlayerControlsVisibility(isRollbackMode);
    updateDelayPickerVisibility(isRollbackMode);
    updateDelayEffectiveHintFromPicker();
  };

  const ensureAdvancedSummary = (details) => {
    if (!details) return null;
    let summary = Array.from(details.children).find((el) => el.tagName === 'SUMMARY');
    if (!summary) {
      summary = document.createElement('summary');
      details.prepend(summary);
    }
    if (!/^(Advanced|Room settings)/.test(summary.textContent.trim())) {
      summary.prepend(document.createTextNode('Advanced'));
    }
    let status = summary.querySelector('.summary-status');
    if (!status) {
      status = document.createElement('span');
      status.className = 'summary-status';
      summary.appendChild(status);
    }
    return status;
  };

  const normalizeAdvancedOptionsMarkup = () => {
    const hostControls = document.getElementById('host-controls');
    if (hostControls) {
      let hostDetails = directAdvancedOptions(hostControls);
      const startBtn = document.getElementById('start-btn');
      if (!hostDetails) {
        hostDetails = createAdvancedOptions();
        hostControls.insertBefore(hostDetails, startBtn?.parentElement === hostControls ? startBtn : null);
      }
      ensureAdvancedSummary(hostDetails);
      for (const id of ['rollback-options', 'rom-sharing-options', 'rom-sharing-disclaimer']) {
        const el = document.getElementById(id);
        if (el && el.parentElement !== hostDetails) hostDetails.appendChild(el);
      }
      if (startBtn?.parentElement === hostControls && startBtn.previousElementSibling !== hostDetails) {
        hostControls.insertBefore(hostDetails, startBtn);
      }
    }

    const playerControls = document.getElementById('player-controls');
    if (playerControls) {
      let delayDetails = directAdvancedOptions(playerControls);
      if (!delayDetails) {
        delayDetails = createAdvancedOptions();
        playerControls.appendChild(delayDetails);
      }
      ensureAdvancedSummary(delayDetails);
    }
    normalizeDelaySelectOptions();
    syncDelayPickerPlacement();
  };

  const normalizeGamepadControlsMarkup = () => {
    document.getElementById('remap-btn')?.remove();
    document.getElementById('reset-mapping-btn')?.remove();

    const overlaySettingsBtn = document.getElementById('overlay-settings-btn');
    if (overlaySettingsBtn) overlaySettingsBtn.textContent = 'Configure Controller';
  };

  const updateAdvancedSummaryStatuses = () => {
    const delayText = getDelaySummaryText();
    const hostStatus = document.querySelector('#host-controls .advanced-options .summary-status');
    if (hostStatus) {
      const resyncOn = document.getElementById('opt-resync')?.checked ?? false;
      const romSharingOn = document.getElementById('opt-rom-sharing')?.checked ?? false;
      hostStatus.textContent = `Resync ${resyncOn ? 'on' : 'off'} · ROM sharing ${romSharingOn ? 'on' : 'off'} · ${delayText}`;
    }

    const delayStatus = document.querySelector('#player-controls .advanced-options .summary-status');
    if (delayStatus) {
      delayStatus.textContent = delayText;
    }
  };

  const wireAdvancedSummaryStatus = () => {
    const optResync = document.getElementById('opt-resync');
    if (optResync) optResync.addEventListener('change', updateAdvancedSummaryStatuses);

    const romShareCb = document.getElementById('opt-rom-sharing');
    if (romShareCb) romShareCb.addEventListener('change', () => requestAnimationFrame(updateAdvancedSummaryStatuses));

    const delayAuto = document.getElementById('delay-auto');
    if (delayAuto) delayAuto.addEventListener('change', () => requestAnimationFrame(updateAdvancedSummaryStatuses));

    const delaySelect = document.getElementById('delay-select');
    if (delaySelect) delaySelect.addEventListener('change', updateDelayEffectiveHintFromPicker);

    updateDelayEffectiveHintFromPicker();
  };

  const showEffectiveDelay = (own, room) => {
    const el = document.getElementById('delay-effective');
    if (!el) return;
    if (room <= 0) {
      el.textContent = '(solo: no delay)';
      updateAdvancedSummaryStatuses();
      return;
    }
    const label = KAILLERA_LABELS[room] ?? '';
    if (room > own) {
      el.textContent = `(room: ${room} — ${label})`;
    } else {
      el.textContent = label ? `(${label})` : '';
    }
    updateAdvancedSummaryStatuses();
  };

  window.showEffectiveDelay = showEffectiveDelay;

  const normalizeRomSharingMarkup = () => {
    const prompt = document.getElementById('rom-sharing-prompt');
    if (prompt) {
      prompt.hidden = prompt.hidden || prompt.style.display === 'none';
      prompt.style.display = '';
      const promptText = prompt.querySelector('.rom-sharing-prompt-text');
      if (promptText) promptText.removeAttribute('style');
      const legal =
        prompt.querySelector('.rom-sharing-prompt-legal') || prompt.querySelector('.rom-sharing-prompt-text span');
      if (legal) {
        legal.classList.add('rom-sharing-prompt-legal');
        legal.removeAttribute('style');
      }
    }

    const progress = document.getElementById('rom-transfer-progress');
    if (progress) {
      progress.hidden = progress.hidden || progress.style.display === 'none';
      progress.style.display = '';
    }

    const retryBtn = document.getElementById('rom-transfer-retry');
    if (retryBtn) {
      retryBtn.hidden = retryBtn.hidden || retryBtn.style.display === 'none';
      retryBtn.style.display = '';
    }
  };

  // ── A room with a fixed address: the lobby ─────────────────────────────
  // Friends, one room: the kn-crew body class hides the parts of the lobby
  // meant for strangers (play.css); this sets the copy that changes.
  const applyRoomLobby = () => {
    document.body.classList.add('kn-crew');
    if (ownRoomPath()) {
      document.body.classList.add('kn-hosted');
      const listing = document.getElementById('listed-row');
      listing?.closest('.advanced-options')?.before(listing);
    }
    // Rooms hide the Mode picker; the host gets one switch for it instead.
    const streamingRow = document.getElementById('streaming-row');
    if (streamingRow) {
      streamingRow.closest('.advanced-options')?.before(streamingRow);
      streamingRow.hidden = false;
    }
    document.title = roomTitle();
    const copyBtn = document.getElementById('copy-link');
    if (copyBtn) {
      copyBtn.textContent = 'Copy invite';
      copyBtn.title = 'Copy the link to this room';
    }
  };

  // ── Room overlay restyle (docs/landing-design.md §7.2 M3) ───────────────

  // Unsupported-browser screen — shown before anything else loads when a
  // required feature is missing. Plain-language names for the feature-
  // detection list built at init (RTCPeerConnection, WebAssembly,
  // crossOriginIsolated).
  const _MISSING_FEATURE_LABELS = {
    RTCPeerConnection: 'peer-to-peer connections (WebRTC)',
    WebAssembly: 'WebAssembly, needed to run the emulator',
    crossOriginIsolated: 'a security feature (SharedArrayBuffer) that in-app browsers and some privacy modes turn off',
  };

  const showUnsupportedBrowser = (missing) => {
    const el = document.getElementById('unsupported-browser');
    if (!el) return;
    el.classList.remove('hidden');
    const detail = document.getElementById('unsupported-detail');
    if (detail) {
      const names = missing.map((m) => _MISSING_FEATURE_LABELS[m] || m);
      detail.textContent =
        names.length === 1
          ? `This browser can't run the game. It needs ${names[0]}.`
          : `This browser can't run the game. It's missing: ${names.join('; ')}.`;
    }
    const copyBtn = document.getElementById('unsupported-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        copyToClipboard(inviteUrl(false), 'Link');
      });
    }
    const watchBtn = document.getElementById('unsupported-watch');
    if (watchBtn) {
      // Watching only needs WebRTC (video receive) — offer it unless that's
      // also missing.
      if (!missing.includes('RTCPeerConnection') && roomCode) {
        watchBtn.hidden = false;
        watchBtn.addEventListener('click', () => {
          if (_autoRoom) {
            // The room's link would seat this browser as a player again.
            const url = new URL(window.location.href);
            url.searchParams.set('spectate', '1');
            window.location.href = url.href;
            return;
          }
          window.location.href = inviteUrl(true);
        });
      } else {
        watchBtn.hidden = true;
      }
    }
  };

  // ── "Watch instead" — player releases their slot to spectate without
  // leaving the room (server event: release-slot). Lobby-only.
  const releaseSlot = () => {
    if (!socket?.connected) return;
    socket.emit('release-slot', {}, (err) => {
      if (err) {
        showToast(err);
        return;
      }
      // isSpectator flips on the users-updated broadcast this triggers.
    });
  };

  // ── Name: gentle nudge, never a block (docs/landing-design.md §7.4/§7.11) —
  // "Player" is an allowed name; this just invites picking a real one.
  const updateNameHint = () => {
    const hint = document.getElementById('name-hint');
    if (!hint) return;
    hint.hidden = !(playerName || '').trim() || playerName.trim().toLowerCase() !== 'player';
    // Room settings stay closed, unless your name is still the default: then that's where to look.
    const options = document.getElementById('room-options');
    if (options && !hint.hidden) options.open = true;
  };

  // ── Spectator slot-claim ("Join · needs your copy") ─────────────────────
  const wireClaimSlotButtons = () => {
    const list = document.getElementById('player-list');
    if (!list || list.dataset.claimWired) return;
    list.dataset.claimWired = '1';
    list.addEventListener('click', (e) => {
      const btn = e.target.closest('.claim-slot-btn');
      if (!btn || btn.hidden || btn.disabled) return;
      if (mode !== 'streaming' && emulatorMissing().length) {
        showToast("This browser can't run the game — you can keep watching.");
        return;
      }
      const slot = Number(btn.dataset.slot);
      btn.disabled = true;
      socket.emit('claim-slot', { slot }, (err) => {
        btn.disabled = false;
        if (err) showToast(err);
      });
    });
  };

  // ── Match start — readiness for the spinning couch ────────────────────
  // Read the same real roster/peer state the former port bars used. The
  // TypeScript branding layer turns it into opacity; no game state changes.
  let _bootPortsTimer = null;

  const _slotIsBootReady = (slot, playersBySlot) => {
    const p = playersBySlot[slot];
    if (!p) return false;
    if (slot === mySlot) return !!p.romReady;
    const peers = (window.KNState && KNState.peers) || {};
    const peer = Object.values(peers).find((pr) => pr.slot === slot);
    const connected = !!(peer && peer.dc && peer.dc.readyState === 'open');
    return !!p.romReady && connected;
  };

  const updateBootPorts = () => {
    const loading = document.getElementById('game-loading');
    if (!loading) return;
    const playersBySlot = {};
    for (const p of Object.values(lastUsersData?.players || {})) playersBySlot[p.slot] = p;
    let occupied = 0;
    let ready = 0;
    for (let slot = 0; slot < 4; slot++) {
      const present = !!playersBySlot[slot];
      if (present) occupied++;
      const isReady = present && _slotIsBootReady(slot, playersBySlot);
      if (isReady) ready++;
    }
    const fraction = String(occupied ? ready / occupied : 0);
    if (loading.dataset.bootReady !== fraction) loading.dataset.bootReady = fraction;
  };

  const startBootPorts = () => {
    updateBootPorts();
    if (_bootPortsTimer) clearInterval(_bootPortsTimer);
    _bootPortsTimer = setInterval(updateBootPorts, 250);
  };

  const stopBootPorts = () => {
    if (_bootPortsTimer) {
      clearInterval(_bootPortsTimer);
      _bootPortsTimer = null;
    }
  };

  window.KNBootPorts = { start: startBootPorts, stop: stopBootPorts, update: updateBootPorts };

  // ── Init ───────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', () => {
    console.log('kaillera-next — v0.9 forever');
    console.log('Welcome to a new EmuLinker Server!');
    console.log('Edit language.properties to setup your login announcements');
    parseParams();
    if (_autoRoom) applyRoomLobby();
    const initialModeSelect = document.getElementById('mode-select');
    if (initialModeSelect) initialModeSelect.value = mode;
    normalizeRomSharingMarkup();
    normalizeAdvancedOptionsMarkup();
    normalizeGamepadControlsMarkup();
    // Agent 21 badge — gold jersey number for the creator's handle
    const _a21style = document.createElement('style');
    _a21style.textContent =
      `.name[data-a21]::after{content:'21';display:inline-block;` +
      `margin-left:5px;padding:1px 5px;background:#c9a227;color:#111;` +
      `border-radius:3px;font-size:.7em;font-weight:700;vertical-align:middle;}`;
    document.head.appendChild(_a21style);
    // Fetch known ROM hashes for verification
    fetch('/api/rom-hashes')
      .then((r) => (r.ok ? r.json() : {}))
      .then((data) => {
        _knownRoms = data;
        if (_romHash) {
          _gameId = _gameIdFromHash(_romHash);
          KNState.gameId = _gameId;
          if (_romStatusText) _renderRomStatus();
        }
        if (lastUsersData?.botSeats?.length) {
          refreshReadiness();
          updateStartButton(lastUsersData.players);
        }
        updateHostRomInfo();
        // Retroactively verify any cached ROMs that were stored before
        // the known-hash table was available (e.g. v1→v2 migration)
        _retroVerifyLibrary();
      })
      .catch(() => {}); // non-fatal — verification just won't work
    if (!roomCode) {
      window.location.href = '/';
      return;
    }
    window.addEventListener('kn-result', onResult);
    renderResults();
    // On localhost only: KNTestWin(seat) in the console plays a made-up
    // Mario Kart win for that seat (0-3, yours by default), to try the
    // winner's photobooth without finishing a race. Only this browser sees it.
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      window.KNTestWin = (seat) => {
        const mine = lastUsersData?.players?.[window.KNVoice?.selfId?.() ?? _persistentId]?.slot;
        const port = Number.isInteger(seat) ? seat : Number.isInteger(mine) ? mine : 0;
        const players = [port, port === 0 ? 1 : 0]; // the winner first
        const result = {
          game: 'mk64',
          mode: 'vs',
          verified: true,
          where: 'royal-raceway',
          setup: { cc: 150 },
          players: players.map((p, i) => ({
            port: p,
            place: i + 1,
            team: null,
            stats: { finished: 1, timeMs: 141020 + i * 7830 },
          })),
          winners: [port],
          summary: null,
        };
        window.dispatchEvent(new CustomEvent('kn-result', { detail: { frame: Date.now(), result } }));
      };
      // KNTestRoundOver([5, 3]) ends a GoldenEye round or a Mario Tennis set
      // against CouchBots as far as this page goes: the round-over card with
      // made-up kills or games by game port (yours first, then the CouchBots in
      // seat order). The game plays on.
      window.KNTestRoundOver = (score = [5, 3]) => {
        const match = _roomBotMatch;
        const api = window.KNCore?.roomBots;
        if (match?.game === 'mario-tennis') {
          const players = score.slice(0, 2).map((games, port) => ({ port, place: 0, team: null, stats: { games } }));
          const set = api?.tennisMatch(
            { game: 'mario-tennis', mode: 'exhibition', where: 'hard', players },
            match.seats,
            playerName,
          );
          return showCouchBotCard(match, set);
        }
        if (match?.game !== 'goldeneye') return false;
        const round = api?.templeRound(score, match.seats, playerName);
        return showCouchBotCard(match, round);
      };
    }

    // Feature detection — §7.2 M3 #2: an unsupported-browser screen shown
    // before anything else loads, instead of a silent later failure.
    const missing = [];
    // The host runs the emulator in either mode (streaming sends its video).
    // Guests defer emulator-only checks until the room lookup supplies its
    // authoritative mode: a streamed guest doesn't run one.
    const needsEmulator = isHost;
    if (typeof RTCPeerConnection === 'undefined') missing.push('RTCPeerConnection');
    if (needsEmulator) missing.push(...emulatorMissing());
    if (missing.length) {
      KNEvent('compat', `Missing: ${missing.join(', ')}`, { missing });
      showUnsupportedBrowser(missing);
      return;
    }

    // Name input — populate from current name, save + notify on change.
    // "Player" is an allowed name (§7.4/§7.11) — updateNameHint only nudges.
    const nameInput = document.getElementById('player-name-input');
    updateNameHint();
    if (nameInput) {
      nameInput.value = playerName;
      nameInput.addEventListener('change', () => {
        const val = nameInput.value.trim();
        if (val && val !== playerName) {
          playerName = val;
          _safeSet('localStorage', 'kaillera-name', playerName);
          if (socket?.connected) {
            socket.emit('set-name', { name: playerName });
          }
        } else if (!val) {
          nameInput.value = playerName;
        }
        updateNameHint();
      });
    }

    wireClaimSlotButtons();

    const watchInsteadBtn = document.getElementById('watch-instead-btn');
    if (watchInsteadBtn) watchInsteadBtn.addEventListener('click', releaseSlot);
    document.getElementById('stream-watch-btn')?.addEventListener('click', releaseSlot);

    const romMismatchChoose = document.getElementById('rom-mismatch-choose');
    const romDropEl = document.getElementById('rom-drop');
    if (romMismatchChoose && romDropEl) {
      romMismatchChoose.addEventListener('click', (e) => {
        e.stopPropagation();
        romDropEl.click();
      });
    }

    // Wire up buttons
    const startBtn = document.getElementById('start-btn');
    if (startBtn) startBtn.addEventListener('click', startGame);

    const leaveBtn = document.getElementById('leave-btn');
    if (leaveBtn) leaveBtn.addEventListener('click', leaveGame);

    // The game never came up: out through the room's door (no confirm: there's no game to lose).
    document
      .getElementById('game-loading-leave')
      ?.addEventListener('click', () => leaveGame({ endScreen: false, to: doorUrl }));

    // In a game, Leave asks first; the lobby's Leave room doesn't.
    const toolbarLeave = document.getElementById('toolbar-leave');
    if (toolbarLeave) toolbarLeave.addEventListener('click', confirmLeave);
    setupLeaveConfirm();
    setupSnaps();

    const toolbarEnd = document.getElementById('toolbar-end');
    if (toolbarEnd)
      toolbarEnd.addEventListener('click', () => {
        closeMoreDropdown();
        endGame();
      });

    const toolbarInfo = document.getElementById('toolbar-info');
    // A switch: the menu stays open so the switch is seen to flip.
    if (toolbarInfo) toolbarInfo.addEventListener('click', toggleInfoOverlay);

    // Mobile: tap info overlay to expand/collapse details
    const infoOverlay = document.getElementById('info-overlay');
    if (infoOverlay && _isMobile) {
      infoOverlay.addEventListener('click', () => {
        infoOverlay.classList.toggle('expanded');
      });
    }

    const dumpLogsBtn = document.getElementById('dump-logs-btn');
    if (dumpLogsBtn)
      dumpLogsBtn.addEventListener('click', () => {
        if (engine?.dumpLogs) {
          engine.dumpLogs();
          showToast('Debug logs sent to server');
        }
      });

    // Phones open the share sheet instead of copying.
    if (_canNativeShare) {
      for (const [id, text] of [
        ['share-play', 'Share play link'],
        ['share-watch', 'Share watch link'],
      ]) {
        const label = document.querySelector(`#${id} .more-option-label`);
        if (label) label.textContent = text;
      }
    }
    const sharePlay = document.getElementById('share-play');
    if (sharePlay) {
      sharePlay.addEventListener('click', () => {
        shareOrCopy(inviteUrl(false), 'Invite link', 'Play with me on Long Couch');
        closeMoreDropdown();
      });
    }

    const shareWatch = document.getElementById('share-watch');
    if (shareWatch) {
      shareWatch.addEventListener('click', () => {
        const url = inviteUrl(true);
        shareOrCopy(url, 'Watch link', 'Watch my game on Long Couch');
        closeMoreDropdown();
      });
    }

    // More (overflow) dropdown
    const toolbarMore = document.getElementById('toolbar-more');
    if (toolbarMore) toolbarMore.addEventListener('click', toggleMoreDropdown);

    // Close dropdowns on outside click or Escape
    document.addEventListener('click', (e) => {
      const moreW = document.getElementById('more-wrapper');
      const dd = document.getElementById('more-dropdown');
      if (moreW && !moreW.contains(e.target) && !dd?.contains(e.target)) closeMoreDropdown();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeMoreDropdown();
      }
    });

    const copyBtn = document.getElementById('copy-link');
    if (copyBtn) copyBtn.addEventListener('click', copyLink);
    document.getElementById('seat-invite-box')?.addEventListener('click', copySeatInvite);
    // Chrome scrolls a box back to its start when it loses focus: back to the end.
    document.getElementById('seat-invite-url')?.addEventListener('blur', () => requestAnimationFrame(fitSeatInvite));
    document.getElementById('seat-upgrade')?.addEventListener('click', () => window.LCRoom?.openCouch?.());
    document.getElementById('own-copy')?.addEventListener('change', (e) => setOwnCopy(e.target.checked));

    // Show/hide rollback options based on mode selector
    const modeSelect = document.getElementById('mode-select');
    const rollbackOpts = document.getElementById('rollback-options');
    if (modeSelect && rollbackOpts) {
      // Set mode-select from URL params before running updateOpts
      modeSelect.value = mode;
      let _romSharingBeforeStreamingMode = false;
      const updateOpts = () => {
        const isRollback = normalizeMode(modeSelect.value) === 'rollback';
        mode = normalizeMode(modeSelect.value);
        rollbackOpts.style.display = isRollback ? '' : 'none';
        syncDelayPickerPlacement(isRollback);
        // Hide ROM sharing options in streaming mode
        const romSharingRow = document.getElementById('rom-sharing-options');
        const romSharingDisclaimer = document.getElementById('rom-sharing-disclaimer');
        if (romSharingRow) romSharingRow.style.display = isRollback ? '' : 'none';
        if (!isRollback && romSharingDisclaimer) romSharingDisclaimer.style.display = 'none';
        const cb = document.getElementById('opt-rom-sharing');
        if (!isRollback) {
          // Switching to streaming — save and disable sharing
          _romSharingBeforeStreamingMode = cb?.checked ?? false;
          if (cb?.checked) {
            cb.checked = false;
            socket.emit('rom-sharing-toggle', { enabled: false });
          }
        } else if (_romSharingBeforeStreamingMode && cb && !cb.checked) {
          // Switching back to rollback — restore previous sharing state
          cb.checked = true;
          socket.emit('rom-sharing-toggle', { enabled: true });
          _romSharingBeforeStreamingMode = false;
        }
        updateRomSharingUI();
        syncStreamingSwitch();
        if (lastUsersData) updateStartButton(lastUsersData.players || {});
        // Broadcast mode to guests so they can update ROM/sharing UI for the new mode
        if (socket?.connected) {
          socket.emit('data-message', { type: 'mode-select', mode: modeSelect.value });
          // Also set on server for users-updated payload (requires server restart)
          socket.emit('set-mode', { mode: modeSelect.value });
        }
      };
      modeSelect.addEventListener('change', updateOpts);
      updateOpts();
      // Stream the game (rooms): the same change, made from a switch.
      document.getElementById('opt-streaming')?.addEventListener('change', (e) => {
        modeSelect.value = e.target.checked ? 'streaming' : 'rollback';
        updateOpts();
      });
    }

    // Front-page listing (host only; the server refuses password rooms)
    const listedCb = document.getElementById('opt-listed');
    if (listedCb) {
      listedCb.addEventListener('change', () => {
        const listed = listedCb.checked;
        socket.emit('set-listed', { listed }, (err) => {
          if (!err) return;
          listedCb.checked = !listed;
          showToast(err);
        });
      });
    }

    // ROM sharing toggle
    const romShareCb = document.getElementById('opt-rom-sharing');
    if (!_ROM_SHARING_FEATURE) {
      // Feature disabled server-side — hide all ROM sharing UI permanently.
      const sharingRow = document.getElementById('rom-sharing-options');
      const sharingPrompt = document.getElementById('rom-sharing-prompt');
      const sharingDisclaimer = document.getElementById('rom-sharing-disclaimer');
      if (sharingRow) sharingRow.style.display = 'none';
      if (sharingPrompt) sharingPrompt.hidden = true;
      if (sharingDisclaimer) sharingDisclaimer.style.display = 'none';
    } else {
      if (romShareCb) romShareCb.addEventListener('change', toggleRomSharing);

      // Show/hide disclaimer based on checkbox
      const romDisclaimer = document.getElementById('rom-sharing-disclaimer');
      if (romShareCb && romDisclaimer) {
        const updateDisclaimer = () => {
          romDisclaimer.style.display = romShareCb.checked ? '' : 'none';
        };
        romShareCb.addEventListener('change', updateDisclaimer);
        updateDisclaimer();
      }
    }

    // ROM sharing accept/decline/cancel buttons
    const romAcceptBtn = document.getElementById('rom-accept-btn');
    if (romAcceptBtn) romAcceptBtn.addEventListener('click', acceptRomSharing);

    // rom-decline-btn removed — guests now see rom-drop + compact "accept from host" option

    const romRetryBtn = document.getElementById('rom-transfer-retry');
    if (romRetryBtn) romRetryBtn.addEventListener('click', retryRomTransfer);
    const romCancelBtn = document.getElementById('rom-transfer-cancel');
    if (romCancelBtn) romCancelBtn.addEventListener('click', cancelRomTransfer);

    // Delay picker
    const delayAuto = document.getElementById('delay-auto');
    const delaySelect = document.getElementById('delay-select');
    if (delayAuto && delaySelect) {
      delayAuto.addEventListener('change', () => {
        delaySelect.disabled = delayAuto.checked;
        if (delayAuto.checked) delaySelect.value = String(currentAutoDelayValue());
        updateDelayEffectiveHintFromPicker();
      });
    }
    wireAdvancedSummaryStatus();

    connect();
    startGamepadManager();
    setupInputTypeDetection();
    setupRomDrop();

    // Remap wizard buttons
    const remapBtn = document.getElementById('remap-btn');
    if (remapBtn) remapBtn.addEventListener('click', startWizard);

    const resetBtn = document.getElementById('reset-mapping-btn');
    if (resetBtn) resetBtn.addEventListener('click', resetMappings);

    const overlaySettingsBtn = document.getElementById('overlay-settings-btn');
    if (overlaySettingsBtn) overlaySettingsBtn.addEventListener('click', openControllerPanel);

    const backBtn = document.getElementById('remap-back');
    if (backBtn) backBtn.addEventListener('click', wizardBack);

    const skipBtn = document.getElementById('remap-skip');
    if (skipBtn) skipBtn.addEventListener('click', wizardSkip);

    const cancelBtn = document.getElementById('remap-cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', cancelWizard);

    // Keys helper from the lobby's See the keys (not on phones); the toolbar's
    // Controller/Keys button is setupControls.
    const keysOpenBtn = document.getElementById('keys-open-btn');
    if (keysOpenBtn) {
      keysOpenBtn.hidden = _isMobile || !window.KNKeys;
      keysOpenBtn.addEventListener('click', () => openKeysHelper(false));
    }
    setupControls();
    setupGuides();
    // Tutorial in the lobby's header: the first-time tour again (web/src/lobby-tour.ts).
    document.getElementById('lobby-tour-btn')?.addEventListener('click', () => {
      window.KNCore?.lobbyTour?.start(isHost ? 'host' : 'guest');
    });
    setupInputCheck();
    // A plan change opens or closes seats 3 and 4; room info may change the
    // header's sign.
    window.LCPlan?.on?.((ev) => {
      if (ev.type === 'plan' && lastUsersData) {
        updatePlayerList(lastUsersData.players || {}, lastUsersData.spectators || {}, lastUsersData.owner ?? null);
      }
      if (ev.type === 'room') {
        renderLobbyRoom();
        refreshSeatInvite();
      }
    });

    // The exact file everyone needs, copied to say in chat or to search a folder for.
    document.getElementById('game-file-copy')?.addEventListener('click', () => {
      const name = document.getElementById('game-file-name')?.textContent || '';
      if (name) copyToClipboard(name, 'File name');
    });

    // In-game remap prompt: the controller panel's Quick setup
    // (controller-settings.js) starts it and shows it inside the panel.
    window._startIngameRemap = () => startWizard(true);

    const igBackBtn = document.getElementById('ingame-remap-back');
    if (igBackBtn) igBackBtn.addEventListener('click', wizardBack);

    const igSkipBtn = document.getElementById('ingame-remap-skip');
    if (igSkipBtn) igSkipBtn.addEventListener('click', wizardSkip);

    const igCancelBtn = document.getElementById('ingame-remap-cancel');
    if (igCancelBtn) igCancelBtn.addEventListener('click', cancelWizard);

    // Sync log upload (placeholder — now handled by continuous Socket.IO streaming)
    const toolbarLogs = document.getElementById('toolbar-logs');
    if (toolbarLogs) {
      toolbarLogs.addEventListener('click', () => {
        closeMoreDropdown();
        showToast('Logs are streamed continuously to the server');
      });
    }

    // Click .gamepad span to cycle through detected gamepads
    const gamepadSpans = document.querySelectorAll('.player-slot .gamepad');
    for (const span of gamepadSpans) {
      span.style.cursor = 'pointer';
      span.addEventListener('click', () => {
        if (!window.GamepadManager) return;
        const slotEl = span.closest('.player-slot');
        if (!slotEl) return;
        const slot = parseInt(slotEl.getAttribute('data-slot'), 10);
        if (slot !== mySlot) return; // only reassign own slot

        const detected = GamepadManager.getDetected();
        if (detected.length <= 1) return; // nothing to cycle

        const assignments = GamepadManager.getAssignments();
        const currentIdx = assignments[slot] ? assignments[slot].gamepadIndex : -1;
        // Find next gamepad in detected list
        let nextIdx = detected[0].index;
        for (let d = 0; d < detected.length; d++) {
          if (detected[d].index === currentIdx && d + 1 < detected.length) {
            nextIdx = detected[d + 1].index;
            break;
          }
        }
        // Wrap around
        if (nextIdx === currentIdx) nextIdx = detected[0].index;
        GamepadManager.reassignSlot(slot, nextIdx);
      });
    }

    // Mobile landscape prompt — game is unplayable in portrait on phones
    if (_isMobile && window.innerHeight > window.innerWidth) {
      showToast('Rotate to landscape for best experience');
    }
  });

  // E2E test hooks — getter returns live socket value (socket is null until async init)
  Object.defineProperty(window, '__test_socket', { get: () => socket, configurable: true });
  window.__test_setRomLoaded = () => {
    _romBlob = new Uint8Array([0]);
    _romBlobUrl = 'blob:test';
    window.__test_skipBoot = true;
  };
})();
