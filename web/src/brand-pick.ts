import { COUCHES } from './couch-data.ts';
import { WORDMARKS } from './wordmark-data.ts';

/** A couch skin and a LONGCOUCH style, chosen fresh on every page load. */
export type BrandPick = { couchId: number; styleId: string };
export type Wordmark = (typeof WORDMARKS)[number];
/** A pick from elsewhere (the page global, a worker message), not yet checked. */
export type PickInput = { couchId?: number | string | null; styleId?: string | null } | null | undefined;
/** Where the page keeps its pick, so every bundle on the page agrees. */
export type BrandScope = { __longcouchBrand?: PickInput };

export function randomFraction(): number {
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

export function pickCouchId(random: () => number): number {
  return at(COUCHES, random()).id;
}

/** A face first, then one of its variants, so a face with more variants doesn't come up more often. */
export function pickStyleId(random: () => number): string {
  const faces = [...new Set(WORDMARKS.map((style) => style.face))];
  const face = at(faces, random());
  return at(
    WORDMARKS.filter((style) => style.face === face),
    random(),
  ).id;
}

export function pickBrand(random: () => number): BrandPick {
  return { couchId: pickCouchId(random), styleId: pickStyleId(random) };
}

export function wordmarkById(id: string | null | undefined): Wordmark | undefined {
  return WORDMARKS.find((style) => style.id === id);
}

/** The pick if every part of it still names approved artwork, else null. */
export function validPick(value: PickInput): BrandPick | null {
  if (!value) return null;
  const couch = COUCHES.find((entry) => entry.id === Number(value.couchId));
  const style = wordmarkById(value.styleId);
  return couch && style ? { couchId: couch.id, styleId: style.id } : null;
}

/**
 * One pick per page load. The page's bundles (header, room gate, game bar,
 * clips) are separate scripts, so they share it through the page's global.
 */
export function pageBrand(scope?: BrandScope, random: () => number = randomFraction): BrandPick {
  // SAFETY: only this function writes the key, and validPick re-checks whatever is there.
  const holder = scope ?? (globalThis as BrandScope);
  const existing = validPick(holder.__longcouchBrand);
  if (existing) return existing;
  const pick = pickBrand(random);
  holder.__longcouchBrand = pick;
  return pick;
}
