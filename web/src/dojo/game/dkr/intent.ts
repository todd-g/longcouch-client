export interface BattleIntent {
  target: string;
  action: string;
  red: string;
  fire: boolean;
}
export const BASE_BATTLE_INTENT: BattleIntent = {
  target: 'nearest_kart',
  action: 'collect_red',
  red: 'closest_red',
  fire: true,
};

export const character = (id: number): string =>
  ['Krunch', 'Bumper', 'Tiptup', 'Conker', 'Timber', 'Banjo', 'Drumstick', 'Pipsy', 'T.T.', 'Diddy'][id] ??
  `Kart ${id}`;
