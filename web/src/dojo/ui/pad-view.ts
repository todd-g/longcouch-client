import { loadControllerSvg, mountControllerSvg } from '../../keys/controller-art.ts';
import type { InputSource, PadButton, PadFrame } from '../types.ts';
import { PAD_BUTTONS, type PadLamps } from './lamps.ts';
import { SOURCE_COLORS } from './sources.ts';

/*
 * The drawn N64 controller, the same still the controller guide lights
 * (web/static/controller-guide.svg, tools/controller/gen.mjs MODE=guide). The
 * guide lights a button by putting `on-<part>` on the <svg>, which shows that
 * part's glow group (.kg-<part>) in one colour (--glow) and presses the
 * button in. Here each glow group gets its own colour and brightness inline,
 * so A can glow green for Jev while R glows orange for a reflex, and a tap
 * fades out instead of vanishing. `on-<part>` still presses the button in
 * while it's held. The stick tilts by the drawing's own --sx/--sy, 60px at
 * full tilt like the guide.
 */

/** Contract button → the drawing's part name. */
export const SVG_PART: Readonly<Record<PadButton, string>> = {
  A: 'a',
  B: 'b',
  Z: 'z',
  START: 'start',
  L: 'l',
  R: 'r',
  DU: 'dup',
  DD: 'ddown',
  DL: 'dleft',
  DR: 'dright',
  CU: 'cup',
  CD: 'cdown',
  CL: 'cleft',
  CR: 'cright',
};

const STICK_TILT_PX = 60;
const STICK_LIT = 0.12; // past this much tilt the stick's ring lights

export interface PadView {
  /** Paints the lamps and the stick as of `nowMs`. */
  paint(pad: PadFrame | null, lamps: PadLamps, nowMs: number): void;
}

interface Glow {
  el: SVGGElement;
  part: string;
  source: InputSource | null;
  level: number;
  pressed: boolean;
}

export async function mountPadView(host: HTMLElement): Promise<PadView> {
  const svg = mountControllerSvg(host, await loadControllerSvg());
  if (!svg) throw new Error('controller drawing missing');
  svg.classList.add('dj-pad-svg');
  svg.setAttribute('aria-hidden', 'true');
  const glows = new Map<PadButton, Glow>();
  for (const button of PAD_BUTTONS) {
    const part = SVG_PART[button];
    const el = svg.querySelector<SVGGElement>(`.kg-${part}`);
    if (el) glows.set(button, { el, part, source: null, level: 0, pressed: false });
  }
  const stickGlow = svg.querySelector<SVGGElement>('.kg-stick');
  let stickSource: InputSource | null = null;
  let stickLevel = -1;
  let sx = '';
  let sy = '';

  return {
    paint(pad, lamps, nowMs) {
      for (const [button, glow] of glows) {
        const lamp = lamps.read(button, nowMs);
        const level = lamp ? Math.round(lamp.level * 100) / 100 : 0;
        const source = lamp?.source ?? glow.source;
        if (source !== glow.source && source) {
          glow.el.style.setProperty('--glow', SOURCE_COLORS[source]);
          glow.source = source;
        }
        if (level !== glow.level) {
          glow.el.style.opacity = String(level);
          glow.level = level;
        }
        const pressed = !!lamp?.held;
        if (pressed !== glow.pressed) {
          svg.classList.toggle(`on-${glow.part}`, pressed);
          glow.pressed = pressed;
        }
      }
      if (!pad) return;
      const x = `${(pad.stickX * STICK_TILT_PX).toFixed(1)}px`;
      const y = `${(-pad.stickY * STICK_TILT_PX).toFixed(1)}px`;
      if (x !== sx) svg.style.setProperty('--sx', (sx = x));
      if (y !== sy) svg.style.setProperty('--sy', (sy = y));
      if (stickGlow) {
        const tilt = Math.min(1, Math.hypot(pad.stickX, pad.stickY));
        const level = tilt < STICK_LIT ? 0 : Math.round((0.45 + 0.55 * tilt) * 20) / 20;
        if (pad.stickSource !== stickSource) {
          stickGlow.style.setProperty('--glow', SOURCE_COLORS[pad.stickSource]);
          stickSource = pad.stickSource;
        }
        if (level !== stickLevel) {
          stickGlow.style.opacity = String(level);
          stickLevel = level;
        }
      }
    },
  };
}
