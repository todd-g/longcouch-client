import type { Decision, DojoStats, Pilot, QuestionResult, RaceStatus } from '../types.ts';
import { h, setText } from './dom.ts';
import { count, dollars, itemName, ordinal, percent, raceTime, words } from './format.ts';
import { type RunRecord, bestLap, fastestByTrack } from './runs.ts';
import { PILOT_NAMES, SOURCE_COLORS } from './sources.ts';

// ── Jev's answer ──────────────────────────────────────────────────────────

interface OptionRow {
  row: HTMLLIElement;
  fill: HTMLElement;
  pct: HTMLElement;
  value: number;
}

interface QuestionBlock {
  key: string;
  root: HTMLElement;
  pick: HTMLElement;
  rows: Map<string, OptionRow>;
}

const optionKey = (q: QuestionResult): string => `${q.id}|${q.type}|${q.options.map((o) => o.name).join('|')}`;

export interface DecisionView {
  show(decision: Decision, actionColor: (action: string) => string): void;
  empty(title: string, say: string): void;
}

export function createDecisionView(
  card: HTMLElement,
  title: HTMLElement,
  latency: HTMLElement,
  meta: HTMLElement,
  list: HTMLElement,
  note: HTMLElement,
): DecisionView {
  const blocks = new Map<string, QuestionBlock>();

  const build = (q: QuestionResult, first: boolean, actionColor: (a: string) => string): QuestionBlock => {
    const root = h('section', 'dj-q');
    root.title = q.instructions;
    const head = h('header', 'dj-q-head');
    const label = h('h3', 'dj-q-label', q.label);
    const pick = h('span', 'dj-q-pick');
    head.append(label, pick);
    const ol = h('ol', 'dj-opts');
    const rows = new Map<string, OptionRow>();
    for (const option of q.options) {
      const row = h('li', 'dj-opt');
      row.title = option.description;
      const name = h('span', 'dj-opt-name', words(option.name));
      if (first) name.style.setProperty('--action', actionColor(option.name));
      if (first) name.classList.add('dj-swatch');
      const bar = h('span', 'dj-bar');
      const fill = h('i');
      bar.append(fill);
      const pct = h('span', 'dj-pct');
      row.append(name, bar, pct);
      ol.append(row);
      rows.set(option.name, { row, fill, pct, value: -1 });
    }
    root.append(head, ol);
    return { key: optionKey(q), root, pick, rows };
  };

  return {
    show(decision, actionColor) {
      card.dataset.state = 'live';
      note.hidden = true;
      list.hidden = false;
      card.style.setProperty('--pilot', SOURCE_COLORS[decision.pilot]);
      setText(
        title,
        decision.pilot === 'jev' ? "Jev's answer" : decision.pilot === 'random' ? 'Random pick' : "Script's choice",
      );
      setText(latency, decision.latencyMs < 1 ? '<1 ms' : `${Math.round(decision.latencyMs)} ms`);
      const late = decision.frameAnswered - decision.frameSent;
      setText(
        meta,
        `#${decision.seq} · asked on frame ${decision.frameSent}, in use from frame ${decision.frameAnswered}` +
          (late > 0 ? ` (${late} frame${late === 1 ? '' : 's'} later)` : ''),
      );
      const seen = new Set<string>();
      decision.questions.forEach((q, index) => {
        seen.add(q.id);
        let block = blocks.get(q.id);
        if (!block || block.key !== optionKey(q)) {
          const fresh = build(q, index === 0, actionColor);
          if (block) block.root.replaceWith(fresh.root);
          else list.append(fresh.root);
          block = fresh;
          blocks.set(q.id, block);
        }
        setText(block.pick, words(q.picked));
        for (const option of q.options) {
          const row = block.rows.get(option.name);
          if (!row) continue;
          const value = Math.round(option.probability * 1000) / 1000;
          if (value !== row.value) {
            row.fill.style.transform = `scaleX(${value})`;
            setText(row.pct, percent(value));
            row.value = value;
          }
          row.row.classList.toggle('is-picked', option.name === q.picked);
        }
      });
      for (const [id, block] of blocks) {
        if (seen.has(id)) continue;
        block.root.remove();
        blocks.delete(id);
      }
    },
    empty(heading, say) {
      card.dataset.state = 'empty';
      setText(title, heading);
      setText(latency, '');
      setText(meta, '');
      setText(note, say);
      note.hidden = false;
      list.hidden = true;
    },
  };
}

// ── The stream: one line per answer ───────────────────────────────────────

export const STREAM_ROWS = 5;

interface StreamRow {
  li: HTMLLIElement;
  seq: HTMLElement;
  summary: HTMLElement;
  ms: HTMLElement;
  status: HTMLElement;
}

export interface StreamView {
  add(decision: Decision, color: string, animate: boolean): void;
  clear(): void;
}

