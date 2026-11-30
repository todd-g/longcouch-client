/*
 * The Dojo, /dojo/live (web/dojo-live.html): four CouchBots, one at each
 * level, playing recorded GoldenEye rounds on Temple, back to back, and the
 * line every viewer is meant to leave with: think you can beat them? Jump in.
 *
 * The manifest says which rounds are on the program (the one-of-each-level
 * rounds when there are any: channel.ts preferLevels); the clock says where in
 * it we are, the same for every viewer (channel.ts onAir). After each round
 * the program holds for BREAK_MS on a card that says how it went. A director
 * checks once a second that the video is the round on air, at about the right
 * moment, and fixes it if not. Everything else is drawn from the round's
 * timeline at the video's own currentTime, every animation frame, so it can't
 * drift from the picture: the map, the standings and the tags on the video
 * (standings.ts), the play-by-play (story.ts), and under the hood each bot's
 * state and every decision its code made.
 *
 * Pause and the progress bar take this viewer off the live point (a replay);
 * Back to live drops it. A moment link (`?round=<id>&t=<seconds>`, moment.ts)
 * pins the page to that round, paused at that second, until Back to live.
 */
import { face } from '../../couchbots/marks.ts';
import { GEAR_DUELIST } from '../game/ge/modes.ts';
import { GE_BOT_SUMMARIES } from '../game/ge/version.ts';
import { getStrategyInfo } from '../ge-strategies-info.ts';
import { authHeaders } from '../ui/account.ts';
import { byId, h, setText } from '../ui/dom.ts';
import { cardRooms, mindCard, mountMindCard } from './card.ts';
import {
  type Manifest,
  type ManifestRound,
  isManifest,
  onAir,
  playable,
  ROUND_GAP_MS,
  programMs,
  roundStart,
  schedule,
} from './channel.ts';
import { type FeedItem, type FeedQuestion, type FeedRule, answeredBy, feedItems, itemStart } from './feed.ts';
import { mountJumpIn } from './jump.ts';
import { mountKartLive } from './kart/view.ts';
import { mountTennisLive } from './tennis/view.ts';
import { mountDkrLive } from './dkr/view.ts';
import { type MapPad, createLiveMap } from './map.ts';
import type { MindSample } from './mind.ts';
import { type Moment, momentUrl, parseMoment, resolveMoment, shortId } from './moment.ts';
import { liveGame, markGames, paintLadder, paintMarks, wireMapKey } from './parts.ts';
import { type Standings, mountStandings, playerColor } from './standings.ts';
import {
  type PlayLine,
  type Seat,
  type Story,
  doingWords,
  gunName,
  lastVictimOf,
  playByPlay,
  ranked,
  roundStory,
  seatsOf,
} from './story.ts';
import { makeTrainingLog } from './training-log.ts';
import { type LiveScore, type LiveTimeline, type Phase, lastAt, pickedText, roundPlayers } from './timeline.ts';
import { type IntentEvent, ageWords } from './words.ts';

const DIRECTOR_MS = 1000;
const DRIFT_MS = 2500;
const MANIFEST_MS = 60_000;
/** The pause after each round, while the card says how it went. */
const BREAK_MS = ROUND_GAP_MS;
const FEED_ROWS = 40;
const PLAY_ROWS = 24;
/** Words (standings, play-by-play) repaint at most this often; the map every frame. */
const WORDS_MS = 150;
const CACHE = 3;
const RETRY_MS = 5000;
const NARROW = '(max-width: 720px)';
/** Two columns: the map sits beside the game, its key folded behind a button (dojo-live.css). */
const BESIDE = '(min-width: 1001px)';

interface Loaded {
  round: ManifestRound;
  timeline: LiveTimeline;
  url: string;
  seats: Seat[];
  /** What the page calls each slot. */
  names: string[];
  lines: PlayLine[];
  story: Story;
  feed: FeedItem[];
  phases: { t: number; phase: Phase }[][];
  intents: IntentEvent[][];
  minds: MindSample[][];
  scores: { t: number; scores: LiveScore[] }[];
}

class Gated extends Error {}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

async function fetchAuthed(url: string): Promise<Response> {
  const response = await fetch(url, { headers: await authHeaders(), cache: 'no-store' });
  if (response.status === 401 || response.status === 403) throw new Gated();
  if (!response.ok) throw new Error(`${url} ${response.status}`);
  return response;
}

const fileUrl = (round: ManifestRound, path: string): string =>
  `/api/dojo/live/rounds/${round.id}/${path.split('/').pop()}`;

