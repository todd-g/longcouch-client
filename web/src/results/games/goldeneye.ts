/**
 * GoldenEye 007 (USA) multiplayer. Addresses from n64decomp/007; verified on
 * the USA ROM (docs/game-results.md): Normal matches ended by the time limit
 * and by the points limit, on several levels, and every setup value read off
 * the game's own Multiplayer Options and character screens. Scoring by
 * scenario follows mpmenu.c (get_points_for_mp_player); only Normal and
 * License to Kill are marked verified.
 */
import { type Mem, Unreadable } from '../memory.ts';
import { IDLE, PLAY, rankBy } from '../reading.ts';
import type { GameNames, GameReader, PlayerResult, Stats } from '../types.ts';

const STAGE = 0x80048364; // s32 g_CurrentStageToLoad (LEVELID): 90 = title/frontend
const TITLE_STAGE = 90;
const GAMEMODE = 0x8002a8f0; // s32: 1 = multiplayer
const PLAYER_CHAR = 0x8002b524; // s32[4] player_char: index into mp_chr_setup, -1 = the port's default
const GAME_LENGTH = 0x8002b538; // s32 game_length
const AIM = 0x8002b53c; // s32 aim_sight_adjustment
const SCENARIO = 0x8002b540; // s32 MPSCENARIOS
const WEAPON_SET = 0x80049160; // s32 mp_weapon_set
const CLOCK = 0x80048394; // s32 elapsed match ticks, from 0 at each match's start
const GAME_OVER = 0x8008c704; // s32 g_gameOverFlag: nonzero once results are final
const PLAYER_POINTERS = 0x80079ee0; // 4 pointers; non-null = player in the match
const PLAYER_DATA = 0x80079ef0; // g_playerPlayerData[4], 0x70 each
const DATA_SIZE = 0x70;
const SHOTS = 0x00; // s32[7] shot_count: total, then hits on head, body, limb, gun, hat, and objects
const MOST_IN_ONE_LIFE = 0x54; // s32 most_killed_one_life
const MOST_AT_ONCE = 0x58; // s32 most_killed_one_time: 2 = a double kill, 3 triple, 4 quad
const AWARDS = 0x2a10; // player object: two pointers to the award texts on the results screen, 0 = none
const FAVOURITE_WEAPON = 0x800696f0; // s32[4][2] array_favweapon: item ids in the right and left hand
const GG_KILLS = 0x20; // s32 killed the Golden Gun holder
const KILL_MATRIX = 0x24; // s32[4]: [killer][victim], diagonal = suicides
const FLAG_TICKS = 0x60; // s32 ticks alive holding the flag
const YOLT_ORDER = 0x68; // u8 order_out_in_yolt, 0 = never eliminated
const TEAM = 0x69; // u8 team in team scenarios

const SCENARIOS = [
  'normal',
  'you-only-live-twice',
  'flag-tag',
  'golden-gun',
  'license-to-kill',
  'teams-2v2',
  'teams-3v1',
  'teams-2v1',
] as const;
const VERIFIED_SCENARIOS: ReadonlySet<string> = new Set(['normal', 'license-to-kill']);

/** game_length, as the Multiplayer Options screen shows it. */
const LENGTHS = [
  'unlimited',
  '5-minutes',
  '10-minutes',
  '20-minutes',
  'first-to-5',
  'first-to-10',
  'first-to-20',
  'last-alive',
] as const;
/** mp_weapon_set (mp_weapon_text_table order). */
const WEAPONS = [
  'slappers-only',
  'pistols',
  'throwing-knives',
  'automatics',
  'power-weapons',
  'sniper-rifles',
  'grenades',
  'remote-mines',
  'grenade-launchers',
  'timed-mines',
  'proximity-mines',
  'rockets',
  'lasers',
  'golden-gun',
] as const;
const AIMS = ['off', 'sight', 'auto-aim', 'sight-and-auto-aim'] as const;

