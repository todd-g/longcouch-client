// lc-account.js — who's here, for the pages that show your own things: the
// signed-in home (front/home.html), your sessions (web/sessions.html), Plan &
// billing (web/account.html), checkout (web/checkout.html), a room's page
// (web/rooms.html) and sign-in (web/start.html, which loads Clerk itself and
// hands it over with LCAccount.adopt).
//
// Two kinds of "you":
//   - this browser's identity: localStorage 'lc-identity', {id, key}, sent as
//     X-LC-Id / X-LC-Key; made and registered here if missing (the same
//     format the room uses, clips-upload.js)
//   - a Clerk account, when the server hands over <meta name="n65-clerk">
//
// Signed in, the server knows the account by our own cookie, lc_session
// (HttpOnly, 30 days, api/clerk_auth.py), so a page asks for its data at once
// and never waits on Clerk. localStorage 'lc-session' says who that cookie
// names, for drawing the header before anything answers. Clerk (clerk-js and
// @clerk/ui from the instance's Frontend API host, the one host the page's CSP
// allows) loads only when it's needed:
//   - no 'lc-session' here: signed out, or signed in before the cookie
//     existed. Clerk says which; signed in, POST /api/session sets the cookie
//   - the server refuses the cookie (gone, expired): ask Clerk again, once
//   - the cookie is a day old: ask Clerk again in the background, so a
//     sign-out elsewhere lands within a day and the cookie keeps renewing
//   - signing in (mountSignIn) and signing out (the cookie and Clerk both)
// While Clerk is loaded, requests carry its bearer too.
// Signed in, the browser is linked to the account once (POST /api/me/claim),
// so the server answers for every browser the account has claimed.
//
// localStorage 'lc-account' is '1' while this browser is signed in. The front
// page reads it before anything loads (front/home/account-flag.js) to show
// the home instead of the pitch without a flash.
//
//   LCAccount.start()          Promise<LCAccount | null>: null when sign-in is off
//                              or Clerk was needed and didn't load in time
//   LCAccount.clerk()          the loaded Clerk, or null
//   LCAccount.user()           who's signed in, or null: {id, firstName,
//                              username, fullName, email, imageUrl, hasImage}
//   LCAccount.email()          their primary address, or ''
//   LCAccount.api(method, path, body?)  JSON, with identity headers, the
//                              cookie, and the bearer while Clerk is loaded
//   LCAccount.claim()          link this browser to the account (once)
//   LCAccount.mountSignIn(el, opts)  loads Clerk first if it isn't yet
//   LCAccount.signOut()
//   LCAccount.adopt(clerk)     use a Clerk the page loaded itself (/start);
//                              resolves once the cookie is set for its user
//   LCAccount.rename(name)     PATCH /api/me/name: the name they go by; resolves
//                              to the saved name and tells onChange
//   LCAccount.named(name)      the server's word on their name (/api/me/account,
//                              /api/me/billing): keep this browser's copy current,
//                              and tell onChange when it wasn't
//   LCAccount.onChange(fn)     fn(user) when someone signs in or out, or renames
(() => {
  const CLERK_JS = 'npm/@clerk/clerk-js@6/dist/clerk.browser.js';
  const CLERK_UI = 'npm/@clerk/ui@1/dist/ui.browser.js';
  const CLERK_WAIT_MS = 6000;
  const ID_KEY = 'lc-identity';
  const CLAIMED_KEY = 'lc-claimed-v2';
  const ACCOUNT_KEY = 'lc-account';
  const SESSION_KEY = 'lc-session';
  const DROP_KEY = 'lc-session-drop'; // '1': signed out, but the server didn't confirm the cookie went
  const RECHECK_MS = 24 * 60 * 60 * 1000; // ask Clerk again after a day
  const KEY_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, unpadded

  const meta = document.querySelector('meta[name="n65-clerk"]');
  const store = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        if (v) localStorage.setItem(k, v);
        else localStorage.removeItem(k);
      } catch {}
    },
  };

  // ── This browser's identity ─────────────────────────────────────────────

  const b64url = (bytes) =>
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };

  let identity = null;
  const idHeaders = () => (identity ? { 'X-LC-Id': identity.id, 'X-LC-Key': identity.key } : {});

  const register = () =>
    fetch('/api/me/identity', { method: 'POST', headers: idHeaders(), cache: 'no-store' }).catch(() => null);

  const newIdentity = async () => {
    identity = { id: uuid(), key: b64url(crypto.getRandomValues(new Uint8Array(32))) };
    store.set(ID_KEY, JSON.stringify(identity));
    await register();
  };

  let identityReady = null;
  const ensureIdentity = () => {
    identityReady ||= (async () => {
      try {
        const saved = JSON.parse(store.get(ID_KEY) || 'null');
        if (saved?.id && KEY_RE.test(saved?.key || '')) {
          identity = { id: saved.id, key: saved.key };
          return;
        }
      } catch {}
      await newIdentity();
    })();
    return identityReady;
  };

  // ── Who's signed in ─────────────────────────────────────────────────────

  let clerk = null;
  let me = null; // the signed-in user (shape above), or null
  const listeners = new Set();
  const available = Boolean(meta?.content && meta.dataset.frontendApi);

  const snapshot = (u) =>
    u
      ? {
          id: u.id,
          firstName: u.firstName || '',
          username: u.username || '',
          fullName: u.fullName || '',
          email: u.primaryEmailAddress?.emailAddress || '',
          imageUrl: u.imageUrl || '',
          hasImage: Boolean(u.hasImage),
        }
      : null;

  // 'lc-session': {user, at}, `at` when the cookie was last made.
  const savedSession = () => {
    try {
      const s = JSON.parse(store.get(SESSION_KEY) || 'null');
      return typeof s?.user?.id === 'string' && Number.isFinite(s.at) ? s : null;
    } catch {
      return null;
    }
  };

  // Signed out: the home's copy of the last account it drew goes too (front/home/dash.js).
  const HOME_KEY = 'lc-home';
  const forgetLocal = () => {
    store.set(ACCOUNT_KEY, '');
    store.set(SESSION_KEY, '');
    store.set(HOME_KEY, '');
  };

  // Tell the pages when who's here changes (in, out, or someone else).
  const become = (user) => {
    const before = me;
    me = user;
    if (!me) forgetLocal();
    else store.set(ACCOUNT_KEY, '1');
    if (before?.id !== me?.id) for (const fn of listeners) fn(me);
  };

  // ── Our cookie ──────────────────────────────────────────────────────────

  // Trade Clerk's token for the cookie (POST /api/session). Not fatal: while
  // Clerk is loaded, requests carry its bearer anyway.
  const keep = async () => {
    try {
      const token = await clerk?.session?.getToken();
      if (!token || !clerk.user) return false;
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        store.set(SESSION_KEY, '');
        return false;
      }
      const account = await res.json().catch(() => null);
      if (clerk.user.id === account?.user_id && account?.terms_version)
        store.set(`lc-terms:${account.user_id}`, account.terms_version);
      if (leaving) return false; // signed out meanwhile: signOut deletes it again
      store.set(SESSION_KEY, JSON.stringify({ user: snapshot(clerk.user), at: Date.now() }));
      return true;
    } catch {
      return false;
    }
  };

  // DELETE /api/session, tried twice. Until the server confirms it, DROP_KEY
  // stays and every page here tries again first (start), so a signed-out
  // browser never keeps speaking for the account.
  const dropCookie = async () => {
    store.set(DROP_KEY, '1');
    for (let i = 0; i < 2; i++) {
      const res = await fetch('/api/session', { method: 'DELETE', cache: 'no-store' }).catch(() => null);
      if (res?.ok) {
        store.set(DROP_KEY, '');
        return true;
      }
    }
    return false;
  };

  // ── Clerk, when it's needed ─────────────────────────────────────────────

  const loadScript = (file, attrs = {}) =>
    new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://${meta.dataset.frontendApi}/${file}`;
      s.crossOrigin = 'anonymous';
      s.async = true;
      Object.assign(s.dataset, attrs);
      s.onload = resolve;
      s.onerror = () => reject(new Error("Couldn't load sign-in."));
      document.head.appendChild(s);
    });

  const loadClerk = async () => {
    await Promise.all([loadScript(CLERK_UI), loadScript(CLERK_JS, { clerkPublishableKey: meta.content })]);
    const c = window.Clerk;
    await c.load({
      ui: { ClerkUI: window.__internal_ClerkUICtor },
      telemetry: false, // dev instances report to clerk-telemetry.com, which the CSP doesn't allow
      appearance: {
        variables: {
          colorPrimary: '#5aa8ff',
          colorBackground: '#151b25',
          colorText: '#e8ecf1',
          colorTextSecondary: '#8b95a5',
          colorInputBackground: '#0e1218',
          colorInputText: '#e8ecf1',
          colorNeutral: '#e8ecf1',
          fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
          borderRadius: '4px',
        },
      },
    });
    return c;
  };

  // Clerk has the last word on who's signed in: follow it, cookie and all.
  // One cookie per account per page, however many times we're asked.
  let leaving = false; // signing out: Clerk still has the user for a moment
  let kept = { id: null, done: null };
  const follow = async () => {
    if (leaving) return;
    const user = snapshot(clerk.user);
    if (user && user.id !== me?.id) become(user);
    if (user) {
      if (kept.id !== user.id) kept = { id: user.id, done: keep() };
      if (await kept.done) void reportTimeZone();
    } else {
      kept = { id: null, done: null };
      if (me || savedSession()) {
        await dropCookie();
        become(null);
      }
    }
  };

  const adopt = async (c) => {
    if (clerk === c) return follow();
    clerk = c;
    let seen = clerk.user?.id || null;
    clerk.addListener(({ user }) => {
      if ((user?.id || null) === seen) return;
      seen = user?.id || null;
      void follow().then(claim);
    });
    await follow();
  };

  let clerkReady = null;
  // The loaded Clerk, or null if it didn't load in time (tried again next call).
  const needClerk = () => {
    clerkReady ||= (async () => {
      if (!available) return null;
      try {
        const c = await Promise.race([
          loadClerk(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), CLERK_WAIT_MS)),
        ]);
        await adopt(c);
        return c;
      } catch {
        clerkReady = null;
        return null;
      }
    })();
    return clerkReady;
  };

  // The server refused the cookie, or it's old: ask Clerk, once per page.
  let rechecked = null;
  const recheck = () => {
    rechecked ||= needClerk();
    return rechecked;
  };

  const reportTimeZone = async () => {
    try {
      const key = `lc-email-tz:${me.id}`;
      if (Date.now() - Number(store.get(key) || 0) < 86400000) return;
      store.set(key, String(Date.now()));
      await send('POST', '/api/email/time-zone', { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch {}
  };

  let started = null;
  const start = () => {
    started ||= (async () => {
      const ready = ensureIdentity();
      if (store.get(DROP_KEY)) await dropCookie(); // a sign-out the server never confirmed
      if (!available) {
        await ready;
        return null; // sign-in off: this browser's own things only
      }
      const saved = store.get(ACCOUNT_KEY) === '1' ? savedSession() : null;
      if (saved) {
        // The cookie speaks for us; Clerk isn't asked unless the server says no.
        me = saved.user;
        if (Date.now() - saved.at > RECHECK_MS) {
          const later = window.requestIdleCallback || ((fn) => setTimeout(fn, 2000));
          later(() => void recheck());
        }
      } else if (!(await recheck())) {
        await ready;
        return null; // Clerk was needed and didn't load: this browser's own things only
      }
      await ready;
      await claim();
      return window.LCAccount;
    })();
    return started;
  };

  // ── Server ──────────────────────────────────────────────────────────────

  const send = async (method, path, body) => {
    const headers = { ...idHeaders() };
    const token = clerk?.user ? await clerk.session?.getToken().catch(() => null) : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  };

  const api = async (method, path, body) => {
    await ensureIdentity();
    let res = await send(method, path, body);
    // 401: the cookie is gone or expired (ask Clerk, which renews it or says
    // we're signed out), or the server doesn't know this browser yet (never
    // registered, or its database was reset: register; if the key itself is
    // refused, this identity is unusable, so start a new one). Then once more.
    if (res.status === 401) {
      if (me && !clerk) await recheck();
      if (identity) {
        const reg = await register();
        if (reg && reg.status === 401) await newIdentity();
      }
      res = await send(method, path, body);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {}
    if (!res.ok) {
      throw Object.assign(new Error(typeof data?.detail === 'string' ? data.detail : `HTTP ${res.status}`), {
        status: res.status,
      });
    }
    return data;
  };

  // Link this browser to the signed-in account, once per account.
  const claim = async () => {
    if (!me || !identity || store.get(CLAIMED_KEY) === `${me.id}:${identity.id}`) return;
    try {
      await api('POST', '/api/me/claim');
      store.set(CLAIMED_KEY, `${me.id}:${identity.id}`);
    } catch {
      // Not fatal: lists still come back for this browser or the account.
    }
  };

  const sessionHistory = async () => {
    const sessions = [];
    let cursor;
    do {
      const search = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const page = await api('GET', `/api/me/sessions${search}`);
      if (Array.isArray(page?.sessions)) sessions.push(...page.sessions);
      cursor = page?.next;
    } while (cursor);
    return { sessions };
  };

  // Their name changed (here or on another device): the copy the header and
  // the room's name box read ('lc-session', static/lc-enter.js) follows.
  const named = (name) => {
    if (!me || !name || me.firstName === name) return false;
    me = { ...me, firstName: name };
    const saved = savedSession();
    if (saved?.user?.id === me.id) store.set(SESSION_KEY, JSON.stringify({ ...saved, user: me }));
    window.LCEnter?.seedName(name);
    for (const fn of listeners) fn(me);
    return true;
  };

  const rename = async (name) => {
    const saved = await api('PATCH', '/api/me/name', { name });
    window.LCEnter?.seedName(saved.name, true);
    named(saved.name);
    void clerk?.user?.reload().catch(() => {});
    return saved.name;
  };

  window.LCAccount = {
    start,
    clerk: () => clerk,
    user: () => me,
    email: () => me?.email || '',
    api,
    sessionHistory,
    claim,
    adopt,
    rename,
    named,
    mountSignIn: async (el, opts) => (await needClerk())?.mountSignIn(el, opts),
    signOut: async () => {
      leaving = true;
      const renewing = kept.done;
      forgetLocal();
      me = null;
      kept = { id: null, done: null };
      // Your rooms' host passes (static/lc-enter.js): a shared computer
      // mustn't keep walking the next person in as you.
      window.LCEnter?.forget();
      try {
        // A renewal still on its way would set the cookie again after the DELETE.
        await renewing?.catch(() => false);
        await dropCookie();
        // Clerk's own session too, or the next page would sign you back in.
        await (clerk || (await needClerk()))?.signOut();
      } finally {
        leaving = false;
      }
    },
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
