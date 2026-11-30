import { isFpsObservable } from '../fps-types.ts';
import { createFpsMemoryView } from './fps-view.ts';
import type { DojoGameHost } from '../host.ts';
import type { BattleStatus, DojoBattleRun, Hit } from '../battle-types.ts';
import type { BotSetup, DojoMultiHost, FromBot, MultiBattleFinished, MultiBattleStatus } from '../multi-types.ts';
import type { Decision, DojoEvents, DojoRun, DojoStats, PadFrame, Pilot, RaceStatus } from '../types.ts';
import { authHeaders } from './account.ts';
import { createArenaView } from './arena-view.ts';
import { type BattleRecord, addBattle, battlesKey, parseBattles, recordBattle } from './battle-runs.ts';
import { createBattleStrip, createHitLog, paintBattles } from './battle-views.ts';
import { byId, h, reducedMotion, setText } from './dom.ts';
import { type BotIdentity, compareAnswers, duelResult, identities, routeSlot } from './duel.ts';
import { type DuelRecord, addDuel, duelsKey, headToHead, parseDuels, recordDuel } from './duel-runs.ts';
import {
  createCompareView,
  createDuelHitLog,
  createLineupDialog,
  createScoreboard,
  paintHeadToHead,
} from './duel-views.ts';
import { ordinal, raceTime, words } from './format.ts';
import { GAME_KEY, type GameInfo, chooseGame, practiceBots, practiceSearch, GAMES } from './games.ts';
import { type PadLamps, createPadLamps } from './lamps.ts';
import { type LineUp, botSetup, botSetups, lineupKey, parseLineUp, setupLabel } from './lineup.ts';
import { MOCK_BOT_COUNTS, MOCK_STRATEGIES, createMockBattle } from './mock/battle.ts';
import { createMockRun } from './mock/run.ts';
import { type PadView, mountPadView } from './pad-view.ts';
import { type Rom, loadCachedRom, readRomFile, saveRom } from './rom.ts';
import { ROLL_FRAMES, createInputRoll } from './roll.ts';
import { RUNS_KEY, type RunRecord, addRun, parseRuns, recordRun } from './runs.ts';
import { ACTION_COLORS, SOURCE_COLORS, SOURCE_NAMES, pilotName } from './sources.ts';
import { createTimeline } from './timeline.ts';
import { STREAM_ROWS, createDecisionView, createStreamView, paintRace, paintRuns, paintStats } from './views.ts';
import { type DecisionWindow, createDecisionWindow } from './window.ts';

/*
 * The dojo page. Events from the run land in plain state as they arrive
 * (a pad frame every frame, a race or battle status ten times a second,
 * answers as they come); one requestAnimationFrame loop paints whatever
 * changed. Nothing here reads layout while painting, and nothing reaches into
 * the emulator: the run's events are the only input, so a relayed run would
 * draw the same.
 *
 * One game per load (games.ts): a racing game draws the race strip and the
 * runs table, a battle game the fighters, the arena map, the hit log and the
 * battles table. Everything else (controller, answers, timeline, what was
 * sent, the numbers) is the same screen for both.
 *
 * A battle game that can put two of our bots in the arena (multi-types.ts)
 * gets a line-up. With two bots the page watches two minds disagree: each
 * bot's events are routed by slot into its own feed, the scoreboard, map,
 * hits and answers show both at once, and the detail cards (controller,
 * decisions, what was sent, the numbers) follow whichever bot is in focus.
 */

interface KNStorageApi {
  get(store: 'localStorage', key: string): string | null;
  set(store: 'localStorage', key: string, value: string): void;
}

declare global {
  interface Window {
    KNStorage?: KNStorageApi;
  }
}

const PILOT_KEY = 'kn-dojo-pilot';

/** One bot's own copy of what the detail cards draw, so switching focus shows its history at once. */
interface BotFeed {
  lamps: PadLamps;
  win: DecisionWindow;
  pad: PadFrame | null;
  /** The last ROLL_FRAMES pad frames, for the input roll. */
  pads: PadFrame[];
  /** The last STREAM_ROWS answers, oldest first. */
  recent: Decision[];
  /** The answer it drives on. */
  shown: Decision | null;
  stats: DojoStats | null;
}
const newFeed = (): BotFeed => ({
  lamps: createPadLamps(),
  win: createDecisionWindow(),
  pad: null,
  pads: [],
  recent: [],
  shown: null,
  stats: null,
});

// A game bundle may also be a multi-bot host (multi-types.ts); an older one has none of these.
declare module '../host.ts' {
  interface DojoGameHost {
    strategies?: DojoMultiHost['strategies'];
    botCounts?: DojoMultiHost['botCounts'];
    setBots?: DojoMultiHost['setBots'];
  }
}

/** The game bundle's two-bot half, when it has one (an older bundle doesn't). */
function multiHostOf(host: DojoGameHost | undefined): DojoMultiHost | null {
  const strategies = host?.strategies;
  const botCounts = host?.botCounts;
  const setBots = host?.setBots;
  if (!host || typeof strategies !== 'function' || typeof botCounts !== 'function' || typeof setBots !== 'function')
    return null;
  return {
    strategies: (game) => strategies.call(host, game),
    botCounts: (game) => botCounts.call(host, game),
    setBots: (bots) => setBots.call(host, bots),
  };
}
/** The practice arena's own: its strategies, one or two bots; the mock takes its bots when it's made. */
const MOCK_MULTI: DojoMultiHost = {
  strategies: () => [...MOCK_STRATEGIES],
  botCounts: () => [...MOCK_BOT_COUNTS],
  setBots: () => {},
};
const PILOTS: readonly Pilot[] = ['jev', 'script', 'random', 'human'];
const isPilot = (value: string | null): value is Pilot => PILOTS.some((p) => p === value);

