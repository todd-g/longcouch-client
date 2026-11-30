/**
 * kn-present.js — draw the game screen only when there's something new on it.
 *
 * Two savings, both invisible:
 *
 * 1. Canvas size. The emulator renders N64 pictures at 640x480, then RetroArch
 *    stretches them onto a canvas as big as the screen's real pixels (on a
 *    Retina laptop, 2200x1650 or more). The browser then has to push that big
 *    canvas to the screen 60 times a second, and clips copy it 30 times a
 *    second. Past twice the picture's own size nothing gets sharper, so the
 *    canvas is kept within 1280x960 and the browser scales it up the rest of
 *    the way. (RetroArch sizes the canvas from a ResizeObserver; the size it
 *    hears for the game canvas is the capped one.)
 *
 * 2. Redraws. The emulator runs 60 ticks a second, but most N64 games make a
 *    new picture only every second or third tick, and RetroArch redraws the
 *    screen every tick anyway. A game shows a new picture by pointing the
 *    video chip (VI) at a different buffer, so when the VI origin hasn't moved
 *    since the last redraw, the screen already shows this picture and the
 *    redraw is skipped (a WebGL canvas that isn't drawn to keeps showing what
 *    it showed). Only while the game is visibly flipping between buffers,
 *    though: a game that draws into one buffer (or a still screen) never moves
 *    the origin, and then every tick is drawn as before. The screen is also
 *    always redrawn after a rollback (a corrected picture is never held back),
 *    after the canvas is resized or its context restored (both empty it), and
 *    at least every MAX_SKIPPED + 1 ticks, which bounds how stale a picture a
 *    game redrew in place (without flipping) can be.
 *
 *    A skipped tick leaves the canvas's readable buffer empty (the screen is
 *    fine). Readers that sample it on the tick it was drawn check
 *    KNPresent.skippedThisTask() first (kn-diagnostics.js).
 *
 * Off switches: ?present=all (draw every tick), ?canvasCap=0 (full-size canvas),
 * ?gl=plain (every graphics call as the core makes it), ?gl=lean (fewer calls:
 * the default on Apple touch devices; see web/src/gl-lean.ts).
 * KNPresent.stats() feeds the perf readout (perf-hud.js).
 */
