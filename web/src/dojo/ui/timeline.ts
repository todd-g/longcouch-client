import { type SizedCanvas, sizedCanvas } from './dom.ts';
import type { DecisionWindow } from './window.ts';
import { LOST_FRAMES, WINDOW_FRAMES } from './window.ts';
import { SOURCE_COLORS } from './sources.ts';

/*
 * Live decisions: the last six seconds, newest on the right.
 *   In use    the answer the kart is driving on, a band in its action's colour
 *   Asked     each question from the frame it went out to the frame it came
 *             back, in three staggered rows so overlapping ones stay apart;
 *             grey hatched when it came back late, red when it never did
 *   Reflexes  a tick for each time plain code took over
 */

const STALE = '#6b7585';
const FAILED = '#ff6b6b';
const WAITING = 'rgba(232,236,241,0.5)';

export interface Timeline {
  paint(frame: number): void;
  /** Draw another bot's decisions (two bots: the one in detail). */
  setWindow(next: DecisionWindow): void;
}

export function createTimeline(
  canvas: HTMLCanvasElement,
  first: DecisionWindow,
  actionColor: (action: string) => string,
): Timeline {
  const surface: SizedCanvas = sizedCanvas(canvas);
  let win = first;
  let lastFrame = -1;
  let lastVersion = -1;
  let hatch: CanvasPattern | null = null;

  const makeHatch = (c: CanvasRenderingContext2D, dpr: number): CanvasPattern | null => {
    const tile = document.createElement('canvas');
    const size = Math.round(6 * dpr);
    tile.width = size;
    tile.height = size;
    const t = tile.getContext('2d');
    if (!t) return null;
    t.strokeStyle = STALE;
    t.lineWidth = dpr;
    t.beginPath();
    t.moveTo(0, size);
    t.lineTo(size, 0);
    t.stroke();
    return c.createPattern(tile, 'repeat');
  };

  return {
    setWindow(next) {
      win = next;
      lastFrame = -1;
      lastVersion = -1;
    },
    paint(frame) {
      const resized = surface.takeResized();
      if (resized) hatch = null;
      if ((frame === lastFrame && win.version === lastVersion && !resized) || !surface.width) return;
      lastFrame = frame;
      lastVersion = win.version;
      const { ctx: c, width: w, height: hh, dpr } = surface;
      hatch ??= makeHatch(c, dpr);
      c.clearRect(0, 0, w, hh);
      const x = (f: number): number => w - ((frame - f) / WINDOW_FRAMES) * w;
      const gap = Math.round(4 * dpr);
      const bandH = Math.round(hh * 0.3);
      const askTop = bandH + gap;
      const askH = Math.round(hh * 0.44);
      const rowH = (askH - gap) / 3;
      const tickTop = askTop + askH + gap;
      const tickH = hh - tickTop;

      // Wells and one-second marks.
      c.fillStyle = 'rgba(232,236,241,0.045)';
      c.fillRect(0, 0, w, bandH);
      c.fillRect(0, askTop, w, askH);
      c.fillRect(0, tickTop, w, tickH);
      c.fillStyle = 'rgba(232,236,241,0.08)';
      for (let s = 1; s < WINDOW_FRAMES / 60; s++) {
        const mark = frame - (frame % 60) - (s - 1) * 60;
        c.fillRect(Math.round(x(mark)), 0, Math.max(1, dpr), hh);
      }

      // In use.
      for (const band of win.bands) {
        const x0 = Math.max(0, x(band.from));
        const x1 = x(band.to ?? frame);
        if (x1 <= 0) continue;
        c.fillStyle = actionColor(band.action);
        c.fillRect(x0, 0, Math.max(dpr, x1 - x0 - dpr), bandH);
      }

      // Asked → answered.
      for (const span of win.spans) {
        const x0 = Math.max(0, x(span.from));
        const x1 = x(span.to ?? Math.min(frame, span.from + LOST_FRAMES));
        if (x1 <= 0) continue;
        const y = askTop + (span.seq % 3) * rowH;
        const width = Math.max(2 * dpr, x1 - x0);
        if (span.status === 'waiting' && frame - span.from >= LOST_FRAMES) {
          // Never answered and given up on: drawn like a failure, without the answer's end mark.
          c.fillStyle = 'rgba(255,107,107,0.22)';
          c.fillRect(x0, y + 1, width, rowH - 2);
        } else if (span.status === 'waiting') {
          c.fillStyle = WAITING;
          c.fillRect(x0, y + rowH * 0.3, width, rowH * 0.4);
        } else if (span.status === 'stale') {
          c.fillStyle = hatch ?? STALE;
          c.fillRect(x0, y + 1, width, rowH - 2);
          c.fillStyle = STALE;
          c.fillRect(x1 - 2 * dpr, y + 1, 2 * dpr, rowH - 2);
        } else if (span.status === 'failed') {
          c.fillStyle = 'rgba(255,107,107,0.28)';
          c.fillRect(x0, y + 1, width, rowH - 2);
          c.fillStyle = FAILED;
          c.fillRect(x1 - 3 * dpr, y + 1, 3 * dpr, rowH - 2);
        } else {
          const color = span.action ? actionColor(span.action) : WAITING;
          c.globalAlpha = 0.38;
          c.fillStyle = color;
          c.fillRect(x0, y + 1, width, rowH - 2);
          c.globalAlpha = 1;
          c.fillRect(x1 - 3 * dpr, y + 1, 3 * dpr, rowH - 2);
        }
      }

      // Reflexes.
      c.fillStyle = SOURCE_COLORS.reflex;
      for (const event of win.reflexes) {
        const at = x(event.frame);
        if (at < 0) continue;
        c.fillRect(at - dpr, tickTop + 1, 3 * dpr, tickH - 2);
      }
    },
  };
}
