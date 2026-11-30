/*
 * The room's controls check ("Your controls" in the lobby, play.html): a small
 * controller that lights up as you press, and this game's buttons to try once
 * each, named for what they do in the game ("Gas", "Brake", "Item") and for
 * what you press: a key on your keyboard, or your controller's own button.
 *
 * Both inputs count: whichever you pressed last is the one shown. A key is read
 * through the keyboard layout the game will use (localStorage
 * 'keyboard-mapping'), a controller through GamepadManager.readGamepad on your
 * player slot, which is what the game itself reads. When every step has been
 * tried on that input, onChange says so, and play.js tells the room
 * (input-type {checked}), so everyone's tile can show "Controls ready".
 *
 * Unknown games (no genre in layouts.ts) get the N64 controls themselves:
 * stick, A, B, Z, R, C buttons, Start.
 */
import {
  ROWS as PAD_ROWS,
  type FamilyId,
  type PadProfile,
  detectFamily,
  mappingRows,
  rowOf,
} from '../pads/families.ts';
import {
  BIT_PART,
  DRILLS,
  type PartId,
  ROLES,
  gameById,
  layoutOfSaved,
  lookupMap,
  normalizeCode,
  parseSaved,
  STORE_KEY,
  svgPart,
} from './layouts.ts';
import { loadControllerSvg, mountControllerSvg } from './controller-art.ts';

export type InputKind = 'keyboard' | 'gamepad';

export interface CheckState {
  readonly kind: InputKind;
  readonly tried: number;
  readonly total: number;
  readonly done: boolean;
  /** Every input this check has been finished on, in the order finished. */
  readonly passed: readonly InputKind[];
}

export interface CheckOptions {
  /** The room's game (known_roms.json game_id), or null before one is picked. */
  readonly gameId: () => string | null;
  /** The exact game file (its hash): a new one starts the check over, as the room does. */
  readonly gameKey?: () => string | null;
  /** Your player slot, or null while watching. */
  readonly slot: () => number | null;
  /** Read input only while this is true (the lobby is showing). */
  readonly active: () => boolean;
  /** sessionStorage key for this room and game: a reload keeps a finished check. */
  readonly memoryKey?: () => string | null;
  readonly onChange?: (state: CheckState) => void;
  /** Just this input: the controller panel's check ignores the keyboard. */
  readonly only?: InputKind;
}

export interface Check {
  /** The game or the slot changed: rebuild the steps. */
  refresh(): void;
  /** Start over on an input (a different controller, or "Check again"): every step is untried again. */
  reset(kind: InputKind): void;
  destroy(): void;
}

interface Step {
  readonly say: string;
  /** Pressed when any of these is. */
  readonly parts: readonly PartId[];
}

interface PadRead {
  readonly buttons: number;
  readonly lx: number;
  readonly ly: number;
  readonly cx: number;
  readonly cy: number;
}

interface PadManager {
  readGamepad(slot: number): PadRead | null;
  getActiveProfile(slot: number): { profile: PadProfile } | null;
  getAssignments(): Record<string, { gamepadIndex: number; gamepadId: string } | undefined>;
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent);

/** What a key's cap says. */
const KEY_NAMES = new Map<number, string>([
  [32, 'Space'],
  [37, '←'],
  [38, '↑'],
  [39, '→'],
  [40, '↓'],
  [13, 'Enter'],
  [9, 'Tab'],
  [16, 'Shift'],
  [17, 'Ctrl'],
  [18, isMac ? 'Opt' : 'Alt'],
  [186, ';'],
  [187, '='],
  [188, ','],
  [189, '-'],
  [190, '.'],
  [191, '/'],
  [192, '`'],
  [219, '['],
  [220, '\\'],
  [221, ']'],
  [222, "'"],
]);
const keyName = (code: number): string =>
  KEY_NAMES.get(code) ??
  ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) ? String.fromCharCode(code) : `#${code}`);

