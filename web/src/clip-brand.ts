import { type BrandPick, type PickInput, pickBrand, randomFraction, validPick, wordmarkById } from './brand-pick.ts';
import { COUCHES } from './couch-data.ts';
import fallback from '../../front/gate/couch-fallback.webp';

/** Where the couch sits inside its 640 x 400 still. */
const COUCH_BOX = { x: 73, y: 24, w: 496, h: 327, imageW: 640 } as const;
/** Space between the couch and the word, in couch heights (as on the pages). */
const GAP = 0.3;

export type ClipWord = {
  id: string;
  width: number;
  ink: number;
  under: number;
  layers: { fill: string; path: Path2D }[];
};
type WordFile = { ink: number; layers: { fill: string; d: string }[] };
export type ClipMark = { couchId: number; styleId: string; bitmap: ImageBitmap; word: ClipWord | null };

/**
 * Choose before encoding starts, so every frame in the rolling buffer agrees.
 * Without a preferred pick, a fresh one that looks unlike `avoid` (the last
 * clip's): another couch, and a LONGCOUCH in another face.
 */
export function recordingBrand(preferred: PickInput, random: () => number, avoid?: PickInput): BrandPick {
  const kept = validPick(preferred);
  if (kept) return kept;
  const last = validPick(avoid);
  const lastFace = last ? wordmarkById(last.styleId)?.face : undefined;
  let pick = pickBrand(random);
  for (let tries = 0; last && tries < 20; tries++) {
    if (pick.couchId !== last.couchId && wordmarkById(pick.styleId)?.face !== lastFace) break;
    pick = pickBrand(random);
  }
  return pick;
}

function sameOrigin(url: string, signal: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'GET',
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'force-cache',
    signal,
  }).then((response) => {
    if (!response.ok) throw new Error(`Brand artwork unavailable: ${url}`);
    return response;
  });
}

async function loadWord(styleId: string, signal: AbortSignal): Promise<ClipWord | null> {
  const style = wordmarkById(styleId);
  if (!style) return null;
  try {
    // SAFETY: a content-hashed file scripts/build-web.mjs writes from wordmarks.json; checked below.
    const data = (await (await sameOrigin(style.layers, signal)).json()) as WordFile;
    if (!(data.ink > 0) || !Array.isArray(data.layers)) return null;
    return {
      id: style.id,
      width: style.width,
      ink: data.ink,
      under: style.under,
      layers: data.layers.map((layer) => ({ fill: layer.fill, path: new Path2D(layer.d) })),
    };
  } catch {
    // Without the word the strip falls back to the title in the display face.
    return null;
  }
}

/** Only static artwork is requested. Recorded pictures and sound never enter this helper. */
export async function loadBrandMark(preferred: PickInput, avoid?: PickInput): Promise<ClipMark> {
  const pick = recordingBrand(preferred, randomFraction, avoid);
  const couch = COUCHES.find((entry) => entry.id === pick.couchId) ?? COUCHES[0];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const wordLoad = loadWord(pick.styleId, controller.signal);
    let couchId = couch.id;
    let bitmap: ImageBitmap;
    try {
      const url = couch.poster.replace('/gate/couch/', '/static/couch/');
      bitmap = await createImageBitmap(await (await sameOrigin(url, controller.signal)).blob());
    } catch {
      // An offline or missing artwork request still leaves a couch in the MP4.
      couchId = 1;
      bitmap = await createImageBitmap(new Blob([fallback], { type: 'image/webp' }));
    }
    return { couchId, styleId: pick.styleId, bitmap, word: await wordLoad };
  } finally {
    clearTimeout(timeout);
  }
}

type Context2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** How tall the lockup is drawn: maxHeight, unless it has to shrink to fit maxWidth. */
const lockupHeight = (mark: ClipMark, maxHeight: number, maxWidth: number): number =>
  Math.min(maxHeight, maxWidth / (COUCH_BOX.w / COUCH_BOX.h + (mark.word ? GAP + mark.word.width : 0)));

/** The width drawLockup will draw, to place it before drawing (right-aligned on a print). */
export function lockupWidth(mark: ClipMark, maxHeight: number, maxWidth: number): number {
  const height = lockupHeight(mark, maxHeight, maxWidth);
  return (height * COUCH_BOX.w) / COUCH_BOX.h + (mark.word ? GAP * height + mark.word.width * height : 0);
}

/**
 * The lockup at (x, centred on midY): the couch, then LONGCOUCH with its
 * letters as tall as the couch. The couch is maxHeight tall unless the
 * lockup has to shrink to fit maxWidth (the wide styles). Returns the width
 * drawn, not counting the drop or outline that hangs past the letters.
 *
 * With `ink`, only the letters, in that colour, without the drop or outline
 * under them: the styles are made for dark ground, and a light paper print
 * wants them printed, not glowing (snap-print.ts).
 */
export function drawLockup(
  g: Context2D,
  mark: ClipMark,
  x: number,
  midY: number,
  maxHeight: number,
  maxWidth: number,
  ink?: string,
): number {
  const height = lockupHeight(mark, maxHeight, maxWidth);
  const top = midY - height / 2;
  const couchW = (height * COUCH_BOX.w) / COUCH_BOX.h;
  const s = mark.bitmap.width / COUCH_BOX.imageW;
  g.drawImage(mark.bitmap, COUCH_BOX.x * s, COUCH_BOX.y * s, COUCH_BOX.w * s, COUCH_BOX.h * s, x, top, couchW, height);
  const word = mark.word;
  if (!word) return couchW;
  const wordX = x + couchW + GAP * height;
  g.save();
  g.translate(wordX, top);
  g.scale(height / word.ink, height / word.ink);
  const layers = ink ? word.layers.slice(word.under) : word.layers;
  for (const layer of layers) {
    g.fillStyle = ink ?? layer.fill;
    g.fill(layer.path);
  }
  g.restore();
  return couchW + GAP * height + word.width * height;
}
