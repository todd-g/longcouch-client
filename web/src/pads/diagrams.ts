/*
 * Small schematic pictures for the connect steps of the controller guide:
 * each controller from the front or from its top edge, with the button a
 * step says to press ringed and labelled, and its light shown off, on or
 * blinking. Flat shapes in the page's palette; no brand artwork.
 *
 * Pure data and strings (no DOM), so the tests can check that every part a
 * step highlights exists. Styles: pad-guide.css (.pd-*). The page is guide.ts.
 */

export type ViewId =
  | 'ds-front'
  | 'ds4-front'
  | 'xbox-front'
  | 'xbox-top'
  | 'switch-front'
  | 'switch-top'
  | 'switch2-top';

/** What the controller's light is doing in a step. */
export type Light = 'off' | 'on' | 'slow' | 'blink' | 'sweep';

export const LIGHT_SAY: Readonly<Record<Light, string>> = {
  off: 'Light off',
  on: 'Stays on',
  slow: 'Blinks slowly',
  blink: 'Blinks fast',
  sweep: 'Lights sweep',
};

export interface StepDiagram {
  readonly view: ViewId;
  /** Parts of the view to ring and label: the buttons to press. */
  readonly highlight: readonly string[];
  readonly light?: Light;
}

type Anchor = 'start' | 'middle' | 'end';

interface Callout {
  /** Where the label's line ends; the text sits just past it. */
  readonly lx: number;
  readonly ly: number;
  readonly a?: Anchor;
}

export interface Part extends Callout {
  /** What the steps call it, e.g. "Create button". */
  readonly label: string;
  /** Where it is and what it looks like, e.g. "the round button between the two sticks". */
  readonly where: string;
  readonly x: number;
  readonly y: number;
  /** A round button's radius, or with w and h the corner radius of a pill. */
  readonly r: number;
  readonly w?: number;
  readonly h?: number;
  /** A landmark: labelled quietly even when no step highlights it. */
  readonly ref?: string;
}

interface LightSpot extends Callout {
  /** The lamps, each with class pd-light. */
  readonly svg: string;
  /** Where the label's line starts. */
  readonly x: number;
  readonly y: number;
}

export interface View {
  readonly w: number;
  readonly h: number;
  /** The controller itself: outline and the buttons no step names. */
  readonly base: string;
  readonly parts: Readonly<Record<string, Part>>;
  readonly light?: LightSpot;
}

// ── Shapes ───────────────────────────────────────────────────────────────

const body = (d: string): string => `<path class="pd-body" d="${d}"/>`;
const stick = (x: number, y: number): string =>
  `<circle class="pd-dec" cx="${x}" cy="${y}" r="13"/><circle class="pd-cap" cx="${x}" cy="${y}" r="8"/>`;
const dpad = (x: number, y: number): string =>
  `<rect class="pd-dec" x="${x - 3.5}" y="${y - 11}" width="7" height="22" rx="2"/>` +
  `<rect class="pd-dec" x="${x - 11}" y="${y - 3.5}" width="22" height="7" rx="2"/>`;
const face = (x: number, y: number): string =>
  [
    [0, -9],
    [9, 0],
    [0, 9],
    [-9, 0],
  ]
    .map(([dx, dy]) => `<circle class="pd-dec" cx="${x + dx!}" cy="${y + dy!}" r="4.5"/>`)
    .join('');
const dot = (x: number, y: number, r: number): string => `<circle class="pd-dec" cx="${x}" cy="${y}" r="${r}"/>`;
const pill = (x: number, y: number, w: number, h: number, cls = 'pd-dec'): string =>
  `<rect class="${cls}" x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="${Math.min(w, h) / 2}"/>`;

/** The top edge, as you see it tilting the controller toward you: bumpers either side, the port in the middle. */
const TOP_EDGE =
  body('M24 74C24 52 52 42 84 40L156 40C188 42 216 52 216 74C216 86 196 88 178 86L62 86C44 88 24 86 24 74Z') +
  pill(60, 53, 52, 13) +
  pill(180, 53, 52, 13) +
  '<text class="pd-cap-text" x="120" y="104" text-anchor="middle">Top edge</text>';

const PS_WHERE = 'the round button between the two sticks';

