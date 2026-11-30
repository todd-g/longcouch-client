/*
 * "Think you can beat the CouchBots? Jump in" on the Dojo (/dojo/live), for
 * the game on show (GoldenEye 007, or Mario Kart 64 at ?game=mk64). The
 * line shows up four ways: a block on the stage, a bar pinned to the bottom
 * once the stage scrolls away (always there on a phone's width), the card at
 * the end of each round, and "Play this one" on each standings row. Every
 * Jump in ([data-jump], naming the level to start on) opens one sheet: one
 * CouchBot at a level you pick, or all three at once.
 *
 * How a level plays ([data-how], naming it: the level strip, each standings
 * row's name, and the sheet's "What's the difference?") opens the CouchBots'
 * level dialog (couchbots/explain.ts) there, in the game on show. Its "Play
 * against Hard" comes back here: the sheet at that level.
 *
 * The links follow the challenge contract the front door and the lobby share:
 * /start?couchbot=<level>&couchbot_game=<game> signs you in and seats the
 * CouchBots in your room. A phone or tablet can't host the game, so there the
 * sheet sends you the /couchbot link to open on a laptop instead.
 */
import { openLevels } from '../../couchbots/explain.ts';
import { type CouchBotGame, type Level, gameName, levelCopy, levelName, parseLevel } from '../../couchbots/levels.ts';
import { picker } from '../../couchbots/marks.ts';

/** One CouchBot at a level, or all three at once (`all`: Medium, Hard and Unfair). */
export type Pick = Level | 'all';

/** Where Jump in goes: sign in, then the room with the CouchBots seated, in this game. */
export const startUrl = (pick: Pick, game: CouchBotGame = 'goldeneye'): string =>
  `/start?couchbot=${pick}&couchbot_game=${game}`;

/** The public link to send yourself (it redirects to startUrl). */
export const shareUrl = (origin: string, pick: Pick, game: CouchBotGame = 'goldeneye'): string =>
  `${origin}/couchbot/${pick}?game=${game}`;

export interface Device {
  /** Has a touch screen, or only one. */
  coarse: boolean;
  /** Has a mouse or trackpad. */
  fine: boolean;
  wasm: boolean;
  rtc: boolean;
}

/**
 * Whether this device can host a CouchBot game: a mouse or trackpad, and the
 * emulator's and the room's parts. A phone or tablet (touch only) or an old
 * browser can't, whatever the window's width (front/gate/join.js, front/home/home.js).
 */
export const playsHere = (d: Device): boolean => !(d.coarse && !d.fine) && d.wasm && d.rtc;

export function thisDevice(): Device {
  const query = (q: string): boolean => {
    try {
      return matchMedia(q).matches;
    } catch {
      return false;
    }
  };
  return {
    coarse: query('(any-pointer: coarse)'),
    fine: query('(any-pointer: fine)'),
    wasm: typeof WebAssembly === 'object',
    rtc: typeof RTCPeerConnection === 'function',
  };
}

declare global {
  interface Window {
    LCStats?: { track?: (name: string, props?: Record<string, string>) => void };
  }
}
const track = (name: string, props: Record<string, string>): void => window.LCStats?.track?.(name, props);

const $ = <T extends HTMLElement>(id: string, type: new () => T): T => {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`#${id} missing`);
  return el;
};

export interface JumpIn {
  open(level: Level, from: string): void;
}

