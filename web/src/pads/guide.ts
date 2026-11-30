/*
 * The controller guide, /guides/controller: live connection state, a picker of
 * controllers with the steps to pair each one (each with a small picture
 * of the controller, diagrams.ts), and once one is connected a
 * controller picture that lights up as buttons are pressed, beside a
 * checklist of which of the player's buttons does each N64 control.
 * Once the picked controller is connected its steps fold away (one line
 * opens them again), so the checklist sits near the top.
 *
 * What lights up is what the game receives: GamepadManager.readGamepad(0)
 * under the active profile (gamepad-manager.js), custom profiles included.
 *
 * In a room (the guides dialog, { slot }), the room already runs the
 * manager and the player's pad is assigned to their seat: the guide only
 * reads that slot and never starts, stops or reassigns anything.
 * The data and the pure functions are in families.ts. Styles: keys-guide.css
 * (shared with the keyboard guide) and pad-guide.css.
 */
import { loadControllerSvg, mountControllerSvg } from '../keys/controller-art.ts';
import { PARTS, type PartId, svgPart } from '../keys/layouts.ts';
import { diagramSvg, iconSvg } from './diagrams.ts';
import {
  FAMILIES,
  type FamilyId,
  OSES,
  OS_NAMES,
  type Os,
  type PadProfile,
  ROWS,
  type RowId,
  type Step,
  axisName,
  buttonName,
  detectFamily,
  detectOs,
  familyById,
  mappingRows,
  padCounts,
  partsOfButton,
  partsOfMask,
  rowOf,
  stepsFor,
} from './families.ts';

interface PadRead {
  readonly buttons: number;
  readonly lx: number;
  readonly ly: number;
  readonly cx: number;
  readonly cy: number;
}

interface GamepadManagerApi {
  start(opts?: { playerSlot?: number }): void;
  stop(): void;
  readGamepad(slot: number): PadRead | null;
  getActiveProfile(slot: number): { id: string; profileName: string; profile: PadProfile } | null;
  getAssignments(): Record<string, { gamepadIndex: number; profileName: string; gamepadId: string } | undefined>;
  getDetected(): { index: number; id: string; profileName: string }[];
  reassignSlot(slot: number, gamepadIndex: number): void;
  /** Older pages lack it. */
  clearSlot?(slot: number): void;
  nativeGetGamepads(): ArrayLike<Gamepad | null>;
  displayName(id: string): string;
  getCurrentSettings(): { range: number };
}

/** A WebUSB device; only switch2-usb.js looks inside. */
interface UsbDevice {
  readonly vendorId: number;
  readonly productId: number;
}

interface Usb {
  requestDevice(options: { filters: { vendorId: number; productId: number }[] }): Promise<UsbDevice>;
}

interface Switch2UsbApi {
  enable(device: UsbDevice): Promise<boolean>;
  isSupported(): boolean;
}

declare global {
  interface Window {
    GamepadManager?: GamepadManagerApi;
    Switch2USB?: Switch2UsbApi;
  }
  interface Navigator {
    readonly userAgentData?: { readonly platform?: string };
    readonly usb?: Usb;
  }
}

export interface PadGuide {
  destroy(): void;
}

export interface PadGuideOptions {
  /**
   * In a room: the player's own slot. The guide shows the pad assigned to it
   * and leaves GamepadManager alone (no start, stop or reassignSlot).
   * Without it (the /guides/controller page) the guide runs the manager
   * itself and points slot 0 at whichever pad was pressed last.
   */
  readonly slot?: number;
}

const BLUETOOTH_URL: Partial<Record<Os, string>> = {
  mac: 'x-apple.systempreferences:com.apple.BluetoothSettings',
  windows: 'ms-settings:bluetooth',
};
const SWITCH2_FILTER = { vendorId: 0x057e, productId: 0x2069 };
const CX_MASK = (1 << 20) | (1 << 21);
const CY_MASK = (1 << 22) | (1 << 23);
const AXIS_PRESS = 0.5; // how far a stick moves before the readout names it
const HAT_REST = 1.01; // past this an axis is a hat-switch D-pad at rest, never a stick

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

interface Choice<T> {
  readonly value: T;
  readonly button: HTMLButtonElement;
}