/** The N64 controls, for a game we can't say anything about. */
const CORE_STEPS: readonly Step[] = PAD_ROWS.filter((r) => r.core).map((r) => ({ say: r.say, parts: r.parts }));

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const C_X_MASK = (1 << 20) | (1 << 21);
const C_Y_MASK = (1 << 22) | (1 << 23);

/** The parts a pad reading presses, stick directions and C axes included. */
const partsOfRead = (read: PadRead): Set<PartId> => {
  const on = new Set<PartId>();
  for (const [bit, part] of BIT_PART) if (read.buttons & (1 << bit)) on.add(part);
  if (read.lx > 0) on.add('right');
  if (read.lx < 0) on.add('left');
  if (read.ly > 0) on.add('down');
  if (read.ly < 0) on.add('up');
  if (!(read.buttons & C_X_MASK)) {
    if (read.cx > 0) on.add('cright');
    if (read.cx < 0) on.add('cleft');
  }
  if (!(read.buttons & C_Y_MASK)) {
    if (read.cy > 0) on.add('cdown');
    if (read.cy < 0) on.add('cup');
  }
  return on;
};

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

const readSavedMap = () => {
  try {
    return layoutOfSaved(parseSaved(localStorage.getItem(STORE_KEY))).map;
  } catch {
    return layoutOfSaved(null).map;
  }
};

const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** Enter or Space on a focused button presses the button, not the game. */
const pressingControl = (e: KeyboardEvent): boolean =>
  (e.key === 'Enter' || e.key === ' ') &&
  e.target instanceof HTMLElement &&
  !!e.target.closest('button, a[href], summary, [role="button"]');

