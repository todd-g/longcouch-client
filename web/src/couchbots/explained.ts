/*
 * How each CouchBot level plays, in more depth than levels.ts's one-line
 * tells: the words in the level dialog (explain.ts). Every line comes from
 * the bots' code; the comments say where. When a bot changes, change its
 * lines here, and the measured results only when a new batch is measured.
 *
 * GoldenEye: web/src/dojo/game/ge/reflexes.ts (SKILL_PROFILES), read by
 * controller.ts (reaction, aim drift), pilot.ts (strafe, crouch, retreat,
 * mistakes, pickup timing, respawn staging) and perception.ts (who it knows
 * about, and what it can see). The game clock runs 60 ticks a second.
 * Mario Kart: web/src/dojo/game/mk64/racer.ts (SKILL), 60 frames a second;
 * speeds are km/h (memory.ts readKart, tools/dojo/README.md).
 * Mario Tennis: web/src/dojo/game/tennis/shots.ts (TENNIS_LEVELS, chooseShot,
 * aimShot), read by bot.ts (serve, footwork, the wrong-side guess), 60 frames
 * a second; measured in tools/dojo/TENNIS-BOT-VERSIONS.md (v3).
 * Diddy Kong Racing: web/src/dojo/game/dkr/levels.ts (DKR_LEVELS, chooseRed,
 * basicMissile), hit-and-run.ts (after a shot), red-race.ts (the race for
 * reds), evasion.ts (who it dodges, and how) and ledges.ts (the drops off
 * Icicle Pyramid's floors), 60 frames a second; measured in
 * tools/dojo/DKR-BOT-VERSIONS.md (v7) and its 8-battle pairs.
 */
import { type CouchBotGame, type Level, SHORT_SET } from './levels.ts';

export interface LevelStory {
  /** Who it is, in one line. */
  readonly sketch: string;
  /** What it does, literally, with the numbers. */
  readonly plays: readonly string[];
  /** Moments a player actually sees. */
  readonly notice: readonly string[];
}