export const VIEWS: Readonly<Record<ViewId, View>> = {
  'ds-front': {
    w: 240,
    h: 172,
    base:
      body(
        'M52 44C30 44 22 60 18 82L8 138C5 156 20 166 32 154L56 120L184 120L208 154C220 166 235 156 232 138L222 82C218 60 210 44 188 44Z',
      ) +
      '<rect class="pd-dec" x="88" y="44" width="64" height="34" rx="6"/>' +
      pill(165, 51, 5, 10) +
      dpad(50, 76) +
      face(190, 76) +
      stick(90, 104) +
      stick(150, 104) +
      pill(120, 114, 9, 3.5),
    parts: {
      create: {
        label: 'Create button',
        where: 'the small button just above the left side of the touchpad',
        x: 75,
        y: 51,
        r: 2.5,
        w: 5,
        h: 10,
        lx: 60,
        ly: 30,
      },
      ps: { label: 'PS button', where: PS_WHERE, x: 120, y: 101, r: 6, lx: 120, ly: 140 },
    },
    light: {
      svg:
        '<rect class="pd-light" x="83.5" y="47" width="2.5" height="28" rx="1.25"/>' +
        '<rect class="pd-light" x="154" y="47" width="2.5" height="28" rx="1.25"/>',
      x: 156,
      y: 46,
      lx: 174,
      ly: 30,
      a: 'start',
    },
  },
  'ds4-front': {
    w: 240,
    h: 172,
    base:
      body(
        'M50 50C34 50 26 60 22 78L10 140C7 158 24 166 34 152L54 122L186 122L206 152C216 166 233 158 230 140L218 78C214 60 206 50 190 50Z',
      ) +
      '<rect class="pd-dec" x="86" y="46" width="68" height="36" rx="5"/>' +
      pill(162, 56, 5, 10) +
      dpad(50, 82) +
      face(190, 82) +
      stick(88, 106) +
      stick(152, 106),
    parts: {
      share: {
        label: 'Share button',
        where: 'the small button just left of the touchpad, marked SHARE',
        x: 78,
        y: 56,
        r: 2.5,
        w: 5,
        h: 10,
        lx: 62,
        ly: 32,
      },
      ps: { label: 'PS button', where: PS_WHERE, x: 120, y: 106, r: 6, lx: 120, ly: 142 },
    },
    light: {
      // The bar on the top edge, and the strip it shines through at the top of the touchpad.
      svg:
        '<rect class="pd-light" x="98" y="39" width="44" height="5" rx="2.5"/>' +
        '<rect class="pd-light" x="104" y="49" width="32" height="2" rx="1"/>',
      x: 143,
      y: 40,
      lx: 168,
      ly: 30,
      a: 'start',
    },
  },
  'xbox-front': {
    w: 240,
    h: 172,
    base:
      body(
        'M60 42C40 42 30 54 24 76L10 136C6 158 26 166 38 150L60 124C66 118 72 116 80 116L160 116C168 116 174 118 180 124L202 150C214 166 234 158 230 136L216 76C210 54 200 42 180 42Z',
      ) +
      stick(66, 76) +
      dpad(92, 102) +
      stick(148, 102) +
      face(178, 76) +
      dot(101, 77, 4.5) +
      dot(139, 77, 4.5) +
      dot(120, 86, 3),
    parts: {
      xbox: {
        label: 'Xbox button',
        where: 'the round button with the X logo, top-centre on the front',
        x: 120,
        y: 59,
        r: 9,
        lx: 92,
        ly: 32,
        a: 'end',
      },
    },
    light: {
      svg: '<circle class="pd-light" cx="120" cy="59" r="5.5"/>',
      x: 127,
      y: 52,
      lx: 150,
      ly: 32,
      a: 'start',
    },
  },
  'xbox-top': {
    w: 240,
    h: 110,
    base: TOP_EDGE,
    parts: {
      pair: {
        label: 'Pair button',
        where: 'the small round button on the top edge, next to the USB port',
        x: 99,
        y: 53,
        r: 4,
        lx: 72,
        ly: 28,
      },
      usb: {
        label: 'USB port',
        where: 'the socket in the middle of the top edge',
        ref: 'USB port',
        x: 122,
        y: 53,
        r: 3.5,
        w: 18,
        h: 7,
        lx: 160,
        ly: 28,
      },
    },
  },
  'switch-front': {
    w: 240,
    h: 172,
    base:
      body(
        'M58 40C36 40 26 54 20 78L10 132C6 156 26 166 40 150L60 126L180 126L200 150C214 166 234 156 230 132L220 78C214 54 204 40 182 40Z',
      ) +
      stick(64, 72) +
      dpad(92, 102) +
      stick(148, 102) +
      face(178, 72) +
      dot(100, 60, 3.5) +
      dot(140, 60, 3.5) +
      '<rect class="pd-dec" x="102.5" y="74.5" width="7" height="7" rx="1.5"/>' +
      dot(134, 78, 4),
    parts: {},
    light: {
      svg: [0, 1, 2, 3]
        .map((i) => `<rect class="pd-light pd-led${i}" x="${104.5 + i * 8}" y="119" width="6" height="3.5" rx="1"/>`)
        .join(''),
      x: 120,
      y: 125,
      lx: 120,
      ly: 144,
    },
  },
  'switch-top': {
    w: 240,
    h: 110,
    base: TOP_EDGE,
    parts: {
      sync: {
        label: 'Sync button',
        where: 'the small round button on the top edge, next to the USB-C port',
        x: 99,
        y: 53,
        r: 4,
        lx: 72,
        ly: 28,
      },
      usb: {
        label: 'USB-C port',
        where: 'the oval socket in the middle of the top edge',
        ref: 'USB-C port',
        x: 122,
        y: 53,
        r: 3.5,
        w: 18,
        h: 7,
        lx: 162,
        ly: 28,
      },
    },
  },
  'switch2-top': {
    w: 240,
    h: 110,
    base: TOP_EDGE,
    parts: {
      usb: {
        label: 'USB-C port',
        where: 'the oval socket in the middle of the top edge',
        x: 120,
        y: 53,
        r: 3.5,
        w: 18,
        h: 7,
        lx: 120,
        ly: 28,
      },
    },
  },
};

