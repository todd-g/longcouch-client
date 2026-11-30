/**
 * clips-worker.js — the clip buffer, off the page's main thread.
 *
 * While a game runs it draws a vertical 720x1280 frame 30 times a second
 * (longcouch.com, the game under it, everyone's faces below that, the
 * branding at the bottom: a crew's own row, then Longcouch's, for a crew),
 * encodes it to H.264 with sound (AAC, else Opus), and keeps only the last
 * KEEP_US of encoded chunks. "Save clip" turns the CLIP_US before the press
 * (from a keyframe, ending at the press) into an MP4, with a small JPEG of the
 * frame at the press for the clip's thumbnail. The buffer stays in this
 * worker's memory; only a saved clip leaves it (clips.js downloads it and
 * clips-upload.js keeps it privately for whoever saved it).
 *
 * clips.js (the page side) sends:
 *   {type:'start', branding, crest, brand, avoid} once per game; crest: an ImageBitmap or null;
 *     brand: the page's {couchId, styleId}, so the first clip matches the page;
 *     avoid: the last clip's {couchId, styleId}, when brand is null (a later game)
 *   {type:'source', id, readable | track}  a picture (the game, or one face): a stream of VideoFrames
 *   {type:'drop', id}                      that picture is gone
 *   {type:'audio', readable | track | port} the clip's sound (game + voices, mixed on the page);
 *                                          port: PCM from clips-audio-worklet.js
 *   {type:'scene', split, seats}           who sits where; seats[i]: {name, face, talking} | null
 *   {type:'purge'}                         forget what's kept (someone left clips)
 *   {type:'clip', id, at}                  the clip ending at `at` (epoch ms, the press); answers
 *                                          {type:'grab', bitmap} right away (the game's picture
 *                                          then, for the page's animation), then {type:'clip', ...}
 *   {type:'frame', overlay}                a PNG of the frame as it is now (overlay: the safe zone)
 *   {type:'stats'}                         counters, for tests and the console
 * and hears back {type:'ready'|'grab'|'clip'|'clip-failed'|'frame'|'stats'|'error', ...}.
 *
 * On the page, sources arrive as ReadableStreams from MediaStreamTrackProcessor
 * (Chrome has it on the page only); where the page lacks it (Safari), the
 * track itself is transferred and read here.
 */
'use strict';

importScripts('/static/vendor/mp4-muxer.min.js');
importScripts('/static/couch-brand.js');

// The layout below is in 1080x1920 units (Reels' and TikTok's own frame);
// the video is encoded at 720x1280, the same picture at two thirds the size.
// That's sharp on a phone and costs well under half the drawing and encoding.
const W = 1080;
const H = 1920;
const OUT_W = 720;
const OUT_H = 1280;
const SCALE = OUT_W / W;
const FPS = 30;
const FRAME_US = 1e6 / FPS;
const KEY_EVERY_US = 1e6; // a keyframe about every second: where a clip can start
const KEEP_US = 25e6;
const CLIP_US = 20e6;
const FLUSH_WAIT_MS = 600; // longest wait for the encoder to hand over the frame at the press
const THUMB = { w: 360, h: 640, quality: 0.82 };
const GRAB_MAX_W = 960; // the picture the page animates: no bigger than it's shown
const VIDEO_BITRATE = 4e6;
const AUDIO_BITRATE = 128000;
const MAX_ENCODE_QUEUE = 6; // past this the encoder is behind: drop a frame rather than pile up
const AUDIO_SLACK_US = 250000; // audio this far off the wall clock is re-lined up
const PURGE_AUDIO_MARGIN_US = 300000;

// Instagram Reels and TikTok cover the top ~220 px, the bottom ~400 px, and
// the right ~120 px of the lower half with their own buttons and captions.
const SAFE = { top: 220, bottom: H - 400, rightLower: W - 120 };

// Where things go. The game sits wholly in the upper half's safe band, so the
// right-edge buttons (lower half) never cover it; faces and branding stay left
// of those buttons.
const SITE = { y: 242, text: 'longcouch.com' }; // a small line above the game, centred
const GAME = { x: 76, y: 264, w: 928, h: 696 };
const STRIP_W = SAFE.rightLower - 60 - 24;
const FACES = { x: 60, y: 984, w: STRIP_W, h: 400 };
const BRAND = { x: 60, y: 1404, w: STRIP_W, h: 104 };
// A crew's clip has two rows under the faces: the crew's own (crest, name,
// subtitle), then the Longcouch lockup. The faces give up the room for it.
const CREW = {
  faces: { x: 60, y: 984, w: STRIP_W, h: 340 },
  brand: { x: 60, y: 1340, w: STRIP_W, h: 96 },
  lockup: { x: 60, y: 1460, w: STRIP_W, h: 56 },
};
const GAP = 16;
const RADIUS = 18;

const SEAT_COLORS = ['#e5484d', '#3b82f6', '#f5c518', '#3fb950'];
const INK = { bg: '#0e1218', bg2: '#151b25', line: '#242c39', text: '#e8ecf1', muted: '#8b95a5' };
const DISPLAY = "'Barlow Condensed', 'Arial Narrow', sans-serif";
const BODY = "'IBM Plex Sans', system-ui, sans-serif";

