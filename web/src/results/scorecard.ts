/**
 * Each game's result the way its sport writes it up: a race classification,
 * a tennis box score, a fight card, a match scoreboard, a golf leaderboard.
 * Not comparable across games on purpose; each card has only the columns
 * its game reports.
 *
 * Pure: every cell is already a string here, so the lobby (play.js
 * renderResults) only lays them out. Seat names come from the seats taken
 * when the result came in; characters from the reader's display names.
 * A card can say a better headline than "Sam won." ("Sam won by 0.17
 * seconds.") and which story lines (story.ts) it already shows.
 */
import type { Level } from '../couchbots/levels.ts';
import { clockTime, count, matchClock, names, ordinal, raceGap, raceTime, titleSlug } from './format.ts';
import type { StoryKind } from './story.ts';
import type { GameNames, MatchResult, Moment, PlayerResult } from './types.ts';

/** Who sat where: a seat's name, what the reader calls their character, and a CouchBot's level. */
interface Who {
  readonly port: number;
  readonly name: string;
  readonly character: string | null;
  /** The CouchBot's level, when a CouchBot played this port (render.ts draws its bars). */
  readonly bot?: Level | null;
}

// ---------------------------------------------------------------- Race

export interface RaceDriverRow extends Who {
  readonly kind: 'driver';
  /** "1"; empty when the game didn't place them. */
  readonly pos: string;
  /** Total time, "2:57.50", or "DNF". */
  readonly time: string;
  /** Behind the best time among the people playing, "+2.77"; null for the best and for DNFs. */
  readonly gap: string | null;
  /** Their best lap, "0:57.31", when it's known. */
  readonly bestLap: string | null;
  /** That best lap is the fastest one anybody drove that's known (CPUs included). */
  readonly fastest: boolean;
  readonly dnf: boolean;
  readonly won: boolean;
}
/** Computer racers who finished between (or ahead of) the people playing, as one row. */
export interface RaceComputerRow {
  readonly kind: 'computers';
  /** "2" or "2–5". */
  readonly pos: string;
  /** "Computer" or "4 computer racers". */
  readonly label: string;
}
export interface CupRow extends Who {
  /** Place among all eight drivers, "2nd". */
  readonly place: string;
  /** "15". */
  readonly points: string;
}
export interface RaceCard {
  readonly kind: 'race';
  readonly rows: readonly (RaceDriverRow | RaceComputerRow)[];
  /** Any best lap to show: when none is known, the column is left out. */
  readonly bestLaps: boolean;
  /** Grand Prix: the cup after this race. */
  readonly cup: { readonly title: string; readonly rows: readonly CupRow[] } | null;
}

// ---------------------------------------------------------------- Battle

export interface BattleRow extends Who {
  /** Balloons left, 0-3. */
  readonly balloons: number;
  /** "Last kart standing", "Out at 1:42", "Out". */
  readonly status: string;
  readonly won: boolean;
}
export interface BattleCard {
  readonly kind: 'battle';
  /** Balloons a kart starts with. */
  readonly balloonsMax: number;
  readonly rows: readonly BattleRow[];
}

// ---------------------------------------------------------------- Tennis

export interface TennisSide {
  readonly ports: readonly number[];
  /** "Sam", "Dave & Ann", or "Computer". */
  readonly name: string;
  /** "Luigi", "Mario & Peach", or null. */
  readonly character: string | null;
  /** Three letters for the stat table's head: "SAM", "D/A", "CPU". */
  readonly code: string;
  /** Games this side won in each set: ["6", "3", "7"]. */
  readonly games: readonly string[];
  /** Whether this side took each set. */
  readonly tookSet: readonly boolean[];
  /** Sets won, "2". */
  readonly sets: string;
  readonly won: boolean;
}
export interface TennisCard {
  readonly kind: 'tennis';
  /** Set column heads: ["1", "2", "3"]. */
  readonly setLabels: readonly string[];
  /** Always two: the side listed first in the game's score, then the other. */
  readonly sides: readonly [TennisSide, TennisSide];
  /** Aces, double faults, winners: one value per side ("–" when the game doesn't say). */
  readonly stats: readonly { readonly label: string; readonly values: readonly [string, string] }[];
}

// ---------------------------------------------------------------- Fight

