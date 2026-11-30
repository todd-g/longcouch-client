/** USA decomp c4356466: front.c mp_chr_setup and assets/obseg/chr records.
 * These two normal male characters share the Bond body. Declared model dimensions
 * are compared in the character audit; radius is not height. */
export const CHARACTER_PROFILES = [
  {
    id: 37,
    name: 'Dave',
    bodyId: 5,
    headId: 51,
    bodyScale: 1,
    animationScale: 1.0446,
    perspective: 1.0446,
    headScale: 1,
    bodyRadius: 1285.0543,
    headRadius: 218.35564,
  },
  {
    id: 46,
    name: 'Shaun',
    bodyId: 5,
    headId: 48,
    bodyScale: 1,
    animationScale: 1.0446,
    perspective: 1.0446,
    headScale: 1,
    bodyRadius: 1285.0543,
    headRadius: 218.35564,
  },
] as const;
const orders = {
  'dave-shaun': [37, 46],
  'shaun-dave': [46, 37],
  'temple-duel': [0, 1],
  'temple-trio': [0, 1, 2],
  'temple-ffa': [0, 1, 2, 3],
} as const;
export type CharacterOrder = keyof typeof orders;
export const CHARACTER_ORDERS: readonly CharacterOrder[] = ['dave-shaun', 'shaun-dave'];
export const DEFAULT_ORDER: CharacterOrder = 'dave-shaun';
export const charactersFor = (order: CharacterOrder) => orders[order];
export function orderFor(characters: readonly number[]): CharacterOrder {
  // Practice menu setups stay local and have no stored envelope.
  for (const order of [...CHARACTER_ORDERS, 'temple-ffa'] as const) {
    const ids = charactersFor(order);
    if (
      Array.isArray(characters) &&
      characters.length === ids.length &&
      ids.every((id, slot) => characters[slot] === id)
    )
      return order;
  }
  throw Error('Unknown GoldenEye character order');
}
export const otherOrder = (order: CharacterOrder): CharacterOrder =>
  order === 'dave-shaun' ? 'shaun-dave' : 'dave-shaun';
export const characterName = (id: number): string =>
  CHARACTER_PROFILES.find((p) => p.id === id)?.name ??
  ['Bond', 'Natalya', 'Trevelyan', 'Xenia'][id] ??
  `Character ${id}`;