const FONTS = [
  ['Barlow Condensed', '/static/fonts/barlow-condensed-600-latin.woff2', { weight: '600' }],
  ['Barlow Condensed', '/static/fonts/barlow-condensed-700-latin.woff2', { weight: '700' }],
  ['IBM Plex Sans', '/static/fonts/ibm-plex-sans-var-latin.woff2', { weight: '400 600' }],
];

let running = false;
let branding = null;
let crest = null;
let layout = { faces: FACES, brand: BRAND, lockup: null }; // CREW's when it's a crew's clip
let couchMark = null; // couch and LONGCOUCH style: one per clip, a new one after each clip is saved
let canvas = null;
let ctx = null;
let under = null; // background, branding, name cards: redrawn when the scene changes
let over = null; // borders and labels on top of the pictures
let scene = { split: 'rows', seats: [null, null, null, null] };
let tiles = []; // [{seat, x, y, w, h, face, name}]
let sceneKey = '';

const sources = new Map(); // id -> { frame, reader, track }

let videoEncoder = null;
let videoConfig = null;
let videoMeta = null;
let audioEncoder = null;
let audioConfig = null;
let audioMeta = null;
let audioState = 'none'; // none | configuring | on | off
let audioClock = null; // µs on this worker's clock where the next sample belongs
let audioFormat = null; // { sampleRate, channels }

let video = []; // { data, key, ts, dur }
let audio = []; // { data, ts, dur }
let lastKeyAt = -Infinity;
let forceKey = true;
let purgedAt = -Infinity; // nothing encoded from before this (µs) is kept
let brandFrom = -Infinity; // µs: when couchMark took over; a clip starts no earlier, so it shows one brand
let tickBase = 0;
let clipping = false;

const stats = {
  composed: 0,
  encoded: 0,
  dropped: 0,
  maxQueue: 0,
  audioChunks: 0,
  audioGaps: 0,
  audioDrops: 0,
  composeMs: 0,
};

const nowUs = () => performance.now() * 1000;
const post = (msg, transfer) => self.postMessage(msg, transfer || []);
const fail = (message) => post({ type: 'error', message: String(message) });

// ── Fonts ────────────────────────────────────────────────────────────────

const loadFonts = async () => {
  if (!self.fonts || typeof FontFace !== 'function') return;
  await Promise.all(
    FONTS.map(async ([family, url, desc]) => {
      try {
        self.fonts.add(await new FontFace(family, `url(${url})`, desc).load());
      } catch (_) {}
    }),
  );
};

// ── Layout ───────────────────────────────────────────────────────────────

const occupied = () => scene.seats.map((s, i) => (s ? i : -1)).filter((i) => i >= 0);

// Faces mirror the game's split (faces.js's SPLITS): a four-way split gets a
// 2x2 grid in the same corners, Smash's strip a row, two players side by
// side (P1 left), one player one big tile.
const layoutTiles = () => {
  const seats = occupied();
  const n = seats.length;
  if (!n) return [];
  const quad = (scene.split === 'quad' || scene.split === 'quadLow') && seats.some((s) => s >= 2);
  let cells; // [{seat, col, row}]
  let cols;
  let rows;
  let aspect = 4 / 3;
  if (quad) {
    cols = 2;
    rows = 2;
    aspect = 3 / 2; // a little wider than the camera, to stay large in two rows
    cells = seats.map((seat) => ({ seat, col: seat % 2, row: seat >> 1 }));
  } else {
    cols = n;
    rows = 1;
    cells = seats.map((seat, i) => ({ seat, col: i, row: 0 }));
  }
  const box = layout.faces;
  let w = (box.w - GAP * (cols - 1)) / cols;
  let h = w / aspect;
  const maxH = (box.h - GAP * (rows - 1)) / rows;
  if (h > maxH) {
    h = maxH;
    w = h * aspect;
  }
  w = Math.floor(w);
  h = Math.floor(h);
  const blockW = cols * w + (cols - 1) * GAP;
  const blockH = rows * h + (rows - 1) * GAP;
  const x0 = Math.round(box.x + (box.w - blockW) / 2);
  const y0 = Math.round(box.y + (box.h - blockH) / 2);
  return cells.map(({ seat, col, row }) => ({
    seat,
    x: x0 + col * (w + GAP),
    y: y0 + row * (h + GAP),
    w,
    h,
    face: scene.seats[seat]?.face || null,
    name: scene.seats[seat]?.name || `Player ${seat + 1}`,
  }));
};

// ── Drawing helpers ──────────────────────────────────────────────────────

const rounded = (g, x, y, w, h, r) => {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
};

const mix = (hex, amount, base = INK.bg2) => {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const a = p(hex);
  const b = p(base);
  return `rgb(${a.map((v, i) => Math.round(v * amount + b[i] * (1 - amount))).join(',')})`;
};