export interface FightRow extends Who {
  readonly place: string;
  /** Stock matches: stocks left and stocks each fighter started with. */
  readonly stocks: { readonly left: number; readonly of: number } | null;
  readonly kos: string;
  readonly falls: string;
  readonly sds: string;
  /** Damage dealt, "412%". */
  readonly damage: string;
  /** Time matches: KOs minus falls, "+3", "0", "−1". */
  readonly score: string | null;
  readonly won: boolean;
}
export interface KoLine {
  /** Match clock, "1:42". */
  readonly at: string;
  /** "Sam knocked out Todd", "Todd fell", "Todd self-destructed". */
  readonly text: string;
  /** The fallen fighter's damage just before, "142%"; empty when unknown. */
  readonly percent: string;
  /** Port of the fighter the line starts with, for the seat colour: the one who scored it, or who fell. Null for a computer. */
  readonly port: number | null;
}
export interface FightCard {
  readonly kind: 'fight';
  readonly stock: boolean;
  readonly rows: readonly FightRow[];
  /** Every KO in order, from the timeline. Empty without one. */
  readonly kos: readonly KoLine[];
}

// ---------------------------------------------------------------- Shooter

export interface ShooterRow extends Who {
  readonly place: string;
  readonly kills: string;
  readonly deaths: string;
  readonly suicides: string;
  readonly score: string;
  /** Flag Tag: time holding the flag, "1:05". */
  readonly flag: string | null;
  readonly won: boolean;
}
export interface KillGrid {
  /** Players in seat order, each with a three-letter code for the column heads. */
  readonly players: readonly (Who & { readonly code: string })[];
  /** cells[i][j]: kills by players[i] on players[j]; the diagonal is suicides. "" for none. */
  readonly cells: readonly (readonly string[])[];
}
/** One player on the game's own awards page. */
export interface ShooterAwardRow extends Who {
  /** The awards the results screen gave them, in its order: ["Most Professional", "Longest Innings"]. */
  readonly awards: readonly string[];
  /** Their weapon of choice, "D5K Deutsche", or null. */
  readonly weapon: string | null;
}
/** Shooting numbers, a column per player in seat order. */
export interface ShootingTable {
  readonly players: readonly (Who & { readonly code: string })[];
  /** "Accuracy" ["34%", "–"], "Headshots" ["5", "0"]... */
  readonly rows: readonly { readonly label: string; readonly title: string; readonly values: readonly string[] }[];
}
export interface ShooterCard {
  readonly kind: 'shooter';
  readonly rows: readonly ShooterRow[];
  /** Who killed whom, when the timeline has every kill (three players or more). */
  readonly grid: KillGrid | null;
  /** The awards page, in place order; empty when the reader didn't read it. */
  readonly awards: readonly ShooterAwardRow[];
  /** Accuracy, headshots and streaks, when the reader read them for everyone. */
  readonly shooting: ShootingTable | null;
}

// ---------------------------------------------------------------- Golf

export interface GolfRow extends Who {
  readonly place: string;
  /** Score to par as a leaderboard writes it: "E", "+3", "−2"; "" when par isn't known. */
  readonly toPar: string;
  /** Under par: leaderboards show it in red. */
  readonly under: boolean;
  readonly strokes: string;
  /** "18 holes". */
  readonly holes: string;
  readonly won: boolean;
}
/** A hole the timeline names: birdie or eagle (an ace is a "1" already). */
export type GolfMark = 'birdie' | 'eagle' | null;
export interface GolfCardRow extends Who {
  readonly code: string;
  /** Strokes per hole: "4"; "" for a hole not played. */
  readonly strokes: readonly string[];
  /** Per hole, what the game called it, to circle on the card. */
  readonly marks: readonly GolfMark[];
  /** This nine's total ("Out" / "In"), or null on an unnumbered strip. */
  readonly total: string | null;
}
export interface GolfNine {
  /** "Out" (holes 1-9) or "In" (10-18); null for holes in the order played, unnumbered. */
  readonly label: 'Out' | 'In' | null;
  /** Hole numbers, or empty strings when they aren't known. */
  readonly holes: readonly string[];
  readonly rows: readonly GolfCardRow[];
}
export interface GolfCard {
  readonly kind: 'golf';
  readonly rows: readonly GolfRow[];
  /** Score to par is known for everyone: the leaderboard leads with it. */
  readonly toPar: boolean;
  /** The scorecard, from the timeline: two nines for a full round, one for a nine-hole round, else one strip. Empty without one. */
  readonly scorecard: readonly GolfNine[];
}

// ---------------------------------------------------------------- Anything else

export interface ListRow extends Who {
  readonly place: string;
  readonly stat: string | null;
  readonly won: boolean;
}
export interface ListCard {
  readonly kind: 'list';
  readonly rows: readonly ListRow[];
}

export type Card = RaceCard | BattleCard | TennisCard | FightCard | ShooterCard | GolfCard | ListCard;

/**
 * How many numbers a card keeps under "Advanced stats" (render.ts folds
 * them away, so a result stays short for someone who only wants who won):
 * tennis's match stats, every KO, GoldenEye's shooting numbers and who killed
 * whom, a golf scorecard. Only values the game reported count ("–" and empty
 * cells don't). 0 = nothing advanced; the card then has no fold.
 */
