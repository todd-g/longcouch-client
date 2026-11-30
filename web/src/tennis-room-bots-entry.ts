import { startTennisRoom } from './dojo/game/tennis/room.ts';

declare global {
  interface Window {
    KNTennisBots?: { start: typeof startTennisRoom };
  }
}

window.KNTennisBots = { start: startTennisRoom };