/**
 * The results screen's awards, as the game writes them (LmpmenuE.c, g_AwardNames
 * order); a player's stat holds the index. The game picks two of the ones a
 * player earned (mpCalculateAwards), so they're read, never worked out.
 */
const AWARD_TEXTS = [
  'Lemming Award',
  "Where's the Ammo?",
  "Where's the Armor?",
  'AC -10 Award',
  'Marksmanship Award',
  'Most Professional',
  'Most Deadly',
  'Mostly Harmless',
  'Most Cowardly',
  'Most Frantic',
  'Most Honorable',
  'Most Dishonorable',
  'Shortest Innings',
  'Longest Innings',
  'Double Kill',
  'Triple Kill',
  'Quad Kill (Doh!)',
] as const;
const AWARD_LONGEST = Math.max(...AWARD_TEXTS.map((t) => t.length));

/**
 * Weapon of choice by item id (ITEM_IDS, the index), as the results screen names it
 * (gitem_structs' weapon_of_choice_text). Ids past the Taser are mission
 * gadgets, never in a multiplayer hand.
 */
const WEAPONS_OF_CHOICE = [
  null,
  'Unarmed',
  'Hunting Knife',
  'Throwing Knife',
  'PP7 Special Issue',
  'PP7 (silenced)',
  'DD44 Dostovei',
  'Klobb',
  'KF7 Soviet',
  'ZMG (9mm)',
  'D5K Deutsche',
  'D5K (silenced)',
  'Phantom',
  'US AR33 Assault Rifle',
  'RC-P90',
  'Shotgun',
  'Automatic Shotgun',
  'Sniper Rifle',
  'Cougar Magnum',
  'Golden Gun',
  'Silver PP7',
  'Gold PP7',
  'Military Laser',
  'Watch Laser',
  'Grenade Launcher',
  'Rocket Launcher',
  'Hand Grenade',
  'Timed Mine',
  'Proximity Mine',
  'Remote Mine',
  'Detonator',
  'Taser',
] as const;
const WEAPON_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  WEAPONS_OF_CHOICE.flatMap((name, id) => (name === null ? [] : [[String(id), name]])),
);
const AWARD_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  AWARD_TEXTS.map((text, i) => [String(i), text]),
);

/** The award a results-screen text pointer points at, or null. */
const award = (mem: Mem, at: number): number | null => {
  const p = mem.ptr(at);
  if (p === null) return null;
  let text = '';
  for (let i = 0; i <= AWARD_LONGEST; i++) {
    const c = mem.u8(p + i);
    if (c === 0) break;
    text += String.fromCharCode(c);
  }
  const i = AWARD_TEXTS.findIndex((t) => t === text);
  return i < 0 ? null : i;
};

/**
 * What the results screen says about player i beyond the scores: weapon of
 * choice and two awards, plus the shot counters the game picks awards from
 * and its best multi-kill and streak. Captures older than these fields don't
 * hold their words, so a word that can't be read leaves them all out.
 */
const extras = (mem: Mem, i: number, player: number): Stats => {
  try {
    const data = PLAYER_DATA + DATA_SIZE * i;
    const shots = [...Array(7).keys()].map((k) => mem.s32(data + SHOTS + 4 * k));
    const stats: Stats = {
      shots: shots[0]!,
      // Hits as the game counts them for accuracy: on a person, not an object.
      hits: shots[1]! + shots[2]! + shots[3]! + shots[4]! + shots[5]!,
      headshots: shots[1]!,
      multiKill: mem.s32(data + MOST_AT_ONCE),
      streak: mem.s32(data + MOST_IN_ONE_LIFE),
    };
    const weapon = mem.s32(FAVOURITE_WEAPON + 8 * i);
    if (WEAPONS_OF_CHOICE[weapon]) stats.weapon = weapon;
    const first = award(mem, player + AWARDS);
    const second = award(mem, player + AWARDS + 4);
    if (first !== null) stats.award = first;
    if (second !== null) stats.secondAward = second;
    return stats;
  } catch (err) {
    if (err instanceof Unreadable) return {};
    throw err;
  }
};

