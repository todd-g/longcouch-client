import { startMarioKartRoom } from './dojo/game/mk64/room.ts';

declare global {
  interface Window {
    KNMarioKartBots?: { start: typeof startMarioKartRoom };
  }
}

window.KNMarioKartBots = { start: startMarioKartRoom };