const fitText = (g, text, maxW, weight, size, family, min = 14) => {
  let s = size;
  g.font = `${weight} ${s}px ${family}`;
  while (s > min && g.measureText(text).width > maxW) {
    s -= 2;
    g.font = `${weight} ${s}px ${family}`;
  }
  if (g.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && g.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
};

// The part of a w x h source that fills a box of the given aspect, centered.
const coverCrop = (sw, sh, aspect) => {
  if (sw / sh > aspect) {
    const cw = sh * aspect;
    return [(sw - cw) / 2, 0, cw, sh];
  }
  const ch = sw / aspect;
  return [0, (sh - ch) / 2, sw, ch];
};

// ── Branding ─────────────────────────────────────────────────────────────

/**
 * The branding strip under the faces: crest (optional), title, subtitle, couch.
 * branding: {title, subtitle, colors: {primary, secondary}}; crest: an
 * ImageBitmap (the page rasterizes branding.crestSvg) or null. A crew's
 * name, "Est. '04", its two colours and its crest plug in here unchanged.
 */
const isLongcouchTitle = (brand) => /^long\s*couch$/i.test(String(brand?.title || ''));

const drawBranding = (g, box, brand, mark) => {
  const primary = brand?.colors?.primary || '#5aa8ff';
  const secondary = brand?.colors?.secondary || INK.text;
  let x = box.x;
  const midY = box.y + box.h / 2;
  const isLongcouch = !mark && isLongcouchTitle(brand);
  // Long Couch's own strip is the lockup: the couch, then LONGCOUCH as tall as the couch.
  // A crew's strip is the crew's alone; the lockup gets the row under it (drawUnder).
  const lockup = isLongcouch && couchMark?.word;
  const right = box.x + box.w;
  if (lockup) {
    // At most ~60% of the strip, leaving the rest for the subtitle.
    x += LongcouchClipBrand.drawLockup(g, couchMark, x, midY, Math.round(box.h * 0.84), box.w * 0.6) + 26;
  } else if (isLongcouch && couchMark) {
    const couchW = box.h * (couchMark.bitmap.width / couchMark.bitmap.height);
    g.drawImage(couchMark.bitmap, x, box.y, couchW, box.h);
    x += couchW + 20;
  }
  if (mark) {
    const mh = Math.min(box.h, 96);
    const scale = Math.min(mh / mark.height, 112 / mark.width);
    const mw = mark.width * scale;
    g.drawImage(mark, x, midY - (mark.height * scale) / 2, mw, mark.height * scale);
    x += mw + 22;
  }
  if (!lockup) {
    const title = String(brand?.title || '');
    // Centred on the strip, however far fitText had to shrink it.
    g.textBaseline = 'middle';
    g.fillStyle = secondary;
    const titleText = fitText(g, title, (right - x) * 0.45, 700, 92, DISPLAY, 32);
    g.fillText(titleText, x, midY + 2);
    g.textBaseline = 'alphabetic';
    x += g.measureText(titleText).width + 26;
  }
  // The subtitle, on up to two lines; a trailing web address in the primary colour.
  const sub = String(brand?.subtitle || '');
  if (!sub) return;
  const room = Math.max(1, right - x);
  g.font = `400 34px ${BODY}`;
  const m = sub.match(/^(.*?)(\s*\b[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?)$/i);
  const lead = m ? m[1].trim() : sub;
  const link = m ? m[2].trim() : '';
  if (!link) {
    g.fillStyle = INK.muted;
    g.fillText(fitText(g, sub, room, 400, 34, BODY, 20), x, midY + 12);
    return;
  }
  g.font = `400 34px ${BODY}`;
  const leadW = g.measureText(`${lead} `).width;
  g.font = `600 34px ${BODY}`;
  if (leadW + g.measureText(link).width <= room) {
    // One line: the address in the primary colour.
    g.font = `400 34px ${BODY}`;
    g.fillStyle = INK.muted;
    g.fillText(lead, x, midY + 12);
    g.font = `600 34px ${BODY}`;
    g.fillStyle = primary;
    g.fillText(link, x + leadW, midY + 12);
    return;
  }
  // Two lines, set close: one block, centred on the strip.
  g.fillStyle = INK.muted;
  g.fillText(fitText(g, lead, room, 400, 32, BODY, 20), x, midY - 3);
  g.fillStyle = primary;
  g.fillText(fitText(g, link, room, 600, 36, BODY, 20), x, midY + 31);
};

// ── Layers ───────────────────────────────────────────────────────────────

const drawUnder = () => {
  const g = under.getContext('2d');
  const primary = branding?.colors?.primary || '#5aa8ff';
  g.clearRect(0, 0, W, H);
  // Background: the site's dark ink, lit faintly from behind the game.
  g.fillStyle = INK.bg;
  g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W / 2, GAME.y + GAME.h / 2, 80, W / 2, GAME.y + GAME.h / 2, 900);
  glow.addColorStop(0, mix(primary, 0.22, INK.bg));
  glow.addColorStop(1, INK.bg);
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);
  // The game's frame (the picture covers its inside).
  g.fillStyle = '#000';
  rounded(g, GAME.x, GAME.y, GAME.w, GAME.h, RADIUS);
  g.fill();
  // Name cards: what shows wherever a face doesn't.
  for (const t of tiles) {
    const color = SEAT_COLORS[t.seat];
    g.fillStyle = mix(color, 0.28);
    rounded(g, t.x, t.y, t.w, t.h, RADIUS);
    g.fill();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.font = `700 ${Math.round(t.h * 0.14)}px ${DISPLAY}`;
    g.fillText(`P${t.seat + 1}`, t.x + t.w / 2, t.y + t.h * 0.34);
    g.fillStyle = INK.text;
    const name = fitText(g, t.name, t.w - 36, 700, Math.round(t.h * 0.22), DISPLAY, 18);
    g.fillText(name, t.x + t.w / 2, t.y + t.h * 0.58);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
  }
  // The address, small, just above the game.
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `600 28px ${BODY}`;
  g.fillStyle = primary;
  g.fillText(SITE.text, W / 2, SITE.y);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  drawBranding(g, layout.brand, branding, crest);
  if (layout.lockup && couchMark) {
    const b = layout.lockup;
    LongcouchClipBrand.drawLockup(g, couchMark, b.x, b.y + b.h / 2, b.h, b.w * 0.6);
  }
};

