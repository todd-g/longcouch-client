/**
 * The play page taking spots while you play alone (docs/solo-spots-spec.md,
 * build plan step 3). Nothing loads them yet: Continue is step 5. Exposed as
 * `KNCore.spots.page(deps)`; play.js hands over what only it knows (the
 * engine, the grant, whether you're signed in, the menu line) and calls
 * `menuOpened` and `leaving`. Everything else comes from the room's own
 * events on the socket.
 *
 * A spot is taken in three steps:
 *
 * 1. Now, in this task: the state and the game's own save memory between
 *    frames (the engine's captureSpot), and the snapshot drawn off the game
 *    canvas at the same moment.
 * 2. Encoded and gzipped in a worker, the snapshot made a JPEG, and the spot
 *    kept in this browser (shelf.ts), so a failed upload can finish later.
 * 3. Signed in: uploaded to the account (upload.ts).
 *
 * Each attempt is reported (`report`) with its timings and the frames the
 * page dropped meanwhile, so production shows spots are made, validate and
 * don't stutter the game before anything loads them.
 */
import { timeoutSignal } from '../../../next-app/lib/timeout-signal.ts';
import { spotsOff, type SpotCore, type StateValidation } from './check.ts';
import { encodeSpot, type SpotGzip, type SpotHeader } from './file.ts';
import { playedMs } from './play-time.ts';
import {
  framesIn,
  gameEnded,
  IDLE,
  isAlone,
  isDue,
  menuNotice,
  roomChanged,
  SPOT_EVERY_MS,
  startGame,
  taken,
  type NotSolo,
  type SpotPhase,
  type SpotReason,
  type SpotRoom,
} from './rules.ts';
import { idbShelf, type SpotShelf } from './shelf.ts';
import {
  isSpotGrant,
  isUploadFailure,
  keepsPending,
  uploadSpot,
  type SpotGrant,
  type SpotUploadOutcome,
} from './upload.ts';
import { workerGzip, type SpotGzipper } from './worker.ts';

/** The words. Never "save state", never "tonight". */
export const SPOT_COPY = {
  saving: 'Saving your spot…',
  'upload-failing': "Couldn't save your spot just now. We'll keep trying.",
  'not-solo': "Your spot saves only when you're playing alone.",
} as const;

/** How long End game and Leave hold the screen at most. */
export const SPOT_HOLD_MS = 3000;
/** An upload (reserve, both PUTs, done) that takes longer than this is given up as failed. */
export const SPOT_UPLOAD_TIMEOUT_MS = 90_000;
/** The snapshot: at most this wide, and this big as a JPEG (the server's limit). */
export const SPOT_SHOT_WIDTH = 320;
export const SPOT_SHOT_MAX_BYTES = 64 * 1024;
const SHOT_QUALITIES = [0.75, 0.6, 0.45, 0.3];
/** How often the timer looks at the frame count. */
const TIMER_LOOK_MS = 5000;
/** The test knob (?spotsEvery=<seconds>) can't go below this. */
const MIN_EVERY_MS = 10_000;

/** What the engine's captureSpot returns (netplay-rollback.js). */
export interface SpotCaptured {
  readonly state: Uint8Array<ArrayBuffer>;
  readonly save: Uint8Array<ArrayBuffer> | null;
  readonly frame: number;
}

export interface SpotEngine {
  readonly captureSpot?: () => SpotCaptured | null;
  readonly getInfo?: () => { readonly frame?: number; readonly running?: boolean } | null;
}

export interface SpotSocket {
  readonly id?: string | undefined;
  readonly on: (event: string, listener: (data: never) => void) => void;
}

/** Turns the picture drawn at capture into JPEG bytes, or null. */
export type SpotShotEncoder = () => Promise<Uint8Array<ArrayBuffer> | null>;

/** Counts frames the page dropped between start and stop; null when it can't tell (a hidden tab). */
export interface FrameMeter {
  readonly stop: () => number | null;
}

/** What each attempt reports (KNEvent 'spot'). Times in whole ms. */
export interface SpotReport {
  readonly reason: SpotReason | 'retry';
  readonly outcome:
    | SpotUploadOutcome
    /** Kept in this browser only: signed out. */
    | 'kept'
    /** The engine had no state to give (not running, mid-step, a peer). */
    | 'not-ready'
    /** KNStateValidator turned the state down. */
    | 'invalid-state'
    /** No snapshot (no canvas, or too big as a JPEG). */
    | 'no-shot'
    /** encodeSpot said no. */
    | 'not-encoded';
  readonly frame?: number | undefined;
  readonly playedMs?: number | undefined;
  readonly bytes?: number | undefined;
  readonly shotBytes?: number | undefined;
  readonly captureMs?: number | undefined;
  readonly encodeMs?: number | undefined;
  readonly gzipMs?: number | undefined;
  readonly gzipIn?: 'worker' | 'main' | null | undefined;
  readonly shotMs?: number | undefined;
  readonly storeMs?: number | undefined;
  readonly stored?: boolean | undefined;
  readonly uploadMs?: number | undefined;
  readonly status?: number | undefined;
  readonly dropped?: number | null;
  readonly detail?: string | undefined;
}

