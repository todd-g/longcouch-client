/*
 * Keyboard layouts: which key presses which controller button, what each
 * button does in the games we know, and the short drill that teaches them.
 *
 * A layout is the game's own setting: localStorage 'keyboard-mapping',
 * {keyCode: button bit}, read by KNShared.setupKeyTracking (shared.js) when
 * a game starts or the engine's refreshKeyMap() is called. Unset means the
 * game's DEFAULT_N64_KEYMAP, which is CLASSIC here (tests/test_keys_page.py
 * keeps the two equal), so choosing Classic clears the setting.
 */

export const STORE_KEY = 'keyboard-mapping';

/** keyCode → button bit, as the game stores it. */
export type KeyMap = Readonly<Record<number, number>>;

export type PartId =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'a'
  | 'b'
  | 'z'
  | 'r'
  | 'l'
  | 'cup'
  | 'cdown'
  | 'cleft'
  | 'cright'
  | 'start'
  | 'dup'
  | 'ddown'
  | 'dleft'
  | 'dright';

/** Colour family: the button's colour on the controller. */
export type Kind = 'stick' | 'a' | 'b' | 'c' | 'start' | 'trig' | 'dpad';

export interface Part {
  /** On the key cap. */
  readonly cap: string;
  /** In the readout. */
  readonly name: string;
  readonly kind: Kind;
}

export const PARTS: Readonly<Record<PartId, Part>> = {
  up: { cap: '↑', name: 'Stick up', kind: 'stick' },
  down: { cap: '↓', name: 'Stick down', kind: 'stick' },
  left: { cap: '←', name: 'Stick left', kind: 'stick' },
  right: { cap: '→', name: 'Stick right', kind: 'stick' },
  a: { cap: 'A', name: 'A', kind: 'a' },
  b: { cap: 'B', name: 'B', kind: 'b' },
  z: { cap: 'Z', name: 'Z trigger', kind: 'trig' },
  r: { cap: 'R', name: 'R', kind: 'trig' },
  l: { cap: 'L', name: 'L', kind: 'trig' },
  cup: { cap: 'C↑', name: 'C up', kind: 'c' },
  cdown: { cap: 'C↓', name: 'C down', kind: 'c' },
  cleft: { cap: 'C←', name: 'C left', kind: 'c' },
  cright: { cap: 'C→', name: 'C right', kind: 'c' },
  start: { cap: 'Start', name: 'Start', kind: 'start' },
  dup: { cap: 'D↑', name: 'D-pad up', kind: 'dpad' },
  ddown: { cap: 'D↓', name: 'D-pad down', kind: 'dpad' },
  dleft: { cap: 'D←', name: 'D-pad left', kind: 'dpad' },
  dright: { cap: 'D→', name: 'D-pad right', kind: 'dpad' },
};

/** Button bit (the game's input word) → part. */
export const BIT_PART = new Map<number, PartId>([
  [0, 'a'],
  [1, 'b'],
  [3, 'start'],
  [4, 'dup'],
  [5, 'ddown'],
  [6, 'dleft'],
  [7, 'dright'],
  [10, 'l'],
  [11, 'r'],
  [12, 'z'],
  [16, 'right'],
  [17, 'left'],
  [18, 'down'],
  [19, 'up'],
  [20, 'cleft'],
  [21, 'cright'],
  [22, 'cdown'],
  [23, 'cup'],
]);

/** The controller picture lights the stick as one part. */
export const svgPart = (part: PartId): string => (PARTS[part].kind === 'stick' ? 'stick' : part);

// ── Layouts ──────────────────────────────────────────────────────────────

const CLASSIC = {
  67: 0, // C → A
  88: 1, // X → B
  13: 3, // Enter → Start
  86: 3, // V → Start
  38: 4,
  40: 5,
  37: 6,
  39: 7, // arrows → D-pad
  84: 10, // T → L
  89: 11, // Y → R
  90: 12, // Z → Z
  68: 16,
  65: 17,
  83: 18,
  87: 19, // WASD → stick
  74: 20, // J → C left
  76: 21, // L → C right
  75: 22, // K → C down
  73: 23, // I → C up
} as const satisfies KeyMap;