const drawOver = () => {
  const g = over.getContext('2d');
  g.clearRect(0, 0, W, H);
  g.lineWidth = 2;
  g.strokeStyle = INK.line;
  rounded(g, GAME.x + 1, GAME.y + 1, GAME.w - 2, GAME.h - 2, RADIUS);
  g.stroke();
  for (const t of tiles) {
    const color = SEAT_COLORS[t.seat];
    g.lineWidth = 4;
    g.strokeStyle = color;
    rounded(g, t.x + 2, t.y + 2, t.w - 4, t.h - 4, RADIUS - 2);
    g.stroke();
    if (!t.face) continue; // the name card already says who
    // A label on the face: "P1 Name".
    const size = Math.max(22, Math.min(32, Math.round(t.h * 0.1)));
    g.font = `700 ${size}px ${DISPLAY}`;
    const tag = `P${t.seat + 1}`;
    const tagW = g.measureText(tag).width;
    const name = fitText(g, t.name, t.w - 56 - tagW, 600, size, DISPLAY, 16);
    g.font = `600 ${size}px ${DISPLAY}`;
    const nameW = g.measureText(name).width;
    const padX = 12;
    const pillH = size + 14;
    const pillW = padX * 2 + tagW + 8 + nameW;
    const px = t.x + 12;
    const py = t.y + t.h - 12 - pillH;
    g.fillStyle = 'rgba(8, 11, 16, 0.72)';
    rounded(g, px, py, pillW, pillH, 8);
    g.fill();
    g.textBaseline = 'middle';
    g.font = `700 ${size}px ${DISPLAY}`;
    g.fillStyle = color;
    g.fillText(tag, px + padX, py + pillH / 2 + 1);
    g.font = `600 ${size}px ${DISPLAY}`;
    g.fillStyle = INK.text;
    g.fillText(name, px + padX + tagW + 8, py + pillH / 2 + 1);
    g.textBaseline = 'alphabetic';
  }
};

const setScene = (next) => {
  scene = { split: String(next.split || 'rows'), seats: (next.seats || []).slice(0, 4) };
  while (scene.seats.length < 4) scene.seats.push(null);
  const key = JSON.stringify([scene.split, scene.seats.map((s) => (s ? [s.name, s.face] : null))]);
  if (key === sceneKey || !under) return;
  sceneKey = key;
  tiles = layoutTiles();
  drawUnder();
  drawOver();
};

// ── Compose ──────────────────────────────────────────────────────────────

const drawCover = (frame, box, aspect) => {
  const [sx, sy, sw, sh] = coverCrop(frame.displayWidth, frame.displayHeight, aspect);
  ctx.save();
  rounded(ctx, box.x, box.y, box.w, box.h, RADIUS);
  ctx.clip();
  ctx.drawImage(frame, sx, sy, sw, sh, box.x, box.y, box.w, box.h);
  ctx.restore();
};

const compose = () => {
  const t0 = performance.now();
  ctx.drawImage(under, 0, 0, W, H);
  const game = sources.get('game')?.frame;
  if (game) drawCover(game, GAME, 4 / 3);
  for (const t of tiles) {
    const frame = t.face ? sources.get(t.face)?.frame : null;
    if (frame) drawCover(frame, t, t.w / t.h);
  }
  ctx.drawImage(over, 0, 0, W, H);
  // Whoever's talking glows in their colour.
  for (const t of tiles) {
    if (!scene.seats[t.seat]?.talking) continue;
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 10;
    ctx.strokeStyle = SEAT_COLORS[t.seat];
    rounded(ctx, t.x - 3, t.y - 3, t.w + 6, t.h + 6, RADIUS + 3);
    ctx.stroke();
    ctx.restore();
  }
  stats.composed++;
  stats.composeMs += performance.now() - t0;
};

const encodeFrame = (ts) => {
  if (videoEncoder?.state !== 'configured') return;
  stats.maxQueue = Math.max(stats.maxQueue, videoEncoder.encodeQueueSize);
  if (videoEncoder.encodeQueueSize > MAX_ENCODE_QUEUE) {
    stats.dropped++;
    return;
  }
  const key = forceKey || ts - lastKeyAt >= KEY_EVERY_US;
  const frame = new VideoFrame(canvas, { timestamp: Math.round(ts), duration: Math.round(FRAME_US) });
  try {
    videoEncoder.encode(frame, { keyFrame: key });
    if (key) {
      lastKeyAt = ts;
      forceKey = false;
    }
  } finally {
    frame.close();
  }
};

// On a fixed 30 fps grid, so timer slop never accumulates. A late tick
// skips the slots it missed rather than catching up in a burst: bursts are
// what back up the encoder.
const tick = () => {
  if (!running) return;
  try {
    compose();
    encodeFrame(nowUs());
  } catch (e) {
    fail(`compose: ${e?.message || e}`);
  }
  const now = performance.now();
  const slot = 1000 / FPS;
  const next = tickBase + (Math.floor((now - tickBase) / slot) + 1) * slot;
  setTimeout(tick, Math.max(1, next - now));
};

// ── Encoded chunks ───────────────────────────────────────────────────────

