/**
 * clips-audio-worklet.js — hands the clip's sound mix to clips-worker.js as
 * plain samples, for browsers whose workers can't read an audio track
 * (Safari). Runs on the audio thread: copies each block into a buffer and
 * posts it, 1024 frames at a time, two channels, planar.
 */
const BLOCK = 1024;

class ClipsTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = null;
    this.buf = null;
    this.n = 0;
    this.port.onmessage = (e) => {
      this.out = e.data?.port || null;
    };
  }

  process(inputs) {
    if (!this.out) return true;
    const input = inputs[0] || [];
    const len = input[0]?.length || 128;
    if (!this.buf) {
      this.buf = new Float32Array(BLOCK * 2);
      this.n = 0;
    }
    for (let c = 0; c < 2; c++) {
      const src = input[Math.min(c, input.length - 1)];
      if (src) this.buf.set(src, c * BLOCK + this.n); // nothing connected: stays silent
    }
    this.n += len;
    if (this.n >= BLOCK) {
      this.out.postMessage({ samples: this.buf, frames: BLOCK, sampleRate }, [this.buf.buffer]);
      this.buf = null;
    }
    return true;
  }
}

registerProcessor('clips-tap', ClipsTap);