/** Buttons as a radio group: one tab stop, arrow keys move and pick. */
function radioGroup<T extends string>(
  group: HTMLElement,
  choices: readonly Choice<T>[],
  onPick: (value: T) => void,
): (value: T | null) => void {
  const set = (value: T | null): void => {
    const any = choices.some((c) => c.value === value);
    choices.forEach((c, i) => {
      const on = c.value === value;
      c.button.setAttribute('aria-checked', String(on));
      c.button.tabIndex = on || (!any && i === 0) ? 0 : -1;
    });
  };
  for (const c of choices) c.button.addEventListener('click', () => onPick(c.value));
  group.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const at = choices.findIndex((c) => c.button === e.target);
    if (!step || at < 0) return;
    e.preventDefault();
    const next = choices[(at + step + choices.length) % choices.length]!;
    next.button.focus();
    onPick(next.value);
  });
  return set;
}

const platform = (): string => navigator.userAgentData?.platform || navigator.platform || navigator.userAgent;

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function mountPadGuide(root: HTMLElement, options: PadGuideOptions = {}): PadGuide {
  const gm = window.GamepadManager;
  const inRoom = options.slot !== undefined;
  const slot = options.slot ?? 0;
  const slotKey = String(slot);
  root.classList.add('kk', 'pg');
  root.replaceChildren();
  if (!gm) {
    root.append(h('p', { class: 'pg-status-say' }, 'This page didn’t load properly. Reload to try again.'));
    return { destroy: () => root.replaceChildren() };
  }
  if (!inRoom) gm.start({ playerSlot: 0 });

  const abort = new AbortController();
  const { signal } = abort;
  let picked: FamilyId | null = null;
  let userPicked = false;
  let os: Os = detectOs(platform(), navigator.maxTouchPoints);
  const onApple = os === 'mac' || os === 'ios'; // the device itself, whichever system's steps are showing

  // ── Status bar ───────────────────────────────────────────────────────
  const statusTitle = h('p', { class: 'pg-status-title' });
  const statusSay = h('p', { class: 'pg-status-say' });
  const padList = h('ul', { class: 'pg-pads', 'aria-label': 'Controllers' });
  const status = h(
    'div',
    { class: 'pg-status', 'data-state': 'none' },
    h('span', { class: 'pg-dot', 'aria-hidden': 'true' }),
    h('div', { class: 'pg-status-text' }, statusTitle, statusSay, padList),
  );
  const live = h('p', { class: 'pg-sr', 'aria-live': 'polite' });

  // ── Picker ───────────────────────────────────────────────────────────
  const picker = h('div', { class: 'kk-picker pg-picker', role: 'radiogroup', 'aria-labelledby': 'pg-pick-label' });
  const pickTags = new Map<FamilyId, HTMLElement>();
  const pickEls = FAMILIES.map((f) => {
    const tag = h('span', { class: 'kk-pick-tag pg-here', hidden: '' }, 'Connected');
    pickTags.set(f.id, tag);
    const b = h(
      'button',
      { type: 'button', class: 'kk-pick', role: 'radio' },
      h('span', { class: 'kk-pick-title' }, f.title),
      h('span', { class: 'kk-pick-tag' }, f.sub),
      tag,
    );
    picker.append(b);
    return { value: f.id, button: b };
  });
  const setPicked = radioGroup<FamilyId>(picker, pickEls, (id) => {
    userPicked = true;
    choose(id);
  });

  // ── How to connect ───────────────────────────────────────────────────
  const osGroup = h('div', { class: 'pg-os', role: 'radiogroup', 'aria-label': 'Your system' });
  const osEls = OSES.map((o) => {
    const b = h('button', { type: 'button', class: 'pg-os-btn', role: 'radio' }, OS_NAMES[o]);
    osGroup.append(b);
    return { value: o, button: b };
  });
  const setOs = radioGroup<Os>(osGroup, osEls, (o) => {
    os = o;
    setOs(o);
    drawHowTo();
  });
  const howToTitle = h('h3', { class: 'pg-howto-title' });
  const steps = h('ol', { class: 'pg-steps' });
  const connect = h('div', { class: 'pg-connect' });
  // switch2-usb.js writes its progress and errors here (it looks the id up each time).
  // In a room the lobby already has #switch2-status (and its own Connect button), so the guide stays out of it.
  const usbStatus = h('p', {
    class: 'pg-usb-status',
    id: inRoom ? undefined : 'switch2-status',
    role: 'status',
    hidden: '',
  });
  const note = h('p', { class: 'pg-note' });
  const tipList = h('ul', { class: 'pg-tips' });
  const tips = h('div', { class: 'pg-tips-wrap' }, h('p', { class: 'kk-label' }, 'If it doesn’t show up'), tipList);
  // Once it's connected the steps fold away; this opens them again.
  const howToHere = h('span', { class: 'pg-howto-here', hidden: '' }, 'Connected');
  const howToBody = h('div', { class: 'pg-howto-body', id: 'pg-howto-body' }, steps, connect, note, tips);
  const howToToggle = h('button', {
    type: 'button',
    class: 'pg-howto-toggle',
    'aria-controls': 'pg-howto-body',
    hidden: '',
  });
  const howTo = h(
    'div',
    { class: 'pg-howto', hidden: '' },
    h(
      'div',
      { class: 'pg-howto-head' },
      h('div', { class: 'pg-howto-name' }, howToTitle, howToHere),
      osGroup,
      howToToggle,
    ),
    howToBody,
  );
  const pickPrompt = h('p', { class: 'kk-pick-say' }, 'Pick yours to see how to connect it.');

  // ── Try it ───────────────────────────────────────────────────────────
  const pad = h('div', { class: 'kk-pad', 'aria-hidden': 'true' });
  let svg: SVGSVGElement | null = null;
  loadControllerSvg().then(
    (text) => {
      if (signal.aborted) return;
      svg = mountControllerSvg(pad, text);
    },
    () => pad.classList.add('kk-failed'),
  );
  const readout = h('p', { class: 'kk-readout pg-readout', 'aria-live': 'polite' });
  const table = h('table', { class: 'pg-map' });
  const tbody = h('tbody');
  table.append(
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { scope: 'col' }, 'N64'),
        h('th', { scope: 'col' }, 'Your controller'),
        h('th', { scope: 'col', class: 'pg-tick-col' }, h('span', { class: 'pg-sr' }, 'Tried')),
      ),
    ),
    tbody,
  );
  const done = h('p', { class: 'kk-drill-done', role: 'status' });
  const tryIt = h(
    'section',
    { class: 'pg-section pg-try', hidden: '', 'aria-labelledby': 'pg-try-label' },
    h('h2', { class: 'pg-h2', id: 'pg-try-label' }, 'Try it'),
    h(
      'div',
      { class: 'kk-stage pg-stage' },
      pad,
      h(
        'div',
        { class: 'kk-side' },
        readout,
        table,
        done,
        h(
          'p',
          { class: 'pg-custom' },
          'Want different buttons? In a room, open ',
          h('b', {}, 'Configure Controller'),
          '.',
        ),
      ),
    ),
  );

  root.append(
    status,
    live,
    h(
      'section',
      { class: 'pg-section', 'aria-labelledby': 'pg-pick-label' },
      h('h2', { class: 'pg-h2', id: 'pg-pick-label' }, 'Which controller do you have?'),
      picker,
      pickPrompt,
      howTo,
    ),
    tryIt,
  );

  // ── Drawing the guide ────────────────────────────────────────────────
  let lastStep: HTMLLIElement | null = null;
  let stepDone = false;
  let foldFor: FamilyId | null = null; // the picked family, while one of its pads is connected
  let howToOpen: boolean | null = null; // the player's own open/close; null: folded while connected

  /** Folded while the picked controller is connected, unless the player opened it. */
  const drawFold = (): void => {
    const here = !!picked && foldFor === picked;
    const open = howToOpen ?? !here;
    howTo.classList.toggle('pg-folded', !open);
    howToBody.hidden = !open;
    osGroup.hidden = !open;
    howToHere.hidden = !here;
    howToToggle.hidden = !here && open;
    howToToggle.setAttribute('aria-expanded', String(open));
    howToToggle.textContent = open ? 'Hide steps' : 'How to connect it';
  };
  howToToggle.addEventListener('click', () => {
    howToOpen = howToToggle.getAttribute('aria-expanded') !== 'true';
    drawFold();
  });

  const drawConnect = (): void => {
    const family = familyById(picked!);
    connect.replaceChildren();
    if (family.connect === 'switch2usb') {
      if (inRoom) {
        connect.append(h('p', { class: 'pg-note' }, 'Close this, then press Connect Switch 2 Pro in the room.'));
        return;
      }
      if (window.Switch2USB?.isSupported()) {
        const b = h('button', { type: 'button', class: 'pg-connect-btn' }, 'Connect');
        b.addEventListener('click', () => void connectSwitch2());
        connect.append(b);
      } else {
        connect.append(h('p', { class: 'pg-note' }, 'Use Chrome or Edge on a computer to connect this controller.'));
      }
      connect.append(usbStatus);
      return;
    }
    const url = BLUETOOTH_URL[os];
    if (url) connect.append(h('a', { class: 'button pg-connect-btn', href: url }, 'Open Bluetooth settings'));
  };

  /** A step's text: **bold**, and {gear}-style inline icons. */
  const rich = (text: string): (Node | string)[] =>
    text
      .split(/(\*\*[^*]+\*\*|\{[a-z]+\})/)
      .filter((run) => run !== '')
      .map((run) => {
        if (run.startsWith('**')) return h('b', {}, run.slice(2, -2));
        if (!run.startsWith('{')) return run;
        const name = run.slice(1, -1);
        // Apple's logo is a private character only Apple's fonts have; the words beside it carry the step.
        if (name === 'apple') return h('span', { class: 'pg-apple', 'aria-hidden': 'true' }, onApple ? '\uf8ff' : '');
        const icon = h('span', { class: 'pg-ico-wrap', 'aria-hidden': 'true' });
        icon.innerHTML = iconSvg(name);
        return icon;
      });

  const stepItem = (step: Step): HTMLLIElement => {
    const text = h('p', { class: 'pg-step-text' }, ...rich(step.text));
    if (!step.diagram) return h('li', { class: 'pg-step' }, text);
    // Decorative: the step's words already say which button, where it is and what the light does.
    const fig = h('div', { class: 'pg-fig', 'aria-hidden': 'true' });
    fig.innerHTML = diagramSvg(step.diagram);
    return h('li', { class: 'pg-step pg-has-fig' }, text, fig);
  };

  const drawHowTo = (): void => {
    howTo.hidden = !picked;
    pickPrompt.hidden = !!picked;
    if (!picked) return;
    const family = familyById(picked);
    howToTitle.textContent = family.title;
    const items = stepsFor(picked, os).map(stepItem);
    lastStep = items.at(-1) ?? null;
    lastStep?.classList.add('pg-last');
    steps.replaceChildren(...items);
    stepDone = false;
    connectedPads = null; // the new last step needs ticking again if a pad is here
    drawConnect();
    const iosHint =
      os === 'ios'
        ? 'On an iPad or iPhone you play with a controller. Once it says Connected, open Long Couch and press any button on it.'
        : '';
    const line = [family.note?.[os], iosHint].filter(Boolean).join(' ');
    note.textContent = line;
    note.hidden = !line;
    tipList.replaceChildren(...family.tips.map((t) => h('li', {}, t)));
    tips.hidden = family.tips.length === 0;
    drawFold();
  };

  const choose = (id: FamilyId): void => {
    if (id !== picked) howToOpen = null;
    picked = id;
    setPicked(id);
    drawHowTo();
    connectedPads = null; // re-tick the last step
  };

  const connectSwitch2 = async (): Promise<void> => {
    const usb = navigator.usb;
    if (!usb || !window.Switch2USB) return;
    let device: UsbDevice;
    try {
      device = await usb.requestDevice({ filters: [SWITCH2_FILTER] });
    } catch (err) {
      usbStatus.hidden = false;
      usbStatus.textContent =
        err instanceof DOMException && err.name === 'NotFoundError'
          ? 'No controller picked. Plug it in, then click Connect again.'
          : 'Couldn’t open the controller list. Try again.';
      return;
    }
    // enable() reports progress and failures in #switch2-status itself.
    await window.Switch2USB.enable(device).catch(() => {});
  };

  // ── Live state ───────────────────────────────────────────────────────
  interface Seen {
    pressed: Set<number>;
    axes: number[];
  }
  const seen = new Map<number, Seen>();
  let tested: number | null = null; // the pad that last pressed something
  let testedId: string | null = null;
  let statusKey = '';
  let paintKey = '';
  let liveKey = '';
  let connectedPads: string | null = null;
  let last: { pad: number; kind: 'button' | 'axis'; index: number } | null = null;
  let readoutKey = '';
  let tableKey = '';
  const tried = new Set<RowId>();
  let frameId = 0;

  const isRaw = (pad: Gamepad, profileName: string | undefined): boolean =>
    pad.mapping !== 'standard' && profileName === 'Standard';

  const drawStatus = (pads: Gamepad[], profiles: Map<number, string>): void => {
    // In a room only the seat's own pad counts; a stray one isn't "connected" for you.
    const testPad = pads.find((p) => p.index === tested) ?? (inRoom ? undefined : pads[0]);
    const key = JSON.stringify([pads.map((p) => [p.index, p.id, p.mapping, profiles.get(p.index)]), testPad?.index]);
    if (key === statusKey) return;
    statusKey = key;
    padList.replaceChildren();
    if (!testPad) {
      status.dataset.state = 'none';
      statusTitle.textContent = 'No controller yet';
      statusSay.textContent =
        'Pair it or plug it in, then press any button. Browsers only see a controller after you press something.';
      padList.hidden = true;
      announce('none', 'No controller connected.');
      return;
    }
    const name = gm.displayName(testPad.id);
    const raw = isRaw(testPad, profiles.get(testPad.index));
    status.dataset.state = raw ? 'raw' : 'ok';
    statusTitle.textContent = name;
    statusSay.textContent = raw
      ? 'Connected, but your browser doesn’t know its layout. The buttons below may be scrambled. Fix it once in a room: Configure Controller → Quick setup.'
      : pads.length > 1
        ? inRoom
          ? 'Connected. This is the one you play with.'
          : 'Connected. Press a button on the one you want to test.'
        : 'Connected.';
    padList.hidden = pads.length < 2;
    if (pads.length > 1) {
      for (const p of pads) {
        const odd = isRaw(p, profiles.get(p.index));
        padList.append(
          h(
            'li',
            { class: p === testPad ? 'pg-pad pg-testing' : 'pg-pad', 'data-raw': odd ? 'true' : undefined },
            h('span', { class: 'pg-pad-name' }, gm.displayName(p.id)),
            p === testPad ? h('span', { class: 'pg-pad-tag' }, inRoom ? 'Yours' : 'Testing') : null,
            odd ? h('span', { class: 'pg-pad-tag pg-pad-raw' }, 'Layout unknown') : null,
          ),
        );
      }
    }
    announce(`${testPad.id}:${raw}`, raw ? `${name} connected, but its layout is unknown.` : `${name} connected.`);
  };

  const announce = (key: string, text: string): void => {
    if (key === liveKey) return;
    // Nothing to announce on load; only changes.
    if (liveKey) live.textContent = text;
    liveKey = key;
  };

  const drawPickTags = (pads: Gamepad[]): void => {
    const here = new Set(pads.map((p) => detectFamily(p.id)));
    for (const [id, tag] of pickTags) tag.hidden = !here.has(id);
    const key = [...here].join() + picked;
    if (key === connectedPads) return;
    connectedPads = key;
    const ok = !!picked && pads.some((p) => padCounts(picked!, detectFamily(p.id)));
    if (lastStep && ok !== stepDone) {
      stepDone = ok;
      lastStep.classList.toggle('pg-done', ok);
      lastStep.classList.toggle('pg-pop', ok && !reducedMotion());
    }
    // Connecting folds the steps and losing it brings them back; redrawing the steps doesn't.
    const fold = ok ? picked : null;
    if (fold !== foldFor) {
      foldFor = fold;
      howToOpen = null;
      drawFold();
    }
  };

  /** A press or a stick push since the last frame, on any pad. */
  const watch = (pads: Gamepad[]): void => {
    for (const p of pads) {
      const pressed = new Set<number>();
      p.buttons.forEach((b, i) => {
        if (b.pressed) pressed.add(i);
      });
      const axes = Array.from(p.axes);
      // A new pad counts its held buttons as pressed (Chrome shows a pad on its
      // first press), but not its sticks: some rest at the end of their travel.
      const was = seen.get(p.index) ?? { pressed: new Set<number>(), axes };
      const fresh = [...pressed].filter((i) => !was.pressed.has(i));
      // A hat-switch D-pad rests outside [-1, 1] (GamepadManager.hatBits): going there is a
      // release, coming back inside a press.
      const pushed = axes.findIndex((v, i) => {
        const now = Math.abs(v);
        const before = Math.abs(was.axes[i] ?? 0);
        if (now > HAT_REST) return false;
        return before > HAT_REST || (now >= AXIS_PRESS && before < AXIS_PRESS);
      });
      if (fresh.length) last = { pad: p.index, kind: 'button', index: fresh[0]! };
      else if (pushed >= 0) last = { pad: p.index, kind: 'axis', index: pushed };
      if (!inRoom && (fresh.length || pushed >= 0)) tested = p.index;
      seen.set(p.index, { pressed, axes });
    }
    for (const i of seen.keys()) if (!pads.some((p) => p.index === i)) seen.delete(i);
    if (inRoom) {
      // The seat's pad is the room's choice: show it, never change it.
      const mine = gm.getAssignments()[slotKey]?.gamepadIndex;
      tested = mine !== undefined && pads.some((p) => p.index === mine) ? mine : null;
      return;
    }
    if (tested !== null && !pads.some((p) => p.index === tested)) tested = null;
    if (tested === null && pads[0]) tested = pads[0].index;
    // The game reads slot 0: point it at the pad being tested once the manager has seen it.
    if (tested !== null && gm.getAssignments()['0']?.gamepadIndex !== tested) gm.reassignSlot(0, tested);
  };

  const kindOf = (parts: readonly PartId[]): string => (parts[0] ? PARTS[parts[0]].kind : '');

  const drawReadout = (testPad: Gamepad, family: FamilyId, profile: PadProfile | null): void => {
    const event = last && last.pad === testPad.index ? last : null;
    const key = JSON.stringify([event, testPad.id, profile]);
    if (key === readoutKey) return;
    readoutKey = key;
    if (!event || !profile) {
      readout.dataset.kind = '';
      readout.replaceChildren('Press any button to try it.');
      return;
    }
    let name: string;
    let parts: PartId[];
    if (event.kind === 'button') {
      name = buttonName(family, event.index, testPad.mapping);
      parts = partsOfButton(profile, event.index);
    } else if (profile.hat?.index === event.index) {
      name = 'D-pad';
      parts = ['dup'];
    } else {
      name = axisName(family, event.index, testPad.mapping);
      const stick = profile.axes?.stickX?.index === event.index || profile.axes?.stickY?.index === event.index;
      const cfg = profile.axisButtons?.[String(event.index)];
      parts = stick ? ['up'] : cfg ? partsOfMask(cfg.pos | cfg.neg) : [];
    }
    const btn = h('span', { class: 'pg-readout-btn' }, name);
    if (!parts.length) {
      readout.dataset.kind = '';
      readout.replaceChildren(btn, ' ', h('span', { class: 'kk-readout-role' }, 'isn’t used'));
      return;
    }
    // A stick says what it moves as a whole: "Right stick → C buttons".
    const says =
      event.kind === 'axis'
        ? [...new Set(parts.map((p) => ROWS.find((r) => r.id === rowOf(p))!.say))]
        : parts.map((p) => PARTS[p].name);
    readout.dataset.kind = kindOf(parts);
    readout.replaceChildren(
      btn,
      ' ',
      h('span', { class: 'kk-readout-arrow', 'aria-hidden': 'true' }, '→'),
      h('span', { class: 'pg-sr' }, ' does '),
      ' ',
      h('span', { class: 'kk-readout-part' }, says.join(', ')),
    );
  };

  const drawTable = (testPad: Gamepad, family: FamilyId, profile: PadProfile | null): void => {
    const key = JSON.stringify([family, testPad.mapping, profile, [...tried]]);
    if (key === tableKey) return;
    tableKey = key;
    const rows = profile ? mappingRows(profile, family, testPad.mapping) : [];
    tbody.replaceChildren(
      ...rows.map((r) =>
        h(
          'tr',
          { class: tried.has(r.id) ? 'pg-row pg-done' : 'pg-row', 'data-kind': PARTS[r.parts[0]!].kind },
          h(
            'th',
            { scope: 'row' },
            h('span', { class: 'kk-dot', 'aria-hidden': 'true' }),
            r.say,
            r.core ? null : h('span', { class: 'pg-rare' }, 'rarely used'),
          ),
          h(
            'td',
            { class: 'pg-controls' },
            ...(r.controls.length
              ? r.controls.map((c) => h('kbd', {}, c))
              : [h('span', { class: 'pg-unset' }, 'Not set')]),
          ),
          h(
            'td',
            { class: 'pg-tick' },
            h('span', { class: 'pg-check', 'aria-hidden': 'true' }),
            h('span', { class: 'pg-sr' }, tried.has(r.id) ? 'tried' : 'not tried yet'),
          ),
        ),
      ),
    );
    const core = ROWS.filter((r) => r.core);
    done.textContent = core.every((r) => tried.has(r.id)) ? 'You’re set. Your controller works in every room.' : '';
  };

  const paint = (read: PadRead | null): void => {
    const on = new Set<PartId>();
    let sx = 0;
    let sy = 0;
    if (read) {
      for (const part of partsOfMask(read.buttons)) on.add(part);
      const max = Math.max(1, Math.floor(127 * (gm.getCurrentSettings().range / 100)));
      sx = Math.max(-1, Math.min(1, read.lx / max));
      sy = Math.max(-1, Math.min(1, read.ly / max));
      if (on.has('right')) sx = 1;
      if (on.has('left')) sx = -1;
      if (on.has('down')) sy = 1;
      if (on.has('up')) sy = -1;
      if (read.lx > 0) on.add('right');
      if (read.lx < 0) on.add('left');
      if (read.ly > 0) on.add('down');
      if (read.ly < 0) on.add('up');
      // C buttons from the stick (cx > 0 is C right, cy > 0 C down, like the left stick),
      // per axis unless a button presses that axis's C buttons: then readGamepad derives
      // cx/cy from the bits (with the opposite sign for cx), and the bits already lit them.
      if (!(read.buttons & CX_MASK)) {
        if (read.cx > 0) on.add('cright');
        if (read.cx < 0) on.add('cleft');
      }
      if (!(read.buttons & CY_MASK)) {
        if (read.cy > 0) on.add('cdown');
        if (read.cy < 0) on.add('cup');
      }
    }
    for (const part of on) tried.add(rowOf(part));
    if (!svg) return;
    const classes = [...new Set([...on].map((p) => `on-${svgPart(p)}`))].sort();
    const key = `${classes.join(' ')}|${(sx * 60).toFixed(1)}|${(sy * 60).toFixed(1)}`;
    if (key === paintKey) return;
    paintKey = key;
    for (const c of Array.from(svg.classList)) if (/^(on|hint)-/.test(c)) svg.classList.remove(c);
    for (const c of classes) svg.classList.add(c);
    svg.style.setProperty('--sx', `${(sx * 60).toFixed(1)}px`);
    svg.style.setProperty('--sy', `${(sy * 60).toFixed(1)}px`);
  };

  const frame = (): void => {
    frameId = requestAnimationFrame(frame);
    const pads = Array.from(gm.nativeGetGamepads()).filter((p): p is Gamepad => !!p && p.connected !== false);
    watch(pads);
    const profiles = new Map(gm.getDetected().map((d) => [d.index, d.profileName]));
    drawStatus(pads, profiles);

    // Pick the family before ticking, so a pad that just arrived folds its steps this frame.
    const testPad = pads.find((p) => p.index === tested) ?? null;
    const family = testPad ? detectFamily(testPad.id) : null;
    if (family && !userPicked && picked !== family) choose(family);
    drawPickTags(pads);
    tryIt.hidden = !testPad;
    if (!testPad || !family) return;
    // Progress belongs to one pad: two of the same model have the same id.
    const padKey = `${testPad.index}:${testPad.id}`;
    if (padKey !== testedId) {
      testedId = padKey;
      tried.clear();
      // Keep the press that made this the pad being tested.
      if (last && last.pad !== testPad.index) last = null;
    }
    // The profile and reading only count once the slot is this pad.
    const active = gm.getActiveProfile(slot);
    const mine = active && gm.getAssignments()[slotKey]?.gamepadIndex === testPad.index ? active : null;
    const profile = mine?.profile ?? null;
    paint(mine ? gm.readGamepad(slot) : null);
    drawReadout(testPad, family, profile);
    drawTable(testPad, family, profile);
  };

  setOs(os);
  setPicked(null);
  drawHowTo();
  frameId = requestAnimationFrame(frame);

  return {
    destroy: () => {
      cancelAnimationFrame(frameId);
      abort.abort();
      if (!inRoom) gm.stop();
      root.replaceChildren();
      root.classList.remove('kk', 'pg');
    },
  };
}