/** The round's timeline, read once into what the page draws. The video streams from its URL (it answers Range). */
async function load(round: ManifestRound): Promise<Loaded> {
  // SAFETY: timeline.json is written only by the trainer (TimelineBuilder.finish), and the
  // publisher refuses one without an id and length; it is never user input.
  const timeline = (await (await fetchAuthed(fileUrl(round, round.timeline))).json()) as LiveTimeline;
  const seats = seatsOf(roundPlayers(timeline.round));
  const names: string[] = [];
  for (const seat of seats) names[seat.slot] = seat.name;
  const count = Math.max(seats.length, timeline.samples[0]?.bots.length ?? 0);
  const tracks = <T>(): T[][] => Array.from({ length: count }, () => []);
  const phases = tracks<{ t: number; phase: Phase }>();
  const intents = tracks<IntentEvent>();
  const scores: Loaded['scores'] = [];
  for (const e of timeline.events) {
    if (e.type === 'phase') phases[e.slot]?.push({ t: e.t, phase: e.phase });
    else if (e.type === 'intent') intents[e.slot]?.push(e);
    else if (e.type === 'score') scores.push({ t: e.t, scores: e.scores });
  }
  // Version 1 rounds (#87) have no minds: the panels and the feed show what they can.
  const minds = tracks<MindSample>();
  for (const m of timeline.minds ?? []) minds[m.slot]?.push(m);
  const final =
    scores.at(-1)?.scores ?? seats.map((s) => ({ slot: s.slot, score: 0, kills: 0, deaths: 0, suicides: 0 }));
  const nameOf = (slot: number): string => names[slot] ?? `P${slot + 1}`;
  return {
    round,
    timeline,
    url: fileUrl(round, round.video),
    seats,
    names,
    lines: playByPlay(timeline, names),
    story: roundStory(final, names),
    feed: feedItems(timeline.events, {
      minds: timeline.minds,
      opponent: (slot) => (count === 2 ? nameOf(1 - slot) : 'an opponent'),
      name: nameOf,
    }),
    phases,
    intents,
    minds,
    scores,
  };
}