export const advancedCount = (card: Card): number => {
  const known = (values: readonly (string | null)[]) =>
    values.filter((v) => v !== null && v !== '' && v !== '–').length;
  switch (card.kind) {
    case 'tennis':
      return card.stats.reduce((n, s) => n + known(s.values), 0);
    case 'fight':
      return card.kos.length;
    case 'shooter':
      return (
        (card.shooting?.rows.reduce((n, r) => n + known(r.values), 0) ?? 0) +
        (card.grid?.cells.reduce((n, row) => n + known(row), 0) ?? 0)
      );
    case 'golf':
      return card.scorecard.reduce(
        (n, nine) => n + nine.rows.reduce((m, r) => m + known(r.strokes) + known([r.total]), 0),
        0,
      );
    case 'race':
    case 'battle':
    case 'list':
      return 0;
  }
};

export interface Scorecard {
  readonly card: Card;
  /** A headline that says more than "Sam won.", when the card has it. */
  readonly headline: string | null;
  /** Story lines this card already shows. */
  readonly omit: ReadonlySet<StoryKind>;
}

/** The context every card builder needs. */
interface Ctx {
  readonly result: MatchResult;
  readonly seat: (port: number) => string;
  readonly who: (p: PlayerResult) => Who;
  /** Placed first, and one of the winners. */
  readonly won: (p: PlayerResult) => boolean;
  readonly timeline: readonly Moment[];
  /** The reader's display names. */
  readonly table: GameNames | null;
}

const byPlace = (a: PlayerResult, b: PlayerResult) => (a.place ?? Infinity) - (b.place ?? Infinity) || a.port - b.port;
const place = (p: PlayerResult) => (p.place === null ? '' : ordinal(p.place));
const num = (n: number | undefined) => (n === undefined ? '–' : String(n));
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
/** The single human who won outright, or null for a tie, a team, or a computer. */
const soleWinner = (ctx: Ctx): PlayerResult | null => {
  const won = ctx.result.players.filter(ctx.won);
  return won.length === 1 ? won[0]! : null;
};

/** Three letters per seat name for tight column heads ("SAM"); a clash or an empty name uses the seat ("P2"). */
export const seatCodes = (people: readonly { port: number; name: string }[]): Map<number, string> => {
  const raw = people.map(
    (p) =>
      [
        p.port,
        p.name
          .replace(/[^\p{L}\p{N}]/gu, '')
          .slice(0, 3)
          .toUpperCase(),
      ] as const,
  );
  return new Map(
    raw.map(([port, code]) => [
      port,
      code.length === 0 || raw.filter(([, c]) => c === code).length > 1 ? `P${port + 1}` : code,
    ]),
  );
};

// ---------------------------------------------------------------- Race

const RACE_MODES = new Set(['versus', 'grand-prix', 'race', 'adventure-race']);

