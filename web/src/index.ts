/**
 * Entry point of the TypeScript core, bundled to web/static/dist/kn-core.js
 * and exposed to the plain-script pages as `window.KNCore`.
 */
import { Effect, Exit, Scope } from 'effect';
import { gameplay } from './gameplay.ts';
import { toolbar } from './toolbar.ts';
import { clipRecording } from './clip-recording.ts';
import { slowDevice } from './slow-device.ts';
import { leanGl } from './gl-lean.ts';
import { fetchCoreFiles, fetchEmulatorFiles } from './core-files.ts';
import { loading } from './loading.ts';
import { loadingRoom } from './loading-room.ts';
import { bootAudio } from './boot-audio.ts';
import { emulatorBoot } from './emulator-boot.ts';
import { mountLobbySettings } from './lobby-settings.ts';
import type * as Brand from './couch-mark.ts';
import { createEffectActor, sendAndAwait } from '@xstate/effect';
import { decodeGameEnded, decodeGameStarted, decodeUsersUpdated } from './protocol.ts';
import { meshHealTargets } from './roster.ts';
import { foldStep } from './lobby-fold.ts';
import { focusBlock } from './focus-block.ts';
import { lobbyTour } from './lobby-tour.ts';
import { pageRoomSounds } from './sounds.ts';
import { pageGameVolume } from './game-volume.ts';
import { results } from './results/index.ts';
import { photobooth } from './photobooth.ts';
import { snaps } from './snap-upload.ts';
import { createSnapViewer, viewerSnap } from './snap-viewer.ts';
import { roomBots } from './room-bots.ts';
import { couchSeats } from './couch-seats.ts';
import { couchbots } from './couchbots/index.ts';
import { verdict } from './couchbots/verdict.ts';
import { spots } from './spots/index.ts';
import { voiceChat } from './voice-chat.ts';
import {
  cartridgeGameName,
  cartridgeStateCacheKey,
  flushCartridgeSave,
  hashCartridgeRom,
  installCartridgeSaveFlush,
  installCartridgeSaveHook,
  useServerStateCache,
} from './cartridge-saves.ts';
import {
  LATE_JOIN_REPORT_AFTER_MS,
  sessionMachine,
  Telemetry,
  type SessionReport,
  type SessionState,
} from './session.ts';

type ReportSink = (report: SessionReport) => void;
type SessionEvent = Parameters<Awaited<ReturnType<typeof startActor>>['send']>[0];

const startActor = (sink: ReportSink, scope: Scope.Scope, lateJoinReportAfterMs: number) =>
  Effect.runPromise(
    createEffectActor(sessionMachine, { input: { lateJoinReportAfterMs } }).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(Telemetry, {
        report: (report) => Effect.sync(() => sink(report)),
      }),
    ),
  );

/**
 * The page's session actor. Events sent before the actor is up are held and
 * delivered in order.
 */
export const createSession = (sink: ReportSink, lateJoinReportAfterMs: number = LATE_JOIN_REPORT_AFTER_MS) => {
  const scope = Effect.runSync(Scope.make());
  const ready = startActor(sink, scope, lateJoinReportAfterMs);
  let actor: Awaited<typeof ready> | undefined;
  const held: SessionEvent[] = [];
  void ready.then((a) => {
    actor = a;
    for (const event of held.splice(0)) a.send(event);
  });

  const state = (): SessionState => (actor ? actor.getSnapshot().value : 'lobby');

  return {
    send: (event: SessionEvent): void => {
      if (actor) actor.send(event);
      else held.push(event);
    },
    state,
    /**
     * Stage 1 cross-check, called when the signaling socket comes back: does
     * the machine agree with play.js about whether a game is on? The
     * answer is read after every earlier event has been processed.
     */
    socketUp: async (page: { gameRunning: boolean }): Promise<boolean> => {
      const a = await ready;
      const snapshot = await Effect.runPromise(sendAndAwait(a, { type: 'socketUp' }));
      const machineState: SessionState = snapshot.value;
      // play.js sets gameRunning as soon as it joins a room in play, before the
      // late-join state arrives, so "a game is on" is every state but the lobby.
      const agrees = (machineState !== 'lobby') === page.gameRunning;
      if (!agrees) {
        sink({ type: 'session-disagree', machine: machineState, gameRunning: page.gameRunning });
      }
      return agrees;
    },
    stop: (): Promise<void> => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};

export const KNCore = {
  cartridgeGameName,
  cartridgeStateCacheKey,
  flushCartridgeSave,
  hashCartridgeRom,
  installCartridgeSaveFlush,
  installCartridgeSaveHook,
  useServerStateCache,
  gameplay,
  toolbar,
  clipRecording,
  slowDevice,
  leanGl,
  loading,
  loadingRoom,
  bootAudio,
  emulatorBoot,
  createSession,
  meshHealTargets,
  foldStep,
  focusBlock,
  lobbyTour,
  sounds: pageRoomSounds(),
  gameVolume: pageGameVolume(),
  results,
  photobooth,
  snaps,
  snapViewer: { create: createSnapViewer, snap: viewerSnap },
  roomBots,
  couchSeats,
  // The round-over card's verdict rides here only: the front page's couchbots.js doesn't need it.
  couchbots: { ...couchbots, verdict },
  spots,
  voiceChat,
  protocol: { decodeUsersUpdated, decodeGameStarted, decodeGameEnded },
};

declare global {
  interface Window {
    KNCore?: Partial<typeof KNCore> & { Brand?: typeof Brand };
  }
}

if (typeof window !== 'undefined') {
  window.KNCore = KNCore;
  fetchCoreFiles();
  void fetchEmulatorFiles();
  if (typeof document !== 'undefined') mountLobbySettings();
  if (typeof document !== 'undefined' && document.getElementById('game-loading')) {
    void import('./game-brand.ts').then(({ mountGameBranding }) => mountGameBranding());
  }
}
