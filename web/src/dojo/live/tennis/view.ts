/*
 * The Dojo's Mario Tennis channel (/dojo/live?game=tennis): two CouchBots at
 * neighbouring levels (Easy–Medium, Medium–Hard, Hard–Unfair) playing one
 * short set on Hard Court, recorded and played back to back like the other
 * channels (../player.ts plays it). The page is GoldenEye's
 * (web/dojo-live.html) with its tennis parts shown:
 *
 * - the match video as the big picture, under a broadcast score bug
 *   (board.ts) and the match clock;
 * - the court beside it, seen from the near end like the video (court.ts);
 * - the players and the match stats (board.ts);
 * - the play-by-play, a line a point (story.ts): click one to watch that
 *   point again from just before its serve;
 * - the end card: "Hard wins the set 3–1", and each player's games and points;
 * - under the hood, every shot so far by type.
 *
 * Then "Think you can beat the CouchBots? Jump in", in Mario Tennis: one
 * CouchBot, singles (couchbots/levels.ts 'mario-tennis').
 */
import { face } from '../../../couchbots/marks.ts';
import { byId, h, setText } from '../../ui/dom.ts';
import { mountJumpIn } from '../jump.ts';
import { paintLadder, paintMarks, wireMapKey } from '../parts.ts';
import { type Tick, playChannel } from '../player.ts';
import { playerColor } from '../standings.ts';
import { lastAt } from '../timeline.ts';
import { type Bug, type Players, type StatsTable, mountBug, mountPlayers, mountStats } from './board.ts';
import { type Pad, createCourt } from './court.ts';
import { type TennisSet, bugAt, matchClockAt, sampleAt, shotsAt, statsAt, tennisSet } from './match.ts';
import { type TennisLine, type Verdict, setVerdict, tennisPlayByPlay } from './story.ts';
import { type TennisTimeline, isTennisTimeline } from './timeline.ts';
import { type TennisSeat, matchClock, shotsWords, tennisSeats } from './words.ts';

const PLAY_ROWS = 24;
/** Words (the players, the stats, the play-by-play) repaint at most this often; the court and the bug every frame. */
const WORDS_MS = 150;
const NARROW = '(max-width: 720px)';
const BESIDE = '(min-width: 1001px)';
/** The hood's shot table, in the order a coach would read it. */
const SHOT_COLUMNS = [
  ['serve', 'Serves'],
  ['topspin', 'Topspin'],
  ['slice', 'Slice'],
  ['flat', 'Flat'],
  ['lob', 'Lob'],
  ['drop', 'Drop shot'],
  ['smash', 'Smash'],
] as const;

interface Loaded {
  set: TennisSet;
  seats: [TennisSeat, TennisSeat];
  lines: TennisLine[];
  verdict: Verdict;
}

