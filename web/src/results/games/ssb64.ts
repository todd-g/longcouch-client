/**
 * Super Smash Bros. (USA) and Smash Remix, VS mode. Addresses from the
 * VetriTheRetri/ssb-decomp-re decomp (symbols/symbols_us.txt, src/sc/sctypes.h)
 * and the Smash Remix source (src/Global.asm, Stages.asm, Character.asm).
 * UNVERIFIED: no SSB64 ROM was available to check them, so every result says
 * `verified: false` until production logs agree with the screen. The scene
 * byte is the one the rollback engine and menu autopilot already use.
 *
 * Results come from the VS results screen, which reads the normal match's
 * record (Sudden Death stats are kept apart and not shown there). Remix can
 * skip the results screen; those matches aren't reported.
 */
import { bestPlaced, IDLE, PLAY } from '../reading.ts';
import type { GameNames, GameReader, PlayerResult, Stats } from '../types.ts';
import type { Mem } from '../memory.ts';

const SCENE = 0x800a4ad0; // u8 gSCManagerSceneData.scene_curr
const SCENE_PREV = 0x800a4ad1; // u8
const IS_RESET = 0x800a4ae2; // u8: 1 = No Contest
const VS_BATTLE = 0x16;
const VS_RESULTS = 0x18;
const BATTLE = 0x800a4d08; // gSCManagerTransferBattleState: the normal VS record
const SUDDEN_DEATH = 0x800a4ef8; // the Sudden Death record, same layout
const ACTIVE_BATTLE = 0x800a50e8; // gSCManagerBattleState: the record in use (Sudden Death has its own)
const STAGE = 0x01; // u8 gkind, the stage the battle loaded
const RULES = 0x03; // u8 bits: 1 time, 2 stock (Remix: 3 timed stock, 5 stamina)
const TIME_LIMIT = 0x06; // u8 minutes, 100 = infinite
const STOCK_SETTING = 0x07; // u8 stocks - 1
const TEAM_ATTACK = 0x09; // u8
const CLOCK = 0x18; // u32 time_passed: battle ticks, from 0
const ITEM_RATE = 0x1c; // u8 item_appearance_rate
const PLAYER = 0x20; // players[4], 0x74 each
const PLAYER_SIZE = 0x74;
const KIND = 0x02; // u8: 0 human, 1 CPU, 2 absent
const CHARACTER = 0x03; // u8 fkind
const TEAM = 0x04; // u8
const STOCKS = 0x0b; // s8: 0 = last life, -1 = out
const FALLS = 0x10; // s32
const KOS = 0x14; // s32 `score`: KOs scored
const KOS_ON = 0x18; // s32[4] KOs scored on player j
const SELF_DESTRUCTS = 0x30; // s32
const DAMAGE_GIVEN = 0x34; // s32
const DAMAGE_TAKEN = 0x38; // s32
const PERCENT = 0x4c; // s32 stock_damage_all: the damage % on screen
const ABSENT = 2;
const INFINITE_TIME = 100;
// Results overlay (valid only on the results screen, once it has initialized).
const RESULTS_TICS = 0x80139b78; // s32 frames on the results screen
const RESULTS_PLACES = 0x80139bb0; // s32[4], 0 = winner
const RESULTS_PRESENT = 0x80139bd0; // s32[4]
const RESULTS_KIND = 0x80139c10; // s32: 0 time, 1 stock, 2 time teams, 3 stock teams, 4 no contest

const KINDS = ['time', 'stock', 'time-teams', 'stock-teams'] as const;
const ITEM_RATES = ['none', 'very-low', 'low', 'medium', 'high', 'very-high'] as const;