export interface SpotPageDeps {
  readonly socket: SpotSocket;
  readonly engine: () => SpotEngine | null | undefined;
  /** window._knCoreHash and core-info's stateFormat. */
  readonly core: () => SpotCore;
  readonly signedIn: () => boolean;
  /** The room grant (window.KNGetClipPresence); undefined once the page has left. Checked again here. */
  readonly grant: () => SpotGrant | null | undefined;
  /** Starts the game picture (canvasSnapshot); its encoder makes it a JPEG. Null: no picture. */
  readonly snapshot: () => SpotShotEncoder | null;
  /** window.KNStateValidator.validate. */
  readonly validateState?: ((state: Uint8Array) => StateValidation) | undefined;
  readonly report: (report: SpotReport) => void;
  /** The quiet line in the ⋯ menu: its words, or null for none. */
  readonly notice: (text: string | null) => void;
  /** Play between timed spots (default 5 minutes). */
  readonly everyMs?: number;
  /**
   * Settles once the page knows which core it runs (window._knCoreReady):
   * until then an unset core hash could be a core-info still on its way, not
   * the stock core.
   */
  readonly coreReady?: () => Promise<void> | null | undefined;
  readonly uploadTimeoutMs?: number;
  readonly shelf?: SpotShelf;
  readonly gzip?: SpotGzipper | SpotGzip;
  readonly fetch?: typeof fetch;
  readonly subtle?: SubtleCrypto | null;
  /** A monotonic clock, ms. */
  readonly now?: () => number;
  /** The wall clock, ms since the epoch (a spot's capturedAt). */
  readonly wallClock?: () => number;
  readonly frameMeter?: () => FrameMeter | null;
  readonly wait?: (ms: number) => Promise<void>;
}

