/*
 * A recorded Mario Tennis set told in plain words (/dojo/live?game=tennis):
 * the play-by-play beside the video and the card at the end of the set.
 *
 * One line per point: who won it and how ("Hard hits a topspin winner
 * crosscourt", "Unfair aces Medium with a NICE serve", "Easy's slice goes
 * into the net"), stamped with the umpire's call after it, the server's
 * score first. A game's last point adds a bold line: who held or broke, and
 * the games. The first line says who serves and how the short set is won.
 * Every line is a moment: clicking it plays its point from just before the
 * serve.
 *
 * Pure: view.ts puts these on screen, tests/ts/dojo-live-tennis-view.test.ts reads them.
 */
import { countWord } from '../story.ts';
import { type Slot, type TennisPoint, type TennisSet, other, statsAt } from './match.ts';
import { type TennisSeat, article, gamesWords, scoreCall, shotWord, shotsWords } from './words.ts';

export interface TennisLine {
  /** When it's said, on the video's clock. */
  t: number;
  /** Where clicking it plays from. */
  from: number;
  /** Who it's about, the one it's about first (their colours). */
  slots: Slot[];
  /** The umpire's call ("30–15", "Deuce", "Game"), or empty. */
  stamp: string;
  text: string;
  /** The rally's strokes, for a point's line. */
  shots?: number;
  /** Games and the set are bold; quiet lines are the set's setup. */
  kind: 'big' | 'line' | 'quiet';
}

/** A rally this long is said on its line. */
export const LONG_RALLY = 4;

/** "Hard hits a topspin winner crosscourt." How a point was won, in a sentence. */
export function pointLine(p: TennisPoint, name: (slot: Slot) => string): string {
  const w = name(p.winner);
  const l = name(other(p.winner));
  const f = p.finish;
  let said: string;
  switch (f.kind) {
    case 'ace':
      said = f.nice ? `${w} aces ${l} with a NICE serve.` : `${w} aces ${l}.`;
      break;
    case 'double-fault':
      said = `${l} double-faults.`;
      break;
    case 'error':
      said =
        f.miss === 'net'
          ? `${l}'s ${shotWord(f.shot)} goes into the net.`
          : `${l}'s ${shotWord(f.shot)} ${f.miss === 'long' ? 'lands long' : 'goes wide'}.`;
      break;
    case 'winner': {
      const where = f.line ? ` ${f.line}` : '';
      const past = f.passing ? ` past ${l} at the net` : '';
      if (f.shot === 'lob') said = `${w} lobs ${l} for a winner.`;
      else if (f.shot === 'smash') said = `${w} smashes a winner${where}.`;
      else if (f.shot === 'drop') said = `${w} wins it with a drop shot${where}.`;
      else if (f.ret) said = `${w} hits a return winner${where}${past}.`;
      else {
        const shot = shotWord(f.shot);
        said = `${w} hits ${article(shot)} ${shot} winner${where}${past}.`;
      }
      break;
    }
    default:
      said = `${w} wins the point.`;
  }
  const saved = p.pressure && p.pressure.slot !== p.winner;
  if (saved && p.ends === 'point') said += p.pressure!.kind === 'match' ? ' Match point saved.' : ' Break point saved.';
  return said;
}

/** "Hard holds serve. Hard leads 2–1." The bold line at the end of a game. */
export function gameLine(
  p: TennisPoint,
  previous: TennisPoint | undefined,
  name: (slot: Slot) => string,
  gamesPerSet: number,
): string {
  const w = name(p.winner);
  const score = gamesWords(p.after.games);
  if (p.ends === 'set') {
    if (p.tiebreak) {
      const [a, b] = p.after.points;
      return `${w} wins the tiebreak ${Math.max(a, b)}–${Math.min(a, b)}. Game, set and match, ${w}: ${score}.`;
    }
    return `Game, set and match, ${w}: ${score}.`;
  }
  const lost = p.before.points[other(p.winner)];
  const held = p.winner === p.server;
  const brokeBack =
    !held &&
    !!previous &&
    previous.ends === 'game' &&
    previous.winner !== previous.server &&
    previous.winner !== p.winner;
  const how = held
    ? lost === 0
      ? `${w} holds serve to love.`
      : `${w} holds serve.`
    : brokeBack
      ? `${w} breaks back.`
      : `${w} breaks ${name(p.server)}'s serve.`;
  const [a, b] = p.after.games;
  if (a === b) return a >= gamesPerSet ? `${how} ${score}: a tiebreak, first to 7 points by 2.` : `${how} ${score}.`;
  return `${how} ${name(a > b ? 0 : 1)} leads ${score}.`;
}

export function tennisPlayByPlay(set: TennisSet, seats: readonly TennisSeat[]): TennisLine[] {
  const name = (slot: Slot): string => seats[slot]?.name ?? `P${slot + 1}`;
  const { round } = set.timeline;
  const lines: TennisLine[] = [];
  const first = set.points[0];
  if (first) {
    const server = first.server;
    lines.push({
      t: 0,
      from: 0,
      slots: [server, other(server)],
      stamp: '',
      text: `${name(server)} serves first, to ${name(other(server))}. A short set: first to ${round.gamesPerSet} games, by 2.`,
      kind: 'quiet',
    });
  }
  for (const p of set.points) {
    lines.push({
      t: p.t,
      from: p.from,
      slots: [p.winner],
      stamp: scoreCall(p),
      text: pointLine(p, name),
      shots: p.strokes.length,
      kind: 'line',
    });
    if (p.ends !== 'point')
      lines.push({
        t: p.t,
        from: p.from,
        slots: [p.winner],
        stamp: '',
        text: gameLine(
          p,
          set.points
            .slice(0, p.n)
            .reverse()
            .find((q) => q.ends !== 'point'),
          name,
          round.gamesPerSet,
        ),
        kind: 'big',
      });
  }
  return lines;
}

export interface Verdict {
  winner: Slot;
  head: string;
  line: string;
  /** Each player, the winner first: games and points. */
  rows: { slot: Slot; right: string }[];
}

/** "Hard wins the set 3–1." and "17 points to 11. The longest rally: 22 shots." */
export function setVerdict(set: TennisSet, seats: readonly TennisSeat[]): Verdict {
  const name = (slot: Slot): string => seats[slot]?.name ?? `P${slot + 1}`;
  const { winner } = set;
  const loser = other(winner);
  const games = set.timeline.result.score;
  const points = set.timeline.result.points;
  const stats = statsAt(set, set.end);
  const nice = stats.nice[0] + stats.nice[1];
  const parts = [
    points[loser] === 0
      ? `${name(winner)} won all ${points[winner]} points.`
      : `${points[winner]} points to ${points[loser]}.`,
    `The longest rally: ${shotsWords(stats.longest)}.`,
  ];
  if (nice) parts.push(`${nice === 1 ? 'One' : capital(countWord(nice))} NICE serve${nice === 1 ? '' : 's'}.`);
  return {
    winner,
    head: `${name(winner)} wins the set ${games[winner]}–${games[loser]}`,
    line: parts.join(' '),
    rows: [winner, loser].map((slot) => ({
      slot,
      right: `${games[slot]} game${games[slot] === 1 ? '' : 's'} · ${points[slot]} point${points[slot] === 1 ? '' : 's'}`,
    })),
  };
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
