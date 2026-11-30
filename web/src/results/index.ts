/**
 * Match results read from game memory: who won, places and per-player stats,
 * one event per match. Exposed as `KNCore.results`.
 *
 * The rollback engine writes each event into the session log as a RESULT
 * entry and hands it to the page as a `kn-result` window event; the lobby
 * shows tonight's results with `board` (beta). Nothing else acts on them. See
 * docs/game-results.md for every address, its source and what was verified.
 */
import { createTonight, nextDayStart, view, type BoardEntry, type BoardView } from './board.ts';
import { createResultsObserver, type ResultsObserver } from './observer.ts';
import { names, READERS } from './readers.ts';
import { renderResult } from './render.ts';
import type { GameReader, ResultEvent } from './types.ts';

export { READERS } from './readers.ts';

export const results = {
  /** How many frames apart the engine polls. */
  everyFrames: 8,
  /** An observer for this game, or null when there's no reader for it. */
  create: (gameId: string | null | undefined, emit: (event: ResultEvent) => void): ResultsObserver | null => {
    const reader = gameId ? READERS[gameId] : undefined;
    return reader ? createResultsObserver(reader, emit) : null;
  },
  /** Display names for a game's modes, places, characters and setup slugs, or null. */
  names,
  /** The reader for a game, or null. The lab (web/src/lab) runs it through `observer` to watch it live. */
  reader: (gameId: string | null | undefined): GameReader | null => (gameId ? (READERS[gameId] ?? null) : null),
  /** The observer `create` builds, for a reader the caller passes (the lab wraps one to see phases and moments). */
  observer: createResultsObserver,
  /** The lobby's results (beta): today's list for a room, and what each one says. */
  board: {
    tonight: createTonight,
    /** When the next day starts (a day runs to 5 in the morning): today's list empties then. */
    nextDay: nextDayStart,
    view: (entry: BoardEntry): BoardView => view(entry, names(entry.result.game)),
    /** One result's nodes (render.ts): the game, details, headline, scorecard and story. */
    render: renderResult,
  },
};

export type { GameNames, MatchResult, Moment, PlayerResult, ResultEvent } from './types.ts';
export type { ResultsObserver } from './observer.ts';
export type { BoardEntry, BoardRow, BoardView, Tonight } from './board.ts';
export type { Card } from './scorecard.ts';
