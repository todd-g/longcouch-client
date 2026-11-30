/**
 * A game night on the sessions pages: /sessions/<id> and the shared
 * /s/<token> page. Two parts, each drawn only when the night has it:
 *
 *  - the night's snaps and clips as one row, in the order they happened
 *    (the winner's photobooth prints beside the clips people saved), and
 *  - its results (beta): the races, oldest first, each as the scorecard the
 *    room showed (render.ts), with its snap beside the title and a link to
 *    any clip saved during it.
 *
 * Not every game reports results, and only results get snaps, so a night
 * can have any mix of the three; night-plan.ts says which parts show. A click
 * on a snap opens the snap viewer (snap-viewer.ts) to flip through the night's
 * and save them. The winner, on their own page, can take theirs off (the
 * server says who may: can_delete). The server picks one report per race and
 * sends only the verified ones (next-app/convex/sessionResults.ts). Nothing
 * here adds up wins across nights: the readers are still being checked.
 */
import type { BoardEntry } from './board.ts';
import { titleSlug } from './format.ts';
import { clipResults, moments, noun, numbersByGame } from './night-plan.ts';
import { names } from './readers.ts';
import { renderResult } from './render.ts';
import { view } from './view.ts';
import { type ViewerSnap, viewerSnap } from '../snap-viewer.ts';

