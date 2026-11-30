/**
 * Mario Tennis (USA). There is no decomp: addresses come from GameShark codes
 * and the derailleur project, and were checked by RAM diffing on the USA ROM.
 * Verified for singles and doubles exhibitions (docs/game-results.md), with
 * the court and character ids read off the game's own select screens.
 *
 * The game keeps no "match over" flag that we found. A match is over when one
 * side's sets reach the sets needed to win; points and games reset to zero at
 * the end of every set, so "in play" is any point or game on the board.
 */
import type { Mem } from '../memory.ts';
import { bestPlaced, IDLE, PLAY } from '../reading.ts';
import type { GameNames, GameReader, PlayerResult } from '../types.ts';

const GAME_TYPE = 0x80065248; // u32: 0 tournament, 3 exhibition, 4/7 tiebreak; others are minigames
const DOUBLES = 0x8006524f; // u8
const COURT = 0x80065240; // u8, set when the court is confirmed
const SETS = 0x80065243; // u8: sets in the match (1, 3 or 5)
const GAMES_PER_SET = 0x80065244; // u8: 2 or 6
const SLOT_PLAYER = 0x80065234; // u8[4]: court slot -> player number
const SLOT_CONTROL = 0x80065238; // u8[4]: court slot -> controller port, 0xFF = CPU
const CHARACTER = 0x80065214; // u32[4] by player number
const POINTS = 0x8015344a; // u8[2] by side: 0, 15, 30, 40, then advantage (tiebreaks count raw)
const GAMES = 0x8015344d; // u8[2] games in the current set
const SETS_WON = 0x8015344f; // u8[2]
const SET_HISTORY = 0x801534fe; // u8[2] per set: games each side won
// Match stats are u16[4] by court slot, one per player as MATCH RESULTS shows
// them; in singles slots 0 and 1 are the two sides.
const ACES = 0x80153454;
const DOUBLE_FAULTS = 0x8015345c;
const RETURN_WINNERS = 0x80153464;
const SMASH_WINNERS = 0x8015346c;
const CPU = 0xff;

const TYPES = new Map<number, string>([
  [0, 'tournament'],
  [3, 'exhibition'],
  [4, 'tiebreak-5'],
  [7, 'tiebreak-7'],
]);
/** The four courts a new save offers; the unlockable ones are left unnamed. */
const COURTS = ['hard', 'clay', 'grass', 'composition'] as const;
/** Character ids; 0x00-0x0C and 0x0F were matched to the Player Select models, the rest are derailleur's. */
const CHARACTERS = [
  'yoshi',
  'peach',
  'mario',
  'bowser',
  'boo',
  'donkey-kong',
  'baby-mario',
  'toad',
  'waluigi',
  'wario',
  'luigi',
  'daisy',
  'birdo',
  'shy-guy',
  'donkey-kong-jr',
  'paratroopa',
  'alex',
  'harry',
  'kate',
  'nina',
] as const;

const names: GameNames = {
  game: 'Mario Tennis',
  modes: {
    exhibition: 'Exhibition',
    'exhibition-doubles': 'Exhibition (doubles)',
    tournament: 'Tournament',
    'tournament-doubles': 'Tournament (doubles)',
    'tiebreak-5': 'Tiebreak (5 points)',
    'tiebreak-5-doubles': 'Tiebreak (5 points, doubles)',
    'tiebreak-7': 'Tiebreak (7 points)',
    'tiebreak-7-doubles': 'Tiebreak (7 points, doubles)',
  },
  where: { hard: 'Hard Court', clay: 'Clay Court', grass: 'Grass Court', composition: 'Composition Court' },
  characters: {
    yoshi: 'Yoshi',
    peach: 'Peach',
    mario: 'Mario',
    bowser: 'Bowser',
    boo: 'Boo',
    'donkey-kong': 'Donkey Kong',
    'baby-mario': 'Baby Mario',
    toad: 'Toad',
    waluigi: 'Waluigi',
    wario: 'Wario',
    luigi: 'Luigi',
    daisy: 'Daisy',
    birdo: 'Birdo',
    'shy-guy': 'Shy Guy',
    'donkey-kong-jr': 'Donkey Kong Jr.',
    paratroopa: 'Paratroopa',
    alex: 'Alex',
    harry: 'Harry',
    kate: 'Kate',
    nina: 'Nina',
  },
  moments: { point: 'Point', game: 'Game', set: 'Set', ace: 'Ace', 'double-fault': 'Double fault' },
};

type Side = 0 | 1;
const SIDES = [0, 1] as const;
const other = (s: Side): Side => (s === 0 ? 1 : 0);

