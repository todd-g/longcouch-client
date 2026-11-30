/*
 * Controllers for the connect guide (/guides/controller): the families we know,
 * how to pair each one on each system (with pictures from diagrams.ts), what players call each button, and
 * which of their buttons does each N64 control under the profile the game
 * uses (gamepad-manager.js). Pure data and functions; the page is guide.ts.
 *
 * Button names go by the Gamepad API's standard mapping (index 0–17: 0
 * bottom face, 1 right face, 2 left face, 3 top face, 4/5 bumpers, 6/7
 * triggers, 8 select, 9 start, 10/11 stick presses, 12–15 d-pad up, down,
 * left, right, 16 home, 17 touchpad or capture). Axes 0/1 are the left
 * stick and 2/3 the right. Without that mapping the browser doesn't know
 * the layout, so a button is just its number, as on /pad-test.
 */
import { BIT_PART, type PartId } from '../keys/layouts.ts';
import { type StepDiagram, say } from './diagrams.ts';

export type FamilyId =
  | 'playstation5'
  | 'xbox'
  | 'playstation4'
  | 'switchpro'
  | 'switch2pro'
  | 'eightbitdo'
  | 'n64'
  | 'other';

export type Os = 'mac' | 'windows' | 'ios' | 'other';

export const OSES: readonly Os[] = ['mac', 'windows', 'ios', 'other'];

export const OS_NAMES: Readonly<Record<Os, string>> = {
  mac: 'Mac',
  windows: 'Windows',
  ios: 'iPhone & iPad',
  other: 'Other',
};

/** How the Connect button connects: Bluetooth settings, or the Switch 2 Pro's WebUSB handshake. */
export type Connect = 'bluetooth' | 'switch2usb';

/** One connect step: what to do, and a picture of the controller when it helps. */
export interface Step {
  /** With **bold** and {icon} markup; plain() in diagrams.ts strips it. */
  readonly text: string;
  readonly diagram?: StepDiagram;
}

export interface Family {
  readonly id: FamilyId;
  readonly title: string;
  /** Under the title on its card. */
  readonly sub: string;
  /** Steps before the last one ("Press any button"), by system. */
  readonly steps: Readonly<Record<Os, readonly Step[]>>;
  /** One line under the steps, by system. */
  readonly note?: Partial<Record<Os, string>>;
  /** "If it doesn't show up": one or two lines. */
  readonly tips: readonly string[];
  readonly connect: Connect;
  /** Button names by standard index. Missing: the positional names. */
  readonly glyphs?: readonly string[];
  /** Button names without the standard mapping, by raw index (the Switch 2 Pro's own layout). */
  readonly rawGlyphs?: Readonly<Record<number, string>>;
  /** Raw axis index → stick, for rawGlyphs pads. */
  readonly rawAxes?: Readonly<Record<number, string>>;
}

export const LAST_STEP = 'Press any button.';

const DPAD = ['D-pad up', 'D-pad down', 'D-pad left', 'D-pad right'] as const;

/** Names in standard order from the parts a family names differently. */
const glyphs = (
  face: readonly [string, string, string, string],
  shoulders: readonly [string, string, string, string],
  select: string,
  start: string,
  presses: readonly [string, string],
  home: string,
  extra: string,
): readonly string[] => [...face, ...shoulders, select, start, ...presses, ...DPAD, home, extra];

/** Any pad the browser maps as standard, when we don't know its labels. */
export const POSITIONAL = glyphs(
  ['Bottom face button', 'Right face button', 'Left face button', 'Top face button'],
  ['Left bumper', 'Right bumper', 'Left trigger', 'Right trigger'],
  'Select',
  'Start',
  ['Left stick press', 'Right stick press'],
  'Home',
  'Extra button',
);

const PS_FACE = ['✕ Cross', '○ Circle', '□ Square', '△ Triangle'] as const;
const PS_SHOULDERS = ['L1', 'R1', 'L2', 'R2'] as const;

// ── The steps ────────────────────────────────────────────────────────────
// Written for someone who has never opened these settings: every step says
// which button, where it is, how long to hold it and what you should see.
// **bold** marks what to look for or click; {gear}, {bt}, {start} and {apple}
// are small inline icons (diagrams.ts, guide.ts).

const step = (text: string, diagram?: StepDiagram): Step => (diagram ? { text, diagram } : { text });

