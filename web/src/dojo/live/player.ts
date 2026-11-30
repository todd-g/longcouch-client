/*
 * Plays a Dojo channel (/dojo/live) the way GoldenEye's does (page.ts): the
 * manifest says which rounds are on the program (channel.ts schedule), the
 * clock says where in it we are, the same for every viewer (channel.ts onAir),
 * and after each round the program holds for ROUND_GAP_MS on the end card. A
 * director checks once a second that the video is the round on air, at about
 * the right moment, and fixes it if not; a late joiner starts mid-round.
 *
 * Pause and the progress bar take this viewer off the live point (a replay);
 * Back to live drops it. A moment link (`?round=<id>&t=<seconds>`, moment.ts)
 * pins the page to that round, paused at that second, until Back to live.
 *
 * What's game-specific comes from a PlayerGame: loading a round's timeline,
 * drawing it at the video's own time every frame, and the words. The Mario
 * Kart and Mario Tennis channels (kart/view.ts, tennis/view.ts) play through
 * this; the game's own moments (a tennis point) replay through the Channel it returns. GoldenEye's page.ts still
 * has its own copy of the same director, written first.
 */
import { authHeaders } from '../ui/account.ts';
import { byId, h, setText } from '../ui/dom.ts';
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
import { type Moment, momentUrl, parseMoment, resolveMoment, shortId } from './moment.ts';
import { playerColor } from './standings.ts';

const DIRECTOR_MS = 1000;
const DRIFT_MS = 2500;
const MANIFEST_MS = 60_000;
const BREAK_MS = ROUND_GAP_MS;
const CACHE = 3;
const RETRY_MS = 5000;

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** m:ss of the video. */
export const videoClock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

class Gated extends Error {}

async function fetchAuthed(url: string): Promise<Response> {
  const response = await fetch(url, { headers: await authHeaders(), cache: 'no-store' });
  if (response.status === 401 || response.status === 403) throw new Gated();
  if (!response.ok) throw new Error(`${url} ${response.status}`);
  return response;
}

/** A tick on the progress bar: a moment worth finding again. */
export interface Tick {
  t: number;
  player: number;
  title: string;
}

export interface PlayerGame<T, L> {
  /** The channel's API root, like '/api/dojo/live/mk64'. */
  api: string;
  /** The channel's own query on this page ('game=mk64'), kept on Back to live and on moment links. */
  game: 'mk64' | 'tennis' | 'dkr';
  /** What the page calls a round: "race". */
  word: string;
  /** An empty channel's card. */
  empty: { k: string; say: string };
  /** Whether a fetched timeline is one this game can play (its schema check). */
  isTimeline: (value: unknown) => value is T;
  /** The round's checked timeline, read once into what the page draws. */
  load(round: ManifestRound, timeline: T): L;
  durationMs(loaded: L): number;
  /** A round is on screen: draw what doesn't change while it plays (and its end card). */
  setRound(loaded: L): void;
  /** Every animation frame, at `t` ms into the video. `quiet`: it got here by a seek, a loop or a new round. */
  paint(loaded: L, t: number, quiet: boolean): void;
  ticks(loaded: L): Tick[];
}

interface Held<L> {
  round: ManifestRound;
  loaded: L;
  url: string;
}

export interface Channel {
  /**
   * Play from `ms` into the round on screen, a replay: a point's "Watch again". Unlike a click on
   * the progress bar it plays even from a pause or a linked moment.
   */
  replay(ms: number): void;
}

