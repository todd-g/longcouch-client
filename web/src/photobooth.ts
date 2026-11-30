/**
 * The winner's photobooth: right after a win, the winner's camera, bigger,
 * in the middle of everyone's screen. "Winner's photobooth in 3, 2, 1",
 * a flash, and the shot lands as a print. The shot goes with that result in
 * the lobby's results (play.js, board.ts `setPhoto`).
 *
 * After a moment the print flies into the toolbar's snaps holder (or fades,
 * in the lobby).
 *
 * Every player's browser runs its own booth off its own `kn-result`, which
 * every reader emits within a few frames of the others, so nothing extra
 * crosses the network. Each takes the shot from the video it has: the
 * winner's own browser from their camera at full size (a clone of the track,
 * asked for more pixels for the moment), everyone else from the small face
 * video the winner already sends them.
 *
 * Who: one human winner, outright (boothWinner). With their camera off, the
 * others see nothing and the winner gets a nudge (winNudge). Exposed as
 * `KNCore.photobooth`; the styles are in web/static/play.css (.booth).
 */

import type { PrintInfo } from './snap-print.ts';

/** How the moment runs, in ms. */
export const BOOTH_TIMING = {
  /** The booth appears; the count starts after this. */
  introMs: 650,
  /** Each of 3, 2, 1. */
  countMs: 900,
  /** The print stays up this long after the snap. */
  holdMs: 1900,
  /** And takes this long to go. */
  outMs: 320,
  /** Or this long to fly into the snaps holder. */
  flyMs: 560,
} as const;

/** The widest a kept shot is: the saved print (snap-print.ts) has it about 1100 px wide. */
export const PHOTO_WIDTH = 640;
const PHOTO_QUALITY = 0.86;

/** Ask the winner's own camera for this much while the booth is up. */
const SHARP = { width: 1280, height: 960 };
/** How long the sharper camera gets to start before we use the face video as is. */
const SHARP_WAIT_MS = 1200;

interface BoothResult {
  readonly winners: readonly number[];
  readonly players: readonly { readonly port: number; readonly place: number | null }[];
}

/**
 * The port of the one human who won outright, or null: nobody ranked, a
 * computer ahead of every human, a tie, or a team (winner for now).
 */
export const boothWinner = (result: BoothResult): number | null => {
  const [port, ...more] = result.winners;
  if (port === undefined || more.length) return null;
  const player = result.players.find((p) => p.port === port);
  return player?.place === 1 ? port : null;
};

/** A size in pixels. */
export interface PhotoSize {
  readonly width: number;
  readonly height: number;
}

/** The size to draw a frame at: its own, scaled down to at most `max` wide. */
export const photoSize = (width: number, height: number, max = PHOTO_WIDTH): PhotoSize => {
  if (!(width > 0 && height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, max / width);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
};

/** A face to show, as voice.js gives it (KNVoice.face). */
export interface BoothFace {
  readonly stream: MediaStream;
  /** Your own camera. */
  readonly self: boolean;
}

export interface BoothShow {
  /** The winner's name. */
  readonly name: string;
  /** Under the name on the print: "Mario Kart 64 · Koopa Troopa Beach · 2:21.02". */
  readonly caption: string;
  /** Their place ("1st"), stuck on the print's corner at the snap. */
  readonly place?: string;
  /** The winner's seat (0–3), for its colour. */
  readonly port: number;
  /** Their face now; asked again while the count runs, so a camera turned off ends the booth. */
  readonly face: () => BoothFace | null;
  /** The shutter sound. */
  readonly shutter?: () => void;
  /**
   * Where the print goes after the hold: the toolbar's snaps holder. Asked at
   * the end; null or not on screen, and the print just fades.
   */
  readonly target?: () => Element | null;
}

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Your own camera with more pixels, for the booth: a clone of the face track
 * (which keeps sending its small picture), asked for SHARP. Null when the
 * camera won't, or not in time.
 */
const sharpen = async (stream: MediaStream): Promise<MediaStreamTrack | null> => {
  const track = stream.getVideoTracks()[0];
  if (track?.readyState !== 'live') return null;
  let clone: MediaStreamTrack | null = null;
  try {
    clone = track.clone();
    const asked = clone.applyConstraints({ width: { ideal: SHARP.width }, height: { ideal: SHARP.height } });
    const done = await Promise.race([asked.then(() => true), wait(SHARP_WAIT_MS).then(() => false)]);
    if (done && clone.readyState === 'live') return clone;
  } catch {
    /* the face video does */
  }
  clone?.stop();
  return null;
};

/** The frame in the video now, as a JPEG data URL; null when there is no picture yet. */
const grab = (video: HTMLVideoElement): string | null => {
  const size = photoSize(video.videoWidth, video.videoHeight);
  if (!size.width || video.readyState < 2) return null;
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, size.width, size.height);
  try {
    return canvas.toDataURL('image/jpeg', PHOTO_QUALITY);
  } catch {
    return null;
  }
};

let running = false;

/**
 * Run the booth: resolves with the shot (a JPEG data URL), or null when it
 * didn't happen (no face, the camera went off during the count, one already
 * running, no page).
 */
