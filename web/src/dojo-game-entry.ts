import './dojo/host.ts';
import { authorize } from './dojo/game/brain.ts';
import { create as createRace } from './dojo/game/run.ts';

import type { BotSetup } from './dojo/multi-types.ts';
import { STRATEGIES } from './dojo/game/dkr/questions.ts';
import { validateBots, createBattle } from './dojo/game/dkr/run.ts';
import { ROM_SHA1 } from './dojo/game/dkr/state.ts';
import { createBattle as createGoldenEye, validateBots as validateGeBots } from './dojo/game/ge/run.ts';
import { STRATEGIES as GE_STRATEGIES } from './dojo/game/ge/modes.ts';
import { ROM_SHA1 as GE_ROM } from './dojo/game/ge/state.ts';
let selectedGame: string | undefined;
let bots: BotSetup[] | undefined;
let created = false;
window.KNDojoGame = {
  strategies: (game) => {
    selectedGame = game;
    return game === 'goldeneye-007' ? GE_STRATEGIES.map((s) => ({ ...s })) : STRATEGIES.map((s) => ({ ...s }));
  },
  botCounts: (game) => (game === 'goldeneye-007' ? [2] : [1, 2]),
  setBots(next) {
    if (created) throw Error('Reload to change the bot line-up');
    if (selectedGame === 'goldeneye-007') validateGeBots(next);
    else validateBots(next);
    bots = next.map((b) => ({ ...b }));
  },
  async create(container, rom) {
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', rom)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('');
    if (hash !== ROM_SHA1 && hash !== GE_ROM && (bots?.length ?? 1) !== 1)
      throw Error('Two bots require Diddy Kong Racing');
    created = true;
    if (hash === GE_ROM) return createGoldenEye(container, rom, bots);
    return hash === ROM_SHA1 ? createBattle(container, rom, bots) : createRace(container, rom);
  },
  authorize,
};