// Hands apart: Z B A move from Z X C (beside WASD) to H J K, and the C
// buttons go up to a T of I O P over L, so the right hand stays put.
const FIGHT = {
  72: 12, // H → Z
  74: 1, // J → B
  75: 0, // K → A
  13: 3, // Enter → Start
  86: 3, // V → Start
  38: 4,
  40: 5,
  37: 6,
  39: 7, // arrows → D-pad
  84: 10, // T → L
  89: 11, // Y → R
  68: 16,
  65: 17,
  83: 18,
  87: 19, // WASD → stick
  73: 20, // I → C left
  80: 21, // P → C right
  76: 22, // L → C down
  79: 23, // O → C up
} as const satisfies KeyMap;

// Racing: the left hand steers, the gas sits under the right index finger,
// and the left thumb hops into a drift on Space, like a handbrake. Nothing
// in the racers needs the D-pad.
const RACE = {
  68: 16,
  65: 17, // A D → stick left/right (steer)
  83: 18,
  87: 19, // W S → stick up/down
  74: 0, // J → A (gas)
  75: 1, // K → B (brake)
  76: 12, // L → Z (item)
  32: 11, // Space → R (hop, drift)
  81: 10, // Q → L
  13: 3, // Enter → Start
  38: 23,
  40: 22,
  37: 20,
  39: 21, // arrows → C buttons
} as const satisfies KeyMap;

// GoldenEye's default controls (1.1 Honey): the stick walks forward and back
// and turns, the C buttons strafe and look. So W S walk, A D strafe (C
// left/right), and the right hand turns and looks on the arrows.
const SHOOTER = {
  87: 19, // W → stick up (forward)
  83: 18, // S → stick down (back)
  65: 20, // A → C left (strafe left)
  68: 21, // D → C right (strafe right)
  37: 17,
  39: 16, // ← → → stick left/right (turn)
  38: 23, // ↑ → C up (look up)
  40: 22, // ↓ → C down (look down)
  32: 12, // Space → Z (fire)
  16: 11, // Shift → R (aim)
  81: 0, // Q → A (next weapon)
  69: 1, // E → B (action)
  82: 1, // R → B (reload)
  70: 10, // F → L
  13: 3, // Enter → Start
  73: 4,
  75: 5,
  74: 6,
  76: 7, // I K J L → D-pad
} as const satisfies KeyMap;

/** The kinds of game we can say something about. */
export type Genre = 'fight' | 'race' | 'shoot';

export type LayoutId = 'fight' | 'race' | 'shooter' | 'classic' | 'custom';

export interface Hand {
  readonly codes: readonly number[];
  readonly say: string;
}

export interface Layout {
  readonly id: LayoutId;
  readonly title: string;
  /** The games it's made for, as a tag. */
  readonly tag?: string;
  readonly say: string;
  readonly map: KeyMap;
  /** Whose roles to show when the game isn't known (the /keys page). */
  readonly genre: Genre;
  /** Where the hands go, outlined on the keyboard. */
  readonly hands: readonly Hand[];
}