/** Court slots in play: 2 in singles, 4 in doubles. Slots 0 and 2 play side 0, 1 and 3 side 1. */
const slotsOf = (mem: Mem): number[] => (mem.u8(DOUBLES) === 1 ? [0, 1, 2, 3] : [0, 1]);
const sideOf = (slot: number): Side => (slot % 2 === 0 ? 0 : 1);
/** The controller port in a court slot, or null for a CPU. */
const portOf = (mem: Mem, slot: number): number | null => {
  const port = mem.u8(SLOT_CONTROL + slot);
  return port === CPU || port > 3 ? null : port;
};

/** One side's scoreboard. */
interface Board {
  readonly points: number;
  readonly games: number;
  readonly sets: number;
}
const ZERO: Board = { points: 0, games: 0, sets: 0 };
const board = (mem: Mem, s: Side): Board => ({
  points: mem.u8(POINTS + s),
  games: mem.u8(GAMES + s),
  sets: mem.u8(SETS_WON + s),
});
/** One court slot's ace and double-fault counters, which the timeline follows. */
interface Serves {
  readonly aces: number;
  readonly faults: number;
}
const serves = (mem: Mem, slot: number): Serves => ({
  aces: mem.u16(ACES + 2 * slot),
  faults: mem.u16(DOUBLE_FAULTS + 2 * slot),
});
const recall = (seen: Map<string, number>, s: Side): Board | null => {
  const points = seen.get(`p${s}`);
  if (points === undefined) return null;
  return { points, games: seen.get(`g${s}`) ?? 0, sets: seen.get(`s${s}`) ?? 0 };
};
const recallServes = (seen: Map<string, number>, slot: number): Serves => ({
  aces: seen.get(`a${slot}`) ?? 0,
  faults: seen.get(`f${slot}`) ?? 0,
});
const keep = (seen: Map<string, number>, s: Side, b: Board) => {
  seen.set(`p${s}`, b.points);
  seen.set(`g${s}`, b.games);
  seen.set(`s${s}`, b.sets);
};
const keepServes = (seen: Map<string, number>, slot: number, v: Serves) => {
  seen.set(`a${slot}`, v.aces);
  seen.set(`f${slot}`, v.faults);
};
/** Court, sets, games per set, doubles, then each court slot's character. */
const setupOf = (mem: Mem): number[] => {
  const characters = slotsOf(mem).map((slot) => mem.u32(CHARACTER + 4 * mem.u8(SLOT_PLAYER + slot)));
  return [mem.u8(COURT), mem.u8(SETS), mem.u8(GAMES_PER_SET), mem.u8(DOUBLES), ...characters];
};
/** The board of a match that has just had its first point (an empty board reads as idle). */
const firstPoint = ([a, b]: readonly [Board, Board], counters: readonly Serves[]) =>
  a.games + b.games + a.sets + b.sets === 0 &&
  a.points + b.points === 1 &&
  counters.reduce((sum, v) => sum + v.aces + v.faults, 0) <= 1;

