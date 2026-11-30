/**
 * A little of the story under a result, read from its timeline: who led and
 * when they took it for good, the fastest lap, who took out whom, a
 * comeback. Two or three plain lines at most, and none when the result has
 * no timeline. Each game's moments have their own kinds (types.ts `Moment`),
 * so each line looks only for the kinds it needs.
 */
import { matchClock as clock, raceTime as lapTime } from './format.ts';
import type { MatchResult, Moment } from './types.ts';

const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * What each line is about, so a scorecard that already shows it (the
 * fastest lap marked in a race table, a kill grid) can leave it out.
 */
export type StoryKind =
  | 'lead'
  | 'photo-finish'
  | 'fastest-lap'
  | 'tally'
  | 'streak'
  | 'self-outs'
  | 'comeback'
  | 'hole-in-one'
  | 'eagle'
  | 'hole-out';
interface Line {
  readonly kind: StoryKind;
  readonly text: string;
}

/**
 * Story lines for a result, most telling first. `seatName` names a human's
 * port; `omit` drops the kinds of line the scorecard above already says.
 */
export const storyLines = (
  result: MatchResult,
  seatName: (port: number) => string,
  max = 3,
  omit: ReadonlySet<StoryKind> = new Set(),
): string[] => {
  const timeline = result.timeline ?? [];
  if (timeline.length === 0) return [];
  const humans = new Set(result.players.map((p) => p.port));
  const human = (port: number | null): port is number => port !== null && humans.has(port);
  const who = (port: number | null): string => (human(port) ? seatName(port) : 'a computer player');
  const of = (kind: string): Moment[] => timeline.filter((m) => m.kind === kind);

  const lines = [
    ...raceLines(result, of, human, who),
    ...combatLines(timeline, human, who),
    ...tennisLines(result, of, who),
    ...golfLines(result, of, human, who),
  ];
  return lines
    .filter((l) => !omit.has(l.kind))
    .slice(0, max)
    .map((l) => l.text);
};

type Of = (kind: string) => Moment[];
type Human = (port: number | null) => port is number;
type Who = (port: number | null) => string;

/** "Lead changed 4 times. Sam took it for good on lap 3." */
const leadLine = (leaders: readonly { port: number | null; at: string }[], who: Who): string | null => {
  const changes: { port: number | null; at: string }[] = [];
  for (const l of leaders) if (changes[changes.length - 1]?.port !== l.port) changes.push(l);
  const last = changes[changes.length - 1];
  if (!last) return null;
  if (changes.length === 1) return `${cap(who(last.port))} led the whole way.`;
  return `Lead changed ${times(changes.length - 1)}. ${cap(who(last.port))} took it for good ${last.at}.`;
};

const raceLines = (result: MatchResult, of: Of, human: Human, who: Who): Line[] => {
  const lines: Line[] = [];
  const laps = of('lap');
  // A lead taken mid-lap N happened after N-1 laps of the new leader's.
  const lead = leadLine(
    of('lead').map((m) => {
      const done = laps.filter((l) => l.by === m.by && l.f <= m.f).length;
      return { port: m.by, at: laps.some((l) => l.by === m.by) ? `on lap ${done + 1}` : `at ${clock(m.f)}` };
    }),
    who,
  );
  if (lead) lines.push({ kind: 'lead', text: lead });

  // Photo finish: the two best-placed humans, finished, under half a second apart.
  if (of('finish').length > 0) {
    const finished = result.players
      .filter((p) => p.place !== null && p.stats.finished !== 0 && p.stats.timeMs !== undefined)
      .sort((a, b) => a.place! - b.place!);
    const [a, b] = finished;
    if (a && b && b.stats.timeMs! - a.stats.timeMs! < 500) {
      const gap = ((b.stats.timeMs! - a.stats.timeMs!) / 1000).toFixed(2);
      lines.push({ kind: 'photo-finish', text: `Photo finish: ${who(a.port)} beat ${who(b.port)} by ${gap} seconds.` });
    }
  }

  const fastest = laps.filter((m) => human(m.by) && m.n !== null && m.n > 0).sort((a, b) => a.n! - b.n!)[0];
  if (fastest) lines.push({ kind: 'fastest-lap', text: `Fastest lap: ${who(fastest.by)}, ${lapTime(fastest.n!)}.` });
  return lines;
};

