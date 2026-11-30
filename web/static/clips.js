/**
 * clips.js — "Save clip": the 20 seconds before the press as a vertical
 * video, with everyone's faces and voices, kept for whoever saved it.
 *
 * Clips come with paid rooms only (the room info says `clips: true`; an older
 * server that doesn't say counts as free). In a paid room, while a game runs,
 * this browser keeps a rolling buffer of the last ~25 s in memory
 * (clips-worker.js draws, encodes and keeps it, off the main thread). "Save
 * clip" (the bar's button, the ` key, or the pad button in localStorage
 * `lc-pad-save`) takes the 20 seconds up to the press, as recorded, and
 * without stopping the game: the picture flies into the bar's Clips button,
 * the MP4 downloads, and clips-upload.js keeps it privately for this browser,
 * attached to the room's session. Nobody else in the room is told. The Clips
 * button opens a tray with this session's clips and a QR code to them.
 *
 * Everyone chooses whether they show up in clips: kn-clips-me = 'off' (set
 * here, by the lobby's "In clips" button or the toolbar's) leaves them out. Each player tells
 * the others over voice.js's signaling ('clips-in' / 'clips-out'), and every
 * clip honours it: a player who's out is a name card instead of a face, and
 * their voice isn't in the clip's sound. Until a player has said, they're out.
 *
 * Whether the room has clips at all comes from its plan (lc-plan.js). When a
 * room is filled while people are in it (or in a 3-day pass room), each page
 * answers for itself with its saved choices (lc-room.js turns video chat
 * and clips on, no box); until it has, it says 'clips-wait' instead, shows
 * up as a name card, and no clip is saved for anyone.
 *
 * Feeds from voice.js (faces, voices, the roster, the signal relay),
 * faces.js (who sits where, the game's split) and kn-audio.js (the game's
 * sound). Browsers that can't encode H.264 in a worker don't get the button;
 * their players can still choose whether they're in other people's clips.
 */
