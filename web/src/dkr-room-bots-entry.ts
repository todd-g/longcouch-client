import { startDkrRoom } from './dojo/game/dkr/room.ts';

declare global {
  interface Window {
    KNDkrBots?: { start: typeof startDkrRoom };
  }
}

window.KNDkrBots = { start: startDkrRoom };
