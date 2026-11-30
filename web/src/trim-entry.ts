/*
 * The trim bundle (web/static/dist/trim.js): a blocking script in the <head>
 * of the /guides and /stories pages. It settles this load's couch and hands
 * the page its colours before the first paint. The pages live under the
 * strict CSP, so this is a file, not an inline script.
 */
import type { BrandScope } from './brand-pick.ts';
import { applyTrim, pagePick, trimFor } from './trim/page.ts';

// SAFETY: the page's global is where every bundle on the page shares the pick (brand-pick.ts).
const trim = trimFor(pagePick(globalThis as BrandScope).couchId);
if (trim) applyTrim(document.documentElement, trim);
