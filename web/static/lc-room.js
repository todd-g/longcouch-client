/**
 * lc-room.js — the room's plan, out loud: the free clock, the knock, filling
 * the couch, a game switch, and the end of the night (docs/onboarding-spec.md).
 *
 * Reads the plan from lc-plan.js. play.js feeds it:
 *   LCRoom.attach(socket)                   once the socket exists (knock, knock-declined, not-set-up)
 *   LCRoom.waiting(info, { nudge })         the join answered {waiting: true}: this page waits outside
 *   LCRoom.admitted()                       ...and room-joined let it in
 *   LCRoom.switched({ game, hasCopy })      a guest sees the host switch games
 *   LCRoom.endOfNight({ exitUrl, homeUrl, signedIn })  leaving: true if it took over (the end
 *                                           screen); exitUrl the room's door, homeUrl the front page
 *   LCRoom.saveSeat()                       a game just ended: true if it asked them to sign in
 *
 * What it shows:
 *   - a clock pill in the bar of a free room: "Todd · Sam  38 min left",
 *     counted here between the server's updates
 *   - at 10 minutes, the host's "Keep playing" toast and the guests' note
 *   - at 0 (clock-ended), "Time's up for this free room."
 *   - a knock (host only): a small banner over a game, the full card in the lobby
 *   - when the room is filled: who filled it and what that brings
 *   - on arrival, "Your mic is on" with a Mute (video chat joins by itself,
 *     voice.js; a Free or 3-day pass room's consent is answered here first)
 *   - "Todd switched to <game>.", with a way back to the gate without a copy
 *   - after a game, leaving shows the session page, or "Good game."
 *   - "Save your seat": signing in, offered to a player who isn't, after a
 *     game (at most weekly) and on "Good game."
 *
 * Only the host ever sees a price. No native dialogs; nothing here takes
 * focus from the game while it runs.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const plan = () => window.LCPlan;
  const kn = () => window.KNState || {};
  const isHost = () => !!kn().isLocalHost;
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const setText = (el, text) => {
    if (el && el.textContent !== text) el.textContent = text;
  };
  const h = (tag, attrs = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null) el.append(c);
    return el;
  };

  let socket = null;

  // ── The room as people see it ──────────────────────────────────────────

  const playing = () => !!$('overlay')?.classList.contains('hidden') && !$('toolbar')?.classList.contains('hidden');
  const players = () =>
    Object.values(plan()?.room().players || {})
      .filter((p) => Number.isInteger(p?.slot))
      .sort((a, b) => a.slot - b.slot);
  // Nobody else in the room: the free clock never stops a game then (solo, or
  // against CouchBots, who aren't people).
  const alone = () => {
    const room = plan()?.room();
    return Object.keys(room?.players || {}).length + Object.keys(room?.spectators || {}).length === 1;
  };
  const hostName = () => {
    const room = plan()?.room();
    if (!room) return null;
    if (room.hostName) return room.hostName;
    const everyone = [...Object.values(room.players || {}), ...Object.values(room.spectators || {})];
    return everyone.find((p) => p?.socketId && p.socketId === room.owner)?.playerName || null;
  };
  const host = () => hostName() || 'The host';
  const listNames = (names) =>
    names.length <= 1 ? names[0] || '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

  // The room's own front door: a Clubhouse room's /<slug> once the server
  // has said (room_sign, lc-plan.js), else the address it was opened from
  // (its door page or home remembered it as 'lc-room:<id>'), else its
  // /r/<code> link; / for the friends' open room.
  const gateUrl = () => {
    const params = new URLSearchParams(location.search);
    const room = kn().room || params.get('room') || '';
    if (room === 'crew') return '/';
    if (!/^rm[a-z0-9]{8}$/.test(room)) return null;
    const said = window.LCPlan?.roomSign?.();
    if (said !== undefined) return said?.link || `/r/${room.slice(2, 6)}-${room.slice(6)}`;
    try {
      const path = JSON.parse(localStorage.getItem(`lc-room:${room}`) || 'null')?.path;
      if (typeof path === 'string' && /^\/[a-z0-9/-]+$/.test(path)) return path;
    } catch {}
    return `/r/${room.slice(2, 6)}-${room.slice(6)}`;
  };

  const timeOf = (ms) => {
    const d = new Date(ms);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
    const today = new Date();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    if (d.toDateString() === today.toDateString()) return time;
    if (d.toDateString() === tomorrow.toDateString()) return `${time} tomorrow`;
    // Passes add up: past the coming week, a weekday alone could be either one.
    const far = d.getTime() - Date.now() > 6 * 24 * 60 * 60 * 1000;
    const day = far ? { weekday: 'long', month: 'short', day: 'numeric' } : { weekday: 'long' };
    return `${time} ${d.toLocaleDateString([], day)}`;
  };

  // The checkout seam (lc-checkout.js on the front door: start() resolves to
  // {opened, url}); without it, its page in a new tab. A blocked tab leaves
  // a link to open it by hand. Resolves to true when a tab opened.
  const checkout = async (which) => {
    const room = kn().room || '';
    let url = `/checkout?plan=${encodeURIComponent(which)}&room=${encodeURIComponent(room)}`;
    let opened = false;
    try {
      if (typeof window.LCCheckout?.start === 'function') {
        const res = await window.LCCheckout.start(which, { room_id: room });
        opened = res?.opened !== false;
        if (res?.url) url = res.url;
      } else {
        // Without noopener: a blocked tab comes back null, an open one doesn't.
        const tab = window.open(url, '_blank');
        if (tab) {
          tab.opener = null;
          opened = true;
        }
      }
    } catch (e) {
      console.log('[room] checkout:', e?.message);
    }
    if (opened) return true;
    const link = h('a', { href: url, target: '_blank', rel: 'noopener', text: 'Open checkout' });
    if (card) cardStatus(['Your browser blocked the new tab. ', link]);
    else notice({ key: 'checkout', text: ['Your browser blocked the checkout tab. ', link], ttl: 0 });
    return false;
  };

  // A mouse click shouldn't leave focus on a button, where a key meant for the game would press it again.
  const press = (fn) => (e) => {
    if (e.detail > 0 && playing()) e.currentTarget.blur();
    fn(e);
  };

  // ── Notices: small cards over the top of the game ──────────────────────
  // They stack with the page's own toasts (#toast-container), above them.

  const notices = new Map(); // key -> { el, timer }
  const closeNotice = (key) => {
    const n = notices.get(key);
    if (!n) return;
    notices.delete(key);
    clearTimeout(n.timer);
    n.el.classList.add('out');
    setTimeout(() => n.el.remove(), reducedMotion() ? 0 : 220);
  };

  // text: a string or nodes. actions: [{ label, primary, onClick, href, newTab }].
  // ttl 0 stays until closed. onClose runs when the person closes it.
  const notice = ({ key, text, actions = [], ttl = 7000, tone = '', closeLabel = 'Dismiss', onClose = null }) => {
    const box = $('toast-container');
    if (!box) return null;
    closeNotice(key);
    const body = h('p', { class: 'lc-notice-text' }, text);
    const buttons = actions.map((a) =>
      a.href
        ? h('a', {
            class: `lc-btn${a.primary ? ' primary' : ''}`,
            href: a.href,
            text: a.label,
            target: a.newTab ? '_blank' : null,
            rel: a.newTab ? 'noopener' : null,
          })
        : h('button', {
            type: 'button',
            class: `lc-btn${a.primary ? ' primary' : ''}`,
            onclick: press(a.onClick),
            text: a.label,
          }),
    );
    const close = h(
      'button',
      {
        type: 'button',
        class: 'lc-notice-close',
        'aria-label': closeLabel,
        title: closeLabel,
        onclick: press(() => {
          closeNotice(key);
          onClose?.();
        }),
      },
      '×',
    );
    const el = h(
      'div',
      { class: 'lc-notice', role: 'status', 'data-tone': tone || null, 'data-key': key },
      body,
      buttons.length ? h('div', { class: 'lc-notice-actions' }, buttons) : null,
      close,
    );
    box.prepend(el);
    const entry = { el, timer: 0, body };
    if (ttl) entry.timer = setTimeout(() => closeNotice(key), ttl);
    notices.set(key, entry);
    return entry;
  };

  // ── Cards in the middle: the knock (lobby), time's up ─────────────────

  let card = null; // { key, el, onDismiss, restore }
  const closeCard = (key) => {
    if (!card || (key && card.key !== key)) return;
    const { el, restore } = card;
    card = null;
    el.remove();
    if (restore && document.contains(restore) && !playing()) restore.focus?.();
  };

  const trapFocus = (e) => {
    if (!card) return;
    if (e.key === 'Escape' && card.onDismiss) {
      e.preventDefault();
      card.onDismiss();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...card.el.querySelectorAll('button, a[href], summary, input')].filter((x) => x.offsetParent);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const openCard = ({ key, title, body = [], actions = [], onDismiss = null, status = '' }) => {
    // The same card with new words (the waiting states) changes in place, no entrance again.
    const again = card?.key === key;
    const restore = again ? card.restore : document.activeElement;
    closeCard();
    const titleId = `lc-card-title-${key}`;
    const statusEl = h('p', { class: 'lc-card-status', role: 'status', text: status });
    const panel = h(
      'div',
      { class: 'lc-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: title }),
      body,
      actions.length ? h('div', { class: 'lc-card-actions' }, actions) : null,
      statusEl,
    );
    const el = h('div', { class: `lc-modal${again ? ' still' : ''}`, 'data-key': key }, panel);
    el.addEventListener('keydown', trapFocus);
    // A click on the backdrop is a dismiss, where there's one.
    el.addEventListener('pointerdown', (e) => {
      if (e.target === el && onDismiss) onDismiss();
    });
    document.body.append(el);
    card = { key, el, onDismiss, restore, statusEl };
    (panel.querySelector('.lc-card-actions .primary') || panel.querySelector('button'))?.focus({ preventScroll: true });
    return card;
  };
  const cardStatus = (content) => {
    if (!card?.statusEl) return;
    if (typeof content === 'string') setText(card.statusEl, content);
    else card.statusEl.replaceChildren(...content);
  };

  const button = (label, onClick, primary = false, extra = '') =>
    h('button', {
      type: 'button',
      class: `lc-btn${primary ? ' primary' : ''}${extra ? ` ${extra}` : ''}`,
      onclick: onClick,
      text: label,
    });

  // ── Fill the couch (host): the knock card and the plain one ────────────

  const PERKS = [
    ['4 players.', 'Everyone gets a controller.'],
    ['No time limit.', 'Play as long as you like.'],
    ['Up to 5 rooms (Clubhouse).', 'One for each group of friends, each with its own name, link and door code.'],
  ];

  const knocks = new Map(); // waiting_id -> { name }
  const knockNames = () => listNames([...knocks.values()].map((k) => k.name || 'Someone'));

  const notNow = () => {
    for (const id of knocks.keys()) socket?.emit('knock-answer', { waiting_id: id, answer: 'not-now' });
    knocks.clear();
    closeNotice('knock');
    closeCard('couch');
  };

  const buy = async (which) => {
    if (await checkout(which)) cardStatus('Checkout opened in a new tab. Finish there and the room fills.');
  };

  const openCouch = () => {
    if (!isHost()) return;
    const knocking = knocks.size > 0;
    const names = knockNames();
    const perks = h(
      'details',
      { class: 'lc-perks' },
      h('summary', { text: 'Everything you get' }),
      h(
        'ul',
        {},
        PERKS.map(([lead, rest]) => h('li', {}, h('strong', { text: lead }), ` ${rest}`)),
      ),
    );
    const dismiss = knocking ? notNow : () => closeCard('couch');
    openCard({
      key: 'couch',
      title: knocking ? `${names} ${knocks.size > 1 ? 'want' : 'wants'} in` : 'Fill the couch',
      body: [
        h('p', {
          class: 'lc-card-lead',
          text: knocking
            ? 'Free rooms hold 2 players. Fill the couch: 4 players and no time limit.'
            : '4 players and no time limit. Only you pay, never your friends.',
        }),
        perks,
      ],
      actions: [
        button('3-day pass · $9', () => buy('day'), true),
        button('Clubhouse · $4.99/mo, up to 5 rooms', () => buy('clubhouse')),
        button('Not now', dismiss, false, 'quiet'),
      ],
      onDismiss: dismiss,
    });
  };

  // Mid-game: a small banner, never the card. In the lobby: the card.
  const showKnock = () => {
    if (!isHost() || !knocks.size || ended) return;
    if (playing()) {
      if (card?.key === 'couch') return;
      notice({
        key: 'knock',
        text: `${knockNames()} ${knocks.size > 1 ? 'want' : 'wants'} in`,
        actions: [{ label: 'Fill the couch', primary: true, onClick: openCouch }],
        ttl: 0,
        tone: 'knock',
        closeLabel: 'Not now',
        onClose: notNow,
      });
      return;
    }
    closeNotice('knock');
    openCouch();
  };

  const onKnock = (data) => {
    if (!isHost() || plan()?.isPaid?.()) return;
    const id = data?.waiting_id;
    if (!id) return;
    knocks.set(String(id), { name: String(data?.name || '').trim() || 'Someone' });
    showKnock();
  };

  // ── The free clock ─────────────────────────────────────────────────────

  const clockText = (c) => {
    if (c.remaining <= 0) return "Time's up";
    const min = Math.ceil(c.remaining / 60);
    return `${min} min left`;
  };

  const renderClock = () => {
    const el = $('lc-clock');
    if (!el) return;
    // On your own (solo, or against CouchBots) there's no clock to show.
    const c = plan()?.isFree?.() && players().length > 1 ? plan().clock() : null;
    el.hidden = !c;
    if (!c) return;
    setText(
      el.querySelector('.lc-clock-names'),
      players()
        .map((p) => p.playerName || 'Player')
        .join(' · '),
    );
    setText(el.querySelector('.lc-clock-time'), clockText(c));
    el.classList.toggle('low', c.remaining <= 600);
    const label = `Free room: ${clockText(c)}${c.running ? '' : ", paused until you're both in a game"}`;
    if (el.title !== label) {
      el.title = label;
      el.setAttribute('aria-label', label);
    }
  };

  // The warning goes at 10 minutes, or right away for a host who has less than
  // that left today, so say what's actually left.
  const minutesLeft = (remainingS) => {
    const m = Math.max(1, Math.round((Number(remainingS) || 600) / 60));
    return m === 1 ? '1 minute' : `${m} minutes`;
  };

  const onWarning = (remainingS) => {
    if (ended) return;
    const left = minutesLeft(remainingS);
    if (isHost()) {
      notice({
        key: 'clock',
        text: `${left[0].toUpperCase()}${left.slice(1)} left.`,
        actions: [{ label: 'Keep playing · $9 for 3 days', primary: true, onClick: () => checkout('day') }],
        ttl: 20000,
        tone: 'clock',
      });
    } else {
      notice({
        key: 'clock',
        text: `${left[0].toUpperCase()}${left.slice(1)} left in this free room. ${host()} can keep it going.`,
        ttl: 9000,
        tone: 'clock',
      });
    }
  };

  const onTimeUp = () => {
    if (ended) return;
    closeNotice('clock');
    closeNotice('knock');
    knocks.clear();
    const title = "Time's up for this free room.";
    if (isHost()) {
      const keepGoing = async (which) => {
        if (await checkout(which)) cardStatus('Checkout opened in a new tab. When it’s done, press Start Game again.');
      };
      openCard({
        key: 'timeup',
        title,
        body: [
          h('p', {
            class: 'lc-card-lead',
            text: "That's today's free play. Keep going with no time limit, and room for 4.",
          }),
          h('p', {
            class: 'lc-card-lead',
            text: "On your own there's no clock: once everyone's gone, play solo or against CouchBots.",
          }),
        ],
        actions: [
          button('Keep playing · $9 for 3 days', () => keepGoing('day'), true),
          button('Clubhouse · $4.99/mo, never a time limit', () => keepGoing('clubhouse')),
          button('Done for today', () => $('leave-btn')?.click(), false, 'quiet'),
        ],
      });
    } else {
      openCard({
        key: 'timeup',
        title,
        body: [h('p', { class: 'lc-card-lead', text: 'Thanks for playing.' })],
        actions: [button('Leave', () => $('leave-btn')?.click(), true)],
      });
    }
  };

  // ── Filling the couch: the news, then everyone's answer ────────────────

  let filledFrom = null; // names present when the room filled
  const onUpgrade = () => {
    closeCard('couch');
    closeCard('timeup');
    closeNotice('knock');
    closeNotice('clock');
    const waiting = [...knocks.values()].map((k) => k.name);
    knocks.clear();
    filledFrom = new Set(players().map((p) => p.playerName));
    // A moment for the waiting players to come in, so the news can name them.
    setTimeout(() => {
      // Who came in: the people who knocked first, then anyone else new.
      const fresh = players()
        .map((p) => p.playerName)
        .filter((n) => n && !filledFrom.has(n));
      const arrived = [...waiting.filter((n) => fresh.includes(n)), ...fresh.filter((n) => !waiting.includes(n))];
      const ends = plan()?.plan() === 'day' ? plan().planEndsAt() : null;
      const who = isHost() ? 'You' : host();
      const what = `4 players and no time limit${ends ? ` until ${timeOf(ends)}` : ''}.`;
      const ins = !arrived.length ? '' : arrived.length > 1 ? ` ${listNames(arrived)} are in.` : ` ${arrived[0]}'s in.`;
      notice({ key: 'filled', text: `${who} filled the couch. ${what}${ins}`, ttl: 10000, tone: 'good' });
    }, 1500);
  };

  const onDowngrade = () => {
    notice({
      key: 'filled',
      text: 'The 3-day pass has ended. This room is free again: 2 players, with a time limit.',
      ttl: 9000,
    });
  };

  // ── Video chat comes on by itself ──────────────────────────────────────
  // Arriving in any room joins video chat with the mic on (voice.js arrive);
  // the camera stays off unless this browser turned it on before. Free and
  // 3-day pass rooms also owe the room's consent (lc-plan.js): it's answered
  // here first, so clips know this person is in (unless they turned clips
  // off), and then video chat starts. The notice that says the mic is on
  // offers the quick way to mute.

  const autoOn = () => {
    if (ended || !plan()?.consent?.pending()) return;
    // Answered first: voice.js waits on this before it starts anything.
    plan()?.consent?.answer();
    window.KNVoice?.arrive?.();
  };

  // voice.js, once video chat is on after arriving.
  const mediaOn = ({ mic = false, cam = false } = {}) => {
    if (ended || (!mic && !cam)) return;
    const v = window.KNVoice;
    const text = mic && cam ? 'Your mic and camera are on' : mic ? 'Your mic is on' : 'Your camera is on';
    const actions = [];
    if (cam)
      actions.push({
        label: 'Camera off',
        onClick: () => {
          v?.setCamera?.(false);
          closeNotice('av-on');
        },
      });
    if (mic)
      actions.push({
        label: 'Mute',
        onClick: () => {
          v?.setMuted?.(true);
          closeNotice('av-on');
        },
      });
    notice({ key: 'av-on', text, actions, ttl: 6000 });
  };

  // ── Waiting outside: the host isn't here yet, or a full free room ──────

  let waitNudge = null;
  let waitState = null; // 'away' | 'asked' | 'declined' | 'nudged'
  const renderWaiting = () => {
    const name = host();
    const copy = {
      away: [`${name} isn't here yet.`, `We'll let you in when ${name} arrives.`],
      asked: [`${name}'s room is full.`, `Free rooms hold 2 players. We've told ${name} you're here.`],
      declined: [`${name} said not now.`, 'You can ask once more.'],
      nudged: [`Asked ${name} again.`, `We'll let you in if ${name} makes room.`],
    }[waitState];
    const actions = [];
    if (waitState === 'declined' && waitNudge)
      actions.push(
        button(
          'Ask once more',
          () => {
            waitNudge?.();
            waitNudge = null;
            waitState = 'nudged';
            renderWaiting();
          },
          true,
        ),
      );
    actions.push(button('Leave', () => $('leave-btn')?.click(), false, 'quiet'));
    openCard({ key: 'waiting', title: copy[0], body: [h('p', { class: 'lc-card-lead', text: copy[1] })], actions });
  };
  const waiting = (info, { nudge } = {}) => {
    if (ended) return;
    plan()?.ingest?.(info);
    const away = info?.host_present === false;
    // A repeat answer (a reconnect while waiting) keeps where things stood.
    if (!waitState || away !== (waitState === 'away')) waitState = away ? 'away' : 'asked';
    if (nudge && waitState !== 'nudged') waitNudge = nudge;
    renderWaiting();
  };
  const admitted = () => {
    waitState = null;
    waitNudge = null;
    closeCard('waiting');
  };
  const onDeclined = () => {
    if (!waitState || waitState === 'nudged') return;
    waitState = 'declined';
    renderWaiting();
  };

  // ── A different game ───────────────────────────────────────────────────

  const switched = ({ game, hasCopy } = {}) => {
    if (!game || ended) return;
    const text = `${host()} switched to ${game}.`;
    const entry = notice({ key: 'switched', text, ttl: 8000 });
    // The library may have it: look again once play.js has tried.
    setTimeout(() => {
      if (!entry || notices.get('switched') !== entry || hasCopy?.() !== false) return;
      const gate = gateUrl();
      notice({
        key: 'switched',
        text: `${text} You don't have a matching copy yet.`,
        actions: gate ? [{ label: 'Load your copy', primary: true, href: gate }] : [],
        ttl: 20000,
      });
    }, 2500);
  };

  // ── The end of the night ───────────────────────────────────────────────

  const night = { startedAt: null, names: new Set(), sessions: [] };
  let ended = false;

  const noteSession = (sid) => {
    if (sid && !night.sessions.includes(sid)) night.sessions.push(sid);
  };

  const lengthOf = (ms) => {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return `${min} min`;
    const hr = Math.floor(min / 60);
    return `${hr} hr${min % 60 ? ` ${min % 60} min` : ''}`;
  };

  // ── Save your seat: signing in, after a game ───────────────────────────
  // Offered to a player who isn't signed in (lc-account.js keeps 'lc-account'),
  // saying only what an account does for them today. In the lobby after a
  // game: a card at most once a week, signing in in a new tab so the room
  // stays (play.js then puts their photo on their seat). On "Good game.":
  // every time, signing in in place.

  const SIGN_IN = '/start?next=home';
  const SEAT_ASKED = 'lc-save-seat-asked'; // localStorage: when the lobby card last showed
  const SEAT_EVERY_MS = 7 * 864e5;
  const local = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {}
    },
  };
  const signedIn = () => local.get('lc-account') === '1';

  const saveSeat = () => {
    const slot = kn().slot;
    if (ended || signedIn() || !Number.isInteger(slot) || slot < 0) return false;
    if (Date.now() - (Number(local.get(SEAT_ASKED)) || 0) < SEAT_EVERY_MS) return false;
    local.set(SEAT_ASKED, String(Date.now()));
    notice({
      key: 'save-seat',
      text: [h('strong', { text: 'Save your seat.' }), ' Sign in and your photo goes on your seat next time. Free.'],
      actions: [{ label: 'Sign in', primary: true, href: SIGN_IN, newTab: true }],
      ttl: 20000,
      closeLabel: 'Not now',
    });
    return true;
  };

  // Signed in in the other tab: the card has done its job.
  addEventListener('storage', (e) => {
    if (e.key === 'lc-account' && e.newValue === '1') closeNotice('save-seat');
  });

  // Leaving after a game: the session's page when this browser saved clips in
  // it, else "Good game." with somewhere to go next.
  const endOfNight = ({ exitUrl = '/', homeUrl = '/', signedIn: account = signedIn() } = {}) => {
    if (!night.startedAt || ended) return false;
    ended = true;
    closeCard();
    for (const key of notices.keys()) closeNotice(key); // deleting while iterating a Map is safe
    noteSession(window.KNClips?.debug?.().sessionId);
    const sid = night.sessions[night.sessions.length - 1] || null;
    // A day runs to 5 in the morning (web/src/results/board.ts DAY_STARTS_AT).
    const day = new Date(night.startedAt);
    if (day.getHours() < 5) day.setDate(day.getDate() - 1);
    const date = day.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    const meta = [date, listNames([...night.names]), lengthOf(Date.now() - night.startedAt)]
      .filter(Boolean)
      .join(' · ');
    // Back in, or on to the next thing. Signed in, home first: their own room
    // is there. A guest is offered a room of their own.
    const room = exitUrl && exitUrl !== '/' ? exitUrl : null;
    const back = (primary) =>
      room ? h('a', { class: `lc-btn ${primary ? 'primary' : 'quiet'}`, href: room, text: 'Back to the room' }) : null;
    const actions = [];
    if (account) {
      actions.push(h('a', { class: 'lc-btn primary', href: homeUrl, text: 'Home' }), back(false));
    } else if (isHost()) {
      actions.push(back(true), h('a', { class: `lc-btn${room ? ' quiet' : ' primary'}`, href: homeUrl, text: 'Home' }));
    } else {
      actions.push(
        back(true),
        h('a', {
          class: `lc-btn${room ? ' quiet' : ' primary'}`,
          href: '/start',
          text: 'Get your own room · free for 2',
        }),
        h('a', { class: 'lc-btn quiet', href: '/', text: 'Home' }),
      );
    }
    const screen = h(
      'main',
      { class: 'lc-end checking', 'aria-labelledby': 'lc-end-title' },
      h(
        'div',
        { class: 'lc-end-card' },
        h('h1', { id: 'lc-end-title', text: 'Good game.' }),
        h('p', { class: 'lc-end-meta', text: meta }),
        account
          ? null
          : h(
              'section',
              { class: 'lc-end-seat', 'aria-labelledby': 'lc-end-seat-title' },
              h('h2', { id: 'lc-end-seat-title', text: 'Save your seat' }),
              h('p', {
                text: 'Sign in and you get a room of your own, your photo goes on your seat, and your saved clips come with you to any computer. It\u2019s free.',
              }),
              h('a', { class: 'lc-btn', href: SIGN_IN, text: 'Sign in' }),
            ),
        h('div', { class: 'lc-end-actions' }, actions),
      ),
      h('p', { class: 'lc-end-foot', text: 'Not affiliated with Nintendo.' }),
    );
    document.body.classList.add('lc-ended');
    document.body.append(screen);
    const reveal = () => screen.classList.remove('checking');
    const up = window.KNClipUpload;
    const savedClips = (window.KNClips?.debug?.().saved || []).length > 0;
    if (!sid || !savedClips || !up?.sessionLink) {
      reveal();
      return true;
    }
    Promise.race([up.sessionLink(sid), new Promise((r) => setTimeout(() => r(null), 3000))])
      .then((link) => {
        if (link) location.assign(`/sessions/${encodeURIComponent(sid)}`);
        else reveal();
      })
      .catch(reveal);
    return true;
  };

  // ── Lobby: what a free room's video chat comes with ────────────────────

  const renderLobby = () => {
    const row = $('voice-row');
    if (!row) return;
    const locked = !(plan()?.has?.('video_chat') ?? true);
    row.classList.toggle('locked', locked);
    setText(
      $('voice-locked'),
      locked ? (isHost() ? 'Comes with a 3-day pass or Clubhouse' : `${host()} can unlock this`) : '',
    );
    const unlock = $('voice-unlock');
    if (unlock) unlock.hidden = !(locked && isHost());
  };

  // ── Every second: the clock, and what changed since ────────────────────

  let wasPlaying = false;
  const tick = () => {
    try {
      const now = playing();
      if (now) {
        night.startedAt ||= Date.now();
        for (const p of players()) if (p.playerName) night.names.add(p.playerName);
      }
      noteSession(plan()?.room().sessionId);
      // Back in the lobby with a knock still waiting: the full card now.
      if (wasPlaying && !now && knocks.size && notices.has('knock')) showKnock();
      wasPlaying = now;
      renderClock();
    } catch (e) {
      console.log('[room] tick:', e?.message);
    }
  };

  const onPlan = (ev) => {
    switch (ev.type) {
      case 'room':
        // Time again, or the host on their own, where the clock never stops a game.
        if (plan()?.clock()?.remaining > 0 || (isHost() && alone())) closeCard('timeup');
        renderLobby();
        renderClock();
        break;
      case 'plan':
        renderLobby();
        renderClock();
        break;
      case 'upgrade':
        onUpgrade();
        break;
      case 'downgrade':
        onDowngrade();
        break;
      case 'consent':
        if (ev.pending) setTimeout(autoOn, 400);
        break;
      case 'clock-warning':
        renderClock();
        onWarning(ev.remaining);
        break;
      case 'clock-ended':
        renderClock();
        onTimeUp();
        break;
    }
  };

  const init = () => {
    plan()?.on(onPlan);
    $('voice-unlock')?.addEventListener('click', openCouch);
    setInterval(tick, 1000);
    tick();
    renderLobby();
    if (plan()?.consent?.pending()) setTimeout(autoOn, 400);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.LCRoom = {
    attach: (sock) => {
      if (!sock || sock === socket) return;
      socket = sock;
      plan()?.attach?.(sock);
      sock.on('knock-cleared', ({ waiting_id }) => {
        if (!knocks.delete(String(waiting_id))) return;
        if (knocks.size) showKnock();
        else closeNotice('knock');
      });
      sock.on('knock', onKnock); // a nudge after "not now" comes as a knock again
      sock.on('game-started', () => closeNotice('save-seat'));
      sock.on('knock-declined', onDeclined);
      sock.on('not-set-up', (data) => {
        if (!isHost()) return;
        const name = String(data?.name || data?.player_name || '').trim() || 'Someone';
        notice({ key: `not-set-up-${name}`, text: `${name} doesn't have a matching copy.`, ttl: 9000 });
      });
    },
    switched,
    waiting,
    admitted,
    endOfNight,
    saveSeat,
    openCouch,
    gateUrl,
    mediaOn,
    debug: () => ({
      knocks: [...knocks.values()],
      notices: [...notices.keys()],
      card: card?.key || null,
      waitState,
      consent: !!plan()?.consent?.pending(),
      night: { ...night, names: [...night.names] },
      ended,
    }),
  };
})();