(() => {
  'use strict';

  const params = new URLSearchParams(location.search);
  const GATE = params.get('present') !== 'all';
  // Apple touch devices only (as _isAppleMobile in netplay-rollback.js): elsewhere
  // the core's own calls are cheap enough, and known.
  const LEAN =
    params.get('gl') === 'lean' ||
    (params.get('gl') !== 'plain' &&
      (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)));
  let CAP = params.get('canvasCap') === '0' ? null : { w: 1280, h: 960 };
  // The game has flipped buffers this recently: it's double/triple buffered.
  const FLIPPING_MS = 1000;
  // Never more than this many unchanged ticks in a row go undrawn (50 ms).
  const MAX_SKIPPED = 2;

  const stats = { drawn: 0, skipped: 0, canvas: '', capped: false };
  let resize = null; // the game canvas's last size report, to hear it again after setCap
  let gameGl = null;
  let lean = null; // gl-lean.ts, when it's on
  let skippedThisTask = false;
  const isGameCanvas = (el) => el instanceof HTMLCanvasElement && !!el.closest?.('#game');

  // ── 1. Canvas size ───────────────────────────────────────────────────
  if (CAP && typeof window.ResizeObserver === 'function') {
    const Native = window.ResizeObserver;
    const capEntry = (e) => {
      if (!isGameCanvas(e.target)) return e;
      // RetroArch reads device pixels, or CSS pixels x devicePixelRatio where
      // the browser doesn't report those; cap whichever it would use.
      const box = e.devicePixelContentBoxSize?.[0] || {
        inlineSize: Math.round(e.contentRect.width * window.devicePixelRatio),
        blockSize: Math.round(e.contentRect.height * window.devicePixelRatio),
      };
      if (!box.inlineSize || !box.blockSize) return e;
      const k = Math.min(1, CAP.w / box.inlineSize, CAP.h / box.blockSize);
      stats.capped = k < 1;
      if (k >= 1) return e;
      return {
        target: e.target,
        contentRect: e.contentRect,
        contentBoxSize: e.contentBoxSize,
        borderBoxSize: e.borderBoxSize,
        devicePixelContentBoxSize: [
          { inlineSize: Math.round(box.inlineSize * k), blockSize: Math.round(box.blockSize * k) },
        ],
      };
    };
    window.ResizeObserver = class extends Native {
      constructor(callback) {
        super((entries, observer) => {
          const entry = entries.find((e) => isGameCanvas(e.target));
          if (entry) resize = () => callback([capEntry(entry)], observer);
          callback(entries.map(capEntry), observer);
        });
      }
    };
  }

  // ── 2. Redraws ───────────────────────────────────────────────────────
  const module_ = () => window.EJS_emulator?.gameManager?.Module;
  // Lockstep replaces performance.now with the game clock; this wants real time.
  const now = () => (window.APISandbox ? window.APISandbox.nativePerfNow() : performance.now());

  const gate = (gl) => {
    let onScreen = true; // the canvas's own framebuffer is bound
    let decided = false; // a decision stands for the rest of this task...
    let decidedFor = null; // ...while the origin and rollback count stay the same
    let skip = false;
    let shown = null; // origin + rollback count of the picture on screen
    let lastOrigin = null;
    let flippedAt = -Infinity;
    let skippedRun = 0;
    // A resize or a restored context empties the canvas: draw the next tick.
    // Setting width or height empties it even at the same size, so watch the
    // setters, not the size.
    const canvas = gl.canvas;
    canvas.addEventListener?.('webglcontextrestored', () => (shown = null));
    if (canvas instanceof HTMLCanvasElement) {
      for (const prop of ['width', 'height']) {
        const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, prop);
        Object.defineProperty(canvas, prop, {
          configurable: true,
          get() {
            return d.get.call(this);
          },
          set(v) {
            shown = null;
            d.set.call(this, v);
          },
        });
      }
    }

    const decide = () => {
      const m = module_();
      if (!m?._kn_get_vi_origin || m.canvas !== gl.canvas) return false;
      gameGl = gl;
      const origin = m._kn_get_vi_origin();
      const key = `${origin}:${m._kn_get_rollback_count?.() ?? 0}`;
      if (decided && key === decidedFor) return skip;
      if (!decided) {
        decided = true;
        setTimeout(() => {
          decided = false;
          skippedThisTask = false;
        }, 0);
      }
      decidedFor = key;
      const t = now();
      if (origin !== lastOrigin) {
        if (lastOrigin !== null) flippedAt = t;
        lastOrigin = origin;
      }
      skip = t - flippedAt < FLIPPING_MS && key === shown && skippedRun < MAX_SKIPPED;
      skippedThisTask = skip;
      if (skip) {
        skippedRun++;
        stats.skipped++;
      } else {
        shown = key;
        skippedRun = 0;
        stats.drawn++;
      }
      return skip;
    };

    const bind = gl.bindFramebuffer;
    gl.bindFramebuffer = function (target, fb) {
      if (target !== this.READ_FRAMEBUFFER) onScreen = !fb;
      return bind.call(this, target, fb);
    };
    const clear = gl.clear;
    gl.clear = function (mask) {
      if (onScreen && decide()) return;
      return clear.call(this, mask);
    };
    const { drawArrays, drawElements } = gl;
    gl.drawArrays = function (mode, first, count) {
      if (onScreen && decide()) return;
      return drawArrays.call(this, mode, first, count);
    };
    gl.drawElements = function (mode, count, type, offset) {
      if (onScreen && decide()) return;
      return drawElements.call(this, mode, count, type, offset);
    };
  };

  // ── 3. Timing ────────────────────────────────────────────────────────
  // Times every graphics call of one emulated frame (slow-device.ts samples a few).
  const timeGl = (run) => {
    const gl = gameGl;
    if (!gl || gl.canvas !== module_()?.canvas) {
      run();
      return null;
    }
    const restore = [];
    const out = { ms: 0, calls: 0 };
    for (const name in gl) {
      const fn = gl[name];
      if (typeof fn !== 'function') continue;
      restore.push([name, Object.hasOwn(gl, name) ? fn : null]);
      gl[name] = function (...args) {
        const t = now();
        try {
          return fn.apply(this, args);
        } finally {
          out.ms += now() - t;
          out.calls++;
        }
      };
    }
    try {
      run();
      // gl-lean.ts sends what's still waiting at the end of the task.
      const t = now();
      lean?.submit();
      out.ms += now() - t;
    } finally {
      for (const [name, own] of restore) {
        if (own) gl[name] = own;
        else delete gl[name];
      }
    }
    return out;
  };

  if (GATE || LEAN) {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      const ctx = getContext.call(this, type, ...rest);
      if (ctx && /^(webgl2?|experimental-webgl)$/.test(type) && !ctx.__knPresent) {
        ctx.__knPresent = true;
        // Under the gate, so a redraw it skips costs nothing (web/src/gl-lean.ts).
        if (LEAN && type === 'webgl2' && (isGameCanvas(this) || this === module_()?.canvas))
          lean = window.KNCore?.leanGl?.(ctx) ?? null;
        if (GATE) gate(ctx);
      }
      return ctx;
    };
  }

  window.KNPresent = {
    gate: GATE,
    get cap() {
      return CAP;
    },
    setCap: (w, h) => {
      if (!CAP || (CAP.w === w && CAP.h === h)) return;
      CAP = { w, h };
      resize?.();
    },
    timeGl,
    // The canvas's readable buffer is empty right now (redraw skipped this tick).
    skippedThisTask: () => skippedThisTask,
    stats: () => {
      const c = module_()?.canvas;
      return { ...stats, gl: lean && { ...lean.stats }, canvas: c ? `${c.width}x${c.height}` : '' };
    },
  };
})();