export const tennis: GameReader = {
  game: 'mario-tennis',
  names,
  // `lb v1, %lo(sets_won)(v1)` in the scoring code.
  signature: [
    [0x800ef664, 0x3c038015],
    [0x800ef668, 0x8063344f],
  ],
  observe: (mem) => {
    const type = TYPES.get(mem.u32(GAME_TYPE));
    const sets = mem.u8(SETS);
    if (!type || (sets !== 1 && sets !== 3 && sets !== 5)) return IDLE;
    const toWin = (sets + 1) >> 1;
    const won = [mem.u8(SETS_WON), mem.u8(SETS_WON + 1)] as const;
    const side = won[0] >= toWin ? 0 : won[1] >= toWin ? 1 : -1;
    if (side < 0) {
      const live = mem.u8(POINTS) + mem.u8(POINTS + 1) + mem.u8(GAMES) + mem.u8(GAMES + 1);
      return live > 0 && won[0] < toWin && won[1] < toWin ? PLAY : IDLE;
    }

    const played = Math.min(won[0] + won[1], sets);
    const history = [...Array(played).keys()].map(
      (k) => [mem.u8(SET_HISTORY + 2 * k), mem.u8(SET_HISTORY + 2 * k + 1)] as const,
    );
    const doubles = mem.u8(DOUBLES) === 1;
    const players: PlayerResult[] = [];
    for (const slot of slotsOf(mem)) {
      const port = portOf(mem, slot);
      if (port === null) continue;
      const s = sideOf(slot);
      players.push({
        port,
        place: s === side ? 1 : 2,
        team: doubles ? s : null,
        character: CHARACTERS[mem.u32(CHARACTER + 4 * mem.u8(SLOT_PLAYER + slot))] ?? null,
        // Sets and games are the side's; the rest are this player's own.
        stats: {
          sets: won[s],
          games: history.reduce((sum, h) => sum + h[s], 0),
          aces: mem.u16(ACES + 2 * slot),
          doubleFaults: mem.u16(DOUBLE_FAULTS + 2 * slot),
          returnWinners: mem.u16(RETURN_WINNERS + 2 * slot),
          smashWinners: mem.u16(SMASH_WINNERS + 2 * slot),
        },
      });
    }
    players.sort((a, b) => a.port - b.port);
    return {
      phase: 'final',
      result: {
        game: 'mario-tennis',
        mode: doubles ? `${type}-doubles` : type,
        verified: type === 'exhibition',
        where: COURTS[mem.u8(COURT)] ?? null,
        setup: { sets, gamesPerSet: mem.u8(GAMES_PER_SET) },
        players,
        winners: bestPlaced(players),
        summary: history.map((h) => h.join('-')).join(' '),
      },
    };
  },
  // Points, games and sets from the scoreboard bytes, aces and double faults
  // from each court slot's match-stat counters. For points, games and sets
  // `by` is the side's human (the first one in doubles), null when the side is
  // the CPU; for aces and double faults it is the server's port. The first
  // poll takes the baseline. A new match that began without this one
  // finishing (quit, then another) shows as the sets, games or stat counters
  // going back, or a different court, sets setting or player.
  watch: (mem, seen, emit) => {
    const slots = slotsOf(mem);
    const ports = slots.map((slot) => portOf(mem, slot));
    // Each side's first human port, in slot order (ports is indexed by slot).
    const lead = SIDES.map((s) => ports.find((p, slot) => p !== null && sideOf(slot) === s) ?? null);
    const now = [board(mem, 0), board(mem, 1)] as const;
    const counters = slots.map((slot) => serves(mem, slot));
    const was0 = recall(seen, 0);
    const was1 = recall(seen, 1);
    const wasCounters = slots.map((slot) => recallServes(seen, slot));
    // What the match is: court, sets setting and who is playing.
    const match = setupOf(mem);
    if (was0 && was1) {
      const was = [was0, was1] as const;
      const setWon = SIDES.some((s) => now[s].sets > was[s].sets);
      const back =
        SIDES.some((s) => now[s].sets < was[s].sets || (now[s].games < was[s].games && !setWon)) ||
        slots.some((k) => counters[k]!.aces < wasCounters[k]!.aces || counters[k]!.faults < wasCounters[k]!.faults);
      if (back || match.some((v, k) => seen.get(`m${k}`) !== v)) return 'restart';
    }
    match.forEach((v, k) => seen.set(`m${k}`, v));
    for (const s of SIDES) keep(seen, s, now[s]);
    for (const slot of slots) keepServes(seen, slot, counters[slot]!);
    // The first poll is a baseline, unless it shows the match's very first point.
    const first = !(was0 && was1) && firstPoint(now, counters);
    const was: readonly [Board, Board] | null = was0 && was1 ? [was0, was1] : first ? [ZERO, ZERO] : null;
    if (!was) return;
    const before = first ? slots.map(() => ({ aces: 0, faults: 0 })) : wasCounters;
    for (const s of SIDES) {
      const o = other(s);
      const by = lead[s] ?? null;
      const wonSet = now[s].sets > was[s].sets;
      const wonGame = wonSet || now[s].games > was[s].games;
      const otherWon = now[o].sets > was[o].sets || now[o].games > was[o].games;
      // A point: this side's points went up, it took the game, or the other
      // side's advantage went back to deuce.
      if (wonGame || now[s].points > was[s].points || (now[o].points < was[o].points && !otherWon)) {
        emit({ kind: 'point', by, on: null, n: null });
      }
      for (const slot of slots.filter((k) => sideOf(k) === s)) {
        const server = ports[slot] ?? null;
        for (let k = before[slot]!.aces; k < counters[slot]!.aces; k++)
          emit({ kind: 'ace', by: server, on: null, n: null });
        for (let k = before[slot]!.faults; k < counters[slot]!.faults; k++)
          emit({ kind: 'double-fault', by: server, on: null, n: null });
      }
      if (wonGame) emit({ kind: 'game', by, on: null, n: null });
      if (wonSet) {
        const set = now[s].sets + now[o].sets - 1;
        emit({ kind: 'set', by, on: null, n: mem.u8(SET_HISTORY + 2 * set + s) });
      }
    }
  },
};