const copyChunk = (chunk) => {
  const data = new Uint8Array(chunk.byteLength);
  chunk.copyTo(data);
  return data;
};

const copyConfig = (cfg) => {
  if (!cfg) return null;
  const out = { ...cfg };
  if (cfg.description) {
    const src =
      cfg.description instanceof ArrayBuffer
        ? new Uint8Array(cfg.description)
        : new Uint8Array(cfg.description.buffer, cfg.description.byteOffset, cfg.description.byteLength);
    out.description = src.slice();
  }
  return out;
};

const prune = () => {
  if (clipping) return; // a clip in the making reads these
  const last = video[video.length - 1];
  if (!last) return;
  const cutoff = last.ts - KEEP_US;
  // Keep whole groups: drop up to the last keyframe at or before the cutoff.
  let cut = 0;
  for (let i = 0; i < video.length && video[i].ts <= cutoff; i++) if (video[i].key) cut = i;
  if (cut > 0) video.splice(0, cut);
  const start = video[0]?.ts ?? 0;
  let a = 0;
  while (a < audio.length && audio[a].ts + audio[a].dur < start - 500000) a++;
  if (a) audio.splice(0, a);
};

const onVideoChunk = (chunk, meta) => {
  if (meta?.decoderConfig) videoMeta = { decoderConfig: copyConfig(meta.decoderConfig) };
  const key = chunk.type === 'key';
  if (chunk.timestamp < purgedAt) return; // was in the encoder when someone left clips
  if (!video.length && !key) return; // a buffer starts at a keyframe
  video.push({ data: copyChunk(chunk), key, ts: chunk.timestamp, dur: chunk.duration || FRAME_US });
  stats.encoded++;
  prune();
};

const onAudioChunk = (chunk, meta) => {
  if (meta?.decoderConfig) audioMeta = { decoderConfig: copyConfig(meta.decoderConfig) };
  // Sound is stamped when it reaches this worker, a little after it was heard:
  // keep a margin past the purge so none from before it slips through.
  if (chunk.timestamp < purgedAt + PURGE_AUDIO_MARGIN_US) return;
  audio.push({ data: copyChunk(chunk), ts: chunk.timestamp, dur: chunk.duration || 0 });
  stats.audioChunks++;
};

const pickVideoConfig = async () => {
  // High profile first; level 5.0 covers 720x1280 at 30 fps with room to spare.
  for (const codec of ['avc1.640032', 'avc1.640028', 'avc1.4d0032', 'avc1.42e032']) {
    for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
      const cfg = {
        codec,
        width: OUT_W,
        height: OUT_H,
        bitrate: VIDEO_BITRATE,
        framerate: FPS,
        hardwareAcceleration,
        latencyMode: 'realtime', // keeps each frame's encode short and steady
        avc: { format: 'avc' },
      };
      try {
        if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg;
      } catch (_) {}
    }
  }
  return null;
};

const startVideo = async () => {
  videoConfig = await pickVideoConfig();
  if (!videoConfig) throw new Error('This browser cannot encode H.264 video.');
  videoEncoder = new VideoEncoder({
    output: onVideoChunk,
    error: (e) => {
      // A hardware encoder can give out; one retry in software, then give up.
      if (running && videoConfig?.hardwareAcceleration === 'prefer-hardware') {
        videoConfig = { ...videoConfig, hardwareAcceleration: 'no-preference' };
        try {
          videoEncoder = new VideoEncoder({
            output: onVideoChunk,
            error: (e2) => fail(`video encoder: ${e2?.message}`),
          });
          videoEncoder.configure(videoConfig);
          forceKey = true;
          return;
        } catch (_) {}
      }
      fail(`video encoder: ${e?.message || e}`);
    },
  });
  videoEncoder.configure(videoConfig);
};

// ── Audio ────────────────────────────────────────────────────────────────

const startAudioEncoder = async (sampleRate, channels) => {
  audioState = 'configuring';
  for (const codec of ['mp4a.40.2', 'opus']) {
    const cfg = { codec, sampleRate, numberOfChannels: channels, bitrate: AUDIO_BITRATE };
    try {
      if (!(await AudioEncoder.isConfigSupported(cfg)).supported) continue;
      audioEncoder = new AudioEncoder({
        output: onAudioChunk,
        error: (e) => {
          audioState = 'off';
          post({ type: 'warn', message: `audio encoder: ${e?.message || e}` });
        },
      });
      audioEncoder.configure(cfg);
      audioConfig = cfg;
      audioState = 'on';
      return;
    } catch (_) {}
  }
  audioState = 'off';
  post({ type: 'warn', message: 'No AAC or Opus encoder: clips will be silent.' });
};

const planar = (data) => {
  const n = data.numberOfFrames;
  const ch = data.numberOfChannels;
  const out = new Float32Array(n * ch);
  try {
    for (let c = 0; c < ch; c++) data.copyTo(out.subarray(c * n, (c + 1) * n), { planeIndex: c, format: 'f32-planar' });
    return out;
  } catch (_) {}
  // No format conversion here: read what it is.
  if (data.format === 'f32') {
    const inter = new Float32Array(n * ch);
    data.copyTo(inter, { planeIndex: 0 });
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) out[c * n + i] = inter[i * ch + c];
    return out;
  }
  if (data.format === 'f32-planar') {
    for (let c = 0; c < ch; c++) data.copyTo(out.subarray(c * n, (c + 1) * n), { planeIndex: c });
    return out;
  }
  return null;
};

