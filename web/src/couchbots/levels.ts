/*
 * The CouchBot's four levels, and what each one does in each game: the
 * words every CouchBot surface uses (the lobby's level picker, the front
 * page's challenge, the Dojo). The marks that go with them are in marks.ts.
 *
 * The copy comes from the bots themselves (web/src/dojo/game/ge/reflexes.ts,
 * web/src/dojo/game/mk64/racer.ts, web/src/dojo/game/tennis/shots.ts
 * TENNIS_LEVELS and web/src/dojo/game/dkr/levels.ts DKR_LEVELS). When a bot
 * changes what it does, change its lines here.
 */

export const LEVELS = ['easy', 'medium', 'hard', 'unfair'] as const;
export type Level = (typeof LEVELS)[number];

/** Each id is the game's own id in the room (web/static/join.js GAMES, the results readers). */
export const GAMES = ['goldeneye', 'mk64', 'mario-tennis', 'dkr'] as const;
export type CouchBotGame = (typeof GAMES)[number];

const NAMES: Readonly<Record<Level, string>> = { easy: 'Easy', medium: 'Medium', hard: 'Hard', unfair: 'Unfair' };
const NUMBERS: Readonly<Record<Level, 1 | 2 | 3 | 4>> = { easy: 1, medium: 2, hard: 3, unfair: 4 };
const GAME_NAMES: Readonly<Record<CouchBotGame, string>> = {
  goldeneye: 'GoldenEye 007',
  mk64: 'Mario Kart 64',
  'mario-tennis': 'Mario Tennis',
  dkr: 'Diddy Kong Racing',
};
/** How many CouchBots a game takes: Mario Tennis is singles, one CouchBot against you. */
const MOST_BOTS: Readonly<Record<CouchBotGame, 1 | 3>> = { goldeneye: 3, mk64: 3, 'mario-tennis': 1, dkr: 3 };

/** "Easy", "Medium", "Hard" or "Unfair". */
export const levelName = (level: Level): string => NAMES[level];

/** 1 for Easy up to 4 for Unfair: how many heat bars are filled. */
export const levelNumber = (level: Level): 1 | 2 | 3 | 4 => NUMBERS[level];

/** "GoldenEye 007", "Mario Kart 64", "Mario Tennis" or "Diddy Kong Racing". */
export const gameName = (game: CouchBotGame): string => GAME_NAMES[game];

/** "GoldenEye 007, Mario Kart 64, Mario Tennis or Diddy Kong Racing": the games' names, in a list that ends with "or". */
export function gameNames(games: readonly CouchBotGame[] = GAMES): string {
  const names = games.map(gameName);
  const last = names.pop() ?? '';
  return names.length ? `${names.join(', ')} or ${last}` : last;
}

/** The most CouchBots `game` takes at once: 3, or 1 for Mario Tennis (singles). */
export const mostBots = (game: CouchBotGame): 1 | 3 => MOST_BOTS[game];

/**
 * What a game against a CouchBot is, when the game's own name doesn't say:
 * Mario Tennis's one short set (web/src/dojo/game/tennis/menus.ts, the
 * game's manual) and how long it took in our test sets
 * (tools/dojo/TENNIS-BOT-VERSIONS.md, Short room set). Empty for the rest.
 */
const MATCH_NOTES: Readonly<Record<CouchBotGame, string>> = {
  goldeneye: '',
  mk64: '',
  'mario-tennis':
    'You play one short set: first to 2 games, ahead by 2. It takes a few minutes, up to about ten against Hard.',
  // tools/dojo/DKR-BOT-VERSIONS.md: CouchBot-only battles ran about 45 seconds to 2½ minutes.
  dkr: 'You play Battle on Icicle Pyramid, last kart standing. A battle usually takes a minute or two.',
};
export const matchNote = (game: CouchBotGame): string => MATCH_NOTES[game];

/** Mario Tennis's short set, in full: who serves, how it's won, and the tiebreak. */
export const SHORT_SET =
  'One short set on Hard Court. You serve first. The first to 2 games wins it, if they’re 2 ahead, ' +
  'so 2–0 or 3–1. At 2–2 a tiebreak decides it: first to 7 points, by 2.';

/** A level from a URL or a stored setting, in any case; null for anything else. */
export function parseLevel(value: string | null | undefined): Level | null {
  if (value == null) return null;
  const level = value.trim().toLowerCase();
  return LEVELS.find((known) => known === level) ?? null;
}

/** A CouchBot game id ("goldeneye", "mk64", "mario-tennis" or "dkr"), in any case; null for anything else. */
export function parseGame(value: string | null | undefined): CouchBotGame | null {
  if (value == null) return null;
  const game = value.trim().toLowerCase();
  return GAMES.find((known) => known === game) ?? null;
}