(function () {
  'use strict';

  const PREF_KEY = 'kn-clips-me'; // 'off': leave me out of clips; anything else: in
  const SHORTCUT = { code: 'Backquote', keyCode: 192, label: '`' }; // under Esc; no game keymap uses it
  const PAD_KEY = 'lc-pad-save'; // a Gamepad API button index (find it on /pad-test); unset: no pad button
  const PAD_POLL_MS = 50;
  const ROOM_RETRY_MS = 15000; // GET /room is rate-limited per IP: ask sparingly
  const PRESENCE_TRIES = 5;
  const PRESENCE_AGAIN_MS = 20000;
  const GRAB_MS = 600;
  const CAPTURE_FPS = 30;
  const SYNC_MS = 500;
  const CLIP_TIMEOUT_MS = 30000;
  const GAME_GAIN = 0.8; // a touch under the voices, so the talk reads over the game
  const VOICE_GAIN = 1;
  // The clip's branding. Crews swap in their own: {title, subtitle, colors:
  // {primary, secondary}, crestSvg} (an SVG string, drawn left of the title).
  const BRANDING = {
    title: 'Longcouch',
    subtitle: 'Play with your crew at longcouch.com',
    colors: { primary: '#5aa8ff', secondary: '#e8ecf1' },
    crestSvg: null,
  };

  const local = {
    get: (key) => window.KNState?.safeGet?.('localStorage', key) ?? null,
    set: (key, value) => window.KNState?.safeSet?.('localStorage', key, value),
  };
  const $ = (id) => document.getElementById(id);
  const toast = (msg) => window.knShowToast?.(msg);
  const server = () => window.KNClipUpload || null;
  const setText = (el, text) => {
    if (el && el.textContent !== text) el.textContent = text;
  };

  let lastBrand = null; // the last saved clip's {couchId, styleId}: the next game's recording avoids it
  let support = null; // null while checking | { ok, mode: 'page' | 'worker', reason }
  let me = local.get(PREF_KEY) !== 'off';
  const prefs = new Map(); // pid -> true (in clips) | false (out); not said yet: out
  const prefSid = new Map(); // pid -> the socket that said it (a refresh says again)
  const answered = new Set(); // pids that said in or out (not 'clips-wait') since the room filled
  const told = new Map(); // pid -> the socket we last told our choice

  let status = 'off'; // off | starting | on | failed (until this game ends)
  let worker = null;
  let busy = false; // a clip is being made
  let seq = 0;
  const waiting = new Map(); // request id -> resolve
  let lastClip = null;

  // The room capability enables clips; its session is what clips attach to.
  const room = { paid: false, sessionId: null, asked: false, askedAt: 0, asking: null, lookupFailed: false };
  let wasPlaying = false;
  const saved = []; // this page's clips: { id, at, durationMs, url, thumbUrl, state }
  let savedSeq = 0;

  // What the worker is being fed.
  let game = null; // { el, stream, track }
  const faces = new Map(); // seat -> { trackId, id, clone }
  let faceSeq = 0;
  let sceneKey = '';
  let actx = null;
  let mixDest = null; // where voices and the game plug in (the mix's input)
  let gameAudio = null; // { stream, node }
  const voices = new Map(); // pid -> { stream, node }

  // ── Support ────────────────────────────────────────────────────────────

  const H264 = ['avc1.640032', 'avc1.640028', 'avc1.4d0032', 'avc1.42e032'];
  const canEncode = async () => {
    for (const codec of H264) {
      try {
        const cfg = { codec, width: 720, height: 1280, bitrate: 4e6, framerate: 30, avc: { format: 'avc' } };
        if ((await VideoEncoder.isConfigSupported(cfg)).supported) return true;
      } catch (_) {}
    }
    return false;
  };

  // Safari reads media tracks in workers only: can this one, and can a track be sent there?
  const workerReadsTracks = () =>
    new Promise((resolve) => {
      let w = null;
      const done = (ok) => {
        w?.terminate();
        resolve(ok);
      };
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        canvas.getContext('2d');
        const track = canvas.captureStream(1).getVideoTracks()[0];
        w = new Worker('/static/clips-worker.js');
        w.onmessage = (e) => e.data?.type === 'caps' && done(!!e.data.mstp);
        w.onerror = () => done(false);
        w.postMessage({ type: 'caps', track }, [track]);
        setTimeout(() => done(false), 3000);
      } catch (_) {
        done(false);
      }
    });

  const detect = async () => {
    const has =
      typeof Worker === 'function' &&
      typeof VideoEncoder === 'function' &&
      typeof VideoFrame === 'function' &&
      typeof OffscreenCanvas === 'function' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function';
    if (!has) return { ok: false, reason: 'no WebCodecs' };
    if (!(await canEncode())) return { ok: false, reason: 'no H.264 encoder' };
    if (typeof MediaStreamTrackProcessor === 'function') return { ok: true, mode: 'page' };
    if (await workerReadsTracks()) return { ok: true, mode: 'worker' };
    return { ok: false, reason: 'cannot read media tracks' };
  };

  // ── Preferences (mine, and everyone else's) ───────────────────────────

  const voice = () => window.KNVoice;
  const plan = () => window.LCPlan;
  const selfId = () => voice()?.selfId?.() ?? null;
  // This browser hasn't answered the room's clips question yet (lc-plan.js).
  const pendingMe = () => !!plan()?.consent?.pending();
  const isIn = (pid) => (pid && pid === selfId() ? me && !pendingMe() : prefs.get(pid) === true);
  const myWord = () => (pendingMe() ? 'clips-wait' : me ? 'clips-in' : 'clips-out');

  // Who clips still wait for: in a room that was filled with people in it,
  // everyone here (and this browser) answers first. Elsewhere, nobody.
  const waitingOn = () => {
    if (!plan()?.consent?.strict?.()) return [];
    const out = [];
    if (pendingMe()) out.push(selfId() || 'me');
    for (const pid of voice()?.roster?.().keys() || []) if (!answered.has(pid)) out.push(pid);
    return out;
  };

  let mySid = null;
  const tellAll = (force) => {
    const roster = voice()?.roster?.();
    if (!roster) return;
    for (const [pid, who] of roster) {
      if (!force && told.get(pid) === who.sid) continue;
      voice().signal.sendTo(pid, myWord());
      told.set(pid, who.sid);
    }
  };

  // Someone left clips: forget what's buffered. Sent at the end of the next
  // sync, after their face and voice are out of the frame and the mix, so
  // nothing composed before the change survives it.
  let purgeDue = false;
  const purge = () => {
    purgeDue = true;
  };

  const setPref = (pid, inClips, word = true) => {
    const before = prefs.get(pid) === true;
    if (word) answered.add(pid);
    else answered.delete(pid);
    prefs.set(pid, inClips);
    prefSid.set(pid, voice()?.roster?.().get(pid)?.sid ?? null);
    // Out now: nothing of theirs recorded before may end up in a clip.
    if (before && !inClips) purge();
    sync();
    render();
  };

  const setMe = (on) => {
    const before = me;
    me = !!on;
    local.set(PREF_KEY, me ? 'on' : 'off');
    tellAll(true);
    if (before && !me) purge();
    sync();
    render();
  };

  const onRoster = () => {
    const roster = voice()?.roster?.() || new Map();
    // Our own socket changed (a reconnect): the others forgot what we said.
    const sid = voice()?.selfSid?.() ?? null;
    if (sid !== mySid) {
      mySid = sid;
      told.clear();
    }
    // Gone, or back on a new socket: what they choose now they'll say again.
    for (const pid of [...prefs.keys()]) {
      const sid = roster.get(pid)?.sid;
      if (!sid || sid !== prefSid.get(pid)) {
        prefs.delete(pid);
        prefSid.delete(pid);
        answered.delete(pid);
      }
    }
    for (const pid of [...told.keys()]) if (!roster.has(pid)) told.delete(pid);
    tellAll(false);
    sync();
  };

  // ── The game, the faces, the sound ─────────────────────────────────────

  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 40 && r.height >= 30 && getComputedStyle(el).display !== 'none';
  };

  // The picture this browser shows: its emulator's canvas, or the host's
  // stream (spectators, streaming guests).
  const gameElement = () => {
    const canvas = document.querySelector('#game canvas');
    if (canvas?.width && visible(canvas)) return canvas;
    const video = document.querySelector('#stream-overlay video');
    if (video?.videoWidth && visible(video) && typeof video.captureStream === 'function') return video;
    return null;
  };

  const playing = () => !!$('overlay')?.classList.contains('hidden') && !!gameElement();
  // Uploads wait while a game is on (clips-upload.js); the tab being hidden doesn't count as a pause.
  window.KNClipUploadBusy = () => playing();

  const send = (msg, track) => {
    if (!worker) return;
    if (support.mode === 'page') {
      const { readable } = new MediaStreamTrackProcessor({ track });
      worker.postMessage({ ...msg, readable }, [readable]);
    } else {
      worker.postMessage({ ...msg, track }, [track]);
    }
  };

  const syncGame = () => {
    const el = gameElement();
    if (el && game?.el === el && game.track.readyState === 'live') return;
    for (const t of game?.stream.getTracks() || []) t.stop();
    game = null;
    if (!el) {
      worker.postMessage({ type: 'drop', id: 'game' });
      return;
    }
    const stream = el.captureStream(CAPTURE_FPS);
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    game = { el, stream, track };
    // Page mode reads the track here; worker mode hands over a clone and keeps this one to stop.
    send({ type: 'source', id: 'game' }, support.mode === 'page' ? track : track.clone());
  };

  const dropFace = (seat) => {
    const f = faces.get(seat);
    if (!f) return;
    faces.delete(seat);
    worker?.postMessage({ type: 'drop', id: f.id });
    f.clone?.stop();
  };

  // One picture per seat whose player is in clips and has a camera on.
  const syncFaces = (layout) => {
    const out = [];
    for (let seat = 0; seat < 4; seat++) {
      const who = layout.seats[seat];
      const face = who && isIn(who.pid) ? voice()?.face?.(who.pid) : null;
      const track = face?.stream?.getVideoTracks()[0];
      if (!track || track.readyState !== 'live') {
        dropFace(seat);
        out.push(null);
        continue;
      }
      let f = faces.get(seat);
      if (f?.trackId !== track.id) {
        dropFace(seat);
        const clone = track.clone(); // ours to stop; the tile on screen keeps the original
        f = { trackId: track.id, id: `face${seat}-${++faceSeq}`, clone: support.mode === 'page' ? clone : null };
        faces.set(seat, f);
        send({ type: 'source', id: f.id }, clone);
      }
      out.push(f.id);
    }
    return out;
  };

  const syncScene = (layout, faceIds) => {
    const seats = layout.seats.map((who, seat) =>
      who
        ? {
            name: who.name || `Player ${seat + 1}`,
            face: faceIds[seat],
            talking: !!(isIn(who.pid) && voice()?.talking?.(who.pid)),
          }
        : null,
    );
    const key = JSON.stringify([layout.split, seats]);
    if (key === sceneKey) return;
    sceneKey = key;
    worker.postMessage({ type: 'scene', split: layout.split, seats });
  };

  // The clip's sound: the game, plus the voice of everyone who's in clips.
  const resumeAudio = () => {
    if (actx?.state === 'suspended') actx.resume().catch(() => {});
  };

  // Chrome reads the mix as a track; Safari's workers can't read audio
  // tracks, so there an AudioWorklet posts the samples to the worker.
  const startAudio = async () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      actx = new Ctx({ latencyHint: 'playback' });
      resumeAudio();
      // Everything goes through a limiter: a shout over a loud game shouldn't clip.
      const mixIn = actx.createGain();
      const limiter = actx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      mixIn.connect(limiter);
      if (support.mode === 'page') {
        const dest = actx.createMediaStreamDestination();
        limiter.connect(dest);
        mixDest = mixIn;
        const track = dest.stream.getAudioTracks()[0];
        if (track) send({ type: 'audio' }, track);
        return;
      }
      const ctx = actx;
      await ctx.audioWorklet.addModule('/static/clips-audio-worklet.js');
      if (actx !== ctx || !worker) return; // stopped meanwhile
      const tap = new AudioWorkletNode(ctx, 'clips-tap', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 2,
        channelCountMode: 'explicit',
      });
      const mute = ctx.createGain();
      mute.gain.value = 0; // pulled by the speakers, heard nowhere
      limiter.connect(tap).connect(mute).connect(ctx.destination);
      const { port1, port2 } = new MessageChannel();
      tap.port.postMessage({ port: port1 }, [port1]);
      worker.postMessage({ type: 'audio', port: port2 }, [port2]);
      mixDest = mixIn;
    } catch (e) {
      console.log('[clips] no sound:', e?.message);
      actx = null;
      mixDest = null;
    }
  };

  // The game's sound: rollback's player (kn-audio.js), else the emulator's
  // own OpenAL output (a streaming host), else the host's stream (a
  // streaming guest or spectator).
  const alTaps = new WeakMap(); // OpenAL context -> its tap stream
  const gameSound = () => {
    const rollback = window.KNAudio?.tap?.();
    if (rollback) return rollback;
    const contexts = window.EJS_emulator?.gameManager?.Module?.AL?.contexts;
    for (const id in contexts || {}) {
      const al = contexts[id];
      if (!al?.audioCtx || al.audioCtx.state === 'closed' || !al.gain) continue;
      let stream = alTaps.get(al);
      if (!stream) {
        try {
          const dest = al.audioCtx.createMediaStreamDestination();
          al.gain.connect(dest);
          stream = dest.stream;
          alTaps.set(al, stream);
        } catch (_) {
          continue;
        }
      }
      return stream;
    }
    const video = game?.el instanceof HTMLVideoElement ? game.el : null;
    const host = video?.srcObject;
    return host?.getAudioTracks?.().length ? host : null;
  };

  const plug = (stream, gain) => {
    const source = actx.createMediaStreamSource(stream);
    const g = actx.createGain();
    g.gain.value = gain;
    source.connect(g).connect(mixDest);
    return { source, g };
  };
  const unplug = (node) => {
    try {
      node?.source.disconnect();
      node?.g.disconnect();
    } catch (_) {}
  };

  const syncAudio = () => {
    if (!actx || !mixDest) return;
    if (actx.state === 'suspended') resumeAudio();
    const gameStream = gameSound();
    if (gameAudio?.stream !== gameStream) {
      unplug(gameAudio?.node);
      gameAudio = null;
      if (gameStream?.getAudioTracks().length) {
        try {
          gameAudio = { stream: gameStream, node: plug(gameStream, GAME_GAIN) };
        } catch (_) {}
      }
    }
    // Voices: ours (from the mic) and everyone's we hear, if they're in clips.
    const pids = [selfId(), ...(voice()?.roster?.().keys() || [])].filter(Boolean);
    const want = new Map();
    for (const pid of pids) {
      if (!isIn(pid)) continue;
      const stream = voice()?.voiceOf?.(pid);
      if (stream?.getAudioTracks().length) want.set(pid, stream);
    }
    for (const [pid, v] of [...voices]) {
      if (want.get(pid) === v.stream) continue;
      unplug(v.node);
      voices.delete(pid);
    }
    for (const [pid, stream] of want) {
      if (voices.has(pid)) continue;
      try {
        voices.set(pid, { stream, node: plug(stream, VOICE_GAIN) });
      } catch (_) {}
    }
  };

  // ── Buffering on and off ───────────────────────────────────────────────

  const request = (msg, timeout = 5000) =>
    new Promise((resolve) => {
      const id = ++seq;
      waiting.set(id, resolve);
      worker.postMessage({ ...msg, id });
      setTimeout(() => {
        if (!waiting.delete(id)) return;
        resolve(null);
      }, timeout);
    });

  const onWorker = (e) => {
    const msg = e.data || {};
    if (msg.type === 'grab') {
      const take = grabbed.get(msg.id);
      if (take) take(msg.bitmap || null);
      else msg.bitmap?.close?.(); // too late for the animation
      return;
    }
    if (msg.id && waiting.has(msg.id)) {
      const resolve = waiting.get(msg.id);
      waiting.delete(msg.id);
      resolve(msg);
      return;
    }
    if (msg.type === 'ready') {
      status = 'on';
      console.log(`[clips] buffering (${msg.video}, ${msg.hardware})`);
      render();
    } else if (msg.type === 'error') {
      console.log('[clips] stopped:', msg.message);
      stop();
      status = 'failed'; // not again this game
      toast('Clips stopped working in this browser.');
      render();
    } else if (msg.type === 'warn') {
      console.log('[clips]', msg.message);
    }
  };

  // The crest (an SVG) as a picture the worker can draw.
  const crestBitmap = async (svg) => {
    if (!svg) return null;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return await createImageBitmap(img, { resizeHeight: 192, resizeQuality: 'high' });
    } catch (_) {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const start = async () => {
    status = 'starting';
    render();
    try {
      worker = new Worker('/static/clips-worker.js');
    } catch (_) {
      status = 'failed';
      render();
      return;
    }
    worker.onmessage = onWorker;
    worker.onerror = (e) => onWorker({ data: { type: 'error', message: e?.message || 'worker failed' } });
    const startingWorker = worker;
    const { crestSvg, ...brand } = BRANDING;
    const crest = await crestBitmap(crestSvg);
    if (worker !== startingWorker) {
      crest?.close();
      return;
    }
    // The first recording takes the page's couch and LONGCOUCH style (kn-core),
    // so the first clip matches the game bar. After a clip, the worker moves on
    // to another; a later game starts from one unlike the last clip's.
    const pick = lastBrand ? null : (window.KNCore?.Brand?.pageBrand?.() ?? null);
    worker.postMessage({ type: 'start', branding: brand, crest, brand: pick, avoid: lastBrand }, crest ? [crest] : []);
    startAudio();
    sync();
  };

  function stop() {
    for (const resolve of waiting.values()) resolve(null);
    waiting.clear();
    worker?.terminate();
    worker = null;
    for (const t of game?.stream.getTracks() || []) t.stop();
    game = null;
    for (const seat of [...faces.keys()]) dropFace(seat);
    sceneKey = '';
    unplug(gameAudio?.node);
    gameAudio = null;
    for (const v of voices.values()) unplug(v.node);
    voices.clear();
    actx?.close().catch(() => {});
    actx = null;
    mixDest = null;
    busy = false;
    purgeDue = false;
    status = 'off';
  }

  function sync() {
    try {
      syncRoom();
      syncPad();
      if (!support?.ok) return;
      const now = playing() && room.paid && recordingEnabled();
      if (!now) {
        if (status !== 'off') {
          stop();
          render();
        }
        return;
      }
      if (status === 'off') {
        start();
        return;
      }
      if (!worker || status === 'failed') return;
      const layout = window.KNFaces?.layout?.() || { split: 'rows', seats: [null, null, null, null] };
      syncGame();
      syncScene(layout, syncFaces(layout));
      syncAudio();
      if (purgeDue) {
        purgeDue = false;
        worker.postMessage({ type: 'purge' });
      }
    } catch (e) {
      console.log('[clips] sync error:', e?.message);
    }
  }

  // ── The room: paid or not, and its session ─────────────────────────────

  // A device too slow for the game stops recording (slow-device.ts) until its player turns it back on.
  let tooSlow = false;
  let keepOn = false;
  window.addEventListener('kn-slow-device', (e) => {
    if (tooSlow === e.detail.step >= 1) return;
    tooSlow = e.detail.step >= 1;
    if (tooSlow && !keepOn && worker) toast('Clips are off so the game runs faster. Turn them on again under Clips.');
    sync();
    render();
  });
  const recordingEnabled = () => (window.KNCore?.clipRecording?.enabled() ?? true) && (!tooSlow || keepOn);
  const setRecording = (enabled) => {
    if (!window.KNCore?.clipRecording) return;
    window.KNCore.clipRecording.set(enabled);
    keepOn = enabled;
    if (!enabled || status === 'failed') stop();
    sync();
    render();
  };

  const inRoom = () => !!window.KNState?.room && (playing() || visible($('overlay')));
  const mySlot = () => {
    const slot = window.KNState?.slot;
    return Number.isInteger(slot) && slot >= 0 ? slot : null;
  };
  // The name exactly as the room has it (the server checks presence against it).
  const myName = () => window.KNState?.playerName || local.get('kaillera-name') || null;
  // The room, and the token the server gave this socket for it (play.js keeps it in KNState).
  const joinProof = () => ({ roomId: window.KNState?.room || null, token: window.KNState?.uploadToken || null });

  // This browser is in the session: said on joining, and as each game starts
  // (each game is a session of its own). Once per session; the uploader
  // retries while the server is still writing it.
  const said = new Map(); // session -> { done, busy, tries, next }
  const tellPresence = () => {
    const sid = room.sessionId;
    const proof = joinProof();
    if (!sid || mySlot() === null || (!proof.token && !window.KNGetClipPresence?.()) || !server()) return;
    const s = said.get(sid) || { done: false, busy: false, tries: 0, next: 0 };
    said.set(sid, s);
    if (s.done || s.busy || s.tries >= PRESENCE_TRIES || Date.now() < s.next) return;
    s.busy = true;
    s.tries++;
    server()
      .presence(sid, { ...proof, name: myName(), slot: mySlot() })
      .then((ok) => {
        s.done = ok;
        s.next = Date.now() + PRESENCE_AGAIN_MS * s.tries;
      })
      .finally(() => {
        s.busy = false;
      });
  };

  // Room info: from the room lookup, or any payload play.js hands over that
  // carries it. A server that doesn't say `clips` runs free rooms only.
  const applyRoom = (info, { lookup = false } = {}) => {
    if (!info || typeof info !== 'object') return;
    if (!lookup && !('clips' in info) && !('session_id' in info) && !('plan' in info) && !('features' in info)) return;
    // The plan says, once the server names one (lc-plan.js reads the same
    // payloads); until then, clips v2's own flag.
    const known = !!(plan()?.plan?.() || plan()?.features?.());
    const paid = known ? plan().has('clips') : info.clips === true;
    const sid = typeof info.session_id === 'string' && info.session_id ? info.session_id : room.sessionId;
    const changed = paid !== room.paid || sid !== room.sessionId;
    room.paid = paid;
    if (sid !== room.sessionId) {
      room.sessionId = sid;
      server()?.assignSession(sid);
      for (const entry of saved) if (!entry.sessionId) entry.sessionId = sid; // saved before it was known
      closeTray(false); // another game: another session, another tray
    }
    tellPresence();
    if (changed) {
      render();
      if (!paid && status !== 'off') sync();
    }
  };

  const askRoom = () => {
    const code = window.KNState?.room;
    if (!code || room.asking || !server()) return;
    room.asked = true;
    room.askedAt = Date.now();
    room.asking = server()
      .roomInfo(code)
      .then((info) => {
        room.lookupFailed = !info; // unknown, not free: asked again in a while
        if (!info) return;
        plan()?.ingest?.(info);
        applyRoom(info, { lookup: true });
      })
      .finally(() => {
        room.asking = null;
      });
  };

  const syncRoom = () => {
    if (!inRoom()) return;
    const now = playing();
    // A game started: its session comes with 'game-started' (play.js hands it
    // over); ask the room too, for a server that only says it there.
    if (now && !wasPlaying) setTimeout(askRoom, 1500);
    wasPlaying = now;
    if (!room.asked) askRoom();
    else if ((room.lookupFailed || (room.paid && !room.sessionId)) && Date.now() - room.askedAt > ROOM_RETRY_MS)
      askRoom();
    tellPresence();
  };

  // ── Save clip ──────────────────────────────────────────────────────────

  const fileName = (d = new Date()) => {
    const p = (n) => String(n).padStart(2, '0');
    return `longcouch-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.mp4`;
  };

  const download = (blob, name) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const grabbed = new Map(); // request id -> resolve(bitmap)

  // The game's picture lifts off and flies into the Clips button: a
  // temporary canvas over the game, moved by transform and opacity only (the
  // compositor's work, never the emulator's).
  const fly = (bitmap) =>
    new Promise((resolve) => {
      const target = $('toolbar-clips-tray');
      const src = game?.el || gameElement();
      const from = src?.getBoundingClientRect();
      const to = target?.getBoundingClientRect();
      if (!bitmap || !from?.width || !to?.width || target.offsetParent === null) {
        bitmap?.close?.();
        resolve();
        return;
      }
      const el = document.createElement('canvas');
      el.className = 'clip-grab';
      el.setAttribute('aria-hidden', 'true');
      el.width = bitmap.width;
      el.height = bitmap.height;
      try {
        el.getContext('bitmaprenderer').transferFromImageBitmap(bitmap);
      } catch (_) {
        el.getContext('2d')?.drawImage(bitmap, 0, 0);
        bitmap.close?.();
      }
      // The picture as it shows on screen (the canvas keeps its aspect inside its box).
      const fit = Math.min(from.width / el.width, from.height / el.height);
      const w = el.width * fit;
      const h = el.height * fit;
      const x = from.left + (from.width - w) / 2;
      const y = from.top + (from.height - h) / 2;
      Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
      document.body.appendChild(el);
      const done = () => {
        el.remove();
        resolve();
      };
      if (reducedMotion()) {
        el.animate([{ opacity: 0 }, { opacity: 0.9, offset: 0.3 }, { opacity: 0 }], {
          duration: 450,
          easing: 'ease-out',
        }).onfinish = done;
        return;
      }
      const s = Math.max(0.04, (to.height - 10) / h);
      const dx = to.left + to.width / 2 - (x + (w * s) / 2);
      const dy = to.top + to.height / 2 - (y + (h * s) / 2);
      el.animate(
        [
          { transform: 'translate(0, 0) scale(1)', opacity: 1, easing: 'cubic-bezier(.2, .7, .3, 1)' },
          {
            transform: `translate(${w * 0.03}px, ${h * 0.03}px) scale(0.94)`,
            opacity: 1,
            offset: 0.12,
            easing: 'cubic-bezier(.4, 0, .2, 1)',
          },
          { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0.85 },
        ],
        { duration: GRAB_MS, fill: 'forwards' },
      ).onfinish = done;
      setTimeout(done, GRAB_MS + 400); // a page in the background never finishes it
    });

  const bump = () => {
    const badge = $('toolbar-clips-count');
    if (!badge || reducedMotion()) return;
    badge.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.45)' }, { transform: 'scale(1)' }], {
      duration: 260,
      easing: 'cubic-bezier(.3, 1.6, .5, 1)',
    });
  };

  // A small note beside the Clips button (the page's toasts sit over the game's top).
  let noteTimer = null;
  const note = (text) => {
    const el = $('clips-note');
    if (!el) return;
    setText(el, text);
    el.hidden = false;
    el.classList.remove('out');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      el.classList.add('out');
      noteTimer = setTimeout(() => {
        el.hidden = true;
      }, 300);
    }, 3200);
  };

  const keep = (res, at) => {
    const blob = new Blob([res.buffer], { type: 'video/mp4' });
    const thumb = res.thumb ? new Blob([res.thumb], { type: 'image/jpeg' }) : null;
    const name = fileName(at);
    download(blob, name);
    const entry = {
      id: `c${++savedSeq}`,
      sessionId: room.sessionId,
      at,
      durationMs: res.durationMs,
      url: URL.createObjectURL(blob),
      thumbUrl: thumb ? URL.createObjectURL(thumb) : null,
      state: 'saving', // saving | kept | local
      uploadId: null,
    };
    saved.push(entry);
    lastBrand = { couchId: res.couchId, styleId: res.styleId };
    lastClip = {
      name,
      blob,
      bytes: blob.size,
      durationMs: res.durationMs,
      endOffsetMs: res.endOffsetMs,
      couchId: res.couchId,
      styleId: res.styleId,
      audio: res.audio,
      frames: res.frames,
    };
    const up = server();
    if (up) {
      up.save({
        video: blob,
        thumb,
        sessionId: room.sessionId,
        durationMs: res.durationMs,
        recordedAt: new Date(at.getTime() - res.durationMs).toISOString(),
        name: myName(),
        slot: mySlot(),
        ...joinProof(),
      })
        .then((id) => {
          entry.uploadId = id;
        })
        .catch(() => {
          entry.state = 'local';
          renderTray();
        });
    } else entry.state = 'local';
    return { name, bytes: blob.size, durationMs: res.durationMs, endOffsetMs: res.endOffsetMs, audio: res.audio };
  };

  const clip = async () => {
    if (status !== 'on' || busy || !room.paid) return null;
    if (waitingOn().length) {
      note('Clips start once everyone has answered.');
      return null;
    }
    const at = new Date();
    busy = true;
    render();
    const id = ++seq; // the grab answers under the same id as the clip
    const grab = new Promise((resolve) => {
      grabbed.set(id, resolve);
      setTimeout(() => resolve(null), 400);
    }).finally(() => grabbed.delete(id));
    const making = new Promise((resolve) => {
      waiting.set(id, resolve);
      worker.postMessage({ type: 'clip', id, at: performance.timeOrigin + performance.now() });
      setTimeout(() => waiting.delete(id) && resolve(null), CLIP_TIMEOUT_MS);
    });
    const flown = grab.then(fly);
    const res = await making;
    await flown;
    busy = false;
    if (res?.type !== 'clip') {
      render();
      note(res?.message === 'Nothing recorded yet.' ? 'Nothing to save yet.' : "Couldn't save that clip.");
      console.log('[clips] clip failed:', res?.message || 'timed out');
      return null;
    }
    const out = keep(res, at);
    render();
    renderTray();
    bump();
    note("Saved. It's in Downloads and in your clips.");
    return out;
  };

  // ── The shortcut and the pad button ────────────────────────────────────

  // The shortcut gives way to a key the game uses: a saved keymap, the
  // emulator's own controls, or the default one (shared.js).
  const keymapUses = (keyCode) => {
    try {
      const map = JSON.parse(local.get('keyboard-mapping') || 'null');
      if (map && Object.hasOwn(map, String(keyCode))) return true;
    } catch (_) {}
    const ejs = window.EJS_emulator?.controls?.[0];
    for (const binding of Object.values(ejs || {})) if (binding?.value === keyCode) return true;
    return Object.hasOwn(window.KNShared?.DEFAULT_N64_KEYMAP || {}, String(keyCode));
  };
  const shortcutFree = () => !keymapUses(SHORTCUT.keyCode);

  // The pad button: an index into the Gamepad API's buttons, on the pad that
  // plays for this browser, and never one the game's mapping reads.
  const padButton = () => {
    const raw = local.get(PAD_KEY);
    if (raw === null || raw === '') return null;
    const idx = Number(raw);
    return Number.isInteger(idx) && idx >= 0 && idx < 64 ? idx : null;
  };
  const padTarget = () => {
    const idx = padButton();
    const gm = window.GamepadManager;
    const slot = mySlot() ?? 0;
    if (idx === null || !gm) return null;
    const pad = gm.getAssignments?.()[slot];
    const profile = gm.getActiveProfile?.(slot)?.profile;
    if (!pad || !profile) return null;
    if (Object.hasOwn(profile.buttons || {}, String(idx))) return null; // the game uses it
    return { pad: pad.gamepadIndex, idx };
  };
  const padLabel = (idx) => (idx === 16 ? 'Home' : `Button ${idx}`);

  let padWas = false;
  let padTimer = null;
  const readPad = () => {
    const t = padTarget();
    const gp = t && window.GamepadManager?.nativeGetGamepads?.()[t.pad];
    const down = !!gp?.buttons?.[t.idx]?.pressed;
    if (down && !padWas && document.hasFocus()) clip();
    padWas = down;
  };
  function syncPad() {
    const want = status === 'on' && room.paid && padButton() !== null;
    if (want && !padTimer) padTimer = setInterval(readPad, PAD_POLL_MS);
    else if (!want && padTimer) {
      clearInterval(padTimer);
      padTimer = null;
      padWas = false;
    }
  }

  // ── The tray: this session's clips, and one QR code to them ────────────

  const trayOpen = () => !$('clips-tray')?.hidden;
  const timeOf = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();

  const renderThumb = (entry) => {
    const li = document.createElement('li');
    li.className = 'clip-thumb';
    li.dataset.id = entry.id;
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'clip-thumb-play';
    play.setAttribute('aria-label', `Play the clip from ${timeOf(entry.at)}`);
    if (entry.thumbUrl) {
      const img = document.createElement('img');
      img.src = entry.thumbUrl;
      img.alt = '';
      img.decoding = 'async';
      play.appendChild(img);
    }
    play.addEventListener('click', () => {
      const video = document.createElement('video');
      video.src = entry.url;
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.className = 'clip-thumb-video';
      play.replaceWith(video);
      video.focus();
    });
    const cap = document.createElement('span');
    cap.className = 'clip-thumb-cap';
    const t = document.createElement('span');
    t.textContent = timeOf(entry.at);
    cap.appendChild(t);
    if (entry.state !== 'kept') {
      const st = document.createElement('span');
      st.className = `clip-thumb-state ${entry.state}`;
      st.textContent = entry.state === 'saving' ? 'Saving…' : 'Downloads only';
      cap.appendChild(st);
    }
    li.append(play, cap);
    return li;
  };

  const drawQr = (box, url) => {
    box.replaceChildren();
    const make = window.qrcode;
    if (!make) return false;
    const qr = make(0, 'M');
    qr.addData(url);
    qr.make();
    const n = qr.getModuleCount();
    const pad = 2;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${n + pad * 2} ${n + pad * 2}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    const bg = document.createElementNS(ns, 'rect');
    bg.setAttribute('width', '100%');
    bg.setAttribute('height', '100%');
    bg.setAttribute('class', 'qr-bg');
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + pad} ${r + pad}h1v1h-1z`;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'qr-ink');
    svg.append(bg, path);
    box.appendChild(svg);
    return true;
  };

  let linkFor = null; // the session the QR code shows
  const renderLink = async () => {
    const box = $('clips-tray-qr');
    const phone = $('clips-tray-phone');
    if (!box || !phone) return;
    const sid = room.sessionId;
    if (!sid || !thisSession().length) {
      phone.hidden = true;
      return;
    }
    phone.hidden = false;
    if (linkFor === sid && box.firstChild) return;
    box.classList.add('loading');
    box.replaceChildren();
    const url = await server()?.sessionLink(sid);
    if (room.sessionId !== sid) return;
    box.classList.remove('loading');
    linkFor = url ? sid : null;
    if (url && drawQr(box, url)) {
      box.dataset.link = url;
      setText($('clips-tray-phone-text'), 'Scan with your phone to post these. Only you can see them.');
    } else {
      phone.hidden = true;
    }
  };

  const thisSession = () => saved.filter((x) => x.sessionId === room.sessionId);

  function renderTray() {
    const mine = thisSession();
    const count = mine.length;
    setText($('toolbar-clips-count'), String(count));
    $('toolbar-clips-count')?.classList.toggle('zero', count === 0);
    const tray = $('clips-tray');
    if (!tray || tray.hidden) return;
    setText($('clips-tray-count'), String(count));
    const list = $('clips-tray-list');
    const shown = new Map([...list.children].map((li) => [li.dataset.id, li]));
    for (const entry of mine) {
      const li = shown.get(entry.id);
      const state = li?.querySelector('.clip-thumb-state')?.classList[1] || 'kept';
      if (li && state === entry.state) continue;
      if (li?.querySelector('video')) continue; // playing: leave it be
      const next = renderThumb(entry);
      if (li) li.replaceWith(next);
      else list.prepend(next); // newest first
    }
    $('clips-tray-empty').hidden = count > 0;
    renderLink();
  }

  const openTray = (focus) => {
    const tray = $('clips-tray');
    const button = $('toolbar-clips-tray');
    if (!tray || !button) return;
    tray.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    renderTray();
    if (focus) (tray.querySelector('.clip-thumb-play') || $('clips-tray-close'))?.focus();
  };
  const closeTray = (focus) => {
    const tray = $('clips-tray');
    if (!tray || tray.hidden) return;
    for (const v of tray.querySelectorAll('video')) v.pause();
    tray.hidden = true;
    $('clips-tray-list').replaceChildren(); // rebuilt (and videos stopped) next time
    $('toolbar-clips-tray')?.setAttribute('aria-expanded', 'false');
    if (focus) $('toolbar-clips-tray')?.focus();
    else if (tray.contains(document.activeElement)) document.activeElement.blur();
  };

  // ── UI ─────────────────────────────────────────────────────────────────

  function render() {
    const on = status === 'on';
    const paid = room.paid;
    const button = $('toolbar-clip');
    if (button) {
      const waiting = waitingOn().length > 0;
      const enable = !recordingEnabled() || status === 'failed';
      button.hidden = !paid;
      button.disabled = !support?.ok || busy || waiting || (!enable && !on);
      button.dataset.state = enable ? 'off' : on ? 'on' : 'preparing';
      button.setAttribute('aria-busy', String(busy));
      const keyFree = shortcutFree();
      const pad = padTarget();
      const keyHint = $('toolbar-clip-key');
      if (keyHint) keyHint.hidden = !keyFree || !on;
      const padHint = $('toolbar-clip-pad');
      if (padHint) {
        padHint.hidden = !pad || !on;
        if (pad) setText(padHint, padLabel(pad.idx));
      }
      const how = [keyFree && 'the ` key', pad && `${padLabel(pad.idx)} on your controller`].filter(Boolean);
      const label = !support?.ok
        ? support
          ? 'Clips are not available in this browser'
          : 'Checking clip support'
        : waiting
          ? 'Waiting for players to answer the clips setting'
          : enable
            ? 'Click to enable clip recording on this device'
            : !on
              ? 'Preparing clip recording'
              : `Save the last 20 seconds${how.length ? ` (${how.join(' or ')})` : ''}`;
      const text = !support?.ok
        ? support
          ? 'Clips unavailable'
          : 'Checking clips…'
        : enable
          ? 'Enable clips'
          : busy
            ? 'Saving…'
            : !on
              ? 'Preparing clips…'
              : 'Save clip';
      setText(button.querySelector('.toolbar-clip-label'), text);
      button.title = label;
      button.setAttribute('aria-label', busy ? 'Saving a clip' : label);
    }
    // Remove the passive indicator on older game-page markup too.
    const ind = $('toolbar-clips');
    if (ind) ind.hidden = true;
    const tray = $('toolbar-clips-wrap');
    if (tray) {
      tray.hidden = !(paid && (support?.ok || saved.length));
      if (tray.hidden) closeTray(false);
    }
    const item = $('toolbar-clips-me');
    if (item) {
      item.hidden = !paid;
      item.setAttribute('aria-checked', String(me));
    }
    const toggle = $('toolbar-clips-toggle');
    if (toggle) {
      toggle.hidden = !paid;
      toggle.disabled = !support?.ok || busy;
      toggle.setAttribute('aria-checked', String(recordingEnabled()));
    }
    const lobby = $('clips-me');
    if (lobby) {
      lobby.hidden = !paid;
      if (lobby.tagName === 'INPUT') lobby.checked = me;
      else lobby.setAttribute('aria-pressed', String(me));
      lobby.title = me
        ? 'You can show up in clips: your face and voice. Click to leave yourself out.'
        : "You're left out of clips: a name card instead of your face, and no voice. Click to be in them.";
    }
    const lobbySettings = $('lobby-clips-settings');
    if (lobbySettings) lobbySettings.hidden = !paid;
    const recording = $('opt-clip-recording');
    if (recording) {
      recording.checked = recordingEnabled();
      recording.disabled = !support?.ok || busy;
    }
    setText(
      $('clip-recording-hint'),
      support && !support.ok
        ? 'Clip recording is not available in this browser.'
        : 'Keep the last 20 seconds ready for Save clip.',
    );
    renderTray();
  }

  const typing = (t) => t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName || '');

  const wire = () => {
    $('toolbar-clip')?.addEventListener('click', (e) => {
      if (!recordingEnabled() || status === 'failed') setRecording(true);
      else clip();
      if (e.detail > 0) e.currentTarget.blur(); // keys go to the game, not here
    });
    $('toolbar-clips-tray')?.addEventListener('click', (e) => {
      const byKey = e.detail === 0;
      if (trayOpen()) closeTray(byKey);
      else openTray(byKey);
      if (!byKey) e.currentTarget.blur();
    });
    $('clips-tray-close')?.addEventListener('click', (e) => closeTray(e.detail === 0));
    // Outside the tray (and its button) closes it.
    addEventListener(
      'pointerdown',
      (e) => {
        if (!trayOpen()) return;
        if ($('clips-tray').contains(e.target) || $('toolbar-clips-tray').contains(e.target)) return;
        closeTray(false);
      },
      true,
    );
    // Switches: the menu stays open so the switch is seen to flip.
    $('toolbar-clips-me')?.addEventListener('click', () => setMe(!me));
    $('toolbar-clips-toggle')?.addEventListener('click', () => {
      setRecording(!recordingEnabled());
    });
    $('clips-me')?.addEventListener('click', () => setMe(!me));
    $('opt-clip-recording')?.addEventListener('change', (e) => setRecording(e.currentTarget.checked));
    // On the way down (capture): the emulator's element swallows keys
    // pressed while it has focus (shared.js disableEJSInput).
    addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && trayOpen()) {
          closeTray($('clips-tray').contains(document.activeElement));
          return;
        }
        if (e.code !== SHORTCUT.code || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
        if (status !== 'on' || !room.paid || !shortcutFree() || typing(e.target)) return;
        e.preventDefault();
        clip();
      },
      true,
    );
    // The page's sound needs a gesture somewhere; any will do.
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, resumeAudio, true);
    addEventListener('pagehide', () => stop());
    server()?.onChange((ev) => {
      const entry = saved.find((x) => x.uploadId && x.uploadId === ev.id);
      if (!entry) return;
      if (ev.type === 'uploaded') entry.state = 'kept';
      else if (ev.type === 'refused' || ev.type === 'dropped') entry.state = 'local';
      else return;
      renderTray();
    });
    render();
  };

  const init = async () => {
    wire();
    const v = voice();
    v?.signal?.on('clips-in', (pid) => setPref(pid, true));
    v?.signal?.on('clips-out', (pid) => setPref(pid, false));
    v?.signal?.on('clips-wait', (pid) => setPref(pid, false, false));
    plan()?.on?.((ev) => {
      if (ev.type === 'consent') {
        // Answered (or asked): tell everyone, and leave the buffer if we said no.
        tellAll(true);
        if (!ev.pending && !me) purge();
      }
      if (ev.type === 'plan') applyRoom({ clips: plan().has('clips') }, { lookup: true });
      if (ev.type === 'consent' || ev.type === 'upgrade') {
        sync();
        render();
      }
    });
    v?.onRoster?.(onRoster);
    onRoster();
    support = await detect().catch(() => ({ ok: false, reason: 'check failed' }));
    if (!support.ok) console.log('[clips] not in this browser:', support.reason);
    render();
    setInterval(sync, SYNC_MS);
    sync();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.KNClips = {
    clip,
    setMe,
    // Loading tips only describe clipping when this room and browser can save.
    canSave: () => !!(room.paid && support?.ok),
    // play.js hands over room payloads (join, game start) that may carry {clips, session_id}.
    roomInfo: (info) => applyRoom(info),
    // For tests and the console.
    debug: () => ({
      support,
      status,
      busy,
      me,
      paid: room.paid,
      sessionId: room.sessionId,
      saved: saved.map((x) => ({ id: x.id, state: x.state, durationMs: x.durationMs })),
      shortcutFree: shortcutFree(),
      waitingOn: waitingOn(),
      answered: [...answered],
      pad: padTarget(),
      prefs: Object.fromEntries(prefs),
      faces: [...faces].map(([seat, f]) => ({ seat, id: f.id })),
      voices: [...voices.keys()],
      gameAudio: !!gameAudio,
      audioState: actx?.state ?? null,
    }),
    stats: async () => (worker ? (await request({ type: 'stats' }))?.stats : null),
    // A PNG of the clip frame as it is now; overlay: the Reels/TikTok safe zone.
    frame: async (overlay = false) => (worker ? (await request({ type: 'frame', overlay }))?.buffer : null),
    lastClip: () => lastClip,
  };
})();
