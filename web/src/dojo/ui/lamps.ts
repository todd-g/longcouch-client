import type { InputSource, PadButton } from '../types.ts';

/*
 * The controller's lamps. A held button is lit fully in the colour of who
 * holds it. A tap can be down for a frame or two, far shorter than anyone can
 * see, so every press stays fully lit for at least MIN_LIT_MS after it went
 * down and then fades over AFTERGLOW_MS, dimmer than a held button so the two
 * read differently. Pad frames are fed as they arrive (several can land
 * between two paints); the screen reads the levels when it paints.
 */

export const PAD_BUTTONS: readonly PadButton[] = [
  'A',
  'B',
  'Z',
  'START',
  'L',
  'R',
  'DU',
  'DD',
  'DL',
  'DR',
  'CU',
  'CD',
  'CL',
  'CR',
];
export const MIN_LIT_MS = 130;
export const AFTERGLOW_MS = 380;
/** Where the afterglow starts: below a held button's 1. */
export const AFTERGLOW_START = 0.72;

export interface Lamp {
  source: InputSource;
  /** 0..1: 1 is held. */
  level: number;
  held: boolean;
}

interface LampState {
  source: InputSource;
  downAt: number;
  upAt: number | null;
}

export interface PadLamps {
  /** One pad frame's held buttons, at `nowMs`. */
  feed(held: Partial<Record<PadButton, InputSource>>, nowMs: number): void;
  /** The button's lamp at `nowMs`, or null when it's dark. */
  read(button: PadButton, nowMs: number): Lamp | null;
  /** True while any lamp is still fading, so the screen keeps painting. */
  fading(nowMs: number): boolean;
  clear(): void;
}

export function createPadLamps(minLitMs = MIN_LIT_MS, afterglowMs = AFTERGLOW_MS): PadLamps {
  const lamps = new Map<PadButton, LampState>();
  const fadeFrom = (lamp: LampState): number => Math.max(lamp.upAt ?? 0, lamp.downAt + minLitMs);
  return {
    feed(held, nowMs) {
      for (const button of PAD_BUTTONS) {
        const source = held[button];
        const lamp = lamps.get(button);
        if (source) {
          if (!lamp || lamp.upAt !== null) lamps.set(button, { source, downAt: nowMs, upAt: null });
          else lamp.source = source;
        } else if (lamp && lamp.upAt === null) {
          lamp.upAt = nowMs;
        }
      }
    },
    read(button, nowMs) {
      const lamp = lamps.get(button);
      if (!lamp) return null;
      if (lamp.upAt === null) return { source: lamp.source, level: 1, held: true };
      const from = fadeFrom(lamp);
      if (nowMs <= from) return { source: lamp.source, level: 1, held: false };
      const t = (nowMs - from) / afterglowMs;
      if (t >= 1) {
        lamps.delete(button);
        return null;
      }
      return { source: lamp.source, level: AFTERGLOW_START * (1 - t) * (1 - t), held: false };
    },
    fading(nowMs) {
      for (const lamp of lamps.values()) {
        if (lamp.upAt !== null && nowMs < fadeFrom(lamp) + afterglowMs) return true;
      }
      return false;
    },
    clear() {
      lamps.clear();
    },
  };
}
