import type { SkillLevel } from './game/ge/reflexes.ts';

/**
 * Append one entry per recorded training batch, oldest first. The page reverses
 * this list. Use the UTC date of the first round with results, the bot version's
 * PR number, and the actual round count. Keep each pairing in its own results group.
 * Scores use a strategy ID and optional seat label. Level results use a skill ID.
 * Both count wins and kills. Omit unverified fields and use 0 only for a measured zero.
 * Wins are outright unless the note
 * specifies shared first places. Cite the report or archive files in a comment.
 */
type TrainingScore = readonly [strategy: string, wins?: number, kills?: number, seat?: string];
type TrainingLevel = readonly [level: SkillLevel, wins?: number, kills?: number];

interface TrainingBatch {
  version: number;
  pr?: number;
  date?: string;
  label?: string;
  players: 2 | 4;
  map: string;
  rounds: number;
  results: readonly ({ pairing?: string } & (
    | { scores: readonly TrainingScore[] }
    | { levels: readonly TrainingLevel[] }
  ))[];
  note: string;
}

export const GE_TRAINING_LOG: readonly TrainingBatch[] = [
  // goldeneye-2026-11-19-pursuit/GE-EVALUATION.md and ge-responsive-20261119-v2-*.json
  {
    version: 3,
    pr: 85,
    date: '2026-11-19',
    players: 2,
    map: 'Temple',
    rounds: 48,
    results: [
      {
        pairing: 'Rules mirror',
        scores: [
          ['rules', 5, 8, 'P1'],
          ['rules', 7, 10, 'P2'],
        ],
      },
      {
        pairing: 'Map control vs Rules',
        scores: [
          ['map-control', 9, 13],
          ['rules', 2, 6],
        ],
      },
      {
        pairing: 'Hunter vs Rules',
        scores: [
          ['hunter', 1, 10],
          ['rules', 5, 15],
        ],
      },
      {
        pairing: 'Map control vs Hunter',
        scores: [
          ['map-control', 7, 11],
          ['hunter', 2, 6],
        ],
      },
    ],
    note: 'Starting positions skewed the Rules mirror.',
  },
  // tools/dojo/GE-EVALUATION.md and goldeneye-2026-11-19-openings/ge-openings-*.json
  {
    version: 4,
    pr: 86,
    date: '2026-11-19',
    players: 2,
    map: 'Temple',
    rounds: 80,
    results: [
      {
        pairing: 'Rules mirror',
        scores: [
          ['rules', 6, 20, 'P1'],
          ['rules', 8, 27, 'P2'],
        ],
      },
      {
        pairing: 'Map control vs Rules',
        scores: [
          ['map-control', 9, 33],
          ['rules', 7, 24],
        ],
      },
      {
        pairing: 'Hunter vs Rules',
        scores: [
          ['hunter', 6, 23],
          ['rules', 10, 33],
        ],
      },
      {
        pairing: 'Map control vs Hunter',
        scores: [
          ['map-control', 8, 34],
          ['hunter', 10, 37],
        ],
      },
    ],
    note: 'Balanced starts exposed long stalls at ammo and armour pickups.',
  },
  // tools/dojo/GE-EVALUATION.md and goldeneye-2026-11-19-openings/final/ge-final-*.json
  {
    version: 4,
    pr: 86,
    date: '2026-11-19',
    players: 2,
    map: 'Temple',
    rounds: 80,
    results: [
      {
        pairing: 'Rules mirror',
        scores: [
          ['rules', 6, 21, 'P1'],
          ['rules', 9, 29, 'P2'],
        ],
      },
      {
        pairing: 'Map control vs Rules',
        scores: [
          ['map-control', 14, 37],
          ['rules', 5, 19],
        ],
      },
      {
        pairing: 'Hunter vs Rules',
        scores: [
          ['hunter', 8, 25],
          ['rules', 11, 39],
        ],
      },
      {
        pairing: 'Map control vs Hunter',
        scores: [
          ['map-control', 10, 34],
          ['hunter', 7, 26],
        ],
      },
    ],
    note: 'After the stall fixes, Map control won both of its pairings.',
  },
  // goldeneye-2026-11-20-live: first three recorded timelines, v4 with the recording changes.
  {
    version: 4,
    pr: 86,
    date: '2026-11-20',
    players: 2,
    map: 'Temple',
    rounds: 3,
    results: [
      {
        scores: [
          ['map-control', 3, 6],
          ['hunter', 0, 1],
        ],
      },
    ],
    note: 'First channel recordings, with three Map control wins.',
  },
  // tools/dojo/GE.md and goldeneye-live-fill/{map-control-rules,map-control-hunter}.json
  {
    version: 4,
    pr: 86,
    date: '2026-11-20',
    players: 2,
    map: 'Temple',
    rounds: 12,
    results: [
      {
        pairing: 'Map control vs Rules',
        scores: [
          ['map-control', 5, 11],
          ['rules', 0, 1],
        ],
      },
      {
        pairing: 'Map control vs Hunter',
        scores: [
          ['map-control', 4, 14],
          ['hunter', 1, 5],
        ],
      },
    ],
    note: 'Six rounds had long stretches with little firing, prompting the v5 fixes.',
  },
  // tools/dojo/GE-BOT-VERSIONS.md and goldeneye-live-r2/{rules-rules,map-control-rules}.json
  {
    version: 5,
    pr: 88,
    date: '2026-11-20',
    players: 2,
    map: 'Temple',
    rounds: 20,
    results: [
      {
        pairing: 'Rules mirror',
        scores: [
          ['rules', 4, 33, 'P1'],
          ['rules', 6, 35, 'P2'],
        ],
      },
      {
        pairing: 'Map control vs Rules',
        scores: [
          ['map-control', 7, 35],
          ['rules', 3, 18],
        ],
      },
    ],
    note: 'Close-range sight and firing fixes lifted the Rules mirror to 6.8 kills per round.',
  },
  // tools/dojo/GE-BOT-VERSIONS.md and goldeneye-live-r3/{comparison,evaluation}.json
  {
    version: 6,
    pr: 93,
    date: '2026-11-20',
    players: 2,
    map: 'Temple',
    rounds: 20,
    results: [
      {
        pairing: 'Rules mirror',
        scores: [
          ['rules', 6, 46, 'P1'],
          ['rules', 3, 36, 'P2'],
        ],
      },
      {
        pairing: 'Map control vs Rules',
        scores: [
          ['map-control', 3, 26],
          ['rules', 5, 36],
        ],
      },
    ],
    note: 'Compared with v5, the Rules mirror produced more kills. Map control won three rounds.',
  },
  // tools/dojo/GE-V7.md and goldeneye-live-r4, scored from the 17 listed timelines.
  {
    version: 7.2,
    pr: 98,
    date: '2026-11-20',
    players: 2,
    map: 'Temple',
    rounds: 17,
    results: [
      {
        pairing: 'Ambusher vs Rules',
        scores: [
          ['ambusher', 4, 8],
          ['rules', 5, 9],
        ],
      },
      {
        pairing: 'Flanker vs Rules',
        scores: [
          ['flanker', 3, 9],
          ['rules', 1, 4],
        ],
      },
    ],
    note: 'Stopped after 10 Ambusher rounds and 7 Flanker rounds.',
  },
  // goldeneye-live-v8/showcase-results.json, cross-checked with the listed timelines.
  {
    version: 8,
    pr: 99,
    date: '2026-11-20',
    label: 'Batch 1',
    players: 4,
    map: 'Temple',
    rounds: 10,
    results: [
      {
        scores: [
          ['ambusher', 6, 47],
          ['gear-first', 5, 46],
          ['flanker', 1, 28],
          ['duelist', 1, 25],
        ],
      },
    ],
    note: 'First four-player batch. The win counts include shared first places.',
  },
  // goldeneye-live-v8b/evaluation.json and listed timelines, with outright wins.
  {
    version: 8,
    pr: 99,
    date: '2026-11-21',
    label: 'Batch 2',
    players: 4,
    map: 'Temple',
    rounds: 12,
    results: [
      {
        scores: [
          ['gear-first', 5, 46],
          ['ambusher', 3, 44],
          ['duelist', 2, 39],
          ['flanker', 1, 21],
        ],
      },
    ],
    note: 'Gear-first led with five outright wins. One round ended tied.',
  },
  // goldeneye-live-v8c/showcase-results.json, cross-checked with the listed timelines.
  {
    version: 8.1,
    pr: 105,
    date: '2026-11-21',
    players: 4,
    map: 'Temple',
    rounds: 6,
    results: [
      {
        scores: [
          ['duelist', 4, 43],
          ['gear-first', 2, 20],
          ['flanker', 0, 15],
          ['ambusher', 0, 10],
        ],
      },
    ],
    note: 'Duelist won four of six after the target and firing changes.',
  },
  // goldeneye-live-v9/showcase-results.json, cross-checked with the listed timelines.
  {
    version: 9,
    pr: 106,
    date: '2026-11-21',
    players: 4,
    map: 'Temple',
    rounds: 8,
    results: [
      {
        scores: [
          ['gear-duelist', 2, 32],
          ['survivor', 2, 26],
          ['mover', 2, 32],
          ['vulture', 2, 31],
        ],
      },
    ],
    note: 'Each Gear Duelist variant won twice.',
  },
  // goldeneye-live-v9b/showcase-results.json and v9 and v9b channel/rounds timelines.
  {
    version: 9.1,
    pr: 107,
    date: '2026-11-21',
    players: 4,
    map: 'Temple',
    rounds: 8,
    results: [
      {
        scores: [
          ['gear-duelist', 0, 32],
          ['survivor', 1, 31],
          ['mover', 1, 42],
          ['vulture', 2, 39],
        ],
      },
    ],
    note: 'Four rounds tied for first. Unexplained silence with a visible opponent and loaded gun fell from 36.6% in v9 to zero in 2,824 samples.',
  },
  // goldeneye-live-v10/showcase-results.json and the eight round timelines.
  {
    version: 10,
    pr: 110,
    date: '2026-11-21',
    players: 4,
    map: 'Temple',
    rounds: 8,
    results: [
      {
        pairing: 'One of each level · 4 rounds',
        levels: [
          ['unfair', 4, 39],
          ['hard', 0, 11],
          ['medium', 0, 16],
          ['easy', 0, 3],
        ],
      },
      {
        pairing: 'Two Hard, one Medium, one Easy · 4 rounds',
        levels: [
          ['hard', 4, 49],
          ['medium', 0, 12],
          ['easy', 0, 2],
        ],
      },
    ],
    note: 'Each lineup rotated through the same four starting pads. Kills per seat-round across the batch were 9.75 for Unfair, 5.00 for Hard, 3.50 for Medium and 0.63 for Easy.',
  },
];
