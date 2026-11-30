/** Match-bound runtime reports. Loading the emulator is not running a game. */
import { Schema } from 'effect';

export const GameRunning = Schema.Struct({ matchId: Schema.String, running: Schema.Boolean });
export type GameRunningReport = typeof GameRunning.Type;

interface GameplayVideo {
  isConnected: boolean;
  readyState: number;
  currentTime: number;
  paused: boolean;
  requestVideoFrameCallback?: (callback: () => void) => number;
}
interface Socket {
  connected: boolean;
  id?: string;
  emit: (event: string, data: GameRunningReport) => void;
  on: (event: string, listener: (data: { players?: Record<string, { socketId: string }> }) => void) => void;
}

export const createGameplayReporter = () => {
  let socket: Socket | undefined;
  let currentMatch: () => string | null | undefined = () => null;
  let runningMatch: string | null = null;
  let videoGeneration = 0;
  const send = (matchId: string, running: boolean) => {
    if (socket?.connected) socket.emit('game-running', { matchId, running });
  };
  const report = (running: boolean, matchId = currentMatch()) => {
    if (!matchId || matchId !== currentMatch()) return;
    if (!running) videoGeneration++;
    if (running) {
      if (runningMatch === matchId) return;
      runningMatch = matchId;
    } else {
      if (runningMatch !== matchId) return;
      runningMatch = null;
    }
    send(matchId, running);
  };
  return {
    report,
    attach: (s: Socket, match: typeof currentMatch) => {
      socket = s;
      currentMatch = match;
      // The server clears reports on disconnect. Resend only after admission,
      // when this socket appears in the roster, never merely on socket connect.
      s.on('users-updated', (data: { players?: Record<string, { socketId: string }> }) => {
        if (
          runningMatch &&
          runningMatch === currentMatch() &&
          Object.values(data.players ?? {}).some((p) => p.socketId === s.id)
        ) {
          send(runningMatch, true);
        }
      });
      s.on('game-started', () => {
        runningMatch = null;
        videoGeneration++;
      });
      s.on('game-ended', () => {
        videoGeneration++;
        if (runningMatch) send(runningMatch, false);
        runningMatch = null;
      });
    },
    unload: () => {
      videoGeneration++;
      if (runningMatch) send(runningMatch, false);
      runningMatch = null;
    },
    /** Video frame callbacks prove decoded video, rather than metadata/boot. */
    watchVideo: (video: GameplayVideo, matchId = currentMatch()) => {
      if (!matchId) return;
      const generation = ++videoGeneration;
      const firstFrame = () => {
        if (generation === videoGeneration && video.isConnected) report(true, matchId);
      };
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(firstFrame);
      else {
        const check = () => {
          if (generation !== videoGeneration || matchId !== currentMatch() || !video.isConnected) return;
          if (video.readyState >= 2 && video.currentTime > 0 && !video.paused) firstFrame();
          else setTimeout(check, 100);
        };
        setTimeout(check, 100);
      }
    },
  };
};

export const gameplay = createGameplayReporter();
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => gameplay.unload());