/** Getting to the system's Bluetooth list. */
const OPEN: Readonly<Record<Os, string>> = {
  mac: 'On your Mac, click the Apple menu {apple} in the top-left corner of the screen, then **System Settings…**, then {bt} **Bluetooth** in the left sidebar.',
  windows:
    'On your PC, click {start} **Start** (the Windows logo at the bottom of your screen), then {gear} **Settings** → {bt} **Bluetooth & devices** → **Add device** → **Bluetooth**.',
  ios: 'Open the {gear} **Settings** app (the grey gear on your Home Screen) and tap {bt} **Bluetooth**. Make sure the switch at the top is on.',
  other: 'Open the {bt} **Bluetooth** settings on your device and choose to pair or add a new device.',
};

/** Picking the controller in that list. `it` is how the list names it, e.g. "**Pro Controller**". */
const pick = (os: Os, it: string): string =>
  ({
    mac: `Under **Nearby Devices**, wait for ${it} to show up. Move the pointer over it and click **Connect**.`,
    windows: `Wait for ${it} to show up in the list, then click it. When Windows says it’s ready, click **Done**.`,
    ios: `Under **Other Devices**, wait for ${it} to show up, then tap it. It moves up to **My Devices** and says **Connected**.`,
    other: `Wait for ${it} to show up in the list, then pick it.`,
  })[os];

const WINDOWS_10 = 'On Windows 10 it’s Start → Settings → Devices → Add Bluetooth or other device → Bluetooth.';

/** Steps by system from one recipe. */
const bySystem = (make: (os: Os) => readonly Step[]): Record<Os, readonly Step[]> => ({
  mac: make('mac'),
  windows: make('windows'),
  ios: make('ios'),
  other: make('other'),
});

const playstation = (
  view: 'ds-front' | 'ds4-front',
  combo: 'create' | 'share',
  light: string,
  names: Readonly<Record<Os, string>>,
): Record<Os, readonly Step[]> =>
  bySystem((os) => [
    step(
      `Start with the controller off. If a light is on, press and hold the ${say(view, 'ps')} for about 10 seconds, until the light goes out.`,
      { view, highlight: ['ps'], light: 'off' },
    ),
    step(
      `Now press and hold the ${say(view, combo)} and the **PS button** together for about 3 seconds, until ${light} blinks fast. Let go.`,
      { view, highlight: [combo, 'ps'], light: 'blink' },
    ),
    step(OPEN[os]),
    step(pick(os, names[os])),
    step(`Look at the controller: ${light} stops blinking and stays on. It’s connected.`, {
      view,
      highlight: [],
      light: 'on',
    }),
  ]);

/** Any pad we can't draw: cable first, then its own pairing button. */
const anyPad = bySystem((os) => [
  ...(os === 'ios'
    ? []
    : [step('Does it have a cable or a USB adapter? Plug it into your computer and skip to the last step.')]),
  step(
    'Wireless? Put it in pairing mode: on most controllers you hold a small pair button for a few seconds, until a light blinks fast. Check its manual if you can’t find the button.',
  ),
  step(OPEN[os]),
  step(pick(os, 'your controller')),
]);

const EIGHTBITDO_MODE: Readonly<Record<Os, string>> = {
  mac: 'Pick **A** (Apple) if yours has it, otherwise **D**.',
  windows: 'Pick **X**. Windows then treats it as an Xbox controller.',
  ios: 'Pick **A** (Apple) if yours has it, otherwise **D**.',
  other: 'Pick **D** or **X**.',
};

const SWITCH2_STEPS: readonly Step[] = [
  step(`Plug a USB-C cable into the controller’s ${say('switch2-top', 'usb')}, and the other end into your computer.`, {
    view: 'switch2-top',
    highlight: ['usb'],
  }),
  step(
    'Click the **Connect** button under these steps. Chrome opens a small box that lists the controller: click its name, then click **Connect** in that box.',
  ),
  step('When it says “Switch 2 controller enabled”, it’s ready. You only do this once in this browser.'),
];

const QUICK_SETUP = 'If buttons come out wrong, set it up once in a room: Configure Controller → Quick setup.';
const CABLE = (kind: string): string => `Or skip the pairing: a ${kind} cable that carries data works too.`;

