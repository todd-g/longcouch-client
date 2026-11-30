import { BUTTONS } from '../emulator.ts';
import type { Core } from '../emulator.ts';
import type { PadFrame } from '../../types.ts';
/** Port is zero-based. Mirrors the common adapter without changing its one-port API. */
export function writePort(core: Core, port: number, pad: PadFrame): void {
  if (!Number.isInteger(port) || port < 0 || port > 3) throw new Error('Invalid controller port');
  for (const [name, index] of BUTTONS)
    core._simulate_input(port, index, pad.held[name] ? (index >= 20 ? 32767 : 1) : 0);
  [pad.stickX, -pad.stickX, -pad.stickY, pad.stickY].forEach((value, i) =>
    core._simulate_input(port, 16 + i, Math.max(0, Math.trunc(value * 32767))),
  );
}
