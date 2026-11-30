/*
 * The CouchBot level marks, as SVG and HTML strings (web/static/couchbots.css
 * sizes and colours them). Pure: no DOM, and nothing from a player goes in.
 *
 * - Heat bars, everywhere: four ascending bars, and the filled count is the
 *   level. Unfair fills all four.
 * - The CouchBot's face, wherever it's big enough to see: the --icon-bot head
 *   from play.css, sleepy on Easy, awake on Medium (exactly today's icon),
 *   focused on Hard, and up to something on Unfair.
 * - A label: the mark and the word. Unfair's word is stamped on, crooked.
 *
 * Every mark is drawn in currentColor and hidden from screen readers: the
 * word next to it says the level.
 */
import { type CouchBotGame, LEVELS, type Level, levelCopy, levelName, levelNumber } from './levels.ts';

const n = (value: number): string => String(Math.round(value * 1000) / 1000);

/** The outer <svg>. Its em size is for a page without couchbots.css; the stylesheet sizes it otherwise. */
const svg = (kind: string, level: Level, width: number, height: number, body: string): string =>
  `<svg class="${kind}" data-level="${level}" viewBox="0 0 ${width} ${height}" width="${n(width / height)}em" height="1em"` +
  ` fill="currentColor" overflow="visible" aria-hidden="true" focusable="false">${body}</svg>`;

/** Bar heights, left to right, on an 18-unit-tall box. */
const BAR_HEIGHTS = [6, 10, 14, 18] as const;

/** The heat bars: `levelNumber(level)` filled, the rest faint outlines. Every level's bars fit inside their box. */
export function bars(level: Level): string {
  const filled = levelNumber(level);
  let body = '';
  BAR_HEIGHTS.forEach((height, i) => {
    const x = i * 6;
    body +=
      i < filled
        ? `<rect class="cb-on" x="${x}" y="${18 - height}" width="4" height="${height}" rx="1"/>`
        : `<rect class="cb-off" x="${n(x + 0.6)}" y="${n(18 - height + 0.6)}" width="2.8" height="${n(height - 1.2)}"` +
          ` rx="0.6" fill="none" stroke="currentColor" stroke-width="1.2" opacity="0.4"/>`;
  });
  return svg('cb-bars', level, 22, 18, body);
}

/** The head and ears of play.css's --icon-bot; each level cuts its own eyes and mouth out of the head. */
const HEAD = 'M7 6h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z';
const EARS = 'M1 11h2v5H1zm20 0h2v5h-2z';
const ANTENNA = '<path d="M12 1.5a1.5 1.5 0 0 1 .75 2.8V6h-1.5V4.3A1.5 1.5 0 0 1 12 1.5z"/>';

const FEATURES: Readonly<Record<Level, string>> = {
  // Sleepy: heavy lids, a small mouth.
  easy: 'M6.9 11.9h4.2a2.1 2.1 0 0 1-4.2 0zM12.9 11.9h4.2a2.1 2.1 0 0 1-4.2 0zM10.3 16.4h3.4v1.2h-3.4z',
  // Awake: today's --icon-bot.
  medium:
    'M9 10.5a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5zM15 10.5a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5zM9 16.25h6v1.25H9z',
  // Focused: brows down to the middle, a flat mouth.
  hard: 'M6.8 10.9l4.3 1.9v1.5H6.8zM17.2 10.9l-4.3 1.9v1.5h4.3zM8.4 16.3h7.2v1.3H8.4z',
  // Up to something: steeper brows, and a smirk.
  unfair: 'M6.6 10.1l4.9 2.6-.7 1.7H6.6zM17.4 10.1l-4.9 2.6.7 1.7h4.2zM7.8 16.6h6.9l1.8-1.6v1.8l-1.3 1.2H7.8z',
};

const ANTENNAS: Readonly<Record<Level, string>> = {
  // Drooping off to one side.
  easy:
    '<path d="M12 6.2V5.4l3.2-1.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"' +
    ' stroke-linejoin="round"/><circle cx="16.1" cy="3.1" r="1.5"/>',
  medium: ANTENNA,
  hard: ANTENNA,
  unfair: ANTENNA,
};

/** The CouchBot's face at `level`, on a 24-unit square. Reads from about 40 px; below that, use the bars. */
export function face(level: Level): string {
  return svg(
    'cb-face',
    level,
    24,
    24,
    `<path fill-rule="evenodd" d="${HEAD}${FEATURES[level]}"/><path d="${EARS}"/>${ANTENNAS[level]}`,
  );
}

export interface LabelOptions {
  /** Lead with the CouchBot's face, for places big enough to see it. */
  readonly face?: boolean;
}

/**
 * The level's mark and its word: "▮▮▮ Hard". The word is in the text around it,
 * except Unfair's, which is stamped on. Scales with font-size.
 */
export function label(level: Level, options: LabelOptions = {}): string {
  const word = level === 'unfair' ? 'cb-word cb-stamp' : 'cb-word';
  return (
    `<span class="cb-level" data-level="${level}">${options.face === true ? face(level) : ''}` +
    `${bars(level)}<span class="${word}">${levelName(level)}</span></span>`
  );
}

const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);
const attr = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES.get(c) ?? c);

export interface PickerOptions {
  /** The radios' name: one per picker, unique on the page. */
  readonly name: string;
  /** What screen readers call the group, like "Player 2's CouchBot level". */
  readonly label: string;
  /** Shows each level's tell for this game when its segment is hovered. */
  readonly game?: CouchBotGame;
}

/**
 * The level picker: four native radios in a role="radiogroup", drawn as a
 * segmented control with the pick on a light key. Arrow keys move the pick.
 * Listen for `change` and read the radio's value with parseLevel.
 */
export function picker(selected: Level, options: PickerOptions): string {
  const { game } = options;
  const segments = LEVELS.map((level) => {
    const tip = game ? ` data-tip="${attr(`${levelName(level)}: ${levelCopy(game, level).tell}`)}"` : '';
    const checked = level === selected ? ' checked' : '';
    return (
      `<label class="cb-seg" data-level="${level}"${tip}>` +
      `<input class="cb-radio" type="radio" name="${attr(options.name)}" value="${level}"${checked}>` +
      `${bars(level)}<span class="cb-seg-word">${levelName(level)}</span></label>`
    );
  });
  return `<div class="cb-picker" role="radiogroup" aria-label="${attr(options.label)}">${segments.join('')}</div>`;
}