const encodeAudio = (samples, frames, ts) => {
  const { sampleRate, channels } = audioFormat;
  const data = new AudioData({
    format: 'f32-planar',
    sampleRate,
    numberOfFrames: frames,
    numberOfChannels: channels,
    timestamp: Math.round(ts),
    data: samples,
  });
  try {
    audioEncoder.encode(data);
  } finally {
    data.close();
  }
};

// Sound is stamped by counting samples from where it lined up with this
// worker's clock, so the encoder sees one unbroken stream. A stall (no sound
// for a while) is filled with silence; a clock that ran ahead drops input.
// samples: planar Float32 (channels x n), or a function that makes them.
const feedAudio = (samples, n, sampleRate, ch) => {
  if (!running || audioState === 'off') return;
  if (!audioFormat) {
    audioFormat = { sampleRate, channels: Math.min(2, ch) };
    startAudioEncoder(audioFormat.sampleRate, audioFormat.channels);
    return;
  }
  if (audioState !== 'on' || audioEncoder?.state !== 'configured') return;
  if (sampleRate !== audioFormat.sampleRate) return;
  const durUs = (n / audioFormat.sampleRate) * 1e6;
  const arrived = nowUs();
  if (audioClock === null) audioClock = arrived - durUs;
  const lead = arrived - (audioClock + durUs);
  if (lead > AUDIO_SLACK_US) {
    // Silence for the gap, a tenth of a second at a time.
    stats.audioGaps++;
    let gapFrames = Math.round((lead / 1e6) * audioFormat.sampleRate);
    const step = Math.round(audioFormat.sampleRate / 10);
    while (gapFrames > 0) {
      const f = Math.min(step, gapFrames);
      encodeAudio(new Float32Array(f * audioFormat.channels), f, audioClock);
      audioClock += (f / audioFormat.sampleRate) * 1e6;
      gapFrames -= f;
    }
  } else if (lead < -AUDIO_SLACK_US) {
    stats.audioDrops++;
    return;
  }
  if (typeof samples === 'function') samples = samples();
  if (!samples) return;
  if (ch !== audioFormat.channels) {
    // More channels than we encode: keep the first ones. Mono: copy it to both.
    const out = new Float32Array(n * audioFormat.channels);
    for (let c = 0; c < audioFormat.channels; c++)
      out.set(samples.subarray(Math.min(c, ch - 1) * n, (Math.min(c, ch - 1) + 1) * n), c * n);
    samples = out;
  }
  encodeAudio(samples, n, audioClock);
  audioClock += durUs;
};

const onAudioData = (data) => {
  try {
    feedAudio(() => planar(data), data.numberOfFrames, data.sampleRate, data.numberOfChannels);
  } catch (e) {
    post({ type: 'warn', message: `audio: ${e?.message || e}` });
  } finally {
    data.close();
  }
};

// From clips-audio-worklet.js (Safari): {samples, frames, sampleRate}, two channels planar.
const onAudioPcm = (msg) => {
  try {
    feedAudio(msg.samples, msg.frames, msg.sampleRate, 2);
  } catch (e) {
    post({ type: 'warn', message: `audio: ${e?.message || e}` });
  }
};

// ── Sources ──────────────────────────────────────────────────────────────

const readableOf = (msg) => {
  if (msg.readable) return { readable: msg.readable, track: null };
  if (msg.track && typeof MediaStreamTrackProcessor === 'function') {
    return { readable: new MediaStreamTrackProcessor({ track: msg.track }).readable, track: msg.track };
  }
  return null;
};

const dropSource = (id) => {
  const src = sources.get(id);
  if (!src) return;
  sources.delete(id);
  src.reader?.cancel().catch(() => {});
  src.track?.stop?.();
  src.frame?.close();
};

const addSource = async (msg) => {
  dropSource(msg.id);
  const got = readableOf(msg);
  if (!got) return;
  const src = { frame: null, reader: got.readable.getReader(), track: got.track, frames: 0 };
  sources.set(msg.id, src);
  try {
    for (;;) {
      const { value, done } = await src.reader.read();
      if (done) break;
      if (sources.get(msg.id) !== src) {
        value.close();
        break;
      }
      // Only the newest picture is kept: the compose loop draws whatever's latest.
      src.frame?.close();
      src.frame = value;
      src.frames++;
    }
  } catch (_) {}
  if (sources.get(msg.id) === src) dropSource(msg.id);
};

let audioSource = null;
const setAudio = async (msg) => {
  audioSource?.reader?.cancel().catch(() => {});
  audioSource?.track?.stop?.();
  if (audioSource?.port) audioSource.port.onmessage = null;
  audioSource = null;
  if (msg.port) {
    audioSource = { port: msg.port };
    msg.port.onmessage = (e) => onAudioPcm(e.data);
    return;
  }
  const got = readableOf(msg);
  if (!got) return;
  const src = { reader: got.readable.getReader(), track: got.track };
  audioSource = src;
  try {
    for (;;) {
      const { value, done } = await src.reader.read();
      if (done) break;
      if (audioSource !== src) {
        value.close();
        break;
      }
      onAudioData(value);
    }
  } catch (_) {}
};