const raceCard = (ctx: Ctx): Scorecard => {
  const { result, timeline } = ctx;
  const dnf = (p: PlayerResult) => p.stats.finished === 0;
  const people = [...result.players].sort((a, b) => Number(dnf(a)) - Number(dnf(b)) || byPlace(a, b));
  const times = people.flatMap((p) => (!dnf(p) && p.stats.timeMs !== undefined ? [p.stats.timeMs] : []));
  const best = times.length > 0 ? Math.min(...times) : null;

  // Best laps: the reader's own (DKR), else the timeline's laps (MK64, where CPU laps are there too).
  // Timeline laps count only when the page saw the whole race: each finisher's
  // laps add up to their finish time (a page that joined mid-race missed some,
  // and the best of what it saw isn't their best lap). Lap times are cut to the
  // hundredth, so allow a little per lap.
  const timed = timeline.filter((m) => m.kind === 'lap' && m.by !== null && m.n !== null && m.n > 0);
  const sawAll = (p: PlayerResult): boolean => {
    const own = timed.filter((m) => m.by === p.port).map((m) => m.n!);
    const total = own.reduce((a, b) => a + b, 0);
    return p.stats.timeMs !== undefined && own.length > 0 && Math.abs(total - p.stats.timeMs) <= 10 * own.length + 20;
  };
  const finishers = people.filter((p) => !dnf(p) && p.stats.bestLapMs === undefined);
  const whole = finishers.length > 0 && finishers.every(sawAll);
  const laps = whole ? timed : [];
  const lapsOf = (port: number) => laps.filter((m) => m.by === port).map((m) => m.n!);
  const bestLap = (p: PlayerResult): number | null => {
    if (p.stats.bestLapMs !== undefined) return p.stats.bestLapMs;
    const own = lapsOf(p.port);
    return own.length > 0 ? Math.min(...own) : null;
  };
  const humanBest = new Map(people.map((p) => [p.port, bestLap(p)] as const));
  // The quickest human lap is "fastest" only against someone else's known laps
  // (another person, or MK64's CPUs), and only when none of those beat it.
  const quickest = people
    .flatMap((p) => {
      const n = humanBest.get(p.port);
      return n === null || n === undefined ? [] : [{ port: p.port, n }];
    })
    .sort((a, b) => a.n - b.n)[0];
  const rivals = quickest
    ? [
        ...laps.filter((m) => m.by !== quickest.port).map((m) => m.n!),
        ...people.flatMap((p) => {
          const n = humanBest.get(p.port);
          return p.port === quickest.port || n === null || n === undefined ? [] : [n];
        }),
      ]
    : [];
  const fastestLap = quickest && rivals.length > 0 && quickest.n <= Math.min(...rivals) ? quickest.n : null;

  const rows: (RaceDriverRow | RaceComputerRow)[] = [];
  let last = 0; // the place of the row above
  for (const p of people) {
    if (p.place !== null && !dnf(p) && p.place > last + 1) {
      const n = p.place - last - 1;
      rows.push({
        kind: 'computers',
        pos: n === 1 ? String(last + 1) : `${last + 1}–${p.place - 1}`,
        label: n === 1 ? 'Computer' : `${n} computer racers`,
      });
    }
    if (p.place !== null) last = Math.max(last, p.place);
    const time = p.stats.timeMs;
    const lap = humanBest.get(p.port) ?? null;
    rows.push({
      kind: 'driver',
      ...ctx.who(p),
      pos: p.place === null ? '' : String(p.place),
      time: dnf(p) || time === undefined ? 'DNF' : raceTime(time),
      gap: dnf(p) || time === undefined || best === null || time === best ? null : raceGap(time - best),
      bestLap: lap === null ? null : raceTime(lap),
      fastest: fastestLap !== null && lap === fastestLap,
      dnf: dnf(p) || time === undefined,
      won: ctx.won(p),
    });
  }

  const race = result.setup?.race;
  const inCup = result.players.filter((p) => p.stats.cupPoints !== undefined);
  const cup =
    result.mode === 'grand-prix' && inCup.length > 0
      ? {
          title:
            race === 4
              ? 'Final cup standings'
              : typeof race === 'number'
                ? `Cup after race ${race} of 4`
                : 'Cup standings',
          rows: [...inCup]
            .sort((a, b) => (a.stats.cupPlace ?? 9) - (b.stats.cupPlace ?? 9) || a.port - b.port)
            .map((p) => ({
              ...ctx.who(p),
              place: p.stats.cupPlace === undefined ? '' : ordinal(p.stats.cupPlace),
              points: String(p.stats.cupPoints),
            })),
        }
      : null;

  // "Sam won by 0.17 seconds." when the next person home was right behind (no computer between).
  let headline: string | null = null;
  const winner = soleWinner(ctx);
  const next = people.find((p) => p !== winner && !dnf(p));
  if (
    winner?.stats.timeMs !== undefined &&
    next?.place === 2 &&
    next.stats.timeMs !== undefined &&
    next.stats.timeMs - winner.stats.timeMs < 60_000
  ) {
    const gap = (Math.round((next.stats.timeMs - winner.stats.timeMs) / 10) / 100).toFixed(2);
    headline = `${ctx.seat(winner.port)} won by ${gap} seconds.`;
  }

  // The table has the gap and every best lap (the fastest marked), so the story needn't say them.
  const bestLaps = [...humanBest.values()].some((n) => n !== null);
  const omit = new Set<StoryKind>(['photo-finish']);
  if (bestLaps) omit.add('fastest-lap');
  return {
    card: { kind: 'race', rows, bestLaps, cup },
    headline,
    omit,
  };
};

// ---------------------------------------------------------------- Battle

const battleCard = (ctx: Ctx): Scorecard => {
  const outAt = new Map<number, number>();
  for (const m of ctx.timeline) if (m.kind === 'pop' && m.on !== null && m.n === 0) outAt.set(m.on, m.f);
  const rows = [...ctx.result.players]
    .sort(
      (a, b) =>
        Number(ctx.won(b)) - Number(ctx.won(a)) ||
        (outAt.get(b.port) ?? -1) - (outAt.get(a.port) ?? -1) ||
        (b.stats.balloons ?? 0) - (a.stats.balloons ?? 0) ||
        a.port - b.port,
    )
    .map((p): BattleRow => {
      const balloons = p.stats.balloons ?? 0;
      const out = outAt.get(p.port);
      return {
        ...ctx.who(p),
        balloons,
        status: ctx.won(p)
          ? 'Last kart standing'
          : balloons > 0
            ? `${count(balloons, 'balloon', 'balloons')} left`
            : out === undefined
              ? 'Out'
              : `Out at ${matchClock(out)}`,
        won: ctx.won(p),
      };
    });
  return { card: { kind: 'battle', balloonsMax: 3, rows }, headline: null, omit: new Set() };
};

