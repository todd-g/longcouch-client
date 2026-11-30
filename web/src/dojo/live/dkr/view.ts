/*
 * The Dojo's Diddy Kong Racing channel (/dojo/live?game=dkr): four CouchBots,
 * one at each level, in recorded Battle on Icicle Pyramid, played back to
 * back like the other channels (../player.ts plays it). The page is
 * GoldenEye's (web/dojo-live.html) with its DKR parts shown:
 *
 * - the four-way split screen as the hero, a tab on each quarter naming its
 *   CouchBot, and the battle clock;
 * - the arena beside it in 3/4 view, its three floors apart (arena.ts);
 * - the health board: everyone's bananas, floor and what's happening, still
 *   in by bananas left, then the outs (board.ts);
 * - the play-by-play: hits, knockouts, and the escapes that took a kart off a
 *   ledge, up or down a ramp or to another floor (story.ts). Click a line to
 *   watch it again;
 * - the end card: who won, with how many bananas, and everyone's place;
 * - under the hood, each kart right now;
 * - Jump in, in Diddy Kong Racing: one CouchBot, or all three at once.
 */
import { face } from '../../../couchbots/marks.ts';
import { byId, h, setText } from '../../ui/dom.ts';
import { mountJumpIn } from '../jump.ts';
import { ordinal, raceClock } from '../kart/words.ts';
import type { Pad } from '../kart/track.ts';
import { paintLadder, paintMarks, wireMapKey } from '../parts.ts';
import { type Tick, playChannel } from '../player.ts';
import { playerColor } from '../standings.ts';
import { lastAt } from '../timeline.ts';
import { createArena } from './arena.ts';
import { type Battle, type Slot, battleTime, dkrBattle, floorName, shotsAt, standingsAt } from './battle.ts';
import { type HealthBoard, mountHealthBoard } from './board.ts';
import { type DkrLine, type Verdict, battleVerdict, dkrPlayByPlay, stamp } from './story.ts';
import { type DkrTimeline, isDkrTimeline } from './timeline.ts';

const PLAY_ROWS = 24;
/**
 * Words (the board, the play-by-play) repaint at most this often, by the wall clock: a battle ends on its
 * last knockout, so the video can stop just after it and the words must still catch up. The arena paints
 * every frame.
 */
const WORDS_MS = 150;
const NARROW = '(max-width: 720px)';
const BESIDE = '(min-width: 1001px)';

