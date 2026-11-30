/*
 * The sessions pages' results bundle (web/static/dist/results.js), exposed as
 * window.KNResults: /sessions says what each night left (snaps, clips,
 * results: results/night-plan.ts), and /sessions/<id> and /s/<token> show
 * the night's snaps and clips in one row and each result's scorecard
 * (results/night.ts), and the snap viewer that opens them big, drawing each
 * as its print (snap-viewer.ts, snap-print.ts).
 * Kept apart from kn-core.js, which those pages don't load, and free of
 * Effect, so a phone opening a shared link gets a small script.
 */
import { contentsLine, momentsLabel, nightSections, resultsLabel } from './results/night-plan.ts';
import { renderNight, snapCount } from './results/night.ts';
import type { PrintInfo } from './snap-print.ts';
import { createSnapViewer, type ViewerSnap } from './snap-viewer.ts';

/** Where this bundle came from, read while it runs: snap-print.js sits next to it. */
const here = (document.currentScript as HTMLScriptElement | null)?.src || '/static/dist/results.js';
/** dist/snap-print.js, loaded once when the first snap opens; null if it won't load. */
let printer: Promise<typeof window.KNSnapPrint | null> | null = null;
const loadPrinter = () =>
  (printer ??= new Promise((resolve) => {
    if (window.KNSnapPrint) return resolve(window.KNSnapPrint);
    const script = document.createElement('script');
    script.src = new URL('snap-print.js', here).href;
    script.async = true;
    script.onload = () => resolve(window.KNSnapPrint ?? null);
    script.onerror = () => resolve(null);
    document.head.append(script);
  }));
const print = async (info: PrintInfo): Promise<Blob | null> => (await loadPrinter())?.renderPrint(info) ?? null;

/** The page's snap viewer, in the page's own buttons (lc-app.css, couch.css). */
const snapViewer = createSnapViewer({ print, classes: { save: 'button', close: 'ghost' } });

/** A snap as its saved file: the print, or the plain photo if the print won't draw. */
const snapFile = async (snap: ViewerSnap): Promise<Blob> => {
  const drawn = await print(snap).catch(() => null);
  if (drawn) return drawn;
  const res = await fetch(snap.photo);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
};

export const KNResults = {
  renderNight,
  snapCount,
  nightSections,
  momentsLabel,
  resultsLabel,
  contentsLine,
  snapFile,
  snapViewer,
};

declare global {
  interface Window {
    KNResults: typeof KNResults;
  }
}
window.KNResults = KNResults;