// ---------------------------------------------------------------- Tennis

const tennisCard = (ctx: Ctx): Scorecard => {
  const { result } = ctx;
  // The score is each set as "side A-side B" in the game's side order.
  const pairs = (result.summary ?? '').split(/\s+/).flatMap((s) => {
    const m = /^(\d+)-(\d+)$/.exec(s);
    return m ? [[Number(m[1]), Number(m[2])] as const] : [];
  });
  const setWins = [0, 1].map((c) => pairs.filter((p) => p[c]! > p[1 - c]!).length);
  const games = [0, 1].map((c) => pairs.reduce((sum, p) => sum + p[c]!, 0));

  // Which side each person played: their team in doubles; in singles, the
  // side whose sets and games match theirs (seat order when it can't tell).
  const sideOf = new Map<number, number>();
  for (const p of result.players) if (p.team === 0 || p.team === 1) sideOf.set(p.port, p.team);
  const singles = result.players.filter((p) => !sideOf.has(p.port)).sort((a, b) => a.port - b.port);
  for (const p of singles) {
    const fits = [0, 1].filter(
      (c) => ![...sideOf.values()].includes(c) && p.stats.sets === setWins[c] && p.stats.games === games[c],
    );
    const free = [0, 1].filter((c) => ![...sideOf.values()].includes(c));
    const side = fits[0] ?? free[0];
    if (side !== undefined) sideOf.set(p.port, side);
  }
  const codes = seatCodes(result.players.map((p) => ({ port: p.port, name: ctx.seat(p.port) })));

  const side = (c: 0 | 1): TennisSide => {
    const on = result.players.filter((p) => sideOf.get(p.port) === c).sort((a, b) => a.port - b.port);
    const who = on.map(ctx.who);
    const characters = who.flatMap((w) => (w.character ? [w.character] : []));
    return {
      ports: on.map((p) => p.port),
      name: who.length === 0 ? 'Computer' : who.map((w) => w.name).join(' & '),
      character: characters.length > 0 ? characters.join(' & ') : null,
      code:
        on.length === 0
          ? 'CPU'
          : on.length === 1
            ? codes.get(on[0]!.port)!
            : who.map((w) => w.name.charAt(0).toUpperCase()).join('/'),
      games: pairs.map((p) => String(p[c])),
      tookSet: pairs.map((p) => p[c]! > p[1 - c]!),
      sets: String(on[0]?.stats.sets ?? setWins[c]),
      won: on.some(ctx.won) || (on.length === 0 && result.players.length > 0 && !result.players.some(ctx.won)),
    };
  };
  const sides = [side(0), side(1)] as const;
  // Each player reports their own aces and winners, so a side's are its
  // people's added up (a computer partner's aren't read).
  const value = (s: TennisSide, key: string, add?: string): string => {
    const on = result.players.filter((q) => s.ports.includes(q.port) && q.stats[key] !== undefined);
    if (on.length === 0) return '–';
    return String(on.reduce((sum, p) => sum + p.stats[key]! + (add ? (p.stats[add] ?? 0) : 0), 0));
  };
  const stat = (key: string, add?: string): [string, string] => [value(sides[0], key, add), value(sides[1], key, add)];

  let headline: string | null = null;
  const winner = sides.find((s) => s.won && s.ports.length > 0);
  if (winner && pairs.length > 0) {
    const loser = sides.find((s) => s !== winner)!;
    const who = names(winner.ports.map(ctx.seat));
    headline =
      pairs.length === 1
        ? `${who} won ${winner.games[0]}–${loser.games[0]}.`
        : `${who} won ${winner.sets} sets to ${loser.sets}.`;
  }
  return {
    card: {
      kind: 'tennis',
      setLabels: pairs.map((_, k) => String(k + 1)),
      sides,
      stats: [
        { label: 'Aces', values: stat('aces') },
        { label: 'Double faults', values: stat('doubleFaults') },
        { label: 'Winners', values: stat('returnWinners', 'smashWinners') },
      ],
    },
    headline,
    omit: new Set(),
  };
};

// ---------------------------------------------------------------- Fight

