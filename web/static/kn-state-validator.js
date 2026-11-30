/* Pure boot-savestate check. Plain script in the browser, module.exports in Node.
 * Layout: EmulatorJS/mupen64plus-libretro-nx @ 4a3925d2861f17719586dffb178c1dd5339d3a68,
 * mupen64plus-core/src/main/savestates.c, savestates_save_m64p (v1.9).
 */
((root) => {
  'use strict';

  const validate = (input) => {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const matches = (offset, text) =>
      offset + text.length <= bytes.length && [...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
    const invalid = (reason) => ({ valid: false, reason });
    let base = 0;
    let size = bytes.length;
    if (matches(0, 'RASTATE')) {
      if (bytes.length < 8 || bytes[7] !== 1) return invalid('unsupported RASTATE version');
      let found = false;
      // RASTATE v1: 8-byte header, then tag + uint32 LE size + 8-aligned payload.
      for (let block = 8; block + 8 <= bytes.length;) {
        const length = view.getUint32(block + 4, true);
        const payload = block + 8;
        if (length > bytes.length - payload) return invalid('truncated RASTATE block');
        if (matches(block, 'MEM ')) {
          base = payload;
          size = length;
          found = true;
          break;
        }
        if (matches(block, 'END ')) break;
        block = payload + Math.ceil(length / 8) * 8;
      }
      if (!found) return invalid('missing RASTATE MEM block');
    }
    if (size < 0x17c || !matches(base, 'M64+SAVE')) return invalid('missing or truncated M64+SAVE');
    // The version is big endian; serialized device words are little endian.
    if (view.getUint32(base + 8, false) !== 0x00010900) return invalid('unsupported M64+SAVE version');
    // Header (8 magic + 4 version + 32 MD5) + preceding device sections:
    // RDRAM 40, MI 36, PI 52, SP 52, SP2 8, SI 16, VI 60, RI 32 = 0x154.
    // AI: 6 register words (DRAM addr, LEN, CONTROL, STATUS, DACRATE,
    // BITRATE), FIFO1 duration/length, FIFO0 duration/length.
    const aiLength = view.getUint32(base + 0x158, true);
    const aiStatus = view.getUint32(base + 0x160, true);
    const fifo1Length = view.getUint32(base + 0x170, true);
    const fifo0Length = view.getUint32(base + 0x178, true);
    // AI_LEN holds the last length written. With a second buffer queued
    // (STATUS FULL) that's FIFO[1]'s; otherwise FIFO[0]'s. push_samples
    // briefly swaps in its own length, which matches neither.
    const full = (aiStatus & 0x80000000) !== 0;
    const expected = full ? fifo1Length : fifo0Length;
    const valid = aiLength === expected;
    return {
      valid,
      reason: valid ? 'ok' : `AI length differs from FIFO[${full ? 1 : 0}] (unfinished push_samples)`,
      aiLength,
      fifo0Length,
    };
  };

  const api = { validate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KNStateValidator = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
