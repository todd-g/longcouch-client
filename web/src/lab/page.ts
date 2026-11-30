/**
 * The /lab page: the emulator on the left with a card per port under it, the
 * result reader and the RAM watch on the right, and the test controls on top.
 * A tool for us, not a player feature (docs/lab.md).
 */
import type { GameNames, ResultEvent } from '../results/types.ts';
import { LAYOUTS, layoutOfSaved, parseSaved, STORE_KEY, type KeyMap, type PartId } from '../keys/layouts.ts';
import { BOTS, isBotKind } from './bots.ts';
import { describeInput, keyboardInput, mergeInputs, pressedParts, ZERO, type PadInput } from './input.ts';
import type { LiveMoment, LivePhase } from './live.ts';
import { parseKnownRoms, romHash, type KnownRoms } from './rom.ts';
import { getRom, listRoms, putRom } from './rom-cache.ts';
import { createRuntime, type Runtime, type Status } from './runtime.ts';
import {
  clock,
  formatAddress,
  formatValue,
  isWatchType,
  parseAddress,
  parseWatchList,
  readValue,
  WATCH_TYPES,
  type WatchType,
} from './watch.ts';

export interface Watch {
  readonly addr: number;
  readonly type: WatchType;
  label: string;
  value: number | null;
  changes: number;
  changedAt: number;
}

export interface StateSlot {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly frame: number;
  readonly at: number;
}

export interface LabPage {
  readonly runtime: Runtime;
  readonly loadRom: (bytes: Uint8Array<ArrayBuffer>, name: string) => Promise<{ hash: string; gameId: string | null }>;
  readonly watches: Watch[];
  readonly addWatch: (addr: number, type: WatchType, label: string) => Watch;
  readonly removeWatch: (addr: number) => void;
  readonly slots: (StateSlot | null)[];
  readonly setKeyboardPort: (port: number) => void;
  readonly keyboardPort: () => number;
  readonly setBot: (port: number, kind: string) => void;
  readonly setPad: (port: number, index: number | null) => void;
  readonly names: () => GameNames | null;
  readonly known: () => Promise<KnownRoms>;
}

// gamepad-manager.js, typed by pads/guide.ts.
const pads = () => window.GamepadManager ?? null;

const WATCH_KEY = 'kn-lab-watches';
const LAYOUT_KEY = 'kn-lab-layout';
const PORT_COLORS = ['var(--p1)', 'var(--p2)', 'var(--p3)', 'var(--p4)'];

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
};

function byId(id: string): HTMLElement;
function byId<T extends HTMLElement>(id: string, type: new () => T): T;
function byId(id: string, type: new () => HTMLElement = HTMLElement): HTMLElement {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`#${id} missing from lab.html`);
  return node;
}

const safeGet = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const safeSet = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode: the setting lasts for this page only.
  }
};

const download = (name: string, data: Blob | string) => {
  const url = typeof data === 'string' ? data : URL.createObjectURL(data);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(url), 5000);
};

const portName = (port: number | null): string => (port === null ? '—' : port < 4 ? `P${port + 1}` : `#${port}`);

const PAD_PARTS: readonly (readonly [PartId, string])[] = [
  ['l', 'L'],
  ['z', 'Z'],
  ['r', 'R'],
  ['b', 'B'],
  ['a', 'A'],
  ['start', 'S'],
  ['cup', 'C↑'],
  ['cleft', 'C←'],
  ['cright', 'C→'],
  ['cdown', 'C↓'],
  ['dup', 'D↑'],
  ['dleft', 'D←'],
  ['dright', 'D→'],
  ['ddown', 'D↓'],
];

