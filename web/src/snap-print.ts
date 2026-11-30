/**
 * A snap as a print: the photo on cream paper with the place stuck on its
 * corner, the winner's name and their number (a time, kills), the game and
 * how it was set up, the date, and the Long Couch mark in ink in the bottom
 * right. The room's viewer shows this same image and Save photo downloads it
 * (play.js openSnap), so what you see is what you save.
 *
 * The mark is this page's couch and LONGCOUCH style (pageBrand), as on the
 * toolbar, drawn by the clips' lockup code (clip-brand.ts). Exposed as
 * `KNCore.photobooth.print`.
 */
import { pageBrand } from './brand-pick.ts';
import { drawLockup, lockupWidth, loadBrandMark, type ClipMark } from './clip-brand.ts';

export interface PrintInfo {
  /** The shot, a JPEG data URL. */
  readonly photo: string;
  readonly name: string;
  /** Their seat (0–3), for the colour of the sticker and the bar; null for none. */
  readonly port: number | null;
  /** "1st", on the sticker; null for no sticker. */
  readonly place: string | null;
  /** The number that matters for the game: "2:21.02", "5 kills · 2 deaths". */
  readonly stat: string | null;
  /** The game and its setup, in order: ["Mario Kart 64", "VS", "Royal Raceway", "150cc"]. */
  readonly lines: readonly string[];
  /** When it was taken (ms since epoch). */
  readonly at: number;
}

/** The print's width in pixels. The photo fills it less a margin, at 4:3. */
export const PRINT_WIDTH = 1200;
const PAD = 44;
const PHOTO_W = PRINT_WIDTH - 2 * PAD;
const PHOTO_H = Math.round((PHOTO_W * 3) / 4);
/** The paper under the photo: name, details, date and mark. */
const FOOT = 268;
export const PRINT_HEIGHT = PAD + PHOTO_H + FOOT;

const PAPER = '#f4f0e6';
const INK = '#1b1d22';
const MUTED = '#5a5e66';
const FAINT = '#8a8d93';
/** The seat colours (play.css --p1 to --p4), and which take white letters. */
const SEATS = ['#e5484d', '#3b82f6', '#f5c518', '#3fb950'];
const WHITE_ON = new Set([0, 1]);
const seatColour = (port: number | null): string | undefined => (port === null ? undefined : SEATS[port]);
const DISPLAY = '"Barlow Condensed", "Arial Narrow", sans-serif';
const BODY = '"IBM Plex Sans", system-ui, sans-serif';

