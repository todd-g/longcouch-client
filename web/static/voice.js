/**
 * voice.js — voice chat, and the players' cameras, on the play page.
 *
 * A WebRTC mesh between everyone in the room who turned voice on, players and
 * spectators alike (five people at most, so four connections each). Each
 * connection carries voice and, from players who turned their camera on, a
 * small low-frame-rate video of their face (faces.js shows it). It owns its
 * peer connections, its mic and camera streams and its own AudioContext; the
 * game's (netplay engines, KNState.peers, kn-audio.js) are never touched, and
 * voice carries on across game start and end.
 *
 * Connections go direct when they can and through the game's TURN relay when
 * they must: chat uses the ICE list play.js gets from /ice-servers (never asking
 * for its own credentials), and ICE prefers a direct path (KNCore.voiceChat
 * chatIceConfig). `?forceRelay=1` makes chat relay only, as it does the game.
 * A friend chat can't reach (a failed attempt, or 15 s without connecting) gets
 * a plain "Can't connect video with Dee" on their tile and in the note, until
 * it connects: the game still works either way.
 *
 * play.js only feeds it:
 *   KNVoice.attach(socket, persistentId)              once the socket exists
 *   KNVoice.setIceServers(list)                        after the authenticated /ice-servers fetch
 *   KNVoice.setRoster(socketId, players, spectators)   on users-updated and join acks
 *   KNVoice.paint()                                    after it re-renders the player list
 *   KNVoice.shutdown()                                 on leave, room-closed and pagehide
 *
 * Signaling rides the server's voice-signal relay, {target, type, sdp?, candidate?}:
 *   join          "I'm in voice and have no connection to you." The pair's
 *                 offerer (the smaller persistent id) answers with an offer,
 *                 so the two sides never offer at once.
 *   bye           "I left voice."
 *   offer/answer  sdp: {pc, sdp}, pc naming the connection it belongs to
 *   candidate     candidate: {pc, list}, ICE candidates batched every 100 ms
 *   mute/unmute   the sender's mic state, for the muted icon
 *   cam-on/cam-off  the sender's camera state: show their face or not
 *
 * Other modules add their own types through KNVoice.signal (clips.js:
 * clips-in/clips-out/clips-wait). Those go to everyone in the room, in voice
 * or not.
 *
 * Video chat is available on every plan (lc-plan.js supplies capabilities).
 * Arriving in any room joins it with the mic on (arrive), so friends are
 * talking from the first minute; the camera stays off unless this browser
 * turned it on before, and the player's own tile asks for it ("Let them see
 * you"). In a Free or 3-day pass room lc-room.js answers the room's consent
 * first and then calls arrive.
 *
 * Every connection is built with a video channel, sending or not, so turning
 * a camera on or off later swaps a track in place and never renegotiates.
 *
 * Connections are keyed by persistent id. A new socket id (a refresh) replaces
 * the connection, and one that fails is rebuilt with backoff.
 */