/** The test knob: ?spotsEvery=<seconds of play> (tests/spots-solo.mjs). Never below 10 s. */
export const everyMsFrom = (search: string): number => {
  const seconds = Number(new URLSearchParams(search).get('spotsEvery'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.max(MIN_EVERY_MS, seconds * 1000) : SPOT_EVERY_MS;
};

/** How long the snapshot waits for the emulator's next drawn frame before it takes the canvas as it is. */
const SHOT_DRAW_WAIT_MS = 1500;

/**
 * The game canvas as a ≤320 px JPEG of at most 64 KiB. A WebGL canvas can be
 * read only in the task that drew it (afterwards its buffer may be empty, and
 * kn-present.js skips some redraws), so the picture is taken right after the
 * emulator's next drawn frame, a frame or so after the state: the engine's
 * onNextDrawnFrame. Without a frame in time, the canvas as it is.
 */
export const canvasSnapshot =
  (source: () => HTMLCanvasElement | null | undefined, nextDrawnFrame?: (draw: () => void) => void) =>
  (): SpotShotEncoder | null => {
    if (!source()?.width) return null;
    const still = document.createElement('canvas');
    const draw = (): boolean => {
      const canvas = source();
      if (!canvas?.width || !canvas.height) return false;
      still.width = Math.min(SPOT_SHOT_WIDTH, canvas.width);
      still.height = Math.max(1, Math.round((canvas.height * still.width) / canvas.width));
      try {
        still.getContext('2d')?.drawImage(canvas, 0, 0, still.width, still.height);
        return true;
      } catch {
        return false; // a lost GL context
      }
    };
    const drawn = new Promise<boolean>((resolve) => {
      if (!nextDrawnFrame) {
        resolve(draw());
        return;
      }
      let done = false;
      const once = () => {
        if (done) return;
        done = true;
        resolve(draw());
      };
      nextDrawnFrame(once);
      setTimeout(once, SHOT_DRAW_WAIT_MS);
    });
    return async () => {
      if (!(await drawn)) return null;
      for (const quality of SHOT_QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) => still.toBlob(resolve, 'image/jpeg', quality));
        if (!blob) return null;
        if (blob.size <= SPOT_SHOT_MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
      return null;
    };
  };

/**
 * Frames the page dropped: requestAnimationFrame gaps past one frame, as the
 * spec measured them. The meter starts right before the synchronous capture,
 * so the first gap counts from then (`now`, on rAF's clock): a capture that
 * blocks for 100 ms shows up as the frames it cost.
 */
export const rafMeter =
  (raf: (callback: FrameRequestCallback) => number, now: () => number = () => performance.now(), frameMs = 1000 / 60) =>
  (): FrameMeter => {
    let last = now();
    let ticks = 0;
    let dropped = 0;
    let running = true;
    const loop = (time: number) => {
      if (!running) return;
      dropped += Math.max(0, Math.round((time - last) / frameMs) - 1);
      last = Math.max(last, time);
      ticks++;
      raf(loop);
    };
    raf(loop);
    return {
      stop: () => {
        running = false;
        return ticks >= 1 ? dropped : null;
      },
    };
  };

interface GameStartData {
  readonly mode?: string | null;
  readonly matchId?: string | null;
  readonly romHash?: string | null;
}

export const createSpotPage = (deps: SpotPageDeps) => {
  const shelf = deps.shelf ?? idbShelf();
  const gzipper: SpotGzipper =
    typeof deps.gzip === 'function' ? { gzip: deps.gzip, ranIn: () => null } : (deps.gzip ?? workerGzip());
  const call = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const subtle = deps.subtle === undefined ? (globalThis.crypto?.subtle ?? null) : deps.subtle;
  const now = deps.now ?? (() => performance.now());
  const wallClock = deps.wallClock ?? (() => Date.now());
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const everyFrames = framesIn(deps.everyMs ?? SPOT_EVERY_MS);
  const uploadTimeoutMs = deps.uploadTimeoutMs ?? SPOT_UPLOAD_TIMEOUT_MS;

  let phase: SpotPhase = IDLE;
  let room: SpotRoom | null = null;
  let pendingStart: GameStartData | null = null;
  let failuresInARow = 0;
  /** The server said there's no account: stop asking it on this page. */
  let accountless = false;
  /** Spots being encoded, kept or uploaded, and shelved spots going up. */
  const inFlight = new Set<Promise<void>>();
  /** New spots until their local copy is kept: one at a time, except on the way out. Uploads don't hold it. */
  const spotsInFlight = new Set<Promise<void>>();
  /** Shelved spots this page already tried to finish (once per page load). */
  const retried = new Set<string>();
  let shownNotice: string | null = null;
  let lastWhy: NotSolo | null = null;
  let coreSettled = false;

  const alone = () => isAlone(room, deps.socket.id);
  const showNotice = () => {
    const kind = menuNotice(phase, failuresInARow);
    const text = kind ? SPOT_COPY[kind] : null;
    if (text === shownNotice) return;
    shownNotice = text;
    deps.notice(text);
  };
  const ms = (from: number) => Math.round(now() - from);
  const report = (r: SpotReport) => {
    try {
      deps.report(r);
    } catch {
      // Reporting never stops a spot.
    }
  };

  const uploading = () => deps.signedIn() && !accountless;
  const grantNow = (): SpotGrant | null => {
    const grant = deps.grant();
    return isSpotGrant(grant) ? grant : null;
  };
  const settle = (outcome: SpotUploadOutcome) => {
    if (outcome === 'signed-out') accountless = true;
    if (outcome === 'saved') failuresInARow = 0;
    else if (isUploadFailure(outcome)) failuresInARow++;
    showNotice();
  };

  const upload = async (
    header: SpotHeader,
    file: Uint8Array<ArrayBuffer>,
    shot: Uint8Array<ArrayBuffer>,
    auth: SpotGrant,
  ) => {
    const t0 = now();
    const result = await uploadSpot({ auth, header, file, shot }, call, timeoutSignal(uploadTimeoutMs));
    await shelf.mark(
      header.romHash,
      header.capturedAt,
      result.outcome === 'saved' ? 'done' : keepsPending(result.outcome) ? 'pending' : 'refused',
    );
    settle(result.outcome);
    return { ...result, uploadMs: ms(t0) };
  };

  const track = (work: Promise<void>) => {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
    return work;
  };

  /** The spot this browser kept for `romHash` and didn't get to the account: one more go. */
  const finishShelved = (romHash: string, auth: SpotGrant) =>
    track(
      (async () => {
        const held = await shelf.get(romHash);
        if (held?.upload !== 'pending' || !uploading()) return;
        const result = await upload(held.header, held.file, held.shot, auth);
        report({
          reason: 'retry',
          outcome: result.outcome,
          bytes: held.file.length,
          shotBytes: held.shot.length,
          uploadMs: result.uploadMs,
          status: result.status,
        });
      })().catch(() => undefined),
    );

  const finishShelvedNow = (romHash: string) => {
    if (!uploading()) return;
    const auth = grantNow();
    if (auth) void finishShelved(romHash, auth);
  };

  /**
   * Steps 2 and 3 for a capture taken a moment ago. `stored` resolves once
   * the local copy is kept (or couldn't be).
   */
  const keep = (
    reason: SpotReason,
    captured: SpotCaptured,
    captureMs: number,
    shot: SpotShotEncoder,
    meter: FrameMeter | null,
    game: { romHash: string; playedMs: number; capturedAt: number },
    auth: SpotGrant | null,
    whenStored: () => void,
  ) => {
    // The next spot may start once this one's local copy is kept; its upload carries on alone.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    spotsInFlight.add(gate);
    const onStored = () => {
      spotsInFlight.delete(gate);
      release();
      whenStored();
    };
    return track(
      (async () => {
        const base = { reason, frame: captured.frame, playedMs: game.playedMs, captureMs };
        const core = deps.core();
        let gzipMs = 0;
        const t0 = now();
        const encoded = await encodeSpot(
          {
            stateFormat: core.stateFormat ?? 0,
            coreHash: core.coreHash ?? '',
            romHash: game.romHash,
            playedMs: game.playedMs,
            capturedAt: game.capturedAt,
            state: captured.state,
            save: captured.save ?? new Uint8Array(0),
          },
          {
            subtle,
            gzip: async (raw) => {
              const g0 = now();
              try {
                return await gzipper.gzip(raw);
              } finally {
                gzipMs = ms(g0);
              }
            },
          },
        );
        const encodeMs = ms(t0);
        const dropped = meter?.stop() ?? null;
        const timing = { ...base, encodeMs, gzipMs, gzipIn: gzipper.ranIn(), dropped };
        if (!encoded.ok) {
          onStored();
          report({ ...timing, outcome: 'not-encoded', detail: encoded.reason });
          return;
        }
        const s0 = now();
        const jpeg = await shot().catch(() => null);
        const shotMs = ms(s0);
        if (!jpeg) {
          onStored();
          report({ ...timing, shotMs, outcome: 'no-shot', bytes: encoded.file.length });
          return;
        }
        const { header, file } = encoded;
        const k0 = now();
        const stored = await shelf
          .put({ romHash: header.romHash, capturedAt: header.capturedAt, header, file, shot: jpeg, upload: 'pending' })
          .catch(() => false);
        const sizes = { bytes: file.length, shotBytes: jpeg.length, shotMs, storeMs: ms(k0), stored };
        onStored();
        if (!uploading() || !auth) {
          report({ ...timing, ...sizes, outcome: 'kept' });
          return;
        }
        const result = await upload(header, file, jpeg, auth);
        report({
          ...timing,
          ...sizes,
          outcome: result.outcome,
          uploadMs: result.uploadMs,
          status: result.status,
        });
      })().catch((error: Error) => {
        onStored();
        report({ reason, outcome: 'failed', detail: String(error).slice(0, 200) });
      }),
    );
  };

  /**
   * Take a spot now if one is due. Returns the work for the local copy and
   * the upload, or null when nothing was taken.
   */
  const take = (reason: SpotReason, onStored: () => void = () => {}): Promise<void> | null => {
    if (phase.tag !== 'solo') return null;
    const engine = deps.engine();
    const info = engine?.getInfo?.();
    const frame = info?.running && typeof info.frame === 'number' ? info.frame : null;
    if (!isDue(phase, reason, frame, everyFrames)) {
      // Nothing new to save, but the last one didn't make it up: try it again.
      if (failuresInARow > 0 && !inFlight.size && reason !== 'timer') {
        finishShelvedNow(phase.game.romHash);
      }
      return null;
    }
    if (spotsInFlight.size && reason !== 'end' && reason !== 'leave') return null; // one at a time, except on the way out
    const meter = deps.frameMeter?.() ?? null;
    const c0 = now();
    const captured = engine?.captureSpot?.() ?? null;
    const captureMs = ms(c0);
    const capturedAt = wallClock();
    if (!captured) {
      meter?.stop();
      // Not again at this frame: the timer would ask every few seconds.
      if (frame !== null) phase = taken(phase, frame);
      report({ reason, outcome: 'not-ready', captureMs });
      return null;
    }
    const shot = deps.snapshot();
    const validation = deps.validateState?.(captured.state) ?? { valid: true };
    if (!validation.valid) {
      meter?.stop();
      report({
        reason,
        outcome: 'invalid-state',
        frame: captured.frame,
        captureMs,
        detail: validation.reason,
      });
      return null;
    }
    if (!shot) {
      meter?.stop();
      report({ reason, outcome: 'no-shot', frame: captured.frame, captureMs });
      return null;
    }
    const { game } = phase;
    phase = taken(phase, captured.frame);
    return keep(
      reason,
      captured,
      captureMs,
      shot,
      meter,
      { romHash: game.romHash, playedMs: playedMs(game.clock, captured.frame), capturedAt },
      // The grant now, while the seat is live: Leave gives it up right after.
      grantNow(),
      onStored,
    );
  };

  const resolveStart = () => {
    if (!pendingStart || !room) return;
    // The room view sends a game's start before the roster that goes with it:
    // decide on the roster of this match, not the one before it.
    if (pendingStart.matchId && room.matchId !== undefined && room.matchId !== pendingStart.matchId) return;
    // An unset core hash means the stock core only once core-info has had its say.
    if (!coreSettled && spotsOff(deps.core(), subtle) !== null) return;
    const data = pendingStart;
    pendingStart = null;
    const players = Object.values(room.players ?? {});
    const seated = players.some((p) => p.socketId === deps.socket.id);
    const started = startGame({
      mode: data.mode,
      matchId: data.matchId,
      romHash: data.romHash,
      seated,
      alone: alone(),
      off: spotsOff(deps.core(), subtle),
    });
    if (phase.tag === 'gone') return;
    phase = started.phase;
    lastWhy = started.why;
    showNotice();
    // A spot an earlier page kept but didn't get up: once per page, now that the seat is alone with this game.
    if (phase.tag === 'solo') {
      const key = phase.game.romHash;
      if (!retried.has(key)) {
        retried.add(key);
        finishShelvedNow(key);
      }
    }
  };

  const onRoom = (data: SpotRoom) => {
    room = data;
    resolveStart();
    phase = roomChanged(phase, alone());
    showNotice();
  };
  const onGameStarted = (data: GameStartData) => {
    pendingStart = data ?? {};
    resolveStart();
  };
  const onGameEnded = () => {
    pendingStart = null;
    phase = gameEnded(phase);
    showNotice();
  };

  const leaving = (reason: 'end' | 'leave', holdMs: number = SPOT_HOLD_MS): Promise<void> | null => {
    let stored: () => void = () => {};
    const storedNow = new Promise<void>((resolve) => (stored = resolve));
    const work = take(reason, stored);
    if (reason === 'leave') {
      phase = { tag: 'gone' };
      showNotice();
    }
    // End game: the page stays in the room, so the upload carries on; hold only until the copy is kept.
    // Leave: the seat goes and the page with it, so hold for the upload too.
    const waitFor = work ? (reason === 'end' ? storedNow : work) : inFlight.size ? Promise.all(inFlight) : null;
    if (!waitFor) return null;
    return Promise.race([waitFor.then(() => undefined), wait(holdMs)]);
  };

  const coreReady = deps.coreReady?.();
  if (coreReady) {
    void coreReady
      .catch(() => undefined)
      .finally(() => {
        coreSettled = true;
        resolveStart();
      });
  } else coreSettled = true;

  return {
    /** users-updated. */
    room: onRoom,
    /** game-started. */
    gameStarted: onGameStarted,
    /** game-ended. */
    gameEnded: onGameEnded,
    /** The ⋯ menu opened. */
    menuOpened: () => void take('menu'),
    /** The tab was hidden: the game pauses. */
    paused: () => void take('pause'),
    /** The timer's look at the frame count. */
    tick: () => void take('timer'),
    /** End game or Leave: a promise to wait on (at most holdMs), or null when there's nothing to wait for. */
    leaving,
    /** Wire the room's events, the timer and the tab's visibility. */
    attach: () => {
      deps.socket.on('users-updated', (data: SpotRoom) => onRoom(data));
      deps.socket.on('game-started', (data: GameStartData) => onGameStarted(data));
      deps.socket.on('game-ended', () => onGameEnded());
      setInterval(
        () => void take('timer'),
        Math.min(TIMER_LOOK_MS, Math.max(1000, (deps.everyMs ?? SPOT_EVERY_MS) / 4)),
      );
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) void take('pause');
      });
    },
    /** For tests and the console. */
    state: () => ({ phase, failuresInARow, why: lastWhy, inFlight: inFlight.size, notice: shownNotice }),
    /** Settles when every spot in flight has. */
    idle: async () => {
      while (inFlight.size) await Promise.all(inFlight);
    },
  };
};

export type SpotPage = ReturnType<typeof createSpotPage>;