const fightCard = (ctx: Ctx): Scorecard => {
  const { result, timeline } = ctx;
  const stock = result.mode.startsWith('stock');
  const stocksEach = typeof result.setup?.stocks === 'number' ? result.setup.stocks : null;
  const rows = [...result.players].sort(byPlace).map((p): FightRow => ({
    ...ctx.who(p),
    place: place(p),
    stocks:
      stock && p.stats.stocksLeft !== undefined
        ? { left: p.stats.stocksLeft, of: Math.max(stocksEach ?? p.stats.stocksLeft, p.stats.stocksLeft) }
        : null,
    kos: num(p.stats.kos),
    falls: num(p.stats.falls),
    sds: num(p.stats.selfDestructs),
    damage: p.stats.damageDealt === undefined ? '–' : `${p.stats.damageDealt}%`,
    score:
      stock || p.stats.kos === undefined || p.stats.falls === undefined ? null : signed(p.stats.kos - p.stats.falls),
    won: ctx.won(p),
  }));

  const humans = new Set(result.players.map((p) => p.port));
  const name = (port: number | null) => (port !== null && humans.has(port) ? ctx.seat(port) : 'the computer');
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const lead = (m: Moment) => (m.kind === 'ko' && m.by !== null && m.by !== m.on ? m.by : m.on);
  const kos = timeline
    .filter((m) => m.kind === 'ko' || m.kind === 'sd')
    .map((m): KoLine => ({
      at: matchClock(m.f),
      text:
        m.kind === 'sd'
          ? `${cap(name(m.on))} self-destructed`
          : m.by === null || m.by === m.on
            ? `${cap(name(m.on))} fell`
            : `${cap(name(m.by))} knocked out ${name(m.on)}`,
      percent: m.n === null ? '' : `${m.n}%`,
      port: humans.has(lead(m) ?? -1) ? lead(m) : null,
    }));

  let headline: string | null = null;
  const winner = soleWinner(ctx);
  if (winner && stock && winner.stats.stocksLeft !== undefined && winner.stats.stocksLeft > 0)
    headline = `${ctx.seat(winner.port)} won with ${count(winner.stats.stocksLeft, 'stock', 'stocks')} left.`;
  else if (winner && !stock && winner.stats.kos !== undefined && winner.stats.falls !== undefined)
    headline = `${ctx.seat(winner.port)} won with ${count(winner.stats.kos, 'KO', 'KOs')} and ${count(winner.stats.falls, 'fall', 'falls')}.`;
  return { card: { kind: 'fight', stock, rows, kos }, headline, omit: new Set(['self-outs']) };
};

// ---------------------------------------------------------------- Shooter

const shooterCard = (ctx: Ctx): Scorecard => {
  const { result, timeline } = ctx;
  const rows = [...result.players].sort(byPlace).map((p): ShooterRow => ({
    ...ctx.who(p),
    place: place(p),
    kills: num(p.stats.kills),
    deaths: num(p.stats.deaths),
    suicides: num(p.stats.suicides),
    score: p.stats.score === undefined ? '–' : signed(p.stats.score).replace(/^\+/, ''),
    flag: p.stats.flagMs === undefined ? null : clockTime(p.stats.flagMs),
    won: ctx.won(p),
  }));

  // The grid only when the timeline saw every kill: its counts match the totals.
  const seats = [...result.players].sort((a, b) => a.port - b.port);
  const tally = (by: number, on: number) =>
    timeline.filter((m) =>
      by === on ? m.kind === 'suicide' && m.on === on : m.kind === 'kill' && m.by === by && m.on === on,
    ).length;
  const complete =
    timeline.length > 0 &&
    !result.timelineCut &&
    seats.every(
      (p) =>
        seats.reduce((sum, q) => sum + (q.port === p.port ? 0 : tally(p.port, q.port)), 0) === p.stats.kills &&
        tally(p.port, p.port) === p.stats.suicides,
    );
  const codes = seatCodes(seats.map((p) => ({ port: p.port, name: ctx.seat(p.port) })));
  const grid: KillGrid | null =
    complete && seats.length >= 3
      ? {
          players: seats.map((p) => ({ ...ctx.who(p), code: codes.get(p.port)! })),
          cells: seats.map((a) =>
            seats.map((b) => {
              const n = tally(a.port, b.port);
              return n === 0 ? '' : String(n);
            }),
          ),
        }
      : null;
  // The game's awards page: each player's weapon of choice and awards, as codes the reader names.
  const label = (key: string, n: number | undefined) =>
    n === undefined ? null : (ctx.table?.stats?.[key]?.[String(n)] ?? null);
  const awards = [...result.players]
    .sort(byPlace)
    .map((p): ShooterAwardRow => ({
      ...ctx.who(p),
      awards: [label('award', p.stats.award), label('secondAward', p.stats.secondAward)].filter(
        (a): a is string => a !== null,
      ),
      weapon: label('weapon', p.stats.weapon),
    }))
    .filter((r) => r.awards.length > 0 || r.weapon !== null);

  // Shooting numbers, only when they were read for everyone.
  const read = seats.length > 0 && seats.every((p) => p.stats.shots !== undefined && p.stats.hits !== undefined);
  const shooting: ShootingTable | null = read
    ? {
        players: seats.map((p) => ({ ...ctx.who(p), code: codes.get(p.port)! })),
        rows: [
          {
            label: 'Accuracy',
            title: 'Shots that hit someone',
            values: seats.map(({ stats: { shots = 0, hits = 0 } }) =>
              shots > 0 ? `${Math.round((100 * Math.min(hits, shots)) / shots)}%` : '–',
            ),
          },
          { label: 'Shots', title: 'Shots fired', values: seats.map((p) => num(p.stats.shots)) },
          { label: 'Headshots', title: 'Shots to the head', values: seats.map((p) => num(p.stats.headshots)) },
          { label: 'Best run', title: 'Most kills in one life', values: seats.map((p) => num(p.stats.streak)) },
        ],
      }
    : null;

  const omit = new Set<StoryKind>(['self-outs']);
  if (grid) omit.add('tally');
  return { card: { kind: 'shooter', rows, grid, awards, shooting }, headline: null, omit };
};