export function mountCheck(root: HTMLElement, options: CheckOptions): Check {
  // An open dialog over this check pauses it; one it sits in doesn't.
  const covered = (): boolean =>
    Array.from(document.querySelectorAll('dialog[open]')).some((dialog) => !dialog.contains(root));
  const abort = new AbortController();
  const { signal } = abort;

  const pad = h('div', { class: 'cc-pad', 'aria-hidden': 'true' });
  const title = h('p', { class: 'cc-title' });
  const list = h('ol', { class: 'cc-steps' });
  const readout = h('p', { class: 'cc-readout', 'aria-live': 'polite' });
  root.replaceChildren(pad, h('div', { class: 'cc-side' }, title, list, readout));
  root.classList.add('cc');

  let svg: SVGSVGElement | null = null;
  loadControllerSvg().then(
    (text) => {
      if (signal.aborted) return;
      svg = mountControllerSvg(pad, text);
      svg?.setAttribute('aria-hidden', 'true');
      paintPad();
    },
    () => pad.classList.add('cc-failed'),
  );

  let steps: readonly Step[] = CORE_STEPS;
  let gameKey: string | null = null; // null until the first refresh, so it always sets up
  let roles: Partial<Record<PartId, string>> = {};
  let kind: InputKind = options.only ?? 'keyboard';
  const tried: Record<InputKind, Set<number>> = { keyboard: new Set(), gamepad: new Set() };
  let lit = new Set<PartId>();
  let held = new Set<number>(); // key codes
  let padOn = new Set<PartId>();
  let padStick = { x: 0, y: 0 };
  let lastSay = '';
  let reported = '';

  // What you press for each step, on the input in use.
  const pressFor = (step: Step, by: InputKind = kind): string[] => {
    if (by === 'keyboard') {
      const out: string[] = [];
      for (const [code, part] of lookupMap(readSavedMap())) {
        if (!step.parts.includes(part)) continue;
        const name = keyName(code);
        if (!out.includes(name)) out.push(name);
      }
      return out;
    }
    const gm = (window as unknown as { GamepadManager?: PadManager }).GamepadManager;
    const slot = options.slot() ?? 0;
    const active = gm?.getActiveProfile(slot);
    const assigned = gm?.getAssignments()[String(slot)];
    if (!active || !assigned) return [];
    const family: FamilyId = detectFamily(assigned.gamepadId);
    const want = new Set(step.parts.map((p) => rowOf(p)));
    const out: string[] = [];
    for (const row of mappingRows(active.profile, family, 'standard')) {
      if (!want.has(row.id)) continue;
      for (const c of row.controls) if (!out.includes(c)) out.push(c);
    }
    return out;
  };

  const report = (): void => {
    const total = steps.length;
    const n = tried[kind].size;
    const passed = (['keyboard', 'gamepad'] as const).filter((k) => total > 0 && tried[k].size >= total);
    const memory = options.memoryKey?.();
    if (memory) {
      try {
        if (passed.length) sessionStorage.setItem(memory, passed.join(','));
        else sessionStorage.removeItem(memory);
      } catch {
        /* private mode: the check just runs again after a reload */
      }
    }
    const state: CheckState = { kind, tried: n, total, done: total > 0 && n >= total, passed };
    const key = `${state.kind}|${state.tried}|${state.total}|${passed.join(',')}|${gameKey}`;
    if (key === reported) return;
    reported = key;
    options.onChange?.(state);
  };

  const render = (): void => {
    const game = gameById(options.gameId());
    title.textContent = game ? `${game.short}: press each once` : 'Press each once';
    const done = tried[kind];
    const next = steps.findIndex((_, i) => !done.has(i));
    list.replaceChildren(
      ...steps.map((step, i) => {
        const keys = pressFor(step);
        const role = !game ? '' : (step.parts.map((p) => roles[p]).find(Boolean) ?? '');
        return h(
          'li',
          {
            class: `cc-step${done.has(i) ? ' cc-done' : ''}${i === next ? ' cc-next' : ''}`,
            title: role ? `${step.say}: ${role}` : undefined,
          },
          h('span', { class: 'cc-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'cc-say' }, step.say),
          h(
            'span',
            { class: 'cc-keys' },
            ...(keys.length
              ? keys.slice(0, 4).map((k) => h('kbd', {}, k))
              : [h('span', { class: 'cc-unset' }, 'not set')]),
          ),
          h('span', { class: 'cc-sr' }, done.has(i) ? 'tried' : 'not tried yet'),
        );
      }),
    );
    root.dataset.kind = kind;
    root.classList.toggle('cc-all', steps.length > 0 && done.size >= steps.length);
    readout.textContent = lastSay;
    paintPad();
    report();
  };

  const paintPad = (): void => {
    if (!svg) return;
    const next = steps.find((_, i) => !tried[kind].has(i));
    for (const c of Array.from(svg.classList)) if (/^(on|hint)-/.test(c)) svg.classList.remove(c);
    const on = new Set([...lit].map(svgPart));
    for (const p of on) svg.classList.add(`on-${p}`);
    if (next) for (const p of next.parts) if (!on.has(svgPart(p))) svg.classList.add(`hint-${svgPart(p)}`);
    svg.style.setProperty('--sx', `${(padStick.x * 60).toFixed(1)}px`);
    svg.style.setProperty('--sy', `${(padStick.y * 60).toFixed(1)}px`);
  };

  // A press: light it, tick its step, say what it does.
  const pressed = (by: InputKind, parts: Set<PartId>, label: string): void => {
    const switched = by !== kind;
    kind = by;
    let changed = switched;
    for (const part of parts) {
      steps.forEach((step, i) => {
        if (step.parts.includes(part) && !tried[by].has(i)) {
          tried[by].add(i);
          changed = true;
        }
      });
    }
    const first = [...parts][0];
    if (first) {
      const step = steps.find((s) => s.parts.includes(first));
      const role = roles[first];
      const does = step?.say ?? (role ? capitalise(role) : '');
      lastSay = does ? `You pressed ${label}: ${does}` : `You pressed ${label}`;
    }
    if (changed) render();
    else readout.textContent = lastSay;
  };

  const syncLit = (): void => {
    const keys = lookupMap(readSavedMap());
    const fromKeys = new Set<PartId>();
    let sx = 0;
    let sy = 0;
    for (const code of held) {
      const part = keys.get(code);
      if (!part) continue;
      fromKeys.add(part);
      if (part === 'right') sx += 1;
      if (part === 'left') sx -= 1;
      if (part === 'down') sy += 1;
      if (part === 'up') sy -= 1;
    }
    lit = new Set([...fromKeys, ...padOn]);
    if (fromKeys.size) padStick = { x: Math.sign(sx), y: Math.sign(sy) };
    paintPad();
  };

  window.addEventListener(
    'keydown',
    (e) => {
      if (options.only === 'gamepad') return;
      if (!options.active() || typing(e.target) || pressingControl(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (covered()) return;
      const code = normalizeCode(e.keyCode);
      const part = lookupMap(readSavedMap()).get(code);
      if (e.repeat) return;
      held.add(code);
      if (part) pressed('keyboard', new Set([part]), keyName(code));
      syncLit();
    },
    { signal },
  );
  window.addEventListener(
    'keyup',
    (e) => {
      held.delete(normalizeCode(e.keyCode));
      syncLit();
    },
    { signal },
  );
  window.addEventListener(
    'blur',
    () => {
      held = new Set();
      syncLit();
    },
    { signal },
  );

  // Controllers: polled each frame while the lobby shows.
  let frameId = 0;
  let padHeld = '';
  const frame = (): void => {
    frameId = requestAnimationFrame(frame);
    if (!options.active() || document.hidden || covered()) return;
    const gm = (window as unknown as { GamepadManager?: PadManager }).GamepadManager;
    const slot = options.slot();
    if (!gm || slot === null) return;
    const read = gm.readGamepad(slot);
    const on = read ? partsOfRead(read) : new Set<PartId>();
    const key = [...on].sort().join(' ');
    if (key === padHeld) return;
    const fresh = new Set([...on].filter((p) => !padOn.has(p)));
    padHeld = key;
    padOn = on;
    padStick = {
      x: on.has('right') ? 1 : on.has('left') ? -1 : 0,
      y: on.has('down') ? 1 : on.has('up') ? -1 : 0,
    };
    if (fresh.size) {
      const first = [...fresh][0]!;
      const step = steps.find((s) => s.parts.includes(first));
      // Named by the controller's own button, else by the N64 control.
      const label =
        (step ? pressFor(step, 'gamepad')[0] : '') || PAD_ROWS.find((r) => r.parts.includes(first))?.say || first;
      pressed('gamepad', fresh, label);
    }
    syncLit();
  };
  frameId = requestAnimationFrame(frame);

  const refresh = (): void => {
    const gameId = options.gameId();
    const game = gameById(gameId);
    const key = options.gameKey?.() ?? gameId ?? '';
    if (key !== gameKey) {
      gameKey = key;
      steps = game ? DRILLS[game.genre] : CORE_STEPS;
      roles = game ? ROLES[game.genre] : {};
      tried.keyboard.clear();
      tried.gamepad.clear();
      lastSay = '';
      let remembered: string | null = null;
      try {
        const memory = options.memoryKey?.();
        remembered = memory ? sessionStorage.getItem(memory) : null;
      } catch {
        remembered = null;
      }
      for (const k of (remembered ?? '').split(',')) {
        if (k === 'keyboard' || k === 'gamepad') steps.forEach((_, i) => tried[k].add(i));
      }
      if (remembered?.startsWith('gamepad')) kind = 'gamepad';
    }
    render();
  };
  refresh();

  const reset = (which: InputKind): void => {
    if (!tried[which].size) return;
    tried[which].clear();
    lastSay = '';
    render();
  };

  return {
    refresh,
    reset,
    destroy: () => {
      abort.abort();
      cancelAnimationFrame(frameId);
      root.replaceChildren();
      root.classList.remove('cc');
    },
  };
}
