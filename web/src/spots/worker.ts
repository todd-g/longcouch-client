/**
 * Gzip for spots in a worker. On the main thread, CompressionStream over a
 * 16 MB state dropped 2–6 frames; in a worker it dropped none
 * (docs/solo-spots-spec.md, "Time"). The worker is a few lines from a blob
 * URL, as netplay-rollback.js makes its own (the play page's CSP allows
 * `worker-src blob:`). The Blob goes over by reference, the zipped bytes come
 * back transferred. If a worker can't start, gzip runs here instead and the
 * page reports it.
 */
import { gzipSpot, type SpotGzip } from './file.ts';

const SOURCE = `'use strict';
onmessage = async (event) => {
  const { id, raw } = event.data;
  try {
    const zipped = new Uint8Array(await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    postMessage({ id, file: zipped }, [zipped.buffer]);
  } catch (error) {
    postMessage({ id, error: String(error && error.message || error) });
  }
};`;

interface Reply {
  readonly id: number;
  readonly file?: Uint8Array<ArrayBuffer>;
  readonly error?: string;
}

export interface SpotGzipper {
  readonly gzip: SpotGzip;
  /** Where the last gzip ran. */
  readonly ranIn: () => 'worker' | 'main' | null;
}

export const workerGzip = (fallback: SpotGzip = gzipSpot): SpotGzipper => {
  let worker: Worker | null = null;
  let broken = false;
  let ranIn: 'worker' | 'main' | null = null;
  let nextId = 1;
  const waiting = new Map<number, { resolve: (file: Uint8Array<ArrayBuffer>) => void; reject: (e: Error) => void }>();

  const start = (): Worker | null => {
    if (worker || broken) return worker;
    try {
      const url = URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }));
      worker = new Worker(url, { name: 'lc-spots-gzip' });
      URL.revokeObjectURL(url);
      worker.onmessage = (event: MessageEvent<Reply>) => {
        const job = waiting.get(event.data.id);
        if (!job) return;
        waiting.delete(event.data.id);
        if (event.data.file) job.resolve(event.data.file);
        else job.reject(new Error(event.data.error ?? 'gzip failed'));
      };
      worker.onerror = () => {
        broken = true;
        worker?.terminate();
        worker = null;
        for (const job of waiting.values()) job.reject(new Error('gzip worker failed'));
        waiting.clear();
      };
    } catch {
      broken = true;
      worker = null;
    }
    return worker;
  };

  const gzip: SpotGzip = async (raw) => {
    const w = start();
    if (w) {
      try {
        const file = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
          const id = nextId++;
          waiting.set(id, { resolve, reject });
          w.postMessage({ id, raw });
        });
        ranIn = 'worker';
        return file;
      } catch {
        // Fall through: the spot still gets made, on this thread.
      }
    }
    ranIn = 'main';
    return fallback(raw);
  };

  return { gzip, ranIn: () => ranIn };
};
