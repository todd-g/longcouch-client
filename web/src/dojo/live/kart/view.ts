/*
 * The Dojo's Mario Kart channel (/dojo/live?game=mk64): four CouchBots, one
 * at each level, racing Mario Kart 64 VS at 150cc, recorded and played back
 * to back like GoldenEye's rounds (../player.ts plays the channel). The page
 * is GoldenEye's (web/dojo-live.html) with its Kart parts shown: the split
 * screen as the big picture, the course beside it in 3/4 view (map.ts), the
 * race-order tower (tower.ts), the play-by-play and the end card (story.ts),
 * all drawn from the race's timeline at the video's own time. Then "Think you
 * can beat the CouchBots? Jump in", in Mario Kart.
 */
import { gameName } from '../../../couchbots/levels.ts';
import { face } from '../../../couchbots/marks.ts';
import { byId, h, setText } from '../../ui/dom.ts';
import { mountJumpIn } from '../jump.ts';
import { paintLadder, paintMarks, wireMapKey } from '../parts.ts';
import { type Tick, playChannel } from '../player.ts';
import { playerColor } from '../standings.ts';
import { lastAt } from '../timeline.ts';
import { createKartMap } from './map.ts';
import { type KartRace, type RaceTimeline, clockAt, kartRace, lapTimes, sampleAt, towerAt } from './race.ts';
import { type KartLine, type Verdict, kartPlayByPlay, linesAt, raceVerdict } from './story.ts';
import { KART_SAMPLE as K, isKartTimeline } from './timeline.ts';
import { type KartTower, mountKartTower } from './tower.ts';
import { itemWords, raceClock, clockStamp } from './words.ts';
import { ITEMS } from '../../game/mk64/race-watch.ts';
import type { Pad } from './track.ts';

const PLAY_ROWS = 24;
/** Words (the tower, the play-by-play, the clock's label) repaint at most this often; the map every frame. */
const WORDS_MS = 150;
const NARROW = '(max-width: 720px)';
const BESIDE = '(min-width: 1001px)';

interface Loaded {
  race: KartRace;
  lines: KartLine[];
  verdict: Verdict;
}

const lapCell = (ms: number | null): string => (ms === null ? '' : raceClock(ms / 1000).replace(/^0:/, ''));