/** How a step names a button the first time: its name in bold, then where it is. */
export const say = (view: ViewId, part: string): string => {
  const p = VIEWS[view].parts[part]!;
  return `**${p.label}** (${p.where})`;
};

// ── Drawing a step's picture ─────────────────────────────────────────────

const n = (v: number): string => String(Math.round(v * 10) / 10);

/** A line from a point (or the edge of a ring around it) to a label, and the label. */
const callout = (x: number, y: number, gap: number, at: Callout, text: string, cls: string): string => {
  const dx = at.lx - x;
  const dy = at.ly - y;
  const len = Math.hypot(dx, dy) || 1;
  const sx = x + (dx / len) * gap;
  const sy = y + (dy / len) * gap;
  const ty = at.ly < y ? at.ly - 4 : at.ly + 12;
  return (
    `<line class="pd-lead ${cls}" x1="${n(sx)}" y1="${n(sy)}" x2="${n(at.lx)}" y2="${n(at.ly)}"/>` +
    `<text class="pd-label ${cls}" x="${n(at.lx)}" y="${n(ty)}" text-anchor="${at.a ?? 'middle'}">${text}</text>`
  );
};

const partSvg = (id: string, p: Part, on: boolean): string => {
  const cls = on ? 'pd-part pd-on' : 'pd-part';
  return p.w && p.h
    ? `<rect class="${cls}" data-part="${id}" x="${n(p.x - p.w / 2)}" y="${n(p.y - p.h / 2)}" width="${p.w}" height="${p.h}" rx="${p.r}"/>`
    : `<circle class="${cls}" data-part="${id}" cx="${p.x}" cy="${p.y}" r="${p.r}"/>`;
};

/** The SVG for a step: the view, its highlighted parts ringed and labelled, its light in the step's state. */
export const diagramSvg = (d: StepDiagram): string => {
  const view = VIEWS[d.view];
  let parts = '';
  let rings = '';
  let labels = '';
  for (const [id, p] of Object.entries(view.parts)) {
    const on = d.highlight.includes(id);
    parts += partSvg(id, p, on);
    if (on) {
      const r = Math.max(p.r, (p.w ?? 0) / 2, (p.h ?? 0) / 2) + 4.5;
      rings +=
        `<circle class="pd-pulse" cx="${p.x}" cy="${p.y}" r="${n(r)}"/>` +
        `<circle class="pd-ring" cx="${p.x}" cy="${p.y}" r="${n(r)}"/>`;
      labels += callout(p.x, p.y, r + 1.5, p, p.label.replace(/ button$/, ''), 'pd-press');
    } else if (p.ref) {
      labels += callout(p.x, p.y, Math.max(p.r, (p.h ?? 0) / 2) + 2, p, p.ref, 'pd-ref');
    }
  }
  const light = view.light;
  if (light && d.light) labels += callout(light.x, light.y, 2, light, LIGHT_SAY[d.light], 'pd-lit');
  return (
    `<svg class="pd" viewBox="0 0 ${view.w} ${view.h}" data-view="${d.view}"${d.light ? ` data-light="${d.light}"` : ''} ` +
    `xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">` +
    // The light goes over the parts: the Xbox button is its own lamp.
    `${view.base}${parts}${light?.svg ?? ''}${rings}${labels}</svg>`
  );
};

// ── Inline icons for the system steps: plain shapes, one colour ─────────

const icon = (inner: string): string =>
  `<svg class="pg-ico" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${inner}</svg>`;

export const ICONS = {
  // A gear: Settings.
  gear: icon(
    '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
      '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>' +
      '<circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  ),
  // The Bluetooth rune.
  bt: icon(
    '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M4.5 5l7 6L8 14V2l3.5 3-7 6"/>',
  ),
  // Four squares: Start.
  start: icon('<path fill="currentColor" d="M2 2h5.4v5.4H2zM8.6 2H14v5.4H8.6zM2 8.6h5.4V14H2zM8.6 8.6H14V14H8.6z"/>'),
} satisfies Readonly<Record<string, string>>;

/** A step's inline icon by name (`{gear}`), or nothing for a name we don't draw. */
export const iconSvg = (name: string): string => (isIconName(name) ? ICONS[name] : '');
const isIconName = (name: string): name is keyof typeof ICONS => Object.hasOwn(ICONS, name);

/** A step's text without its markup (**bold**, {icon}). */
export const plain = (text: string): string =>
  text
    .replace(/\*\*/g, '')
    .replace(/\{[a-z]+\}\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