export const LAYOUTS: readonly Layout[] = [
  {
    id: 'fight',
    title: 'Fight',
    tag: 'Smash',
    say: 'Hands apart. Move on W A S D; Z, B, A on H J K; C buttons on I O P and L.',
    map: FIGHT,
    genre: 'fight',
    hands: [
      { codes: [87, 65, 83, 68], say: 'Left hand · move' },
      { codes: [72, 74, 75, 73, 79, 80, 76], say: 'Right hand · Z B A, C' },
    ],
  },
  {
    id: 'race',
    title: 'Race',
    tag: 'Mario Kart · DKR',
    say: 'Steer on A D, gas, brake and item on J K L, Space to hop and drift.',
    map: RACE,
    genre: 'race',
    hands: [
      { codes: [87, 65, 83, 68], say: 'Left hand · steer, thumb drifts' },
      { codes: [74, 75, 76], say: 'Right hand · gas, brake, item' },
    ],
  },
  {
    id: 'shooter',
    title: 'Shooter',
    tag: 'GoldenEye',
    say: 'W S walk, A D strafe, arrows turn and look, Space fires, Shift aims.',
    map: SHOOTER,
    genre: 'shoot',
    hands: [
      { codes: [81, 87, 69, 65, 83, 68], say: 'Left hand · walk, strafe, thumb fires' },
      { codes: [37, 38, 39, 40], say: 'Right hand · turn, look' },
    ],
  },
  {
    id: 'classic',
    title: 'Classic',
    say: 'The original keys. Move on W A S D; Z, B, A on Z X C; C buttons on I J K L.',
    map: CLASSIC,
    genre: 'fight',
    hands: [
      { codes: [87, 65, 83, 68], say: 'Left hand · move' },
      { codes: [90, 88, 67], say: 'Right hand · Z B A' },
    ],
  },
];

/** Keys set by hand in Configure Controller. */
export const customLayout = (map: KeyMap): Layout => ({
  id: 'custom',
  title: 'Yours',
  say: 'The keys you set in Configure Controller.',
  map,
  genre: 'fight',
  hands: [],
});

export const layoutById = (id: Exclude<LayoutId, 'custom'>): Layout => LAYOUTS.find((l) => l.id === id)!;

// ── Games ────────────────────────────────────────────────────────────────

export interface Game {
  readonly genre: Genre;
  /** Said after a role: "attack in Smash". */
  readonly short: string;
}

/** Known game ids (server/config/known_roms.json) and the layout they suit. */
const GAMES = new Map<string, Game>([
  ['ssb64', { genre: 'fight', short: 'Smash' }],
  ['smash-remix', { genre: 'fight', short: 'Smash Remix' }],
  ['dkr', { genre: 'race', short: 'Diddy Kong Racing' }],
  ['mk64', { genre: 'race', short: 'Mario Kart 64' }],
  ['goldeneye', { genre: 'shoot', short: 'GoldenEye' }],
]);

export const gameById = (gameId: string | null | undefined): Game | null => (gameId && GAMES.get(gameId)) || null;

const GENRE_LAYOUT: Readonly<Record<Genre, LayoutId>> = { fight: 'fight', race: 'race', shoot: 'shooter' };

/** The layout made for this game, or null when we don't know the game. */
export const suggestedLayout = (gameId: string | null | undefined): LayoutId | null => {
  const game = gameById(gameId);
  return game ? GENRE_LAYOUT[game.genre] : null;
};

/** The game the guide speaks for: the room's, else the one the layout was made for. */
export const gameFor = (gameId: string | null | undefined, layout: Layout): Game =>
  gameById(gameId) ?? { genre: layout.genre, short: GENRE_NAME[layout.genre] };

const GENRE_NAME: Readonly<Record<Genre, string>> = {
  fight: 'Smash',
  race: 'Mario Kart & DKR',
  shoot: 'GoldenEye',
};

/** What the buttons do, by genre. Missing: nothing worth saying. */
export const ROLES: Readonly<Record<Genre, Partial<Record<PartId, string>>>> = {
  fight: {
    up: 'move · jump',
    down: 'move · crouch',
    left: 'move',
    right: 'move',
    a: 'attack',
    b: 'special',
    z: 'shield',
    r: 'grab',
    l: 'taunt',
    cup: 'jump',
    cdown: 'jump',
    cleft: 'jump',
    cright: 'jump',
    start: 'pause',
  },
  race: { left: 'steer', right: 'steer', a: 'gas', b: 'brake', z: 'use item', r: 'hop · drift', start: 'pause' },
  shoot: {
    up: 'walk forward',
    down: 'walk back',
    left: 'turn left',
    right: 'turn right',
    cleft: 'strafe left',
    cright: 'strafe right',
    cup: 'look up',
    cdown: 'look down',
    z: 'fire',
    r: 'aim',
    a: 'next weapon',
    b: 'action · reload',
    start: 'pause',
  },
};

