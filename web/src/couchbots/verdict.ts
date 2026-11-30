/*
 * Who won a round against CouchBots, and what to do next: the words on the
 * round-over card (room-bots.ts draws it). This match only: nothing here
 * keeps a record across rounds or sessions.
 *
 * Pure: no DOM. Exposed as KNCore.couchbots.verdict.
 */
import { raceGap, raceTime } from '../results/format.ts';
import { type CouchBotGame, easier, harder, LEVELS, type Level, levelCopy, levelName } from './levels.ts';

/** You (level null) or a CouchBot, after a round. */
export interface Contender {
  /** The CouchBot's level; null for you. */
  readonly level: Level | null;
  /** GoldenEye: kills. Mario Kart: the place, 1 for first; null when the game didn't rank it. Mario Tennis: games won in the set. */
  readonly score: number | null;
  /** Mario Kart: the finish time in ms; null when it didn't cross the line. */
  readonly timeMs?: number | null | undefined;
}

export interface VerdictInput {
  readonly game: CouchBotGame;
  /** You and the CouchBots, the CouchBots in seat order. Exactly one is you. */
  readonly players: readonly Contender[];
  /** Your name in the standings; "You" when there isn't one. */
  readonly name?: string | null | undefined;
  /** Mario Kart: where it was raced, in words ("Luigi Raceway · 150cc"). Mario Tennis: the court ("Hard Court"). */
  readonly where?: string | null | undefined;
}

/** One row of the standings, best first. */
export interface Standing {
  /** Which of the input's players this is. */
  readonly index: number;
  /** 1 for the best; tied players share a place. */
  readonly place: number;
  readonly you: boolean;
  readonly level: Level | null;
  /** Your name, or "CouchBot · Hard". */
  readonly name: string;
  /** Kills ("5"), games ("6"), the winner's time ("2:21.02"), a gap ("+1.84"), or nothing. */
  readonly score: string;
}

/** A way on from the card. */
export interface NextStep {
  readonly kind: 'harder' | 'again' | 'easier';
  /** "Try Unfair", "Run it back", "Drop to Medium", "Try harder", "Drop a level". */
  readonly label: string;
  /** The level the key's bars show: where it takes them. Null for Run it back, or CouchBots going to different levels. */
  readonly mark: Level | null;
  /** Each CouchBot's level for the next round, in seat order. */
  readonly levels: readonly Level[];
}

export interface Verdict {
  readonly game: CouchBotGame;
  readonly outcome: 'won' | 'lost' | 'tied';
  /** "Round over · Temple", "Race over · Luigi Raceway · 150cc", "Match over · Hard Court". */
  readonly kicker: string;
  /** "You won 5–3.", "CouchBot · Hard won 5–2.", "You finished 1st.", "You won the set 6–4." */
  readonly headline: string;
  /** "Hard's done." after a win; after a loss, what the winner does and one thing to try. */
  readonly sub: string;
  /** The sub-line is a cheer (a win), not advice. */
  readonly cheer: boolean;
  readonly standings: readonly Standing[];
  readonly primary: NextStep;
  readonly secondary: NextStep | null;
  /** A friend's challenge after a round you didn't lose: which level, and the line that offers it. */
  readonly challenge: { readonly level: Level | 'all'; readonly line: string } | null;
  /** Anything else the card says: Mario Kart's next course is the host's to pick; Mario Tennis's rematch. */
  readonly note: string | null;
}

/** After a loss: one thing to try, under what the winner does. */
const TIPS: Readonly<Record<CouchBotGame, string>> = {
  goldeneye: 'Keep moving and use the corners.',
  mk64: 'Save an item for the last lap.',
  'mario-tennis': 'Press A or B early to charge your shot.',
  dkr: 'Change floors when a missile locks on.',
};
const NOTHING_HARDER = "There's nothing harder. Take a bow.";
/** What happens next, under the keys: nothing for GoldenEye, whose next round just starts. */
const NOTES: Readonly<Record<CouchBotGame, string | null>> = {
  goldeneye: null,
  mk64: 'Pick the next course with your controller.',
  'mario-tennis': 'Press A through the results, then pick your player for the next set.',
  // dkr/room.ts presses through the results and picks Icicle Pyramid again.
  dkr: 'The next battle starts by itself.',
};

/** The card's first line: what's over, and where. */
const KICKERS: Readonly<Record<CouchBotGame, (where: string | null) => string>> = {
  goldeneye: () => 'Round over · Temple',
  mk64: (where) => ['Race over', where].filter(Boolean).join(' · '),
  'mario-tennis': (where) => ['Match over', where].filter(Boolean).join(' · '),
  dkr: (where) => ['Battle over', where].filter(Boolean).join(' · '),
};

