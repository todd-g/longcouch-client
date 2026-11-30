/**
 * The lab's controller input: what one N64 port presses on one frame, in the
 * same shape the game pages hand KNShared.applyInputToWasm (shared.js):
 * `buttons` holds bits 0-15 (and C buttons as bits 20-23 from keys), the
 * sticks are -83..83 with +x right and +y down. Pure: no DOM, no emulator.
 */
import { BIT_PART, normalizeCode, type KeyMap, type PartId } from '../keys/layouts.ts';

export interface PadInput {
  readonly buttons: number;
  readonly lx: number;
  readonly ly: number;
  readonly cx: number;
  readonly cy: number;
}

/** Full stick deflection, as the site sends it (shared.js N64_MAX). */
export const N64_MAX = 83;

export const ZERO: PadInput = Object.freeze({ buttons: 0, lx: 0, ly: 0, cx: 0, cy: 0 });

/** Button bits by name, for scripts: lab.setInput(0, { buttons: ['a', 'z'] }). */
export const BUTTON_BITS = new Map([
  ['a', 0],
  ['b', 1],
  ['start', 3],
  ['dup', 4],
  ['ddown', 5],
  ['dleft', 6],
  ['dright', 7],
  ['l', 10],
  ['r', 11],
  ['z', 12],
  ['cleft', 20],
  ['cright', 21],
  ['cdown', 22],
  ['cup', 23],
]);

export const clampAxis = (v: number | undefined): number =>
  Math.max(-N64_MAX, Math.min(N64_MAX, Math.trunc(Number(v) || 0)));

/** What a script may pass: button names or a bitmask, and any of the four axes. */
export interface InputSpec {
  readonly buttons?: number | readonly string[];
  readonly lx?: number;
  readonly ly?: number;
  readonly cx?: number;
  readonly cy?: number;
}

const isNames = (spec: InputSpec | readonly string[]): spec is readonly string[] => Array.isArray(spec);

/** A script's input as a PadInput. Throws on an unknown button name. */
export const toInput = (spec: InputSpec | readonly string[] | string | null | undefined): PadInput => {
  if (!spec) return ZERO;
  if (typeof spec === 'string') return toInput({ buttons: [spec] });
  if (isNames(spec)) return toInput({ buttons: spec });
  const s = spec;
  let buttons = 0;
  if (typeof s.buttons === 'number') buttons = s.buttons >>> 0;
  else if (s.buttons) {
    for (const name of s.buttons) {
      const bit = BUTTON_BITS.get(name.toLowerCase());
      if (bit === undefined)
        throw new Error(`Unknown button "${name}". Use one of: ${[...BUTTON_BITS.keys()].join(', ')}`);
      buttons |= 1 << bit;
    }
  }
  return { buttons, lx: clampAxis(s.lx), ly: clampAxis(s.ly), cx: clampAxis(s.cx), cy: clampAxis(s.cy) };
};

/**
 * Keys held → input, the way shared.js readLocalInput reads a keyboard:
 * buttons below bit 16 set their bit; stick and C bits (16-23) become full
 * deflection on their axis, and two opposite keys cancel.
 */
export const keyboardInput = (map: KeyMap, held: Iterable<number>): PadInput => {
  const bits = new Set<number>();
  const lookup = new Map<number, number>();
  for (const [code, bit] of Object.entries(map)) lookup.set(normalizeCode(Number(code)), bit);
  for (const code of held) {
    const bit = lookup.get(normalizeCode(code));
    if (bit !== undefined) bits.add(bit);
  }
  let buttons = 0;
  for (const bit of bits) if (bit < 16) buttons |= 1 << bit;
  const axis = (pos: number, neg: number): number => {
    const p = bits.has(pos);
    const n = bits.has(neg);
    return p === n ? 0 : p ? N64_MAX : -N64_MAX;
  };
  return { buttons, lx: axis(16, 17), ly: axis(18, 19), cx: axis(20, 21), cy: axis(22, 23) };
};

/**
 * Two sources on one port (keys, a controller, a bot): buttons add up, and
 * each stick comes from the first source that moves it.
 */
export const mergeInputs = (...inputs: readonly PadInput[]): PadInput => {
  let buttons = 0;
  let l: PadInput | null = null;
  let c: PadInput | null = null;
  for (const input of inputs) {
    buttons |= input.buttons;
    if (!l && (input.lx || input.ly)) l = input;
    if (!c && (input.cx || input.cy)) c = input;
  }
  return { buttons, lx: l?.lx ?? 0, ly: l?.ly ?? 0, cx: c?.cx ?? 0, cy: c?.cy ?? 0 };
};

/**
 * The parts a port is pressing, for the on-page pad. A C button shows from
 * its bit or its axis, matching what reaches the core (applyInputToWasm sends
 * cx > 0 to C left, as the keyboard's bit 20 does).
 */
export const pressedParts = (input: PadInput): Set<PartId> => {
  const parts = new Set<PartId>();
  for (const [bit, part] of BIT_PART) if (bit < 16 && input.buttons & (1 << bit)) parts.add(part);
  const on = (bit: number, axis: boolean, part: PartId) => {
    if (axis || input.buttons & (1 << bit)) parts.add(part);
  };
  on(20, input.cx > 0, 'cleft');
  on(21, input.cx < 0, 'cright');
  on(22, input.cy > 0, 'cdown');
  on(23, input.cy < 0, 'cup');
  return parts;
};

export const sameInput = (a: PadInput, b: PadInput): boolean =>
  a.buttons === b.buttons && a.lx === b.lx && a.ly === b.ly && a.cx === b.cx && a.cy === b.cy;

const SHORT: Readonly<Partial<Record<PartId, string>>> = {
  a: 'A',
  b: 'B',
  z: 'Z',
  l: 'L',
  r: 'R',
  start: 'S',
  cup: 'C↑',
  cdown: 'C↓',
  cleft: 'C←',
  cright: 'C→',
  dup: 'D↑',
  ddown: 'D↓',
  dleft: 'D←',
  dright: 'D→',
};
const ORDER: readonly PartId[] = [
  'a',
  'b',
  'z',
  'l',
  'r',
  'start',
  'cup',
  'cdown',
  'cleft',
  'cright',
  'dup',
  'ddown',
  'dleft',
  'dright',
];

/** One line for a port's input: "A Z  stick 83,-40". */
export const describeInput = (input: PadInput): string => {
  const parts = pressedParts(input);
  const names = ORDER.flatMap((p) => (parts.has(p) ? [SHORT[p] ?? p] : []));
  if (input.lx || input.ly) names.push(`stick ${input.lx},${input.ly}`);
  return names.join(' ') || '·';
};
