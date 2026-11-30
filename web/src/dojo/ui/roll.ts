import type { InputSource, PadButton, PadFrame } from '../types.ts';
import { type SizedCanvas, sizedCanvas } from './dom.ts';
import { SOURCES, SOURCE_COLORS } from './sources.ts';

/*
 * The input roll: the last three seconds of the controller, frame by frame,
 * newest on the right. The top lane is the stick's left/right; below it one
 * lane per button that matters in a race, filled in the colour of who held
 * it. A one-frame tap is one column wide but still there.
 */

export const ROLL_FRAMES = 180;

export const ROLL_LANES: readonly { label: string; buttons: readonly PadButton[] }[] = [
  { label: 'A  Gas', buttons: ['A'] },
  { label: 'B  Brake', buttons: ['B'] },
  { label: 'R  Hop / drift', buttons: ['R'] },
  { label: 'Z  Item', buttons: ['Z'] },
  { label: 'Other', buttons: ['L', 'START', 'DU', 'DD', 'DL', 'DR', 'CU', 'CD', 'CL', 'CR'] },
];

const sourceIndex = (source: InputSource): number => SOURCES.indexOf(source) + 1;

export interface InputRoll {
  push(pad: PadFrame): void;
  paint(): void;
  clear(): void;
}

export function createInputRoll(canvas: HTMLCanvasElement): InputRoll {
  const surface: SizedCanvas = sizedCanvas(canvas);
  const lanes = ROLL_LANES.map(() => new Uint8Array(ROLL_FRAMES));
  const stickX = new Float32Array(ROLL_FRAMES);
  const stickSource = new Uint8Array(ROLL_FRAMES);
  let head = 0; // next write
  let filled = 0;
  let dirty = true;

  const at = (age: number): number => (head - 1 - age + ROLL_FRAMES * 2) % ROLL_FRAMES;

  return {
    push(pad) {
      ROLL_LANES.forEach((lane, i) => {
        let source = 0;
        for (const button of lane.buttons) {
          const who = pad.held[button];
          if (who) {
            source = sourceIndex(who);
            break;
          }
        }
        lanes[i]![head] = source;
      });
      stickX[head] = pad.stickX;
      stickSource[head] = sourceIndex(pad.stickSource);
      head = (head + 1) % ROLL_FRAMES;
      filled = Math.min(ROLL_FRAMES, filled + 1);
      dirty = true;
    },
    paint() {
      if (surface.takeResized()) dirty = true;
      if (!dirty || !surface.width) return;
      dirty = false;
      const { ctx: c, width: w, height: hh, dpr } = surface;
      c.clearRect(0, 0, w, hh);
      const stickH = Math.round(hh * 0.34);
      const laneGap = Math.round(3 * dpr);
      const laneH = (hh - stickH - laneGap * ROLL_LANES.length) / ROLL_LANES.length;
      const col = w / ROLL_FRAMES;
      // Lane wells.
      c.fillStyle = 'rgba(232,236,241,0.045)';
      c.fillRect(0, 0, w, stickH);
      for (let i = 0; i < ROLL_LANES.length; i++) {
        c.fillRect(0, stickH + laneGap * (i + 1) + laneH * i, w, laneH);
      }
      // Stick: centre line, then the trace in runs of one colour.
      const mid = stickH / 2;
      c.fillStyle = 'rgba(232,236,241,0.14)';
      c.fillRect(0, Math.round(mid), w, Math.max(1, dpr));
      c.lineWidth = 2 * dpr;
      c.lineJoin = 'round';
      let runSource = -1;
      for (let age = filled - 1; age >= 0; age--) {
        const i = at(age);
        const x = w - (age + 0.5) * col;
        const y = mid - stickX[i]! * (mid - 3 * dpr); // right is up
        const src = stickSource[i]!;
        if (src !== runSource) {
          if (runSource !== -1) {
            c.lineTo(x, y);
            c.stroke();
          }
          c.beginPath();
          c.strokeStyle = SOURCE_COLORS[SOURCES[src - 1] ?? 'script'];
          c.moveTo(x, y);
          runSource = src;
        } else c.lineTo(x, y);
      }
      if (runSource !== -1) c.stroke();
      // Buttons: one rect per run of the same source.
      for (let lane = 0; lane < ROLL_LANES.length; lane++) {
        const data = lanes[lane]!;
        const y = stickH + laneGap * (lane + 1) + laneH * lane;
        let run = 0;
        let runStart = 0;
        for (let age = filled - 1; age >= -1; age--) {
          const src = age >= 0 ? data[at(age)]! : 0;
          if (src !== run) {
            if (run) {
              c.fillStyle = SOURCE_COLORS[SOURCES[run - 1] ?? 'script'];
              const x0 = w - (runStart + 1) * col;
              const x1 = w - (age + 1) * col;
              c.fillRect(x0, y + 1, Math.max(col, x1 - x0), laneH - 2);
            }
            run = src;
            runStart = age;
          }
        }
      }
    },
    clear() {
      for (const lane of lanes) lane.fill(0);
      stickX.fill(0);
      filled = 0;
      dirty = true;
    },
  };
}
