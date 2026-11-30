/*
 * Parts of the Dojo page (/dojo/live) every channel shares: what each level
 * does, the level marks on the page's own copy, the map key's fold, and the
 * games nav. GoldenEye's page.ts, Mario Kart's kart/view.ts and Mario
 * Tennis's tennis/view.ts each call them.
 */
import { type CouchBotGame, LEVELS, levelCopy, levelName } from '../../couchbots/levels.ts';
import { bars, face } from '../../couchbots/marks.ts';
import { authHeaders } from '../ui/account.ts';
import { h } from '../ui/dom.ts';
import { type RoundChannel, isManifest, playable } from './channel.ts';

/**
 * Which channel the page plays: `?game=mk64` is Mario Kart's, `?game=tennis` Mario Tennis's (or its
 * CouchBot game id, `mario-tennis`), `?game=dkr` Diddy Kong Racing's; anything else is GoldenEye's.
 */
export function liveGame(search: string): RoundChannel {
  const game = new URLSearchParams(search).get('game')?.trim().toLowerCase();
  if (game === 'mario-tennis') return 'tennis';
  return game === 'mk64' || game === 'tennis' || game === 'dkr' ? game : 'goldeneye';
}

/**
 * The games nav: the channel on show marked current, and "Coming soon" on a
 * channel ([data-channel]) only while it has no round to play.
 */
export function markGames(game: RoundChannel): void {
  document.body.dataset.game = game;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('.dl-games a[data-game]'))
    if (link.dataset.game === game) {
      link.setAttribute('aria-current', 'page');
      // A phone's nav scrolls on its own: bring the game on show into view.
      const nav = link.parentElement;
      if (nav && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = link.offsetLeft - nav.offsetLeft - 16;
    } else link.removeAttribute('aria-current');
  for (const soon of document.querySelectorAll<HTMLElement>('.dl-soon[data-channel]'))
    void (async () => {
      try {
        const response = await fetch(`/api/dojo/live/${soon.dataset.channel}/manifest`, {
          headers: await authHeaders(),
          cache: 'no-store',
        });
        const answer: { manifest?: unknown } = response.ok ? await response.json() : {};
        soon.hidden = isManifest(answer.manifest) && playable(answer.manifest).rounds.length > 0;
      } catch {
        soon.hidden = false;
      }
    })();
}

/** The level cards: what each level does in this game, from the shared CouchBot copy, and how it plays. */
export function paintLadder(host: HTMLElement, game: CouchBotGame): void {
  host.replaceChildren(
    ...LEVELS.map((level) => {
      const copy = levelCopy(game, level);
      const card = h('article', `dl-level cb-heat${level === 'unfair' ? ' dl-level-unfair' : ''}`);
      const head = h('header', 'dl-level-head');
      const name = h('h3', '', level === 'unfair' ? '' : levelName(level));
      if (level === 'unfair') name.append(h('span', 'cb-stamp', levelName(level)));
      // SAFETY: face() and bars() are the shared module's SVG from our own constants.
      head.insertAdjacentHTML('afterbegin', `<span class="dl-level-face">${face(level)}</span>`);
      head.append(name);
      head.insertAdjacentHTML('beforeend', bars(level));
      const more = h('ul');
      more.append(...copy.more.map((line) => h('li', '', line)));
      const play = h('button', 'dl-level-play', `Play CouchBot · ${levelName(level)}`);
      play.type = 'button';
      play.dataset.jump = level;
      play.dataset.jumpFrom = 'levels';
      // How it plays: the level dialog, at this level (jump.ts).
      const how = h('button', 'dl-level-how', game === 'mk64' ? 'How it drives' : 'How it plays');
      how.type = 'button';
      how.dataset.how = level;
      how.dataset.howFrom = 'levels';
      how.append(h('span', 'dl-sr', `: ${levelName(level)}`));
      const acts = h('div', 'dl-level-acts');
      acts.append(play, how);
      card.append(head, h('p', 'dl-level-tell', copy.tell), more, acts);
      return card;
    }),
  );
}

/** The marks on the page's own copy: [data-face] and [data-bars] name a level. */
export function paintMarks(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-face]'))
    // SAFETY: face() and bars() are the shared module's SVG from our own constants.
    el.innerHTML = face(LEVELS.find((l) => l === el.dataset.face) ?? 'medium');
  for (const el of document.querySelectorAll<HTMLElement>('[data-bars]'))
    el.innerHTML = bars(LEVELS.find((l) => l === el.dataset.bars) ?? 'medium');
}

/** The map key folds behind its button beside the game; Escape folds it again. */
export function wireMapKey(panel: HTMLElement, toggle: HTMLButtonElement): void {
  const showKey = (open: boolean): void => toggle.setAttribute('aria-expanded', String(open));
  toggle.addEventListener('click', () => showKey(toggle.getAttribute('aria-expanded') !== 'true'));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      showKey(false);
      toggle.focus();
    }
  });
}
