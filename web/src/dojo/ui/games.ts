/*
 * The games the dojo knows. Each is one cartridge and one place in it, and
 * decides the screen: Mario Kart 64 races (types.ts), Diddy Kong Racing
 * battles (battle-types.ts). The page draws one game per load; switching
 * saves the choice and reloads, because a page runs one emulator. Pure, so
 * tests/ts/dojo-ui.test.ts covers the choosing.
 */

import { isDiddyKongRacing, isMarioKart64 } from './rom-title.ts';

export type GameId = 'mario-kart-64' | 'diddy-kong-racing' | 'goldeneye-007';
export type ScreenMode = 'race' | 'battle';

export interface GameInfo {
  id: GameId;
  title: string;
  /** The one track or arena the bot knows. */
  place: string;
  mode: ScreenMode;
  /** The header's one line. */
  tagline: string;
  /** What the header calls the place. */
  placeLabel: string;
  /** The mock's place, when there's no ROM. */
  practicePlace: string;
  /** The cartridge header's own name says it's this game. */
  matches(romTitle: string | null): boolean;
}

export const GAMES: readonly GameInfo[] = [
  {
    id: 'mario-kart-64',
    title: 'Mario Kart 64',
    place: 'Luigi Raceway',
    mode: 'race',
    tagline: 'A bot drives Mario Kart 64. Watch it think.',
    placeLabel: 'Track',
    practicePlace: 'Practice Loop',
    matches: isMarioKart64,
  },
  {
    id: 'diddy-kong-racing',
    title: 'Diddy Kong Racing',
    place: 'Icicle Pyramid',
    mode: 'battle',
    tagline: 'A bot battles in Diddy Kong Racing. Watch it think.',
    placeLabel: 'Arena',
    practicePlace: 'Practice Pyramid',
    matches: isDiddyKongRacing,
  },
  {
    id: 'goldeneye-007',
    title: 'GoldenEye 007',
    place: 'Temple',
    mode: 'battle',
    tagline: 'Two bots play GoldenEye 007 on Temple.',
    placeLabel: 'Arena',
    practicePlace: 'Temple',
    matches: (title) => !!title && /GOLDENEYE/i.test(title),
  },
];

export const GAME_KEY = 'kn-dojo-game';

const FIRST = GAMES[0]!;

export const gameById = (id: string | null | undefined): GameInfo | null => GAMES.find((g) => g.id === id) ?? null;

/** The game a cartridge is, from its header's name; null for one the dojo doesn't know. */
export const gameOfRom = (romTitle: string | null): GameInfo | null => GAMES.find((g) => g.matches(romTitle)) ?? null;

export interface Choice {
  game: GameInfo;
  /** The mock: no ROM, no emulator. */
  practice: boolean;
}

/**
 * Which game this load draws. `?mock=battle` and `?mock=1` pick the practice
 * battle and race (`?mock=duel`: the battle with two bots); without the game bundle it's practice too, of the saved
 * game. Otherwise the saved choice, else Mario Kart 64.
 */
export function chooseGame(params: URLSearchParams, saved: string | null, hasGameBundle: boolean): Choice {
  const mock = params.get('mock');
  const mocked = params.has('mock') && mock !== '0';
  if (mocked && (mock === 'battle' || mock === 'duel'))
    return { game: gameById('diddy-kong-racing') ?? FIRST, practice: true };
  if (mocked) return { game: FIRST, practice: true };
  return { game: gameById(saved) ?? FIRST, practice: !hasGameBundle };
}

/** The mock's address for a game, so the practice screen's switch moves between the mocks; a battle with two bots is `?mock=duel`. */
export const practiceSearch = (game: GameInfo, bots = 1): string =>
  game.mode === 'battle' ? (bots >= 2 ? '?mock=duel' : '?mock=battle') : '?mock=1';

/** How many bots the practice screen's address asks for: two for `?mock=duel`, else null (the saved line-up decides). */
export const practiceBots = (params: URLSearchParams): number | null => {
  const mock = params.get('mock');
  if (!params.has('mock') || mock === '0') return null;
  return mock === 'duel' ? 2 : 1;
};
