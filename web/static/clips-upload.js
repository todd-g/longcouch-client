/**
 * clips-upload.js — keeps a saved clip privately for whoever saved it.
 *
 * Every saved clip (clips.js) is downloaded on the spot and also handed here,
 * which uploads it in the background and attaches it to the room's session
 * (docs/clips-v2-spec.md). A clip belongs to this browser's identity: a
 * random id and key kept in localStorage `lc-identity`, sent as X-LC-Id /
 * X-LC-Key. Nobody else in the room is told and nothing is published.
 *
 * Uploading never competes with the game for the main thread: the work is a
 * handful of fetches with Blob bodies (the network stack streams them), at
 * low priority, started when the page is idle, one clip at a time. A clip
 * waits in IndexedDB until its upload is done, so a failed or interrupted
 * upload is retried later (backing off), on reconnect, and on the next visit.
 *
 * Server: POST /api/me/identity, POST /api/sessions/{id}/presence,
 * POST /api/clips → PUT video + thumbnail to the URLs it returns →
 * POST /api/clips/{id}/done, GET /api/me/sessions/{id} for the private link.
 *
 * create(deps) builds one with injected fetch/storage/queue for tests; the
 * page uses window.KNClipUpload (the default instance).
 */
(function (root) {
  'use strict';

  const IDENTITY_KEY = 'lc-identity';
  const DB_NAME = 'lc-clips';
  const STORE = 'uploads';
  const BACKOFF_MS = [5e3, 30e3, 120e3, 600e3, 1800e3];
  const PRESENCE_RETRY_MS = [500, 1000, 2000];
  const MAX_ATTEMPTS = 25;
  const MAX_AGE_MS = 14 * 864e5; // a clip still not uploaded after two weeks is given up on
  const MAX_QUEUED = 20; // oldest go first past this (each is also in Downloads)
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const KEY_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, unpadded

  // A refusal that retrying won't change (not paid, not in that session,
  // disabled, too big, bad request).
  const FINAL = new Set([400, 401, 403, 409, 410, 413, 422]);

  class Refused extends Error {
    constructor(status, detail) {
      super(detail || `refused (${status})`);
      this.status = status;
    }
  }

  const b64url = (bytes) => {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  const uuid4 = (crypto) => {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };

  // ── Where clips wait for their upload ──────────────────────────────────

  const memoryQueue = () => {
    const items = new Map();
    return {
      put: async (item) => void items.set(item.id, { ...item }),
      remove: async (id) => void items.delete(id),
      all: async () => [...items.values()].map((x) => ({ ...x })),
    };
  };

  // IndexedDB, falling back to memory (private windows, blocked storage).
  const idbQueue = (idb) => {
    const fallback = memoryQueue();
    let open = null;
    const db = () => {
      open ||= new Promise((resolve) => {
        try {
          const req = idb.open(DB_NAME, 1);
          req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
      return open;
    };
    const run = async (mode, fn, fallbackFn) => {
      const d = await db();
      if (!d) return fallbackFn();
      return new Promise((resolve) => {
        try {
          const tx = d.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req?.result);
          tx.onerror = tx.onabort = () => resolve(fallbackFn());
        } catch (_) {
          resolve(fallbackFn());
        }
      });
    };
    const FELL_BACK = Symbol('fell back');
    // A clip lives in one place: IndexedDB when it takes the write, memory
    // when it doesn't (quota, blocked). A delete clears both.
    return {
      put: async (item) => {
        const got = await run(
          'readwrite',
          (s) => s.put(item),
          async () => {
            await fallback.put(item);
            return FELL_BACK;
          },
        );
        if (got !== FELL_BACK) await fallback.remove(item.id);
      },
      remove: async (id) => {
        await fallback.remove(id);
        await run(
          'readwrite',
          (s) => s.delete(id),
          () => {},
        );
      },
      all: async () => {
        const stored = await run(
          'readonly',
          (s) => s.getAll(),
          () => [],
        );
        const byId = new Map((stored || []).map((x) => [x.id, x]));
        for (const x of await fallback.all()) byId.set(x.id, x); // memory holds the newer copy
        return [...byId.values()];
      },
    };
  };

  // ── One uploader ───────────────────────────────────────────────────────

  const create = (deps = {}) => {
    const fetchFn = deps.fetch || ((...args) => root.fetch(...args));
    const crypto = deps.crypto || root.crypto;
    // KNState (play page) when present; plain localStorage elsewhere (/rooms,
    // /sessions), so every page sees the same lc-identity.
    const direct = {
      get: (k) => {
        try {
          return root.localStorage?.getItem(k) ?? null;
        } catch (_) {
          return null;
        }
      },
      set: (k, v) => {
        try {
          root.localStorage?.setItem(k, v);
        } catch (_) {}
      },
    };
    const storage = deps.storage || {
      get: (k) => (root.KNState?.safeGet ? (root.KNState.safeGet('localStorage', k) ?? null) : direct.get(k)),
      set: (k, v) => (root.KNState?.safeSet ? root.KNState.safeSet('localStorage', k, v) : direct.set(k, v)),
    };
    const queue = deps.queue || (root.indexedDB ? idbQueue(root.indexedDB) : memoryQueue());
    const now = deps.now || (() => Date.now());
    const origin = deps.origin || root.location?.origin || 'http://localhost';
    const later = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    const cancel = deps.clearTimeout || ((t) => clearTimeout(t));
    const idle =
      deps.idle ||
      ((fn) =>
        typeof root.requestIdleCallback === 'function'
          ? root.requestIdleCallback(fn, { timeout: 3000 })
          : later(fn, 50));
    const roomGrant = deps.roomGrant || (() => root.KNGetClipPresence?.());
    const log = deps.log || ((...a) => root.console?.log?.('[clip-upload]', ...a));
    // Hold uploads while a game is running: a 10-15 MB upload on a home
    // connection can add lag to rollback netplay. The play page sets
    // KNClipUploadBusy (true mid-game); uploads go in the lobby, on pause,
    // after leaving, or on any later page (sessions, phone) that loads this.
    const busy = deps.busy || (() => !!root.KNClipUploadBusy?.());
    const BUSY_POLL_MS = 5000;

    let me = null;
    let registered = null; // Promise<boolean> while/after registering this page
    const present = new Set(); // sessions this page said it's in
    const savedHere = new Set(); // clips saved on this page (only these can take this room's session)
    const links = new Map(); // session id -> private link
    const listeners = new Set();
    let running = false;
    let again = false;
    let timer = null;
    let timerAt = Infinity;

    const identity = () => {
      if (me) return me;
      try {
        const saved = JSON.parse(storage.get(IDENTITY_KEY) || 'null');
        if (saved && UUID_RE.test(saved.id) && KEY_RE.test(saved.key)) me = { id: saved.id, key: saved.key };
      } catch (_) {}
      if (!me) {
        me = { id: uuid4(crypto), key: b64url(crypto.getRandomValues(new Uint8Array(32))) };
        storage.set(IDENTITY_KEY, JSON.stringify(me));
      }
      return me;
    };

    const sameOrigin = (url) => {
      try {
        return new URL(url, origin).origin === origin;
      } catch (_) {
        return false;
      }
    };

    // Identity headers go to our own server only, never to the storage URLs.
    const call = (url, { method = 'GET', json, body, type } = {}) => {
      const headers = {};
      if (sameOrigin(url)) {
        const { id, key } = identity();
        headers['X-LC-Id'] = id;
        headers['X-LC-Key'] = key;
      }
      if (json !== undefined) headers['Content-Type'] = 'application/json';
      else if (type) headers['Content-Type'] = type;
      return fetchFn(url, {
        method,
        headers,
        body: json !== undefined ? JSON.stringify(json) : body,
        credentials: 'same-origin',
        priority: 'low',
        cache: 'no-store',
      });
    };

    const detail = async (res) => {
      try {
        return (await res.json())?.detail || '';
      } catch (_) {
        return '';
      }
    };

    // Throws Refused for a final no; any other failure is worth retrying.
    const check = async (res, what) => {
      if (res.ok) return res;
      const why = await detail(res);
      if (FINAL.has(res.status)) throw new Refused(res.status, why || `${what}: ${res.status}`);
      throw new Error(`${what}: ${res.status}${why ? ` ${why}` : ''}`);
    };

    // Register (or touch) this browser's identity, once per page.
    const ensureIdentity = () => {
      registered ||= call('/api/me/identity', { method: 'POST', json: {} })
        .then((res) => res.ok)
        .catch(() => false)
        .then((ok) => {
          if (!ok) registered = null; // try again next time
          return ok;
        });
      return registered;
    };

    // This browser is in that session (the play page: on joining, and when a game starts).
    // This browser is in that session. The proof is the room's upload token,
    // which the server hands each socket that joined the room ('upload-token').
    // The session is written as its game starts, so a 404 (or a hiccup) right
    // then is retried briefly.
    const presence = async (sessionId, { roomId, token, name, slot } = {}) => {
      if (sessionId && present.has(sessionId)) return true;
      // The Convex page sends its current room grant only to this endpoint.
      // The offline queue continues to store only the legacy scoped token.
      const grant = roomGrant();
      if (!sessionId || !roomId || (!token && !grant) || !(await ensureIdentity())) return false;
      for (let i = 0; ; i++) {
        let status = 0;
        try {
          const res = await call(`/api/sessions/${encodeURIComponent(sessionId)}/presence`, {
            method: 'POST',
            json: {
              room_id: roomId,
              token,
              ...(grant ? { grant } : {}),
              player_name: name ?? null,
              slot: Number.isInteger(slot) ? slot : null,
              // Signed in right now (lc-account.js): the seat counts for the account.
              signed_in: storage.get('lc-account') === '1',
            },
          });
          status = res.status;
          if (res.ok) {
            present.add(sessionId);
            return true;
          }
        } catch (_) {}
        if ((FINAL.has(status) && status !== 409) || i >= PRESENCE_RETRY_MS.length) return false;
        await new Promise((resolve) => later(resolve, PRESENCE_RETRY_MS[i]));
      }
    };

    const emit = (event) => {
      for (const fn of listeners) {
        try {
          fn(event);
        } catch (_) {}
      }
    };

    const upload = async (item) => {
      if (!(await ensureIdentity())) throw new Error('identity: server not reachable');
      // The server takes clips only from players it knows were in the session:
      // say so first (once; a later visit no longer has the room's token).
      if (!item.present) {
        // The room's token names this browser's current stay in the room
        // (signaling.upload_token_for): after a reload it's newer than the
        // one saved with the clip, which the server no longer takes.
        const live = root.KNState?.room === item.roomId ? root.KNState?.uploadToken : null;
        const said = await presence(item.sessionId, {
          roomId: item.roomId,
          token: live || item.token,
          name: item.name,
          slot: item.slot,
        });
        if (!said) throw new Error('presence: not recorded yet');
        item.present = true;
        await queue.put(item);
      }
      // An earlier try got as far as a clip row: its upload URLs have likely
      // expired, so start over (and tidy up the half-made one).
      if (item.clipId) {
        await call(`/api/clips/${encodeURIComponent(item.clipId)}`, { method: 'DELETE' }).catch(() => {});
        item.clipId = null;
        await queue.put(item);
      }
      const made = await check(
        await call('/api/clips', {
          method: 'POST',
          json: {
            session_id: item.sessionId,
            duration_ms: item.durationMs,
            bytes: item.video.size,
            thumb_bytes: item.thumb?.size ?? 0,
            recorded_at: item.recordedAt,
          },
        }),
        'create',
      );
      const { clip_id: clipId, video_upload_url: videoUrl, thumb_upload_url: thumbUrl } = await made.json();
      if (!clipId || !videoUrl) throw new Error('create: unexpected answer');
      item.clipId = clipId;
      await queue.put(item);
      await check(await call(videoUrl, { method: 'PUT', body: item.video, type: 'video/mp4' }), 'video');
      if (item.thumb && thumbUrl) {
        await check(await call(thumbUrl, { method: 'PUT', body: item.thumb, type: 'image/jpeg' }), 'thumbnail');
      }
      await check(await call(`/api/clips/${encodeURIComponent(clipId)}/done`, { method: 'POST', json: {} }), 'done');
      return clipId;
    };

    // One timer, for whichever clip is due first.
    const schedule = (ms) => {
      const at = now() + ms;
      if (timer !== null && timerAt <= at) return;
      if (timer !== null) cancel(timer);
      timerAt = at;
      timer = later(() => {
        timer = null;
        timerAt = Infinity;
        kick();
      }, ms);
    };

    // Work through the queue, oldest first, one clip at a time.
    const drain = async () => {
      let items = (await queue.all()).sort((a, b) => a.createdAt - b.createdAt);
      // Too many waiting, or too old: let the oldest go (each one is in Downloads).
      while (items.length > MAX_QUEUED) await queue.remove(items.shift().id);
      let wait = null;
      for (const item of items) {
        if (now() - item.createdAt > MAX_AGE_MS || item.attempts >= MAX_ATTEMPTS) {
          await queue.remove(item.id);
          emit({ type: 'dropped', id: item.id });
          continue;
        }
        if (!item.sessionId) continue; // waiting for the room to say which session
        if (item.retryAt && item.retryAt > now()) {
          wait = Math.min(wait ?? Infinity, item.retryAt - now());
          continue;
        }
        try {
          const clipId = await upload(item);
          await queue.remove(item.id);
          log('uploaded', clipId);
          emit({ type: 'uploaded', id: item.id, clipId, sessionId: item.sessionId });
        } catch (e) {
          if (e instanceof Refused) {
            await queue.remove(item.id);
            log('refused:', e.message);
            emit({ type: 'refused', id: item.id, status: e.status, detail: e.message });
            continue;
          }
          item.attempts = (item.attempts || 0) + 1;
          const delay = BACKOFF_MS[Math.min(item.attempts - 1, BACKOFF_MS.length - 1)];
          item.retryAt = now() + delay;
          await queue.put(item);
          log(`failed (${item.attempts}), again in ${Math.round(delay / 1000)} s:`, e?.message || e);
          emit({ type: 'retry', id: item.id, attempts: item.attempts, error: e?.message || String(e) });
          wait = Math.min(wait ?? Infinity, delay);
        }
      }
      if (wait !== null) schedule(Math.max(1000, wait));
    };

    const kick = () => {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        do {
          again = false;
          await new Promise((resolve) => idle(resolve));
          while (busy()) await new Promise((resolve) => later(resolve, BUSY_POLL_MS));
          try {
            await drain();
          } catch (e) {
            log('queue:', e?.message || e);
          }
        } while (again);
        running = false;
      })();
      return running;
    };

    // A saved clip: keep it until it's uploaded, and start on it.
    const save = async ({
      video,
      thumb = null,
      sessionId = null,
      durationMs,
      recordedAt,
      name = null,
      slot = null,
      roomId = null,
      token = null,
    }) => {
      const item = {
        id: uuid4(crypto),
        sessionId,
        roomId,
        token,
        present: !!sessionId && present.has(sessionId),
        video,
        thumb,
        durationMs: Math.round(durationMs || 0),
        recordedAt: recordedAt || new Date(now()).toISOString(),
        name,
        slot,
        createdAt: now(),
        attempts: 0,
        retryAt: 0,
        clipId: null,
      };
      savedHere.add(item.id);
      await queue.put(item);
      kick();
      return item.id;
    };

    // Clips saved before the room said which session it is.
    const assignSession = async (sessionId) => {
      if (!sessionId) return;
      let changed = false;
      for (const item of await queue.all()) {
        if (item.sessionId || !savedHere.has(item.id)) continue;
        item.sessionId = sessionId;
        await queue.put(item);
        changed = true;
      }
      if (changed) kick();
    };

    // The private link to this browser's clips from that session (for the QR code).
    const sessionLink = async (sessionId) => {
      if (!sessionId) return null;
      if (links.has(sessionId)) return links.get(sessionId);
      if (!(await ensureIdentity())) return null;
      try {
        const res = await call(`/api/me/sessions/${encodeURIComponent(sessionId)}`);
        if (!res.ok) return null;
        const link = (await res.json())?.link;
        if (typeof link !== 'string' || !link) return null;
        const url = new URL(link, origin).href;
        links.set(sessionId, url);
        return url;
      } catch (_) {
        return null;
      }
    };

    // Clips still waiting to upload: all of them, or one session's.
    const pending = async (sessionId) =>
      (await queue.all()).filter((x) => !sessionId || x.sessionId === sessionId).length;

    // The room as the play page sees it ({clips, session_id, ...}); null if it can't be read.
    const roomInfo = async (code) => {
      try {
        const res = await fetchFn(`/room/${encodeURIComponent(code)}`, { cache: 'no-store', priority: 'low' });
        return res.ok ? await res.json() : null;
      } catch (_) {
        return null;
      }
    };

    return {
      identity,
      ensureIdentity,
      presence,
      save,
      assignSession,
      sessionLink,
      roomInfo,
      retry: () => kick(),
      pending,
      onChange: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  };

  root.KNClipUploadCreate = create;
  if (root.document) {
    const uploader = create();
    root.KNClipUpload = uploader;
    // Anything left from an earlier visit, and again whenever the network comes back.
    root.addEventListener?.('online', () => uploader.retry());
    const start = () => root.setTimeout(() => uploader.retry(), 4000);
    if (root.document.readyState === 'complete') start();
    else root.addEventListener?.('load', start, { once: true });
  }
})(typeof window !== 'undefined' ? window : globalThis);