/** Level by LEVELID, for the eleven multiplayer levels. */
const LEVELS = new Map<number, string>([
  [24, 'archives'],
  [27, 'bunker'],
  [31, 'complex'],
  [32, 'egyptian'],
  [34, 'facility'],
  [38, 'temple'],
  [39, 'caverns'],
  [45, 'basement'],
  [46, 'stack'],
  [48, 'library'],
  [50, 'caves'],
]);

/**
 * mp_chr_setup (USA), in order: the character screen's carousel. Entries the
 * screen names alike (two Scientists, four Civilians...) share a slug.
 */
const CHARACTERS = [
  'bond',
  'natalya',
  'trevelyan',
  'xenia',
  'ourumov',
  'boris',
  'valentin',
  'mishkin',
  'mayday',
  'jaws',
  'oddjob',
  'baron-samedi',
  'russian-soldier',
  'russian-infantry',
  'scientist',
  'scientist',
  'russian-commandant',
  'janus-marine',
  'naval-officer',
  'helicopter-pilot',
  'st-petersburg-guard',
  'civilian',
  'civilian',
  'civilian',
  'civilian',
  'siberian-guard',
  'arctic-commando',
  'siberian-guard',
  'siberian-special-forces',
  'jungle-commando',
  'janus-special-forces',
  'moonraker-elite',
  'moonraker-elite',
  'rosika',
  'karl',
  'martin',
  'mark',
  'dave',
  'duncan',
  'b',
  'steve-e',
  'grant',
  'graeme',
  'ken',
  'alan',
  'pete',
  'shaun',
  'dwayne',
  'des',
  'chris',
  'lee',
  'neil',
  'jim',
  'robin',
  'steve-h',
  'terrorist',
  'biker',
  'joel',
  'scott',
  'joe',
  'sally',
  'marion',
  'mandy',
  'vivien',
] as const;

