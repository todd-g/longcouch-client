import { pickMimeType } from '../record.ts';

interface SteppedMatch {
  frame(): number;
  runUntil(test: () => boolean, options: { maxFrames: number; every: number; batch: boolean }): Promise<boolean>;
}

export async function playAtVideoSpeed(lab: SteppedMatch, observe: () => boolean, maxFrames: number): Promise<boolean> {
  const start = lab.frame();
  const origin = performance.now();
  while (lab.frame() - start < maxFrames) {
    const elapsed = lab.frame() - start;
    const due = Math.floor(((performance.now() - origin) * 60) / 1000) - elapsed;
    const step = Math.min(due, maxFrames - elapsed, 4);
    if (step > 0 && (await lab.runUntil(observe, { maxFrames: step, every: 1, batch: true }))) return true;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  return false;
}

export function captureTennisVideo(canvas: HTMLCanvasElement, sink: (base64: string) => Promise<void>) {
  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType: pickMimeType(), videoBitsPerSecond: 1_000_000 });
  let pending = Promise.resolve();
  let failure: unknown;
  const done = new Promise<void>((resolve) => {
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      void pending.then(resolve);
    };
  });
  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return;
    pending = pending
      .then(async () => {
        if (failure) return;
        const bytes = new Uint8Array(await data.arrayBuffer());
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 32768) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
        }
        await sink(btoa(binary));
      })
      .catch((error) => {
        failure ??= error;
      });
  };
  recorder.onerror = () => {
    failure ??= Error('Tennis video recording failed');
  };
  const origin = performance.now();
  recorder.start(1000);
  return {
    elapsed: () => Math.round(performance.now() - origin),
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop();
      await done;
      if (failure) throw failure;
    },
  };
}