interface Loaded {
  battle: Battle;
  lines: DkrLine[];
  verdict: Verdict;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function mountDkrLive(): void {
  document.title = 'The Dojo · Diddy Kong Racing · Long Couch';
  const title = byId('dl-screen-title', HTMLElement);
  const clockLabel = byId('dl-clock-label', HTMLElement);
  const clockText = byId('dl-round-clock', HTMLElement);
  const rows = byId('dl-rows', HTMLOListElement);
  const quads = byId('dl-quads', HTMLElement);
  const pbp = byId('dl-pbp', HTMLOListElement);
  const endFace = byId('dl-ec-face', HTMLElement);
  const endHead = byId('dl-ec-head', HTMLElement);
  const endLine = byId('dl-ec-line', HTMLElement);
  const places = h('ol', 'dl-ec-places');
  endLine.after(places);
  const hood = byId('dl-hood', HTMLDetailsElement);
  const now = byId('dl-dkr-now', HTMLTableSectionElement);
  const unconfirmed = byId('dl-dkr-unconfirmed', HTMLElement);
  const canvas = byId('dl-map', HTMLCanvasElement);
  canvas.setAttribute(
    'aria-label',
    'Icicle Pyramid from above at an angle, its floors lighter the higher they are, with each CouchBot as a pin in its player’s colour',
  );
  const narrow = matchMedia(NARROW);
  const beside = matchMedia(BESIDE);
  // Room for the head above the arena, and for the key along the bottom where it shows.
  const arenaPad = (): Pad =>
    narrow.matches
      ? { top: 62, right: 14, bottom: 96, left: 14 }
      : beside.matches
        ? { top: 78, right: 24, bottom: 20, left: 24 }
        : { top: 82, right: 30, bottom: 46, left: 30 };
  const arena = createArena(canvas, arenaPad);
  wireMapKey(byId('dl-map-panel', HTMLElement), byId('dl-map-key-btn', HTMLButtonElement));
  paintLadder(byId('dl-ladder', HTMLElement), 'dkr');
  paintMarks();
  mountJumpIn({ stage: byId('dl-stage', HTMLElement), panel: byId('dl-cta', HTMLElement) }, 'dkr');

  let board: HealthBoard | null = null;
  let shownLines = -1;
  let wordsAt = -Infinity;
  let wordsWall = -Infinity;
  const nowRows: HTMLElement[][] = [];

  const paintPlayByPlay = (loaded: Loaded, t: number, quiet: boolean): void => {
    const n = lastAt(loaded.lines, t) + 1;
    if (n === shownLines) return;
    const fresh = quiet || shownLines < 0 ? 0 : Math.max(0, n - shownLines);
    const items: HTMLLIElement[] = [];
    const seatOf = (slot: Slot | undefined) => loaded.battle.seats.find((s) => s.slot === slot);
    for (let i = n - 1; i >= 0 && items.length < PLAY_ROWS; i--) {
      const line = loaded.lines[i]!;
      const li = h('li', `dl-pbp-${line.kind}`);
      if (items.length < fresh) li.classList.add('dl-new');
      const [first, second] = line.slots.map(seatOf);
      if (first) li.style.setProperty('--seat', playerColor(first.player));
      if (second) li.style.setProperty('--seat2', playerColor(second.player));
      const text = h('span', 'dl-pbp-text', line.text);
      if (line.kind === 'quiet') li.append(h('span', 'dl-pbp-t', ''), h('span', 'dl-pbp-bar'), text);
      else {
        // Each line is a moment: watch it again from just before.
        const go = h('button', 'dl-pbp-go');
        go.type = 'button';
        go.dataset.from = String(line.from);
        go.append(
          h('span', 'dl-pbp-t', stamp(line.t)),
          h('span', 'dl-pbp-bar'),
          text,
          h('span', 'dl-pbp-again', 'Watch again'),
        );
        li.append(go);
      }
      items.push(li);
    }
    pbp.replaceChildren(...items);
    shownLines = n;
  };

  /** Under the hood, "Right now": each kart's floor, bananas, shots and hits. */
  const paintNow = (battle: Battle, t: number): void => {
    const standing = standingsAt(battle, t);
    const shots = shotsAt(battle, t);
    for (const [i, seat] of battle.seats.entries()) {
      const cells = nowRows[i];
      const s = standing.find((r) => r.slot === seat.slot);
      if (!cells || !s) continue;
      setText(cells[0]!, s.outPlace === null ? capital(floorName(s.floor)) : `Out, ${ordinal(s.outPlace)}`);
      setText(cells[1]!, String(s.bananas));
      setText(cells[2]!, String(shots[seat.slot] ?? 0));
      setText(cells[3]!, String(s.dealt));
      setText(cells[4]!, String(s.taken));
      setText(cells[5]!, String(s.knockouts));
    }
    const open = battle.hits.filter((h) => h.by === null && h.t <= t).length;
    setText(
      unconfirmed,
      open
        ? `${open} hit${open === 1 ? '' : 's'} so far had no confirmed shooter, so the hits landed can come up short of the hits taken.`
        : '',
    );
  };

  const setRound = (loaded: Loaded): void => {
    const { battle, verdict } = loaded;
    setText(title, 'Icicle Pyramid');
    board = mountHealthBoard(rows, quads, battle.seats);
    arena.setBattle(
      battle,
      battle.seats.map((s) => ({ slot: s.slot, player: s.player, tag: s.name.toUpperCase() })),
    );
    // The end card: who won, with how many bananas, and everyone's place.
    const winner = battle.seats.find((s) => s.slot === verdict.winner);
    endFace.hidden = !winner;
    if (winner) {
      endFace.style.setProperty('--seat', playerColor(winner.player));
      // SAFETY: face() is the shared module's SVG from our own constants.
      endFace.innerHTML = face(winner.level);
    }
    setText(endHead, verdict.head);
    setText(endLine, verdict.line);
    places.replaceChildren(
      ...verdict.places.map((p) => {
        const seat = battle.seats.find((s) => s.slot === p.slot);
        const li = h('li');
        if (seat) li.style.setProperty('--seat', playerColor(seat.player));
        const who = h('span', 'dl-ec-who');
        const mark = h('span', 'dl-face');
        // SAFETY: face() is the shared module's SVG from our own constants.
        mark.innerHTML = face(seat?.level ?? 'medium');
        who.append(mark, `CouchBot · ${seat?.name ?? `P${p.slot + 1}`}`);
        li.append(h('b', 'dl-ec-place', String(p.place)), who, h('span', 'dl-ec-right', p.right));
        return li;
      }),
    );
    // Under the hood: a row per CouchBot.
    nowRows.length = 0;
    now.replaceChildren(
      ...battle.seats.map((seat) => {
        const tr = h('tr');
        tr.style.setProperty('--seat', playerColor(seat.player));
        const name = h('th', '', seat.name);
        name.scope = 'row';
        const cells = Array.from({ length: 6 }, (_, i) => h('td', i ? 'dl-num' : ''));
        tr.append(name, ...cells);
        nowRows.push(cells);
        return tr;
      }),
    );
    shownLines = -1;
    wordsAt = -Infinity;
  };

  const paint = (loaded: Loaded, videoMs: number, quiet: boolean): void => {
    const { battle } = loaded;
    const t = battleTime(battle, videoMs);
    arena.paint(t);
    const over = t >= battle.end;
    setText(clockLabel, over ? 'Battle over' : 'Battle clock');
    setText(clockText, raceClock(Math.min(t, battle.end) / 1000));
    if (!quiet && (t === wordsAt || performance.now() - wordsWall < WORDS_MS)) return;
    wordsAt = t;
    wordsWall = performance.now();
    board?.paint(standingsAt(battle, t), quiet);
    paintPlayByPlay(loaded, t, quiet);
    if (hood.open) paintNow(battle, t);
  };
  hood.addEventListener('toggle', () => (wordsAt = -Infinity));

  const channel = playChannel<DkrTimeline, Loaded>({
    api: '/api/dojo/live/dkr',
    game: 'dkr',
    word: 'battle',
    empty: { k: 'No battles on yet', say: 'Battles show up here once the CouchBots have recorded some.' },
    isTimeline: isDkrTimeline,
    load(_round, timeline) {
      const battle = dkrBattle(timeline);
      return { battle, lines: dkrPlayByPlay(battle), verdict: battleVerdict(battle) };
    },
    durationMs: (loaded) => loaded.battle.timeline.durationMs,
    setRound,
    paint,
    ticks: (loaded): Tick[] =>
      loaded.lines.flatMap((line) => {
        if (line.kind !== 'big' && line.kind !== 'escape') return [];
        // In the colour of whoever the line is about first: the one who knocked out, or the one who got away.
        const slot = line.slots[0];
        const seat = loaded.battle.seats.find((s) => s.slot === slot);
        return seat ? [{ t: line.t, player: seat.player, title: `${stamp(line.t)} ${line.text}` }] : [];
      }),
  });
  pbp.addEventListener('click', (e) => {
    const go = e.target instanceof Element ? e.target.closest<HTMLElement>('.dl-pbp-go') : null;
    const from = Number(go?.dataset.from);
    if (go && Number.isFinite(from)) channel.replay(from);
  });
}