const names: GameNames = {
  game: 'GoldenEye 007',
  modes: {
    normal: 'Normal',
    'you-only-live-twice': 'You Only Live Twice',
    'flag-tag': 'The Living Daylights (Flag Tag)',
    'golden-gun': 'The Man with the Golden Gun',
    'license-to-kill': 'License to Kill',
    'teams-2v2': 'Team: 2 vs 2',
    'teams-3v1': 'Team: 3 vs 1',
    'teams-2v1': 'Team: 2 vs 1',
  },
  where: {
    archives: 'Military Archives',
    bunker: 'Severnaya Bunker',
    complex: 'Complex',
    egyptian: 'Egyptian Temple',
    facility: 'Facility',
    temple: 'Temple',
    caverns: 'Water Caverns',
    basement: 'Basement',
    stack: 'Stack',
    library: 'Library',
    caves: 'Caves',
  },
  characters: {
    bond: 'Bond',
    natalya: 'Natalya',
    trevelyan: 'Trevelyan',
    xenia: 'Xenia',
    ourumov: 'Ourumov',
    boris: 'Boris',
    valentin: 'Valentin',
    mishkin: 'Mishkin',
    mayday: 'Mayday',
    jaws: 'Jaws',
    oddjob: 'Oddjob',
    'baron-samedi': 'Baron Samedi',
    'russian-soldier': 'Russian Soldier',
    'russian-infantry': 'Russian Infantry',
    scientist: 'Scientist',
    'russian-commandant': 'Russian Commandant',
    'janus-marine': 'Janus Marine',
    'naval-officer': 'Naval Officer',
    'helicopter-pilot': 'Helicopter Pilot',
    'st-petersburg-guard': 'St. Petersburg Guard',
    civilian: 'Civilian',
    'siberian-guard': 'Siberian Guard',
    'arctic-commando': 'Arctic Commando',
    'siberian-special-forces': 'Siberian Special Forces',
    'jungle-commando': 'Jungle Commando',
    'janus-special-forces': 'Janus Special Forces',
    'moonraker-elite': 'Moonraker Elite',
    rosika: 'Rosika',
    karl: 'Karl',
    martin: 'Martin',
    mark: 'Mark',
    dave: 'Dave',
    duncan: 'Duncan',
    b: 'B',
    'steve-e': 'Steve E',
    grant: 'Grant',
    graeme: 'Graeme',
    ken: 'Ken',
    alan: 'Alan',
    pete: 'Pete',
    shaun: 'Shaun',
    dwayne: 'Dwayne',
    des: 'Des',
    chris: 'Chris',
    lee: 'Lee',
    neil: 'Neil',
    jim: 'Jim',
    robin: 'Robin',
    'steve-h': 'Steve H',
    terrorist: 'Terrorist',
    biker: 'Biker',
    joel: 'Joel',
    scott: 'Scott',
    joe: 'Joe',
    sally: 'Sally',
    marion: 'Marion',
    mandy: 'Mandy',
    vivien: 'Vivien',
  },
  moments: { kill: 'Kill', suicide: 'Suicide' },
  stats: { weapon: WEAPON_NAMES, award: AWARD_NAMES, secondAward: AWARD_NAMES },
  setup: {
    length: {
      unlimited: 'Unlimited',
      '5-minutes': '5 minutes',
      '10-minutes': '10 minutes',
      '20-minutes': '20 minutes',
      'first-to-5': 'First to 5 points',
      'first-to-10': 'First to 10 points',
      'first-to-20': 'First to 20 points',
      'last-alive': 'Last person alive wins',
    },
    weapons: {
      'slappers-only': 'Slappers only',
      pistols: 'Pistols',
      'throwing-knives': 'Throwing Knives',
      automatics: 'Automatics',
      'power-weapons': 'Power Weapons',
      'sniper-rifles': 'Sniper Rifles',
      grenades: 'Grenades',
      'remote-mines': 'Remote Mines',
      'grenade-launchers': 'Grenade Launchers',
      'timed-mines': 'Timed Mines',
      'proximity-mines': 'Proximity Mines',
      rockets: 'Rockets',
      lasers: 'Lasers',
      'golden-gun': 'Golden Gun',
    },
    aim: {
      off: 'Sight off, Auto Aim off',
      sight: 'Sight on, Auto Aim off',
      'auto-aim': 'Sight off, Auto Aim on',
      'sight-and-auto-aim': 'Sight on, Auto Aim on',
    },
  },
};

/** Players in the match: the leading non-null player pointers. */
const playerCount = (mem: Mem): number => {
  let n = 0;
  while (n < 4 && mem.ptr(PLAYER_POINTERS + 4 * n) !== null) n++;
  return n;
};
const kill = (mem: Mem, killer: number, victim: number) =>
  mem.s32(PLAYER_DATA + DATA_SIZE * killer + KILL_MATRIX + 4 * victim);

