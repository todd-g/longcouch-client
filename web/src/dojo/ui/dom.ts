/* Small DOM helpers for the dojo screen: build once, then only write what changed. */

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

/** Sets the text only when it differs, so a 10-per-second update costs nothing when nothing moved. */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`#${id} missing`);
  return el;
}

/**
 * A canvas sized to its box at the screen's pixel density. The size is read
 * by a ResizeObserver, never while painting, so painting never forces layout.
 */
export interface SizedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  /** True once after every resize, so the owner repaints. */
  takeResized(): boolean;
}

export function sizedCanvas(canvas: HTMLCanvasElement): SizedCanvas {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas');
  let width = 0;
  let height = 0;
  let dpr = 1;
  let resized = false;
  new ResizeObserver(([entry]) => {
    if (!entry) return;
    dpr = Math.min(2, devicePixelRatio || 1);
    width = Math.max(1, Math.round(entry.contentRect.width * dpr));
    height = Math.max(1, Math.round(entry.contentRect.height * dpr));
    canvas.width = width;
    canvas.height = height;
    resized = true;
  }).observe(canvas);
  return {
    ctx,
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get dpr() {
      return dpr;
    },
    takeResized() {
      const was = resized;
      resized = false;
      return was;
    },
  };
}

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