/** Display names in id order; slugs are derived from them ("Peach's Castle" → "peachs-castle"). */
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/ω/g, 'omega')
    .replace(/[.'’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const table = (list: ReadonlyArray<readonly [number, string]>) => {
  const byId = new Map(list.map(([id, name]) => [id, slug(name)]));
  const names = Object.fromEntries(list.map(([, name]) => [slug(name), name]));
  return { byId, names };
};

// nGRKind (src/gr/grdef.h). Only 0x00-0x08 are in vanilla VS; the rest load in other modes.
const STAGES: ReadonlyArray<readonly [number, string]> = [
  [0x00, "Peach's Castle"],
  [0x01, 'Sector Z'],
  [0x02, 'Congo Jungle'],
  [0x03, 'Planet Zebes'],
  [0x04, 'Hyrule Castle'],
  [0x05, "Yoshi's Island"],
  [0x06, 'Dream Land'],
  [0x07, 'Saffron City'],
  [0x08, 'Mushroom Kingdom'],
  [0x09, 'Dream Land Beta 1'],
  [0x0a, 'Dream Land Beta 2'],
  [0x0b, 'How to Play'],
  [0x0c, "Mini Yoshi's Island"],
  [0x0d, 'Meta Crystal'],
  [0x0e, 'Duel Zone'],
  [0x0f, 'Race to the Finish'],
  [0x10, 'Final Destination'],
];
// Remix stage ids (Stages.asm `id`, display names from add_stage). Break the
// Targets / Board the Platforms stages are left out (not VS stages).
const REMIX_STAGES: ReadonlyArray<readonly [number, string]> = [
  [0x29, 'Deku Tree'],
  [0x2a, 'First Destination'],
  [0x2b, "Ganon's Tower"],
  [0x2c, 'Gym Leader Castle'],
  [0x2d, 'Pokemon Stadium'],
  [0x2e, 'Tal Tal Heights'],
  [0x2f, 'Glacial River'],
  [0x30, 'WarioWare, Inc.'],
  [0x31, 'Battlefield'],
  [0x32, 'Flat Zone'],
  [0x33, 'Dr. Mario'],
  [0x34, 'Cool Cool Mountain'],
  [0x35, 'Dragon King'],
  [0x36, 'Great Bay'],
  [0x37, "Fray's Stage"],
  [0x38, 'Tower of Heaven'],
  [0x39, 'Fountain of Dreams'],
  [0x3a, 'Muda Kingdom'],
  [0x3b, 'Mementos'],
  [0x3c, 'Showdown'],
  [0x3d, 'Spiral Mountain'],
  [0x3e, 'N64'],
  [0x3f, 'Mute City DL'],
  [0x40, 'Mad Monster Mansion'],
  [0x41, 'Mushroom Kingdom DL'],
  [0x42, 'Mushroom Kingdom Ω'],
  [0x43, "Bowser's Stadium"],
  [0x44, "Peach's Castle II"],
  [0x45, 'Delfino Plaza'],
  [0x46, 'Corneria'],
  [0x47, 'Kitchen Island'],
  [0x48, 'Big Blue'],
  [0x49, 'Onett'],
  [0x4a, 'Crateria'],
  [0x4b, 'Frosty Village'],
  [0x4c, 'Smashville'],
  [0x50, 'Battlefield DL'],
  [0x55, 'Hyrule Temple'],
  [0x58, 'New Pork City'],
  [0x5a, 'Smashketball'],
  [0x5c, 'Norfair'],
  [0x5d, 'Raid Blue'],
  [0x5e, 'Congo Falls'],
  [0x5f, 'Pigmask Fortress'],
  [0x60, "Yoshi's Story"],
  [0x61, 'World 1-1'],
  [0x62, 'Flat Zone II'],
  [0x63, 'Gerudo Valley'],
  [0x67, 'Hyrule Castle DL'],
  [0x68, 'Hyrule Castle Ω'],
  [0x69, 'Congo Jungle DL'],
  [0x6a, 'Congo Jungle Ω'],
  [0x6b, "Peach's Castle DL"],
  [0x6c, "Peach's Castle Ω"],
  [0x6e, "Fray's Stage - Night"],
  [0x6f, 'Goomba Road'],
  [0x71, 'Sector Z DL'],
  [0x72, 'Saffron City DL'],
  [0x73, "Yoshi's Island DL"],
  [0x74, 'Planet Zebes DL'],
  [0x75, 'Sector Z Ω'],
  [0x76, 'Saffron City Ω'],
  [0x77, "Yoshi's Island Ω"],
  [0x78, 'Dream Land Ω'],
  [0x79, 'Planet Zebes Ω'],
  [0x7c, "Bowser's Keep"],
  [0x7d, 'Rith Essa'],
  [0x7e, 'Venom'],
  [0x83, 'Windy'],
  [0x84, 'dataDyne Central'],
  [0x85, 'Planet Clancer'],
  [0x86, 'Jungle Japes'],
  [0x88, 'Game Boy Land'],
  [0x8b, 'Allstar Rest Area'],
  [0x8d, 'Castle Siege'],
  [0x8e, "Yoshi's Island II"],
  [0x8f, 'Final Destination DL'],
  [0x90, 'Final Tentination'],
  [0x91, 'Cool Cool Mountain SR'],
  [0x92, 'Duel Zone DL'],
  [0x93, 'Cool Cool Mountain DL'],
  [0x94, 'Meta Crystal DL'],
  [0x95, 'Dream Greens'],
  [0x96, "Peach's Castle Beta"],
  [0x97, 'Hyrule Castle SR'],
  [0x98, 'Sector Z SR'],
  [0x99, 'Mute City'],
  [0x9a, 'Home Run Contest'],
  [0x9b, 'Mushroom Kingdom SR'],
  [0x9c, 'Green Hill Zone'],
  [0x9d, 'Subcon'],
  [0x9e, 'Pirate Land'],
  [0x9f, 'Casino Night Zone'],
  [0xa2, 'Metallic Madness'],
  [0xa3, 'Rainbow Road'],
  [0xa4, 'Pokemon Stadium 2'],
  [0xa5, 'Norfair Remix'],
  [0xa6, "Toad's Turnpike"],
  [0xa7, 'Tal Tal Heights Remix'],
  [0xa9, 'Winter Dream Land'],
  [0xab, 'Glacial River Remix'],
  [0xad, 'Dragon King Remix'],
  [0xb0, "Dracula's Castle"],
  [0xb1, 'Reverse Castle'],
  [0xb3, 'Mt. Dedede'],
  [0xb4, 'Edo Town'],
  [0xb5, 'Deku Tree DL'],
  [0xb6, 'Crateria DL'],
  [0xb8, 'First Destination Remix'],
  [0xba, 'Twilight City'],
  [0xbb, 'Melrode'],
  [0xbc, 'Meta Crystent'],
  [0xbe, "Grim Reaper's Cavern"],
  [0xbf, 'Scuttle Town'],
  [0xc0, "Big Boo's Haunt"],
  [0xc1, 'Dinosaur Land'],
  [0xc3, 'Spawned Fear'],
  [0xc4, 'Smashville Remix'],
  [0xc6, 'Poke Floats'],
  [0xc7, 'Big Snowman'],
  [0xc8, 'Dream Land Beta DL'],
  [0xc9, 'LMAO Castle'],
  [0xca, 'Discovery Falls'],
  [0xcc, 'Discovery Falls Remix'],
  [0xcd, 'N64 Remix'],
  [0xd1, 'Soccer'],
  [0xd2, 'Time Twister'],
  [0xd3, 'Time Twister'],
  [0xd4, 'N. Sanity Beach'],
  [0xd5, 'Snow Go'],
  [0xd6, 'Future Frenzy'],
  [0xd7, 'Autumn How to Play'],
];

// nFTKind (src/ft/ftdef.h). 0x00-0x0B are the twelve VS fighters.
const CHARACTERS: ReadonlyArray<readonly [number, string]> = [
  [0x00, 'Mario'],
  [0x01, 'Fox'],
  [0x02, 'Donkey Kong'],
  [0x03, 'Samus'],
  [0x04, 'Luigi'],
  [0x05, 'Link'],
  [0x06, 'Yoshi'],
  [0x07, 'Captain Falcon'],
  [0x08, 'Kirby'],
  [0x09, 'Pikachu'],
  [0x0a, 'Jigglypuff'],
  [0x0b, 'Ness'],
  [0x0c, 'Master Hand'],
  [0x0d, 'Metal Mario'],
  [0x0e, 'Polygon Mario'],
  [0x0f, 'Polygon Fox'],
  [0x10, 'Polygon Donkey Kong'],
  [0x11, 'Polygon Samus'],
  [0x12, 'Polygon Luigi'],
  [0x13, 'Polygon Link'],
  [0x14, 'Polygon Yoshi'],
  [0x15, 'Polygon Captain Falcon'],
  [0x16, 'Polygon Kirby'],
  [0x17, 'Polygon Pikachu'],
  [0x18, 'Polygon Jigglypuff'],
  [0x19, 'Polygon Ness'],
  [0x1a, 'Giant Donkey Kong'],
];
// Remix fighters (Character.asm `define_character` order). J- and E- are the
// game's Japanese and European variants, which Remix keeps as separate fighters.
const REMIX_CHARACTERS: ReadonlyArray<readonly [number, string]> = [
  [0x1d, 'Falco'],
  [0x1e, 'Ganondorf'],
  [0x1f, 'Young Link'],
  [0x20, 'Dr. Mario'],
  [0x21, 'Wario'],
  [0x22, 'Dark Samus'],
  [0x23, 'E-Link'],
  [0x24, 'J-Samus'],
  [0x25, 'J-Ness'],
  [0x26, 'Lucas'],
  [0x27, 'J-Link'],
  [0x28, 'J-Captain Falcon'],
  [0x29, 'J-Fox'],
  [0x2a, 'J-Mario'],
  [0x2b, 'J-Luigi'],
  [0x2c, 'J-Donkey Kong'],
  [0x2d, 'E-Pikachu'],
  [0x2e, 'J-Jigglypuff'],
  [0x2f, 'E-Jigglypuff'],
  [0x30, 'J-Kirby'],
  [0x31, 'J-Yoshi'],
  [0x32, 'J-Pikachu'],
  [0x33, 'E-Samus'],
  [0x34, 'Bowser'],
  [0x35, 'Giga Bowser'],
  [0x36, 'Piano'],
  [0x37, 'Wolf'],
  [0x38, 'Conker'],
  [0x39, 'Mewtwo'],
  [0x3a, 'Marth'],
  [0x3b, 'Sonic'],
  [0x3c, 'Sandbag'],
  [0x3d, 'Super Sonic'],
  [0x3e, 'Sheik'],
  [0x3f, 'Marina'],
  [0x40, 'Dedede'],
  [0x41, 'Goemon'],
  [0x42, 'Peppy'],
  [0x43, 'Slippy'],
  [0x44, 'Banjo'],
  [0x45, 'Metal Luigi'],
  [0x46, 'Ebisumaru'],
  [0x47, 'Dragon King'],
  [0x48, 'Crash'],
  [0x49, 'Peach'],
  [0x4a, 'Roy'],
  [0x4b, 'Dr. Luigi'],
  [0x4c, 'Lanky'],
  [0x4d, 'Polygon Wario'],
  [0x4e, 'Polygon Lucas'],
  [0x4f, 'Polygon Bowser'],
  [0x50, 'Polygon Wolf'],
  [0x51, 'Polygon Dr. Mario'],
  [0x52, 'Polygon Sonic'],
  [0x53, 'Polygon Sheik'],
  [0x54, 'Polygon Marina'],
  [0x55, 'Polygon Falco'],
  [0x56, 'Polygon Ganondorf'],
  [0x57, 'Polygon Dark Samus'],
  [0x58, 'Polygon Marth'],
  [0x59, 'Polygon Mewtwo'],
  [0x5a, 'Polygon Dedede'],
  [0x5b, 'Polygon Young Link'],
  [0x5c, 'Polygon Goemon'],
  [0x5d, 'Polygon Conker'],
  [0x5e, 'Polygon Banjo'],
  [0x5f, 'Polygon Peach'],
  [0x60, 'Polygon Crash'],
];

const sharedSetup = {
  items: {
    none: 'None',
    'very-low': 'Very Low',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    'very-high': 'Very High',
  },
  teamAttack: { on: 'On', off: 'Off' },
};
const sharedModes = { time: 'Time', stock: 'Stock', 'time-teams': 'Time (teams)', 'stock-teams': 'Stock (teams)' };
const moments = { ko: 'KO', sd: 'Self-destruct' };

const createSmashReader = (
  game: 'ssb64' | 'smash-remix',
  title: string,
  stageList: ReadonlyArray<readonly [number, string]>,
  characterList: ReadonlyArray<readonly [number, string]>,
): GameReader => {
  const stages = table(stageList);
  const characters = table(characterList);
  const names: GameNames = {
    game: title,
    modes: sharedModes,
    where: stages.names,
    characters: characters.names,
    moments,
    setup: sharedSetup,
  };
  return {
    game,
    names,
    signature: [],
    observe: (mem) => {
      const scene = mem.u8(SCENE);
      if (scene === VS_BATTLE) return PLAY;
      if (scene !== VS_RESULTS || mem.u8(SCENE_PREV) !== VS_BATTLE || mem.u8(IS_RESET) !== 0) return IDLE;
      const kind = KINDS[mem.s32(RESULTS_KIND)];
      if (!kind || mem.s32(RESULTS_TICS) <= 0) return IDLE;

      const teams = kind.endsWith('-teams');
      const players: PlayerResult[] = [];
      for (let i = 0; i < 4; i++) {
        const p = BATTLE + PLAYER + PLAYER_SIZE * i;
        if (mem.s32(RESULTS_PRESENT + 4 * i) === 0 || mem.u8(p + KIND) !== 0) continue;
        const place = mem.s32(RESULTS_PLACES + 4 * i);
        const stats: Stats = {
          kos: mem.s32(p + KOS),
          falls: mem.s32(p + FALLS),
          selfDestructs: mem.s32(p + SELF_DESTRUCTS),
          damageDealt: mem.s32(p + DAMAGE_GIVEN),
          damageTaken: mem.s32(p + DAMAGE_TAKEN),
        };
        if (kind.startsWith('stock')) stats.stocksLeft = Math.max(mem.s8(p + STOCKS) + 1, 0);
        players.push({
          port: i,
          place: place >= 0 && place < 4 ? place + 1 : null,
          team: teams ? mem.u8(p + TEAM) : null,
          character: characters.byId.get(mem.u8(p + CHARACTER)) ?? null,
          stats,
        });
      }
      const rules = mem.u8(BATTLE + RULES);
      const setup: Record<string, string | number> = {};
      const minutes = mem.u8(BATTLE + TIME_LIMIT);
      if (rules & 1 && minutes !== INFINITE_TIME) setup.minutes = minutes;
      if (rules & 2) setup.stocks = mem.u8(BATTLE + STOCK_SETTING) + 1;
      const items = ITEM_RATES[mem.u8(BATTLE + ITEM_RATE)];
      if (items) setup.items = items;
      if (teams) setup.teamAttack = mem.u8(BATTLE + TEAM_ATTACK) ? 'on' : 'off';
      return {
        phase: 'final',
        result: {
          game,
          mode: kind,
          verified: false,
          where: stages.byId.get(mem.u8(BATTLE + STAGE)) ?? null,
          setup,
          players,
          winners: bestPlaced(players),
          summary: null,
        },
      };
    },
    watch: (mem, seen, emit) => watchKos(mem, seen, emit),
  };
};

/**
 * KOs and self-destructs, from the active battle record (Sudden Death keeps
 * its own, so its KOs count too). A fall is a KO by whoever's KOs-on-this-
 * player went up, else a self-destruct; `n` is the % last seen before it.
 * When Sudden Death starts (the normal record gives way to its own), the
 * counters re-baseline. A new match that began without this one finishing
 * shows as a different stage, Sudden Death's record giving way to the normal
 * one, or the battle clock or a counter going back within a record. Only the
 * battle scene is watched, so nothing after it is reported.
 */
const watchKos = (
  mem: Mem,
  seen: Map<string, number>,
  emit: Parameters<NonNullable<GameReader['watch']>>[2],
): 'restart' | undefined => {
  if (mem.u8(SCENE) !== VS_BATTLE) return undefined;
  const record = mem.ptr(ACTIVE_BATTLE);
  if (record === null) return undefined;
  const at = (i: number) => record + PLAYER + PLAYER_SIZE * i;
  const ports = [0, 1, 2, 3].filter((i) => mem.u8(at(i) + KIND) !== ABSENT);
  const stage = mem.u8(record + STAGE);
  const clock = mem.u32(record + CLOCK);
  const counters = new Map<string, number>();
  for (const k of ports) for (const v of ports) counters.set(`ko${k}${v}`, mem.s32(at(k) + KOS_ON + 4 * v));
  for (const v of ports) {
    counters.set(`fall${v}`, mem.s32(at(v) + FALLS));
    counters.set(`sd${v}`, mem.s32(at(v) + SELF_DESTRUCTS));
  }
  const was = seen.get('record');
  if (was !== undefined) {
    if (stage !== seen.get('stage')) return 'restart';
    if (was === record) {
      const back = [...counters].some(([key, now]) => now < (seen.get(key) ?? 0));
      if (back || clock < (seen.get('clock') ?? 0)) return 'restart';
    } else if (record !== SUDDEN_DEATH) {
      return 'restart';
    }
  }
  const fresh = was !== record;
  seen.set('record', record);
  seen.set('stage', stage);
  seen.set('clock', clock);
  const delta = (key: string) => {
    const now = counters.get(key) ?? 0;
    const before = seen.get(key);
    seen.set(key, now);
    return fresh || before === undefined ? 0 : Math.max(now - before, 0);
  };
  const kosOn = new Map<string, number>();
  for (const k of ports) for (const v of ports) kosOn.set(`${k}>${v}`, delta(`ko${k}${v}`));
  for (const v of ports) {
    const percentBefore = seen.get(`pc${v}`) ?? null;
    seen.set(`pc${v}`, mem.s32(at(v) + PERCENT));
    let falls = delta(`fall${v}`);
    let sds = delta(`sd${v}`);
    for (const k of ports) {
      for (let c = kosOn.get(`${k}>${v}`) ?? 0; c > 0 && falls > 0; c--, falls--) {
        emit({ kind: 'ko', by: k, on: v, n: percentBefore });
      }
    }
    for (; sds > 0 && falls > 0; sds--, falls--) emit({ kind: 'sd', by: null, on: v, n: percentBefore });
    for (; falls > 0; falls--) emit({ kind: 'ko', by: null, on: v, n: percentBefore });
  }
  return undefined;
};

export const ssb64 = createSmashReader('ssb64', 'Super Smash Bros.', STAGES, CHARACTERS);
export const smashRemix = createSmashReader(
  'smash-remix',
  'Smash Remix',
  [...STAGES, ...REMIX_STAGES],
  [...CHARACTERS, ...REMIX_CHARACTERS],
);