export const goldeneye: GameReader = {
  game: 'goldeneye',
  names,
  // `lw t0, %lo(g_gameOverFlag)(t0)` in the multiplayer menu code.
  signature: [
    [0x800bd8e8, 0x3c088009],
    [0x800bd8f4, 0x8d08c704],
  ],
  observe: (mem) => {
    if (mem.s32(GAMEMODE) !== 1) return IDLE;
    const stage = mem.s32(STAGE);
    if (stage === TITLE_STAGE || stage < 0) return IDLE;
    const scenario = SCENARIOS[mem.s32(SCENARIO)];
    if (!scenario) return IDLE;
    const n = playerCount(mem);
    if (n < 2) return IDLE;
    if (mem.s32(GAME_OVER) === 0) return PLAY;

    const data = (i: number) => PLAYER_DATA + DATA_SIZE * i;
    const teams = scenario.startsWith('teams-');
    const team = (i: number) => mem.u8(data(i) + TEAM);
    const ids = [...Array(n).keys()];
    const score = (i: number, kills: number, suicides: number) => {
      if (scenario === 'you-only-live-twice') return 4 - mem.u8(data(i) + YOLT_ORDER);
      if (scenario === 'flag-tag') return mem.s32(data(i) + FLAG_TICKS);
      if (!teams) return kills - suicides + mem.s32(data(i) + GG_KILLS) * (n - 2);
      // Kills of opponents minus kills of teammates (self included), summed over the team.
      let s = 0;
      for (const k of ids) {
        if (team(k) !== team(i)) continue;
        for (const v of ids) s += team(v) === team(k) ? -kill(mem, k, v) : kill(mem, k, v);
      }
      return s;
    };
    const rows = ids.map((i) => {
      const kills = ids.reduce((sum, j) => sum + (j === i ? 0 : kill(mem, i, j)), 0);
      const suicides = kill(mem, i, i);
      const points = score(i, kills, suicides);
      const stats: Stats = { kills, deaths: ids.reduce((sum, j) => sum + kill(mem, j, i), 0), suicides, score: points };
      if (scenario === 'golden-gun') stats.goldenGunKills = mem.s32(data(i) + GG_KILLS);
      if (scenario === 'flag-tag') stats.flagMs = Math.round((mem.s32(data(i) + FLAG_TICKS) * 1000) / 60);
      const player = mem.ptr(PLAYER_POINTERS + 4 * i);
      if (player !== null) Object.assign(stats, extras(mem, i, player));
      const pick = mem.s32(PLAYER_CHAR + 4 * i);
      return {
        points,
        port: i,
        team: teams ? team(i) : null,
        character: CHARACTERS[pick < 0 ? i : pick] ?? null,
        stats,
      };
    });
    const places = rankBy(
      rows.map((r) => r.points),
      'high',
    );
    const players: PlayerResult[] = rows.map((r, k) => ({
      port: r.port,
      place: places[k] ?? null,
      team: r.team,
      character: r.character,
      stats: r.stats,
    }));
    const setup: Record<string, string> = {}; // the scenario is the mode
    const length = LENGTHS[mem.s32(GAME_LENGTH)];
    if (length) setup.length = length;
    const weapons = WEAPONS[mem.s32(WEAPON_SET)];
    if (weapons) setup.weapons = weapons;
    const aim = AIMS[mem.s32(AIM)];
    if (aim) setup.aim = aim;
    return {
      phase: 'final',
      result: {
        game: 'goldeneye',
        mode: scenario,
        verified: VERIFIED_SCENARIOS.has(scenario),
        where: LEVELS.get(stage) ?? null,
        setup,
        players,
        winners: players.flatMap((p) => (p.place === 1 ? [p.port] : [])),
        summary: null,
      },
    };
  },
  // Kills and suicides: cells of the kill matrix going up between polls. The
  // first poll of a match only takes the baseline. A new match that began
  // without this one finishing (quit to the menu, then another) shows as a
  // different level or player count, the match clock going back, or a cell
  // going down. The matrix and clock stop at game over, so nothing is
  // reported past the end of the match.
  watch: (mem, seen, emit) => {
    const n = playerCount(mem);
    const stage = mem.s32(STAGE);
    const clock = mem.s32(CLOCK);
    const cells = [...Array(n * n).keys()].map((c) => kill(mem, Math.floor(c / n), c % n));
    if (seen.size > 0) {
      const changed = seen.get('stage') !== stage || seen.get('players') !== n || clock < (seen.get('clock') ?? 0);
      if (changed || cells.some((now, c) => now < (seen.get(`k${c}`) ?? 0))) return 'restart';
    }
    const first = seen.size === 0;
    seen.set('stage', stage);
    seen.set('players', n);
    seen.set('clock', clock);
    cells.forEach((now, c) => {
      const before = seen.get(`k${c}`) ?? now;
      seen.set(`k${c}`, now);
      if (first) return;
      const i = Math.floor(c / n);
      const j = c % n;
      for (let k = before; k < now; k++) {
        emit(i === j ? { kind: 'suicide', by: null, on: i, n: null } : { kind: 'kill', by: i, on: j, n: null });
      }
    });
  },
};