const clock = (at: number): string => {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

/** A race's snap, as the sessions pages get it: the winner's photobooth shot, behind a short-lived signed URL. */
export interface NightSnap {
  readonly id: string;
  readonly url: string;
  /** The winner's seat (0–3), for the colours. */
  readonly port: number;
  /** This viewer took it, on their own page: they may take it off. */
  readonly can_delete: boolean;
}

/** One race as the sessions pages get it. */
export type NightRace = BoardEntry & { readonly snap?: NightSnap | null };

/** A clip as the sessions pages get it; only its times matter here. */
export interface NightClip {
  /** When it starts: saved this long ago, minus its length (static/clips.js). */
  readonly recorded_at?: string | null;
  readonly duration_ms?: number | null;
}

/** What a night drew. */
export interface NightDrawn {
  /** How many results. */
  readonly results: number;
  /** Each result's game id, oldest first. */
  readonly games: readonly string[];
  /** The night's snaps, in the order they were taken. */
  readonly snaps: readonly ViewerSnap[];
}

export interface NightOptions {
  /** Where the night's snaps and clips go, as one row in time order. Hidden when it has none. */
  readonly moments?: HTMLElement | null;
  /** The night's clips, oldest first. */
  readonly clips?: readonly NightClip[];
  /** Draws `clips[index]` for the row (static/clip-kit.js). */
  readonly clipTile?: (index: number) => HTMLElement;
  /** Where a race's link to `clips[index]` goes. Without it, races don't link their clips. */
  readonly clipHref?: (index: number) => string;
  /** Clips from this computer still uploading: a placeholder each at the row's end. */
  readonly pending?: number;
  /** Opens the snap viewer on `snaps[index]`. Without it, a snap is a link to its photo. */
  readonly view?: (snaps: readonly ViewerSnap[], index: number) => void;
  /** Take a snap off the night (its winner, on the private page). True once it's gone. */
  readonly remove?: (id: string) => Promise<boolean>;
  /** After a snap comes off and the night is drawn again. */
  readonly onChange?: (drawn: NightDrawn) => void;
}

const isSnap = (snap: unknown): snap is NightSnap =>
  typeof snap === 'object' &&
  snap !== null &&
  'id' in snap &&
  typeof snap.id === 'string' &&
  'url' in snap &&
  typeof snap.url === 'string' &&
  snap.url.startsWith('/') &&
  'port' in snap &&
  Number.isInteger(snap.port);

/** How many of these races have a snap the page can show. */
export const snapCount = (races: readonly NightRace[]): number => races.filter((r) => isSnap(r.snap)).length;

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

/** The photo with the place stuck on its corner, as on the room's prints. */
const snapPhoto = (tag: 'a' | 'span', snap: NightSnap, alt: string, place: string): HTMLElement => {
  const photo = make(tag, 'snap-photo');
  if (photo instanceof HTMLAnchorElement) {
    photo.href = snap.url;
    photo.target = '_blank';
    photo.rel = 'noopener';
  }
  const img = make('img', '');
  img.src = snap.url;
  img.alt = alt;
  img.decoding = 'async';
  img.loading = 'lazy';
  photo.append(img);
  if (place) photo.append(make('span', 'print-place', place));
  return photo;
};

/** When a clip was saved: its start plus its length. NaN without a time. */
const savedAt = (clip: NightClip | undefined): number => {
  const start = clip?.recorded_at ? Date.parse(clip.recorded_at) : Number.NaN;
  const length = Number(clip?.duration_ms);
  return start + (Number.isFinite(length) && length > 0 ? length : 0);
};

/** A clip still on its way up, in the clips' own frame. */
const pendingTile = (): HTMLElement => {
  const fig = make('figure', 'clip clip-pending');
  const frame = make('div', 'clip-frame');
  frame.append(make('span', 'clip-pending-words', 'Uploading…'));
  fig.append(frame);
  return fig;
};

/**
 * Fills `list` with the night's races, oldest first: "Race 2 · 8:41 PM",
 * then mode · where · setup, the headline, the scorecard and how it went;
 * with its snap beside the title when it has one, and links to the clips
 * saved during it. Fills `options.moments` with the night's snaps and clips.
 */
export const renderNight = (list: HTMLElement, races: readonly NightRace[], options: NightOptions = {}): NightDrawn => {
  const clips = options.clips ?? [];
  const games = races.map((r) => r.result.game);
  const numbers = numbersByGame(games);
  const raceOfClip = clipResults(
    races.map((r) => r.at),
    clips.map(savedAt),
  );
  // The night's snaps in race order, as the viewer flips through them.
  const snaps: ViewerSnap[] = [];
  const snapTiles = new Map<number, HTMLElement>();
  const opens = (link: HTMLAnchorElement, index: number) => {
    const open = options.view;
    if (!open) return;
    link.addEventListener('click', (e) => {
      // Cmd- or Ctrl-click still opens the photo on its own.
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
      e.preventDefault();
      open(snaps, index);
    });
  };
  const items = races.map((entry, i) => {
    const v = view(entry, names(entry.result.game));
    const title = `${titleSlug(noun(entry.result.game, 1))} ${numbers[i] ?? i + 1}`;
    const item = document.createElement('li');
    item.className = 'night-race result';
    item.id = `race-${i + 1}`;
    const parts: HTMLElement[] = renderResult(v, { heading: 'h3', title });
    const time = clock(entry.at);
    if (time) {
      const at = document.createElement('span');
      at.className = 'night-time';
      at.textContent = time;
      parts[0]?.append(at);
    }
    const snap = isSnap(entry.snap) ? entry.snap : null;
    if (snap) {
      const winner = v.rows.find((r) => r.port === snap.port);
      const name = winner?.name ?? `Player ${snap.port + 1}`;
      const place = winner?.place ?? '';
      const alt = `${name}, ${place || 'the winner'}, ${title.toLowerCase()}`;
      // Beside the title lines, as in the room's results.
      const top = make('div', 'results-top');
      const lines = make('div', 'results-top-lines');
      while (parts[0] && /\bresults-(game|details|headline)\b/.test(parts[0].className)) {
        const line = parts.shift();
        if (line) lines.append(line);
      }
      const index = snaps.length;
      snaps.push(viewerSnap(snap.id, snap.url, v, snap.port));
      const print = make('figure', 'results-photo night-snap');
      print.dataset.port = String(snap.port);
      const photo = snapPhoto('a', snap, alt, place);
      if (photo instanceof HTMLAnchorElement) opens(photo, index);
      print.append(photo);
      const side = make('div', 'night-snap-side');
      side.append(print);
      const takeOff = options.remove;
      if (snap.can_delete && takeOff) {
        const remove = make('button', 'night-snap-remove link', 'Remove photo');
        remove.type = 'button';
        remove.addEventListener('click', async () => {
          if (!window.confirm('Take this photo off this session? Nobody will see it here or on the shared link.'))
            return;
          remove.disabled = true;
          const gone = await takeOff(snap.id).catch(() => false);
          if (gone) {
            const drawn = renderNight(
              list,
              races.map((r) => (r === entry ? { ...r, snap: null } : r)),
              options,
            );
            options.onChange?.(drawn);
          } else remove.disabled = false;
        });
        side.append(remove);
      }
      top.append(lines, side);
      parts.unshift(top);

      // And in the row of the night's snaps and clips.
      const tile = make('a', 'snap');
      tile.href = snap.url;
      tile.target = '_blank';
      tile.rel = 'noopener';
      opens(tile, index);
      tile.dataset.port = String(snap.port);
      tile.title = alt;
      tile.append(
        snapPhoto('span', snap, alt, place),
        make('span', 'snap-name', name),
        make('span', 'snap-game', title),
      );
      const cell = make('div', 'moment moment-snap');
      cell.append(tile);
      snapTiles.set(i, cell);
    }

    // The clips saved during this race.
    const href = options.clipHref;
    const mine = href ? raceOfClip.flatMap((race, c) => (race === i ? [c] : [])) : [];
    if (href && mine.length) {
      const row = make('p', 'night-race-clips');
      for (const c of mine) {
        const start = clips[c]?.recorded_at ? Date.parse(clips[c]?.recorded_at ?? '') : Number.NaN;
        const link = make('a', 'night-race-clip', ['Clip', clock(start)].filter(Boolean).join(' · '));
        link.href = href(c);
        row.append(link);
      }
      parts.push(row);
    }
    item.append(...parts);
    return item;
  });
  list.replaceChildren(...items);

  const row = options.moments;
  if (row) {
    const tile = options.clipTile;
    const order = moments(
      races.map((r, i) => ({ at: r.at, snap: snapTiles.has(i) })),
      tile ? clips.map(savedAt) : [],
    );
    const cells = order.flatMap((m) => {
      const cell = m.kind === 'snap' ? snapTiles.get(m.result) : tile?.(m.clip);
      return cell ? [cell] : [];
    });
    for (let n = 0; n < (options.pending ?? 0); n += 1) cells.push(pendingTile());
    row.replaceChildren(...cells);
    row.hidden = cells.length === 0;
  }
  return { results: items.length, games, snaps };
};
