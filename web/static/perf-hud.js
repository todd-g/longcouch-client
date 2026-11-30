/**
 * perf-hud.js — "why is it laggy?" readout for the play page.
 *
 * Turn it on with ?perf=1 (remembered on this browser; ?perf=0 turns it off)
 * or Ctrl+Shift+P. It reads counters the page already keeps and adds one of
 * its own (the longest gap between screen refreshes, which is how a busy or
 * backgrounded tab shows up):
 *
 *   Game      emulated frames a second (60 = full speed)
 *   Emulator  what one frame costs to emulate (median, ms)
 *   Screen    redraws a second, unchanged pictures skipped, canvas size
 *   Network   ping, input delay (frames), rollbacks a second
 *   Clips     what composing one clip frame costs, frames dropped
 *   Hiccups   the longest stall in the last 5 seconds
 */
(() => {
  'use strict';

  const KEY = 'lc-perf';
  const WINDOW_MS = 5000;
  const store = {
    get: () => {
      try {
        return localStorage.getItem(KEY) === '1';
      } catch {
        return false;
      }
    },
    set: (on) => {
      try {
        if (on) localStorage.setItem(KEY, '1');
        else localStorage.removeItem(KEY);
      } catch {}
    },
  };
  const param = new URLSearchParams(location.search).get('perf');
  if (param === '1' || param === '0') store.set(param === '1');

  // Real time and real frames: lockstep swaps both for the game's own.
  const now = () => (window.APISandbox ? window.APISandbox.nativePerfNow() : performance.now());
  const raf = (cb) => (window.APISandbox ? window.APISandbox.nativeRAF(cb) : requestAnimationFrame(cb));

  let el = null;
  let timer = null;
  let gaps = []; // [at, ms] of screen refreshes in the last WINDOW_MS
  let lastFrameAt = 0;
  let prevPresent = null; // { at, drawn, skipped }
  let clips = null; // last KNClips.stats(), fetched every other update

  const watchFrames = () => {
    if (!el) return;
    const t = now();
    if (lastFrameAt) gaps.push([t, t - lastFrameAt]);
    lastFrameAt = t;
    raf(watchFrames);
  };

  const fmt = (n, digits = 0) => (Number.isFinite(n) ? n.toFixed(digits) : '–');

  const rows = () => {
    const out = [];
    const rb = window.NetplayRollback;
    const hud = rb?.getHudCounters?.();
    const adaptive = window.knAdaptiveDebug?.();
    out.push(['Game', hud ? `${fmt(hud.fps)} fps` : 'not running']);
    if (adaptive) out.push(['Emulator', `${fmt(adaptive.stepCostMedianMs, 1)} ms a frame`]);

    const p = window.KNPresent?.stats?.();
    if (p) {
      const t = now();
      let rate = '';
      if (prevPresent) {
        const s = (t - prevPresent.at) / 1000;
        rate = `${fmt((p.drawn - prevPresent.drawn) / s)} draws/s · ${fmt((p.skipped - prevPresent.skipped) / s)} skipped · `;
      }
      prevPresent = { at: t, drawn: p.drawn, skipped: p.skipped };
      out.push(['Screen', `${rate}${p.canvas.replace('x', '×') || '–'}${p.capped ? ' (capped)' : ''}`]);
    }

    if (hud) {
      out.push([
        'Network',
        `ping ${fmt(hud.pingMs)} ms · delay ${hud.delay}${hud.extraDelay ? `+${hud.extraDelay}` : ''} · ${fmt(hud.rollbackEventsPerSec, 1)} rollbacks/s`,
      ]);
    }
    if (clips) {
      out.push(['Clips', `${fmt(clips.composeMsAvg, 1)} ms a frame · ${clips.dropped ?? 0} dropped`]);
    }

    const cutoff = now() - WINDOW_MS;
    gaps = gaps.filter(([at]) => at >= cutoff);
    const worst = gaps.reduce((m, [, ms]) => Math.max(m, ms), 0);
    out.push(['Hiccups', `longest ${fmt(worst)} ms (last 5 s)`]);
    if (document.hidden) out.push(['', 'This tab is in the background, so the browser slows it down.']);
    return out;
  };

  let tick = 0;
  const update = () => {
    if (!el) return;
    if (tick++ % 2 === 0)
      window.KNClips?.stats?.()
        .then((s) => (clips = s))
        .catch(() => {});
    el.replaceChildren(
      ...rows().map(([label, value]) => {
        const row = document.createElement('div');
        const k = document.createElement('span');
        k.className = 'perf-hud-k';
        k.textContent = label;
        const v = document.createElement('span');
        v.textContent = value;
        row.append(k, v);
        return row;
      }),
    );
  };

  const show = (on) => {
    if (on && !el) {
      el = document.createElement('div');
      el.className = 'perf-hud';
      el.setAttribute('aria-label', 'Performance');
      document.body.append(el);
      gaps = [];
      lastFrameAt = 0;
      prevPresent = null;
      raf(watchFrames);
      update();
      timer = setInterval(update, 500);
    } else if (!on && el) {
      clearInterval(timer);
      el.remove();
      el = null;
    }
    store.set(on);
  };

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyP') {
      e.preventDefault();
      show(!el);
    }
  });

  const start = () => show(store.get());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