const STORIES: Readonly<Record<CouchBotGame, Readonly<Record<Level, LevelStory>>>> = {
  goldeneye: {
    easy: {
      sketch: 'Sleepy, forgetful, and not much of a shot.',
      plays: [
        // reactionDelayTicks 27.
        'Waits 0.45 seconds after it sees you before it shoots.',
        // headAimChance 0; aimNoise 17 drifts up to ±18.7°.
        'Aims at your body, never your head, and its aim drifts up to about 19° either side.',
        // turnGain 0.51, turnOvershoot 0.5.
        'Turns slowly, swings past you, then swings back.',
        // strafeIntensity 0.12 (2 ticks in 12), crouchChance 0, peek false, retreatChance 0.
        'Barely strafes. Never crouches, peeks round corners or backs off: it fights to the end.',
        // ownContactsOnly, hearingRadius 750, awarenessTicks 180 (forgotten at 3×).
        'Only knows where you are when it sees you or hears you shoot nearby.',
        // pickups 'touch', reloadThreshold 0.
        'Picks up guns and ammo only when it walks over them, unless it has none. Reloads only when it’s empty.',
      ],
      notice: [
        // perception.ts knownPlayers: an unseen contact expires 540 ticks after it was stored.
        'Duck round a corner and wait. Within about 9 seconds it forgets you, and wanders off.',
        // mistake 'wrong-turn': 105 ticks, every 1,800–3,600 ticks, while walking with nobody in sight.
        'Every 30 seconds to a minute it stops dead, or turns round where it stands, for nearly two seconds.',
        // fireWindowScale 1.35: up to 47° off at close range.
        'It pulls the trigger when it’s only roughly facing you, so a lot of its shots go wide.',
      ],
    },
    medium: {
      sketch: 'Your mate who used to be good at this.',
      plays: [
        // reactionDelayTicks 15 (the default).
        'Waits a quarter of a second (0.25 s) before it shoots.',
        // headAimChance 0.5, aimNoise 8 (±8.8°).
        'Goes for your head about half the time. Its aim drifts up to about 9°.',
        // strafeIntensity 0.65 (8 ticks in 12), crouchChance 0.35 beyond close range.
        'Strafes most of the time, and crouches in about a third of its longer-range fights.',
        // awarenessTicks 60, not ownContactsOnly.
        'Knows roughly where everyone is, but its picture can be a second old.',
        // survivorThreshold 0.4 (health and armour together), retreatChance 0.5.
        'When it’s badly hurt (under 40% health, counting armour), it backs off about half the time.',
        // pickups 'route' (225 units), reloadThreshold 0.3.
        'Grabs guns and ammo close to where it’s going, and reloads below 30%.',
      ],
      notice: [
        // mistake 'late-reaction': +45 ticks, every 1,800–3,600 ticks.
        'Every 30 seconds to a minute it hesitates: a whole second before it shoots, not a quarter.',
        // pilot.ts contactRoll: head or body is rolled once per encounter.
        'It decides once per fight: some fights it’s at your head, some at your chest.',
      ],
    },
    hard: {
      sketch: 'The friend who watches your corner of the screen, and never stops moving.',
      plays: [
        // reactionDelayTicks 9.
        'Shoots 0.15 seconds after it sees you.',
        // headAimChance 1, turnGain 1.85, aimNoise 0.35 (±0.4°).
        'Always goes for your head, turns fast, and its aim drifts less than half a degree.',
        // strafeIntensity 1, crouchChance 1 beyond close range (moverCrouchRange).
        'Never stops strafing, and crouches whenever it’s shooting at you from more than a few steps away.',
        // peek: gear-duelist.ts, 38 ticks out, then back into cover.
        'Peeks round corners: steps out, shoots for about two-thirds of a second, steps back.',
        // awarenessTicks 0: every player's position, every tick.
        'Always knows where everyone is.',
        // retreatChance 1, then recover() heads for armour.
        'When it’s badly hurt it backs off, goes for armour, then comes back.',
      ],
      notice: [
        // awarenessTicks 0 plus pursuit.ts interceptOpponent.
        'It always knows which way you went, and heads you off.',
        'Shoot at it from far away and it drops into a crouch.',
        'Hurt it and it leaves, then comes back wearing armour.',
      ],
    },
    unfair: {
      sketch: 'Knows where you’ll respawn before you do.',
      plays: [
        // reactionDelayTicks 0, aimNoise 0.
        'No reaction time at all. The moment it has a clear line to your head, it shoots.',
        // instantAim: room-bots.ts writes its yaw and pitch (memory.ts snapView).
        'Doesn’t turn to aim. It snaps its view straight onto your head.',
        // perception.ts inspect(headOnly, unrestricted): no field of view, but walls still count.
        'Sees you even when you’re behind it, as long as nothing’s in the way. Walls and doors still stop it.',
        // exactPickupTimers: reads every pickup's own timer; pilot.ts denialPickup.
        'Knows exactly when every gun, ammo box and body armour comes back, and times its run to arrive as one it wants appears.',
        // predictRespawn: memory.ts respawnPad, openings.ts nextTempleSpawn.
        'Reads the game’s respawn counter, works out where you’ll come back, and heads there.',
        'Everything Hard does, too: strafes, crouches, peeks, and backs off when it’s hurt.',
      ],
      notice: [
        // pilot.ts stageRespawn: 1,080 units out (inside 1,000 the game picks another pad), aimed at head height.
        'You respawn and it’s already there, aimed at head height, just far enough back that the game doesn’t move you somewhere else.',
        // pilot.ts anticipatedOpening, with instant aim.
        'Before you come through a doorway, it’s already looking at it.',
        'Creep up behind it, and it spins round the instant it can see your head.',
      ],
    },
  },
  mk64: {
    easy: {
      sketch: 'Drives like there’s a cake in the back.',
      plays: [
        // straightSpeed 49, turnSpeed 34.
        'Eases off the gas at 49 km/h on the straights, and slows to 34 for corners.',
        // line 0: the centre of the game's own racing path.
        'Drives down the middle of the road: the path the game’s own computer racers follow.',
        // driftCurve Infinity, rocket false.
        'Never drifts, and no rocket start.',
        // itemDelay 95 frames.
        'Waits at least 1.6 seconds before it uses an item.',
        // No boxTarget below Hard.
        'Gets items only from boxes it happens to drive through.',
      ],
      notice: [
        'At the start it just rolls off the line.',
        'It lifts off the gas on every straight, so that’s where you catch it.',
        'Grab an item next to it, and you’ve got a second and a half before it uses its own.',
      ],
    },
    medium: {
      sketch: 'Drives like a driving instructor: tidy lines, no drifting.',
      plays: [
        // straightSpeed 63, turnSpeed 43.
        'Eases off at 63 km/h on the straights, and takes corners at 43.',
        // line 8.
        'Cuts a little to the inside of each corner.',
        'Never drifts, and no rocket start.',
        // itemDelay 55 frames.
        'Waits at least 0.9 seconds before it uses an item.',
        'Gets items only from boxes it happens to drive through.',
      ],
      notice: [
        'It never hops or drifts, so long bends are where you get past.',
        // createKartRacer: no randomness.
        'It never makes a mistake on purpose: no random wobbles, just a tidy line.',
      ],
    },
    hard: {
      sketch: 'Floors it, drifts, and knows the shortcut.',
      plays: [
        // straightSpeed 160 (no limit), turnSpeed 52.
        'Never lifts on the straights, and takes corners at 52 km/h.',
        // driftCurve 0.48 rad, 55 frames, countersteer for the mini-turbo.
        'Drifts any bend sharper than about 27°, for up to 0.9 seconds, and charges the mini-turbo.',
        // rocket: holds A on the game's own start cue.
        'Rocket-starts on the game’s own start cue.',
        // boxTarget; itemDelay 28 frames.
        'Steers for item boxes when it has nothing, and can use an item half a second after it gets one.',
        // line 16.
        'Cuts to the inside of corners.',
        // route(): the shortest of the game's paths on Yoshi Valley.
        'Takes the shortest way through Yoshi Valley’s maze.',
      ],
      notice: [
        'It rocket-starts off the line. Do the same, or you’re chasing it.',
        'It swerves for item boxes when its hands are empty.',
        'On Yoshi Valley it takes the short way through the maze.',
      ],
    },
    unfair: {
      sketch: 'Corners like the brakes are just for show.',
      plays: [
        // turnSpeed 61 vs Easy's 34.
        'Never lifts on the straights, and takes corners at 61 km/h, nearly twice as fast as Easy.',
        // driftCurve 0.48 rad and 55 frames, the same as Hard (#205).
        'Drifts the same bends as Hard, sharper than about 27°, and charges the mini-turbo.',
        // line 24.
        'Takes the tightest line of all to the inside of each corner.',
        // itemDelay 8 frames, then the same item rules as everyone.
        'Can use an item 0.13 seconds after it gets one, if there’s someone to hit.',
        'Rocket starts, steers for item boxes, and takes Yoshi Valley’s short way, like Hard.',
      ],
      notice: [
        // turnSpeed 61 vs Hard's 52; line 24 vs 16.
        'Its edge over Hard is the corners: 9 km/h quicker through each one, on a tighter line.',
        // NARROW_COURSES: line 0, no drifting, corners at 46 at most.
        'On Choco Mountain, Bowser’s Castle, Banshee Boardwalk and Yoshi Valley it keeps to the middle, doesn’t drift, and corners at 46 km/h, like Hard. That’s your chance.',
        // MK64 deals the strong items (stars, lightning, blue shells) to the karts at the back.
        'Mario Kart hands the best items to whoever’s at the back, so stay close: it doesn’t win every race.',
      ],
    },
  },
  'mario-tennis': {
    easy: {
      sketch: 'Your uncle at the club: slow to start, and never quite sure which way it’s going.',
      plays: [
        // pace 0.77.
        'Runs with the stick pushed about three-quarters of the way: the slowest feet of the four.',
        // reaction 12 frames.
        'Waits 0.2 seconds after you hit the ball before it starts to move.',
        // misread every 4, width 190: rallies only, corrected at the bounce.
        'About every 4th shot of a rally it sets off for the wrong side, and only turns round when the ball bounces.',
        // chargeEvery 6.
        'Charges one shot in six.',
        // aim 0.
        'Doesn’t aim. It never pushes the stick as it hits.',
        // serveButtons B, serveOffset +9 ticks.
        'Serves with B, a little after the top of the toss.',
      ],
      notice: [
        'Hit it to one side, then the other: about every 4th shot it runs the wrong way first.',
        // bot.ts: back to the middle of its baseline between shots, every level.
        'After every shot it goes back to the middle of its baseline, so the corners are yours.',
        // chooseShot: a lob when you're near the net, every level.
        'Come in to the net and it lobs over you.',
      ],
    },
    medium: {
      sketch: 'A steady club player: back it comes, a bit harder every other shot.',
      plays: [
        // pace 0.87, reaction 7 frames.
        'Runs with the stick pushed most of the way, and starts moving 0.12 seconds after you hit it.',
        // misread every 8, width 175.
        'About every 8th shot of a rally it sets off for the wrong side, and turns round at the bounce.',
        // chargeEvery 2.
        'Charges every other shot.',
        // aim 0.44 toward the open side.
        'Angles its shots a little away from you.',
        // serveButtons A+B, serveOffset +5.
        'Serves with A and B together, just after the top of the toss.',
      ],
      notice: [
        'Every other shot comes back charged, so it’s harder to get to.',
        'It still guesses wrong now and then. Keep moving it side to side.',
      ],
    },
    hard: {
      sketch: 'Moves you side to side, and runs in the moment you leave one short.',
      plays: [
        // pace 0.98, reaction 3 frames.
        'Runs flat out, and starts moving 0.05 seconds after you hit it.',
        // misread every 12, width 165.
        'Guesses the wrong side rarely: about every 12th shot of a rally.',
        // chargeEvery 1.
        'Charges every shot.',
        // aim 0.76.
        'Aims for the side of the court you aren’t on.',
        // approach true: predictContact meets a short ball early.
        'Runs in to meet a short ball, right up to the net if that’s where it bounces.',
        // chooseShot: drop when you're deep and it's inside the baseline, every 3rd shot.
        'When you’re back behind your baseline and it’s inside its own, every third shot is a drop shot.',
      ],
      notice: [
        'Leave one short and it runs in to take it early.',
        'Stay deep and it drops one just over the net.',
        // TENNIS-BOT-VERSIONS.md, short room set: 11:13, longest rally 60.
        'Our test set against it took 11 minutes, with a 60-shot rally.',
      ],
    },
    unfair: {
      sketch: 'Knows where the ball will land before it’s left your racket.',
      plays: [
        // misread null, reaction 0.
        'Never guesses wrong. It starts moving the moment you hit the ball.',
        // pace 1, chargeEvery 1, aim 0.96.
        'Runs flat out, charges every shot, and aims for the open side as far as it can.',
        // aimShot wrongFoot: every 3rd shot, when you're on the move.
        'If you’re running to cover the open side, every third shot goes back behind you.',
        // bot.ts canReachStar: only Unfair goes for the smash marker.
        'When the star for a smash shows on its side, it runs under it and smashes.',
        // serveOffset 0, the NICE window.
        'Serves on the exact tick for a NICE serve, aimed to the side.',
        'Runs in for a short ball and plays the drop shot, like Hard.',
      ],
      notice: [
        // TENNIS-BOT-VERSIONS.md v3: 14 of 14 in the six-game room set, 5 of 5 in the short one.
        'In our tests it hit a NICE serve every time it served.',
        // Hard–Unfair ladder: rallies up to 70 returns; room fixture: 77.
        'Rallies against it run very long: past 70 shots in our tests.',
        // Hard–Unfair ladder: 8–0 in sets, 64–2 in points.
        'Against Hard it won 8 sets of 8, and 64 points to 2.',
      ],
    },
  },
  dkr: {
    easy: {
      sketch: 'Out for a drive with a pocketful of missiles.',
      plays: [
        // basicMissile: basicEvery 1.
        'Fires plain missiles every time. They fly straight; they never home in.',
        // shotDelay 19 frames, shotCone 69°.
        'Waits about 0.3 seconds once you’re in its sights, and fires when it’s only roughly facing you.',
        // handbrakeAt Infinity; route: ramps cost 1.45×, junctions 1.22×.
        'Never pulls the handbrake, so it swings wide round corners, and it takes ramps only when there’s no other way.',
        // No afterShot, evasion null.
        'Never dodges, and after it shoots it hangs around where it was.',
        // chooseRed, no redRace; every level ignores shields and mines.
        'Goes for its closest red balloon, and only ever red ones: never shields or mines.',
      ],
      notice: [
        'Stay out of its nose: its missiles only go where it’s pointing.',
        'After it fires it stays put, so fire straight back.',
        'Get on its inside at a corner: it swings wide.',
      ],
    },
    medium: {
      sketch: 'Does the basics right: two reds, then a homing missile.',
      plays: [
        // basicEvery 0: it fires only once a second red makes the missile homing.
        'Always picks up two red balloons before it fires, so every missile homes in.',
        // shotDelay 0, shotRange 2150 against Easy's 1250; maxSpeed 9.4, handbrakeAt 0.9.
        'Shoots the moment you’re in its sights, from further off than Easy. Quicker, too, and handbrakes round the tightest turns.',
        // redRace giveUp 22.
        'Races for red balloons, but gives up a race it’s clearly losing and goes for another.',
        // afterShot 'rearm': 32 frames after a shot from under 500 units.
        'After a close shot it can pause for half a second, then drives to its next red, wherever you are.',
        // evasion: range 410, impactFrames 11, tactic corner.
        'When a kart locks on from close behind, or a missile is about to hit, it ducks round a tight corner.',
      ],
      notice: [
        'It doesn’t get away after it fires. That’s your moment to shoot back.',
        'Lock on from further back and it doesn’t see you coming.',
        // DKR-BOT-VERSIONS.md v7 paired results.
        'Our test: it beat Easy in all 8 battles.',
      ],
    },
    hard: {
      sketch: 'Shoots, then gets out of your way before you can answer.',
      plays: [
        // basicEvery 0; leadFrames 10, aimFrames 5.
        'Only homing missiles. It aims a little ahead of where you’re going, and waits for its aim to settle before it fires.',
        // redRace giveUp 3, anticipate; openingGreens.
        'At the start it keeps out of a lane lined up with green balloons, and it only races for reds it can reach first.',
        // afterShot 'turn': hit-and-run.ts exitsTowardRed, startDeparture (no ledge drops), redExposure.
        'After it shoots it leaves, by a tight turn, a nearby ramp or an open lane, toward its next two reds and away from you.',
        // evasion: range 480, closeLock, impactFrames 24, ramp-or-corner, preferFloor.ramp.
        'When a kart locks on from close behind, or a missile is about to hit, it heads for another floor up a ramp if one is close; otherwise it takes a tight corner.',
        // maxSpeed 11, handbrakeAt 0.61.
        'Faster again, and handbrakes into more of the corners.',
      ],
      notice: [
        'It shoots, then leaves, so you can’t fire straight back. Do the same to it.',
        'It shoots where you’re going: turn just as it fires.',
        // DKR-BOT-VERSIONS.md v7 paired results.
        'Our test: it beat Medium in 6 battles of 8.',
      ],
    },
    unfair: {
      sketch: 'Shoots and is gone before you see where it went.',
      plays: [
        // maxSpeed 12, lookAhead 110.
        'The fastest of the four, and it cuts the gentle corners.',
        // chooseRed/raceRed with redExposure (expert), timeRespawns; redRace drops.
        'Picks red balloons where nobody else is, times its arrival for when they come back, and weighs the ramps against dropping off a ledge to get there.',
        // afterShot 'flank': flankPoint.
        'Comes at you from the side by another route, rather than head on.',
        // startDeparture with expert ledge drops (ledges.ts).
        'Shoots and is gone, often off a ledge to the floor below, then comes back.',
        // closeLock, trackIncoming, counterattack.
        'Reacts to a kart locking on from close behind and to missiles flying at it, and fires back once a chaser has fired or overshot.',
      ],
      notice: [
        'Fire too early and it’s gone off a ledge, then it comes back for you.',
        'It rarely comes at you head on: watch the side routes.',
        // DKR-BOT-VERSIONS.md v7 paired results.
        'Our test: it beat Hard in 6 battles of 8.',
      ],
    },
  },
};

