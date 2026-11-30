/*
 * The guides' and stories' trim on the page: this load's couch (the same
 * pick the header shows) gives the page its accent, its fabric strip and the
 * colours of its long-couch divider. Runs from a blocking script in <head>
 * (web/src/trim-entry.ts), before anything is painted, so the page never
 * shows the fallback blue first. Kept small: it carries web/src/trim-data.ts
 * and none of the artwork lists. Styles: static/guides.css.
 */
import type { BrandPick, BrandScope } from '../brand-pick.ts';
import { STYLE_FACES, TRIM } from '../trim-data.ts';

/** One couch's trim. Colours are #rrggbb. */
export interface Trim {
  readonly id: number;
  /** The couch's colour, lightened until it reads as text on the dark page. */
  readonly accent: string;
  readonly body: string;
  readonly base: string;
  /** The four cushions, left to right. */
  readonly seats: readonly [string, string, string, string];
  /** The fabric (tools/couch/art/fabrics.glsl's uPattern). */
  readonly pattern: number;
}

/** A trim as the script carries it: [id, seven colours run together without #, pattern]. */
export type PackedTrim = readonly [number, string, number];

export function unpackTrim([id, colours, pattern]: PackedTrim): Trim {
  const c = (i: number): string => `#${colours.slice(i * 6, i * 6 + 6)}`;
  return { id, accent: c(0), body: c(1), base: c(2), seats: [c(3), c(4), c(5), c(6)], pattern };
}

export function trimFor(couchId: number): Trim | undefined {
  const packed = TRIM.find((entry) => entry[0] === couchId);
  return packed && unpackTrim(packed);
}

function randomFraction(): number {
  try {
    return (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) / 0x100000000;
  } catch {
    return 0;
  }
}

function at<T>(items: readonly T[], value: number): T {
  const index = Number.isFinite(value) && value >= 0 && value < 1 ? Math.floor(value * items.length) : 0;
  return items[index] ?? items[0]!;
}

/**
 * The page's pick, made here if nothing has made it yet. It is brand-pick.ts's
 * pageBrand() over the small lists in trim-data.ts: importing that module
 * would put every couch's mesh and poster in a script that blocks the page,
 * so the few lines of picking are repeated here and tests/ts/trim.test.ts
 * holds the two to the same answer. Whichever runs first writes the page's
 * global and the other reads it, so the header shows this couch.
 */
export function pagePick(scope: BrandScope, random: () => number = randomFraction): BrandPick {
  const existing = scope.__longcouchBrand;
  if (existing) {
    const couchId = Number(existing.couchId);
    const styleId = existing.styleId;
    if (styleId && TRIM.some((entry) => entry[0] === couchId) && STYLE_FACES.some((face) => face.includes(styleId))) {
      return { couchId, styleId };
    }
  }
  // A couch, then a face, then one of its variants: the order pickBrand() draws in.
  const couchId = at(TRIM, random())[0];
  const styleId = at(at(STYLE_FACES, random()), random());
  const pick = { couchId, styleId };
  scope.__longcouchBrand = pick;
  return pick;
}

/** The part of <html> the trim writes to. */
export interface TrimTarget {
  readonly style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
}

/** Hand the page a couch's colours (custom properties) and its fabric (data-lc-fabric). */
export function applyTrim(target: TrimTarget, trim: Trim): void {
  target.style.setProperty('--lc-accent', trim.accent);
  target.style.setProperty('--lc-body', trim.body);
  target.style.setProperty('--lc-base', trim.base);
  trim.seats.forEach((seat, i) => target.style.setProperty(`--lc-seat${i + 1}`, seat));
  target.setAttribute('data-lc-fabric', String(trim.pattern));
}