export const mountLab = (): LabPage => {
  const status = byId('lab-status');
  const gameLabel = byId('lab-game');
  const drop = byId('lab-drop');
  const romInput = byId('rom-file', HTMLInputElement);
  const library = byId('rom-library', HTMLSelectElement);

  // ── Keyboard: one port at a time ──────────────────────────────────────
  const held = new Set<number>();
  let keyPort = 0;
  const savedLayout = (): KeyMap => layoutOfSaved(parseSaved(safeGet(STORE_KEY))).map;
  let layoutChoice = safeGet(LAYOUT_KEY) || 'saved';
  const keyMap = (): KeyMap =>
    layoutChoice === 'saved' || !LAYOUTS.some((l) => l.id === layoutChoice)
      ? savedLayout()
      : (LAYOUTS.find((l) => l.id === layoutChoice)?.map ?? savedLayout());
  const typing = (target: EventTarget | null) =>
    target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName);
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && /^Digit[1-4]$/.test(e.code)) {
        setKeyboardPort(Number(e.code.slice(5)) - 1);
        e.preventDefault();
        return;
      }
      if (typing(e.target) || e.metaKey || e.ctrlKey) return;
      if (keyMap()[e.keyCode] !== undefined) {
        held.add(e.keyCode);
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  window.addEventListener(
    'keyup',
    (e) => {
      held.delete(e.keyCode);
    },
    true,
  );
  window.addEventListener('blur', () => held.clear());

  // ── Runtime ───────────────────────────────────────────────────────────
  const momentList = byId('lab-moments');
  const resultList = byId('lab-results');
  const phaseBadge = byId('lab-phase');
  let names: GameNames | null = null;

  const humanInput = (port: number): PadInput => {
    const keys = port === keyPort ? keyboardInput(keyMap(), held) : ZERO;
    const padIndex = runtime.ports[port]?.pad;
    const pad = padIndex !== null && padIndex !== undefined ? pads()?.readGamepad(port) : null;
    return pad ? mergeInputs(keys, pad) : keys;
  };

  const runtime: Runtime = createRuntime({
    humanInput,
    onStatus: (s: Status, message: string) => {
      status.textContent = message;
      status.dataset.status = s;
      document.body.dataset.status = s;
    },
    hooks: {
      onMoment: (m) => addMoment(m),
      onResult: (event) => addResult(event),
      onPhase: (phase) => {
        showPhase(phase);
        // A new match: the live moments were just reset.
        if (phase === 'play' && runtime.live().moments().length === 0) clearMoments();
      },
    },
  });

  // ── Readers panel ─────────────────────────────────────────────────────
  const showPhase = (phase: LivePhase) => {
    phaseBadge.textContent = phase;
    phaseBadge.dataset.phase = phase;
  };
  const say = (table: Readonly<Record<string, string>> | undefined, slug: string | null | undefined): string =>
    slug === null || slug === undefined ? '—' : (table?.[slug] ?? slug);

  const addMoment = (m: LiveMoment) => {
    momentList.querySelector('.empty')?.remove();
    const row = el(
      'li',
      {},
      el('span', { class: 't' }, clock(m.f)),
      el('span', { class: 'k' }, say(names?.moments, m.kind)),
      el('span', { class: 'w' }, `${portName(m.by)}${m.on !== null ? ' → ' + portName(m.on) : ''}`),
      el('span', { class: 'n' }, m.n === null ? '' : String(m.n)),
    );
    row.title = `frame ${m.frame}, f ${m.f}`;
    momentList.prepend(row);
    while (momentList.children.length > 300) momentList.lastElementChild?.remove();
  };

  const clearMoments = () => {
    momentList.replaceChildren(el('li', { class: 'empty' }, 'No moments yet'));
  };

  const addResult = (event: ResultEvent) => {
    resultList.querySelector('.empty')?.remove();
    const r = event.result;
    const head = el(
      'div',
      { class: 'result-head' },
      el('strong', {}, say(names?.modes, r.mode)),
      ` · ${say(names?.where, r.where)}`,
      r.summary ? ` · ${r.summary}` : '',
      ` · frame ${event.frame}`,
      r.verified ? '' : ' · unverified',
    );
    const setup = r.setup
      ? el(
          'div',
          { class: 'result-setup' },
          Object.entries(r.setup)
            .map(([k, v]) => `${k}: ${typeof v === 'string' ? say(names?.setup?.[k], v) : v}`)
            .join(' · '),
        )
      : '';
    const players = el(
      'table',
      { class: 'result-players' },
      el('tr', {}, el('th', {}, 'Port'), el('th', {}, 'Place'), el('th', {}, 'Character'), el('th', {}, 'Stats')),
      ...r.players.map((p) =>
        el(
          'tr',
          r.winners.includes(p.port) ? { class: 'winner' } : {},
          el('td', {}, portName(p.port)),
          el('td', {}, p.place === null ? '—' : String(p.place)),
          el('td', {}, say(names?.characters, p.character ?? null)),
          el(
            'td',
            {},
            Object.entries(p.stats)
              .map(([k, v]) => `${k} ${v}`)
              .join(', '),
          ),
        ),
      ),
    );
    const timeline = r.timeline
      ? el('div', { class: 'result-setup' }, `timeline: ${r.timeline.length} moments${r.timelineCut ? ' (cut)' : ''}`)
      : '';
    const json = el('details', {}, el('summary', {}, 'JSON'), el('pre', {}, JSON.stringify(event, null, 2)));
    json.open = true;
    for (const old of resultList.querySelectorAll('details')) old.open = false;
    resultList.prepend(el('article', { class: 'result' }, head, setup, players, timeline, json));
  };

  // ── Port cards ────────────────────────────────────────────────────────
  const portsBox = byId('lab-ports');
  const keySwitch = byId('lab-keyport');
  const layoutSelect = byId('lab-layout', HTMLSelectElement);
  for (const opt of [{ id: 'saved', title: 'Your keys' }, ...LAYOUTS]) {
    layoutSelect.append(el('option', { value: opt.id }, opt.title));
  }
  layoutSelect.value = layoutChoice;
  layoutSelect.addEventListener('change', () => {
    layoutChoice = layoutSelect.value;
    safeSet(LAYOUT_KEY, layoutChoice);
  });
  const keyButtons = [0, 1, 2, 3].map((p) => {
    const b = el(
      'button',
      { type: 'button', 'data-port': String(p), title: `Keyboard drives P${p + 1} (Alt+${p + 1})` },
      `P${p + 1}`,
    );
    b.addEventListener('click', () => setKeyboardPort(p));
    keySwitch.append(b);
    return b;
  });

  interface Card {
    readonly root: HTMLElement;
    readonly bot: HTMLSelectElement;
    readonly pad: HTMLSelectElement;
    readonly parts: Map<PartId, HTMLElement>;
    readonly dot: HTMLElement;
    readonly text: HTMLElement;
    readonly tags: HTMLElement;
  }
  const cards: Card[] = [0, 1, 2, 3].map((p) => {
    const bot = el('select', { 'aria-label': `P${p + 1} bot` });
    for (const b of BOTS) bot.append(el('option', { value: b.kind }, b.label));
    bot.addEventListener('change', () => setBot(p, bot.value));
    const pad = el('select', { 'aria-label': `P${p + 1} controller` });
    pad.addEventListener('change', () => setPad(p, pad.value === '' ? null : Number(pad.value)));
    const parts = new Map<PartId, HTMLElement>();
    const buttons = el('div', { class: 'pad-buttons' });
    for (const [part, label] of PAD_PARTS) {
      const b = el('b', { 'data-part': part }, label);
      parts.set(part, b);
      buttons.append(b);
    }
    const dot = el('i');
    const stick = el('div', { class: 'pad-stick' }, dot);
    const text = el('div', { class: 'pad-text' }, '·');
    const tags = el('span', { class: 'port-tags' });
    const root = el(
      'section',
      { class: 'port', style: `--port: ${PORT_COLORS[p]}` },
      el('header', {}, el('strong', {}, `P${p + 1}`), tags),
      el('div', { class: 'pad' }, stick, buttons),
      text,
      el('label', {}, 'Bot ', bot),
      el('label', {}, 'Pad ', pad),
    );
    portsBox.append(root);
    return { root, bot, pad, parts, dot, text, tags };
  });

  const refreshPadOptions = () => {
    const detected = pads()?.getDetected() ?? [];
    for (const [p, card] of cards.entries()) {
      const current = runtime.ports[p]!.pad;
      card.pad.replaceChildren(el('option', { value: '' }, 'None'));
      for (const d of detected) {
        card.pad.append(el('option', { value: String(d.index) }, `${d.index}: ${pads()?.displayName(d.id) ?? d.id}`));
      }
      card.pad.value = current === null ? '' : String(current);
    }
  };
  const onPadsChanged = () => {
    const detected = pads()?.getDetected() ?? [];
    const live = new Set(detected.map((d) => d.index));
    for (const port of runtime.ports) if (port.pad !== null && !live.has(port.pad)) port.pad = null;
    // A new controller takes the first port without one.
    for (const d of detected) {
      if (runtime.ports.some((port) => port.pad === d.index)) continue;
      const free = runtime.ports.findIndex((port) => port.pad === null);
      if (free >= 0) setPad(free, d.index);
    }
    refreshPadOptions();
  };
  // onUpdate isn't in pads/guide.ts's type; gamepad-manager.js takes it.
  const padOptions = { playerSlot: 0, onUpdate: onPadsChanged };
  pads()?.start(padOptions);
  refreshPadOptions();

  function setKeyboardPort(port: number) {
    if (port < -1 || port > 3) throw new Error('Keyboard port is 0-3, or -1 for none');
    keyPort = port;
    held.clear();
    keyButtons.forEach((b, i) => b.classList.toggle('on', i === port));
  }
  function setBot(port: number, kind: string) {
    if (!isBotKind(kind)) throw new Error(`Unknown bot "${kind}". Use one of: ${BOTS.map((b) => b.kind).join(', ')}`);
    const cfg = runtime.ports[port];
    if (!cfg) throw new Error('Ports are 0-3');
    cfg.bot = kind;
    cards[port]!.bot.value = kind;
  }
  function setPad(port: number, index: number | null) {
    const cfg = runtime.ports[port];
    if (!cfg) throw new Error('Ports are 0-3');
    if (index !== null) for (const other of runtime.ports) if (other.pad === index) other.pad = null;
    // Before reassignSlot: it calls onPadsChanged, which must see this port taken.
    cfg.pad = index;
    if (index !== null) pads()?.reassignSlot(port, index);
    refreshPadOptions();
  }
  setKeyboardPort(0);

  // ── RAM watch ─────────────────────────────────────────────────────────
  const watches: Watch[] = [];
  const watchBody = byId('lab-watch-rows');
  const watchRows = new Map<number, { row: HTMLElement; dec: HTMLElement; hex: HTMLElement; n: HTMLElement }>();
  const saveWatches = () =>
    safeSet(WATCH_KEY, JSON.stringify(watches.map((w) => ({ addr: w.addr, type: w.type, label: w.label }))));
  const addWatch = (addr: number, type: WatchType, label: string): Watch => {
    const existing = watches.find((w) => w.addr === addr && w.type === type);
    if (existing) {
      existing.label = label || existing.label;
      saveWatches();
      return existing;
    }
    const w: Watch = { addr, type, label, value: null, changes: 0, changedAt: 0 };
    watches.push(w);
    const dec = el('td', { class: 'v' }, '—');
    const hex = el('td', { class: 'h' }, '');
    const n = el('td', { class: 'c' }, '0');
    const remove = el('button', { type: 'button', title: 'Stop watching' }, '×');
    remove.addEventListener('click', () => removeWatch(addr, type));
    const row = el(
      'tr',
      {},
      el('td', { class: 'l' }, label),
      el('td', { class: 'a' }, formatAddress(addr)),
      el('td', {}, type),
      dec,
      hex,
      n,
      el('td', {}, remove),
    );
    watchBody.append(row);
    watchRows.set(watchKey(w), { row, dec, hex, n });
    saveWatches();
    return w;
  };
  const watchKey = (w: { addr: number; type: WatchType }) => w.addr * 8 + WATCH_TYPES.indexOf(w.type);
  const removeWatch = (addr: number, type?: WatchType) => {
    for (let i = watches.length - 1; i >= 0; i--) {
      const w = watches[i]!;
      if (w.addr !== addr || (type && w.type !== type)) continue;
      watchRows.get(watchKey(w))?.row.remove();
      watchRows.delete(watchKey(w));
      watches.splice(i, 1);
    }
    saveWatches();
  };
  const watchForm = byId('lab-watch-form', HTMLFormElement);
  const watchError = byId('lab-watch-error');
  const typeSelect = byId('lab-watch-type', HTMLSelectElement);
  for (const t of WATCH_TYPES) typeSelect.append(el('option', { value: t }, t));
  watchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = new FormData(watchForm);
    const type = String(data.get('type'));
    if (!isWatchType(type)) return;
    const parsed = parseAddress(String(data.get('addr') ?? ''), type);
    if ('error' in parsed) {
      watchError.textContent = parsed.error;
      return;
    }
    watchError.textContent = '';
    addWatch(parsed.addr, type, String(data.get('label') ?? '').trim());
    watchForm.reset();
    typeSelect.value = type;
  });
  try {
    const saved: unknown = JSON.parse(safeGet(WATCH_KEY) || '[]');
    if (Array.isArray(saved)) {
      for (const s of saved) {
        if (typeof s.addr === 'number' && isWatchType(s.type)) addWatch(s.addr, s.type, String(s.label ?? ''));
      }
    }
  } catch {
    // A bad saved list starts empty.
  }
  const params = new URLSearchParams(location.search);
  for (const w of parseWatchList(params.get('watch') ?? '')) addWatch(w.addr, w.type, w.label);

  // ── Controls ──────────────────────────────────────────────────────────
  const pauseButton = byId('lab-pause', HTMLButtonElement);
  const stepButton = byId('lab-step', HTMLButtonElement);
  const stepCount = byId('lab-step-n', HTMLInputElement);
  const speedSelect = byId('lab-speed', HTMLSelectElement);
  const slotSelect = byId('lab-slot', HTMLSelectElement);
  const muteButton = byId('lab-mute', HTMLButtonElement);
  const frameLabel = byId('lab-frame');
  const fpsLabel = byId('lab-fps');
  const writeBadge = byId('lab-writes');
  const slots: (StateSlot | null)[] = [null, null, null, null];

  const run = (fn: () => void | Promise<void>) => {
    try {
      const out = fn();
      if (out instanceof Promise) out.catch((err) => (status.textContent = String(err)));
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : String(err);
    }
  };
  pauseButton.addEventListener('click', () => (runtime.paused() ? runtime.resume() : runtime.pause()));
  stepButton.addEventListener('click', () =>
    run(async () => {
      runtime.pause();
      await runtime.step(Math.max(1, Number(stepCount.value) || 1));
    }),
  );
  speedSelect.addEventListener('change', () => {
    const speed = speedSelect.value;
    if (speed === '1x' || speed === '2x' || speed === 'max') runtime.setSpeed(speed);
  });
  const slotLabel = () => {
    for (const [i, opt] of [...slotSelect.options].entries()) {
      const s = slots[i];
      opt.textContent = `Slot ${i + 1}${s ? ` · f${s.frame}` : ''}`;
    }
  };
  byId('lab-save').addEventListener('click', () =>
    run(() => {
      const i = Number(slotSelect.value);
      slots[i] = { bytes: runtime.saveState(), frame: runtime.frame(), at: Date.now() };
      slotLabel();
    }),
  );
  byId('lab-load').addEventListener('click', () =>
    run(() => {
      const s = slots[Number(slotSelect.value)];
      if (!s) throw new Error('That slot is empty');
      runtime.loadState(s.bytes);
    }),
  );
  byId('lab-download').addEventListener('click', () =>
    run(() => {
      const i = Number(slotSelect.value);
      const s = slots[i];
      if (!s) throw new Error('That slot is empty');
      download(`${runtime.gameId() ?? 'n64'}-f${s.frame}.state`, new Blob([s.bytes]));
    }),
  );
  const stateFile = byId('lab-state-file', HTMLInputElement);
  stateFile.addEventListener('change', () =>
    run(async () => {
      const file = stateFile.files?.[0];
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      slots[Number(slotSelect.value)] = { bytes, frame: runtime.frame(), at: Date.now() };
      slotLabel();
      runtime.loadState(bytes);
      stateFile.value = '';
    }),
  );
  muteButton.addEventListener('click', () =>
    run(async () => {
      await runtime.setMuted(!runtime.muted());
    }),
  );
  byId('lab-shot').addEventListener('click', () =>
    run(() => {
      const url = runtime.screenshot();
      if (!url) throw new Error('No frame to capture yet');
      download(`${runtime.gameId() ?? 'n64'}-f${runtime.frame()}.png`, url);
    }),
  );
  byId('lab-clear').addEventListener('click', clearMoments);

  // ── ROMs ──────────────────────────────────────────────────────────────
  let knownPromise: Promise<KnownRoms> | null = null;
  const known = (): Promise<KnownRoms> =>
    (knownPromise ??= fetch('/api/rom-hashes')
      .then((r) => (r.ok ? r.text() : '{}'))
      .then(parseKnownRoms)
      .catch(() => new Map()));

  const loadRom = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
    const hash = await romHash(bytes);
    const info = (await known()).get(hash);
    const hint = params.get('game');
    const gameId = info?.game_id ?? (hint && /^[a-z0-9-]{1,32}$/.test(hint) ? hint : null);
    await putRom(hash, bytes, info?.game ?? name, !!info);
    if (runtime.status() !== 'empty') {
      // One emulator per page load: come back with this ROM.
      location.href = `/lab?rom=${encodeURIComponent(hash)}${location.search.replace(/^\?/, '&').replace(/&rom=[^&]*/, '')}`;
      return { hash, gameId };
    }
    names = window.KNCore?.results?.names(gameId) ?? null;
    gameLabel.textContent = `${info?.game ?? name}${gameId ? ` · ${gameId}` : ' · no reader'}`;
    drop.hidden = true;
    clearMoments();
    await runtime.boot(new Blob([bytes]), gameId, hash);
    return { hash, gameId };
  };

  const loadFile = (file: File) =>
    run(async () => {
      await loadRom(new Uint8Array(await file.arrayBuffer()), file.name.replace(/\.[^.]+$/, ''));
    });
  romInput.addEventListener('change', () => {
    const file = romInput.files?.[0];
    if (file) loadFile(file);
  });
  const stage = byId('lab-stage');
  stage.addEventListener('dragover', (e) => {
    e.preventDefault();
    stage.classList.add('dragover');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('dragover'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('dragover');
    const file = e.dataTransfer?.files[0];
    if (file) loadFile(file);
  });
  library.addEventListener('change', () =>
    run(async () => {
      const hash = library.value;
      if (!hash) return;
      const rom = await getRom(hash);
      if (!rom) throw new Error('That ROM is no longer saved');
      await loadRom(rom.bytes, rom.name);
    }),
  );
  void listRoms().then((roms) => {
    for (const r of roms) library.append(el('option', { value: r.hash }, r.name));
  });
  const fromUrl = params.get('rom');
  if (fromUrl) {
    run(async () => {
      const rom = await getRom(fromUrl);
      if (!rom) throw new Error('That ROM is not saved in this browser. Pick it again.');
      await loadRom(rom.bytes, rom.name);
    });
  }
  const speedParam = params.get('speed');
  if (speedParam === '1x' || speedParam === '2x' || speedParam === 'max') {
    speedSelect.value = speedParam;
    runtime.setSpeed(speedParam);
  }

  // ── Redraw, on the display's clock ────────────────────────────────────
  const nativeRAF = (cb: FrameRequestCallback) => window.APISandbox?.nativeRAF(cb) ?? requestAnimationFrame(cb);
  const draw = () => {
    frameLabel.textContent = `f ${runtime.frame()}`;
    const fps = runtime.fps();
    fpsLabel.textContent = fps ? `${fps.toFixed(0)} fps` : '';
    pauseButton.textContent = runtime.paused() ? 'Resume' : 'Pause';
    if (speedSelect.value !== runtime.speed() && document.activeElement !== speedSelect)
      speedSelect.value = runtime.speed();
    pauseButton.classList.toggle('on', runtime.paused());
    muteButton.textContent = runtime.muted() ? 'Muted' : 'Sound on';
    muteButton.classList.toggle('on', !runtime.muted());
    const writes = runtime.ramWrites();
    writeBadge.hidden = writes === 0;
    writeBadge.textContent = `RAM written ×${writes} (test only)`;
    const inputs = runtime.lastInputs();
    for (const [p, card] of cards.entries()) {
      const input = inputs[p] ?? ZERO;
      const on = pressedParts(input);
      for (const [part, node] of card.parts) node.classList.toggle('on', on.has(part));
      card.dot.style.transform = `translate(${(input.lx / 83) * 14}px, ${(input.ly / 83) * 14}px)`;
      card.text.textContent = describeInput(input);
      const cfg = runtime.ports[p]!;
      const tags: string[] = [];
      if (p === keyPort) tags.push('keys');
      if (cfg.pad !== null) tags.push(`pad ${cfg.pad}`);
      if (cfg.bot !== 'none') tags.push(cfg.bot);
      const scripted = runtime.scripted(p);
      if (scripted) tags.push(`script ${scripted}f`);
      card.tags.textContent = tags.join(' · ') || 'idle';
    }
    const t = performance.now();
    if (runtime.status() === 'running') {
      for (const w of watches) {
        const value = readValue(runtime.read32, w.addr, w.type);
        const cells = watchRows.get(watchKey(w));
        if (!cells) continue;
        if (value !== w.value && !(Number.isNaN(value) && Number.isNaN(w.value))) {
          if (w.value !== null) {
            w.changes += 1;
            w.changedAt = t;
          }
          w.value = value;
          const f = formatValue(value, w.type);
          cells.dec.textContent = f.dec;
          cells.hex.textContent = f.hex;
          cells.n.textContent = String(w.changes);
        }
        cells.row.classList.toggle('changed', t - w.changedAt < 600);
      }
    }
    nativeRAF(draw);
  };
  nativeRAF(draw);
  clearMoments();
  showPhase('none');

  return {
    runtime,
    loadRom,
    watches,
    addWatch,
    removeWatch: (addr) => removeWatch(addr),
    slots,
    setKeyboardPort,
    keyboardPort: () => keyPort,
    setBot,
    setPad,
    names: () => names,
    known,
  };
};