export const runPhotobooth = async (show: BoothShow): Promise<string | null> => {
  if (running || typeof document === 'undefined') return null;
  const first = show.face();
  if (!first) return null;
  running = true;

  const calm = reducedMotion();
  const sharp = first.self ? await sharpen(first.stream) : null;
  // Their camera still on. The sharp clone isn't the camera: when they turn it
  // off, the clone goes too, at once (watch), and the booth ends at the next look.
  const still = (): boolean => show.face() !== null && (!sharp || sharp.readyState === 'live');
  const watch = sharp
    ? setInterval(() => {
        if (show.face() === null) sharp.stop();
      }, 150)
    : undefined;

  const booth = make('div', 'booth');
  booth.dataset.port = String(show.port);
  if (calm) booth.dataset.calm = '1';
  booth.setAttribute('role', 'status');
  const card = make('div', 'booth-card');
  const kicker = make('p', 'booth-kicker', 'Winner’s photobooth in');
  const frame = make('div', 'booth-frame');
  const video = make('video', 'booth-live');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  if (first.self) video.dataset.self = '1'; // a mirror, as in the face tiles; the shot is not
  video.srcObject = sharp ? new MediaStream([sharp]) : first.stream;
  const shot = make('img', 'booth-shot');
  shot.alt = `${show.name}, the winner`;
  shot.hidden = true;
  const count = make('span', 'booth-count');
  count.setAttribute('aria-hidden', 'true');
  const flash = make('span', 'booth-flash');
  frame.append(video, shot, count, flash);
  if (show.place) frame.append(make('span', 'print-place', show.place));
  const name = make('p', 'booth-name', show.name);
  const caption = make('p', 'booth-caption', show.caption);
  // The card turns into the print at the snap: the photo, the name under it.
  card.append(frame, name, caption);
  booth.append(kicker, card);
  document.body.append(booth);
  void video.play().catch(() => undefined);

  const finish = async (photo: string | null): Promise<string | null> => {
    const to = photo && !calm ? show.target?.()?.getBoundingClientRect() : undefined;
    if (to && to.width > 0 && to.height > 0) {
      // The print shrinks into the holder: from its own centre to the holder's.
      const from = card.getBoundingClientRect();
      const dx = to.left + to.width / 2 - (from.left + from.width / 2);
      const dy = to.top + to.height / 2 - (from.top + from.height / 2);
      const scale = Math.max(0.05, to.height / from.height);
      booth.classList.add('fly');
      card.style.transform = `translate(${dx}px, ${dy}px) rotate(-8deg) scale(${scale})`;
      await wait(BOOTH_TIMING.flyMs);
    } else {
      booth.classList.add('out');
      await wait(BOOTH_TIMING.outMs);
    }
    booth.remove();
    video.srcObject = null;
    clearInterval(watch);
    sharp?.stop();
    running = false;
    return photo;
  };

  requestAnimationFrame(() => booth.classList.add('in'));
  await wait(BOOTH_TIMING.introMs);
  for (const n of ['3', '2', '1']) {
    if (!still()) return finish(null);
    count.textContent = n;
    // Restart the pop on each number.
    count.classList.remove('tick');
    void count.offsetWidth;
    count.classList.add('tick');
    await wait(BOOTH_TIMING.countMs);
  }
  if (!still()) return finish(null);

  const photo = grab(video);
  if (!photo) return finish(null);
  show.shutter?.();
  count.textContent = 'Snap';
  booth.classList.add('snapped');
  kicker.textContent = 'Winner’s photobooth';
  shot.src = photo;
  shot.hidden = false;
  video.hidden = true;
  await wait(BOOTH_TIMING.holdMs);
  return finish(photo);
};

/** How long the nudge stays when nobody touches it. */
export const NUDGE_MS = 9000;

/**
 * The winner with their camera off: where the booth would have been, a
 * small card saying what they missed, with the camera button. Shown only on
 * the winner's own screen.
 */
export const winNudge = ({ onCamera }: { readonly onCamera?: () => void }): void => {
  if (typeof document === 'undefined' || document.querySelector('.booth-nudge')) return;
  const card = make('div', 'booth-nudge');
  card.setAttribute('role', 'status');
  const close = (): void => {
    card.classList.add('out');
    setTimeout(() => card.remove(), BOOTH_TIMING.outMs);
  };
  const empty = make('span', 'booth-nudge-frame');
  empty.setAttribute('aria-hidden', 'true');
  card.append(
    empty,
    make('p', 'booth-nudge-title', 'You won!'),
    make('p', 'booth-nudge-text', 'Turn your camera on and your next win gets the winner’s photobooth.'),
  );
  const buttons = make('div', 'booth-nudge-buttons');
  if (onCamera) {
    const on = make('button', 'booth-nudge-on', 'Turn on camera');
    on.type = 'button';
    on.addEventListener('click', (e) => {
      onCamera();
      // Keys go back to the game, not this button.
      if (e.detail > 0) on.blur();
      close();
    });
    buttons.append(on);
  }
  const later = make('button', 'booth-nudge-later', 'Not now');
  later.type = 'button';
  later.addEventListener('click', close);
  buttons.append(later);
  card.append(buttons);
  document.body.append(card);
  requestAnimationFrame(() => card.classList.add('in'));
  setTimeout(close, NUDGE_MS);
};

export const photobooth = {
  winner: boothWinner,
  run: runPhotobooth,
  nudge: winNudge,
  /** A snap as the print people see big and save (snap-print.ts, loaded when first asked: it brings the couch art). */
  print: (info: PrintInfo): Promise<Blob | null> => import('./snap-print.ts').then((m) => m.renderPrint(info)),
};
