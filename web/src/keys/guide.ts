/*
 * The keyboard guide: pick a layout, then try it. A keyboard with every
 * mapped key labelled and coloured like its button, the controller lit
 * while keys are held (tools/controller/gen.mjs, MODE=guide), a readout of
 * the last key and what it does in this game, a short drill that ticks off
 * as each job is tried, and where the hands go.
 *
 * Used by the /keys page and by the room's keys helper (helper.ts). It
 * listens to the whole window while mounted, so the room mounts it only
 * while the helper is open.
 */
import {
  DRILLS,
  GROUP_ROLES,
  LAYOUTS,
  type KeyMap,
  type Layout,
  type PartId,
  PARTS,
  ROLES,
  STORE_KEY,
  gameFor,
  layoutOfSaved,
  lookupMap,
  normalizeCode,
  parseSaved,
  suggestedLayout,
  svgPart,
  toStore,
} from './layouts.ts';
import { loadControllerSvg, mountControllerSvg } from './controller-art.ts';

export interface GuideOptions {
  /** The room's game (known_roms.json game_id), for suggestions and roles. */
  readonly gameId?: string | null;
  /** Show the full list of keys under the guide (the /keys page). */
  readonly list?: boolean;
  /** After a layout is saved: the room re-reads the keymap. */
  onChange?: (layout: Layout) => void;
  /** When every drill step has been tried. */
  readonly onDrillDone?: () => void;
}

export interface Guide {
  destroy(): void;
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent);

// ── Keyboard geometry (key units; one letter key is 1u) ──────────────────

type KeyDef = readonly [label: string, code: number, width?: number];
const letters = (s: string): KeyDef[] => [...s].map((c) => [c, c.charCodeAt(0)] as const);
const ROWS: readonly (readonly KeyDef[])[] = [
  [
    ['`', 192],
    ...[...'1234567890'].map((c) => [c, c.charCodeAt(0)] as const),
    ['-', 189],
    ['=', 187],
    [isMac ? 'Delete' : 'Bksp', 8, 2],
  ],
  [['Tab', 9, 1.5], ...letters('QWERTYUIOP'), ['[', 219], [']', 221], ['\\', 220, 1.5]],
  [['Caps', 20, 1.75], ...letters('ASDFGHJKL'), [';', 186], ["'", 222], ['Enter', 13, 2.25]],
  [['Shift', 16, 2.25], ...letters('ZXCVBNM'), [',', 188], ['.', 190], ['/', 191], ['Shift', 16, 2.75]],
  [
    ['Ctrl', 17, 1.25],
    [isMac ? 'Opt' : 'Alt', 18, 1.25],
    [isMac ? 'Cmd' : 'Win', 91, 1.25],
    ['Space', 32, 6.25],
    [isMac ? 'Cmd' : 'Win', 93, 1.25],
    [isMac ? 'Opt' : 'Alt', 18, 1.25],
    ['Ctrl', 17, 1.25],
  ],
];
const ARROWS_X = 15.4;
const ARROWS: readonly (readonly [string, number, number, number])[] = [
  ['↑', 38, ARROWS_X + 1, 3],
  ['←', 37, ARROWS_X, 4],
  ['↓', 40, ARROWS_X + 1, 4],
  ['→', 39, ARROWS_X + 2, 4],
];
const COLS = ARROWS_X + 3;
const ROWS_N = 5;
const GAP = 0.08;

const LIST_GROUPS: readonly { say: string; parts: readonly PartId[]; group?: 'stick' | 'c' }[] = [
  { say: 'Stick', parts: ['up', 'down', 'left', 'right'], group: 'stick' },
  { say: 'A', parts: ['a'] },
  { say: 'B', parts: ['b'] },
  { say: 'Z trigger', parts: ['z'] },
  { say: 'C buttons', parts: ['cup', 'cdown', 'cleft', 'cright'], group: 'c' },
  { say: 'R', parts: ['r'] },
  { say: 'L', parts: ['l'] },
  { say: 'Start', parts: ['start'] },
  { say: 'D-pad', parts: ['dup', 'ddown', 'dleft', 'dright'] },
];

// ── DOM helpers ──────────────────────────────────────────────────────────

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; [attr: string]: string | undefined } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const storage = {
  get: (): string | null => {
    try {
      return localStorage.getItem(STORE_KEY);
    } catch {
      return null;
    }
  },
  set: (value: string | null): boolean => {
    try {
      if (value === null) localStorage.removeItem(STORE_KEY);
      else localStorage.setItem(STORE_KEY, value);
      return true;
    } catch {
      return false;
    }
  },
};

