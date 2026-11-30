import { goldenEyeRoomBots } from './dojo/game/ge/room.ts';

declare global {
  interface Window {
    KNGoldenEyeBots: typeof goldenEyeRoomBots;
  }
}

window.KNGoldenEyeBots = goldenEyeRoomBots;
