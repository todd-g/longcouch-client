import type { PadFrame } from '../../types.ts';

/** Canonical SHA-256 of the supported USA ROM, as computed by the room loader. */
export const GOLDENEYE_ROOM_ROM_HASH = 'S2cdcec8a9f0cb6e36337f3ee39d8ad105dc8afa6ba1c02d466e8f5b771f9a162';
export const supportsLocalGoldenEye = (romSource: string | null, romHash: string | null) =>
  romSource === 'local' && romHash === GOLDENEYE_ROOM_ROM_HASH;

/** Port 1 belongs to the room's input adapter after the menu handoff. */
export function writeGoldenEyeBotPads(pads: readonly PadFrame[], write: (slot: number, pad: PadFrame) => void): void {
  pads.forEach((pad, index) => write(index + 1, pad));
}