export function mountGuide(root: HTMLElement, options: GuideOptions = {}): Guide {
  const gameId = options.gameId ?? null;
  const suggested = suggestedLayout(gameId);
  const start = layoutOfSaved(parseSaved(storage.get()));
  // Keys set by hand stay pickable after trying a preset here.
  const custom = start.id === 'custom' ? start : null;
  const choices: Layout[] = custom ? [custom, ...LAYOUTS] : [...LAYOUTS];
  let layout = start;
  let keys = lookupMap(layout.map);

  const held = new Set<number>();
  const hinted = new Set<string>();
  const tried = new Set<number>(); // drill steps done
  let pressedAny = false;
  const abort = new AbortController();
  const { signal } = abort;

  root.classList.add('kk');
  root.replaceChildren();

  // ── Layout picker ────────────────────────────────────────────────────
  const picker = h('div', { class: 'kk-picker', role: 'radiogroup', 'aria-label': 'Key layout' });
  const pickEls = choices.map((l) => {
    const b = h(
      'button',
      { type: 'button', class: 'kk-pick', role: 'radio', 'data-id': l.id },
      h('span', { class: 'kk-pick-title' }, l.title),
      l.id === suggested
        ? h('span', { class: 'kk-pick-tag kk-suggested' }, 'Suggested')
        : l.tag
          ? h('span', { class: 'kk-pick-tag' }, l.tag)
          : null,
    );
    b.addEventListener('click', (e) => {
      choose(l);
      // After a click, keys go back to the guide: Space or Enter on a still
      // focused layout button would press it instead of trying the key.
      if (e.detail > 0) stage.focus({ preventScroll: true });
    });
    picker.append(b);
    return b;
  });
  const pickSay = h('p', { class: 'kk-pick-say' });
  const note = h('p', { class: 'kk-note', role: 'status' });

  // ── Controller, readout, drill ───────────────────────────────────────
  const pad = h('div', { class: 'kk-pad', 'aria-hidden': 'true' });
  let svg: SVGSVGElement | null = null;
  loadControllerSvg().then(
    (text) => {
      if (signal.aborted) return;
      svg = mountControllerSvg(pad, text);
      paint();
    },
    () => pad.classList.add('kk-failed'),
  );
  const readout = h('p', { class: 'kk-readout', 'aria-live': 'polite' });
  const drill = h('ol', { class: 'kk-drill', 'aria-label': 'Try each one' });
  const drillDone = h('p', { class: 'kk-drill-done', role: 'status' });
  const stage = h(
    'div',
    { class: 'kk-stage', tabindex: '-1' },
    pad,
    h('div', { class: 'kk-side' }, readout, h('p', { class: 'kk-label' }, 'Try each one'), drill, drillDone),
  );

  // ── Keyboard ─────────────────────────────────────────────────────────
  const board = h('div', { class: 'kk-board', 'aria-hidden': 'true' });
  board.style.setProperty('--cols', String(COLS));
  board.style.setProperty('--rows', String(ROWS_N));
  const place = (el: HTMLElement, x: number, y: number, w: number, hgt = 1): void => {
    el.style.setProperty('--x', String(x + GAP / 2));
    el.style.setProperty('--y', String(y + GAP / 2));
    el.style.setProperty('--w', String(w - GAP));
    el.style.setProperty('--h', String(hgt - GAP));
  };
  const keyEls = new Map<number, HTMLElement[]>();
  const keyPos = new Map<number, { x: number; y: number; w: number }>();
  const keyName = new Map<number, string>();
  let pointerCode: number | null = null;
  const addKey = (label: string, code: number, x: number, y: number, w: number): void => {
    const name = h('span', { class: 'kk-key-name' }, label);
    const does = h('span', { class: 'kk-key-does' });
    const el = h('div', { class: w > 1 ? 'kk-key kk-wide' : 'kk-key' }, name, does);
    place(el, x, y, w);
    board.append(el);
    keyEls.set(code, [...(keyEls.get(code) ?? []), el]);
    if (!keyPos.has(code)) keyPos.set(code, { x, y, w });
    if (!keyName.has(code)) keyName.set(code, label);
    el.addEventListener('pointerenter', () => hint(code, true));
    el.addEventListener('pointerleave', () => {
      hint(code, false);
      if (pointerCode === code) release(code);
    });
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pointerCode = code;
      press(code);
    });
  };
  ROWS.forEach((row, y) => {
    let x = 0;
    for (const [label, code, w = 1] of row) {
      addKey(label, code, x, y, w);
      x += w;
    }
  });
  for (const [label, code, x, y] of ARROWS) addKey(label, code, x, y, 1);
  const zones = [0, 1].map((i) => {
    const z = h('div', { class: 'kk-zone', 'data-hand': String(i) });
    board.prepend(z);
    return z;
  });
  const hands = h('div', { class: 'kk-hands', 'aria-hidden': 'true' });
  const handEls = [0, 1].map((i) => {
    const p = h('p', { class: 'kk-hand', 'data-hand': String(i) });
    hands.append(p);
    return p;
  });

  const list = options.list ? h('dl', { class: 'kk-list' }) : null;

  root.append(picker, pickSay, note, stage, board, hands);
  if (list) root.append(h('div', { class: 'kk-list-wrap' }, h('p', { class: 'kk-label' }, 'Your keys'), list));

  // ── Rendering ────────────────────────────────────────────────────────
  const game = () => gameFor(gameId, layout);
  const codesFor = (part: PartId): number[] => {
    const out: number[] = [];
    for (const [code, p] of keys) if (p === part) out.push(code);
    return out;
  };
  const kbd = (code: number): HTMLElement => h('kbd', {}, keyName.get(code) ?? `#${code}`);

  const drawKeys = (): void => {
    for (const [code, els] of keyEls) {
      const part = keys.get(code);
      for (const el of els) {
        el.classList.toggle('kk-mapped', !!part);
        el.dataset.kind = part ? PARTS[part].kind : '';
        el.lastElementChild!.textContent = part ? PARTS[part].cap : '';
      }
    }
  };

  const drawHands = (): void => {
    zones.forEach((z, i) => {
      const hand = layout.hands[i];
      const label = handEls[i]!;
      z.hidden = label.hidden = !hand;
      if (!hand) return;
      const boxes = hand.codes.map((c) => keyPos.get(c)!).filter(Boolean);
      const x0 = Math.min(...boxes.map((b) => b.x));
      const x1 = Math.max(...boxes.map((b) => b.x + b.w));
      const y0 = Math.min(...boxes.map((b) => b.y));
      const y1 = Math.max(...boxes.map((b) => b.y + 1));
      const pad = 0.2;
      place(z, x0 - pad, y0 - pad, x1 - x0 + 2 * pad + GAP, y1 - y0 + 2 * pad + GAP);
      label.textContent = hand.say;
    });
  };

  const steps = () => DRILLS[game().genre];
  const drawDrill = (): void => {
    drill.replaceChildren(
      ...steps().map((step, i) => {
        const codes = step.parts.flatMap(codesFor);
        const li = h(
          'li',
          { class: tried.has(i) ? 'kk-step kk-done' : 'kk-step', 'data-kind': PARTS[step.parts[0]!].kind },
          h('span', { class: 'kk-step-say' }, step.say),
          h('span', { class: 'kk-step-keys' }, ...(codes.length ? codes.map(kbd) : ['not on a key'])),
        );
        return li;
      }),
    );
    const all = steps().length > 0 && steps().every((_, i) => tried.has(i));
    drillDone.textContent = all ? 'You’re set. Change layouts any time.' : '';
  };

  const drawList = (): void => {
    if (!list) return;
    const genre = game().genre;
    list.replaceChildren();
    for (const g of LIST_GROUPS) {
      const role = (g.group && GROUP_ROLES[genre][g.group]) || ROLES[genre][g.parts[0]!] || '';
      const codes = g.parts.flatMap(codesFor);
      list.append(
        h(
          'dt',
          { 'data-kind': PARTS[g.parts[0]!].kind },
          h('span', { class: 'kk-dot' }),
          g.say,
          role ? h('span', { class: 'kk-list-role' }, role) : null,
        ),
        h('dd', {}, ...(codes.length ? codes.map(kbd) : ['—'])),
      );
    }
  };

  const sayIdle = (): void => {
    if (pressedAny) return;
    const first = steps()[0];
    const code = first ? first.parts.flatMap(codesFor)[0] : undefined;
    readout.dataset.kind = '';
    if (code === undefined || !first) readout.replaceChildren('Press any key to try it.');
    else readout.replaceChildren('Press ', kbd(code), ` to ${first.say.toLowerCase()}, or any key to try it.`);
  };

  const say = (code: number): void => {
    const part = keys.get(code);
    readout.replaceChildren(kbd(code));
    if (!part) {
      readout.dataset.kind = '';
      readout.append(' ', h('span', { class: 'kk-readout-role' }, 'isn’t used'));
      return;
    }
    const { short, genre } = game();
    const role = ROLES[genre][part];
    readout.dataset.kind = PARTS[part].kind;
    readout.append(
      ' ',
      h('span', { class: 'kk-readout-arrow', 'aria-hidden': 'true' }, '→'),
      ' ',
      h('span', { class: 'kk-readout-part' }, PARTS[part].name),
    );
    if (role) readout.append(' ', h('span', { class: 'kk-readout-role' }, `${role} in ${short}`));
  };

  const paint = (): void => {
    const on = new Set<string>();
    let sx = 0;
    let sy = 0;
    for (const code of held) {
      const part = keys.get(code);
      if (!part) continue;
      on.add(svgPart(part));
      if (part === 'right') sx += 1;
      if (part === 'left') sx -= 1;
      if (part === 'down') sy += 1;
      if (part === 'up') sy -= 1;
    }
    for (const [code, els] of keyEls) for (const el of els) el.classList.toggle('kk-down', held.has(code));
    if (!svg) return;
    for (const c of Array.from(svg.classList)) if (/^(on|hint)-/.test(c)) svg.classList.remove(c);
    for (const p of on) svg.classList.add(`on-${p}`);
    for (const p of hinted) if (!on.has(p)) svg.classList.add(`hint-${p}`);
    const k = sx && sy ? Math.SQRT1_2 : 1;
    svg.style.setProperty('--sx', `${Math.sign(sx) * k * 60}px`);
    svg.style.setProperty('--sy', `${Math.sign(sy) * k * 60}px`);
  };

  const render = (): void => {
    for (const b of pickEls) b.setAttribute('aria-checked', String(b.dataset.id === layout.id));
    pickSay.textContent = layout.say;
    drawKeys();
    drawHands();
    drawDrill();
    drawList();
    sayIdle();
    paint();
  };

  // ── Input ────────────────────────────────────────────────────────────
  const hint = (code: number, on: boolean): void => {
    const part = keys.get(code);
    if (!part) return;
    if (on) hinted.add(svgPart(part));
    else hinted.delete(svgPart(part));
    paint();
  };
  const press = (code: number): void => {
    pressedAny = true;
    if (!held.has(code)) say(code);
    held.add(code);
    const part = keys.get(code);
    if (part) {
      const before = tried.size;
      for (const [i, step] of steps().entries()) if (step.parts.includes(part)) tried.add(i);
      if (tried.size !== before) {
        drawDrill();
        if (tried.size === steps().length) options.onDrillDone?.();
      }
    }
    paint();
  };
  const release = (code: number): void => {
    held.delete(code);
    paint();
  };

  // Enter and Space on a focused control stay the control's; Tab and Escape
  // stay the browser's; everything else is tried here.
  const isControl = (t: EventTarget | null): boolean =>
    t instanceof Element && !!t.closest('button, a, input, select, textarea');
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const code = normalizeCode(e.keyCode);
      if (code === 9 || code === 27) return;
      if (isControl(e.target) && (code === 13 || code === 32)) return;
      if (keys.has(code) || code === 32) e.preventDefault();
      if (!e.repeat || !held.has(code)) press(code);
    },
    { signal },
  );
  window.addEventListener('keyup', (e) => release(normalizeCode(e.keyCode)), { signal });
  window.addEventListener(
    'pointerup',
    () => {
      if (pointerCode !== null) release(pointerCode);
      pointerCode = null;
    },
    { signal },
  );
  const clearAll = (): void => {
    held.clear();
    paint();
  };
  window.addEventListener('blur', clearAll, { signal });
  document.addEventListener('visibilitychange', () => document.hidden && clearAll(), { signal });

  // ── Choosing ─────────────────────────────────────────────────────────
  const choose = (next: Layout): void => {
    if (next.id === layout.id) return;
    layout = next;
    keys = lookupMap(layout.map);
    const ok = storage.set(toStore(layout));
    note.dataset.tone = ok ? 'ok' : 'bad';
    // In a room the game switches now (onChange); from /keys, at the next game.
    note.textContent = ok
      ? `Saved: ${layout.title}. ${options.onChange ? 'The game uses these keys now.' : 'Your next game uses these keys.'}`
      : 'Couldn’t save in this browser (private window?). Pick it again in a normal window.';
    held.clear();
    tried.clear();
    render();
    if (ok) options.onChange?.(layout);
  };

  render();
  return {
    destroy: () => {
      abort.abort();
      root.replaceChildren();
      root.classList.remove('kk');
    },
  };
}

export type { KeyMap };