/** How `level` plays `game`. */
export const levelStory = (game: CouchBotGame, level: Level): LevelStory => STORIES[game][level];

/** One line of the "All four" table: what each level does about one thing. */
export interface CompareRow {
  readonly label: string;
  readonly cells: Readonly<Record<Level, string>>;
}

const COMPARE: Readonly<Record<CouchBotGame, readonly CompareRow[]>> = {
  goldeneye: [
    { label: 'Shoots after', cells: { easy: '0.45 s', medium: '0.25 s', hard: '0.15 s', unfair: 'No wait' } },
    {
      label: 'Aims at',
      cells: {
        easy: 'Your body',
        medium: 'Your head, half the time',
        hard: 'Your head',
        unfair: 'Your head, snapped on',
      },
    },
    { label: 'Aim drift', cells: { easy: 'Up to 19°', medium: 'Up to 9°', hard: 'Under 0.5°', unfair: 'None' } },
    { label: 'Strafes', cells: { easy: 'Barely', medium: 'Mostly', hard: 'Always', unfair: 'Always' } },
    {
      label: 'Crouches and peeks',
      cells: { easy: 'No', medium: 'Crouches in some fights', hard: 'Yes', unfair: 'Yes' },
    },
    {
      label: 'Knows where you are',
      cells: {
        easy: 'When it sees or hears you',
        medium: 'Roughly, a second late',
        hard: 'Always',
        unfair: 'Always, and where you’ll respawn',
      },
    },
    { label: 'Backs off when hurt', cells: { easy: 'Never', medium: 'Half the time', hard: 'Yes', unfair: 'Yes' } },
    {
      label: 'Guns and ammo',
      cells: {
        easy: 'What it walks over',
        medium: 'Near its path',
        hard: 'Sweeps every room',
        unfair: 'Knows when each comes back',
      },
    },
    {
      label: 'Slips up',
      cells: {
        easy: 'Stops or spins, every 30–60 s',
        medium: 'Hesitates, every 30–60 s',
        hard: 'Never on purpose',
        unfair: 'Never on purpose',
      },
    },
  ],
  mk64: [
    {
      label: 'Straights',
      cells: { easy: 'Eases off at 49 km/h', medium: 'Eases off at 63 km/h', hard: 'Flat out', unfair: 'Flat out' },
    },
    { label: 'Corners', cells: { easy: '34 km/h', medium: '43 km/h', hard: '52 km/h', unfair: '61 km/h' } },
    {
      label: 'Line',
      cells: { easy: 'Middle of the road', medium: 'A little inside', hard: 'Inside', unfair: 'Tightest inside' },
    },
    {
      label: 'Drifts',
      cells: { easy: 'Never', medium: 'Never', hard: 'Bends over 27°', unfair: 'Bends over 27°' },
    },
    { label: 'Rocket start', cells: { easy: 'No', medium: 'No', hard: 'Yes', unfair: 'Yes' } },
    { label: 'Uses items after', cells: { easy: '1.6 s', medium: '0.9 s', hard: '0.5 s', unfair: '0.13 s' } },
    {
      label: 'Item boxes',
      cells: { easy: 'If it hits one', medium: 'If it hits one', hard: 'Steers for them', unfair: 'Steers for them' },
    },
    { label: 'Yoshi Valley short way', cells: { easy: 'No', medium: 'No', hard: 'Yes', unfair: 'Yes' } },
  ],
  'mario-tennis': [
    { label: 'Runs with the stick at', cells: { easy: '77%', medium: '87%', hard: '98%', unfair: '100%' } },
    { label: 'Starts moving after', cells: { easy: '0.2 s', medium: '0.12 s', hard: '0.05 s', unfair: 'No wait' } },
    {
      label: 'Runs the wrong way',
      cells: { easy: 'Every 4th shot', medium: 'Every 8th shot', hard: 'Every 12th shot', unfair: 'Never' },
    },
    {
      label: 'Charges',
      cells: { easy: '1 shot in 6', medium: 'Every other shot', hard: 'Every shot', unfair: 'Every shot' },
    },
    {
      label: 'Aims',
      cells: {
        easy: 'It doesn’t',
        medium: 'A little away from you',
        hard: 'The open side',
        unfair: 'The open side, or behind you',
      },
    },
    {
      label: 'A short ball',
      cells: { easy: 'Waits back', medium: 'Waits back', hard: 'Comes in', unfair: 'Comes in' },
    },
    {
      label: 'Serves',
      cells: {
        easy: 'B, after the top',
        medium: 'A and B, just after the top',
        hard: 'A and B, at the top, to the side',
        unfair: 'NICE, to the side',
      },
    },
    { label: 'Goes for the smash star', cells: { easy: 'No', medium: 'No', hard: 'No', unfair: 'Yes' } },
    // TENNIS-BOT-VERSIONS.md, short room set, against our scripted player.
    {
      label: 'A set took, in our test',
      cells: { easy: '2½ minutes', medium: '5 minutes', hard: '11 minutes', unfair: '3 minutes' },
    },
  ],
  dkr: [
    {
      label: 'Missiles',
      cells: { easy: 'Plain, straight', medium: 'Homing', hard: 'Homing', unfair: 'Homing' },
    },
    {
      label: 'Shoots',
      cells: { easy: 'After 0.3 s', medium: 'At once', hard: 'Once its aim settles', unfair: 'Once its aim settles' },
    },
    { label: 'Aims ahead of you', cells: { easy: 'No', medium: 'No', hard: 'A little', unfair: 'Further' } },
    {
      label: 'Red balloons',
      cells: {
        easy: 'Its closest',
        medium: 'Gives up a race it’s losing',
        hard: 'Only races it can win',
        unfair: 'Where nobody else is, timed',
      },
    },
    {
      label: 'After it shoots',
      cells: {
        easy: 'Stays put',
        medium: 'Can pause, then its next red',
        hard: 'Leaves by a turn, ramp or open lane',
        unfair: 'Gone, often off a ledge',
      },
    },
    { label: 'Comes at you', cells: { easy: 'Head on', medium: 'Head on', hard: 'Head on', unfair: 'From the side' } },
    {
      label: 'Dodges',
      cells: {
        easy: 'Never',
        medium: 'A close lock, or a missile about to hit',
        hard: 'A close lock, or a missile about to hit',
        unfair: 'A close lock, or a missile on its way',
      },
    },
    {
      label: 'Gets away by',
      cells: {
        easy: '—',
        medium: 'A tight corner',
        hard: 'A ramp or a corner',
        unfair: 'Whichever is quickest, ledges too',
      },
    },
    { label: 'Fires back', cells: { easy: 'No', medium: 'No', hard: 'No', unfair: 'Yes' } },
    { label: 'Shields and mines', cells: { easy: 'Never', medium: 'Never', hard: 'Never', unfair: 'Never' } },
  ],
};

