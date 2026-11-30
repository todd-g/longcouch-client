/**
 * lc-plan.js — what this room's plan allows, for every module on the play page.
 *
 * The server is the one source of truth (docs/onboarding-spec.md, "Plan
 * model"): room info carries `plan` ('free' | 'day' | 'clubhouse'), `features`
 * ({max_players, video_chat, clips, clock_minutes}), `plan_ends_at` (a Day
 * pass), `clock` (a free room: {started_at, limit_s, remaining_s, running}),
 * `host_present`, `host_name`, `full` and `room_sign` (a Clubhouse room's
 * {name, est_year, initials, colors} for the lobby header, else null). play.js hands
 * over every payload that
 * may carry them (join replies, users-updated, game-started) with ingest();
 * the plan-changed, clock-warning and clock-ended events come in through
 * attach(socket). Fields a payload leaves out keep their last value.
 *
 * A server that doesn't say any of this yet (an older one) still works:
 * video chat stays on, and clips follow the clips v2 flag (`clips`).
 *
 * Consent: when someone lands in a Free or 3-day pass room they have not
 * answered for, each page answers for its
 * player before any clip is saved: lc-room.js answers (clips on unless this
 * browser turned them off), no box asked, and video chat joins with the mic
 * on (voice.js arrive).
 * consent.pending() says this browser still owes that answer; clips.js tells
 * the others, and waits for theirs.
 *
 *   LCPlan.ingest(info)            room info, as play.js receives it
 *   LCPlan.attach(socket)          once the socket exists
 *   LCPlan.plan()                  'free' | 'day' | 'clubhouse' | null (not said)
 *   LCPlan.has('video_chat')       may this room use a feature
 *   LCPlan.clock()                 {remaining, running, limit} counted locally, or null
 *   LCPlan.room()                  {players, owner, hostName, sessionId, ...}
 *   LCPlan.roomSign()              {name, est_year, initials, colors, link}, null, or undefined (not said);
 *                                  link is a Clubhouse room's own /<slug>, or null
 *   LCPlan.on(fn)                  fn({type, ...}) on 'plan', 'upgrade', 'downgrade',
 *                                  'room', 'clock', 'clock-warning', 'clock-ended', 'consent'
 */