(function () {
  'use strict';

  const PREF_KEY = 'kn-voice'; // '0': they left video chat, so arriving doesn't join it
  // 'off': join listening only, never asking for the mic (an older gate's
  // "No mic"); 'on': a mic was granted. A Join click still asks.
  const MIC_PREF_KEY = 'kn-voice-mic';
  const MAX_BITRATE = 32000; // Opus send cap, bits per second
  // 'on': turn the camera on with voice; 'off' (or unset): don't. The camera
  // buttons set it.
  const CAM_PREF_KEY = 'kn-voice-cam';
  // sessionStorage: 'off' once "Not now" dismissed the "Let them see you" nudge.
  const NUDGE_KEY = 'kn-cam-nudge';
  // Faces are small: about 240x180 at 10 fps, capped at 100 kbps each. In a
  // full room that's 300 kbps up, sent at the lowest priority. The camera is
  // asked for 10 fps, but some browsers only offer what the camera natively
  // runs at; the encoder's maxFramerate (capBitrate) is the cap that holds.
  const CAM = { width: 240, height: 180, fps: 10, maxBitrate: 100000 };
  const SLOW_CAM_FPS = 5; // on a device too slow for the game (slow-device.ts)
  let camFps = CAM.fps;
  const SPEAK_ON = 0.02; // RMS that counts as talking (after AGC)
  const SPEAK_OFF = 0.01;
  const SPEAK_HOLD_MS = 350; // quiet this long before the indicator goes out
  const CONNECT_TIMEOUT_MS = 20000; // a connection not up by then is rebuilt
  const DISCONNECT_GRACE_MS = 8000; // 'disconnected' this long counts as failed
  const REASK_MS = 6000; // the answerer re-sends join this often while waiting
  const MAX_RETRY_MS = 15000;

  // Does this room's plan include video chat (lc-plan.js)?
  const allowed = () => window.LCPlan?.has?.('video_chat') ?? true;

  const pref = {
    get: () => KNState.safeGet('localStorage', PREF_KEY),
    set: (on) => KNState.safeSet('localStorage', PREF_KEY, on ? '1' : '0'),
  };
  const listenOnlyPref = () => KNState.safeGet('localStorage', MIC_PREF_KEY) === 'off';
  const camPref = {
    get: () => KNState.safeGet('localStorage', CAM_PREF_KEY) === 'on',
    set: (on) => KNState.safeSet('localStorage', CAM_PREF_KEY, on ? 'on' : 'off'),
  };

  let socket = null;
  let selfId = null; // persistent id: survives a refresh
  let selfSid = null;
  let admitted = false;

  let roster = new Map(); // everyone else in the room: pid -> { sid, name }
  let sidToPid = new Map();
  const unknownSenders = []; // signals that arrived before the roster named their sender

  const presence = new Map(); // what we know of others: pid -> { on, muted, cam }
  const peers = new Map(); // our connection to each: pid -> peer
  const joinSent = new Map(); // pid -> { sid, at }

  let status = 'off'; // off | starting | on
  let epoch = 0; // bumped on every stop, so a start in flight knows it's stale
  let localStream = null;
  let micTrack = null;
  let micNote = ''; // why we're only listening
  let muted = false;
  let audioBlocked = false; // the browser wants a click before it plays voices
  let toolbarNoteUntil = 0; // in game, the toolbar shows micNote until then

  let camStream = null;
  let camTrack = null;
  let camState = 'off'; // off | starting | on
  let camNote = ''; // why the camera isn't on
  // A reminder, not a problem: the "Let them see you" nudge still shows with it.
  const CAM_REMINDER = 'Your camera was on last time. Start video to turn it on.';
  let camAsk = 0; // bumped by every camera stop, so a slow permission prompt can't undo it
  const listeners = new Set(); // faces.js: told whenever a face appears or goes
  const extraSignals = new Map(); // type -> fn(pid, msg): other modules' messages (KNVoice.signal)
  const rosterListeners = new Set(); // told after every roster change (KNVoice.onRoster)

  let iceServers = null;
  let iceAt = 0; // when iceServers arrived: its TURN credentials last an hour
  const iceWaiters = [];

  let ctx = null; // voice's own AudioContext, for the speaking meters only
  let localMeter = null;
  let speaking = new Set();
  let speakingKey = '';
  let tickTimer = null;
  let lastMaintain = 0;
  let chain = Promise.resolve(); // signals are handled one at a time, in order

  const $ = (id) => document.getElementById(id);
  // Only real changes: the note is a live region, and render() runs often.
  const setText = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };
  const newPcId = () => Math.random().toString(36).slice(2, 10);
  const isOfferer = (pid) => selfId < pid;

  // ── ICE ────────────────────────────────────────────────────────────────

  const FALLBACK_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
  // The game's list, TURN included, read whenever a connection is built: a
  // rejoin fetches a new one (credentials and all), and a connection rebuilt
  // after that uses it. Past the credentials' hour, TURN is left out.
  const rtcConfig = () => {
    const list = iceServers || window._iceServers || null;
    const fallback = KNState.DEFAULT_ICE_SERVERS?.length ? KNState.DEFAULT_ICE_SERVERS : FALLBACK_ICE;
    const pick = window.KNCore?.voiceChat?.chatIceConfig;
    if (!pick) return { iceServers: fallback, bundlePolicy: 'max-bundle' };
    return pick(list, {
      receivedAt: iceServers ? iceAt : null,
      now: Date.now(),
      forceRelay: !!window.KN_CONFIG?.forceRelay,
      fallback,
    });
  };
  // Wait briefly for play.js's authenticated fetch (it carries the relay), but
  // not for long: direct connections work without it.
  const iceReady = () =>
    iceServers
      ? Promise.resolve()
      : new Promise((resolve) => {
          iceWaiters.push(resolve);
          setTimeout(resolve, 1500);
        });

  // ── Signaling ──────────────────────────────────────────────────────────

  const send = (sid, type, extra) => {
    if (!socket?.connected || !sid) return;
    socket.emit('voice-signal', { target: sid, type, ...extra });
  };

  const sendJoin = (pid) => {
    const who = roster.get(pid);
    if (!who) return;
    send(who.sid, 'join');
    send(who.sid, muted || !micTrack ? 'mute' : 'unmute');
    send(who.sid, camTrack ? 'cam-on' : 'cam-off');
    joinSent.set(pid, { sid: who.sid, at: Date.now() });
  };
  const sendAll = (type) => {
    for (const [, who] of roster) send(who.sid, type);
  };

  // Opus as a mono voice codec at about 32 kbps. The peer reads this from our
  // description and caps what it sends us; capBitrate caps what we send.
  const tuneOpus = (sdp) => {
    const rtpmap = sdp.match(/a=rtpmap:(\d+) opus\/48000[^\r\n]*/i);
    if (!rtpmap) return sdp;
    const pt = rtpmap[1];
    const want = { stereo: '0', 'sprop-stereo': '0', useinbandfec: '1', maxaveragebitrate: String(MAX_BITRATE) };
    const fmtp = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
    if (!fmtp.test(sdp)) {
      const params = Object.entries(want).map(([k, v]) => `${k}=${v}`);
      return sdp.replace(rtpmap[0], `${rtpmap[0]}\r\na=fmtp:${pt} ${params.join(';')}`);
    }
    return sdp.replace(fmtp, (_, line) => {
      const params = new Map();
      for (const part of line.split(';')) {
        const [k, ...v] = part.trim().split('=');
        if (k) params.set(k, v.join('='));
      }
      for (const [k, v] of Object.entries(want)) params.set(k, v);
      return `a=fmtp:${pt} ${[...params].map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';')}`;
    });
  };

  // Audio: the Opus cap. Video: small, slow and last in line, so a face never
  // crowds out anything else on a home connection.
  const capBitrate = (pc) => {
    for (const sender of pc.getSenders()) {
      if (!sender.track) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings?.length) continue;
        const enc = params.encodings[0];
        if (sender.track.kind === 'video') {
          const height = sender.track.getSettings?.().height || CAM.height;
          Object.assign(enc, {
            maxBitrate: CAM.maxBitrate,
            maxFramerate: camFps,
            scaleResolutionDownBy: Math.max(1, height / CAM.height),
            priority: 'very-low',
            networkPriority: 'very-low',
          });
        } else {
          enc.maxBitrate = MAX_BITRATE;
        }
        sender.setParameters(params).catch(() => {});
      } catch (_) {}
    }
  };

  const updateCameraRate = () => {
    if (!camTrack) return;
    camTrack.applyConstraints({ ...camTrack.getConstraints(), frameRate: { ideal: camFps } }).catch(() => {});
  };

  window.addEventListener('kn-slow-device', (e) => {
    const fps = e.detail.step >= 1 ? SLOW_CAM_FPS : CAM.fps;
    if (camFps === fps) return;
    camFps = fps;
    updateCameraRate();
    for (const peer of peers.values()) {
      if (!peer.pc) continue;
      capBitrate(peer.pc);
    }
  });

  const transceiverOf = (pc, kind) => pc.getTransceivers().find((tx) => tx.receiver.track?.kind === kind) || null;

  // ── Peers ──────────────────────────────────────────────────────────────

  const peerFor = (pid) => {
    let peer = peers.get(pid);
    if (!peer) {
      // tryingSince: when the first attempt that hasn't connected yet began (0: connected or none).
      peer = { pid, sid: null, pc: null, pcId: null, state: 'new', retries: 0, retryAt: 0, tryingSince: 0 };
      peers.set(pid, peer);
    }
    return peer;
  };

  const audioBox = () => {
    let box = $('voice-audio');
    if (!box) {
      box = document.createElement('div');
      box.id = 'voice-audio';
      box.hidden = true;
      document.body.appendChild(box);
    }
    return box;
  };

  const closePc = (peer) => {
    if (peer.pc) {
      try {
        peer.pc.close();
      } catch (_) {}
    }
    clearTimeout(peer.flushTimer);
    clearTimeout(peer.downTimer);
    Object.assign(peer, { pc: null, pcId: null, state: 'closed', flushTimer: null, downTimer: null });
    if (peer.video) {
      peer.video = null;
      notify();
    }
    dropMeter(peer.meter);
    peer.meter = null;
    if (peer.audio) {
      peer.audio.srcObject = null;
      peer.audio.remove();
      peer.audio = null;
    }
  };

  const dropPeer = (pid) => {
    const peer = peers.get(pid);
    if (!peer) return;
    closePc(peer);
    peers.delete(pid);
  };

  const fail = (peer) => {
    closePc(peer);
    peer.state = 'failed';
    peer.retries += 1;
    peer.retryAt = Date.now() + Math.min(1000 * 2 ** (peer.retries - 1), MAX_RETRY_MS);
    // maintain() rebuilds it: the offerer offers again, the answerer asks.
    joinSent.delete(peer.pid);
    render();
  };

  const playAudio = (audio) => {
    const played = audio.play();
    played?.catch?.((e) => {
      if (e?.name !== 'NotAllowedError') return;
      audioBlocked = true;
      armGestureResume();
      render();
    });
  };

  const playRemote = (peer, stream) => {
    if (!peer.audio) {
      peer.audio = document.createElement('audio');
      peer.audio.autoplay = true;
      audioBox().appendChild(peer.audio);
    }
    peer.audio.srcObject = stream;
    playAudio(peer.audio);
    dropMeter(peer.meter);
    peer.meter = makeMeter(stream);
  };

  // Their camera's track arrives with the connection, sending or not; it
  // shows once they say their camera is on and frames are coming.
  const takeVideo = (peer, track) => {
    peer.video = { stream: new MediaStream([track]), track };
    track.onmute = notify;
    track.onunmute = notify;
    track.onended = notify;
    notify();
  };

  const flushSoon = (peer) => {
    if (!peer.descSent || peer.flushTimer || !peer.outCands.length) return;
    peer.flushTimer = setTimeout(() => {
      peer.flushTimer = null;
      if (!peer.pc || !peer.outCands.length) return;
      send(peer.sid, 'candidate', { candidate: { pc: peer.pcId, list: peer.outCands.splice(0) } });
    }, 100);
  };

  const onPcState = (peer) => {
    const state = peer.pc.connectionState;
    peer.state = state;
    clearTimeout(peer.downTimer);
    peer.downTimer = null;
    if (state === 'connected') {
      peer.retries = 0;
      peer.tryingSince = 0;
      send(peer.sid, muted || !micTrack ? 'mute' : 'unmute');
      send(peer.sid, camTrack ? 'cam-on' : 'cam-off');
    } else if (state === 'disconnected') {
      const pc = peer.pc;
      peer.downTimer = setTimeout(() => {
        if (peer.pc === pc && pc.connectionState === 'disconnected') fail(peer);
      }, DISCONNECT_GRACE_MS);
    } else if (state === 'failed') {
      fail(peer);
      return;
    }
    render();
  };

  const makePc = (peer, pcId) => {
    closePc(peer);
    const pc = new RTCPeerConnection(rtcConfig());
    Object.assign(peer, {
      pc,
      pcId,
      sid: roster.get(peer.pid)?.sid ?? null,
      state: 'new',
      createdAt: Date.now(),
      tryingSince: peer.tryingSince || Date.now(),
      descSent: false,
      remoteSet: false,
      outCands: [],
      inCands: [],
    });
    pc.onicecandidate = (e) => {
      if (peer.pc !== pc || !e.candidate) return;
      peer.outCands.push(e.candidate.toJSON());
      flushSoon(peer);
    };
    pc.ontrack = (e) => {
      if (peer.pc !== pc) return;
      if (e.track.kind === 'video') takeVideo(peer, e.track);
      else playRemote(peer, e.streams[0] || new MediaStream([e.track]));
    };
    pc.onconnectionstatechange = () => {
      if (peer.pc === pc) onPcState(peer);
    };
    return pc;
  };

  const addQueuedCandidates = async (peer, pc) => {
    for (const cand of peer.inCands.splice(0)) await pc.addIceCandidate(cand).catch(() => {});
  };

  const offerTo = async (pid) => {
    if (status !== 'on' || !roster.has(pid)) return;
    const peer = peerFor(pid);
    const pc = makePc(peer, newPcId());
    try {
      pc.addTransceiver(
        micTrack || 'audio',
        micTrack ? { direction: 'sendrecv', streams: [localStream] } : { direction: 'recvonly' },
      );
      // Always sendrecv, with or without a camera: replaceTrack turns it on later.
      pc.addTransceiver(camTrack || 'video', { direction: 'sendrecv' });
      await pc.setLocalDescription(await pc.createOffer());
      if (peer.pc !== pc) return;
      capBitrate(pc);
      send(peer.sid, 'offer', { sdp: { pc: peer.pcId, sdp: tuneOpus(pc.localDescription.sdp) } });
      peer.descSent = true;
      flushSoon(peer);
    } catch (e) {
      console.log('[voice] offer failed:', e?.message);
      if (peer.pc === pc) fail(peer);
    }
  };

  const answerOffer = async (pid, desc) => {
    const peer = peerFor(pid);
    const pc = makePc(peer, String(desc.pc));
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: String(desc.sdp) });
      if (peer.pc !== pc) return;
      peer.remoteSet = true;
      const tx = transceiverOf(pc, 'audio');
      if (tx) {
        if (micTrack) {
          await tx.sender.replaceTrack(micTrack);
          tx.direction = 'sendrecv';
        } else {
          tx.direction = 'recvonly';
        }
      }
      // An offer from a page without cameras has no video to answer.
      const vtx = transceiverOf(pc, 'video');
      if (vtx) {
        await vtx.sender.replaceTrack(camTrack);
        vtx.direction = 'sendrecv';
      }
      await pc.setLocalDescription(await pc.createAnswer());
      if (peer.pc !== pc) return;
      capBitrate(pc);
      send(peer.sid, 'answer', { sdp: { pc: peer.pcId, sdp: tuneOpus(pc.localDescription.sdp) } });
      peer.descSent = true;
      flushSoon(peer);
      await addQueuedCandidates(peer, pc);
    } catch (e) {
      console.log('[voice] answer failed:', e?.message);
      if (peer.pc === pc) fail(peer);
    }
  };

  const setPresence = (pid, patch) => {
    const before = presence.get(pid);
    presence.set(pid, { on: false, muted: false, cam: false, ...before, ...patch });
    if (!!before?.cam !== !!presence.get(pid).cam) {
      if (!before?.cam) window.KNCore?.sounds?.camera(pid);
      notify();
    }
  };

  const handle = async (msg) => {
    const pid = sidToPid.get(msg.sender);
    if (!pid) {
      if (unknownSenders.length < 50) unknownSenders.push({ msg, at: Date.now() });
      return;
    }
    const who = roster.get(pid);
    const peer = peers.get(pid);
    switch (msg.type) {
      case 'join': {
        setPresence(pid, { on: true });
        if (status !== 'on') break;
        if (isOfferer(pid)) {
          await offerTo(pid); // replaces whatever we had: they have nothing
          break;
        }
        if (peer?.pc) closePc(peer);
        // They may not know we're here (they just came back): tell them, so
        // they offer. A join we sent a moment ago is already on its way.
        const last = joinSent.get(pid);
        if (!last || last.sid !== who.sid || Date.now() - last.at > 2000) sendJoin(pid);
        break;
      }
      case 'bye':
        setPresence(pid, { on: false, muted: false, cam: false });
        dropPeer(pid);
        break;
      case 'cam-on':
      case 'cam-off':
        setPresence(pid, { on: true, cam: msg.type === 'cam-on' });
        break;
      case 'mute':
      case 'unmute':
        setPresence(pid, { on: true, muted: msg.type === 'mute' });
        break;
      case 'offer':
        setPresence(pid, { on: true });
        if (status === 'on' && msg.sdp?.pc && typeof msg.sdp.sdp === 'string') await answerOffer(pid, msg.sdp);
        break;
      case 'answer': {
        const desc = msg.sdp;
        if (!peer?.pc || !desc || peer.pcId !== desc.pc || peer.pc.signalingState !== 'have-local-offer') break;
        const pc = peer.pc;
        try {
          await pc.setRemoteDescription({ type: 'answer', sdp: String(desc.sdp) });
          if (peer.pc !== pc) break;
          peer.remoteSet = true;
          await addQueuedCandidates(peer, pc);
        } catch (e) {
          console.log('[voice] bad answer:', e?.message);
          if (peer.pc === pc) fail(peer);
        }
        break;
      }
      case 'candidate': {
        const batch = msg.candidate;
        if (!peer?.pc || !batch || peer.pcId !== batch.pc || !Array.isArray(batch.list)) break;
        if (!peer.remoteSet) {
          peer.inCands.push(...batch.list.slice(0, 64));
          break;
        }
        const pc = peer.pc;
        for (const cand of batch.list.slice(0, 64)) await pc.addIceCandidate(cand).catch(() => {});
        break;
      }
      default: {
        const fn = extraSignals.get(msg.type);
        if (fn) {
          try {
            fn(pid, msg);
          } catch (e) {
            console.log('[voice] signal handler:', e?.message);
          }
        }
        break;
      }
    }
    render();
  };

  const onSignal = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    chain = chain.then(() => handle(msg)).catch((e) => console.log('[voice] signal error:', e?.message));
  };

  // Keep one connection to everyone in voice: ask, offer or rebuild as needed.
  const maintain = (now) => {
    if (status !== 'on') return;
    for (const [pid, who] of roster) {
      const peer = peers.get(pid);
      if (peer?.pc) {
        const state = peer.pc.connectionState;
        if ((state === 'new' || state === 'connecting') && now - peer.createdAt > CONNECT_TIMEOUT_MS) fail(peer);
        continue;
      }
      if (peer && peer.retryAt > now) continue;
      const last = joinSent.get(pid);
      if (!presence.get(pid)?.on) {
        // Not known to be in voice: tell them we are, once per socket.
        if (last?.sid !== who.sid) sendJoin(pid);
      } else if (isOfferer(pid)) {
        peerFor(pid).retryAt = now + 1000; // until the queued offer makes the connection
        chain = chain.then(() => (peers.get(pid)?.pc ? null : offerTo(pid))).catch(() => {});
      } else if (!last || last.sid !== who.sid || now - last.at > REASK_MS) {
        sendJoin(pid);
      }
    }
  };

  // ── Speaking meters ────────────────────────────────────────────────────

  const makeMeter = (stream) => {
    if (!ctx) return null;
    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser); // a meter only: nothing reaches the speakers this way
      return { source, analyser, buf: new Float32Array(analyser.fftSize), speaking: false, quietSince: 0 };
    } catch (_) {
      return null;
    }
  };

  function dropMeter(meter) {
    try {
      meter?.source.disconnect();
    } catch (_) {}
  }

  const readMeter = (meter, now) => {
    if (!meter) return false;
    meter.analyser.getFloatTimeDomainData(meter.buf);
    let sum = 0;
    for (let i = 0; i < meter.buf.length; i++) sum += meter.buf[i] * meter.buf[i];
    const rms = Math.sqrt(sum / meter.buf.length);
    if (rms >= SPEAK_ON) {
      meter.speaking = true;
      meter.quietSince = 0;
    } else if (rms >= SPEAK_OFF) {
      meter.quietSince = 0; // in between: whatever it was, it still is
    } else if (meter.speaking) {
      if (!meter.quietSince) meter.quietSince = now;
      else if (now - meter.quietSince >= SPEAK_HOLD_MS) meter.speaking = false;
    }
    return meter.speaking;
  };

  const tick = () => {
    const now = Date.now();
    const talking = [];
    if (readMeter(localMeter, now) && micTrack && !muted) talking.push(selfId);
    for (const [pid, peer] of peers) {
      if (readMeter(peer.meter, now) && !presence.get(pid)?.muted) talking.push(pid);
    }
    const key = talking.join('|');
    if (key !== speakingKey) {
      speakingKey = key;
      speaking = new Set(talking);
      paint();
      renderToolbar();
      notify();
    }
    if (now - lastMaintain >= 1000) {
      lastMaintain = now;
      maintain(now);
      // A friend crossing the "can't connect" line with nothing else changing.
      if (troubled(now).join('|') !== troubleKey) render();
    }
  };

  // ── Audio unlock ───────────────────────────────────────────────────────
  // Rejoining on page load has no click behind it; some browsers then hold
  // back playback until the next one.

  let gestureArmed = false;
  const resumeAudio = () => {
    if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
    audioBlocked = false;
    for (const peer of peers.values()) if (peer.audio?.paused) playAudio(peer.audio);
    document.removeEventListener('pointerdown', resumeAudio, true);
    document.removeEventListener('keydown', resumeAudio, true);
    gestureArmed = false;
    render();
  };
  function armGestureResume() {
    if (gestureArmed) return;
    gestureArmed = true;
    document.addEventListener('pointerdown', resumeAudio, true);
    document.addEventListener('keydown', resumeAudio, true);
  }

  // ── Faces ──────────────────────────────────────────────────────────────

  // faces.js listens; batched so a burst of changes repaints once.
  let notifyQueued = false;
  function notify() {
    if (notifyQueued) return;
    notifyQueued = true;
    queueMicrotask(() => {
      notifyQueued = false;
      for (const fn of listeners) {
        try {
          fn();
        } catch (e) {
          console.log('[voice] faces listener:', e?.message);
        }
      }
    });
  }

  // Spectators watch faces but don't send one: the tiles belong to the seats.
  // The roster says first (play.js updates _isSpectator after handing it over).
  let selfSeated = null; // from the roster: true | false | null (not known yet)
  const canCam = () => (selfSeated ?? window._isSpectator !== true) && !!navigator.mediaDevices?.getUserMedia;

  const camErrorText = (e) => {
    switch (e?.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return "Camera blocked in your browser's site settings.";
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'No camera found.';
      case 'NotReadableError':
        return 'Your camera is busy in another app.';
      default:
        return 'Camera unavailable.';
    }
  };

  const permissionOf = async (name) => {
    try {
      return (await navigator.permissions.query({ name })).state;
    } catch (_) {
      return 'unknown';
    }
  };

  const sendCamTo = (peer) => {
    const tx = peer.pc && transceiverOf(peer.pc, 'video');
    if (!tx) return;
    const pc = peer.pc;
    tx.sender
      .replaceTrack(camTrack)
      .then(() => peer.pc === pc && capBitrate(pc))
      .catch(() => {});
  };

  const dropCam = () => {
    camAsk++;
    for (const t of camStream?.getTracks() || []) t.stop();
    camStream = null;
    camTrack = null;
    camState = 'off';
  };

  // Turn the camera on: voice must be on, since faces ride its connections.
  const startCam = async () => {
    if (camState !== 'off' || status !== 'on' || !canCam()) return;
    const my = ++camAsk;
    camState = 'starting';
    camNote = '';
    render();
    const startFps = camFps;
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: CAM.width },
          height: { ideal: CAM.height },
          frameRate: { ideal: startFps },
          facingMode: 'user',
        },
        audio: false,
      });
    } catch (e) {
      console.log('[voice] no camera:', e?.name, e?.message);
      if (my !== camAsk) return;
      camState = 'off';
      camNote = camErrorText(e);
      render();
      return;
    }
    if (my !== camAsk || status !== 'on') {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    camStream = stream;
    camTrack = stream.getVideoTracks()[0] || null;
    if (!camTrack) {
      dropCam();
      camNote = 'Camera unavailable.';
      render();
      return;
    }
    camTrack.onended = () => {
      if (my !== camAsk) return;
      stopCam();
      camNote = 'Your camera disconnected.';
      render();
    };
    camState = 'on';
    if (startFps !== camFps) updateCameraRate();
    window.KNCore?.sounds?.camera({ self: true });
    for (const peer of peers.values()) sendCamTo(peer);
    sendAll('cam-on');
    notify();
    render();
  };

  const stopCam = () => {
    const had = !!camTrack;
    dropCam();
    camNote = '';
    for (const peer of peers.values()) sendCamTo(peer);
    if (had && status === 'on') sendAll('cam-off');
    notify();
    render();
  };

  // The camera buttons: remembered for next time, and voice comes along.
  const setCamera = (on) => {
    camPref.set(on);
    if (!on) {
      stopCam();
      return;
    }
    if (status === 'off') {
      pref.set(true);
      // Video only: a "No mic" answer still holds.
      start({ listenOnly: listenOnlyPref() }); // starts the camera too, now that it's wanted
    } else {
      startCam();
    }
  };

  // ── Join / leave ───────────────────────────────────────────────────────

  const micErrorText = (e) => {
    switch (e?.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Mic blocked. You can still listen.';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'No mic found. You can still listen.';
      case 'NotReadableError':
        return 'Your mic is busy in another app. You can still listen.';
      default:
        return 'Mic unavailable. You can still listen.';
    }
  };

  // auto: rejoining on page load, with no click behind it. The camera then
  // comes on only if the browser won't ask about it.
  const start = async ({ listenOnly = false, auto = false } = {}) => {
    if (status !== 'off' || !allowed()) return;
    const my = ++epoch;
    status = 'starting';
    micNote = '';
    render();
    if (!ctx) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        ctx = new Ctx({ latencyHint: 'playback' });
      } catch (_) {
        ctx = null;
      }
    }
    if (ctx?.state === 'suspended') {
      ctx.resume().catch(() => {});
      armGestureResume();
    }
    let stream = null;
    if (listenOnly) {
      micNote = 'Listening only, no mic.';
    } else {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia unavailable');
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } },
          video: false,
        });
        KNState.safeSet('localStorage', MIC_PREF_KEY, 'on');
      } catch (e) {
        console.log('[voice] no mic:', e?.name, e?.message);
        micNote = micErrorText(e);
      }
    }
    await iceReady();
    if (my !== epoch) {
      for (const t of stream?.getTracks() || []) t.stop();
      return;
    }
    localStream = stream;
    micTrack = stream?.getAudioTracks()[0] || null;
    if (micTrack) {
      micTrack.enabled = !muted;
      micTrack.onended = () => {
        if (my !== epoch) return;
        micTrack = null;
        micNote = 'Your mic disconnected. You can still listen.';
        for (const [, who] of roster) send(who.sid, 'mute');
        render();
      };
      localMeter = makeMeter(stream);
    }
    status = 'on';
    if (micNote) {
      toolbarNoteUntil = Date.now() + 6000;
      setTimeout(renderToolbar, 6100);
    }
    joinSent.clear();
    tickTimer = setInterval(tick, 100);
    maintain(Date.now());
    render();
    if (camPref.get() && canCam()) {
      if (auto && (await permissionOf('camera')) === 'prompt') {
        if (my === epoch) {
          camNote = CAM_REMINDER;
          render();
        }
      } else if (my === epoch) {
        startCam();
      }
    }
  };

  const stop = () => {
    epoch++;
    if (status === 'on') for (const [, who] of roster) send(who.sid, 'bye');
    status = 'off';
    dropCam();
    camNote = '';
    for (const pid of [...peers.keys()]) dropPeer(pid);
    joinSent.clear();
    dropMeter(localMeter);
    localMeter = null;
    for (const t of localStream?.getTracks() || []) t.stop();
    localStream = null;
    micTrack = null;
    micNote = '';
    clearInterval(tickTimer);
    tickTimer = null;
    speaking = new Set();
    speakingKey = '';
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
    }
    audioBlocked = false;
    notify();
    render();
  };

  const setMuted = (on) => {
    muted = !!on;
    if (micTrack) micTrack.enabled = !muted;
    if (status === 'on') for (const [, who] of roster) send(who.sid, muted ? 'mute' : 'unmute');
    render();
  };

  // Arriving in the room: join with the mic on, unless this browser said no
  // mic (listening only) or left video chat last time (the Join button waits).
  // A blocked or missing mic still joins, listening only, and the note says
  // why. The camera comes on only if it was on last time (start).
  const autoJoin = () => {
    if (pref.get() === '0' || status !== 'off' || !allowed()) return;
    // A Free or 3-day pass room: lc-room.js answers the room's consent, then calls arrive.
    if (window.LCPlan?.consent?.pending?.()) return;
    arrive();
  };

  const arrive = async () => {
    if (pref.get() === '0' || status !== 'off' || !allowed()) return;
    await start({ listenOnly: listenOnlyPref(), auto: true });
    if (status !== 'on') return;
    // "Your mic is on", with a quick Mute (lc-room.js).
    window.LCRoom?.mediaOn?.({ mic: !!micTrack, cam: camState !== 'off' });
  };

  // ── Roster ─────────────────────────────────────────────────────────────

  const setRoster = (mySid, players, spectators) => {
    const all = new Map();
    for (const group of [players, spectators]) {
      for (const [pid, entry] of Object.entries(group || {})) {
        if (entry?.socketId && !all.has(pid)) all.set(pid, { sid: entry.socketId, name: entry.playerName || 'Player' });
      }
    }
    let me = null;
    for (const [pid, who] of all) if (who.sid === mySid) me = pid;
    if (me) selfSeated = Object.hasOwn(players || {}, me);
    if (me) {
      selfId = me;
      all.delete(me);
    }

    // Our socket changed (the connection to the server dropped and came
    // back): everyone drops the old connections, so start over.
    if (selfSid && mySid && selfSid !== mySid && status === 'on') {
      for (const pid of [...peers.keys()]) dropPeer(pid);
      joinSent.clear();
    }
    selfSid = mySid;

    // Someone left, or came back on a new socket (a refresh): their old
    // connection is gone, and what they do now they'll tell us.
    for (const [pid, prev] of roster) {
      const next = all.get(pid);
      if (next && next.sid === prev.sid) continue;
      dropPeer(pid);
      presence.delete(pid);
      joinSent.delete(pid);
    }
    roster = all;
    sidToPid = new Map([...all].map(([pid, who]) => [who.sid, pid]));
    // Moved to the spectators: the camera goes, a permission prompt in flight too.
    if ((camTrack || camState === 'starting') && !canCam()) stopCam();
    notify();

    if (me && !admitted) {
      admitted = true;
      autoJoin();
    }
    maintain(Date.now());

    // Signals that beat the roster here.
    const now = Date.now();
    const waiting = unknownSenders.splice(0);
    for (const { msg, at } of waiting) {
      if (now - at > 10000) continue;
      if (sidToPid.has(msg.sender)) onSignal(msg);
      else unknownSenders.push({ msg, at });
    }
    for (const fn of rosterListeners) {
      try {
        fn();
      } catch (e) {
        console.log('[voice] roster listener:', e?.message);
      }
    }
    render();
  };

  // ── UI ─────────────────────────────────────────────────────────────────

  const stateOf = (pid) => {
    if (pid === selfId) {
      if (status !== 'on') return null;
      if (muted || !micTrack) return 'muted';
      return speaking.has(pid) ? 'speaking' : 'on';
    }
    const known = presence.get(pid);
    if (!known?.on || !roster.has(pid)) return null;
    if (known.muted) return 'muted';
    return speaking.has(pid) ? 'speaking' : 'on';
  };
  const STATE_LABEL = { on: 'In voice', speaking: 'Talking', muted: 'Muted' };

  // "Let them see you": in your own tile while your camera is off, until it's
  // on or you say "Not now" (for this visit). Not while a camera problem is
  // being explained in the note.
  let nudgeEl = null;
  const renderNudge = () => {
    const tile = document.querySelector('#player-list .player-slot.is-self .seat-view');
    const show =
      !!tile &&
      allowed() &&
      canCam() &&
      camState === 'off' &&
      status !== 'starting' &&
      (!camNote || camNote === CAM_REMINDER) &&
      KNState.safeGet('sessionStorage', NUDGE_KEY) !== 'off';
    if (!show) {
      if (nudgeEl) nudgeEl.hidden = true;
      return;
    }
    if (!nudgeEl) {
      nudgeEl = document.createElement('div');
      nudgeEl.className = 'cam-nudge';
      nudgeEl.setAttribute('role', 'group');
      nudgeEl.setAttribute('aria-label', 'Your camera');
      const title = document.createElement('p');
      title.className = 'cam-nudge-title';
      title.textContent = 'Let them see you';
      const on = document.createElement('button');
      on.type = 'button';
      on.className = 'cam-nudge-on';
      on.textContent = 'Turn on camera';
      on.addEventListener('click', () => setCamera(true));
      const later = document.createElement('button');
      later.type = 'button';
      later.className = 'cam-nudge-later';
      later.textContent = 'Not now';
      later.addEventListener('click', () => {
        KNState.safeSet('sessionStorage', NUDGE_KEY, 'off');
        renderNudge();
      });
      nudgeEl.append(title, on, later);
    }
    if (nudgeEl.parentElement !== tile) tile.append(nudgeEl);
    nudgeEl.hidden = false;
  };

  // ── Can't connect ──────────────────────────────────────────────────────

  // Friends in video chat whom it can't reach (KNCore.voiceChat chatTrouble):
  // after a failed attempt, or 15 s of trying. Cleared the moment they connect.
  const troubled = (now = Date.now()) => {
    const rule = window.KNCore?.voiceChat?.chatTrouble;
    if (!rule || status !== 'on') return [];
    const out = [];
    for (const [pid] of roster) {
      const peer = peers.get(pid);
      if (!peer || !presence.get(pid)?.on) continue;
      const connected = peer.pc?.connectionState === 'connected';
      if (rule({ connected, failures: peer.retries, tryingSince: peer.tryingSince, now })) out.push(pid);
    }
    return out;
  };
  let trouble = new Set();
  let troubleKey = '';
  const updateTrouble = () => {
    const list = troubled();
    const key = list.join('|');
    if (key === troubleKey) return false;
    troubleKey = key;
    trouble = new Set(list);
    return true;
  };
  const troubleName = (pid) => roster.get(pid)?.name || 'Player';

  // On their tile in the lobby, where their video would be.
  const renderTrouble = () => {
    const copy = window.KNCore?.voiceChat?.tileTrouble;
    for (const view of document.querySelectorAll('#player-list .seat-view')) {
      const pid = view.querySelector(':scope > .voice-ind[data-voice-id]')?.dataset.voiceId;
      let box = view.querySelector(':scope > .chat-trouble');
      if (!copy || !pid || !trouble.has(pid)) {
        if (box) box.hidden = true;
        continue;
      }
      if (!box) {
        box = document.createElement('div');
        box.className = 'chat-trouble';
        const title = document.createElement('p');
        title.className = 'chat-trouble-title';
        const detail = document.createElement('p');
        detail.className = 'chat-trouble-detail';
        box.append(title, detail);
        view.append(box);
      }
      const text = copy(troubleName(pid));
      setText(box.firstChild, text.title);
      setText(box.lastChild, text.detail);
      box.hidden = false;
    }
  };

  // Indicators next to names: play.js renders <span class="voice-ind"
  // data-voice-id="<persistent id>">; this sets their state.
  const paint = () => {
    renderNudge();
    renderTrouble();
    let anyone = status === 'on';
    for (const [pid, known] of presence) if (known.on && roster.has(pid)) anyone = true;
    document.body.classList.toggle('kn-voice-any', anyone);
    for (const el of document.querySelectorAll('.voice-ind[data-voice-id]')) {
      const state = stateOf(el.dataset.voiceId);
      if (el.dataset.voice === (state || undefined)) continue;
      if (state) {
        el.dataset.voice = state;
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', STATE_LABEL[state]);
        el.removeAttribute('aria-hidden');
        el.title = STATE_LABEL[state];
      } else {
        delete el.dataset.voice;
        el.removeAttribute('role');
        el.removeAttribute('aria-label');
        el.setAttribute('aria-hidden', 'true');
        el.title = '';
      }
    }
    // Indicators that lost their person (an emptied slot).
    for (const el of document.querySelectorAll('.voice-ind[data-voice]:not([data-voice-id])')) {
      delete el.dataset.voice;
      el.removeAttribute('role');
      el.removeAttribute('aria-label');
      el.setAttribute('aria-hidden', 'true');
      el.title = '';
    }
  };

  function renderToolbar() {
    const talking = $('toolbar-voice');
    const names = $('toolbar-voice-names');
    if (talking && names) {
      let text = '';
      let warn = true;
      if (status === 'on' && audioBlocked) text = 'Click to hear voice';
      else if (status === 'on' && micNote && Date.now() < toolbarNoteUntil) text = micNote;
      else if (status === 'on') {
        warn = false;
        text = [...speaking]
          .filter((pid) => pid !== selfId)
          .map((pid) => roster.get(pid)?.name)
          .filter(Boolean)
          .join(', ');
      }
      setText(names, text);
      talking.title = text;
      talking.classList.toggle('warn', warn);
      talking.hidden = !text;
    }
    // Join/Leave in the ⋯ menu: the lobby's buttons are out of reach in game.
    const item = $('toolbar-voice-toggle');
    if (item) {
      item.setAttribute('aria-checked', String(status !== 'off'));
      const label = item.querySelector('.more-option-label') || item;
      setText(label, status === 'starting' ? 'Joining video chat\u2026' : 'Video chat');
      item.disabled = status === 'starting';
      item.hidden = !allowed();
    }
    const cam = $('toolbar-cam');
    if (cam) {
      cam.hidden = !(status === 'on' && canCam());
      cam.classList.toggle('off', camState !== 'on');
      cam.disabled = camState === 'starting';
      const label = camState === 'on' ? 'Stop video' : 'Start video';
      cam.title = camNote && camState === 'off' ? `${label}. ${camNote}` : label;
      cam.setAttribute('aria-label', label);
    }
    const mic = $('toolbar-mic');
    if (mic) {
      mic.hidden = !(status === 'on' && micTrack);
      mic.classList.toggle('muted', muted);
      mic.classList.toggle('speaking', speaking.has(selfId));
      const label = muted ? 'Unmute mic' : 'Mute mic';
      mic.title = label;
      mic.setAttribute('aria-label', label);
    }
  }

  function render() {
    if (updateTrouble()) notify(); // faces.js shows it on their in-game tile
    // A free room: the lobby row shows what video chat comes with instead (lc-room.js).
    $('voice-row')?.classList.toggle('locked', !allowed());
    const join = $('voice-join');
    const mute = $('voice-mute');
    const leave = $('voice-leave');
    const note = $('voice-note');
    if (join) {
      join.hidden = status === 'on';
      join.disabled = status === 'starting';
      setText(join, status === 'starting' ? 'Joining…' : 'Join');
    }
    if (mute) {
      mute.hidden = !(status === 'on' && micTrack);
      setText(mute, muted ? 'Unmute' : 'Mute');
      mute.classList.toggle('muted', muted);
    }
    if (leave) leave.hidden = status !== 'on';
    const cam = $('voice-cam');
    if (cam) {
      cam.hidden = !canCam();
      cam.disabled = camState === 'starting' || status === 'starting';
      setText(cam, camState === 'on' ? 'Stop video' : camState === 'starting' ? 'Starting video…' : 'Start video');
      cam.setAttribute('aria-pressed', String(camState === 'on'));
    }
    if (note) {
      let text = ''; // the headphones line under the row says the rest
      let warn = false;
      // Someone chat can't reach comes first: nothing at all gets through to them.
      const stuck = [...trouble].map(troubleName);
      if (stuck.length && window.KNCore?.voiceChat) [text, warn] = [window.KNCore.voiceChat.noteTrouble(stuck), true];
      else if (status === 'on' && micNote) [text, warn] = [micNote, true];
      else if (camNote) [text, warn] = [camNote, true];
      else if (status === 'on' && audioBlocked) [text, warn] = ['Click anywhere to hear the others.', true];
      setText(note, text);
      note.classList.toggle('warn', warn);
    }
    renderToolbar();
    paint();
  }

  const wireControls = () => {
    $('voice-join')?.addEventListener('click', () => {
      pref.set(true);
      start();
    });
    $('voice-leave')?.addEventListener('click', () => {
      pref.set(false);
      stop();
    });
    $('voice-mute')?.addEventListener('click', () => setMuted(!muted));
    $('voice-cam')?.addEventListener('click', () => setCamera(camState === 'off'));
    $('toolbar-cam')?.addEventListener('click', (e) => {
      setCamera(camState === 'off');
      if (e.detail > 0) e.currentTarget.blur(); // keys go to the game, not here
    });
    // A switch: the menu stays open so the switch is seen to flip.
    $('toolbar-voice-toggle')?.addEventListener('click', () => {
      pref.set(status === 'off');
      if (status === 'off') start();
      else stop();
    });
    $('toolbar-mic')?.addEventListener('click', (e) => {
      setMuted(!muted);
      // A mouse click shouldn't leave focus here, where a key meant for the
      // game would press the button again.
      if (e.detail > 0) e.currentTarget.blur();
    });
    // The plan changed: a room that lost video chat stops it (voice stays
    // wanted for next time); one that gained it waits for the person to say.
    window.LCPlan?.on?.((ev) => {
      if (ev.type !== 'plan') return;
      if (!allowed() && status !== 'off') stop();
      render();
    });
    render();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireControls);
  else wireControls();

  // ── API ────────────────────────────────────────────────────────────────

  // A face to show: they said their camera is on, and its frames are arriving.
  const faceOf = (pid) => {
    if (!pid) return null;
    if (pid === selfId) return camTrack ? { stream: camStream, self: true } : null;
    const video = peers.get(pid)?.video;
    if (!presence.get(pid)?.cam || !video || video.track.readyState !== 'live' || video.track.muted) return null;
    return { stream: video.stream, self: false };
  };

  // play.js calls these from its lobby and leave paths: a voice bug must not
  // take those down with it.
  const guarded =
    (fn) =>
    (...args) => {
      try {
        return fn(...args);
      } catch (e) {
        console.log('[voice] error:', e?.message);
        return undefined;
      }
    };

  window.KNVoice = {
    attach: guarded((sock, persistentId) => {
      socket = sock;
      selfId = persistentId;
      sock.on('voice-signal', onSignal);
      if (sock.snapshotWire)
        sock.on('negotiation-expired', (notice) => {
          if (status !== 'on' || notice.event !== 'voice-signal') return;
          const pid = sidToPid.get(notice.sender);
          const peer = peers.get(pid);
          if (!pid || peer?.pc?.connectionState === 'connected') return;
          if (peer) fail(peer);
          sendJoin(pid);
        });
    }),
    setIceServers: guarded((list) => {
      if (Array.isArray(list) && list.length) {
        iceServers = list;
        iceAt = Date.now();
      }
      for (const resolve of iceWaiters.splice(0)) resolve();
    }),
    setRoster: guarded(setRoster),
    paint: guarded(paint),
    join: () => {
      pref.set(true);
      return start();
    },
    // Arriving in the room (lc-room.js, once a Free or 3-day pass room's consent is answered).
    arrive: guarded(arrive),
    leave: () => {
      pref.set(false);
      stop();
    },
    // Leaving the page or the room: voice stays on for next time.
    shutdown: guarded(stop),
    setMuted,
    setCamera,
    // For faces.js: whose face to show, and whether they're talking.
    selfId: () => selfId,
    selfSid: () => selfSid,
    face: guarded(faceOf),
    talking: (pid) => speaking.has(pid),
    // For faces.js: what their tile says while chat can't reach them, or null.
    trouble: (pid) => (trouble.has(pid) ? (window.KNCore?.voiceChat?.tileTrouble(troubleName(pid)) ?? null) : null),
    onFaces: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    // For clips.js: everyone else in the room (pid -> { sid, name }), told
    // after every change; and the sound of each voice: ours from the mic
    // (silent while muted), theirs as it plays here.
    roster: () => new Map([...roster].map(([pid, who]) => [pid, { ...who }])),
    onRoster: (fn) => {
      rosterListeners.add(fn);
      return () => rosterListeners.delete(fn);
    },
    nameOf: (pid) => roster.get(pid)?.name ?? null,
    voiceOf: (pid) => {
      if (!pid) return null;
      if (pid === selfId) return status === 'on' && micTrack ? localStream : null;
      if (!presence.get(pid)?.on) return null;
      return peers.get(pid)?.audio?.srcObject || null;
    },
    // Other modules' messages over the same relay, to anyone in the room.
    signal: {
      on: (type, fn) => extraSignals.set(String(type), fn),
      sendTo: (pid, type) => send(roster.get(pid)?.sid, String(type)),
      sendAll: (type) => sendAll(String(type)),
    },
    // For tests and the console.
    debug: () => ({
      status,
      muted,
      mic: !!micTrack,
      cam: camState,
      camNote,
      micNote,
      audioBlocked,
      selfId,
      peers: [...roster].map(([pid, who]) => ({
        id: pid,
        name: who.name,
        state: peers.get(pid)?.pc?.connectionState ?? peers.get(pid)?.state ?? null,
        inVoice: !!presence.get(pid)?.on,
        muted: !!presence.get(pid)?.muted,
        cam: !!presence.get(pid)?.cam,
        face: !!faceOf(pid),
        speaking: speaking.has(pid),
        trouble: trouble.has(pid),
      })),
      relay: rtcConfig().iceServers.some((s) => [].concat(s.urls || []).some((u) => /^turns?:/i.test(String(u)))),
    }),
    // What video chat costs this device right now (slow-device.ts logs it).
    load: () => ({
      status,
      camera: camState,
      cameraFps: camTrack?.getSettings().frameRate,
      peers: peers.size,
      videosIn: [...peers.values()].filter((p) =>
        p.pc?.getReceivers().some((r) => r.track?.kind === 'video' && r.track.readyState === 'live' && !r.track.muted),
      ).length,
    }),
    stats: async () => {
      const out = [];
      for (const [pid, peer] of peers) {
        if (!peer.pc) continue;
        const row = { id: pid, name: roster.get(pid)?.name, state: peer.pc.connectionState };
        row.inBytes = 0;
        row.outBytes = 0;
        // The two halves of the bitrate cap: ours on the sender, theirs in the
        // description they sent us.
        row.sendCap =
          peer.pc
            .getSenders()
            .find((x) => x.track?.kind === 'audio')
            ?.getParameters().encodings?.[0]?.maxBitrate ?? null;
        row.peerCap = Number(peer.pc.remoteDescription?.sdp.match(/maxaveragebitrate=(\d+)/)?.[1]) || null;
        row.videoInBytes = 0;
        row.videoOutBytes = 0;
        (await peer.pc.getStats()).forEach((s) => {
          if (s.kind === 'video') {
            if (s.type === 'inbound-rtp') {
              row.videoInBytes += s.bytesReceived || 0;
              row.videoIn = { w: s.frameWidth, h: s.frameHeight, fps: s.framesPerSecond };
            } else if (s.type === 'outbound-rtp') {
              row.videoOutBytes += s.bytesSent || 0;
              row.videoOut = { w: s.frameWidth, h: s.frameHeight, fps: s.framesPerSecond };
            }
            return;
          }
          if (s.kind !== 'audio') return;
          if (s.type === 'inbound-rtp') {
            row.inBytes += s.bytesReceived || 0;
            row.inLevel = s.audioLevel;
          } else if (s.type === 'outbound-rtp') {
            row.outBytes += s.bytesSent || 0;
          } else if (s.type === 'media-source') {
            row.micLevel = s.audioLevel;
          }
        });
        out.push(row);
      }
      return out;
    },
  };
})();
