/* Mario Kart 64's eight drivers. */

/** characterId (include/defines.h), as the results reader names them. */
export const KART_CHARACTERS = ['mario', 'luigi', 'yoshi', 'toad', 'dk', 'wario', 'peach', 'bowser'] as const;
export type KartCharacter = (typeof KART_CHARACTERS)[number];
export const KART_CHARACTER_NAMES: Readonly<Record<KartCharacter, string>> = {
  mario: 'Mario',
  luigi: 'Luigi',
  yoshi: 'Yoshi',
  toad: 'Toad',
  dk: 'Donkey Kong',
  wario: 'Wario',
  peach: 'Peach',
  bowser: 'Bowser',
};