export function mountLive(): void {
  // ?game=mk64 is the Mario Kart channel (kart/view.ts), ?game=tennis Mario Tennis's (tennis/view.ts),
  // ?game=dkr Diddy Kong Racing's (dkr/view.ts): GoldenEye doesn't start at all.
  const game = liveGame(location.search);
  markGames(game);
  if (game === 'mk64') {
    mountKartLive();
    return;
  }
  if (game === 'tennis') {
    mountTennisLive();
    return;
  }
  if (game === 'dkr') {
    mountDkrLive();
    return;
  }
  const body = document.body;
  const video = byId('dl-video', HTMLVideoElement);
  const card = { k: byId('dl-card-k', HTMLElement), say: byId('dl-card-say', HTMLElement) };
  const play = byId('dl-play', HTMLButtonElement);
  const pause = byId('dl-pause', HTMLButtonElement);
  const prev = byId('dl-prev', HTMLButtonElement);
  const next = byId('dl-next', HTMLButtonElement);
  const golive = byId('dl-golive', HTMLButtonElement);
  const onAirText = byId('dl-on-air-text', HTMLElement);
  const loopNote = byId('dl-loop-note', HTMLElement);
  const track = byId('dl-track', HTMLElement);
  const fill = byId('dl-fill', HTMLElement);
  const head = byId('dl-head', HTMLElement);
  const ticks = byId('dl-ticks', HTMLElement);
  const timeText = byId('dl-round-clock', HTMLElement);
  const endText = byId('dl-end-time', HTMLElement);
  const nowText = byId('dl-now-time', HTMLElement);
  const roundId = byId('dl-round-id', HTMLElement);
  const recorded = byId('dl-recorded', HTMLElement);
  const version = byId('dl-version', HTMLElement);
  const versionSay = byId('dl-version-say', HTMLElement);
  const copy = byId('dl-copy', HTMLButtonElement);
  const copySaid = byId('dl-copy-said', HTMLElement);
  const momentPlay = byId('dl-moment-play', HTMLButtonElement);
  const pbp = byId('dl-pbp', HTMLOListElement);
  const feedList = byId('dl-feed', HTMLOListElement);
  const feedEmpty = byId('dl-feed-empty', HTMLElement);
  const hood = byId('dl-hood', HTMLDetailsElement);
  const endcard = byId('dl-endcard', HTMLElement);
  const endFace = byId('dl-ec-face', HTMLElement);
  const endHead = byId('dl-ec-head', HTMLElement);
  const endLine = byId('dl-ec-line', HTMLElement);
  const endCount = byId('dl-ec-count', HTMLElement);
  const gamePanel = byId('dl-screen', HTMLElement);
  const narrow = matchMedia(NARROW);
  const beside = matchMedia(BESIDE);
  // Room for the head above Temple, and for the key along the bottom where it shows.
  const mapPad = (): MapPad =>
    narrow.matches
      ? { top: 44, right: 10, bottom: 64, left: 10 }
      : beside.matches
        ? { top: 50, right: 16, bottom: 16, left: 16 }
        : { top: 52, right: 24, bottom: 48, left: 24 };
  const map = createLiveMap(byId('dl-map', HTMLCanvasElement), mapPad);
  wireMapKey(byId('dl-map-panel', HTMLElement), byId('dl-map-key-btn', HTMLButtonElement));
  const panels = byId('dl-minds', HTMLElement);
  const template = byId('dl-mind-template', HTMLTemplateElement);
  const minds = [0, 1, 2, 3].map((slot) => {
    const mind = mountMindCard(template, slot);
    panels.append(mind.panel);
    return mind;
  });
  byId('dl-training', HTMLElement).replaceWith(makeTrainingLog());
  paintLadder(byId('dl-ladder', HTMLElement), 'goldeneye');
  paintMarks();
  mountJumpIn({ stage: byId('dl-stage', HTMLElement), panel: byId('dl-cta', HTMLElement) });
  const strategy = getStrategyInfo(GEAR_DUELIST);
  if (strategy) setText(versionSay, strategy.summary.charAt(0).toLowerCase() + strategy.summary.slice(1));

  /** The whole manifest (moment links can name any round on it) and what the Dojo plays. */
  let all: Manifest | null = null;
  let program: Manifest | null = null;
  let skew = 0; // server clock − ours
  let shift = 0; // where this viewer is relative to the live point; 0 is live
  /** The viewer pressed Pause: the director leaves the video alone. */
  let held = false;
  // A moment link holds the page on one round, paused, until Back to live.
  let pinned: Moment | null = parseMoment(location.search);
  let current: Loaded | null = null;
  let standings: Standings | null = null;
  let switching: string | null = null;
  let retryAt = 0;
  let feedSignature = '';
  let shownLines = -1;
  let wordsAt = -Infinity;
  let lastT = -1;
  const cache = new Map<string, Promise<Loaded>>();

  const serverNow = (): number => Date.now() + skew;

  const show = (state: string, k: string, say: string): void => {
    body.dataset.state = state;
    setText(card.k, k);
    setText(card.say, say);
  };

  const fetchManifest = async (): Promise<void> => {
    const sent = Date.now();
    const response = await fetchAuthed('/api/dojo/live/manifest');
    const answer: { manifest?: unknown; serverNow?: unknown } = await response.json();
    if (typeof answer.serverNow === 'number') skew = answer.serverNow + (Date.now() - sent) / 2 - Date.now();
    all = isManifest(answer.manifest) ? playable(answer.manifest) : null;
    program = all ? schedule(all) : null;
  };

  const cached = (round: ManifestRound): Promise<Loaded> => {
    let found = cache.get(round.id);
    if (!found) {
      found = load(round);
      found.catch(() => cache.delete(round.id));
      cache.set(round.id, found);
      for (const id of cache.keys())
        if (cache.size > CACHE && id !== round.id && id !== current?.round.id) cache.delete(id);
    }
    return found;
  };

  /** Where the program is for this viewer, and what should be on screen: a round and a moment in it, or its card. */
  const wanted = (): { index: number; offsetMs: number; ended: boolean } | null => {
    if (!program) return null;
    const air = onAir(program, serverNow() + shift);
    if (!air) return null;
    const length = program.rounds[air.index]!.durationMs - BREAK_MS;
    return air.offsetMs < length
      ? { index: air.index, offsetMs: air.offsetMs, ended: false }
      : { index: air.index, offsetMs: length, ended: true };
  };

  /** Make the clock agree with the video (after a pause or a seek): this viewer is now off the live point. */
  const realign = (): void => {
    if (!program || !current) return;
    const index = program.rounds.findIndex((r) => r.id === current!.round.id);
    if (index < 0) return;
    const total = programMs(program.rounds);
    const target = roundStart(program.rounds, index) + video.currentTime * 1000;
    let next = target - ((((serverNow() - program.epochMs) % total) + total) % total);
    if (next > total / 2) next -= total;
    if (next < -total / 2) next += total;
    shift = Math.abs(next) < DRIFT_MS ? 0 : next;
  };

  const resetOverlays = (loaded: Loaded): void => {
    const info = loaded.timeline.round;
    body.dataset.seats = String(loaded.seats.length);
    standings = mountStandings(byId('dl-rows', HTMLOListElement), byId('dl-quads', HTMLElement), loaded.seats);
    map.setRound(
      loaded.timeline.arena,
      loaded.timeline.events,
      loaded.seats.map((s) => ({ slot: s.slot, player: s.player, tag: s.name.toUpperCase() })),
    );
    const d = loaded.timeline.durationMs;
    setText(endText, clock(d));
    track.setAttribute('aria-valuemax', String(Math.round(d / 1000)));
    ticks.replaceChildren(
      ...loaded.timeline.events.flatMap((e) => {
        if (e.type !== 'kill') return [];
        const tick = h('span', 'dl-tick');
        tick.style.left = `${Math.min(100, (e.t / d) * 100)}%`;
        const seat = loaded.seats.find((s) => s.slot === e.slot);
        tick.style.setProperty('--seat', playerColor(seat?.player ?? e.slot + 1));
        tick.title = `${clock(e.t)} ${loaded.names[e.slot] ?? ''} took out ${loaded.names[e.victim] ?? ''}`;
        return [tick];
      }),
    );
    // The end card: how it really went.
    const lead = loaded.story.lead === null ? null : loaded.seats.find((s) => s.slot === loaded.story.lead);
    endFace.hidden = !lead;
    if (lead) {
      endFace.style.setProperty('--seat', playerColor(lead.player));
      // SAFETY: face() is the shared module's SVG from our own constants.
      endFace.innerHTML = face(lead.level ?? 'medium');
    }
    setText(endHead, loaded.story.head);
    setText(endLine, loaded.story.line);
    // Under the hood.
    for (const [slot, mind] of minds.entries()) {
      const seat = loaded.seats.find((s) => s.slot === slot);
      mind.panel.hidden = !seat;
      mind.setNames(loaded.names);
      mind.label.replaceChildren(...(seat ? [`as ${seat.character}`] : []));
    }
    setText(roundId, `Round ${shortId(loaded.round.id)}`);
    roundId.title = loaded.round.id;
    version.hidden = !info.botVersion;
    version.title = info.botVersion ? (GE_BOT_SUMMARIES.get(info.botVersion) ?? '') : '';
    setText(version, info.botVersion ? `CouchBot v${info.botVersion}` : '');
    setText(recorded, `recorded ${DATE.format(new Date(loaded.round.recordedAt))}`);
    setText(copySaid, '');
    feedSignature = '';
    shownLines = -1;
    wordsAt = -Infinity;
    lastT = -1;
  };

  /**
   * Load `round` and play it from the program's point; `preroll` holds it at its
   * start for the end of a break; `startMs` (a moment link) holds it paused there.
   */
  const switchTo = async (round: ManifestRound, how: { startMs?: number; preroll?: boolean } = {}): Promise<void> => {
    if (switching === round.id) return;
    switching = round.id;
    if (!current) show('loading', 'Tuning in', 'Loading the round on air.');
    try {
      const loaded = await cached(round);
      if (switching !== round.id) return;
      current = loaded;
      resetOverlays(loaded);
      video.src = loaded.url;
      await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadedmetadata', () => resolve(), { once: true });
        video.addEventListener('error', () => reject(new Error('video')), { once: true });
      });
      body.dataset.state = 'playing';
      if (how.startMs !== undefined) {
        video.currentTime = how.startMs / 1000;
        video.pause();
        momentPlay.hidden = false;
        return;
      }
      if (how.preroll) {
        video.currentTime = 0;
        video.pause();
        return;
      }
      // The load took time: seek to where the program is now, not where it was.
      const want = wanted();
      if (want && !want.ended && program?.rounds[want.index]?.id === round.id) video.currentTime = want.offsetMs / 1000;
      if (held) return;
      await video.play().catch((error: Error) => {
        // A video that fails to load is the error listener's; only a refused autoplay waits for a tap.
        if (error.name !== 'NotAllowedError') return;
        show('paused', 'Ready', 'Your browser wants a tap before it plays video.');
        play.hidden = false;
      });
    } catch (e) {
      if (e instanceof Gated)
        show('gated', 'Not public yet', 'The Dojo is open to its admin for now. Sign in as the admin to watch.');
      else {
        show('error', 'Lost the signal', 'This round didn’t load. Trying again in a moment.');
        // Forget it entirely, so the director loads it afresh (after a pause) instead of waiting on it.
        cache.delete(round.id);
        if (current?.round.id === round.id) current = null;
        retryAt = Date.now() + RETRY_MS;
      }
    } finally {
      if (switching === round.id) switching = null;
    }
  };

  /** Live, a replay (paused, scrubbed, Previous/Next) or a pinned moment: the page says which, and offers the way back. */
  const updateLiveUi = (): void => {
    const live = !pinned && !held && shift === 0;
    body.dataset.live = String(live);
    body.dataset.pinned = String(!!pinned);
    setText(onAirText, pinned ? 'Paused moment' : held ? 'Paused' : live ? 'On air' : 'Replay');
    golive.hidden = live;
    prev.disabled = next.disabled = !!pinned || !program?.rounds.length;
    const paused = pinned ? video.paused : held;
    setText(pause, paused ? 'Play' : 'Pause');
    pause.setAttribute('aria-pressed', String(paused));
  };

  const updateProgramText = (): void => {
    updateLiveUi();
    if (!program || !current) return;
    const index = program.rounds.findIndex((r) => r.id === current!.round.id);
    const day = DAY.format(new Date(current.round.recordedAt));
    setText(
      loopNote,
      pinned || index < 0
        ? `A linked moment · Recorded ${day}`
        : `Round ${index + 1} of ${program.rounds.length} · Recorded ${day}`,
    );
  };

  /** A moment link: load its round once, paused at its second; the program doesn't move it. */
  const holdMoment = async (moment: Moment): Promise<void> => {
    if (!all) return;
    const found = resolveMoment(all, moment);
    if (!found.ok) {
      updateLiveUi();
      show(
        'missing',
        'That moment has rolled off',
        `Round ${shortId(moment.round)} isn’t on the channel any more. Back to live shows what’s on now.`,
      );
      return;
    }
    const round = all.rounds[found.index]!;
    if (current?.round.id !== round.id && !switching && Date.now() >= retryAt)
      await switchTo(round, { startMs: found.offsetMs });
    updateProgramText();
  };

  const direct = async (): Promise<void> => {
    if (!program) return;
    if (pinned) return holdMoment(pinned);
    // Paused by the viewer: the program runs on without them, and Play picks up from the video (realign).
    if (held) return updateProgramText();
    const want = wanted();
    if (!want) {
      show('empty', 'Nothing on the channel yet', 'Rounds show up here once the CouchBots have recorded some.');
      return;
    }
    const n = program.rounds.length;
    const round = program.rounds[want.index]!;
    const upNext = program.rounds[(want.index + 1) % n]!;
    if (want.ended) {
      // The break: the round that just ended sits on its last frame under its card. Anyone tuning in
      // now gets the next one, held at its start.
      if (current?.round.id !== round.id && current?.round.id !== upNext.id && Date.now() >= retryAt)
        await switchTo(upNext, { preroll: true });
    } else if (current?.round.id !== round.id) {
      if (Date.now() >= retryAt) await switchTo(round);
    } else if (!switching && !held && !video.seeking && body.dataset.state === 'playing') {
      if (Math.abs(video.currentTime * 1000 - want.offsetMs) > DRIFT_MS) video.currentTime = want.offsetMs / 1000;
      if (video.paused && !video.ended) void video.play().catch(() => {});
    }
    // Have the next round's timeline ready before this one ends.
    if (want.offsetMs > (round.durationMs - BREAK_MS) / 2) void cached(upNext).catch(() => {});
    updateProgramText();
  };

  /**
   * Move this viewer by whole rounds. Measured on the director's own clock (not the video's,
   * which may sit up to DRIFT_MS off it), so the round the director picks is the one meant.
   */
  const step = (by: number): void => {
    if (!program) return;
    const air = onAir(program, serverNow() + shift);
    if (!air) return;
    const n = program.rounds.length;
    // Previous restarts the round first when it's well under way, like any player.
    const move = by < 0 && air.offsetMs > 5000 ? 0 : by;
    const target = roundStart(program.rounds, (((air.index + move) % n) + n) % n);
    const here = roundStart(program.rounds, air.index) + air.offsetMs;
    const total = programMs(program.rounds);
    // Go the way the button says round the loop.
    let delta = target - here;
    if (move < 0 && delta > 0) delta -= total;
    if (move > 0 && delta <= 0) delta += total;
    shift += delta + 1;
    held = false;
    void direct();
  };
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  golive.addEventListener('click', () => {
    shift = 0;
    held = false;
    if (pinned) {
      pinned = null;
      momentPlay.hidden = true;
      history.replaceState(null, '', location.pathname);
      // The pinned round may be the one on air: let the director seek it and play.
      if (body.dataset.state !== 'playing') body.dataset.state = 'loading';
    }
    void direct();
  });
  // A pinned moment waits for the viewer: Play goes on from there (and pauses again).
  const togglePinned = (): void => {
    if (!pinned || body.dataset.state !== 'playing') return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  };
  momentPlay.addEventListener('click', togglePinned);
  video.addEventListener('click', togglePinned);
  video.addEventListener('play', () => {
    momentPlay.hidden = true;
    updateLiveUi();
  });
  video.addEventListener('pause', () => {
    momentPlay.hidden = !pinned;
    updateLiveUi();
  });
  pause.addEventListener('click', () => {
    if (pinned) return togglePinned();
    if (!current || body.dataset.state !== 'playing') return;
    held = !held;
    if (held) video.pause();
    else {
      realign();
      if (!video.ended) void video.play().catch(() => {});
      void direct();
    }
    updateLiveUi();
  });

  /** Jump to `ms` into the round on screen. */
  const seek = (ms: number): void => {
    if (!current || body.dataset.state !== 'playing') return;
    const d = current.timeline.durationMs;
    video.currentTime = Math.max(0, Math.min(d - 200, ms)) / 1000;
    if (pinned) return;
    realign();
    if (!held && video.paused) void video.play().catch(() => {});
    updateLiveUi();
  };
  track.addEventListener('click', (e) => {
    if (!current) return;
    const box = track.getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * current.timeline.durationMs);
  });
  track.addEventListener('keydown', (e) => {
    const t = video.currentTime * 1000;
    const to =
      e.key === 'ArrowRight'
        ? t + 5000
        : e.key === 'ArrowLeft'
          ? t - 5000
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? Infinity
              : null;
    if (to === null) return;
    e.preventDefault();
    seek(to);
  });
  copy.addEventListener('click', async () => {
    if (!current) return;
    const url = momentUrl(location.origin, current.round.id, video.currentTime * 1000);
    try {
      await navigator.clipboard.writeText(url);
      setText(copySaid, `Copied: ${clock(video.currentTime * 1000)} of round ${shortId(current.round.id)}`);
    } catch {
      // No clipboard (an insecure origin, or refused): show the link to copy by hand.
      setText(copySaid, url);
    }
  });
  play.addEventListener('click', () => {
    play.hidden = true;
    body.dataset.state = 'playing';
    void video.play();
  });

  /** The standings, the tags on the video and the play-by-play at `t`. */
  const paintWords = (loaded: Loaded, t: number, quiet: boolean): void => {
    const pose = loaded.timeline.samples[lastAt(loaded.timeline.samples, t)]?.bots ?? loaded.timeline.samples[0]?.bots;
    const scores = loaded.scores[lastAt(loaded.scores, t)]?.scores ?? [];
    const rows = loaded.seats.map((seat) => {
      const slot = seat.slot;
      const score = scores.find((s) => s.slot === slot);
      const mindList = loaded.minds[slot] ?? [];
      const mind = mindList[lastAt(mindList, t)] ?? null;
      const health = pose?.[slot]?.[4] ?? mind?.health ?? 100;
      const dead = health <= 0 || !!mind?.dead;
      const intents = loaded.intents[slot] ?? [];
      const intent = intents[lastAt(intents, t)] ?? null;
      const rival = mind?.opponentSlot;
      const rivalUp = rival !== undefined && rival !== slot && (pose?.[rival]?.[4] ?? 0) > 0;
      const victim = lastVictimOf(loaded.timeline.events, slot, t);
      return {
        slot,
        kills: score?.kills ?? 0,
        deaths: score?.deaths ?? 0,
        health: dead ? 0 : health,
        dead,
        gun: gunName(mind?.weapon),
        doing: doingWords(intent, {
          dead,
          opponent: rivalUp ? (loaded.names[rival] ?? null) : null,
          lastVictim: victim === null ? null : (loaded.names[victim] ?? null),
        }),
      };
    });
    const order = ranked(rows.map(({ slot, kills, deaths }) => ({ slot, kills, deaths })));
    standings?.paint(rows, order, quiet);

    // Play-by-play, newest at the top.
    const n = lastAt(loaded.lines, t) + 1;
    if (n !== shownLines) {
      const fresh = quiet || shownLines < 0 ? 0 : Math.max(0, n - shownLines);
      const items: HTMLLIElement[] = [];
      for (let i = n - 1; i >= 0 && items.length < PLAY_ROWS; i--) {
        const line = loaded.lines[i]!;
        const li = h('li', `dl-pbp-${line.kind}`);
        if (items.length < fresh) li.classList.add('dl-new');
        const seat = line.slot === null ? null : loaded.seats.find((s) => s.slot === line.slot);
        if (seat) li.style.setProperty('--seat', playerColor(seat.player));
        const text = h('span', 'dl-pbp-text', line.text);
        if (line.aside) text.append(' ', h('span', 'dl-pbp-aside', line.aside));
        li.append(h('span', 'dl-pbp-t', clock(line.t)), h('span', 'dl-pbp-bar'), text);
        items.push(li);
      }
      pbp.replaceChildren(...items);
      shownLines = n;
    }
  };

  const paintFeed = (loaded: Loaded, t: number): void => {
    let shown = 0;
    let answers = 0;
    for (const item of loaded.feed) {
      if (itemStart(item) > t) break;
      shown++;
      if (item.kind !== 'kill') answers += answeredBy(item, t);
    }
    const signature = `${loaded.round.id}:${shown}:${answers}`;
    if (signature === feedSignature) return;
    feedSignature = signature;
    const rows: HTMLLIElement[] = [];
    for (let i = shown - 1; i >= 0 && rows.length < FEED_ROWS; i--)
      rows.push(feedRow(loaded.feed[i]!, t, loaded.names));
    feedList.replaceChildren(...rows);
    feedEmpty.hidden = shown > 0;
  };

  const paintMinds = (loaded: Loaded, t: number): void => {
    const positions = loaded.timeline.samples;
    const at = lastAt(positions, t);
    const pose = at >= 0 ? positions[at]!.bots : positions[0]?.bots;
    const health = pose?.map((bot) => bot[4]) ?? [];
    const samples = loaded.minds.map((list) => list[lastAt(list, t)] ?? null);
    const rooms = cardRooms(samples);
    const scores = loaded.scores[lastAt(loaded.scores, t)]?.scores;
    for (const [slot, mind] of minds.entries()) {
      if (mind.panel.hidden) continue;
      const phases = loaded.phases[slot] ?? [];
      const intents = loaded.intents[slot] ?? [];
      const fields = mindCard(
        {
          t,
          intent: intents[lastAt(intents, t)] ?? null,
          phase: phases[lastAt(phases, t)]?.phase ?? null,
          botVersion: loaded.timeline.round.botVersion,
        },
        slot,
        samples,
        health,
        rooms,
        loaded.names,
      );
      const isJev = roundPlayers(loaded.timeline.round).find((p) => p.slot === slot)?.pilot === 'jev';
      mind.paint(
        fields,
        scores?.find((score) => score.slot === slot)?.kills ?? 0,
        isJev ? jevLine(loaded, slot, t) : '',
      );
    }
  };

  /** The card at the end of a round, while the program holds before the next. */
  const paintEnd = (loaded: Loaded, t: number): void => {
    const ending = !pinned && body.dataset.state === 'playing' && (video.ended || t >= loaded.timeline.durationMs - 60);
    if (endcard.hidden === ending) {
      endcard.hidden = !ending;
      gamePanel.classList.toggle('dl-ending', ending);
    }
    if (!ending || !program) return;
    const index = program.rounds.findIndex((r) => r.id === loaded.round.id);
    const air = onAir(program, serverNow() + shift);
    const left =
      index >= 0 && air?.index === index && !held ? program.rounds[index]!.durationMs - air.offsetMs : Infinity;
    setText(
      endCount,
      held
        ? 'Paused. Press Play for the next round.'
        : left === Infinity || left <= 0
          ? 'Next round coming up'
          : `Next round in ${Math.ceil(left / 1000)}`,
    );
  };

  const frame = (): void => {
    requestAnimationFrame(frame);
    const loaded = current;
    if (!loaded || switching === loaded.round.id) return;
    const t = video.currentTime * 1000;
    const d = loaded.timeline.durationMs;
    map.paint(loaded.timeline.samples, t);
    const jumped = t < lastT || t - lastT > 1500;
    if (jumped || Math.abs(t - wordsAt) >= WORDS_MS) {
      paintWords(loaded, t, jumped || wordsAt === -Infinity);
      wordsAt = t;
    }
    if (hood.open) {
      paintMinds(loaded, t);
      paintFeed(loaded, t);
    }
    paintEnd(loaded, t);
    setText(timeText, clock(t));
    setText(nowText, clock(t));
    const pct = d ? Math.min(100, (t / d) * 100) : 0;
    fill.style.width = `${pct}%`;
    head.style.left = `${pct}%`;
    track.setAttribute('aria-valuenow', String(Math.round(t / 1000)));
    track.setAttribute('aria-valuetext', `${clock(t)} of ${clock(d)}`);
    lastT = t;
  };
  requestAnimationFrame(frame);
  hood.addEventListener('toggle', () => (feedSignature = ''));

  const refresh = async (): Promise<void> => {
    try {
      await fetchManifest();
      await direct();
    } catch (e) {
      if (e instanceof Gated)
        show('gated', 'Not public yet', 'The Dojo is open to its admin for now. Sign in as the admin to watch.');
      else if (!current) show('error', 'Off air', 'The Dojo isn’t answering. Trying again in a minute.');
    }
  };
  void refresh();
  setInterval(() => void refresh(), MANIFEST_MS);
  setInterval(() => {
    if (program && body.dataset.state !== 'gated') void direct();
  }, DIRECTOR_MS);
  video.addEventListener('ended', () => void direct());
  // The stream can fail after it started (switchTo handles a failure while loading): drop the round, and the
  // director loads it again after a pause, at the program's point.
  video.addEventListener('error', () => {
    if (!current || switching) return;
    show('error', 'Lost the signal', 'The video stopped coming through. Trying again in a moment.');
    current = null;
    retryAt = Date.now() + RETRY_MS;
  });
}