/** In picker order. */
export const FAMILIES: readonly Family[] = [
  {
    id: 'playstation5',
    title: 'PlayStation 5',
    sub: 'DualSense, DualSense Edge',
    steps: playstation('ds-front', 'create', 'the light around the touchpad', {
      mac: '**DualSense Wireless Controller**',
      windows: '**Wireless Controller** (it may say **DualSense Wireless Controller**)',
      ios: '**DualSense Wireless Controller**',
      other: '**DualSense Wireless Controller** (or just **Wireless Controller**)',
    }),
    note: {
      mac: `Needs macOS 13 or later (13.3 for the DualSense Edge). ${CABLE('USB-C')}`,
      windows: `${WINDOWS_10} ${CABLE('USB-C')}`,
      other: CABLE('USB-C'),
    },
    tips: [
      'Paired before but it won’t connect? Press the PS button once.',
      'If a PS5 is nearby, the controller may wake the console and connect to that instead.',
    ],
    connect: 'bluetooth',
    glyphs: glyphs(PS_FACE, PS_SHOULDERS, 'Create', 'Options', ['L3', 'R3'], 'PS', 'Touchpad'),
  },
  {
    id: 'xbox',
    title: 'Xbox',
    sub: 'Series X|S, Xbox One with Bluetooth',
    steps: bySystem((os) => [
      step(
        `Press and hold the ${say('xbox-front', 'xbox')} for a second or two, until it lights up and blinks slowly.`,
        { view: 'xbox-front', highlight: ['xbox'], light: 'slow' },
      ),
      step(
        `Press and hold the ${say('xbox-top', 'pair')} for about 3 seconds. Let go when the Xbox button on the front blinks fast.`,
        { view: 'xbox-top', highlight: ['pair'] },
      ),
      step(OPEN[os]),
      step(pick(os, '**Xbox Wireless Controller**')),
      step('Look at the controller: the Xbox button stops blinking and stays lit. It’s connected.', {
        view: 'xbox-front',
        highlight: [],
        light: 'on',
      }),
    ]),
    // Windows only: Apple documents Xbox pads over Bluetooth, and USB on a Mac is unconfirmed.
    note: { windows: `${WINDOWS_10} Or skip the pairing: a USB cable works too.` },
    tips: [
      'Older Xbox One controllers without Bluetooth (the plastic around the Xbox button is part of the top, not the face) need a USB cable.',
      'If your Mac says the firmware needs updating, update it from an Xbox or the Xbox Accessories app on Windows.',
    ],
    connect: 'bluetooth',
    glyphs: glyphs(
      ['A', 'B', 'X', 'Y'],
      ['LB', 'RB', 'LT', 'RT'],
      'View',
      'Menu',
      ['LS', 'RS'],
      'Xbox button',
      'Share',
    ),
  },
  {
    id: 'playstation4',
    title: 'PlayStation 4',
    sub: 'DualShock 4',
    steps: playstation('ds4-front', 'share', 'the light bar on the top edge', {
      mac: '**DUALSHOCK 4 Wireless Controller**',
      windows: '**Wireless Controller**',
      ios: '**DUALSHOCK 4 Wireless Controller**',
      other: '**Wireless Controller**',
    }),
    note: {
      mac: CABLE('USB'),
      windows: `${WINDOWS_10} ${CABLE('USB')}`,
      other: CABLE('USB'),
    },
    tips: [
      'Paired before but it won’t connect? Press the PS button once.',
      'If a PS4 is nearby, the controller may wake the console and connect to that instead.',
    ],
    connect: 'bluetooth',
    glyphs: glyphs(PS_FACE, PS_SHOULDERS, 'Share', 'Options', ['L3', 'R3'], 'PS', 'Touchpad'),
  },
  {
    id: 'switchpro',
    title: 'Switch Pro Controller',
    sub: 'Nintendo Switch',
    steps: bySystem((os) => [
      step(`Press and hold the ${say('switch-top', 'sync')} for a second or two, then let go.`, {
        view: 'switch-top',
        highlight: ['sync'],
      }),
      step(
        'Check the four small lights on the bottom edge, between the grips. They sweep back and forth while the controller waits to pair.',
        { view: 'switch-front', highlight: [], light: 'sweep' },
      ),
      step(OPEN[os]),
      step(pick(os, '**Pro Controller**')),
    ]),
    note: {
      mac: 'The lights may keep moving after it connects. That’s fine.',
      windows: `The lights may keep moving after it connects. That’s fine. ${WINDOWS_10}`,
      ios: 'The lights may keep moving after it connects. That’s fine.',
      other: 'The lights may keep moving after it connects. That’s fine.',
    },
    tips: ['In Firefox it may not work over Bluetooth. Use Chrome or Safari, or a USB cable.'],
    connect: 'bluetooth',
    // Chrome's standard mapping is positional: B is the bottom face button.
    glyphs: glyphs(
      ['B', 'A', 'Y', 'X'],
      ['L', 'R', 'ZL', 'ZR'],
      '−',
      '+',
      ['L-stick press', 'R-stick press'],
      'Home',
      'Capture',
    ),
  },
  {
    id: 'switch2pro',
    title: 'Switch 2 Pro Controller',
    sub: 'USB-C only',
    steps: { mac: SWITCH2_STEPS, windows: SWITCH2_STEPS, ios: SWITCH2_STEPS, other: SWITCH2_STEPS },
    note: {
      mac: 'Needs Chrome or Edge.',
      windows: 'Needs Chrome or Edge.',
      ios: 'Needs Chrome or Edge on a computer.',
      other: 'Needs Chrome or Edge.',
    },
    tips: ['If another app is using the controller, quit it and plug the controller in again.'],
    connect: 'switch2usb',
    glyphs: glyphs(
      ['B', 'A', 'Y', 'X'],
      ['L', 'R', 'ZL', 'ZR'],
      '−',
      '+',
      ['L-stick press', 'R-stick press'],
      'Home',
      'Capture',
    ),
    // Its raw HID layout, as the 'Switch 2 Pro' profile in gamepad-manager.js reads it.
    rawGlyphs: {
      0: 'B',
      1: 'A',
      4: 'R',
      6: '+',
      8: 'D-pad down',
      9: 'D-pad right',
      10: 'D-pad left',
      11: 'D-pad up',
      12: 'L',
      13: 'ZL',
    },
    rawAxes: { 0: 'Left stick', 1: 'Left stick', 3: 'Right stick', 5: 'Right stick' },
  },
  {
    id: 'eightbitdo',
    title: '8BitDo',
    sub: 'Pro 2, Ultimate, SN30 and others',
    // No picture: 8BitDo models put their switches and buttons in different places.
    steps: bySystem((os) => [
      step(
        `Set its mode first. Many models have a small switch on the back lettered **S A D X**. ${EIGHTBITDO_MODE[os]}`,
      ),
      step(
        'Turn it on, then press and hold its **Pair button** for about 3 seconds, until its light blinks fast. On most models it’s a small button on the top edge.',
      ),
      step(OPEN[os]),
      step(pick(os, 'your controller (its name usually starts with **8BitDo**)')),
    ]),
    note: {
      mac: 'Or skip the pairing and plug it in with its USB cable.',
      windows: `${WINDOWS_10} Or skip the pairing and plug it in with its USB cable.`,
      other: 'Or skip the pairing and plug it in with its USB cable.',
    },
    tips: ['Models differ. No mode switch? Check the switch on the back or the button combo in your manual.'],
    connect: 'bluetooth',
  },
  {
    id: 'n64',
    title: 'N64-style pad',
    sub: '8BitDo 64, Tribute64, Raphnet, Mayflash',
    steps: anyPad,
    note: { mac: QUICK_SETUP, windows: QUICK_SETUP, ios: QUICK_SETUP, other: QUICK_SETUP },
    tips: ['Nintendo’s Switch Online N64 controller often won’t connect to a computer. It isn’t supported yet.'],
    connect: 'bluetooth',
  },
  {
    id: 'other',
    title: 'Something else',
    sub: 'Any other gamepad',
    steps: anyPad,
    note: { mac: QUICK_SETUP, windows: QUICK_SETUP, ios: QUICK_SETUP, other: QUICK_SETUP },
    tips: [],
    connect: 'bluetooth',
  },
];