type AnyRun = DojoRun | DojoBattleRun;
const isBattleRun = (run: AnyRun): run is DojoBattleRun => 'mode' in run && run.mode === 'battle';
/** Handlers for the events both kinds of run send the same way. */
interface SharedHandlers {
  pad: (frame: DojoEvents['pad']) => void;
  decisionSent: (event: DojoEvents['decisionSent']) => void;
  decision: (decision: DojoEvents['decision']) => void;
  reflex: (event: DojoEvents['reflex']) => void;
  stats: (stats: DojoEvents['stats']) => void;
}
function onShared(run: AnyRun, on: SharedHandlers): (() => void)[] {
  if (isBattleRun(run))
    return [
      run.on('pad', on.pad),
      run.on('decisionSent', on.decisionSent),
      run.on('decision', on.decision),
      run.on('reflex', on.reflex),
      run.on('stats', on.stats),
    ];
  return [
    run.on('pad', on.pad),
    run.on('decisionSent', on.decisionSent),
    run.on('decision', on.decision),
    run.on('reflex', on.reflex),
    run.on('stats', on.stats),
  ];
}

const store = {
  get: (key: string): string | null => {
    try {
      return window.KNStorage?.get('localStorage', key) ?? null;
    } catch {
      return null;
    }
  },
  set: (key: string, value: string): void => {
    try {
      window.KNStorage?.set('localStorage', key, value);
    } catch {
      // Storage blocked: the runs table lives for this visit only.
    }
  },
};

/** The one line under the controller saying who steers, so "Stick left · Script" under Jev reads as meant. */
function steerNote(pilot: Pilot, battle: boolean): string {
  if (pilot === 'human') return '';
  if (battle) {
    if (pilot === 'jev')
      return 'Steering is code, along the route on the map. Jev picks the move, the target and when to fire.';
    if (pilot === 'random')
      return 'Steering is code, along the route on the map. Coin flips pick the move, the target and when to fire.';
    return 'All code: the rules steer, pick the move and the target, and fire.';
  }
  if (pilot === 'jev') return 'Steering is code. Jev picks the line, pace, drift and item.';
  if (pilot === 'random') return 'Steering is code. Coin flips pick the line, pace, drift and item.';
  return 'All code: the script steers and picks the line, pace, drift and item.';
}

