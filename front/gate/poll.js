// How often the way in asks the server again: GET /health (gate/gate.js, which
// also carries the room, for gate/room.js) and the knock (gate/join.js).
//
// Every number is here. A page someone is looking at and waiting on (the host
// isn't here yet, the room is full, a knock) asks every 5 s for the first five
// minutes, then slows to 15 s; anything else asks every 10 s. A hidden tab
// doesn't ask at all, and asks at once when it's shown again. Touching the page
// (a tap, a key, focusing the window) or the room changing goes back to the
// fast rate. When the server doesn't answer, it waits longer each time, never
// shorter than the fast rate.
(() => {
  const MIN = 60000;
  const TIMING = {
    // [quiet for less than this long, ask every this often]: quiet means no
    // change in the room and no touch on the page.
    waiting: [
      [5 * MIN, 5000],
      [15 * MIN, 10000],
      [Infinity, 15000],
    ],
    idle: [
      [5 * MIN, 10000],
      [Infinity, 15000],
    ],
    // The knock's answer (the host lets you in); a knock is held 5 minutes
    // (next-app/convex/roomKnocks.ts HOLD_MS).
    knock: [
      [5 * MIN, 3000],
      [15 * MIN, 6000],
      [Infinity, 10000],
    ],
    // After the host said not now: in only if a spot opens.
    knockDeclined: [
      [5 * MIN, 10000],
      [Infinity, 15000],
    ],
    // No answer: 5 s, 10 s, 20 s, then every 30 s.
    retry: [5000, 10000, 20000, 30000],
    // Spread: a steady rate lands within ±10% of its number; a retry waits up
    // to 25% longer than its number, so pages that lost the server together
    // don't all come back on the same second.
    jitter: 0.1,
    retryJitter: 0.25,
    // At most one extra ask this often (showing the tab, a touch, a change).
    minGapMs: 1000,
  };

  // How long to wait before the next ask. Pure: everything comes in.
  //   ladder    [[quietBelowMs, everyMs], …] (TIMING.waiting, …)
  //   quietMs   since the room last changed or the page was last touched
  //   failures  asks in a row with no answer (0 = the last one answered)
  //   random    a number in [0, 1)
  const delay = ({ ladder, quietMs, failures = 0, random = 0.5, timing = TIMING }) => {
    if (failures > 0) {
      const base = timing.retry[Math.min(failures, timing.retry.length) - 1];
      return Math.round(base * (1 + timing.retryJitter * random));
    }
    const step = ladder.find(([below]) => quietMs < below) || ladder[ladder.length - 1];
    return Math.round(step[1] * (1 + timing.jitter * (2 * random - 1)));
  };

  // The page around a poller: real timers and the document by default; the
  // tests pass their own.
  const pageEnv = () => {
    const listeners = new Set();
    const touched = () => {
      for (const l of listeners) l.touch();
    };
    const shown = () => {
      const hidden = document.hidden;
      for (const l of listeners) l[hidden ? 'hide' : 'show']();
    };
    for (const type of ['pointerdown', 'keydown'])
      document.addEventListener(type, touched, { capture: true, passive: true });
    addEventListener('focus', touched);
    addEventListener('online', () => {
      for (const l of listeners) l.now();
    });
    document.addEventListener('visibilitychange', shown);
    return {
      now: () => performance.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      random: () => Math.random(),
      hidden: () => document.hidden,
      listen: (l) => listeners.add(l),
    };
  };
  let sharedEnv = null;

  // One repeating ask. check() resolves { ok, changed, done }: ok false counts
  // as no answer, changed resets the quiet clock, done stops until start().
  // cadence() names the ladder for now (it may change between asks).
  const create = ({ check, cadence, timing = TIMING }, env = (sharedEnv ||= pageEnv())) => {
    let timer = null;
    let dueAt = Infinity;
    let inflight = false;
    let again = false; // asked for while one was out
    let running = false;
    let lastStart = -Infinity;
    let quietSince = env.now();
    let failures = 0;

    const clear = () => {
      if (timer !== null) env.clearTimeout(timer);
      timer = null;
      dueAt = Infinity;
    };
    const at = (when) => {
      clear();
      if (!running || env.hidden()) return;
      dueAt = when;
      timer = env.setTimeout(run, Math.max(0, when - env.now()));
    };
    const next = () =>
      delay({ ladder: cadence(), quietMs: env.now() - quietSince, failures, random: env.random(), timing });
    // Sooner than planned, never sooner than minGapMs after the last ask.
    const sooner = (when) => {
      if (!running || inflight || env.hidden()) return;
      const t = Math.max(when, lastStart + timing.minGapMs);
      if (t < dueAt) at(t);
    };

    async function run() {
      clear();
      if (!running) return;
      if (inflight) {
        again = true;
        return;
      }
      inflight = true;
      lastStart = env.now();
      let result;
      try {
        result = (await check()) || {};
      } catch {
        result = { ok: false };
      }
      inflight = false;
      if (!running) return;
      const back = failures > 0 && result.ok !== false; // answering again
      failures = result.ok === false ? failures + 1 : 0;
      if (result.changed || back) quietSince = env.now();
      if (result.done) {
        running = false;
        return;
      }
      if (again) {
        again = false;
        return sooner(env.now());
      }
      at(lastStart + next());
    }

    const poller = {
      // immediate: ask now (the default), else after the first wait. The
      // first ask goes out even in a hidden tab, so the page is ready when shown.
      start: ({ immediate = true } = {}) => {
        running = true;
        quietSince = env.now();
        failures = 0;
        if (immediate) {
          clear();
          return void run();
        }
        lastStart = env.now();
        at(lastStart + next());
      },
      stop: () => {
        running = false;
        clear();
      },
      get running() {
        return running;
      },
      // Ask again now: something changed that the next answer should reflect.
      now: () => {
        if (!running) return;
        if (inflight) again = true;
        else sooner(env.now());
      },
      // The room changed, or the cadence did: back to the fast rate.
      changed: () => {
        quietSince = env.now();
        sooner(lastStart + next());
      },
      // A tap, a key or focus: the fast rate, and a server that wasn't
      // answering gets asked again on its first retry step.
      touch: () => {
        quietSince = env.now();
        failures = Math.min(failures, 1);
        sooner(lastStart + next());
      },
      hide: () => clear(),
      show: () => {
        quietSince = env.now();
        failures = Math.min(failures, 1);
        if (inflight) again = true;
        else sooner(env.now());
      },
    };
    env.listen(poller);
    return poller;
  };

  globalThis.LCPoll = { TIMING, delay, create };
})();
