/*
 * The room's keys helper: the keyboard guide in a modal dialog. The room
 * opens it once by itself as a short tutorial for a keyboard player (no
 * controller) whose ROM is ready, and any time from Keys in the toolbar or
 * the lobby. Picking a layout saves it and the room re-reads the keymap
 * (onChange), so a switch works mid-game. "Using a controller?" crosses to
 * the room's controller panel (onController).
 */
import { gameById } from './layouts.ts';
import { type Guide, type GuideOptions, mountGuide } from './guide.ts';
import type { Layout } from './layouts.ts';

export interface HelperOptions {
  readonly gameId?: string | null;
  /** First time: says what this is for, and ends with "I'm ready". */
  readonly tutorial?: boolean;
  readonly onChange?: (layout: Layout) => void;
  readonly onClose?: () => void;
  /** "Using a controller?": the helper closes, then this opens the room's controller panel. */
  readonly onController?: () => void;
}

export interface Helper {
  close(): void;
}

let open: Helper | null = null;

export function openHelper(options: HelperOptions = {}): Helper {
  open?.close();
  const tutorial = !!options.tutorial;
  const game = gameById(options.gameId);

  const dialog = document.createElement('dialog');
  dialog.className = 'kk-dialog';
  dialog.setAttribute('aria-labelledby', 'kk-dialog-title');

  const head = document.createElement('header');
  head.className = 'kk-dialog-head';
  const title = document.createElement('h2');
  title.id = 'kk-dialog-title';
  title.className = 'kk-dialog-title';
  title.textContent = tutorial ? 'Learn your keys' : 'Your keys';
  const sub = document.createElement('p');
  sub.className = 'kk-dialog-sub';
  sub.textContent = tutorial
    ? `No controller? Pick a layout${game ? ` for ${game.short}` : ''} and try each key before the game starts.`
    : 'Switch layouts any time. The game uses the new keys straight away.';
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'kk-dialog-x';
  x.setAttribute('aria-label', 'Close');
  x.textContent = '×';
  head.append(title, sub, x);

  const body = document.createElement('div');
  body.className = 'kk-dialog-body';

  const foot = document.createElement('footer');
  foot.className = 'kk-dialog-foot';
  const hint = document.createElement('p');
  hint.className = 'kk-dialog-hint';
  // Opened from Keys, they already know where it lives.
  hint.textContent = tutorial ? 'Find this again under Keys in the toolbar.' : '';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'kk-dialog-done';
  done.textContent = tutorial ? 'I’m ready' : 'Done';
  const onController = options.onController;
  const toPad = onController ? document.createElement('button') : null;
  if (toPad) {
    toPad.type = 'button';
    toPad.className = 'kk-dialog-across';
    toPad.textContent = 'Using a controller?';
  }
  foot.append(...(toPad ? [toPad] : []), hint, done);

  dialog.append(head, body, foot);
  document.body.append(dialog);

  const guideOptions: GuideOptions = {
    gameId: options.gameId ?? null,
    // Light the button rather than focus it: Space is a game key (fire, drift),
    // and on a focused button it would close the helper mid-try.
    onDrillDone: () => done.classList.add('kk-ready'),
  };
  if (options.onChange) guideOptions.onChange = options.onChange;
  let guide: Guide | null = mountGuide(body, guideOptions);

  const helper: Helper = {
    close: () => {
      if (!guide) return;
      guide.destroy();
      guide = null;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (open === helper) open = null;
      options.onClose?.();
    },
  };
  open = helper;

  x.addEventListener('click', helper.close);
  toPad?.addEventListener('click', () => {
    helper.close();
    onController?.();
  });
  done.addEventListener('click', helper.close);
  // Escape closes; so does a click on the backdrop.
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    helper.close();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) helper.close();
  });

  dialog.showModal();
  // Keys go to the guide, not to a focused button.
  body.querySelector<HTMLElement>('.kk-stage')?.focus({ preventScroll: true });
  return helper;
}