export function mountTennisLive(): void {
  document.title = 'The Dojo · Mario Tennis · Long Couch';
  const title = byId('dl-screen-title', HTMLElement);
  const clockLabel = byId('dl-clock-label', HTMLElement);
  const clockText = byId('dl-round-clock', HTMLElement);
  const rows = byId('dl-rows', HTMLOListElement);
  byId('dl-quads', HTMLElement).replaceChildren();
  const bugHost = byId('dl-bug', HTMLElement);
  const statsHost = byId('dl-tstats', HTMLElement);
  const pbp = byId('dl-pbp', HTMLOListElement);
  const endFace = byId('dl-ec-face', HTMLElement);
  const endHead = byId('dl-ec-head', HTMLElement);
  const endLine = byId('dl-ec-line', HTMLElement);
  const places = h('ol', 'dl-ec-places');
  endLine.after(places);
  const hood = byId('dl-hood', HTMLDetailsElement);
  const shotsBody = byId('dl-tennis-shots', HTMLTableSectionElement);
  const canvas = byId('dl-map', HTMLCanvasElement);
  canvas.setAttribute(
    'aria-label',
    'The court from behind the near baseline, with each CouchBot as a pin in its player’s colour, and the ball over its shadow',
  );
  const narrow = matchMedia(NARROW);
  const beside = matchMedia(BESIDE);
  // Room for the head above the court, and for the key along the bottom where it shows.
  const courtPad = (): Pad =>
    narrow.matches
      ? { top: 64, right: 16, bottom: 44, left: 16 }
      : beside.matches
        ? { top: 70, right: 24, bottom: 18, left: 24 }
        : { top: 74, right: 28, bottom: 40, left: 28 };
  const court = createCourt(canvas, courtPad);
  wireMapKey(byId('dl-map-panel', HTMLElement), byId('dl-map-key-btn', HTMLButtonElement));
  paintLadder(byId('dl-ladder', HTMLElement), 'mario-tennis');
  paintMarks();
  mountJumpIn({ stage: byId('dl-stage', HTMLElement), panel: byId('dl-cta', HTMLElement) }, 'mario-tennis');

  let bug: Bug | null = null;
  let players: Players | null = null;
  let stats: StatsTable | null = null;
  let shownLines = -1;
  let wordsAt = -Infinity;
  const shotCells: HTMLElement[][] = [];

  const paintPlayByPlay = (loaded: Loaded, t: number, quiet: boolean): void => {
    const n = lastAt(loaded.lines, t) + 1;
    if (n === shownLines) return;
    const fresh = quiet || shownLines < 0 ? 0 : Math.max(0, n - shownLines);
    const items: HTMLLIElement[] = [];
    for (let i = n - 1; i >= 0 && items.length < PLAY_ROWS; i--) {
      const line = loaded.lines[i]!;
      const li = h('li', `dl-pbp-${line.kind}`);
      if (items.length < fresh) li.classList.add('dl-new');
      const [first, second] = line.slots.map((slot) => loaded.seats[slot]);
      if (first) li.style.setProperty('--seat', playerColor(first.player));
      if (second) li.style.setProperty('--seat2', playerColor(second.player));
      const text = h('span', 'dl-pbp-text', line.text);
      if (line.shots !== undefined && line.shots >= 4)
        text.append(' ', h('span', 'dl-pbp-shots', shotsWords(line.shots)));
      if (line.kind === 'quiet') li.append(h('span', 'dl-pbp-t', line.stamp), h('span', 'dl-pbp-bar'), text);
      else {
        // Each point is a moment: play it again from just before its serve.
        const go = h('button', 'dl-pbp-go');
        go.type = 'button';
        go.dataset.from = String(line.from);
        go.append(
          h('span', 'dl-pbp-t', line.stamp),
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

  const paintShots = (loaded: Loaded, t: number): void => {
    const counts = shotsAt(loaded.set, t);
    for (const [i, seat] of loaded.seats.entries()) {
      const cells = shotCells[i];
      if (!cells) continue;
      SHOT_COLUMNS.forEach(([key], c) => setText(cells[c]!, String(counts[seat.slot]?.get(key) ?? 0)));
      setText(cells[SHOT_COLUMNS.length]!, String(statsAt(loaded.set, t).nice[seat.slot]));
    }
  };

  const setRound = (loaded: Loaded): void => {
    const { set, seats, verdict } = loaded;
    setText(title, 'Hard Court');
    bug = mountBug(bugHost, seats);
    players = mountPlayers(rows, seats);
    stats = mountStats(statsHost, seats);
    court.setMatch(set, seats);
    // The end card: who won the set, and each player's games and points.
    const winner = seats[verdict.winner];
    endFace.hidden = false;
    endFace.style.setProperty('--seat', playerColor(winner.player));
    // SAFETY: face() is the shared module's SVG from our own constants.
    endFace.innerHTML = face(winner.level);
    setText(endHead, verdict.head);
    setText(endLine, verdict.line);
    places.replaceChildren(
      ...verdict.rows.map((row, i) => {
        const seat = seats[row.slot];
        const li = h('li');
        li.style.setProperty('--seat', playerColor(seat.player));
        const who = h('span', 'dl-ec-who');
        const mark = h('span', 'dl-face');
        // SAFETY: face() is the shared module's SVG from our own constants.
        mark.innerHTML = face(seat.level);
        who.append(mark, `CouchBot · ${seat.name} · ${seat.character}`);
        li.append(h('b', 'dl-ec-place', i === 0 ? 'W' : 'L'), who, h('span', 'dl-ec-right', row.right));
        return li;
      }),
    );
    // Under the hood: a row per player.
    shotCells.length = 0;
    shotsBody.replaceChildren(
      ...seats.map((seat) => {
        const tr = h('tr');
        tr.style.setProperty('--seat', playerColor(seat.player));
        const name = h('th', '', seat.name);
        name.scope = 'row';
        const cells = [...SHOT_COLUMNS, ['nice', 'NICE serves']].map(() => h('td', 'dl-num'));
        tr.append(name, ...cells);
        shotCells.push(cells);
        return tr;
      }),
    );
    shownLines = -1;
    wordsAt = -Infinity;
  };

  const paint = (loaded: Loaded, t: number, quiet: boolean): void => {
    const { set } = loaded;
    court.paint(t);
    const state = bugAt(set, t);
    bug?.paint(state, quiet);
    const over = state.won !== null;
    setText(clockLabel, over ? 'Match over' : 'Match time');
    setText(clockText, matchClock(matchClockAt(set, t)));
    if (!quiet && Math.abs(t - wordsAt) < WORDS_MS) return;
    wordsAt = t;
    const sample = set.timeline.samples[sampleAt(set.timeline.samples, t)];
    players?.paint(
      loaded.seats.map((seat) => ({
        slot: seat.slot,
        games: state.games[seat.slot],
        serving: state.server === null ? null : state.server === seat.slot,
        end: (sample?.players[seat.slot][2] ?? 0) >= 0 ? 'near' : 'far',
      })),
      quiet,
    );
    stats?.paint(statsAt(set, t));
    paintPlayByPlay(loaded, t, quiet);
    if (hood.open) paintShots(loaded, t);
  };
  hood.addEventListener('toggle', () => (wordsAt = -Infinity));

  const channel = playChannel<TennisTimeline, Loaded>({
    api: '/api/dojo/live/tennis',
    game: 'tennis',
    word: 'match',
    empty: { k: 'No matches on yet', say: 'Matches show up here once the CouchBots have recorded some.' },
    isTimeline: isTennisTimeline,
    load(_round, timeline) {
      const set = tennisSet(timeline);
      const seats = tennisSeats(timeline.round);
      return { set, seats, lines: tennisPlayByPlay(set, seats), verdict: setVerdict(set, seats) };
    },
    durationMs: (loaded) => loaded.set.timeline.durationMs,
    setRound,
    paint,
    ticks: (loaded): Tick[] =>
      loaded.lines.flatMap((line) => {
        const slot = line.slots[0];
        const seat = slot === undefined ? undefined : loaded.seats[slot];
        return line.kind === 'big' && seat ? [{ t: line.t, player: seat.player, title: line.text }] : [];
      }),
  });
  pbp.addEventListener('click', (e) => {
    const go = e.target instanceof Element ? e.target.closest<HTMLElement>('.dl-pbp-go') : null;
    const from = Number(go?.dataset.from);
    if (go && Number.isFinite(from)) channel.replay(from);
  });
}