/** Wires every [data-jump] on the page to the sheet, and the pinned bar to the stage, for `game`. */
export function mountJumpIn(
  watch: { stage: HTMLElement; panel: HTMLElement },
  game: CouchBotGame = 'goldeneye',
): JumpIn {
  const plays = playsHere(thisDevice());
  document.body.dataset.plays = String(plays);
  const sheet = $('dl-sheet', HTMLDialogElement);
  const picks = $('dl-picker', HTMLElement);
  const says = $('dl-pick-says', HTMLElement);
  const playPick = $('dl-play-pick', HTMLAnchorElement);
  const sendPick = $('dl-send-pick', HTMLButtonElement);
  const playAll = $('dl-play-all', HTMLAnchorElement);
  const sendAll = $('dl-send-all', HTMLButtonElement);
  const bar = $('dl-jumpbar', HTMLElement);

  // SAFETY: picker() is the shared module's markup, built from our own constants; nothing from a viewer goes in.
  picks.innerHTML = picker('hard', { name: 'dl-level', label: 'Pick a CouchBot level' });
  let pick: Level = 'hard';
  const setPick = (level: Level): void => {
    pick = level;
    const radio = picks.querySelector<HTMLInputElement>(`input[value="${level}"]`);
    if (radio) radio.checked = true;
    playPick.href = startUrl(level, game);
    playPick.textContent = `Play CouchBot · ${levelName(level)}`;
    says.textContent = levelCopy(game, level).tell;
    sendPick.textContent = 'Send yourself the link';
  };
  picks.addEventListener('change', (e) => {
    const level = parseLevel(e.target instanceof HTMLInputElement ? e.target.value : null);
    if (level) setPick(level);
  });
  playAll.href = startUrl('all', game);

  const open = (level: Level, from: string): void => {
    setPick(level);
    sendAll.textContent = 'Send yourself this one';
    track('dojo_jump_in', { from, level, game });
    if (!sheet.open) sheet.showModal();
  };
  /**
   * The level dialog at `level`, in this game. Its "Play against" opens the sheet at the level shown
   * or, from the sheet, picks it there. The dialog's game switch is only for reading.
   */
  const explain = (level: Level, from: string): void => {
    track('dojo_levels', { from, level, game });
    openLevels({
      level,
      game,
      onPick: (shown) => (from === 'sheet' ? setPick(shown) : open(shown, 'levels')),
    });
  };
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const how = target?.closest<HTMLElement>('[data-how]');
    if (how) {
      e.preventDefault();
      explain(parseLevel(how.dataset.how) ?? pick, how.dataset.howFrom ?? 'page');
      return;
    }
    const button = target?.closest<HTMLElement>('[data-jump]');
    if (!button) return;
    e.preventDefault();
    open(parseLevel(button.dataset.jump) ?? 'hard', button.dataset.jumpFrom ?? 'page');
  });
  $('dl-sheet-x', HTMLButtonElement).addEventListener('click', () => sheet.close());
  // A click on the backdrop (the dialog itself, outside its box) closes it.
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) sheet.close();
  });
  playPick.addEventListener('click', () => track('dojo_play', { pick, how: 'here', game }));
  playAll.addEventListener('click', () => track('dojo_play', { pick: 'all', how: 'here', game }));

  /** Send the link to a laptop: the phone's share sheet, else the clipboard, else the link itself. */
  const send = async (button: HTMLButtonElement, what: Pick): Promise<void> => {
    const url = shareUrl(location.origin, what, game);
    const title = what === 'all' ? 'Play three CouchBots at once' : `Play CouchBot · ${levelName(what)}`;
    track('dojo_play', { pick: what, how: 'send', game });
    if (navigator.share) {
      try {
        await navigator.share({
          title,
          text: `${title}, in ${gameName(game)} on Long Couch. Open it on a laptop.`,
          url,
        });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      button.textContent = 'Link copied';
    } catch {
      button.textContent = url.replace(/^https?:\/\//, '');
    }
  };
  sendPick.addEventListener('click', () => void send(sendPick, pick));
  sendAll.addEventListener('click', () => void send(sendAll, 'all'));

  // The bar: once the stage and the challenge panel are both out of view. A phone's width keeps it pinned (CSS).
  const narrow = matchMedia('(max-width: 720px)');
  const seen = new Map<Element, boolean>();
  const setBar = (): void => {
    const show = narrow.matches || ![...seen.values()].some(Boolean);
    bar.classList.toggle('dl-show', show);
    bar.inert = !show;
  };
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) seen.set(entry.target, entry.isIntersecting);
    setBar();
  });
  io.observe(watch.stage);
  io.observe(watch.panel);
  narrow.addEventListener('change', setBar);
  setBar();

  return { open };
}
