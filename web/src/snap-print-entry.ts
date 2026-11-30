/*
 * A snap's print (snap-print.ts) on its own, as web/static/dist/snap-print.js
 * (window.KNSnapPrint): the sessions pages' snap viewer loads it when a snap
 * first opens (results-entry.ts), so the pages themselves stay small.
 */
import { renderPrint } from './snap-print.ts';

export const KNSnapPrint = { renderPrint };

declare global {
  interface Window {
    KNSnapPrint?: typeof KNSnapPrint;
  }
}
window.KNSnapPrint = KNSnapPrint;
