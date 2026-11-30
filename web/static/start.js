// Sign in (/start): Clerk's sign-in and the Terms, then straight into your
// room (docs/rooms-spec.md). There's no game step: the lobby handles the game.
//
// Clerk's sign-in card without its header: the social buttons (the Clerk
// instance decides which show: Google, for now), then email (a code, or a
// password once one is set), under the clickwrap line. After sign-in the page records the Terms once with POST
// /api/me/terms (Clerk bearer). Someone already signed in who hasn't
// accepted them (say, from home) sees the same line and a Continue button
// instead.
//
// Then: POST /api/rooms/enter (or /api/rooms/{id}/enter for ?room=<id>)
// makes your room the first time and hands over its host pass, which
// static/lc-enter.js keeps, and the browser goes to the lobby (play_url).
// ?next=home goes back to the front page (the signed-in home, where your
// rooms are) instead, ?next=sessions to /sessions and ?next=clips to /clips.
//
// ?couchbot=<level>&couchbot_game=<game> (from /couchbot/<level>, the front
// page's Play CouchBot) is a CouchBot challenge. Clerk's sign-in comes back to
// this same URL, so it lasts through signing in. The page says who's waiting,
// and play_url gets the same two (KNCouchBots.withChallenge, from
// static/dist/couchbots.js), so the lobby opens with the CouchBot seated.
//
// Clerk loads as in static/lc-account.js: clerk-js and @clerk/ui from
// the instance's Frontend API host, which the server hands over in
// <meta name="n65-clerk"> and is the one host this page's CSP allows. This
// page always loads it, then hands it to LCAccount.adopt, which sets our
// sign-in cookie (POST /api/session) so the next pages don't wait on Clerk.
// Sign out is LCAccount.signOut: the cookie and Clerk's session.
(() => {
  const CLERK_JS = 'npm/@clerk/clerk-js@6/dist/clerk.browser.js';
  const CLERK_UI = 'npm/@clerk/ui@1/dist/ui.browser.js';
  const TERMS_VERSION = '2026-11-29'; // web/terms.html's draft date
  const VIEWS = ['loading', 'unset', 'signin', 'going'];
  const SAW_CLICKWRAP = 'lc-start-clickwrap'; // sessionStorage: signed in from under the line
  const termsKey = (userId) => `lc-terms:${userId}`; // localStorage: accepted here (Clerk's copy lags)

  const $ = (id) => document.getElementById(id);
  const meta = document.querySelector('meta[name="n65-clerk"]');
  const query = new URLSearchParams(location.search);
  // Where to once signed in: home (the front page's Sign in; "rooms" is its
  // old name), Clips & sessions, or your room.
  const next = { home: '/', rooms: '/', sessions: '/sessions', clips: '/clips' }[query.get('next')] || null;
  // One of your rooms in particular (home's Open, when the Terms weren't on record yet).
  const roomId = /^rm[a-z0-9]{8}$/.test(query.get('room') || '') ? query.get('room') : '';
  // A CouchBot to find waiting in the room (null without one, or when ?next= goes elsewhere).
  const CB = window.KNCouchBots;
  const challenge = (!next && CB?.readChallenge(query)) || null;
  const ACCOUNT_KEY = 'lc-account'; // localStorage: '1' while this browser is signed in (the front page reads it)
  let clerk = null;
  let signInMounted = false;

  const store = (area) => ({
    get: (k) => {
      try {
        return window[area].getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        window[area].setItem(k, v);
      } catch {}
    },
  });
  const local = store('localStorage');
  const session = store('sessionStorage');

  const show = (view) => {
    for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
    $('who-line').hidden = !(clerk?.user && view === 'going');
  };
  const note = (el, text, tone = '') => {
    el.textContent = text;
    el.dataset.tone = tone;
  };

  // ── Server ──────────────────────────────────────────────────────────────

  class ApiError extends Error {
    constructor(message, status, data) {
      super(message);
      this.status = status;
      this.data = data;
    }
  }

  const api = async (method, path, body) => {
    const token = await clerk.session?.getToken();
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: { Authorization: `Bearer ${token || ''}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new ApiError("Couldn't reach Long Couch. Check your connection and try again.", 0, null);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {}
    if (!res.ok) {
      const detail = typeof data?.detail === 'string' ? data.detail : null;
      throw new ApiError(detail || 'Something went wrong. Try again.', res.status, data);
    }
    return data;
  };

  // ── Step A: sign in + terms ─────────────────────────────────────────────

  const termsAccepted = () =>
    Boolean(clerk.user?.publicMetadata?.terms_accepted_at) || local.get(termsKey(clerk.user.id)) === TERMS_VERSION;

  const acceptTerms = async () => {
    await api('POST', '/api/me/terms', { version: TERMS_VERSION });
    local.set(termsKey(clerk.user.id), TERMS_VERSION);
  };

  // Clerk's card without its title, set into our card. The email form signs
  // in or signs up from the same field, so its own "Sign up" link stays off.
  const SIGNIN_LOOK = {
    layout: { socialButtonsVariant: 'blockButton', socialButtonsPlacement: 'top' },
    elements: {
      // Room above the buttons, and nothing clipped: Clerk's "Last used" pill
      // sits on the top edge of the button it marks.
      cardBox: { boxShadow: 'none', border: '0', width: '100%', maxWidth: 'none', overflow: 'visible' },
      card: { boxShadow: 'none', border: '0', background: 'transparent', padding: '12px 0 0', gap: '0' },
      header: { display: 'none' },
      dividerRow: { margin: '16px 0' },
      footer: { background: 'transparent', marginTop: '12px' },
      footerAction: { display: 'none' },
      socialButtons: { gap: '10px' },
      socialButtonsBlockButton: {
        minHeight: '44px',
        background: '#0e1218',
        border: '1px solid #242c39',
        boxShadow: 'none',
        '&:hover': { background: '#18202c', borderColor: '#8b95a5' },
      },
      socialButtonsBlockButtonText: { fontSize: '15px', fontWeight: '500', color: '#e8ecf1' },
    },
  };

  const showSignIn = () => {
    $('signed-in').hidden = true;
    $('signin').hidden = false;
    session.set(SAW_CLICKWRAP, '1');
    titleSignIn();
    show('signin');
    if (!signInMounted) {
      signInMounted = true;
      const back = location.pathname + location.search;
      clerk.mountSignIn($('signin'), {
        withSignUp: true,
        forceRedirectUrl: back,
        signUpForceRedirectUrl: back,
        appearance: SIGNIN_LOOK,
      });
    }
  };

  // Every Sign in link carries ?next=; Start playing doesn't. Same box
  // either way (it signs you in or makes the account), so only the words
  // change, to match the button that brought you here. A CouchBot challenge
  // says who's waiting, with a way back to the front page to pick another.
  const titleSignIn = () => {
    if (challenge) {
      showChallenge();
    } else if (next) {
      $('signin-title').textContent = 'Sign in';
      $('signin-lede').textContent = 'New here? Signing in makes you a free account.';
      $('returning').hidden = true;
    }
    document.title = `${next || challenge ? 'Sign in' : 'Create an account'} · Long Couch`;
  };

  const showChallenge = () => {
    const { level, game } = challenge;
    const all = level === 'all';
    const games = CB.challengeGames(challenge);
    // The chip: who's waiting, with the CouchBot's face (or the three
    // levels), and Change, back to the front page's CouchBots to pick another.
    const chip = $('signin-challenge');
    const change = document.createElement('a');
    change.href = '/#couchbots';
    change.textContent = 'Change';
    const mark = (lv) => CB.label(lv);
    chip.innerHTML = all
      ? `<span class="cb-chip-words">Three CouchBots: ${mark('medium')}, ${mark('hard')} and ${mark('unfair')}</span>`
      : `<span class="cb-chip-face">${CB.face(level)}</span><span class="cb-chip-words">CouchBot · ${mark(level)}</span>`;
    chip.append(change);
    chip.hidden = false;
    // "CouchBot · Hard" and "GoldenEye 007" never break across lines.
    const keep = (words) => words.replace(/ (·|007|64)/g, '\u00a0$1').replace(/· /g, '·\u00a0');
    $('signin-title').textContent = keep(
      `Sign in to take on ${CB.challengeName(challenge)}${game ? ` in ${games}` : ''}`,
    );
    $('signin-lede').textContent = keep(
      `It's free. You get a room of your own, and ${all ? 'the CouchBots' : 'the CouchBot'} will be waiting in it.` +
        ` Next you'll load your copy of ${games}.`,
    );
  };

  // Signed in, terms not on record: the line and a Continue button.
  const showContinue = (message = '') => {
    $('signin').hidden = true;
    $('signed-in').hidden = false;
    $('signed-as').textContent = clerk.user.primaryEmailAddress?.emailAddress || 'your account';
    $('who').textContent = clerk.user.primaryEmailAddress?.emailAddress || 'Signed in';
    note($('signin-note'), message, message ? 'bad' : '');
    titleSignIn();
    show('signin');
  };

  $('terms-continue').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    note($('signin-note'), '');
    try {
      await acceptTerms();
      await goIn();
    } catch (err) {
      note($('signin-note'), err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  const signOut = async () => {
    session.set(SAW_CLICKWRAP, '');
    await window.LCAccount.signOut(); // the cookie, Clerk's session, the host passes
    route();
  };
  $('sign-out').addEventListener('click', signOut);
  $('not-me').addEventListener('click', signOut);

  // ── Then: your room ─────────────────────────────────────────────────────

  // The room calls you by the name in 'kaillera-name' (play.js), and nothing
  // before the room asks a host for one: use the account's first name, so a
  // host never walks in as "Player" (home's way in too). A name they set
  // themselves stays.
  const rememberName = () => window.LCEnter.seedName(clerk?.user);

  // Straight into your room's lobby. The server wants the Terms on record;
  // if this account's didn't make it (a failed first try), record them and
  // go again, once.
  // A new account's first room gets the short tour (web/src/lobby-tour.ts reads this).
  const TOUR_KEY = 'lc-tour:first-room';
  const markNewAccount = () => {
    const made = clerk?.user?.createdAt;
    const age = made ? Date.now() - new Date(made).getTime() : Infinity;
    if (age >= 0 && age < 60 * 60 * 1000 && local.get(TOUR_KEY) !== 'done') local.set(TOUR_KEY, 'pending');
  };

  let going = false;
  const goIn = async () => {
    rememberName();
    markNewAccount();
    if (next) {
      location.replace(next);
      return;
    }
    if (going) return;
    going = true;
    $('who').textContent = clerk.user.primaryEmailAddress?.emailAddress || 'Signed in';
    $('going-retry').hidden = true;
    note($('going-note'), 'Opening your room…');
    show('going');
    const enter = () => window.LCEnter.enter(api, roomId ? { id: roomId } : null);
    try {
      let room;
      try {
        room = await enter();
      } catch (err) {
        const termsAsked = err.status === 403 && (err.data?.code === 'terms' || /terms/i.test(err.message));
        if (!termsAsked) throw err;
        await acceptTerms();
        room = await enter();
      }
      // replace: Back from the lobby goes where they came from, not here.
      location.replace(challenge ? CB.withChallenge(room.play_url, challenge) : room.play_url);
    } catch (err) {
      going = false;
      note($('going-note'), err.message || "Couldn't open your room. Try again.", 'bad');
      $('going-retry').hidden = false;
    }
  };
  $('going-retry').addEventListener('click', goIn);

  // ── Routing ─────────────────────────────────────────────────────────────

  let routing = 0;
  const route = async () => {
    const me = ++routing;
    local.set(ACCOUNT_KEY, clerk.user ? '1' : '');
    if (!clerk.user) return showSignIn();
    // Our cookie, before this page sends them on (once per account; not fatal).
    await window.LCAccount.adopt(clerk);
    if (me !== routing) return;
    if (termsAccepted()) return goIn();
    if (session.get(SAW_CLICKWRAP) === '1') {
      // Signed in just now, from under the clickwrap line: that was the yes.
      show('loading');
      try {
        await acceptTerms();
        if (me === routing) await goIn();
      } catch (err) {
        if (me === routing) showContinue(err.message);
      }
      return;
    }
    showContinue();
  };

  const loadScript = (file, attrs = {}) =>
    new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://${meta.dataset.frontendApi}/${file}`;
      s.crossOrigin = 'anonymous';
      s.async = true;
      Object.assign(s.dataset, attrs);
      s.onload = resolve;
      s.onerror = () => reject(new Error("Couldn't load sign-in. Check your connection and reload."));
      document.head.appendChild(s);
    });

  const start = async () => {
    if (!meta?.content || !meta.dataset.frontendApi) return show('unset');
    try {
      await Promise.all([loadScript(CLERK_UI), loadScript(CLERK_JS, { clerkPublishableKey: meta.content })]);
      clerk = window.Clerk;
      await clerk.load({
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
    } catch (err) {
      note($('unset-note'), err?.message || "Couldn't load sign-in.");
      return show('unset');
    }
    // LCAccount follows Clerk: signed in, our cookie is set; signed out, one
    // left from before goes.
    await window.LCAccount.adopt(clerk);
    let signedIn = Boolean(clerk.user);
    clerk.addListener(({ user }) => {
      if (Boolean(user) !== signedIn) {
        signedIn = Boolean(user);
        route();
      }
    });
    route();
  };

  start();
})();