// ── Clip ─────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The clip: the CLIP_US before `at` (µs, the press), from the first keyframe
// inside it, so never longer than that and never past the press.
const mux = (at) => {
  if (!video.length || !videoMeta) throw new Error('Nothing recorded yet.');
  let upto = video.length;
  while (upto > 0 && video[upto - 1].ts > at) upto--;
  if (!upto) throw new Error('Nothing recorded yet.');
  const last = video[upto - 1];
  const end = last.ts + last.dur;
  const from = video.findIndex((c) => c.key && c.ts >= Math.max(end - CLIP_US, brandFrom));
  if (from < 0 || from >= upto) throw new Error('Nothing recorded yet.');
  const v = video.slice(from, upto);
  const start = v[0].ts;
  const a = audioMeta && audioConfig ? audio.filter((c) => c.ts >= start && c.ts < end) : [];
  const muxer = new Mp4Muxer.Muxer({
    target: new Mp4Muxer.ArrayBufferTarget(),
    video: { codec: 'avc', width: OUT_W, height: OUT_H, frameRate: FPS },
    audio: a.length
      ? {
          codec: audioConfig.codec === 'opus' ? 'opus' : 'aac',
          numberOfChannels: audioConfig.numberOfChannels,
          sampleRate: audioConfig.sampleRate,
        }
      : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'cross-track-offset',
  });
  // Interleaved by time, video and sound, each from zero at the first keyframe.
  let i = 0;
  let j = 0;
  while (i < v.length || j < a.length) {
    const takeVideo = j >= a.length || (i < v.length && v[i].ts <= a[j].ts);
    if (takeVideo) {
      const c = v[i];
      const next = v[i + 1];
      const dur = next ? Math.max(1, next.ts - c.ts) : c.dur;
      muxer.addVideoChunkRaw(c.data, c.key ? 'key' : 'delta', c.ts - start, dur, i === 0 ? videoMeta : undefined);
      i++;
    } else {
      const c = a[j];
      muxer.addAudioChunkRaw(c.data, 'key', c.ts - start, c.dur, j === 0 ? audioMeta : undefined);
      j++;
    }
  }
  muxer.finalize();
  return {
    buffer: muxer.target.buffer,
    durationMs: Math.round((end - start) / 1000),
    endOffsetMs: Math.round((end - at) / 1000), // the clip's end against the press: about one frame
    audio: a.length > 0,
    frames: v.length,
    couchId: couchMark.couchId,
    styleId: couchMark.styleId,
  };
};

// The game's picture right now, for the page's grab animation: a copy, as
// the reader closes each frame when the next one comes.
const grabGame = async () => {
  const frame = sources.get('game')?.frame;
  if (!frame) return null;
  let copy = null;
  try {
    copy = frame.clone();
    const w = Math.min(GRAB_MAX_W, copy.displayWidth);
    const h = Math.round((copy.displayHeight * w) / copy.displayWidth);
    return await createImageBitmap(copy, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' });
  } catch (_) {
    return null;
  } finally {
    copy?.close();
  }
};

// The clip's thumbnail: the composed frame at the press, small.
const thumbnail = async () => {
  if (!canvas) return null;
  try {
    const c = new OffscreenCanvas(THUMB.w, THUMB.h);
    const g = c.getContext('2d', { alpha: false });
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, THUMB.w, THUMB.h);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: THUMB.quality });
    return await blob.arrayBuffer();
  } catch (_) {
    return null;
  }
};

// The encoder hands frames over a little after they're drawn: wait (briefly)
// until the frame at the press is out.
const flushed = async (at) => {
  const until = performance.now() + FLUSH_WAIT_MS;
  while (performance.now() < until) {
    const last = video[video.length - 1];
    if (last && last.ts + last.dur > at) return;
    await sleep(20);
  }
};

const makeClip = async (id, atMs) => {
  if (clipping) {
    post({ type: 'clip-failed', id, message: 'Already making a clip.' });
    return;
  }
  clipping = true; // nothing the clip needs is pruned meanwhile
  const at = Number.isFinite(atMs) ? (atMs - performance.timeOrigin) * 1000 : nowUs();
  try {
    const [bitmap, thumb] = await Promise.all([grabGame(), thumbnail()]);
    post({ type: 'grab', id, bitmap }, bitmap ? [bitmap] : []);
    await flushed(at);
    const out = mux(at);
    const transfer = thumb ? [out.buffer, thumb] : [out.buffer];
    post({ type: 'clip', id, ...out, thumb }, transfer);
    rotateBrand();
  } catch (e) {
    post({ type: 'clip-failed', id, message: e?.message || String(e) });
  } finally {
    clipping = false;
    prune();
  }
};

// After a clip is saved, the next one gets another couch and LONGCOUCH style.
// The pictures are drawn into the encoded frames, so the swap starts on a
// fresh keyframe and the next clip begins no earlier than it: a clip never
// changes brand partway through. The next brand is loaded ahead, so the swap
// happens the moment a clip is out.
let upcoming = null; // ClipMark for the next clip, once loaded
let upcomingLoad = null;
const loadUpcoming = () => {
  if (upcoming || upcomingLoad || !couchMark) return upcomingLoad;
  const after = couchMark;
  upcomingLoad = LongcouchClipBrand.loadBrandMark(null, { couchId: after.couchId, styleId: after.styleId })
    .then((mark) => {
      if (running && couchMark === after) upcoming = mark;
      else mark.bitmap.close();
    })
    .catch(() => {}) // keep the brand there is; the next clip tries again
    .finally(() => {
      upcomingLoad = null;
    });
  return upcomingLoad;
};