/** The "All four" table's rows for `game`. */
export const compareRows = (game: CouchBotGame): readonly CompareRow[] => COMPARE[game];

/** A measured line in the results table: per CouchBot, per round. */
export interface Measured {
  readonly level: Level;
  readonly kills: number;
  readonly deaths: number;
}

export interface Training {
  /** What the bots are, for this game. */
  readonly lead: readonly string[];
  /** The bots' history, oldest first: when, and what changed. */
  readonly history: readonly { readonly when: string; readonly what: string }[];
  /** Measured, or null when nothing has been. */
  readonly results: {
    readonly caption: string;
    readonly rows: readonly Measured[];
    readonly notes: readonly string[];
  } | null;
}

/** Said for every game, first. */
export const TRAINED_INTRO =
  'CouchBots are code we wrote, not a trained AI. Every number in here is one we picked, ' +
  'then tried out by watching the CouchBots play.';

/** What the Dojo's decision feed means by Rule and Jev (web/dojo-live.html, live/feed.ts). */
export const RULE_AND_JEV: readonly { readonly term: string; readonly means: string }[] = [
  {
    term: 'Rule',
    means:
      'A decision our code made, like “weak gun: go and get a better one”. The CouchBots you play run on rules alone.',
  },
  {
    // next-app/app/api/dojo/decide/route.ts, game/brain.ts, ge/strategies.ts.
    term: 'Jev',
    means:
      'A decision model that some Dojo bots could ask multiple-choice questions, like “re-arm first, or cut them off?”. ' +
      'It only ever picked the plan; the code still did the aiming, moving and shooting. The CouchBots you play never ask it.',
  },
];