export function mountDojo(): void {
  const params = new URLSearchParams(location.search);
  const bundle = window.KNDojoGame;
  const { game: chosen, practice } = chooseGame(params, store.get(GAME_KEY), !!bundle);
  const battle = chosen.mode === 'battle';
  const laps = Math.min(5, Math.max(1, Number(params.get('laps')) || 3));
  const contest = battle ? 'round' : 'race';

  // ── The line-up (a battle game that can field two bots) ─────────────────
  const multi = battle ? (practice ? MOCK_MULTI : multiHostOf(bundle)) : null;
  const strategies = multi?.strategies(chosen.id) ?? [];
  const counts = multi?.botCounts(chosen.id) ?? [1];
  const multiCapable = !!multi && counts.includes(2);
  const lineupStore = lineupKey(chosen.id);
  let lineup: LineUp = parseLineUp(store.get(lineupStore), strategies, counts);
  // The practice screen's address decides how many (?mock=duel); a game that can't field two gets one.
  lineup = { ...lineup, count: multiCapable ? (counts.includes(1) ? (practiceBots(params) ?? lineup.count) : 2) : 1 };
  const duel = lineup.count >= 2;

  const body = document.body;
  body.dataset.mode = chosen.mode;
  body.dataset.multi = String(multiCapable);
  body.dataset.bots = duel ? '2' : '1';
  const controls = byId('dj-controls', HTMLFormElement);
  const startBtn = byId('dj-start', HTMLButtonElement);
  const stopBtn = byId('dj-stop', HTMLButtonElement);
  const gameEl = byId('dj-game', HTMLDivElement);
  const screen = byId('dj-screen', HTMLDivElement);
  const romBox = byId('dj-rom', HTMLDivElement);
  const romFile = byId('dj-rom-file', HTMLInputElement);
  const finish = byId('dj-finish', HTMLDivElement);
  const humanHint = byId('dj-human-hint', HTMLParagraphElement);
  const stickText = byId('dj-stick', HTMLParagraphElement);
  const steer = byId('dj-steer', HTMLParagraphElement);
  const fed = byId('dj-fed', HTMLPreElement);
  const fedTitle = byId('dj-fed-h', HTMLHeadingElement);
  const fedMeta = byId('dj-fed-meta', HTMLSpanElement);
  const bestLapEl = byId('dj-best-lap', HTMLSpanElement);
  const legend = byId('dj-action-legend', HTMLUListElement);
  const runsBody = byId('dj-runs', HTMLTableSectionElement);
  const battlesBody = byId('dj-battles', HTMLTableSectionElement);
  const tally = byId('dj-tally', HTMLUListElement);
  const runsEmpty = byId('dj-runs-empty', HTMLParagraphElement);
  const practiceTag = byId('dj-practice-tag', HTMLSpanElement);
  const modelEl = byId('dj-model', HTMLElement);
  const pilotNote = byId('dj-pilot-note', HTMLSpanElement);
  const gamesEl = byId('dj-games', HTMLSpanElement);
  const placeLine = byId('dj-place-line', HTMLSpanElement);

  // ── The game's words ───────────────────────────────────────────────────
  setText(byId('dj-tagline', HTMLParagraphElement), chosen.tagline);
  setText(byId('dj-place-k', HTMLSpanElement), chosen.placeLabel);
  setText(byId('dj-track', HTMLElement), practice ? chosen.practicePlace : chosen.place);
  practiceTag.hidden = !practice;
  setText(practiceTag, battle ? 'Practice arena, no ROM' : 'Practice track, no ROM');
  setText(byId('dj-again', HTMLButtonElement), battle ? 'Battle again' : 'Race again');
  if (battle) {
    setText(byId('dj-pilot-script', HTMLSpanElement), pilotName('script', true));
    setText(byId('dj-lane-b', HTMLElement), 'Brake, reverse');
    setText(byId('dj-lane-r', HTMLElement), 'Handbrake');
    setText(byId('dj-lane-z', HTMLElement), 'Fire');
    setText(byId('dj-runs-h', HTMLHeadingElement), 'Battles');
    setText(
      byId('dj-runs-meta', HTMLSpanElement),
      `Every finished round of ${chosen.title} in this browser. Wins marked.`,
    );
    setText(runsEmpty, 'No finished rounds yet. Finish one with each pilot to compare them here.');
    if (duel) {
      setText(byId('dj-runs-h', HTMLHeadingElement), 'Head to head');
      setText(
        byId('dj-runs-meta', HTMLSpanElement),
        `Every finished two-bot round of ${chosen.title} in this browser, added up per line-up.`,
      );
      setText(runsEmpty, 'No two-bot rounds yet. Finish one to start the head-to-head.');
    }
    humanHint.replaceChildren(
      "You're driving the practice kart: ",
      ...['←', '→'].flatMap((k) => [h('kbd', '', k), ' ']),
      'steer, ',
      h('kbd', '', '↑'),
      ' gas, ',
      h('kbd', '', '↓'),
      ' reverse, ',
      h('kbd', '', 'Space'),
      ' fire.',
    );
  }

  // ── The game switch ────────────────────────────────────────────────────
  const paintSwitch = (games: readonly GameInfo[]): void => {
    gamesEl.hidden = games.length < 2;
    placeLine.hidden = games.length >= 2;
    if (games.length < 2) return;
    gamesEl.replaceChildren(
      ...games.map((g) => {
        const button = h('button', 'dj-game-pick');
        button.type = 'button';
        button.setAttribute('aria-pressed', String(g.id === chosen.id));
        button.append(h('b', '', g.title), h('span', '', ` · ${practice ? g.practicePlace : g.place}`));
        button.addEventListener('click', () => {
          if (g.id === chosen.id) return;
          // One emulator per page: a different game is a fresh load.
          if (practice && params.has('mock')) location.search = practiceSearch(g);
          else {
            store.set(GAME_KEY, g.id);
            location.reload();
          }
        });
        return button;
      }),
    );
  };
  paintSwitch(GAMES);

  // ── Colours for the first question's options ───────────────────────────
  const actionColors = new Map<string, string>();
  const actionColor = (action: string): string => actionColors.get(action) ?? '#8b95a5';
  const learnActions = (decision: Decision): void => {
    const first = decision.questions[0];
    if (!first) return;
    let changed = false;
    first.options.forEach((option, i) => {
      if (actionColors.has(option.name)) return;
      actionColors.set(option.name, ACTION_COLORS[i % ACTION_COLORS.length]!);
      changed = true;
    });
    if (!changed) return;
    legend.setAttribute('aria-label', `${first.label} colours`);
    legend.replaceChildren(
      ...[...actionColors].map(([name, color]) => {
        const li = h('li', '', words(name));
        li.style.setProperty('--c', color);
        return li;
      }),
    );
  };

  // ── Views ──────────────────────────────────────────────────────────────
  const raceFields = {
    root: byId('dj-race', HTMLDivElement),
    phase: byId('dj-phase', HTMLSpanElement),
    track: byId('dj-track', HTMLElement),
    position: byId('dj-position', HTMLElement),
    racers: byId('dj-racers', HTMLElement),
    lap: byId('dj-lap', HTMLElement),
    lapTime: byId('dj-lap-time', HTMLSpanElement),
    raceTime: byId('dj-race-time', HTMLSpanElement),
    speed: byId('dj-speed', HTMLElement),
    speedBar: byId('dj-speed-bar', HTMLElement),
    item: byId('dj-item', HTMLSpanElement),
    offRoad: byId('dj-offroad', HTMLSpanElement),
    wrongWay: byId('dj-wrongway', HTMLSpanElement),
  };
  const statFields = {
    rate: byId('dj-s-rate', HTMLElement),
    median: byId('dj-s-median', HTMLElement),
    inFlight: byId('dj-s-inflight', HTMLElement),
    fps: byId('dj-s-fps', HTMLElement),
    reflex: byId('dj-s-reflex', HTMLElement),
    used: byId('dj-s-used', HTMLElement),
    late: byId('dj-s-late', HTMLElement),
    failed: byId('dj-s-failed', HTMLElement),
    tokens: byId('dj-s-tokens', HTMLElement),
    cost: byId('dj-s-cost', HTMLElement),
  };
  // One feed per bot (one with one bot); the detail cards draw the focused one's.
  const feeds: BotFeed[] = duel ? [newFeed(), newFeed()] : [newFeed()];
  let focus = 0;
  let lamps = feeds[0]!.lamps;
  const roll = createInputRoll(byId('dj-roll', HTMLCanvasElement));
  const timeline = createTimeline(byId('dj-timeline', HTMLCanvasElement), feeds[0]!.win, actionColor);
  const decisionView = createDecisionView(
    byId('dj-decision', HTMLElement),
    byId('dj-decision-h', HTMLHeadingElement),
    byId('dj-latency', HTMLSpanElement),
    byId('dj-decision-meta', HTMLParagraphElement),
    byId('dj-questions', HTMLDivElement),
    byId('dj-decision-note', HTMLParagraphElement),
  );
  const stream = createStreamView(byId('dj-stream', HTMLOListElement));
  const battleRoot = byId('dj-battle', HTMLDivElement);
  const strip = createBattleStrip({
    root: battleRoot,
    goal: byId('dj-goal', HTMLParagraphElement),
    clock: byId('dj-round-time', HTMLSpanElement),
    phase: byId('dj-battle-phase', HTMLSpanElement),
    list: byId('dj-fighters', HTMLOListElement),
    arena: byId('dj-arena-name', HTMLElement),
  });
  const hitLog = createHitLog(byId('dj-hits', HTMLOListElement), byId('dj-hits-empty', HTMLParagraphElement));
  const duelHits = createDuelHitLog(byId('dj-hits', HTMLOListElement), byId('dj-hits-empty', HTMLParagraphElement));
  const scoreboard = createScoreboard(
    byId('dj-board', HTMLElement),
    byId('dj-duel-time', HTMLSpanElement),
    byId('dj-duel-phase', HTMLSpanElement),
  );
  const compare = createCompareView(byId('dj-compare', HTMLElement));
  const fpsMemory = createFpsMemoryView(byId('dj-compare', HTMLElement));
  const h2hBody = byId('dj-h2h', HTMLTableSectionElement);
  const focusButtons = [...byId('dj-focus', HTMLDivElement).querySelectorAll<HTMLButtonElement>('button')];
  const detail = byId('dj-detail', HTMLElement);
  if (duel) {
    // Two bots: the detail cards move under the focus switch, below the two of them side by side.
    byId('dj-detail-grid', HTMLDivElement).append(
      ...['.dj-pad-card', '.dj-live', '.dj-pair'].flatMap((sel) => {
        const el = document.querySelector(sel);
        return el ? [el] : [];
      }),
    );
  }
  // The map's canvas only lays out on the battle screen.
  const arenaView = battle
    ? createArenaView(byId('dj-map', HTMLCanvasElement), byId('dj-map-empty', HTMLElement))
    : null;
  let padView: PadView | null = null;
  mountPadView(byId('dj-pad', HTMLDivElement)).then(
    (view) => {
      padView = view;
      padDirty = true;
    },
    () => byId('dj-pad', HTMLDivElement).classList.add('is-failed'),
  );

  // ── State ──────────────────────────────────────────────────────────────
  const savedPilot = store.get(PILOT_KEY);
  let pilot: Pilot = isPilot(savedPilot) ? savedPilot : 'jev';
  let run: AnyRun | null = null;
  let unsubscribe: (() => void)[] = [];
  let rom: Rom | null = null;
  let running = false;
  let started = false;
  /** The race or round is over: nothing is waiting for an answer any more, whatever the last stats said. */
  let over = false;
  let pad: PadFrame | null = null;
  let padDirty = true;
  let wasFading = false;
  let racers = 8;
  let race: RaceStatus | null = null;
  let battleStatus: BattleStatus | null = null;
  let lastBattle: BattleStatus | null = null;
  const hits: Hit[] = [];
  let stats: DojoStats | null = null;
  let shown: Decision | null = null;
  let decisionDirty = false;
  let compareDirty = false;
  const fpsPhases = new Map<number, string>();
  const fpsLiveQuestions = new Map<number, string[]>();
  /** Two bots: who's who, from the line-up until the game says, and their slots. */
  let ids: BotIdentity[] = [];
  let slots: number[] = [0, 1];
  let idsKey = '';
  /** Two bots: hits each landed on the other this round, Bot 1's first. */
  let rivalHits: [number, number] = [0, 0];
  const duelsStore = duelsKey(chosen.id);
  let duels: DuelRecord[] = parseDuels(store.get(duelsStore));
  const arrivals: Decision[] = [];
  let lapTimes: number[] = [];
  let runs: RunRecord[] = parseRuns(store.get(RUNS_KEY));
  const battlesStore = battlesKey(chosen.id);
  let battles: BattleRecord[] = parseBattles(store.get(battlesStore));
  let lastStick = '';
  /** Why Jev can't drive here (sign-in, switched off), or null. The practice screen's Jev is always there. */
  let jevOff: string | null = null;

  for (const input of controls.querySelectorAll<HTMLInputElement>('input[name="pilot"]')) {
    input.checked = input.value === pilot;
  }

  const emptyDecision = (): void => {
    if (duel) {
      compare.empty(
        running
          ? `Waiting for the ${contest} to start. Both bots are asked 2–3 times a second once it does.`
          : "Press Start. Both bots' answers to the same questions show here, side by side.",
      );
      return;
    }
    if (pilot === 'human')
      decisionView.empty(
        'Nobody is asked',
        "You're driving, so nothing goes to Jev. Pick Jev above to watch it think.",
      );
    else if (pilot === 'script')
      decisionView.empty(
        battle ? "The rules' choice" : "Script's choice",
        battle
          ? 'Plain rules decide on their own: red, red, chase, shoot. Their choices show here.'
          : 'The script decides on its own with plain code. Its choices show here.',
      );
    else if (pilot === 'random')
      decisionView.empty('Random pick', 'Coin flips, the baseline to beat. Its picks show here.');
    else
      decisionView.empty(
        "Jev's answer",
        running
          ? `Waiting for the ${contest} to start. Jev is asked about ${battle ? '2–3' : '8'} times a second once it does.`
          : `Press Start. Once the ${contest} is on, Jev is asked about ${battle ? '2–3' : '8'} times a second.`,
      );
  };

  const setRunning = (on: boolean): void => {
    running = on;
    body.dataset.run = on ? 'running' : 'idle';
    stopBtn.disabled = !on;
    setText(startBtn, started ? 'Restart' : 'Start');
  };

  // ── Who may drive ──────────────────────────────────────────────────────
  const pilotOff = (p: Pilot): string | null => {
    if (practice) return null;
    if (p === 'jev') return jevOff;
    return null;
  };
  const paintPilots = (): void => {
    const reasons: string[] = [];
    for (const input of controls.querySelectorAll<HTMLInputElement>('input[name="pilot"]')) {
      if (!isPilot(input.value)) continue;
      const reason = pilotOff(input.value);
      input.disabled = !!reason;
      const label = input.closest('label');
      if (label) label.title = reason ?? '';
      if (reason) reasons.push(reason);
    }
    setText(pilotNote, reasons.join(' '));
    pilotNote.hidden = !reasons.length;
    // The chosen pilot can't drive: hand the wheel to the script (the saved choice stays).
    if (pilotOff(pilot)) {
      pilot = 'script';
      for (const input of controls.querySelectorAll<HTMLInputElement>('input[name="pilot"]'))
        input.checked = input.value === pilot;
      if (!duel) run?.setPilot(pilot);
      showPilot();
    }
    idsFromLineup();
    paintLineup();
  };
  const jevReason = (status: number): string =>
    status === 401 || status === 403
      ? 'Sign in as the admin to let Jev drive.'
      : status === 503
        ? "Jev isn't switched on here."
        : "Jev can't be reached right now.";
  const checkJev = async (): Promise<void> => {
    try {
      const res = await fetch('/api/dojo/decide', { headers: await authHeaders(), cache: 'no-store' });
      const answer: unknown = await res.json().catch(() => null);
      jevOff = res.ok ? null : jevReason(res.status);
      const resolved =
        res.ok && answer && typeof answer === 'object' && 'model' in answer && typeof answer.model === 'string'
          ? answer.model
          : '';
      setText(modelEl, resolved || 'Jev');
    } catch {
      jevOff = jevReason(0);
    }
    paintPilots();
  };

  const showPilot = (): void => {
    humanHint.hidden = !(practice && pilot === 'human');
    body.dataset.pilot = pilot;
    const note = steerNote(duel ? effectiveBots()[focus]!.pilot : pilot, battle);
    setText(steer, note);
    steer.hidden = !note;
    battleRoot.style.setProperty('--pilot', SOURCE_COLORS[pilot]);
    arenaView?.setPilotColor(SOURCE_COLORS[pilot]);
    if (duel) return;
    if (!shown || shown.pilot !== pilot) {
      shown = null;
      emptyDecision();
    }
  };

  const resetViews = (): void => {
    for (const f of feeds) {
      f.lamps.clear();
      f.win.clear();
      f.pad = null;
      f.pads = [];
      f.recent = [];
      f.shown = null;
      f.stats = null;
    }
    duelHits.clear();
    rivalHits = [0, 0];
    compareDirty = false;
    roll.clear();
    stream.clear();
    hitLog.clear();
    arrivals.length = 0;
    hits.length = 0;
    shown = null;
    over = false;
    lapTimes = [];
    // A neutral frame: the stick centres and the timeline repaints empty before the new run's first frame.
    pad = { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
    padDirty = true;
    stats = {
      decisionsPerSecond: 0,
      medianLatencyMs: 0,
      inFlight: 0,
      gameFps: 0,
      applied: 0,
      stale: 0,
      failed: 0,
      reflexShare: 0,
      inputTokens: 0,
      estCostUsd: 0,
    };
    finish.hidden = true;
    delete finish.dataset.duel;
    byId('dj-finish-bots', HTMLOListElement).hidden = true;
    byId('dj-finish-duel', HTMLParagraphElement).hidden = true;
    setText(bestLapEl, '–');
    setText(fed, 'Nothing sent yet.');
    setText(fedMeta, '');
    emptyDecision();
  };

  // ── The finish card ────────────────────────────────────────────────────
  const finishLines = (lines: readonly [string, string, boolean][]): void =>
    byId('dj-finish-laps', HTMLOListElement).replaceChildren(
      ...lines.map(([k, v, best]) => {
        const li = h('li', best ? 'is-best' : '');
        li.append(h('span', '', k), h('span', 'num', v));
        return li;
      }),
    );
  const showFinish = (kicker: string, place: number, of: number, time: number): void => {
    setText(byId('dj-finish-pilot', HTMLParagraphElement), kicker);
    setText(byId('dj-finish-place', HTMLSpanElement), ordinal(place));
    setText(byId('dj-finish-of', HTMLElement), `of ${of}`);
    setText(byId('dj-finish-time', HTMLParagraphElement), raceTime(time));
    body.dataset.finishPlace = String(place);
    finish.hidden = false;
  };
  const showRaceFinish = (record: RunRecord): void => {
    const best = Math.min(...record.lapTimesMs);
    finishLines(record.lapTimesMs.map((ms, i) => [`Lap ${i + 1}`, raceTime(ms), ms === best]));
    showFinish(`${pilotName(record.pilot, false)} finished`, record.position, record.racers, record.raceTimeMs);
  };
  const showBattleFinish = (record: BattleRecord): void => {
    finishLines([
      ['Health left', `${record.healthLeft} of ${record.maxHealth}`, false],
      ['Hits landed', String(record.hitsLanded), false],
      ['Hits taken', String(record.hitsTaken), false],
      ['Shots fired', String(record.shotsFired), false],
    ]);
    const who = pilotName(record.pilot, true);
    showFinish(
      record.place === 1 ? `${who} won the round` : `${who} is out`,
      record.place,
      record.fighters,
      record.roundTimeMs,
    );
  };

  const showDuelFinish = (result: MultiBattleFinished, record: DuelRecord | null): void => {
    const bots = result.bots ?? [];
    const named = bots.map((b, i) => ({ id: ids[i], result: b }));
    setText(byId('dj-finish-pilot', HTMLParagraphElement), 'Round over');
    const line = duelResult(named.map(({ id, result: r }) => ({ short: id?.short ?? r.label, place: r.place })));
    const duelLine = byId('dj-finish-duel', HTMLParagraphElement);
    setText(duelLine, line);
    duelLine.hidden = !line;
    setText(byId('dj-finish-time', HTMLParagraphElement), raceTime(result.roundTimeMs));
    const list = byId('dj-finish-bots', HTMLOListElement);
    list.hidden = false;
    list.replaceChildren(
      ...named.map(({ id, result: r }, i) => {
        const li = h('li');
        li.style.setProperty('--bot', id?.color ?? '#ffffff');
        const rival = named[1 - i]?.id?.short ?? 'the other bot';
        const onRival = record?.sides[i]?.hitsOnRival ?? 0;
        li.append(
          h('span', 'dj-fb-place', ordinal(r.place)),
          h('b', '', id?.full ?? r.label),
          h(
            'span',
            'dj-fb-line',
            `${r.healthLeft} health left · hit ${rival} ${onRival} time${onRival === 1 ? '' : 's'} · ${r.hitsLanded} hits in all`,
          ),
        );
        return li;
      }),
    );
    finish.dataset.duel = 'true';
    body.dataset.finishPlace = String(bots[0]?.place ?? 0);
    finish.hidden = false;
  };

  const finished = (): void => {
    over = true;
    running = false;
    stopBtn.disabled = true;
    body.dataset.run = 'finished';
  };

  // ── Two bots: who's who and which one is in detail ─────────────────────
  /** The line-up as it will play: a Jev bot drives on the rules while Jev can't be reached. */
  const effectiveBots = (): LineUp['bots'] => {
    const plays = (b: BotSetup): BotSetup =>
      b.pilot === 'jev' && pilotOff('jev') ? botSetup('script', chosen.id === 'goldeneye-007' ? null : b.strategy) : b;
    return [plays(lineup.bots[0]), plays(lineup.bots[1])];
  };
  const lineupSummary = byId('dj-lineup-sum', HTMLSpanElement);
  const splitTags = [0, 1].map((i) => byId(`dj-split-${i}`, HTMLSpanElement));
  const applyIds = (next: BotIdentity[]): void => {
    const key = next.map((x) => `${x.slot}:${x.full}:${x.short}`).join('|');
    if (key === idsKey) return;
    idsKey = key;
    ids = next;
    slots = next.map((x) => x.slot);
    strip.setDuel(next);
    arenaView?.setDuel(next);
    scoreboard.setBots(next);
    compare.setBots(next);
    next.forEach((id, i) => {
      const button = focusButtons[i];
      if (button) {
        setText(button.querySelector('span')!, id.full);
        button.style.setProperty('--bot', id.color);
      }
      const tag = splitTags[i];
      if (tag) {
        setText(tag, id.full);
        tag.style.setProperty('--bot', id.color);
      }
    });
    detail.style.setProperty('--bot', next[focus]?.color ?? '#ffffff');
    compareDirty = true;
  };
  /** Before the game says, the line-up names the bots. */
  const idsFromLineup = (): void => {
    if (!duel) return;
    applyIds(identities(effectiveBots().map((b, slot) => ({ slot, label: setupLabel(b, strategies) }))));
  };
  /** The game's own labels and slots, once a status carries them. */
  const learnBots = (status: MultiBattleStatus): void =>
    applyIds(identities((status.bots ?? []).slice(0, 2).map((b) => ({ slot: b.slot, label: b.label }))));
  const paintLineup = (): void => {
    if (!multiCapable) return;
    if (duel) {
      const [a, b] = effectiveBots().map((x) => setupLabel(x, strategies));
      lineupSummary.replaceChildren(h('i', 'dj-lu-dot'), a ?? '', h('small', '', ' vs '), h('i', 'dj-lu-dot'), b ?? '');
      return;
    }
    const strategy = strategies.find((x) => x.id === lineup.bots[0].strategy);
    setText(lineupSummary, `One bot vs 3 CPUs${pilot === 'jev' && strategy ? ` · ${strategy.label}` : ''}`);
  };

  const setFocus = (index: number): void => {
    if (!duel || index === focus || !feeds[index]) return;
    focus = index;
    const f = feeds[index]!;
    lamps = f.lamps;
    timeline.setWindow(f.win);
    roll.clear();
    for (const frame of f.pads) roll.push(frame);
    stream.clear();
    for (const d of f.recent) stream.add(d, actionColor(d.questions[0]?.picked ?? ''), false);
    arrivals.length = 0;
    pad = f.pad ?? { frame: 0, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
    padDirty = true;
    shown = f.shown;
    if (shown) paintFed(shown);
    else {
      setText(fed, 'Nothing sent yet.');
      setText(fedMeta, '');
    }
    stats = f.stats ?? stats;
    focusButtons.forEach((button, i) => {
      button.setAttribute('aria-pressed', String(i === index));
    });
    detail.style.setProperty('--bot', ids[index]?.color ?? '#ffffff');
    detail.dataset.focus = String(index);
    showPilot();
  };
  for (const button of focusButtons) button.addEventListener('click', () => setFocus(Number(button.dataset.focus)));
  addEventListener('keydown', (event) => {
    if (!duel || (event.key !== '1' && event.key !== '2')) return;
    if (event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable]')) return;
    setFocus(Number(event.key) - 1);
  });

  // ── The line-up dialog ─────────────────────────────────────────────────
  const lineupDialog = createLineupDialog(
    byId('dj-lineup', HTMLDialogElement),
    strategies,
    counts,
    (next) => {
      store.set(lineupStore, JSON.stringify(next));
      // One emulator per page: a new line-up is a fresh load (the practice screen's address says how many).
      if (practice && params.has('mock')) location.search = practiceSearch(chosen, next.count);
      else location.reload();
    },
    chosen.id === 'goldeneye-007',
  );
  byId('dj-lineup-btn', HTMLButtonElement).addEventListener('click', () =>
    lineupDialog.open(lineup, pilot, practice ? null : jevOff),
  );

  // ── Subscribing ────────────────────────────────────────────────────────
  const subscribe = (next: AnyRun): void => {
    for (const off of unsubscribe) off();
    // Which bot's feed an event goes to: by its slot with two bots, else the one.
    const feedOf = (slot: number | undefined): BotFeed | undefined => feeds[duel ? routeSlot(slot, slots) : 0];
    unsubscribe = onShared(next, {
      pad: (frame: FromBot<PadFrame>) => {
        const f = feedOf(frame.slot);
        if (!f) return;
        f.pad = frame;
        f.lamps.feed(frame.held, performance.now());
        f.pads.push(frame);
        if (f.pads.length > ROLL_FRAMES) f.pads.shift();
        if (f !== feeds[focus]) return;
        pad = frame;
        padDirty = true;
        roll.push(frame);
      },
      decisionSent: (event: FromBot<DojoEvents['decisionSent']>) => feedOf(event.slot)?.win.sent(event),
      decision: (decision: FromBot<Decision>) => {
        const refused = decision.pilot === 'jev' && /HTTP (401|403|503)\b/.exec(decision.summary);
        if (refused && !practice) {
          jevOff = jevReason(Number(refused[1]));
          paintPilots();
        }
        const f = feedOf(decision.slot);
        if (!f) return;
        learnActions(decision);
        f.win.answered(decision);
        f.recent.push(decision);
        if (f.recent.length > STREAM_ROWS) f.recent.shift();
        if (decision.status === 'applied') {
          f.shown = decision;
          compareDirty = true;
        }
        if (f !== feeds[focus]) return;
        arrivals.push(decision);
        if (decision.status === 'applied') {
          shown = decision;
          decisionDirty = true;
        }
      },
      reflex: (event: FromBot<DojoEvents['reflex']>) => feedOf(event.slot)?.win.reflex(event),
      // Once it's over, the finish's own numbers stand: later stats only count down an idle game.
      stats: (s: FromBot<DojoStats>) => {
        const f = feedOf(s.slot);
        if (over || !f) return;
        f.stats = s;
        if (f === feeds[focus]) stats = s;
      },
    });
    fpsMemory.clear();
    fpsPhases.clear();
    fpsLiveQuestions.clear();
    if (isFpsObservable(next))
      unsubscribe.push(
        next.on('fps', (status) => {
          fpsMemory.paint(status);
          for (const plan of status.plans) {
            if (plan.phase) fpsPhases.set(plan.slot, plan.phase);
            if (plan.liveQuestions) fpsLiveQuestions.set(plan.slot, plan.liveQuestions);
          }
          compareDirty = true;
        }),
      );
    if (isBattleRun(next)) {
      unsubscribe.push(
        next.on('arena', (arena) => arenaView?.setArena(arena)),
        next.on('battle', (status: MultiBattleStatus) => {
          if (duel && status.bots?.length) learnBots(status);
          battleStatus = status;
          lastBattle = status;
          arenaView?.push(status, performance.now());
        }),
        next.on('hit', (hit) => {
          hits.push(hit);
          if (!duel || hit.by === null || hit.by === hit.on) return;
          const by = slots.indexOf(hit.by);
          if ((by === 0 || by === 1) && slots[1 - by] === hit.on) rivalHits[by]++;
        }),
        next.on('battleFinished', (result: MultiBattleFinished) => {
          if (duel && result.bots && result.bots.length >= 2) {
            const bot = lastBattle?.fighters.find((x) => x.slot === result.bots![0]!.slot);
            const record = recordDuel(
              result.bots,
              rivalHits,
              {
                arena: result.arena,
                fighters: lastBattle?.fighters.length ?? 4,
                roundTimeMs: result.roundTimeMs,
                maxHealth: bot?.maxHealth ?? 8,
                practice,
              },
              Date.now(),
            );
            if (record) {
              duels = addDuel(duels, record);
              store.set(duelsStore, JSON.stringify(duels));
              paintHeadToHead(h2hBody, runsEmpty, headToHead(duels, practice));
            }
            result.bots.forEach((r, i) => {
              const f = feeds[i];
              if (f) f.stats = r.stats;
            });
            stats = feeds[focus]?.stats ?? result.stats;
            finished();
            showDuelFinish(result, record);
            return;
          }
          const bot = lastBattle?.fighters.find((f) => f.role === 'bot');
          const record = recordBattle(
            result,
            lastBattle?.fighters.length ?? 4,
            bot?.maxHealth ?? 8,
            Date.now(),
            practice,
          );
          battles = addBattle(battles, record);
          store.set(battlesStore, JSON.stringify(battles));
          paintBattles(battlesBody, runsEmpty, tally, battles, practice);
          stats = result.stats;
          finished();
          showBattleFinish(record);
        }),
      );
    } else {
      unsubscribe.push(
        next.on('race', (status) => {
          race = status;
          racers = status.racers;
        }),
        next.on('lap', (lap) => {
          lapTimes.push(lap.timeMs);
          setText(bestLapEl, raceTime(Math.min(...lapTimes)));
        }),
        next.on('finished', (result) => {
          const record = recordRun(result, racers, Date.now(), practice);
          runs = addRun(runs, record);
          store.set(RUNS_KEY, JSON.stringify(runs));
          paintRuns(runsBody, runsEmpty, runs);
          stats = result.stats;
          finished();
          showRaceFinish(record);
        }),
      );
    }
  };

  // ── ROM (the real game only) ───────────────────────────────────────────
  const romTitle = byId('dj-rom-title', HTMLParagraphElement);
  const romSay = byId('dj-rom-say', HTMLParagraphElement);
  const romChoose = byId('dj-rom-choose', HTMLSpanElement);
  const dropSay = 'A .z64, .n64 or .v64 file. It stays on this computer.';
  const showRom = (problem = ''): void => {
    romBox.hidden = practice || !!run;
    paintPilots();
    if (problem) {
      romBox.dataset.state = 'problem';
      setText(romTitle, problem);
      setText(romSay, `A .z64, .n64 or .v64 file of ${chosen.title}. It stays on this computer.`);
      setText(romChoose, 'Choose file');
    } else if (rom) {
      const right = rom.game?.id === chosen.id;
      romBox.dataset.state = right ? 'ready' : 'problem';
      setText(romTitle, right ? `${chosen.title} is ready` : `This ROM is ${rom.title ?? `not ${chosen.title}`}`);
      setText(
        romSay,
        right ? `${rom.name}. Press Start.` : `The bot only knows ${chosen.title} here. You can still try it.`,
      );
      setText(romChoose, 'Use a different file');
    } else {
      romBox.dataset.state = 'empty';
      setText(romTitle, `Drop your ${chosen.title} ROM here`);
      setText(romSay, dropSay);
      setText(romChoose, 'Choose file');
    }
  };
  const takeFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    const read = await readRomFile(file);
    if (typeof read === 'string') return showRom(read);
    await saveRom(read, chosen.id);
    // Another game the dojo knows: its own screen, on a fresh load (saved above, so it's there).
    if (read.game && read.game.id !== chosen.id) {
      store.set(GAME_KEY, read.game.id);
      romBox.dataset.state = 'loading';
      setText(romTitle, `That's ${read.game.title}`);
      setText(romSay, 'Switching to its screen.');
      location.reload();
      return;
    }
    rom = read;
    showRom();
  };
  romFile.addEventListener('change', () => void takeFile(romFile.files?.[0]));
  screen.addEventListener('dragover', (event) => {
    if (practice || run) return;
    event.preventDefault();
    romBox.classList.add('is-over');
  });
  screen.addEventListener('dragleave', () => romBox.classList.remove('is-over'));
  screen.addEventListener('drop', (event) => {
    if (practice || run) return;
    event.preventDefault();
    romBox.classList.remove('is-over');
    void takeFile(event.dataTransfer?.files[0]);
  });
  // Only the ROM picked on this computer, or its browser-local cached copy.
  const loadRom = async (): Promise<void> => {
    const cached = await loadCachedRom(chosen.id);
    if (cached && !rom) rom = cached;
    showRom();
  };
  showRom();
  if (!practice) void loadRom();

  // ── Controls ───────────────────────────────────────────────────────────
  const practiceRun = (): AnyRun =>
    battle
      ? createMockBattle(gameEl, multiCapable ? { bots: botSetups(lineup, pilot) } : {})
      : createMockRun(gameEl, { laps });

  const create = async (): Promise<AnyRun | null> => {
    if (practice) return practiceRun();
    if (!bundle) return null;
    if (!rom) {
      showRom('Drop the ROM first');
      return null;
    }
    romBox.hidden = true;
    gameEl.replaceChildren();
    // A game that fields two bots is told the line-up before it starts.
    if (multi && multiCapable) multi.setBots(botSetups({ ...lineup, bots: effectiveBots() }, pilot));
    // The game keeps its own copy of the bytes.
    const bytes = rom.bytes.slice();
    const made: AnyRun = await bundle.create(gameEl, bytes.buffer);
    if (isBattleRun(made) !== battle) {
      made.stop();
      throw new Error(
        `This ROM plays a ${isBattleRun(made) ? 'battle' : 'race'}, not ${chosen.title}'s. Reload and drop it again.`,
      );
    }
    return made;
  };

  const start = async (): Promise<void> => {
    startBtn.disabled = true;
    try {
      if (!run) {
        run = await create();
        if (!run) return;
        subscribe(run);
      }
      resetViews();
      // Two bots keep the line-up they were made with; one bot follows "Who drives".
      if (!duel) run.setPilot(pilot);
      started = true;
      setRunning(true);
      await run.start();
    } catch (error) {
      setRunning(false);
      decisionView.empty("Couldn't start", error instanceof Error ? error.message : String(error));
    } finally {
      startBtn.disabled = false;
    }
  };

  controls.addEventListener('submit', (event) => {
    event.preventDefault();
    void start();
  });
  byId('dj-again', HTMLButtonElement).addEventListener('click', () => void start());
  stopBtn.addEventListener('click', () => {
    run?.stop();
    setRunning(false);
    // Nothing is pressed once the run stops: let go of every lamp and centre the stick.
    lamps.clear();
    if (pad) pad = { ...pad, held: {}, stickX: 0, stickY: 0 };
    padDirty = true;
  });
  controls.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.name !== 'pilot' || !isPilot(target.value)) return;
    if (pilotOff(target.value)) {
      paintPilots();
      for (const input of controls.querySelectorAll<HTMLInputElement>('input[name="pilot"]'))
        input.checked = input.value === pilot;
      return;
    }
    pilot = target.value;
    store.set(PILOT_KEY, pilot);
    run?.setPilot(pilot);
    showPilot();
    paintLineup();
  });
  byId('dj-runs-clear', HTMLButtonElement).addEventListener('click', () => {
    if (duel) {
      duels = [];
      store.set(duelsStore, '[]');
      paintHeadToHead(h2hBody, runsEmpty, []);
      return;
    }
    if (battle) {
      battles = [];
      store.set(battlesStore, '[]');
      paintBattles(battlesBody, runsEmpty, tally, battles, practice);
      return;
    }
    runs = [];
    store.set(RUNS_KEY, '[]');
    paintRuns(runsBody, runsEmpty, runs);
  });

  // ── Paint ──────────────────────────────────────────────────────────────
  const paintStick = (frame: PadFrame): void => {
    const x = frame.stickX;
    const text =
      Math.abs(x) < 0.05
        ? `Stick centred · ${SOURCE_NAMES[frame.stickSource]}`
        : `Stick ${x < 0 ? 'left' : 'right'} ${Math.round(Math.abs(x) * 100)}% · ${SOURCE_NAMES[frame.stickSource]}`;
    if (text !== lastStick) {
      stickText.textContent = text;
      stickText.dataset.source = frame.stickSource;
      lastStick = text;
    }
  };

  const paintFed = (decision: Decision): void => {
    setText(fedTitle, decision.pilot === 'jev' ? 'Sent to Jev' : 'What the pilot saw');
    setText(
      fedMeta,
      decision.pilot === 'jev' ? `#${decision.seq} · ${decision.inputTokens} tokens` : `#${decision.seq} · not sent`,
    );
    setText(fed, JSON.stringify(decision.state, null, 2));
  };

  const loop = (now: number): void => {
    requestAnimationFrame(loop);
    const fading = lamps.fading(now);
    // One more paint after the last fade, so the final glow goes out.
    if (padView && (padDirty || fading || wasFading)) {
      padView.paint(pad, lamps, now);
      if (pad) paintStick(pad);
    }
    wasFading = fading;
    padDirty = false;
    roll.paint();
    for (const f of feeds) if (f.pad) f.win.advance(f.pad.frame);
    if (pad) timeline.paint(pad.frame);
    const motion = !reducedMotion();
    while (arrivals.length) {
      const decision = arrivals.shift()!;
      stream.add(decision, actionColor(decision.questions[0]?.picked ?? ''), motion && arrivals.length === 0);
    }
    if (decisionDirty && shown) {
      if (!duel) decisionView.show(shown, actionColor);
      paintFed(shown);
      decisionDirty = false;
    }
    if (duel && compareDirty) {
      const name = (slot: number | undefined): string | null =>
        lastBattle?.fighters.find((x) => x.slot === slot)?.name ?? null;
      const [a, b] = feeds;
      const live = (feed: BotFeed | undefined, slot: number | undefined) => {
        if (!feed?.shown) return null;
        const phase = slot === undefined ? undefined : fpsPhases.get(slot);
        const active = slot === undefined ? undefined : fpsLiveQuestions.get(slot);
        return !phase || feed.shown.state.phase === phase
          ? feed.shown.questions.filter((q) => !active || active.includes(q.id))
          : null;
      };
      const left = live(a, slots[0]),
        right = live(b, slots[1]);
      if (fpsPhases.size && !left?.length && !right?.length)
        compare.empty('Code is driving the current phase; no route judgment needed.');
      else
        compare.paint(compareAnswers(left, right, [name(slots[1]), name(slots[0])]), [
          a?.shown?.latencyMs ?? null,
          b?.shown?.latencyMs ?? null,
        ]);
      compareDirty = false;
    }
    if (race) {
      paintRace(raceFields, race);
      race = null;
    }
    if (battleStatus) {
      if (duel) scoreboard.paint(battleStatus);
      strip.paint(battleStatus);
      setText(raceFields.track, battleStatus.arena);
      battleStatus = null;
    }
    while (hits.length) {
      const hit = hits.shift()!;
      if (duel) duelHits.add(hit, lastBattle, ids, motion && hits.length === 0);
      else hitLog.add(hit, lastBattle, motion && hits.length === 0);
    }
    arenaView?.paint(now);
    if (stats) {
      // Once it's over, an answer still on its way is no longer waited for.
      paintStats(statFields, over ? { ...stats, inFlight: 0 } : stats);
      stats = null;
    }
  };

  setRunning(false);
  idsFromLineup();
  paintLineup();
  showPilot();
  if (duel) paintHeadToHead(h2hBody, runsEmpty, headToHead(duels, practice));
  else if (battle) paintBattles(battlesBody, runsEmpty, tally, battles, practice);
  else paintRuns(runsBody, runsEmpty, runs);
  if (!practice && bundle) {
    bundle.authorize(authHeaders);
    void checkJev();
  }
  requestAnimationFrame(loop);
  // The practice screen draws its still before Start, so the screen isn't empty.
  if (practice) {
    run = practiceRun();
    subscribe(run);
    setRunning(false);
  }
}
