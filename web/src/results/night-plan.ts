/**
 * What a game night's page shows, worked out from what the night has: the
 * clips people saved, the snaps winners got, the results the game reported
 * (results/night.ts draws them). Not every game reports results, and a
 * game without results never gets snaps, so any of the three can be missing.
 * The page shows the parts it has and never says a game can't do something.
 *
 * Pure: no DOM, so the sessions pages and tests/ts/night-plan.test.ts share it.
 */

/** What one result of a game is called: a race, a fight, a match, a round. */
const NOUNS = new Map<string, readonly [string, string]>([
  ['mk64', ['race', 'races']],
  ['dkr', ['race', 'races']],
  ['ssb64', ['fight', 'fights']],
  ['smash-remix', ['fight', 'fights']],
  ['goldeneye', ['match', 'matches']],
  ['tennis', ['match', 'matches']],
  ['golf', ['round', 'rounds']],
]);

export const noun = (game: string | null | undefined, n: number): string => {
  const [one, many] = (game && NOUNS.get(game)) || ['result', 'results'];
  return n === 1 ? one : many;
};

/** "3 races", "1 fight". */
export const countLabel = (game: string | null | undefined, n: number): string => `${n} ${noun(game, n)}`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A night's results counted per game, in the order the games came up:
 * "5 races", or "5 races · 3 matches" when the room switched games.
 */
export const resultsLabel = (games: readonly string[]): string => {
  const counts = new Map<string, number>();
  for (const game of games) counts.set(game, (counts.get(game) ?? 0) + 1);
  return [...counts].map(([game, n]) => countLabel(game, n)).join(' · ');
};

/**
 * Each result's number within its own game, from 1: a night of races then
 * matches reads Race 1, Race 2, Match 1.
 */
export const numbersByGame = (games: readonly string[]): number[] => {
  const seen = new Map<string, number>();
  return games.map((game) => {
    const n = (seen.get(game) ?? 0) + 1;
    seen.set(game, n);
    return n;
  });
};

/** A clip saved this long after a result still belongs to it: its last 20 seconds hold the finish. */
export const AFTER_FINISH_MS = 30_000;

/**
 * Which result each clip was saved during, by when it was saved: the first
 * result that came in after it (or within AFTER_FINISH_MS before it). A
 * night starts when its game does, so a clip before the first result belongs
 * to it, however long that game ran. Null for a clip saved after the last
 * result, or on a night without any. `results` are the results' times,
 * oldest first.
 */
export const clipResults = (results: readonly number[], saved: readonly number[]): (number | null)[] =>
  saved.map((at) => {
    if (!Number.isFinite(at)) return null;
    const i = results.findIndex((end) => at <= end + AFTER_FINISH_MS);
    return i < 0 ? null : i;
  });

/** One thing in the night's row of keepsakes: a result's snap, or a clip. */
export type Moment =
  | { readonly kind: 'snap'; readonly result: number; readonly at: number }
  | { readonly kind: 'clip'; readonly clip: number; readonly at: number };

/**
 * The night's snaps and clips as one row, in the order they happened. A
 * snap is taken as its result comes in, a clip when it's saved. A clip
 * without a time goes last.
 */
export const moments = (
  results: readonly { readonly at: number; readonly snap: boolean }[],
  clips: readonly number[],
): Moment[] => {
  const all: Moment[] = [
    ...results.flatMap((r, i) => (r.snap ? [{ kind: 'snap' as const, result: i, at: r.at }] : [])),
    ...clips.map((at, i) => ({ kind: 'clip' as const, clip: i, at: Number.isFinite(at) ? at : Infinity })),
  ];
  return all.sort((a, b) => a.at - b.at);
};

/** What the night has. */
export interface NightHas {
  readonly clips: number;
  readonly snaps: number;
  readonly results: number;
  /** Clips saved on this computer still on their way up. */
  readonly uploading?: number;
}

/** Which parts of a night's page show. */
export interface NightSections {
  /** The phone code and Download all: there's something to take home. */
  readonly take: boolean;
  /** The row of snaps and clips (and clips still uploading). */
  readonly moments: boolean;
  /** Results (beta). */
  readonly results: boolean;
  /** Nothing at all came of the night: one quiet line instead. */
  readonly nothing: boolean;
}

export const nightSections = ({ clips, snaps, results, uploading = 0 }: NightHas): NightSections => ({
  take: clips + snaps > 0,
  moments: clips + snaps + uploading > 0,
  results: results > 0,
  nothing: clips + snaps + results + uploading === 0,
});

/** The row's count: "3 snaps · 2 clips". Empty when it has neither. */
export const momentsLabel = ({ clips, snaps }: Pick<NightHas, 'clips' | 'snaps'>): string =>
  [snaps ? plural(snaps, 'snap') : '', clips ? plural(clips, 'clip') : ''].filter(Boolean).join(' · ');

/** A night's results as the /sessions list gets them. */
export interface NightSummary {
  readonly count: number;
  /** Game id of the latest one ("mk64"). */
  readonly game: string;
  /** Where the latest one was played, a slug ("koopa-troopa-beach"), or null. */
  readonly where: string | null;
}

/**
 * A night on the /sessions list, in one line: "3 snaps · 2 clips · 7 races".
 * `beta` when it counts results, which carry the Beta tag. Empty for a night
 * that left nothing.
 */
export interface NightContents {
  readonly words: string;
  /** It counts results, which carry the Beta tag. */
  readonly beta: boolean;
}

export const contentsLine = (
  has: Pick<NightHas, 'clips' | 'snaps'>,
  summary: NightSummary | null | undefined,
): NightContents => {
  const results = summary && summary.count > 0 ? countLabel(summary.game, summary.count) : '';
  return { words: [momentsLabel(has), results].filter(Boolean).join(' · '), beta: Boolean(results) };
};
