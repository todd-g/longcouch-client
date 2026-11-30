/*
 * The guides' and stories' trim, worked out at build time from a couch skin
 * (tools/couch/art/skins.json): the accent their links and marks take, and
 * the couch's own colours for the fabric strip, the long-couch divider and
 * the end mark. scripts/build-web.mjs writes the result to
 * web/src/trim-data.ts; web/src/trim/page.ts puts it on the page.
 * Plain functions over colours: no DOM, no Node.
 */
import type { PackedTrim, Trim } from './page.ts';

/** The parts of a skin the trim reads. */
export interface Skin {
  readonly id: number;
  readonly body: string;
  readonly base: string;
  readonly seat?: string;
  readonly seats?: readonly string[];
  readonly pattern: number;
}

type Triple = readonly [number, number, number];

const channels = (hex: string): Triple => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`"${hex}" isn't a #rrggbb colour`);
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
};
const toHex = (rgb: Triple): string =>
  `#${rgb
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const toLinear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const linear = (hex: string): Triple => {
  const [r, g, b] = channels(hex);
  return [toLinear(r), toLinear(g), toLinear(b)];
};
const fromLinear = (c: number): number => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** CSS color-mix(in srgb, top share, under): what a tint of `top` over `under` paints. */
export function mix(top: string, under: string, share: number): string {
  const [a, b] = [channels(top), channels(under)];
  const blend = (i: 0 | 1 | 2): number => a[i] * share + b[i] * (1 - share);
  return toHex([blend(0), blend(1), blend(2)]);
}

// OKLab (Björn Ottosson): lightness that matches the eye, so one step looks the same on every hue.
function toOklab(hex: string): Triple {
  const [r, g, b] = linear(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function fromOklab([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
const inGamut = (rgb: Triple): boolean => rgb.every((v) => v >= -0.5 && v <= 255.5);

/** The page's surfaces (web/static/guides.css, stories.css). */
export const PAGE = { bg: '#0e1218', bg2: '#151b25', skipInk: '#061020' } as const;

/**
 * Every background accent-coloured text sits on, for one accent:
 * the page (links, the kicker, the pager title), a card (the guides index,
 * a story's Read it box), the sidebar's current page (a 12% tint of the
 * accent itself) and a tip (an 8% tint).
 */
export function accentSurfaces(accent: string): { readonly name: string; readonly colour: string }[] {
  return [
    { name: 'the page', colour: PAGE.bg },
    { name: 'a card', colour: PAGE.bg2 },
    { name: 'the sidebar’s current page', colour: mix(accent, PAGE.bg, 0.12) },
    { name: 'a tip', colour: mix(accent, PAGE.bg, 0.08) },
  ];
}

/** WCAG AA for text. */
export const MIN_CONTRAST = 4.5;
// The blue this replaces is 7.6:1 on the page; a couch's accent is held near
// it, so links weigh the same whichever couch turns up.
const PAGE_CONTRAST = 7;
// Dorm fabrics are muted; a little more colour keeps the hue once it's this light.
const CHROMA_GAIN = 1.5;
const CHROMA_MAX = 0.1;

const passes = (accent: string): boolean =>
  contrast(accent, PAGE.bg) >= PAGE_CONTRAST &&
  contrast(PAGE.skipInk, accent) >= MIN_CONTRAST &&
  accentSurfaces(accent).every((s) => contrast(accent, s.colour) >= MIN_CONTRAST);

/** A couch colour as text: same hue, lightened until it clears every surface. */
export function accentFrom(colour: string): string {
  const [L, a, b] = toOklab(colour);
  const hue = Math.atan2(b, a);
  const wanted = Math.min(CHROMA_MAX, Math.hypot(a, b) * CHROMA_GAIN);
  for (let light = Math.max(L, 0.6); light <= 1; light += 0.005) {
    // Out of gamut this light: give up colour before giving up the hue.
    for (let chroma = wanted; chroma >= 0; chroma -= 0.004) {
      const rgb = fromOklab([light, chroma * Math.cos(hue), chroma * Math.sin(hue)]);
      if (!inGamut(rgb)) continue;
      const accent = toHex(rgb);
      if (passes(accent)) return accent;
      break;
    }
  }
  return '#ffffff';
}

export function deriveTrim(skin: Skin): Trim {
  const seats = skin.seats ?? (skin.seat ? [skin.seat, skin.seat, skin.seat, skin.seat] : []);
  if (seats.length !== 4) throw new Error(`couch ${skin.id}: needs a seat colour or four seats`);
  for (const colour of [skin.body, skin.base, ...seats]) channels(colour);
  return {
    id: skin.id,
    accent: accentFrom(skin.body),
    body: skin.body.toLowerCase(),
    base: skin.base.toLowerCase(),
    seats: [seats[0]!.toLowerCase(), seats[1]!.toLowerCase(), seats[2]!.toLowerCase(), seats[3]!.toLowerCase()],
    pattern: skin.pattern,
  };
}

/** A trim as the page's script carries it (unpackTrim in page.ts reads it back). */
export const packTrim = (trim: Trim): PackedTrim => [
  trim.id,
  [trim.accent, trim.body, trim.base, ...trim.seats].map((c) => c.slice(1)).join(''),
  trim.pattern,
];