export function createStreamView(list: HTMLOListElement): StreamView {
  const rows: StreamRow[] = [];
  for (let i = 0; i < STREAM_ROWS; i++) {
    const li = h('li', 'dj-line');
    li.hidden = true;
    const seq = h('span', 'dj-line-seq');
    const summary = h('span', 'dj-line-sum');
    const ms = h('span', 'dj-line-ms');
    const status = h('span', 'dj-line-status');
    li.append(seq, summary, ms, status);
    list.append(li);
    rows.push({ li, seq, summary, ms, status });
  }
  return {
    add(decision, color, animate) {
      const row = rows.pop();
      if (!row) return;
      rows.unshift(row);
      list.prepend(row.li);
      row.li.hidden = false;
      row.li.dataset.status = decision.status;
      row.li.style.setProperty('--action', color);
      setText(row.seq, `#${decision.seq}`);
      setText(row.summary, decision.summary);
      setText(row.ms, decision.latencyMs < 1 ? '<1 ms' : `${Math.round(decision.latencyMs)} ms`);
      setText(
        row.status,
        decision.status === 'stale' ? 'late, not used' : decision.status === 'failed' ? 'no answer' : 'used',
      );
      if (animate)
        row.li.animate([{ backgroundColor: 'rgba(232,236,241,0.1)' }, { backgroundColor: 'transparent' }], 500);
    },
    clear() {
      for (const row of rows) row.li.hidden = true;
    },
  };
}

// ── Race status ───────────────────────────────────────────────────────────

export interface RaceFields {
  root: HTMLElement;
  phase: HTMLElement;
  track: HTMLElement;
  position: HTMLElement;
  racers: HTMLElement;
  lap: HTMLElement;
  lapTime: HTMLElement;
  raceTime: HTMLElement;
  speed: HTMLElement;
  speedBar: HTMLElement;
  item: HTMLElement;
  offRoad: HTMLElement;
  wrongWay: HTMLElement;
}

const PHASES: Record<RaceStatus['phase'], string> = {
  booting: 'Starting the game',
  menus: 'In the menus',
  countdown: 'Countdown',
  racing: 'Racing',
  finished: 'Finished',
};

export function paintRace(f: RaceFields, race: RaceStatus): void {
  f.root.dataset.phase = race.phase;
  f.root.dataset.position = String(race.position);
  setText(f.phase, PHASES[race.phase]);
  setText(f.track, race.track);
  setText(f.position, race.phase === 'racing' || race.phase === 'finished' ? ordinal(race.position) : '–');
  setText(f.racers, `of ${race.racers}`);
  setText(f.lap, `${race.lap}/${race.totalLaps}`);
  setText(f.lapTime, raceTime(race.lapTimeMs));
  setText(f.raceTime, raceTime(race.raceTimeMs));
  setText(f.speed, String(Math.round(race.speedKmh)));
  f.speedBar.style.transform = `scaleX(${Math.min(1, race.speedKmh / 80).toFixed(3)})`;
  setText(f.item, itemName(race.item));
  // Coasting past the line isn't driving: the flags are for the race itself.
  f.offRoad.classList.toggle('is-on', race.offRoad && race.phase === 'racing');
  f.wrongWay.classList.toggle('is-on', race.wrongWay && race.phase === 'racing');
}

// ── Stats ─────────────────────────────────────────────────────────────────

export interface StatFields {
  rate: HTMLElement;
  median: HTMLElement;
  inFlight: HTMLElement;
  fps: HTMLElement;
  reflex: HTMLElement;
  used: HTMLElement;
  late: HTMLElement;
  failed: HTMLElement;
  tokens: HTMLElement;
  cost: HTMLElement;
}

export function paintStats(f: StatFields, stats: DojoStats): void {
  setText(f.rate, stats.decisionsPerSecond.toFixed(1));
  setText(f.median, `${Math.round(stats.medianLatencyMs)}`);
  setText(f.inFlight, String(stats.inFlight));
  setText(f.fps, String(Math.round(stats.gameFps)));
  setText(f.reflex, percent(stats.reflexShare));
  setText(f.used, count(stats.applied));
  setText(f.late, count(stats.stale));
  setText(f.failed, count(stats.failed));
  setText(f.tokens, count(stats.inputTokens));
  setText(f.cost, dollars(stats.estCostUsd));
}

// ── Runs ──────────────────────────────────────────────────────────────────

export const when = (at: number): string => {
  if (!at) return '';
  const date = new Date(at);
  const today = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};

export function paintRuns(body: HTMLTableSectionElement, empty: HTMLElement, runs: readonly RunRecord[]): void {
  empty.hidden = runs.length > 0;
  const fastest = fastestByTrack(runs);
  const rows = runs.map((run) => {
    const tr = h('tr');
    if (fastest.has(run)) tr.classList.add('is-best');
    tr.style.setProperty('--pilot', SOURCE_COLORS[run.pilot]);
    const pilot = h('td', 'dj-run-pilot', PILOT_NAMES[run.pilot satisfies Pilot]);
    const track = h('td', '', run.track);
    if (run.practice) track.append(h('span', 'dj-tag', 'practice'));
    const best = bestLap(run);
    tr.append(
      pilot,
      track,
      h('td', 'num', `${ordinal(run.position)} of ${run.racers}`),
      h('td', 'num', raceTime(run.raceTimeMs)),
      h('td', 'num', best === null ? '–' : raceTime(best)),
      h('td', 'num', run.pilot === 'human' ? '–' : run.decisionsPerSecond.toFixed(1)),
      h('td', 'num', run.pilot === 'jev' ? `${Math.round(run.medianLatencyMs)} ms` : '–'),
      h('td', 'num', run.pilot === 'jev' ? dollars(run.estCostUsd) : '–'),
      h('td', 'num dj-run-when', when(run.at)),
    );
    return tr;
  });
  body.replaceChildren(...rows);
}