export const familyById = (id: FamilyId): Family => FAMILIES.find((f) => f.id === id)!;

/** The steps for a system, ending with "Press any button". */
export const stepsFor = (family: FamilyId, os: Os): readonly Step[] => [
  ...familyById(family).steps[os],
  { text: LAST_STEP },
];

// ── Recognizing a pad ────────────────────────────────────────────────────

/**
 * Vendor and product ids from a Gamepad id: Chrome's "(… Vendor: 054c
 * Product: 0ce6)", Firefox's "054c-0ce6-Name" ("45e-b13-…" on macOS, without
 * leading zeros). Safari gives a plain name: null.
 */
export const usbIds = (id: string): { vendor: number; product: number } | null => {
  const m =
    /Vendor:\s*([0-9a-f]{1,4})\s+Product:\s*([0-9a-f]{1,4})/i.exec(id) ?? /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-/i.exec(id);
  return m ? { vendor: Number.parseInt(m[1]!, 16), product: Number.parseInt(m[2]!, 16) } : null;
};

const SONY = 0x054c;
const MICROSOFT = 0x045e;
const NINTENDO = 0x057e;
const EIGHTBITDO = 0x2dc8;

/** Which family a Gamepad id belongs to. */
export const detectFamily = (id: string): FamilyId => {
  const ids = usbIds(id);
  const vendor = ids?.vendor;
  const product = ids?.product;
  if (vendor === SONY && (product === 0x0ce6 || product === 0x0df2)) return 'playstation5';
  if (vendor === SONY && (product === 0x05c4 || product === 0x09cc)) return 'playstation4';
  if (vendor === NINTENDO && product === 0x2069) return 'switch2pro';
  if (vendor === NINTENDO && product === 0x2009) return 'switchpro';
  if (/dualsense/i.test(id)) return 'playstation5';
  if (/dualshock/i.test(id) || (vendor === SONY && /wireless controller/i.test(id))) return 'playstation4';
  // Same test as the Raphnet profile in gamepad-manager.js.
  if (id.includes('Raphnet') || id.includes('0964') || /\bN64\b|Nintendo 64|Tribute ?64|8BitDo 64/i.test(id))
    return 'n64';
  if (vendor === MICROSOFT || /xbox/i.test(id)) return 'xbox';
  if (vendor === EIGHTBITDO || /8bitdo/i.test(id)) return 'eightbitdo';
  if (/switch ?2 pro|pro controller 2/i.test(id)) return 'switch2pro';
  if (/pro controller/i.test(id)) return 'switchpro';
  return 'other';
};