/** A Jev bot's latest answer, for its card. */
function jevLine(loaded: Loaded, slot: number, t: number): string {
  // A run that came back counts up an earlier line, so the latest answer is the one answered last, wherever it sits.
  let best: { item: FeedQuestion; n: number; at: number } | null = null;
  for (const item of loaded.feed) {
    if (item.kind !== 'question' || item.slot !== slot) continue;
    const n = answeredBy(item, t);
    const at = n ? item.times[n - 1]! : -1;
    if (n && (!best || at > best.at)) best = { item, n, at };
  }
  if (!best) return 'Jev: no call yet';
  const picks = (best.item.answers[best.n - 1] ?? []).map(pickedText).join(' · ');
  return `Jev, ${ageWords(t - best.at)}: ${best.item.failed ? 'no answer in time' : picks}`;
}

const nameIn = (names: readonly string[], slot: number): string => names[slot] ?? `Bot ${slot + 1}`;

function feedRow(item: FeedItem, t: number, names: readonly string[]): HTMLLIElement {
  const li = h('li', 'dl-line');
  if (item.kind === 'kill') {
    li.classList.add('dl-line-kill');
    li.style.setProperty('--bot', `var(--bot${item.slot + 1})`);
    li.append(
      h('span', 'dl-line-t', clock(item.t)),
      h('span', 'dl-line-text', `${nameIn(names, item.slot)} took out ${nameIn(names, item.victim)}`),
    );
    return li;
  }
  if (item.kind === 'rule') return ruleRow(item, t, names);
  const n = answeredBy(item, t);
  const q: FeedQuestion = item;
  li.classList.add('dl-line-jev');
  li.style.setProperty('--bot', `var(--bot${q.slot + 1})`);
  if (q.failed) li.dataset.status = 'failed';
  const text = h('span', 'dl-line-text');
  const lines = q.answers[Math.max(0, n - 1)] ?? [];
  text.append(
    h('b', 'dl-line-who', nameIn(names, q.slot)),
    ' ',
    tag('jev'),
    ' ',
    h('span', 'dl-line-asked', 'asked Jev'),
  );
  for (const line of lines) {
    const ask = h('span', 'dl-line-ask');
    const picked = line.options.find((o) => o.name === line.picked);
    ask.append(
      h('span', 'dl-line-q', line.label),
      ' ',
      h('b', 'dl-line-pick', q.failed ? 'No answer in time' : pickedText(line)),
      picked && !q.failed ? h('span', 'dl-line-p', ` ${Math.round(picked.p * 100)}%`) : '',
    );
    text.append(ask);
  }
  text.title = lines
    .map(
      (l) =>
        `${l.label}\n${l.options.map((o) => `${o.name === l.picked ? '▸' : '·'} ${o.text || o.name} (${Math.round(o.p * 100)}%)`).join('\n')}`,
    )
    .join('\n\n');
  li.append(
    h('span', 'dl-line-t', clock(q.times[0]!)),
    text,
    h('span', 'dl-line-n', n > 1 ? `×${n}` : ''),
    h('span', 'dl-line-ms', `${Math.round(q.latencies[n - 1] ?? 0)} ms`),
  );
  return li;
}

const tag = (by: 'rule' | 'jev'): HTMLElement => {
  const el = h('span', 'dl-tag', by === 'jev' ? 'Jev' : 'Rule');
  el.dataset.by = by;
  return el;
};

function ruleRow(item: FeedRule, t: number, names: readonly string[]): HTMLLIElement {
  const li = h('li', 'dl-line dl-line-rule');
  li.style.setProperty('--bot', `var(--bot${item.slot + 1})`);
  const n = answeredBy(item, t);
  const text = h('span', 'dl-line-text');
  text.append(
    h('b', 'dl-line-who', nameIn(names, item.slot)),
    ' ',
    tag('rule'),
    ' ',
    h('span', 'dl-line-why', item.trigger),
  );
  if (item.choice) text.append(h('span', 'dl-line-arrow', ' → '), h('span', 'dl-line-do', item.choice));
  li.append(
    h('span', 'dl-line-t', clock(item.times[0]!)),
    text,
    h('span', 'dl-line-n', n > 1 ? `×${n}` : ''),
    h('span', 'dl-line-ms'),
  );
  return li;
}