export function mountKartLive(): void {
  const body = document.body;
  document.title = `The Dojo · ${gameName('mk64')} · Long Couch`;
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
  const now = byId('dl-kart-now', HTMLTableSectionElement);
  const canvas = byId('dl-map', HTMLCanvasElement);
  canvas.setAttribute(
    'aria-label',
    'The course from above, its road lighter where it’s higher, with each CouchBot as a dot in its player’s colour',
  );
  const narrow = matchMedia(NARROW);
  const beside = matchMedia(BESIDE);
  // Room for the head above the course, and for the key along the bottom where it shows.
  const mapPad = (): Pad =>
    narrow.matches
      ? { top: 74, right: 26, bottom: 58, left: 26 }
      : beside.matches
        ? { top: 84, right: 32, bottom: 22, left: 32 }
        : { top: 86, right: 36, bottom: 48, left: 36 };
  const map = createKartMap(canvas, mapPad);
  wireMapKey(byId('dl-map-panel', HTMLElement), byId('dl-map-key-btn', HTMLButtonElement));
  paintLadder(byId('dl-ladder', HTMLElement), 'mk64');
  paintMarks();
  mountJumpIn({ stage: byId('dl-stage', HTMLElement), panel: byId('dl-cta', HTMLElement) }, 'mk64');

  let tower: KartTower | null = null;
  let shownLines = -1;
  let wordsAt = -Infinity;
  const nowRows: { speed: HTMLElement; item: HTMLElement; laps: HTMLElement[] }[] = [];

  const paintPlayByPlay = (loaded: Loaded, t: number, quiet: boolean): void => {
    const n = lastAt(loaded.lines, t) + 1;
    if (n === shownLines) return;
    const fresh = quiet || shownLines < 0 ? 0 : Math.max(0, n - shownLines);
    const shown = linesAt(loaded.lines.slice(0, n), t);
    const items: HTMLLIElement[] = [];
    for (let i = shown.length - 1; i >= 0 && items.length < PLAY_ROWS; i--) {
      const line = shown[i]!;
      const li = h('li', `dl-pbp-${line.kind}`);
      if (items.length < fresh) li.classList.add('dl-new');
      const [first, second] = line.slots.map((slot) => loaded.race.seats.find((s) => s.slot === slot));
      if (first) li.style.setProperty('--seat', playerColor(first.player));
      if (second) li.style.setProperty('--seat2', playerColor(second.player));
      li.append(
        h('span', 'dl-pbp-t', clockStamp(line.clock)),
        h('span', 'dl-pbp-bar'),
        h('span', 'dl-pbp-text', line.text),
      );
      items.push(li);
    }
    pbp.replaceChildren(...items);
    shownLines = n;
  };

  /** Under the hood, "Right now": each kart's speed, item and lap times. */
  const paintNow = (race: KartRace, t: number): void => {
    const sample = race.timeline.samples[sampleAt(race.timeline.samples, t)];
    for (const [i, seat] of race.seats.entries()) {
      const row = nowRows[i];
      const kart = sample?.karts[seat.slot];
      if (!row || !kart) continue;
      setText(row.speed, `${kart[K.speed]} km/h`);
      const item = ITEMS[kart[K.item]] ?? 'none';
      setText(row.item, item === 'none' ? '' : itemWords(item));
      lapTimes(race, seat.slot, t).forEach((ms, lap) => row.laps[lap] && setText(row.laps[lap], lapCell(ms)));
    }
  };

  const setRound = (loaded: Loaded): void => {
    const { race, verdict } = loaded;
    body.dataset.seats = String(race.seats.length);
    setText(title, race.timeline.round.course.name);
    tower = mountKartTower(rows, quads, race.seats);
    map.setRace(
      race,
      race.seats.map((s) => ({ slot: s.slot, player: s.player, tag: s.name.toUpperCase() })),
    );
    // The end card: who won, by how much, and everyone's place.
    const lead = verdict.lead === null ? null : race.seats.find((s) => s.slot === verdict.lead);
    endFace.hidden = !lead;
    if (lead) {
      endFace.style.setProperty('--seat', playerColor(lead.player));
      // SAFETY: face() is the shared module's SVG from our own constants.
      endFace.innerHTML = face(lead.level ?? 'medium');
    }
    setText(endHead, verdict.head);
    setText(endLine, verdict.line);
    places.replaceChildren(
      ...verdict.places.map((p) => {
        const seat = race.seats.find((s) => s.slot === p.slot);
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
      ...race.seats.map((seat) => {
        const tr = h('tr');
        tr.style.setProperty('--seat', playerColor(seat.player));
        const name = h('th', '', seat.name);
        name.scope = 'row';
        const speed = h('td', 'dl-num');
        const item = h('td');
        const laps = Array.from({ length: race.timeline.round.laps }, () => h('td', 'dl-num'));
        tr.append(name, speed, item, ...laps);
        nowRows.push({ speed, item, laps });
        return tr;
      }),
    );
    shownLines = -1;
    wordsAt = -Infinity;
  };

  const paint = (loaded: Loaded, t: number, quiet: boolean): void => {
    const { race } = loaded;
    map.paint(t);
    const ended = race.end !== null && t >= race.end;
    setText(clockLabel, ended ? 'Race over' : 'Race clock');
    setText(clockText, raceClock(clockAt(race.timeline.samples, ended ? race.end! : t)));
    if (!quiet && Math.abs(t - wordsAt) < WORDS_MS) return;
    wordsAt = t;
    tower?.paint(towerAt(race, t), quiet);
    paintPlayByPlay(loaded, t, quiet);
    if (hood.open) paintNow(race, t);
  };
  hood.addEventListener('toggle', () => (wordsAt = -Infinity));

  playChannel<RaceTimeline, Loaded>({
    api: '/api/dojo/live/mk64',
    game: 'mk64',
    word: 'race',
    empty: { k: 'No races on yet', say: 'Races show up here once the CouchBots have recorded some.' },
    isTimeline: isKartTimeline,
    load(_round, timeline) {
      const race = kartRace(timeline);
      return { race, lines: kartPlayByPlay(race), verdict: raceVerdict(race) };
    },
    durationMs: (loaded) => loaded.race.timeline.durationMs,
    setRound,
    paint,
    ticks: (loaded): Tick[] =>
      loaded.lines.flatMap((line) => {
        const seat = loaded.race.seats.find((s) => s.slot === line.slots[0]);
        return line.kind === 'big' && line.until === undefined && seat
          ? [{ t: line.t, player: seat.player, title: `${clockStamp(line.clock)} ${line.text}` }]
          : [];
      }),
  });
}