export function playChannel<T, L>(game: PlayerGame<T, L>): Channel {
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
  const endText = byId('dl-end-time', HTMLElement);
  const nowText = byId('dl-now-time', HTMLElement);
  const roundId = byId('dl-round-id', HTMLElement);
  const recorded = byId('dl-recorded', HTMLElement);
  const copy = byId('dl-copy', HTMLButtonElement);
  const copySaid = byId('dl-copy-said', HTMLElement);
  const momentPlay = byId('dl-moment-play', HTMLButtonElement);
  const endcard = byId('dl-endcard', HTMLElement);
  const endCount = byId('dl-ec-count', HTMLElement);
  const gamePanel = byId('dl-screen', HTMLElement);
  const Word = game.word.charAt(0).toUpperCase() + game.word.slice(1);
  const here = `${location.pathname}?game=${game.game}`;

  let all: Manifest | null = null;
  let program: Manifest | null = null;
  let skew = 0; // server clock − ours
  let shift = 0; // where this viewer is relative to the live point; 0 is live
  let held = false;
  let pinned: Moment | null = parseMoment(location.search);
  let current: Held<L> | null = null;
  let switching: string | null = null;
  let retryAt = 0;
  let lastT = -1;
  let fresh = true;
  const cache = new Map<string, Promise<Held<L>>>();

  const serverNow = (): number => Date.now() + skew;
  const fileUrl = (round: ManifestRound, path: string): string =>
    `${game.api}/rounds/${round.id}/${path.split('/').pop()}`;

  const show = (state: string, k: string, say: string): void => {
    body.dataset.state = state;
    setText(card.k, k);
    setText(card.say, say);
  };

  const fetchManifest = async (): Promise<void> => {
    const sent = Date.now();
    const response = await fetchAuthed(`${game.api}/manifest`);
    const answer: { manifest?: unknown; serverNow?: unknown } = await response.json();
    if (typeof answer.serverNow === 'number') skew = answer.serverNow + (Date.now() - sent) / 2 - Date.now();
    all = isManifest(answer.manifest) ? playable(answer.manifest) : null;
    program = all ? schedule(all) : null;
  };

  const load = async (round: ManifestRound): Promise<Held<L>> => {
    const timeline: unknown = await (await fetchAuthed(fileUrl(round, round.timeline))).json();
    if (!game.isTimeline(timeline)) throw new Error(`${round.id}: not a timeline this channel can play`);
    return { round, loaded: game.load(round, timeline), url: fileUrl(round, round.video) };
  };

  const cached = (round: ManifestRound): Promise<Held<L>> => {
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
    let delta = target - ((((serverNow() - program.epochMs) % total) + total) % total);
    if (delta > total / 2) delta -= total;
    if (delta < -total / 2) delta += total;
    shift = Math.abs(delta) < DRIFT_MS ? 0 : delta;
  };

  const resetOverlays = (now: Held<L>): void => {
    game.setRound(now.loaded);
    const d = game.durationMs(now.loaded);
    setText(endText, videoClock(d));
    track.setAttribute('aria-valuemax', String(Math.round(d / 1000)));
    ticks.replaceChildren(
      ...game.ticks(now.loaded).map((tick) => {
        const el = h('span', 'dl-tick');
        el.style.left = `${Math.min(100, (tick.t / d) * 100)}%`;
        el.style.setProperty('--seat', playerColor(tick.player));
        el.title = tick.title;
        return el;
      }),
    );
    setText(roundId, `${Word} ${shortId(now.round.id)}`);
    roundId.title = now.round.id;
    setText(recorded, `recorded ${DATE.format(new Date(now.round.recordedAt))}`);
    setText(copySaid, '');
    lastT = -1;
    fresh = true;
  };

  const switchTo = async (round: ManifestRound, how: { startMs?: number; preroll?: boolean } = {}): Promise<void> => {
    if (switching === round.id) return;
    switching = round.id;
    if (!current) show('loading', 'Tuning in', `Loading the ${game.word} on air.`);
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
      const want = wanted();
      if (want && !want.ended && program?.rounds[want.index]?.id === round.id) video.currentTime = want.offsetMs / 1000;
      if (held) return;
      await video.play().catch((error: Error) => {
        if (error.name !== 'NotAllowedError') return;
        show('paused', 'Ready', 'Your browser wants a tap before it plays video.');
        play.hidden = false;
      });
    } catch (e) {
      if (e instanceof Gated)
        show('gated', 'Not public yet', 'The Dojo is open to its admin for now. Sign in as the admin to watch.');
      else {
        show('error', 'Lost the signal', `This ${game.word} didn’t load. Trying again in a moment.`);
        cache.delete(round.id);
        if (current?.round.id === round.id) current = null;
        retryAt = Date.now() + RETRY_MS;
      }
    } finally {
      if (switching === round.id) switching = null;
    }
  };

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
        : `${Word} ${index + 1} of ${program.rounds.length} · Recorded ${day}`,
    );
  };

  const holdMoment = async (moment: Moment): Promise<void> => {
    if (!all) return;
    const found = resolveMoment(all, moment);
    if (!found.ok) {
      updateLiveUi();
      show(
        'missing',
        'That moment has rolled off',
        `${Word} ${shortId(moment.round)} isn’t on the channel any more. Back to live shows what’s on now.`,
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
    if (held) return updateProgramText();
    const want = wanted();
    if (!want) {
      show('empty', game.empty.k, game.empty.say);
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
    if (want.offsetMs > (round.durationMs - BREAK_MS) / 2) void cached(upNext).catch(() => {});
    updateProgramText();
  };

  /** Move this viewer by whole rounds, measured on the director's own clock. */
  const step = (by: number): void => {
    if (!program) return;
    const air = onAir(program, serverNow() + shift);
    if (!air) return;
    const n = program.rounds.length;
    const move = by < 0 && air.offsetMs > 5000 ? 0 : by;
    const target = roundStart(program.rounds, (((air.index + move) % n) + n) % n);
    const at = roundStart(program.rounds, air.index) + air.offsetMs;
    const total = programMs(program.rounds);
    let delta = target - at;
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
      history.replaceState(null, '', here);
      if (body.dataset.state !== 'playing') body.dataset.state = 'loading';
    }
    void direct();
  });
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

  const seek = (ms: number): void => {
    if (!current || body.dataset.state !== 'playing') return;
    const d = game.durationMs(current.loaded);
    video.currentTime = Math.max(0, Math.min(d - 200, ms)) / 1000;
    if (pinned) return;
    realign();
    if (!held && video.paused) void video.play().catch(() => {});
    updateLiveUi();
  };
  track.addEventListener('click', (e) => {
    if (!current) return;
    const box = track.getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * game.durationMs(current.loaded));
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
    const url = momentUrl(location.origin, current.round.id, video.currentTime * 1000, game.game);
    try {
      await navigator.clipboard.writeText(url);
      setText(copySaid, `Copied: ${videoClock(video.currentTime * 1000)} of ${game.word} ${shortId(current.round.id)}`);
    } catch {
      setText(copySaid, url);
    }
  });
  play.addEventListener('click', () => {
    play.hidden = true;
    body.dataset.state = 'playing';
    void video.play();
  });

  /** The card at the end of a round, while the program holds before the next. */
  const paintEnd = (now: Held<L>, t: number): void => {
    const d = game.durationMs(now.loaded);
    const ending = !pinned && body.dataset.state === 'playing' && (video.ended || t >= d - 60);
    if (endcard.hidden === ending) {
      endcard.hidden = !ending;
      gamePanel.classList.toggle('dl-ending', ending);
    }
    if (!ending || !program) return;
    const index = program.rounds.findIndex((r) => r.id === now.round.id);
    const air = onAir(program, serverNow() + shift);
    const left =
      index >= 0 && air?.index === index && !held ? program.rounds[index]!.durationMs - air.offsetMs : Infinity;
    setText(
      endCount,
      held
        ? `Paused. Press Play for the next ${game.word}.`
        : left === Infinity || left <= 0
          ? `Next ${game.word} coming up`
          : `Next ${game.word} in ${Math.ceil(left / 1000)}`,
    );
  };

  const frame = (): void => {
    requestAnimationFrame(frame);
    const now = current;
    if (!now || switching === now.round.id) return;
    const t = video.currentTime * 1000;
    const d = game.durationMs(now.loaded);
    const jumped = fresh || t < lastT || t - lastT > 1500;
    game.paint(now.loaded, t, jumped);
    fresh = false;
    paintEnd(now, t);
    setText(nowText, videoClock(t));
    const pct = d ? Math.min(100, (t / d) * 100) : 0;
    fill.style.width = `${pct}%`;
    head.style.left = `${pct}%`;
    track.setAttribute('aria-valuenow', String(Math.round(t / 1000)));
    track.setAttribute('aria-valuetext', `${videoClock(t)} of ${videoClock(d)}`);
    lastT = t;
  };
  requestAnimationFrame(frame);

  const refresh = async (): Promise<void> => {
    try {
      await fetchManifest();
      if (!program?.rounds.length && !pinned) show('empty', game.empty.k, game.empty.say);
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
  video.addEventListener('error', () => {
    if (!current || switching) return;
    show('error', 'Lost the signal', 'The video stopped coming through. Trying again in a moment.');
    current = null;
    retryAt = Date.now() + RETRY_MS;
  });
  const replay = (ms: number): void => {
    if (!current || body.dataset.state !== 'playing') return;
    held = false;
    seek(ms);
    if (video.paused) void video.play().catch(() => {});
    updateLiveUi();
  };
  return { replay };
}