/** The next level up; null on Unfair. */
export const harder = (level: Level): Level | null => LEVELS[LEVELS.indexOf(level) + 1] ?? null;

/** The next level down; null on Easy. */
export const easier = (level: Level): Level | null => LEVELS[LEVELS.indexOf(level) - 1] ?? null;

/**
 * What a level does in one game. `tell` is the bold first line: the line under
 * the level picker, its tooltip, and the front page's line. `more` is the rest
 * of the level's card.
 */
export interface LevelCopy {
  readonly tell: string;
  readonly more: readonly string[];
}

const COPY: Readonly<Record<CouchBotGame, Readonly<Record<Level, LevelCopy>>>> = {
  goldeneye: {
    easy: {
      tell: 'Waits half a second before it shoots. Misses a lot.',
      more: [
        'Aims at your body, never your head.',
        'Mostly stands still.',
        'Forgets where you went after about 9 seconds, and takes the odd wrong turn.',
      ],
    },
    medium: {
      tell: 'Waits a quarter second before it shoots. Sometimes freezes first.',
      more: ['Strafes most of the time.', 'Goes for your head about half the time.'],
    },
    hard: {
      tell: 'Fires in 0.15 seconds. Always at your head.',
      more: ['Never stops strafing.', 'Crouches and peeks round corners.', "Backs off when it's hurt."],
    },
    unfair: {
      tell: "Doesn't wait at all. Snaps straight onto your head.",
      more: [
        'Knows when every gun comes back, and is already standing there.',
        'Our test, one CouchBot of each level: Unfair won 4 rounds of 4, with 39 kills and 5 deaths.',
      ],
    },
  },
  mk64: {
    easy: {
      tell: 'Never floors it. Drives down the middle of the road.',
      more: ['Holds an item for about a second and a half before it uses it.', 'Drives like it borrowed the car.'],
    },
    medium: {
      tell: 'Quicker, and takes a better line. Never drifts.',
      more: ['A tidy, sensible racer.', 'You can catch it on the corners.'],
    },
    hard: {
      tell: 'Full speed. Drifts the corners.',
      more: [
        'Rocket starts.',
        'Grabs item boxes and uses items within half a second.',
        "Takes Yoshi Valley's shortcut.",
      ],
    },
    unfair: {
      tell: 'Takes every corner faster, on the tightest line.',
      more: ['Fires items almost instantly: 0.13 seconds.', 'Everything Hard does, too.'],
    },
  },
  'mario-tennis': {
    easy: {
      tell: 'The slowest feet, and it reacts late.',
      more: [
        'Runs to the wrong side about every 4th shot.',
        'Charges about one shot in six.',
        "Doesn't aim its shots.",
      ],
    },
    medium: {
      tell: 'Quicker. Runs to the wrong side about every 8th shot.',
      more: ['Charges every other shot.', 'Angles its shots a little away from you.'],
    },
    hard: {
      tell: 'Charges every shot, and aims for the open side.',
      more: ['Rarely runs the wrong way: about one shot in 12.', 'Runs in to the net for a short ball.'],
    },
    unfair: {
      tell: 'Never runs the wrong way. Reacts instantly.',
      more: [
        'In our tests it hit a NICE serve every time it served.',
        'Rallies against it run very long: past 70 shots in our tests.',
      ],
    },
  },
  dkr: {
    easy: {
      tell: 'Fires plain missiles that fly straight. Never dodges.',
      more: [
        'Goes for its closest red balloon, and turns wide.',
        'Shoots late, then hangs around, so you get time to fire back.',
      ],
    },
    medium: {
      tell: 'Always stacks two reds into a homing missile.',
      more: [
        'Gives up a race for a red it’s clearly losing.',
        'After a close shot it can pause, then drives to its next red.',
        'Ducks round a corner when you lock on close behind.',
      ],
    },
    hard: {
      tell: 'Shoots, then leaves before you can fire back.',
      more: [
        'Aims a little ahead of you.',
        'Only races for reds it can reach first.',
        'Chase it and it makes for a ramp to another floor, or a tight corner.',
      ],
    },
    unfair: {
      tell: 'Shoots and is gone, often off a ledge, then comes back at you.',
      more: [
        'Picks reds where nobody else is, and times them.',
        'Comes at you from the side, and fires back once you’ve fired or overshot.',
        'Our test: it beat Hard in 6 battles of 8.',
      ],
    },
  },
};

/** What `level` does in `game`. */
export const levelCopy = (game: CouchBotGame, level: Level): LevelCopy => COPY[game][level];
