/**
 * How loud the game plays on this device (KNCore.gameVolume): one level from
 * 0 to 1, saved in localStorage `lc-game-volume`, set from the "Game volume"
 * slider in the in-game ⋯ menu (#game-volume).
 *
 * N64 games are mixed loud and video chat isn't, so the default sits the game
 * under the voices. Only what this player hears changes: clips (static/clips.js)
 * and spectators get the game's sound as it comes out of the emulator.
 *
 *   rollback        static/kn-audio.js: a gain between the game and the speakers
 *   watching        the host's video (#guest-video): a streaming guest, or a spectator
 */

export const DEFAULT_GAME_VOLUME = 0.35;
const KEY = 'lc-game-volume';
const SLIDER_ID = 'game-volume';
const VALUE_ID = 'game-volume-value';

/** A saved or typed level as 0..1; anything that isn't a number is the default. */
export function clampVolume(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_GAME_VOLUME;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : DEFAULT_GAME_VOLUME;
}

/** "35%": what the slider says. */
export const volumeLabel = (level: number): string => `${Math.round(level * 100)}%`;

declare global {
  interface Window {
    KNAudio?: { setVolume?: (level: number) => void };
  }
}

export interface GameVolume {
  get(): number;
  set(level: number): void;
}

export function pageGameVolume(): GameVolume {
  const read = (): number => {
    try {
      return clampVolume(localStorage.getItem(KEY));
    } catch {
      return DEFAULT_GAME_VOLUME;
    }
  };
  let level = typeof window === 'undefined' ? DEFAULT_GAME_VOLUME : read();

  const apply = (): void => {
    window.KNAudio?.setVolume?.(level);
    const video = document.getElementById('guest-video');
    if (video instanceof HTMLVideoElement) video.volume = level;
  };

  const show = (): void => {
    const slider = document.getElementById(SLIDER_ID);
    if (slider instanceof HTMLInputElement) {
      slider.value = String(Math.round(level * 100));
      slider.setAttribute('aria-valuetext', volumeLabel(level));
    }
    const value = document.getElementById(VALUE_ID);
    if (value) value.textContent = volumeLabel(level);
  };

  const set = (next: number): void => {
    level = clampVolume(next);
    try {
      if (level === DEFAULT_GAME_VOLUME) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(level));
    } catch {
      /* private mode: the level lasts until the page goes */
    }
    show();
    apply();
  };

  const bind = (): void => {
    show();
    const slider = document.getElementById(SLIDER_ID);
    if (!(slider instanceof HTMLInputElement)) return;
    slider.addEventListener('input', () => set(Number(slider.value) / 100));
    // Hand the arrow keys back to the game once the level is picked, even
    // by a click that didn't move it: the game reads keys page-wide.
    slider.addEventListener('change', () => slider.blur());
    slider.addEventListener('pointerup', () => slider.blur());
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();
  }

  return { get: () => level, set };
}
