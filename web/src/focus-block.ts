/*
 * The game window lost focus (another app, another window, the address bar),
 * so the browser stops passing the player's controller and keys to the game:
 * document.hasFocus() gates gamepad reads, and key events go elsewhere. The
 * game keeps running for everyone else. This says so, dead centre over the
 * game, until they click back in.
 *
 * The rollback engine decides (netplay-rollback.js, _markControlsFocusLost /
 * _restoreControlsFocus) and play.js passes it on through `set`. A click
 * anywhere on it is the click that brings focus back: the engine's
 * capture-phase pointerdown handler restores the controls, then calls
 * set(false). A blur shorter than SHOW_AFTER_MS (a permission bubble, a
 * quick alt-tab and back) never shows it.
 */

const SHOW_AFTER_MS = 250;

let root: HTMLElement | null = null;
let timer = 0;

// The toolbar's controller (play.css --tb-icon-pad).
const PAD_PATH =
  'M7 7h10a5 5 0 0 1 4.9 6l-.8 4a2.6 2.6 0 0 1-4.6 1.1L14.8 16H9.2l-1.7 2.1A2.6 2.6 0 0 1 2.9 17l-.8-4A5 5 0 0 1 7 7zm0 3v1.5H5.5v1.5H7v1.5h1.5V13H10v-1.5H8.5V10H7zm9.5 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm-2 2a1 1 0 1 0 0 2 1 1 0 0 0 0-2z';
const SVG = 'http://www.w3.org/2000/svg';

const padIcon = (): SVGSVGElement => {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', PAD_PATH);
  svg.append(path);
  return svg;
};

const build = (): HTMLElement => {
  const el = document.createElement('div');
  el.id = 'focus-block';
  el.className = 'focus-block';
  el.hidden = true;
  el.setAttribute('role', 'alert');

  const card = document.createElement('div');
  card.className = 'focus-block-card';

  const icon = document.createElement('span');
  icon.className = 'focus-block-icon';
  icon.append(padIcon());

  const title = document.createElement('p');
  title.className = 'focus-block-title';
  title.textContent = 'Click to keep playing';

  const line = document.createElement('p');
  line.className = 'focus-block-line';
  line.textContent = 'You clicked outside this window, so your controller and keys aren’t reaching the game.';

  const note = document.createElement('p');
  note.className = 'focus-block-note';
  note.textContent = 'The game is still going. Click anywhere here to jump back in.';

  card.append(icon, title, line, note);
  el.append(card);
  // The engine's pointerdown handler (capture) restores the controls first;
  // this only makes sure the window itself has focus again.
  el.addEventListener('click', () => {
    try {
      window.focus();
    } catch {
      /* nothing more to do: the engine's handler already ran */
    }
  });
  document.body.append(el);
  return el;
};

/** Lost (true) or back (false). Showing waits a moment; hiding is at once. */
export function set(lost: boolean): void {
  clearTimeout(timer);
  if (!lost) {
    if (root) root.hidden = true;
    return;
  }
  timer = window.setTimeout(() => {
    // Back already (the blur was brief): nothing to say.
    if (document.hasFocus()) return;
    root ??= build();
    root.hidden = false;
  }, SHOW_AFTER_MS);
}

export const focusBlock = { set };