// ---------------------------------------------------------------- Golf

/**
 * The nines of a round, by the hole each starts on, from the golf reader's
 * `setup.holes`; results from before it named the round length were all 18
 * holes. Null for a length it doesn't name.
 */
const roundNines = (holes: string | number | undefined): readonly (readonly ['Out' | 'In', number])[] | null => {
  if (holes === undefined || holes === '18-holes')
    return [
      ['Out', 0],
      ['In', 9],
    ];
  if (holes === 'front-9') return [['Out', 0]];
  if (holes === 'back-9') return [['In', 9]];
  return null;
};

/** Score to par as a leaderboard writes it: "E", "+3", "−2". */
export const toParText = (n: number) => (n === 0 ? 'E' : n > 0 ? `+${n}` : `−${-n}`);

const golfCard = (ctx: Ctx): Scorecard => {
  const { result, timeline } = ctx;
  const people = [...result.players].sort(byPlace);
  const toPar = people.length > 0 && people.every((p) => p.stats.toPar !== undefined);
  const rows = people.map((p): GolfRow => ({
    ...ctx.who(p),
    place: place(p),
    toPar: p.stats.toPar === undefined ? '' : toParText(p.stats.toPar),
    under: (p.stats.toPar ?? 0) < 0,
    strokes: num(p.stats.strokes),
    holes: p.stats.holes === undefined ? '' : count(p.stats.holes, 'hole', 'holes'),
    won: ctx.won(p),
  }));

  // Each golfer's holes from the timeline, in the order they finished them,
  // with the birdie or eagle the game called right after. Numbered only for
  // a whole round seen from its first hole; otherwise the strip is just the
  // holes as played.
  const cards = people.map((p) => {
    const holes: { strokes: number; mark: GolfMark }[] = [];
    for (const m of timeline) {
      if (m.by !== p.port) continue;
      if (m.kind === 'hole') holes.push({ strokes: m.n ?? 0, mark: null });
      else if ((m.kind === 'birdie' || m.kind === 'eagle') && holes.length > 0) holes[holes.length - 1]!.mark = m.kind;
    }
    return holes;
  });
  const seen = people.every((p, i) => cards[i]!.length > 0 && cards[i]!.length === p.stats.holes);
  const codes = seatCodes(people.map((p) => ({ port: p.port, name: ctx.seat(p.port) })));
  const cardRow = (i: number, from: number, to: number, total: boolean): GolfCardRow => {
    const holes = cards[i]!.slice(from, to);
    return {
      ...ctx.who(people[i]!),
      code: codes.get(people[i]!.port)!,
      strokes: holes.map((h) => String(h.strokes)),
      marks: holes.map((h) => h.mark),
      total: total ? String(holes.reduce((a, h) => a + h.strokes, 0)) : null,
    };
  };
  const nines = roundNines(result.setup?.holes);
  let scorecard: GolfNine[] = [];
  if (seen && nines && cards.every((c) => c.length === 9 * nines.length)) {
    scorecard = nines.map(([label, first], n) => ({
      label,
      holes: [...Array(9).keys()].map((k) => String(first + k + 1)),
      rows: people.map((_, i) => cardRow(i, 9 * n, 9 * n + 9, true)),
    }));
  } else if (seen) {
    const most = Math.max(...cards.map((c) => c.length));
    scorecard = [
      { label: null, holes: Array<string>(most).fill(''), rows: people.map((_, i) => cardRow(i, 0, most, false)) },
    ];
  }

  let headline: string | null = null;
  const winner = soleWinner(ctx);
  // Only when the next one home was a person (a CPU's strokes aren't reported).
  // The margin is in score to par when it's known, which is how the game ranks.
  const score = (p: PlayerResult | null | undefined) => (toPar ? p?.stats.toPar : p?.stats.strokes);
  const runnerUp = people.find((p) => p !== winner && score(p) !== undefined);
  const [best, next] = [score(winner), score(runnerUp)];
  if (winner && best !== undefined && runnerUp?.place === 2 && next !== undefined)
    headline = `${ctx.seat(winner.port)} won by ${count(next - best, 'stroke', 'strokes')}.`;
  return { card: { kind: 'golf', rows, toPar, scorecard }, headline, omit: new Set() };
};

