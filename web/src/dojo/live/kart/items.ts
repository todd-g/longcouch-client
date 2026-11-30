/*
 * The items a kart holds, as small drawings for the race-order tower's item
 * slot: our own simple shapes, not the game's art. Pure SVG strings from our
 * own constants; the words that go with them are words.ts's itemWords.
 */
import type { ItemName } from '../../game/mk64/race-watch.ts';

const SHELL = (fill: string): string =>
  `<path d="M3 16C3 10 7 5.5 12 5.5S21 10 21 16z" fill="${fill}"/>` +
  '<path d="M8.6 8.4 12 6.8l3.4 1.6v3.8L12 13.8l-3.4-1.6zM3.8 12.6l4.8-.4M20.2 12.6l-4.8-.4M12 13.8V16" fill="none" stroke="#0e1218" stroke-opacity=".38" stroke-width="1.1"/>' +
  '<rect x="2" y="15.4" width="20" height="4" rx="2" fill="#f3ead6"/>';
const MUSHROOM = (cap: string, spots: string): string =>
  `<path d="M2.5 13.2C2.5 7.6 6.8 3.5 12 3.5s9.5 4.1 9.5 9.7c0 .7-.5 1.1-1.2 1.1H3.7c-.7 0-1.2-.4-1.2-1.1z" fill="${cap}"/>` +
  `<circle cx="12" cy="7.6" r="2.3" fill="${spots}"/><circle cx="6.4" cy="10.6" r="1.7" fill="${spots}"/><circle cx="17.6" cy="10.6" r="1.7" fill="${spots}"/>` +
  '<path d="M7.6 14.3h8.8l-.4 4.6c-.1 1.3-1.2 2.3-2.5 2.3h-3c-1.3 0-2.4-1-2.5-2.3z" fill="#f3ead6"/>' +
  '<path d="M10.3 16.4v1.6M13.7 16.4v1.6" stroke="#0e1218" stroke-width="1.3" stroke-linecap="round"/>';
const BANANA =
  '<path d="M5.2 4.2c.9 7.6 5.6 12.7 14.3 13.1-1.7 2.6-5.2 3.7-8.6 2.4C6.5 18 3.8 12.6 4.2 5.3z" fill="#f2d16b"/>' +
  '<path d="M5.2 4.2c.9 7.6 5.6 12.7 14.3 13.1" fill="none" stroke="#c9a640" stroke-width="1.1"/>' +
  '<path d="M4.1 3.2l1.6 1.4" stroke="#7a5a2a" stroke-width="2" stroke-linecap="round"/>';

const DRAWINGS: Readonly<Record<Exclude<ItemName, 'none'>, string>> = {
  banana: BANANA,
  'banana-bunch': BANANA,
  'green-shell': SHELL('#5fd27a'),
  'triple-green-shell': SHELL('#5fd27a'),
  'red-shell': SHELL('#ff6b6b'),
  'triple-red-shell': SHELL('#ff6b6b'),
  'blue-shell': SHELL('#5aa8ff') + '<path d="M3.4 9.6 0.8 7.2l3.6.2zM20.6 9.6l2.6-2.4-3.6.2z" fill="#f3ead6"/>',
  lightning:
    '<path d="M14 1.8 4.6 13.4h5.6l-2.4 8.8 10.6-12.6h-5.8z" fill="#f2c84b" stroke="#fff3c9" stroke-width="1" stroke-linejoin="round"/>',
  'fake-item-box':
    '<rect x="3.5" y="3.5" width="17" height="17" rx="3" fill="#ff6b6b" fill-opacity=".22" stroke="#ff8b8b" stroke-width="1.6"/>' +
    '<path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.6" fill="none" stroke="#ffd2cf" stroke-width="1.8" stroke-linecap="round"/>' +
    '<circle cx="12" cy="16.6" r="1.1" fill="#ffd2cf"/>',
  star:
    '<path d="M12 2.2l2.9 6 6.6.8-4.9 4.5 1.3 6.5L12 16.8 6.1 20l1.3-6.5L2.5 9l6.6-.8z" fill="#f5c518" stroke="#fff1a8" stroke-width="1" stroke-linejoin="round"/>' +
    '<path d="M10.2 10.4v2.2M13.8 10.4v2.2" stroke="#0e1218" stroke-width="1.5" stroke-linecap="round"/>',
  boo:
    '<path d="M12 3.2c4.6 0 8 3.4 8 8v8.6l-2.7-1.8-2.6 1.8-2.7-1.8-2.7 1.8-2.6-1.8L4 19.8v-8.6c0-4.6 3.4-8 8-8z" fill="#eef1f6"/>' +
    '<path d="M8.6 9.6l2 1.2M15.4 9.6l-2 1.2" stroke="#0e1218" stroke-width="1.5" stroke-linecap="round"/>' +
    '<path d="M9.4 13.4h5.2l-.9 1.8h-3.4z" fill="#ff7b72"/>',
  mushroom: MUSHROOM('#ff7b72', '#fff4ea'),
  'double-mushroom': MUSHROOM('#ff7b72', '#fff4ea'),
  'triple-mushroom': MUSHROOM('#ff7b72', '#fff4ea'),
  'super-mushroom': MUSHROOM('#f5c518', '#fff4ea'),
};

/** How many of it, where it's more than one: the slot's little "×3". */
export const ITEM_COUNT: Readonly<Partial<Record<ItemName, number>>> = {
  'banana-bunch': 5,
  'triple-green-shell': 3,
  'triple-red-shell': 3,
  'double-mushroom': 2,
  'triple-mushroom': 3,
};

/** The item's drawing as an <svg>, or empty for none. */
export function itemIcon(item: ItemName): string {
  if (item === 'none') return '';
  return `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">${DRAWINGS[item]}</svg>`;
}