/** "1st", "2nd", "3rd", "4th". */
const ordinal = (place: number): string =>
  `${place}${place === 1 ? 'st' : place === 2 ? 'nd' : place === 3 ? 'rd' : 'th'}`;

const botName = (level: Level): string => `CouchBot · ${levelName(level)}`;
const rank = (level: Level): number => LEVELS.indexOf(level);
const toughest = (levels: readonly Level[]): Level =>
  levels.reduce((best, level) => (rank(level) > rank(best) ? level : best));
const allSame = (levels: readonly Level[]): Level | null => {
  const [head] = levels;
  return head && levels.every((level) => level === head) ? head : null;
};
const ALL_THREE = ['medium', 'hard', 'unfair'];

/** "Hard's done.", "You beat both.", "You beat all three.", and joy when nothing's harder. */
function cheer(bots: readonly Level[]): string {
  const top = bots.every((level) => level === 'unfair');
  const [only] = bots;
  if (bots.length === 1 && only) return top ? `Unfair's done. ${NOTHING_HARDER}` : `${levelName(only)}'s done.`;
  const beat = bots.length === 2 ? 'You beat both.' : 'You beat all three.';
  return top ? `${beat} ${NOTHING_HARDER}` : beat;
}

/** Every CouchBot a level up (capped at Unfair), or down (stopping at Easy); null when none of them moves. */
function move(bots: readonly Level[], kind: 'harder' | 'easier'): NextStep | null {
  const levels = bots.map((level) => (kind === 'harder' ? harder(level) : easier(level)) ?? level);
  if (levels.every((level, i) => level === bots[i])) return null;
  const to = allSame(levels);
  const label =
    kind === 'harder' ? (to ? `Try ${levelName(to)}` : 'Try harder') : to ? `Drop to ${levelName(to)}` : 'Drop a level';
  return { kind, label, mark: to, levels };
}

function again(bots: readonly Level[]): NextStep {
  return { kind: 'again', label: 'Run it back', mark: null, levels: [...bots] };
}

/** The level a friend's challenge link names: "all" for exactly Medium, Hard and Unfair, else the toughest. */
function challengeLevel(bots: readonly Level[]): Level | 'all' {
  const sorted = [...bots].sort((a, b) => rank(a) - rank(b));
  return sorted.length === 3 && sorted.every((level, i) => level === ALL_THREE[i]) ? 'all' : toughest(bots);
}

/** A player with what ranks them: kills, or a place (unranked racers are last). */
interface Entry {
  readonly index: number;
  readonly player: Contender;
  readonly value: number;
}

/**
 * Who won the round, the standings, and the ways on. GoldenEye ranks by kills
 * (ties share a place); Mario Kart and Diddy Kong Racing by the places the
 * game gave; Mario Tennis by the games won in its one set. A Diddy Kong Racing
 * battle always has four karts, so the game's own computer karts can win it.
 */