// ---------------------------------------------------------------- Anything else

/** The one or two numbers that matter, for a game without its own card and for tonight's short lines. */
export const keyStat = (player: PlayerResult): string | null => {
  const s = player.stats;
  if (s.finished === 0) return 'DNF';
  if (s.timeMs !== undefined) return raceTime(s.timeMs);
  if (s.flagMs !== undefined) return `${clockTime(s.flagMs)} with the flag`;
  if (s.kills !== undefined && s.deaths !== undefined)
    return `${count(s.kills, 'kill', 'kills')} · ${count(s.deaths, 'death', 'deaths')}`;
  if (s.kos !== undefined && s.falls !== undefined)
    return `${count(s.kos, 'KO', 'KOs')} · ${count(s.falls, 'fall', 'falls')}`;
  if (s.toPar !== undefined && s.strokes !== undefined)
    return `${toParText(s.toPar)} · ${count(s.strokes, 'stroke', 'strokes')}`;
  if (s.strokes !== undefined) return count(s.strokes, 'stroke', 'strokes');
  if (s.sets !== undefined) return count(s.sets, 'set', 'sets');
  if (s.balloons !== undefined) return `${count(s.balloons, 'balloon', 'balloons')} left`;
  if (s.eggs !== undefined) return count(s.eggs, 'egg', 'eggs');
  if (s.bananas !== undefined) return count(s.bananas, 'banana', 'bananas');
  if (s.bananasLeft !== undefined) return `${count(s.bananasLeft, 'banana', 'bananas')} left`;
  return null;
};

const listCard = (ctx: Ctx): Scorecard => ({
  card: {
    kind: 'list',
    rows: [...ctx.result.players]
      .sort(byPlace)
      .map((p) => ({ ...ctx.who(p), place: place(p), stat: keyStat(p), won: ctx.won(p) })),
  },
  headline: null,
  omit: new Set(),
});

/** Which card a result gets. */
export const cardKind = (result: MatchResult): Card['kind'] => {
  switch (result.game) {
    case 'mk64':
      return result.mode === 'battle' ? 'battle' : RACE_MODES.has(result.mode) ? 'race' : 'list';
    case 'dkr':
      return RACE_MODES.has(result.mode) ? 'race' : 'list';
    case 'mario-tennis':
      return 'tennis';
    case 'ssb64':
    case 'smash-remix':
      return 'fight';
    case 'goldeneye':
      return 'shooter';
    case 'mario-golf':
      return 'golf';
    default:
      return 'list';
  }
};

const BUILDERS: Record<Card['kind'], (ctx: Ctx) => Scorecard> = {
  race: raceCard,
  battle: battleCard,
  tennis: tennisCard,
  fight: fightCard,
  shooter: shooterCard,
  golf: golfCard,
  list: listCard,
};

/**
 * The scorecard for one result. `seat` names a port; `table` is the reader's
 * display names; `bot` says which ports a CouchBot played, and at what level.
 */
export const scorecard = (
  result: MatchResult,
  seat: (port: number) => string,
  table: GameNames | null,
  bot: (port: number) => Level | null = () => null,
): Scorecard => {
  const ctx: Ctx = {
    result,
    seat,
    who: (p): Who => {
      const person = {
        port: p.port,
        name: seat(p.port),
        character: p.character ? (table?.characters?.[p.character] ?? titleSlug(p.character)) : null,
      };
      // Only a CouchBot's row says so: a person's row is as it always was.
      const level = bot(p.port);
      return level ? { ...person, bot: level } : person;
    },
    won: (p) => p.place === 1 && result.winners.includes(p.port),
    timeline: result.timeline ?? [],
    table,
  };
  return BUILDERS[cardKind(result)](ctx);
};