const combatLines = (timeline: readonly Moment[], human: Human, who: Who): Line[] => {
  const hits = timeline.filter((m) => m.kind === 'kill' || m.kind === 'ko');
  const selfOuts = timeline.filter(
    (m) =>
      m.kind === 'suicide' ||
      m.kind === 'sd' ||
      ((m.kind === 'kill' || m.kind === 'ko') && (m.by === null || m.by === m.on)),
  );
  if (hits.length === 0 && selfOuts.length === 0) return [];
  const noun = hits.some((m) => m.kind === 'ko') ? 'KO' : 'kill';
  const scored = hits.filter((m) => human(m.by) && m.on !== m.by);
  const lines: Line[] = [];

  // The top human's tally, and who they took out most, when it was spread around.
  const byKiller = new Map<number, Moment[]>();
  for (const m of scored) byKiller.set(m.by!, [...(byKiller.get(m.by!) ?? []), m]);
  const top = [...byKiller.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (top) {
    const [killer, theirs] = top;
    const onWhom = new Map<number | null, number>();
    for (const m of theirs) onWhom.set(m.on, (onWhom.get(m.on) ?? 0) + 1);
    const [victim, most] = [...onWhom.entries()].sort((a, b) => b[1] - a[1])[0]!;
    if (human(victim) && most >= 2 && most < theirs.length)
      lines.push({ kind: 'tally', text: `${who(killer)}: ${theirs.length} ${noun}s, ${most} on ${who(victim)}.` });
  }

  // Best streak: a human's kills in a row without going out themselves.
  const run = new Map<number, number>();
  let best: { port: number; n: number } | null = null;
  for (const m of timeline) {
    if (m.kind !== 'kill' && m.kind !== 'ko' && m.kind !== 'suicide' && m.kind !== 'sd') continue;
    if (m.on !== null) run.set(m.on, 0);
    if (human(m.by) && m.by !== m.on) {
      const n = (run.get(m.by) ?? 0) + 1;
      run.set(m.by, n);
      if (!best || n > best.n) best = { port: m.by, n };
    }
  }
  if (best && best.n >= 3)
    lines.push({
      kind: 'streak',
      text: `Best streak: ${who(best.port)}, ${best.n} ${noun}s in a row without going out.`,
    });

  const selfCount = new Map<number, number>();
  for (const m of selfOuts) if (human(m.on)) selfCount.set(m.on, (selfCount.get(m.on) ?? 0) + 1);
  const worst = [...selfCount.entries()].sort((a, b) => b[1] - a[1])[0];
  if (worst && worst[1] >= 2)
    lines.push({ kind: 'self-outs', text: `${who(worst[0])} took themselves out ${times(worst[1])}.` });
  return lines;
};

const tennisLines = (result: MatchResult, of: Of, who: Who): Line[] => {
  const games = of('game');
  const sets = of('set');
  if (games.length === 0 && sets.length === 0) return [];
  const winner = result.players.find((p) => result.winners.includes(p.port) && p.place === 1);
  if (!winner) return [];
  const side = (port: number | null): boolean => {
    const p = result.players.find((q) => q.port === port);
    return (
      p !== undefined && (p.team !== null && winner.team !== null ? p.team === winner.team : p.port === winner.port)
    );
  };
  const name = who(winner.port);

  // The deepest hole the winner climbed out of in a set they won.
  let ours = 0;
  let theirs = 0;
  let down: [number, number] | null = null;
  let comeback: { down: [number, number]; won: [number, number] } | null = null;
  const setWins: boolean[] = [];
  for (const m of [...games, ...sets].sort((a, b) => a.f - b.f || (a.kind === 'game' ? -1 : 1))) {
    if (m.kind === 'game') {
      if (side(m.by)) ours++;
      else theirs++;
      if (theirs - ours >= 2 && (!down || theirs - ours > down[1] - down[0])) down = [ours, theirs];
      continue;
    }
    const won = side(m.by);
    setWins.push(won);
    if (won && down && (!comeback || down[1] - down[0] > comeback.down[1] - comeback.down[0]))
      comeback = { down, won: [ours, theirs] };
    ours = theirs = 0;
    down = null;
  }
  if (comeback)
    return [
      {
        kind: 'comeback',
        text: `Comeback: ${name} was down ${comeback.down.join('–')} and won the set ${comeback.won.join('–')}.`,
      },
    ];
  if (setWins.length >= 2 && setWins[0] === false)
    return [{ kind: 'comeback', text: `${cap(name)} lost the first set and came back.` }];
  return [];
};

const golfLines = (result: MatchResult, of: Of, human: Human, who: Who): Line[] => {
  const holes = of('hole');
  if (holes.length === 0) return [];
  const lines: Line[] = [];
  // Holes are counted as played; a Back 9 round starts on the 10th.
  const first = result.setup?.holes === 'back-9' ? 10 : 1;
  // A hole in one names its hole; older results have only the hole's 1.
  const named = of('hole-in-one').find((m) => human(m.by));
  const ace = named ?? holes.find((m) => human(m.by) && m.n === 1);
  if (ace) {
    const number = named ? named.n : first - 1 + holes.filter((m) => m.by === ace.by && m.f <= ace.f).length;
    lines.push({ kind: 'hole-in-one', text: `Hole in one: ${who(ace.by)} on hole ${number}.` });
  }
  // Score moments carry the hole's own number.
  const outs = of('hole-out').filter((m) => human(m.by));
  const holedOut = (m: Moment) => outs.some((o) => o.by === m.by && o.n === m.n);
  const eagle = of('eagle').find((m) => human(m.by));
  if (eagle)
    lines.push({
      kind: 'eagle',
      text: `Eagle: ${who(eagle.by)} ${holedOut(eagle) ? 'holed out ' : ''}on hole ${eagle.n}.`,
    });
  const out = outs.find((m) => !eagle || m.by !== eagle.by || m.n !== eagle.n);
  if (out) lines.push({ kind: 'hole-out', text: `${cap(who(out.by))} holed out from off the green on hole ${out.n}.` });
  // The leader after each hole everyone has played (a tie keeps the old leader).
  const cards = new Map<number | null, number[]>();
  for (const m of holes) cards.set(m.by, [...(cards.get(m.by) ?? []), m.n ?? 0]);
  const rounds = Math.min(...[...cards.values()].map((c) => c.length));
  const leaders: { port: number | null; at: string }[] = [];
  for (let k = 1; k <= rounds; k++) {
    const totals = [...cards.entries()].map(([port, c]) => [port, c.slice(0, k).reduce((a, b) => a + b, 0)] as const);
    const low = Math.min(...totals.map(([, t]) => t));
    const atLow = totals.flatMap(([port, t]) => (t === low ? [port] : []));
    const prev = leaders[leaders.length - 1]?.port;
    const port = prev !== undefined && atLow.includes(prev) ? prev : atLow[0]!;
    leaders.push({ port, at: `on hole ${first - 1 + k}` });
  }
  // A round that ends level has no one to say led it.
  const finals = [...cards.values()].map((c) => c.slice(0, rounds).reduce((a, b) => a + b, 0));
  const level = finals.filter((t) => t === Math.min(...finals)).length > 1;
  const lead = level ? null : leadLine(leaders, who);
  if (lead) lines.unshift({ kind: 'lead', text: lead });
  return lines;
};