/**
 * Whether a connected pad finishes the picked family's last step. 8BitDo pads
 * can pose as an Xbox or Switch pad, and adapters often have no name we know.
 */
export const padCounts = (picked: FamilyId, pad: FamilyId): boolean =>
  picked === pad ||
  picked === 'other' ||
  (picked === 'eightbitdo' && (pad === 'xbox' || pad === 'switchpro' || pad === 'other')) ||
  (picked === 'n64' && pad === 'other');

/**
 * The system, from navigator.userAgentData.platform or navigator.platform.
 * An iPad asking for desktop sites says it's a Mac; its touch screen gives it away.
 */
export const detectOs = (platform: string, maxTouchPoints = 0): Os => {
  if (/iPhone|iPad|iPod|iOS/i.test(platform)) return 'ios';
  if (/Mac/i.test(platform)) return maxTouchPoints > 1 ? 'ios' : 'mac';
  if (/Win/i.test(platform)) return 'windows';
  return 'other';
};

// ── Naming buttons ───────────────────────────────────────────────────────

/** What a player calls a physical button. */
export const buttonName = (family: FamilyId, index: number, mapping: string): string => {
  const f = familyById(family);
  const name = mapping === 'standard' ? (f.glyphs ?? POSITIONAL)[index] : f.rawGlyphs?.[index];
  return name ?? `Button ${index}`;
};

/** What a player calls the stick an axis belongs to. */
export const axisName = (family: FamilyId, index: number, mapping: string): string => {
  if (mapping === 'standard') {
    if (index === 0 || index === 1) return 'Left stick';
    if (index === 2 || index === 3) return 'Right stick';
  }
  return familyById(family).rawAxes?.[index] ?? `Axis ${index}`;
};

// ── The mapping table ────────────────────────────────────────────────────

/** A gamepad-manager.js profile: buttons and axisButtons hold bitmasks, axes hold bit numbers. */
export interface PadProfile {
  readonly buttons: Readonly<Record<string, number>>;
  readonly axes?: {
    readonly stickX?: { readonly index: number; readonly bits: readonly number[] };
    readonly stickY?: { readonly index: number; readonly bits: readonly number[] };
  };
  readonly axisButtons?: Readonly<Record<string, { readonly pos: number; readonly neg: number }>>;
  /** A D-pad reported as one hat-switch axis (GamepadManager.hatBits). */
  readonly hat?: { readonly index: number };
}

