/**
 * What one result says, as the room and the sessions pages show it: the
 * lines, the scorecard and a little of how it went, from a result and the
 * seat names taken when it came in (board.ts keeps the room's list). A port
 * a CouchBot played is "CouchBot · Hard", at the level kept with the result.
 * Free of Effect, so the sessions pages' bundle (results-entry.ts) stays small.
 */
import { type Level, levelName, parseLevel } from '../couchbots/levels.ts';
import type { BoardEntry } from './board.ts';
import { count, names, ordinal, titleSlug } from './format.ts';
import { keyStat, scorecard, type Card } from './scorecard.ts';
import { storyLines } from './story.ts';
import type { GameNames } from './types.ts';

/** A CouchBot's name in a result: "CouchBot · Hard". */
export const botName = (level: Level): string => `CouchBot · ${levelName(level)}`;

export interface BoardRow {
  readonly port: number;
  /** "1st", "2nd"; empty when the game didn't rank them. */
  readonly place: string;
  readonly name: string;
  /** The CouchBot's level, when a CouchBot played this port; null for a person. */
  readonly bot: Level | null;
  /** Who they played as, when the reader knows it. */
  readonly character: string | null;
  /** The stat that matters for this game: "2:28.85", "DNF", "5 kills · 2 deaths". */
  readonly stat: string | null;
  /** First place, and one of the people who got it. */
  readonly won: boolean;
}

export interface BoardView {
  readonly key: string;
  readonly at: number;
  readonly verified: boolean;
  /** "Mario Kart 64". */
  readonly game: string;
  /** "Koopa Troopa Beach", when the reader knows it. */
  readonly where: string | null;
  /** Mode, where and setup: ["VS", "Koopa Troopa Beach", "150cc"]. */
  readonly details: readonly string[];
  /** "Dave won." or what the scorecard can say ("Dave won by 0.17 seconds."). Null when nobody was ranked. */
  readonly headline: string | null;
  /** The headline in a few words for tonight's short list: "Dave won", "Dave and Sam tied". */
  readonly brief: string;
  /** The game's own score line ("6-4 3-6 7-5"), when it has one. */
  readonly score: string | null;
  /** Best place first; unranked players last. */
  readonly rows: readonly BoardRow[];
  /** The result as its sport writes it up (scorecard.ts). */
  readonly card: Card;
  /** A little of how it went, from the timeline (story.ts): at most three lines, often none, minus what the card shows. */
  readonly story: readonly string[];
}

/** Setup words that need their setting named to make sense alone ("Medium" → "Items: Medium"). */
const LABELLED = new Map([
  ['items', 'Items'],
  ['teamAttack', 'Team attack'],
]);

const setupValue = (key: string, value: string | number, table: GameNames | null): string => {
  if (typeof value === 'string') {
    const word = table?.setup?.[key]?.[value] ?? titleSlug(value);
    const label = LABELLED.get(key);
    return label ? `${label}: ${word}` : word;
  }
  if (key === 'cc') return `${value}cc`;
  if (key === 'race') return `Race ${value} of 4`;
  if (key === 'minutes') return `${value} min`;
  if (key === 'stocks') return count(value, 'stock', 'stocks');
  if (key === 'sets') return value === 1 ? '1 set' : `Best of ${value} sets`;
  if (key === 'gamesPerSet') return count(value, 'game', 'games') + ' a set';
  if (key === 'par') return `Par ${value}`;
  const words = titleSlug(key.replace(/([a-z])([A-Z])/g, '$1-$2')).toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}: ${value}`;
};

/** What the lobby shows for one result. */
export const view = (entry: BoardEntry, table: GameNames | null): BoardView => {
  const { result } = entry;
  const botOf = (port: number): Level | null => parseLevel(entry.bots?.[String(port)]);
  const seatName = (port: number): string => {
    const bot = botOf(port);
    return bot ? botName(bot) : entry.seats[String(port)] || `Player ${port + 1}`;
  };
  const where = result.where ? (table?.where?.[result.where] ?? titleSlug(result.where)) : null;
  const details = [
    table?.modes[result.mode] ?? titleSlug(result.mode),
    ...(where ? [where] : []),
    ...Object.entries(result.setup ?? {}).map(([k, v]) => setupValue(k, v, table)),
  ].filter(Boolean);

  const winners = result.players.filter((p) => result.winners.includes(p.port) && p.place !== null);
  const best = winners[0]?.place ?? null;
  const winnerNames = names(winners.map((p) => seatName(p.port)));
  const oneTeam = winners.length > 1 && winners.every((p) => p.team !== null && p.team === winners[0]!.team);
  const tied = winners.length > 1 && !oneTeam;
  const card = scorecard(result, seatName, table, botOf);
  let headline: string | null = null;
  let brief = '';
  if (best === 1) {
    headline = tied ? `${winnerNames} tied for 1st.` : (card.headline ?? `${winnerNames} won.`);
    brief = tied ? `${winnerNames} tied` : `${winnerNames} won`;
  } else if (best !== null) {
    headline = `No one beat the computer. ${winnerNames} came in ${ordinal(best)}.`;
    brief = `Computer won, ${winnerNames} ${ordinal(best)}`;
  }

  const rows = [...result.players]
    .sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity) || a.port - b.port)
    .map((p): BoardRow => ({
      port: p.port,
      place: p.place === null ? '' : ordinal(p.place),
      name: seatName(p.port),
      bot: botOf(p.port),
      character: p.character ? (table?.characters?.[p.character] ?? titleSlug(p.character)) : null,
      stat: keyStat(p),
      won: p.place === 1 && result.winners.includes(p.port),
    }));

  return {
    key: entry.key,
    at: entry.at,
    verified: result.verified,
    game: table?.game ?? titleSlug(result.game),
    where,
    details,
    headline,
    brief,
    score: result.summary || null,
    rows,
    card: card.card,
    story: storyLines(result, seatName, 3, card.omit),
  };
};