/** "Sat, Nov 22, 2026 · 10:57 PM", in the viewer's own words. */
export const printDate = (at: number): string => {
  const d = new Date(at);
  const day = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  return `${day} · ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
};

let mark: Promise<ClipMark | null> | null = null;
const brandMark = (): Promise<ClipMark | null> => (mark ??= loadBrandMark(pageBrand()).catch(() => null));

/** The print's two faces, loaded (the page may not have needed them yet). */
const fonts = async (): Promise<void> => {
  await Promise.all(
    [`700 64px ${DISPLAY}`, `400 32px ${BODY}`].map((font) => document.fonts?.load(font).catch(() => null)),
  );
};

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    // A saved snap comes from storage on another origin (CORS: *); without
    // this the canvas is tainted and won't export.
    if (!src.startsWith('data:')) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('photo did not load'));
    image.src = src;
  });

type G = CanvasRenderingContext2D;

/** Set the font at the largest size from `size` down to `min` that fits `text` in `width`. */
const fitFont = (g: G, text: string, font: (px: number) => string, size: number, min: number, width: number) => {
  let px = size;
  g.font = font(px);
  while (px > min && g.measureText(text).width > width) {
    px -= 2;
    g.font = font(px);
  }
};

/** The photo filling the box, cropped to it. */
const cover = (g: G, image: HTMLImageElement, x: number, y: number, w: number, h: number) => {
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  g.drawImage(image, (image.naturalWidth - sw) / 2, (image.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
};

/** "1ST" on a seat-coloured sticker, a little crooked, on the photo's top left corner. */
const sticker = (g: G, place: string, port: number | null) => {
  const text = place.toUpperCase();
  g.save();
  g.font = `700 60px ${DISPLAY}`;
  g.letterSpacing = '2px';
  const w = g.measureText(text).width + 44;
  const h = 82;
  g.translate(PAD + 28 + w / 2, PAD + 28 + h / 2);
  g.rotate((-4 * Math.PI) / 180);
  g.shadowColor = 'rgba(0, 0, 0, 0.35)';
  g.shadowBlur = 14;
  g.shadowOffsetY = 4;
  g.fillStyle = seatColour(port) ?? PAPER;
  g.beginPath();
  g.roundRect(-w / 2, -h / 2, w, h, 8);
  g.fill();
  g.shadowColor = 'transparent';
  g.fillStyle = port !== null && WHITE_ON.has(port) ? '#fff' : INK;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 0, 3);
  g.restore();
};

/** The print as a JPEG, or null when the photo won't load or there's no canvas. */
export const renderPrint = async (info: PrintInfo): Promise<Blob | null> => {
  if (typeof document === 'undefined') return null;
  const [photo, logo] = await Promise.all([loadImage(info.photo), brandMark(), fonts()]);
  const canvas = document.createElement('canvas');
  canvas.width = PRINT_WIDTH;
  canvas.height = PRINT_HEIGHT;
  const g = canvas.getContext('2d');
  if (!g) return null;

  g.fillStyle = PAPER;
  g.fillRect(0, 0, PRINT_WIDTH, PRINT_HEIGHT);
  cover(g, photo, PAD, PAD, PHOTO_W, PHOTO_H);
  g.strokeStyle = 'rgba(0, 0, 0, 0.12)';
  g.lineWidth = 2;
  g.strokeRect(PAD + 1, PAD + 1, PHOTO_W - 2, PHOTO_H - 2);
  if (info.place) sticker(g, info.place, info.port);

  // The name, its seat bar under it, and their number at the right.
  const nameY = PAD + PHOTO_H + 100;
  g.textBaseline = 'alphabetic';
  g.letterSpacing = '1px';
  let statW = 0;
  if (info.stat) {
    g.font = `700 60px ${DISPLAY}`;
    fitFont(g, info.stat, (px) => `700 ${px}px ${DISPLAY}`, 60, 36, PHOTO_W * 0.45);
    statW = Math.min(g.measureText(info.stat).width, PHOTO_W * 0.45);
    g.fillStyle = MUTED;
    g.textAlign = 'right';
    g.fillText(info.stat, PAD + PHOTO_W, nameY, PHOTO_W * 0.45);
  }
  const name = info.name.toUpperCase();
  g.letterSpacing = '3px';
  // Past the smallest size a name still too long is squeezed into its space (maxWidth), never over the stat.
  const nameW = PHOTO_W - statW - 48;
  fitFont(g, name, (px) => `700 ${px}px ${DISPLAY}`, 92, 48, nameW);
  g.fillStyle = INK;
  g.textAlign = 'left';
  g.fillText(name, PAD, nameY, nameW);
  g.letterSpacing = '0px';
  g.fillStyle = seatColour(info.port) ?? MUTED;
  g.beginPath();
  g.roundRect(PAD, nameY + 18, 120, 8, 4);
  g.fill();

  // The game and its setup; then the date, beside the mark.
  const details = info.lines.filter(Boolean).join(' · ');
  g.fillStyle = MUTED;
  fitFont(g, details, (px) => `400 ${px}px ${BODY}`, 32, 22, PHOTO_W);
  g.fillText(details, PAD, nameY + 82, PHOTO_W);

  const markH = 46;
  const markMax = PHOTO_W * 0.42;
  const markW = logo ? lockupWidth(logo, markH, markMax) : 0;
  const lastY = nameY + 134;
  if (logo) drawLockup(g, logo, PAD + PHOTO_W - markW, lastY - 14, markH, markMax, INK);
  const date = printDate(info.at);
  g.fillStyle = FAINT;
  fitFont(g, date, (px) => `400 ${px}px ${BODY}`, 26, 18, PHOTO_W - markW - 32);
  g.fillText(date, PAD, lastY, PHOTO_W - markW - 32);

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
};