(function () {
  'use strict';

  const PAID = new Set(['day', 'clubhouse']);
  const WARN_AT_S = 600; // the 10-minute warning, if the server's event is late or lost
  const CONSENT_PREFIX = 'lc-consent:'; // per room: '1' once this browser has answered

  const store = {
    get: (key) => window.KNState?.safeGet?.('localStorage', key) ?? null,
    set: (key, value) => window.KNState?.safeSet?.('localStorage', key, value),
  };

  const state = {
    plan: null,
    features: null,
    legacyClips: false, // clips v2's own flag, from a server without features
    planEndsAt: null, // ms
    clock: null, // { remaining, running, limit, at }
    clockEnded: false,
    warned: false,
    hostPresent: null,
    hostName: null,
    full: null,
    players: {},
    spectators: {},
    owner: null,
    sessionId: null,
    upgraded: false, // this page saw the room go from free to paid
    roomSign: undefined, // a Clubhouse room's sign, null for any other room
  };
  let consentPending = false;
  let socket = null;
  const listeners = new Set();

  const emit = (type, detail = {}) => {
    for (const fn of listeners) {
      try {
        fn({ type, ...detail });
      } catch (e) {
        console.log('[plan] listener:', e?.message);
      }
    }
  };

  // Unix seconds, milliseconds or an ISO string, as ms.
  const toMs = (v) => {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
    if (/^\d+(\.\d+)?$/.test(String(v))) return toMs(Number(v));
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  };

  const has = (name) => {
    if (state.features && name in state.features) return !!state.features[name];
    if (state.plan && (name === 'video_chat' || name === 'clips')) return true;
    if (state.plan) return PAID.has(state.plan);
    if (name === 'clips') return state.legacyClips;
    if (name === 'video_chat') return true; // an older server: as before
    return false;
  };
  const isPaid = () => (state.plan ? PAID.has(state.plan) : state.legacyClips);

  const clockNow = () => {
    const c = state.clock;
    if (!c) return null;
    const gone = c.running ? (performance.now() - c.at) / 1000 : 0;
    return { remaining: Math.max(0, c.remaining - gone), running: c.running, limit: c.limit };
  };

  const setClock = (c) => {
    if (!c || typeof c !== 'object') {
      state.clock = null;
      return;
    }
    const remaining = Number(c.remaining_s);
    if (!Number.isFinite(remaining)) return;
    state.clock = {
      remaining: Math.max(0, remaining),
      running: !!c.running,
      limit: Number.isFinite(Number(c.limit_s)) ? Number(c.limit_s) : null,
      at: performance.now(),
    };
    if (remaining > WARN_AT_S) state.warned = false; // more time (a new day's allowance)
    if (remaining > 0) state.clockEnded = false;
  };

  // ── Consent ────────────────────────────────────────────────────────────

  const roomKey = () => `${CONSENT_PREFIX}${window.KNState?.room || ''}`;
  const requireConsent = () => {
    if (consentPending) return;
    consentPending = true;
    emit('consent', { pending: true });
  };
  const answerConsent = () => {
    store.set(roomKey(), '1');
    if (!consentPending) return;
    consentPending = false;
    emit('consent', { pending: false });
  };

  // ── Room info ──────────────────────────────────────────────────────────

  const HEX = /^#[0-9a-f]{6}$/i;
  const readSign = (sign) => {
    if (!sign || typeof sign !== 'object' || typeof sign.name !== 'string' || !sign.name.trim()) return null;
    const year = Number(sign.est_year);
    return {
      name: sign.name.trim(),
      est_year: Number.isInteger(year) && year > 0 ? year : null,
      initials: typeof sign.initials === 'string' ? sign.initials : null,
      colors: Array.isArray(sign.colors) ? sign.colors.filter((c) => typeof c === 'string' && HEX.test(c)) : [],
      link: typeof sign.link === 'string' && /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(sign.link) ? sign.link : null,
    };
  };

  const ingest = (info) => {
    if (!info || typeof info !== 'object') return;
    const before = { plan: state.plan, paid: isPaid(), video: has('video_chat'), clips: has('clips') };
    const featuresBefore = JSON.stringify(state.features);

    if ('clips' in info) state.legacyClips = info.clips === true;
    if (typeof info.plan === 'string' && info.plan) state.plan = info.plan;
    if (info.features && typeof info.features === 'object') state.features = { ...info.features };
    if ('plan_ends_at' in info) state.planEndsAt = toMs(info.plan_ends_at);
    if ('clock' in info) setClock(info.clock);
    if ('host_present' in info) state.hostPresent = info.host_present;
    if (typeof info.host_name === 'string') state.hostName = info.host_name.trim() || null;
    if ('full' in info) state.full = !!info.full;
    if ('room_sign' in info) state.roomSign = readSign(info.room_sign);
    if (info.players && typeof info.players === 'object') state.players = { ...info.players };
    if (info.spectators && typeof info.spectators === 'object') state.spectators = { ...info.spectators };
    if (info.owner) state.owner = info.owner;
    if (typeof info.session_id === 'string' && info.session_id) state.sessionId = info.session_id;

    const planChanged = before.plan !== state.plan || featuresBefore !== JSON.stringify(state.features);
    if (planChanged || before.video !== has('video_chat') || before.clips !== has('clips')) {
      emit('plan', { prev: before.plan, plan: state.plan });
      // Plan changes affect capacity and the clock; media consent survives.
      if (before.plan === 'free' && isPaid()) {
        state.upgraded = true;
        emit('upgrade', { prev: before.plan, plan: state.plan });
      } else if (before.paid && state.plan === 'free') {
        emit('downgrade', { prev: before.plan, plan: state.plan });
      }
      if (before.plan === null && ['free', 'day'].includes(state.plan) && store.get(roomKey()) !== '1') {
        // Let into a room that was filled while they waited: they answer too.
        requireConsent();
      }
    }
    emit('room');
  };

  // ── Server events ──────────────────────────────────────────────────────

  const attach = (sock) => {
    if (!sock || sock === socket) return;
    socket = sock;
    sock.on('clock-updated', (data) => {
      ingest(data);
    });
    sock.on('plan-changed', (data) => {
      ingest(data);
      emit('plan-changed', { data });
    });
    sock.on('clock-warning', (data) => {
      const remaining = Number(data?.remaining_s);
      if (Number.isFinite(remaining)) {
        setClock({ ...data, remaining_s: remaining, running: data?.running ?? true, limit_s: state.clock?.limit });
      }
      if (state.warned) return;
      state.warned = true;
      emit('clock-warning', { remaining: clockNow()?.remaining ?? remaining });
    });
    sock.on('clock-ended', (data) => {
      state.clockEnded = true;
      setClock({ remaining_s: 0, running: false, limit_s: state.clock?.limit });
      emit('clock-ended', { data });
    });
  };

  // The local count crosses 10 minutes: warn, once, if the server hasn't yet.
  setInterval(() => {
    const c = clockNow();
    if (!c || !c.running || state.plan !== 'free') return;
    emit('clock');
    if (!state.warned && c.remaining <= WARN_AT_S && c.remaining > 0) {
      state.warned = true;
      emit('clock-warning', { remaining: c.remaining, local: true });
    }
  }, 1000);

  window.LCPlan = {
    ingest,
    attach,
    plan: () => state.plan,
    features: () => (state.features ? { ...state.features } : null),
    has,
    isPaid,
    isFree: () => state.plan === 'free',
    upgraded: () => state.upgraded,
    planEndsAt: () => state.planEndsAt,
    clock: clockNow,
    clockEnded: () => state.clockEnded,
    room: () => ({
      players: { ...state.players },
      spectators: { ...state.spectators },
      owner: state.owner,
      hostName: state.hostName,
      hostPresent: state.hostPresent,
      full: state.full,
      sessionId: state.sessionId,
    }),
    roomSign: () => (state.roomSign ? { ...state.roomSign, colors: [...state.roomSign.colors] } : state.roomSign),
    consent: {
      pending: () => consentPending,
      // Free and 3-day pass rooms wait for every player's media answer.
      strict: () => state.upgraded || ['free', 'day'].includes(state.plan),
      require: requireConsent,
      answer: answerConsent,
    },
    on: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    debug: () => ({
      plan: state.plan,
      features: state.features,
      legacyClips: state.legacyClips,
      planEndsAt: state.planEndsAt,
      clock: clockNow(),
      clockEnded: state.clockEnded,
      upgraded: state.upgraded,
      consentPending,
      hostName: state.hostName,
      sessionId: state.sessionId,
    }),
  };
})();