export function verdict(input: VerdictInput): Verdict {
  const { game, players } = input;
  const racing = game === 'mk64';
  // Ranked by the game's places, best (1) first.
  const byPlace = racing || game === 'dkr';
  const bots = players.flatMap((player) => (player.level ? [player.level] : []));
  if (players.length - bots.length !== 1) throw Error('A CouchBot round has exactly one of you.');
  if (!bots.length) throw Error('A CouchBot round has at least one CouchBot.');

  const entries: Entry[] = players.map((player, index) => {
    const { score } = player;
    const known = score !== null && Number.isFinite(score);
    return { index, player, value: known ? score : byPlace ? Infinity : 0 };
  });
  // GoldenEye: more kills. Mario Tennis: more games. Mario Kart and Diddy Kong Racing: a lower place.
  const beats = (a: Entry, b: Entry): boolean => (byPlace ? a.value < b.value : a.value > b.value);
  const isYou = (entry: Entry): boolean => entry.player.level === null;
  // Best first; you first among equals.
  entries.sort((a, b) => {
    if (beats(a, b)) return -1;
    if (beats(b, a)) return 1;
    return isYou(a) ? -1 : isYou(b) ? 1 : a.index - b.index;
  });
  const [first, second] = entries;
  const you = entries.find(isYou);
  if (!first || !you) throw Error('A CouchBot round has exactly one of you.');

  const leaderTime = racing ? (first.player.timeMs ?? null) : null;
  const scoreOf = (entry: Entry, row: number): string => {
    if (game === 'dkr') return '';
    if (!racing) return String(entry.value);
    const time = entry.player.timeMs ?? null;
    if (time === null) return '';
    return row === 0 || leaderTime === null ? raceTime(time) : raceGap(Math.max(0, time - leaderTime));
  };
  const standings: Standing[] = entries.map((entry, row) => ({
    index: entry.index,
    place: byPlace
      ? Number.isFinite(entry.value)
        ? entry.value
        : row + 1
      : 1 + entries.filter((other) => beats(other, entry)).length,
    you: isYou(entry),
    level: entry.player.level,
    name: entry.player.level ? botName(entry.player.level) : input.name?.trim() || 'You',
    score: scoreOf(entry, row),
  }));

  // Who won: everyone level with the best. Nobody, when the game ranked nobody.
  const ranked = Number.isFinite(first.value);
  // Diddy Kong Racing: one of the game's own karts came 1st, ahead of everyone here.
  const computerWon = game === 'dkr' && ranked && first.value !== 1;
  const leaders = entries.filter((entry) => !beats(first, entry));
  const winners = leaders.flatMap((entry) => (entry.player.level ? [entry.player.level] : []));
  const outcome: Verdict['outcome'] = !ranked
    ? 'tied'
    : computerWon || winners.length === leaders.length
      ? 'lost'
      : leaders.length === 1
        ? 'won'
        : 'tied';
  const [winner] = winners;
  // In a headline the name stays on one line: "CouchBot · Hard / won 5–2.", never "CouchBot · / Hard won".
  const named = (winners.length === 1 && winner ? botName(winner) : 'The CouchBots').replaceAll(' ', '\u00a0');

  let headline: string;
  if (game === 'dkr') {
    if (!ranked) headline = 'Battle over.';
    else if (computerWon) headline = 'A computer kart won the battle.';
    else if (outcome === 'won') headline = 'You won the battle.';
    else headline = `${named} won the battle.`;
  } else if (racing) {
    if (!ranked) headline = 'Race over.';
    else if (outcome === 'won') headline = 'You finished 1st.';
    else headline = `${named} finished 1st.`;
  } else if (game === 'mario-tennis' && outcome !== 'tied') {
    // One set: the score is the games each side won, the winner's first.
    headline =
      outcome === 'won'
        ? `You won the set ${you.value}–${second?.value ?? 0}.`
        : `${named} won the set ${first.value}–${you.value}.`;
  } else if (outcome === 'won') {
    headline = `You won ${you.value}–${second?.value ?? 0}.`;
  } else if (outcome === 'tied') {
    headline = `Tied ${first.value}–${first.value}.`;
  } else {
    headline = `${named} won ${first.value}–${you.value}.`;
  }

  let sub: string;
  let primary: NextStep;
  let secondary: NextStep | null;
  if (outcome === 'won') {
    sub = cheer(bots);
    const up = move(bots, 'harder');
    primary = up ?? again(bots);
    secondary = up ? again(bots) : null;
  } else if (computerWon) {
    // Nobody here won, so no level is to blame: where you came, and the tip.
    sub = `You finished ${ordinal(you.value)}. ${TIPS[game]}`;
    primary = again(bots);
    secondary = null;
  } else if (outcome === 'lost') {
    sub = `${levelCopy(game, toughest(winners)).tell} ${TIPS[game]}`;
    primary = again(bots);
    secondary = move(bots, 'easier');
  } else {
    sub = ranked ? 'One more to settle it.' : '';
    primary = again(bots);
    secondary = null;
  }

  const level = challengeLevel(bots);
  const challenge =
    outcome === 'lost'
      ? null
      : {
          level,
          line: `Think Dave could beat ${level === 'all' ? 'all three' : levelName(level)}? Send him the challenge. He plays it in his own room.`,
        };

  return {
    game,
    outcome,
    kicker: KICKERS[game](input.where?.trim() || null),
    headline,
    sub,
    cheer: outcome === 'won',
    standings,
    primary,
    secondary,
    challenge,
    note: NOTES[game],
  };
}

/** The way on that changes the CouchBots' level, when it puts them all at one level ("Try Unfair", "Drop to Medium"). */
export function levelStep(result: Verdict): NextStep | null {
  return [result.primary, result.secondary].find((step) => step && step.kind !== 'again' && step.mark) ?? null;
}

/**
 * The way on when the level dialog picks `level` from the card ("What's Unfair
 * like?"): every CouchBot at that level from the next round, as a level step
 * would. Their own level again is Run it back.
 */
export function pickStep(result: Verdict, level: Level): NextStep {
  const bots = [...result.standings].sort((a, b) => a.index - b.index).flatMap((s) => (s.level ? [s.level] : []));
  if (bots.every((bot) => bot === level)) return again(bots);
  const kind = rank(level) < rank(toughest(bots)) ? 'easier' : 'harder';
  const label = kind === 'harder' ? `Try ${levelName(level)}` : `Drop to ${levelName(level)}`;
  return { kind, label, mark: level, levels: bots.map(() => level) };
}
