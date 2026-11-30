import { pickMimeType } from '../record.ts';

/** Capture the native split screen from GO to the last result frame. */
export function startDkrVideo(canvas: HTMLCanvasElement, sink: (chunk: string) => Promise<void>) {
  const mimeType = pickMimeType();
  const stream = canvas.captureStream(30);
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_000_000 });
    recorder.start(1000);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }

  let failure: unknown;
  let pending = Promise.resolve();
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      resolve();
    };
  });
  recorder.onerror = (event) => {
    failure ??= event;
    if (recorder.state !== 'inactive') recorder.stop();
  };
  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return;
    pending = pending
      .then(async () => {
        if (failure) return;
        const bytes = new Uint8Array(await data.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
        await sink(btoa(binary));
      })
      .catch((error) => {
        failure = error;
      });
  };

  return async function stop() {
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    await pending;
    if (failure) throw Error('Diddy Kong Racing video capture failed.', { cause: failure });
  };
}