/** A button group's job, for the key list: its own line, else its first button's. */
export const GROUP_ROLES: Readonly<Record<Genre, Partial<Record<'stick' | 'c', string>>>> = {
  fight: { stick: 'move, tap up to jump' },
  race: { stick: 'steer' },
  shoot: { stick: 'walk and turn', c: 'strafe and look' },
};

export interface Step {
  readonly say: string;
  /** Done when any of these is pressed. */
  readonly parts: readonly PartId[];
}

/** The tutorial: press each of these once. */
export const DRILLS: Readonly<Record<Genre, readonly Step[]>> = {
  fight: [
    { say: 'Move', parts: ['up', 'down', 'left', 'right'] },
    { say: 'Attack', parts: ['a'] },
    { say: 'Special', parts: ['b'] },
    { say: 'Shield', parts: ['z'] },
    { say: 'Jump', parts: ['cup', 'cdown', 'cleft', 'cright'] },
  ],
  race: [
    { say: 'Steer', parts: ['left', 'right'] },
    { say: 'Gas', parts: ['a'] },
    { say: 'Brake', parts: ['b'] },
    { say: 'Item', parts: ['z'] },
    { say: 'Drift', parts: ['r'] },
  ],
  shoot: [
    { say: 'Walk', parts: ['up', 'down'] },
    { say: 'Strafe', parts: ['cleft', 'cright'] },
    { say: 'Turn', parts: ['left', 'right'] },
    { say: 'Fire', parts: ['z'] },
    { say: 'Aim', parts: ['r'] },
  ],
};

// ── Key codes and the saved mapping ──────────────────────────────────────

// Firefox gives a few punctuation keys their own codes.
const FIREFOX_CODES = new Map<number, number>([
  [59, 186],
  [61, 187],
  [173, 189],
]);
export const normalizeCode = (code: number): number => FIREFOX_CODES.get(code) ?? code;

/**
 * The map to look keys up in: codes normalized like key events. A mapping
 * saved in Firefox holds raw codes (59 for ;), which the game matches as is,
 * so the saved copy is never rewritten.
 */
export const lookupMap = (map: KeyMap): Map<number, PartId> => {
  const out = new Map<number, PartId>();
  for (const [code, bit] of Object.entries(map)) {
    const part = BIT_PART.get(bit);
    if (part) out.set(normalizeCode(Number(code)), part);
  }
  return out;
};

export const sameMap = (x: KeyMap, y: KeyMap): boolean => {
  const kx = Object.keys(x);
  return kx.length === Object.keys(y).length && kx.every((k) => y[Number(k)] === x[Number(k)]);
};

/** A saved mapping as the game reads it, or null when unset or unreadable. */
export const parseSaved = (raw: string | null): KeyMap | null => {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const out: Record<number, number> = {};
    for (const [code, bit] of Object.entries(value)) {
      const c = Number.parseInt(code, 10);
      if (Number.isInteger(c) && typeof bit === 'number' && Number.isInteger(bit)) out[c] = bit;
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
};

/** Which layout a saved mapping is: unset is Classic, anything else unrecognized is the player's own. */
export const layoutOfSaved = (saved: KeyMap | null): Layout =>
  !saved ? layoutById('classic') : (LAYOUTS.find((l) => sameMap(l.map, saved)) ?? customLayout(saved));

/** What to store for a layout: Classic clears the setting, so a later change to the default reaches it. */
export const toStore = (layout: Layout): string | null => (layout.id === 'classic' ? null : JSON.stringify(layout.map));