const TRAINING: Readonly<Record<CouchBotGame, Training>> = {
  goldeneye: {
    lead: [
      // ge-training-log.ts: 332 rounds from v3 to v10.
      'The GoldenEye CouchBots train in the Dojo: four of them on Temple, every round recorded so you can watch them back. ' +
        'Between versions 3 and 10 we measured 332 rounds.',
    ],
    // tools/dojo/GE-BOT-VERSIONS.md, with each PR's merge date.
    history: [
      {
        when: '19 Nov · v1–v4',
        what: 'The first CouchBots on Temple. They learned to find each other, take routes round the temple, and stop getting stuck in doorways.',
      },
      {
        when: '20 Nov · v5',
        what: 'They started shooting on sight. Kills went from about 2.5 a round to 6.8, and rounds stopped getting stuck.',
      },
      {
        when: '20 Nov · v6–v8',
        what: 'They watched each other’s corner of the screen, tried four strategies (with Jev choosing between them), learned to circle-strafe and reload, and went up to four players.',
      },
      {
        when: '21 Nov · v9',
        what: 'Two of the strategies merged into Gear Duelist: arm up, then hunt. Four versions of it played each other.',
      },
      {
        when: '21 Nov · v10',
        what: 'The four versions became one Gear Duelist with four levels. These are the CouchBots you play.',
      },
    ],
    // ~/Documents/dkr-archive/goldeneye-live-v10/showcase-results.json, ge-training-log.ts v10.
    results: {
      caption:
        'Measured: 8 five-minute rounds on Temple, four CouchBots in each (v10, 21 Nov). Per CouchBot, per round.',
      rows: [
        { level: 'unfair', kills: 9.8, deaths: 1.3 },
        { level: 'hard', kills: 5, deaths: 3.3 },
        { level: 'medium', kills: 3.5, deaths: 4.9 },
        { level: 'easy', kills: 0.6, deaths: 6.1 },
      ],
      notes: [
        'Unfair played four of the rounds and won all four. Two Hards played the other four, and one of them won each time.',
        'Eight rounds isn’t many; we’re measuring more.',
      ],
    },
  },
  mk64: {
    lead: [
      // PR #147, racer.ts and race-memory.ts.
      'The Mario Kart CouchBots follow the racing path the game’s own computer racers use, read from the game’s memory. ' +
        'Each level changes its speed, line, drifting, start and item timing.',
      'Everyone stops for the train, and backs up and turns round when it gets stuck.',
    ],
    history: [
      {
        when: '23 Nov · first version',
        what: 'In testing they finished races on all 16 courses at 150cc. They haven’t trained in the Dojo yet, so there’s nothing measured to show.',
      },
      {
        // PR #205.
        when: '28 Nov · Dojo training',
        what: 'Four CouchBots raced each other 28 times. Unfair was drifting gentle bends too, which rarely charged the mini-turbo and only cost it speed, so now it drifts the same bends as Hard. All four steer round Frappe Snowland’s snowmen now, too.',
      },
    ],
    results: null,
  },
  'mario-tennis': {
    lead: [
      // bot.ts, trajectory.ts, memory.ts.
      'The Mario Tennis CouchBots read the ball’s flight from the game’s memory, work out where they can reach it, and play it with a controller, as you do.',
      'Each level changes how fast it runs, how soon it reacts, how often it charges, where it aims, and how often it guesses the wrong side.',
      // menus.ts (the sets cursor), the game's manual.
      SHORT_SET,
    ],
    // tools/dojo/TENNIS-BOT-VERSIONS.md, with each PR's merge date.
    history: [
      {
        when: '28 Nov · v1',
        what: 'The first CouchBot served, picked a partner of your character’s class, and ran for the ball. Its levels changed only how fast it ran.',
      },
      {
        when: '28 Nov · v2',
        what: 'It learned to work out where it can reach the ball, charge, aim away from you and get back to its baseline. Two of them playing each other almost never finished a point.',
      },
      {
        when: '28 Nov · v3',
        what: 'Easy, Medium and Hard now guess the wrong side now and then, so points end. Each level beat the one below it in 8 sets of 8. These are the CouchBots you play.',
      },
      {
        // PR #211.
        when: '28 Nov · short sets',
        what: 'Your match became one short set instead of six games. Our test sets took between 2½ and 11 minutes, the longest against Hard.',
      },
    ],
    results: null,
  },
  dkr: {
    lead: [
      // driver.ts, memory.ts, battle-sample.ts.
      'The Diddy Kong Racing CouchBots read the arena and every kart from the game’s memory, and drive with a controller, as you do.',
      // room.ts: Tracks, Battle, Icicle Pyramid; the game always fields four karts.
      'You play Battle on Icicle Pyramid, one battle at a time, last kart standing. The game always has four karts: its own computer karts fill any place without you or a CouchBot.',
      // Version 7 (hit-and-run.ts, red-race.ts).
      'They play the loop we do: get two reds, find someone, shoot, then leave so they can’t fire straight back.',
      'Each level changes its missiles, its aim, how it gets away, and how it goes for red balloons. None of them ever goes for a shield or a mine.',
    ],
    // tools/dojo/DKR-BOT-VERSIONS.md, with each PR's merge date.
    history: [
      {
        when: '19 Nov · first bots',
        what: 'A bot learned to drive Icicle Pyramid and battle the game’s own karts, then two bots battled each other.',
      },
      {
        // PRs #196, #197.
        when: '28 Nov · four levels',
        what: 'The CouchBots came to rooms, with Easy, Medium, Hard and Unfair.',
      },
      {
        // PRs #199, #201.
        when: '28 Nov · dodging',
        what: 'Medium and up learned to get away from a kart locking on behind them. In 8 battles a pair, Medium beat Easy 6–2 and Hard beat Medium 5–3, but Hard also beat Unfair 7–1.',
      },
      {
        // PRs #207, #213.
        when: '28 Nov · v5–v6',
        what: 'Unfair learned to drop off ledges, fire back and fight for red balloons, and beat Hard 7–1. Hard now heads for a nearby ramp when it’s chased.',
      },
      {
        // PR #223, DKR-BOT-VERSIONS.md v7.
        when: '29 Nov · v7',
        what: 'They learned to hit and run: two reds, shoot, then leave, and a race for reds at the start. In 8 battles a pair, Medium beat Easy 8–0, Hard beat Medium 6–2 and Unfair beat Hard 6–2. These are the CouchBots you play.',
      },
    ],
    results: null,
  },
};

/** How `game`'s CouchBots came to be. */
export const training = (game: CouchBotGame): Training => TRAINING[game];
