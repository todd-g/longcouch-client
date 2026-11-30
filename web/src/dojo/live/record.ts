/*
 * The trainer's recorder (tools/dojo/ge-evaluate.mjs, ge-run.mjs): video of the
 * game canvas plus a timeline of the round, for /dojo/live. It only listens:
 * the run's events and the canvas's pixels, the way metrics.ts scores a round,
 * so a recorded round plays exactly as an unrecorded one. The video starts on
 * the round's first frame (fpsSetup) and every timeline stamp is measured from
 * that same moment on the same clock.
 */
import type { Decision, PadFrame } from '../types.ts';
import type { FpsEvents } from '../fps-types.ts';
import type { MultiBattleStatus } from '../multi-types.ts';
import { type LiveTimeline, TimelineBuilder } from './timeline.ts';

/** The events a recorded run must offer (GoldenEyeBattle does). */
export interface RecordableRun {
  on(event: 'decision', handler: (d: Decision & { slot?: number }) => void): () => void;
  on(event: 'battle', handler: (s: MultiBattleStatus) => void): () => void;
  on(event: 'pad', handler: (p: PadFrame & { slot?: number }) => void): () => void;
  on<K extends keyof FpsEvents>(event: K, handler: (payload: FpsEvents[K]) => void): () => void;
}

export interface RecordOptions {
  fps?: number;
  bitsPerSecond?: number;
  /** MediaRecorder timeslice: how often a chunk is handed to the sink. */
  chunkMs?: number;
}

export interface Recording {
  /** The timeline once the video has been flushed (null when the round never began). The
   * trainer fills in the round's id, time and commit. */
  readonly done: Promise<LiveTimeline | null>;
  readonly mimeType: string;
  /** Stop early (a capped or abandoned window): flushes like a finished round. */
  stop(): void;
}

export function pickMimeType(): string {
  for (const type of ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'])
    if (MediaRecorder.isTypeSupported(type)) return type;
  throw Error('This browser cannot record webm video');
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

/**
 * Record one round of `run` from `canvas`. Each video chunk goes to `sink` as
 * base64, in order; the sink's promise is awaited before the next.
 */
export function recordRound(
  run: RecordableRun,
  canvas: HTMLCanvasElement,
  sink: (chunk: string) => Promise<void> | void,
  options: RecordOptions = {},
): Recording {
  const builder = new TimelineBuilder(() => performance.now());
  const mimeType = pickMimeType();
  let recorder: MediaRecorder | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let resolveDone!: (value: LiveTimeline | null) => void;
  const done = new Promise<LiveTimeline | null>((resolve) => (resolveDone = resolve));
  const off: (() => void)[] = [];
  let stopped = false;
  let failed = false;

  const begin = (): void => {
    if (recorder) return;
    const stream = canvas.captureStream(options.fps ?? 30);
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: options.bitsPerSecond ?? 750_000 });
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      // A chunk the sink can't take spoils the video: the round is still played, just not kept.
      chain = chain
        .then(async () => {
          if (!failed) await sink(base64(new Uint8Array(await e.data.arrayBuffer())));
        })
        .catch(() => {
          failed = true;
        });
    };
    recorder.onerror = () => {
      failed = true;
      stop();
    };
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      const timeline = builder.finish({ id: '', recordedAt: '', commit: '' });
      void chain.then(() => resolveDone(failed ? null : timeline));
    };
    recorder.start(options.chunkMs ?? 1000);
    builder.begin();
  };

  function stop(): void {
    if (stopped) return;
    stopped = true;
    for (const fn of off) fn();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else resolveDone(null);
  }

  off.push(
    run.on('fpsSetup', (setup) => {
      builder.onSetup(setup);
      begin();
    }),
    run.on('fpsArena', (arena) => builder.onArena(arena)),
    run.on('decision', (d) => builder.onDecision({ ...d, slot: d.slot ?? 0 })),
    run.on('fpsShot', (shot) => builder.onShot(shot)),
    run.on('fpsHit', (hit) => builder.onHit(hit)),
    run.on('battle', (status) => builder.onStatus(status)),
    run.on('pad', (pad) => builder.onPad(pad)),
    run.on('fps', (status) => builder.onFps(status)),
    run.on('fpsFinished', (finished) => {
      builder.onScores(finished.scores);
      stop();
    }),
  );
  return { done, mimeType, stop };
}

/**
 * Wall time between the run's frames, for the capture-overhead check. It reads
 * only the per-frame pad event's arrival time, recording or not.
 */
export function frameMeter(run: { on(event: 'pad', handler: (p: { slot?: number }) => void): () => void }) {
  const gaps: number[] = [];
  let last = 0;
  const off = run.on('pad', (p) => {
    if (p.slot) return;
    const now = performance.now();
    if (last) gaps.push(now - last);
    last = now;
  });
  return {
    summary() {
      off();
      const sorted = [...gaps].sort((a, b) => a - b);
      const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
      const total = gaps.reduce((n, g) => n + g, 0);
      return {
        frames: gaps.length,
        meanMs: gaps.length ? total / gaps.length : 0,
        p95Ms: at(0.95),
        p99Ms: at(0.99),
        maxMs: sorted.at(-1) ?? 0,
        framesPerSecond: total ? (gaps.length * 1000) / total : 0,
      };
    },
  };
}
