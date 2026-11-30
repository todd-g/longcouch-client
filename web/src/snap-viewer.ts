/**
 * One snap, big: the print on the dim, and a bar under it to flip through the
 * others, save this one, or close. The room (play.js: the lobby's snaps row
 * and the toolbar's holder) and a night's page (results/night.ts: the snaps
 * row and the print beside each race) open the same viewer.
 *
 * What it shows is what Save photo downloads: the print (snap-print.ts),
 * drawn once per snap a visit. Until it's drawn, or if it can't be, the
 * plain photo stands in. The styles are in web/static/results.css
 * (.snap-view), which both pages load. Exposed as `KNCore.snapViewer` and
 * `KNResults.snapViewer`.
 */
import type { PrintInfo } from './snap-print.ts';
import type { BoardView } from './results/view.ts';

export interface ViewerSnap extends PrintInfo {
  /** Which snap: the result's key. */
  readonly key: string;
  /** The alt text and the dialog's name: "Todd, 1st, Mario Kart 64, Royal Raceway, 2:21.02". */
  readonly about: string;
  /** The saved file's name. */
  readonly file: string;
  /** The game's name, for a tile under the print. */
  readonly game: string;
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * A result's snap, as the viewer and the print take it: who's in it, their
 * number, the game. `port` is the seat the photo is of, when the snap says
 * (a night's page: players' reports can disagree on the winner); else the
 * result's winner.
 */
export const viewerSnap = (key: string, photo: string, view: BoardView, port?: number): ViewerSnap => {
  const winner = port === undefined ? view.rows.find((r) => r.won) : view.rows.find((r) => r.port === port);
  const name = winner?.name || 'The winner';
  return {
    key,
    photo,
    name,
    port: winner && Number.isInteger(winner.port) ? winner.port : null,
    place: winner?.place || null,
    stat: winner?.stat || null,
    lines: [view.game, ...view.details],
    at: view.at,
    about: [`${name}, ${winner?.place || 'winner'}`, view.game, view.where, winner?.stat].filter(Boolean).join(', '),
    file: `longcouch-${slug(name) || 'winner'}-${slug(view.game) || 'snap'}.jpg`,
    game: view.game,
  };
};

export interface ViewerOptions {
  /** Draws a snap's print (snap-print.ts renderPrint). Without it, the photo is shown and saved as is. */
  readonly print?: (info: PrintInfo) => Promise<Blob | null>;
  /** Classes for Save photo and Close, in the page's own buttons. */
  readonly classes?: { readonly save?: string; readonly close?: string };
  /** Called as the viewer opens, and when it has closed (Esc, Close, a click outside). */
  readonly onOpen?: () => void;
  readonly onClose?: () => void;
}

export interface SnapViewer {
  /** Opens on `snaps[index]`, or moves to it if already open. */
  readonly open: (snaps: readonly ViewerSnap[], index: number) => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
}

const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
};

export const createSnapViewer = (options: ViewerOptions = {}): SnapViewer => {
  // Each print, drawn once: an object URL for the picture and for Save.
  const prints = new Map<string, Promise<string>>();
  const printOf = (snap: ViewerSnap): Promise<string> => {
    let url = prints.get(snap.key);
    if (!url) {
      const draw = options.print;
      url = (draw ? draw(snap) : Promise.resolve(null))
        .then((blob) => (blob ? URL.createObjectURL(blob) : snap.photo))
        .catch(() => snap.photo);
      prints.set(snap.key, url);
    }
    return url;
  };

  let snaps: readonly ViewerSnap[] = [];
  let at = 0;
  let parts: {
    dialog: HTMLDialogElement;
    img: HTMLImageElement;
    pos: HTMLElement;
    prev: HTMLButtonElement;
    next: HTMLButtonElement;
    save: HTMLAnchorElement;
    close: HTMLButtonElement;
  } | null = null;

  const show = (i: number) => {
    const snap = snaps[i];
    if (!snap || !parts) return;
    at = i;
    const { dialog, img, pos, prev, next, save } = parts;
    img.alt = snap.about;
    dialog.setAttribute('aria-label', `Snap: ${snap.about}`);
    save.download = snap.file;
    save.removeAttribute('href');
    save.setAttribute('aria-disabled', 'true');
    // The photo until its print is drawn, so the dialog never opens empty.
    if (!img.getAttribute('src') || !prints.has(snap.key)) img.src = snap.photo;
    void printOf(snap).then((url) => {
      if (snaps[at]?.key !== snap.key) return;
      img.src = url;
      save.href = url;
      save.removeAttribute('aria-disabled');
    });
    const many = snaps.length > 1;
    pos.textContent = many ? `${i + 1} of ${snaps.length}` : '';
    prev.hidden = !many;
    next.hidden = !many;
    prev.disabled = i === 0;
    next.disabled = i === snaps.length - 1;
  };

  const build = () => {
    const dialog = make('dialog', 'snap-view');
    dialog.setAttribute('aria-label', 'Snap');
    const img = make('img', 'snap-view-print');
    img.alt = '';
    const bar = make('div', 'snap-view-bar');
    const prev = make('button', 'snap-view-step', '←');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Previous snap');
    const pos = make('span', 'snap-view-pos');
    const next = make('button', 'snap-view-step', '→');
    next.type = 'button';
    next.setAttribute('aria-label', 'Next snap');
    const save = make('a', options.classes?.save ?? 'snap-view-save', 'Save photo');
    const close = make('button', options.classes?.close ?? 'snap-view-close', 'Close');
    close.type = 'button';
    bar.append(prev, pos, next, make('span', 'snap-view-spacer'), save, close);
    dialog.append(img, bar);
    document.body.append(dialog);

    // Esc, Close, and a click outside the print all close it.
    dialog.addEventListener('close', () => options.onClose?.());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' && at > 0) show(at - 1);
      else if (e.key === 'ArrowRight' && at < snaps.length - 1) show(at + 1);
    });
    close.addEventListener('click', () => dialog.close());
    prev.addEventListener('click', () => show(at - 1));
    next.addEventListener('click', () => show(at + 1));
    return { dialog, img, pos, prev, next, save, close };
  };

  return {
    open: (list, index) => {
      if (!list[index]) return;
      parts ??= build();
      snaps = list;
      show(index);
      if (parts.dialog.open || !parts.dialog.showModal) return;
      options.onOpen?.();
      parts.dialog.showModal();
      parts.close.focus();
    },
    close: () => parts?.dialog.close(),
    isOpen: () => !!parts?.dialog.open,
  };
};