export type RowId = 'stick' | 'a' | 'b' | 'z' | 'r' | 'c' | 'start' | 'l' | 'dpad';

export interface RowDef {
  readonly id: RowId;
  readonly say: string;
  readonly parts: readonly PartId[];
  /** Needed in every game; the others are rarely used. */
  readonly core: boolean;
}

/** The checklist, in order. */
export const ROWS: readonly RowDef[] = [
  { id: 'stick', say: 'Stick', parts: ['up', 'down', 'left', 'right'], core: true },
  { id: 'a', say: 'A', parts: ['a'], core: true },
  { id: 'b', say: 'B', parts: ['b'], core: true },
  { id: 'z', say: 'Z trigger', parts: ['z'], core: true },
  { id: 'r', say: 'R', parts: ['r'], core: true },
  { id: 'c', say: 'C buttons', parts: ['cup', 'cdown', 'cleft', 'cright'], core: true },
  { id: 'start', say: 'Start', parts: ['start'], core: true },
  { id: 'l', say: 'L', parts: ['l'], core: false },
  { id: 'dpad', say: 'D-pad', parts: ['dup', 'ddown', 'dleft', 'dright'], core: false },
];

const C_X_MASK = (1 << 20) | (1 << 21);
const C_Y_MASK = (1 << 22) | (1 << 23);
const PART_ROW = new Map<PartId, RowId>(ROWS.flatMap((r) => r.parts.map((p) => [p, r.id] as const)));
export const rowOf = (part: PartId): RowId => PART_ROW.get(part)!;

/** The parts a bitmask presses. */
export const partsOfMask = (mask: number): PartId[] => {
  const out: PartId[] = [];
  for (const [bit, part] of BIT_PART) if (mask & (1 << bit)) out.push(part);
  return out;
};

/** The parts a physical button presses under a profile. */
export const partsOfButton = (profile: PadProfile, index: number): PartId[] =>
  partsOfMask(profile.buttons[String(index)] ?? 0);

export interface MappingRow extends RowDef {
  /** The player's buttons and sticks that do it, by name. */
  readonly controls: readonly string[];
}

/** For each N64 control, which of the player's buttons and sticks press it. */
export const mappingRows = (profile: PadProfile, family: FamilyId, mapping: string): MappingRow[] => {
  const found = new Map<RowId, string[]>(ROWS.map((r) => [r.id, []]));
  const add = (part: PartId | undefined, name: string): void => {
    if (!part) return;
    const list = found.get(rowOf(part))!;
    if (!list.includes(name)) list.push(name);
  };
  for (const { index, bits } of [profile.axes?.stickX, profile.axes?.stickY].filter((a) => !!a)) {
    for (const bit of bits) add(BIT_PART.get(bit), axisName(family, index, mapping));
  }
  // readGamepad reads one axis for C left/right and one for C up/down: the last
  // entry of each, in key order. Earlier entries do nothing, so they aren't listed.
  const cAxis = new Map<number, number>(); // C_X_MASK / C_Y_MASK → axis index
  for (const [index, cfg] of Object.entries(profile.axisButtons ?? {})) {
    for (const group of [C_X_MASK, C_Y_MASK]) if ((cfg.pos | cfg.neg) & group) cAxis.set(group, Number(index));
  }
  for (const [group, index] of cAxis) {
    const cfg = profile.axisButtons![String(index)]!;
    for (const part of partsOfMask((cfg.pos | cfg.neg) & group)) add(part, axisName(family, index, mapping));
  }
  const buttons = Object.entries(profile.buttons)
    .map(([index, mask]) => [Number(index), mask] as const)
    .sort((x, y) => x[0] - y[0]);
  for (const [index, mask] of buttons) {
    for (const part of partsOfMask(mask)) add(part, buttonName(family, index, mapping));
  }
  if (profile.hat) for (const part of ['dup', 'ddown', 'dleft', 'dright'] as const) add(part, 'D-pad');
  return ROWS.map((r) => {
    const controls = found.get(r.id)!;
    // The four d-pad buttons are one thing to a player.
    const dpad = DPAD.every((d) => controls.includes(d)) && controls.length === 4;
    return { ...r, controls: dpad ? ['D-pad'] : controls };
  });
};