const rotateBrand = async () => {
  if (!upcoming) {
    // Still loading: wait for it, and for any clip in the making, which reads frames from before the swap.
    await loadUpcoming();
    while (clipping && running) await sleep(50);
  }
  if (!upcoming || !running) return;
  const current = couchMark;
  couchMark = upcoming;
  upcoming = null;
  current.bitmap.close();
  if (under) drawUnder();
  brandFrom = nowUs();
  forceKey = true;
  loadUpcoming();
};

// ── Frame snapshot (tests and the layout check) ──────────────────────────

const snapshot = async (overlay) => {
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d');
  g.drawImage(canvas, 0, 0, W, H);
  if (overlay) {
    g.fillStyle = 'rgba(255, 40, 60, 0.28)';
    g.fillRect(0, 0, W, SAFE.top);
    g.fillRect(0, SAFE.bottom, W, H - SAFE.bottom);
    g.fillRect(SAFE.rightLower, H / 2, W - SAFE.rightLower, SAFE.bottom - H / 2);
    g.strokeStyle = 'rgba(255, 80, 90, 0.9)';
    g.lineWidth = 3;
    g.setLineDash([14, 10]);
    g.beginPath();
    g.moveTo(0, SAFE.top);
    g.lineTo(W, SAFE.top);
    g.lineTo(W, H / 2);
    g.lineTo(SAFE.rightLower, H / 2);
    g.lineTo(SAFE.rightLower, SAFE.bottom);
    g.lineTo(0, SAFE.bottom);
    g.stroke();
  }
  const blob = await c.convertToBlob({ type: 'image/png' });
  return blob.arrayBuffer();
};

// ── Lifecycle ────────────────────────────────────────────────────────────

const start = async (msg) => {
  if (running) return;
  running = true;
  branding = msg.branding || {};
  crest = msg.crest || null;
  layout = crest || !isLongcouchTitle(branding) ? CREW : { faces: FACES, brand: BRAND, lockup: null };
  // Every layer is drawn in layout units, scaled once here to the video's size.
  canvas = new OffscreenCanvas(OUT_W, OUT_H);
  ctx = canvas.getContext('2d', { alpha: false });
  under = new OffscreenCanvas(OUT_W, OUT_H);
  over = new OffscreenCanvas(OUT_W, OUT_H);
  for (const c of [canvas, under, over]) c.getContext('2d').setTransform(SCALE, 0, 0, SCALE, 0, 0);
  const [, loadedCouch] = await Promise.all([loadFonts(), LongcouchClipBrand.loadBrandMark(msg.brand, msg.avoid)]);
  couchMark = loadedCouch;
  sceneKey = '';
  setScene(scene);
  try {
    await startVideo();
  } catch (e) {
    running = false;
    fail(e?.message || e);
    return;
  }
  tickBase = performance.now();
  tick();
  post({
    type: 'ready',
    video: videoConfig.codec,
    hardware: videoConfig.hardwareAcceleration,
    couchId: couchMark.couchId,
  });
  loadUpcoming();
};

self.onmessage = async (e) => {
  const msg = e.data || {};
  try {
    switch (msg.type) {
      case 'caps':
        // clips.js asks (Safari): can a track be read here?
        msg.track?.stop?.();
        post({ type: 'caps', mstp: typeof MediaStreamTrackProcessor === 'function' && !!msg.track });
        break;
      case 'start':
        await start(msg);
        break;
      case 'source':
        addSource(msg);
        break;
      case 'drop':
        dropSource(msg.id);
        break;
      case 'audio':
        setAudio(msg);
        break;
      case 'scene':
        setScene(msg);
        break;
      case 'purge':
        // The page sends this after the scene and the mix have changed.
        purgedAt = nowUs();
        video = [];
        audio = [];
        forceKey = true;
        break;
      case 'clip':
        await makeClip(msg.id, msg.at);
        break;
      case 'frame': {
        const buffer = canvas ? await snapshot(!!msg.overlay) : null;
        post({ type: 'frame', id: msg.id, buffer }, buffer ? [buffer] : []);
        break;
      }
      case 'stats': {
        const first = video[0];
        const last = video[video.length - 1];
        post({
          type: 'stats',
          id: msg.id,
          stats: {
            ...stats,
            composeMsAvg: stats.composed ? +(stats.composeMs / stats.composed).toFixed(2) : 0,
            bufferedSec: first && last ? +((last.ts - first.ts) / 1e6).toFixed(1) : 0,
            bufferedKB: Math.round(
              (video.reduce((n, c) => n + c.data.byteLength, 0) + audio.reduce((n, c) => n + c.data.byteLength, 0)) /
                1024,
            ),
            video: videoConfig?.codec || null,
            hardware: videoConfig?.hardwareAcceleration || null,
            audio: audioConfig?.codec || null,
            audioState,
            couchId: couchMark?.couchId ?? null,
            styleId: couchMark?.styleId ?? null,
            sources: [...sources].map(([id, s]) => ({
              id,
              frames: s.frames,
              size: s.frame ? `${s.frame.displayWidth}x${s.frame.displayHeight}` : null,
            })),
            queue: videoEncoder?.encodeQueueSize ?? null,
          },
        });
        break;
      }
      default:
        break;
    }
  } catch (err) {
    fail(err?.message || err);
  }
};
