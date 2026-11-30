/*
 * The Mario Kart recorder's page side (tools/dojo/kart-live.mjs): video of
 * the 2×2 split screen plus the race's timeline, for the Dojo's Mario Kart
 * channel. The video starts on the first frame of the course and every
 * timeline stamp is measured from that moment on the same clock.
 *
 * It reads the game's memory once per emulated frame (race-watch.ts) and
 * never writes: the CouchBots race exactly as they would unrecorded.
 *
 * Pacing. With four players Mario Kart 64 runs three game ticks per drawn
 * frame, because the console needed three video frames to draw one. The
 * emulator draws one in about two, so left alone the race runs about 1.45×
 * fast. `pace: 'game'` holds the emulator to the race clock instead (and to
 * 40 frames a second before the lights and after the finish), so the video
 * plays the race at the game's own speed. Holding only delays frames: what
 * happens in them is the same.
 */
import { pickMimeType } from '../record.ts';
import type { Memory } from '../../game/memory.ts';
import { RAM } from '../../game/memory.ts';
import { readTrackObjects, readTrackPaths } from '../../game/mk64/race-memory.ts';
import { lookAtRace, readTrackEdges } from '../../game/mk64/race-watch.ts';
import { kartCourse } from '../../game/mk64/courses.ts';
import { KartTimelineBuilder, type KartPlayer, type KartTimeline } from './timeline.ts';

export interface KartRecordOptions {
  fps?: number;
  bitsPerSecond?: number;
  /** MediaRecorder timeslice: how often a chunk is handed to the sink. */
  chunkMs?: number;
  /** How long the video runs on after the race is over. */
  tailMs?: number;
  pace?: 'game' | 'emulator';
  /**
   * false: no video, only the timeline, stamped on the emulator's own frames (60 a second). For
   * measuring the CouchBots as fast as the machine runs them (kart-live.mjs KART_MEASURE).
   */
  video?: boolean;
}

export interface KartRecording {
  /** startFourBotRace's onFrame. */
  onFrame(): void;
  /** startFourBotRace's hold. */
  hold(): boolean;
  /** The timeline once the video has been flushed (null when the race never began or the video failed). */
  readonly done: Promise<KartTimeline | null>;
  /** Stop early: flushes like a finished race. */
  stop(): void;
}

/** Frames a second before the lights and after the finish: two video frames per drawn frame. */
const UNCLOCKED_FPS = 40;

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

export function recordKartRace(
  memory: Memory,
  canvas: HTMLCanvasElement,
  players: readonly KartPlayer[],
  sink: (chunk: string) => Promise<void> | void,
  options: KartRecordOptions = {},
): KartRecording {
  const video = options.video ?? true;
  // Without video, time is the emulator's frames: the race reads the same however fast it runs.
  let frameClock = 0;
  const now = (): number => (video ? performance.now() : frameClock);
  const builder = new KartTimelineBuilder(players);
  const pace = options.pace ?? 'game';
  const tailMs = options.tailMs ?? 4000;
  const mimeType = video ? pickMimeType() : '';
  let recorder: MediaRecorder | null = null;
  let started = false;
  let origin = 0;
  let chain: Promise<unknown> = Promise.resolve();
  let failed = false;
  let stopped = false;
  let frames = 0;
  let trackRead = false;
  let course: number | null = null;
  let endAt: number | null = null;
  // The race clock against the wall: where they were when the lights went green, and at the end.
  let clockStart: { clock: number; wall: number } | null = null;
  let clockEnd: { clock: number; wall: number } | null = null;
  // Frames run since the pace last changed mode, for the frames-a-second cap.
  let capped: { since: number; frames: number } | null = null;
  let resolveDone!: (timeline: KartTimeline | null) => void;
  const done = new Promise<KartTimeline | null>((resolve) => (resolveDone = resolve));

  const begin = (): void => {
    started = true;
    origin = now();
    if (!video) return;
    const stream = canvas.captureStream(options.fps ?? 30);
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: options.bitsPerSecond ?? 1_000_000 });
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      chain = chain
        .then(async () => {
          if (!failed) await sink(toBase64(new Uint8Array(await e.data.arrayBuffer())));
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
      void chain.then(() => resolveDone(failed ? null : timeline()));
    };
    recorder.start(options.chunkMs ?? 1000);
  };

  const timeline = (): KartTimeline | null => {
    const info = course === null ? undefined : kartCourse(course);
    if (!info) return null;
    const durationS = (now() - origin) / 1000;
    const span = clockStart && clockEnd ? (clockEnd.wall - clockStart.wall) / 1000 : 0;
    return builder.finish(
      {
        id: '',
        recordedAt: '',
        commit: '',
        course: { id: info.id, slug: info.slug, name: info.name, cup: info.cup },
        cc: 150,
        laps: 3,
        players: [...players],
      },
      {
        pace,
        clockPerSecond: span > 0 ? Math.round(((clockEnd!.clock - clockStart!.clock) / span) * 1000) / 1000 : 0,
        emulatedFps: durationS > 0 ? Math.round((frames / durationS) * 10) / 10 : 0,
      },
    );
  };

  function onFrame(): void {
    if (stopped) return;
    if (!video) frameClock += 1000 / 60;
    const look = lookAtRace(memory, players.length);
    if (!started) {
      if (!look.racing || look.raceState < 1) return;
      course = look.course;
      begin();
    }
    const t = Math.round(now() - origin);
    frames++;
    if (capped) capped.frames++;
    if (!trackRead && look.raceState >= 2) {
      const paths = readTrackPaths(memory);
      if (paths.length) {
        const edges = readTrackEdges(memory, paths);
        builder.onTrack(
          paths.flatMap((p) => {
            const edge = edges.find((e) => e.id === p.id);
            return edge ? [{ id: p.id, centre: p.points, left: edge.left, right: edge.right }] : [];
          }),
        );
        trackRead = true;
      }
    }
    if (look.raceState >= 2 && frames % 30 === 0) builder.onItemBoxes(readTrackObjects(memory).itemBoxes);
    builder.observe(t, look);
    if (look.raceState >= 3 && look.clock > 0) {
      clockStart ??= { clock: look.clock, wall: now() };
      if (endAt === null) clockEnd = { clock: look.clock, wall: now() };
    }
    if (look.raceState >= 5) endAt ??= t;
    if (endAt !== null && t - endAt >= tailMs) stop();
  }

  function hold(): boolean {
    if (pace !== 'game' || !started || stopped) return false;
    const state = memory.u32(RAM.raceState);
    const clock = memory.f32(RAM.courseTimer);
    if (state >= 3 && state < 5 && clock > 0 && clockStart) {
      capped = null;
      // Ahead of the wall: wait for it.
      return clock - clockStart.clock > (now() - clockStart.wall) / 1000;
    }
    capped ??= { since: now(), frames: 0 };
    return capped.frames >= ((now() - capped.since) / 1000) * UNCLOCKED_FPS;
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else resolveDone(started && !video ? timeline() : null);
  }

  return { onFrame, hold, done, stop };
}
