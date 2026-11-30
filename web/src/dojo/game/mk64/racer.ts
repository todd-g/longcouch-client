import type { PadFrame } from '../../types.ts';
import { clamp, wrap } from '../driver.ts';
import type { Point } from '../memory.ts';
import { KART_EFFECTS, courseHazards, type KartRaceFrame, type RacingKart, type TrackPath } from './race-memory.ts';

export type KartLevel = 'easy' | 'medium' | 'hard' | 'unfair';

const CHOCO_MOUNTAIN = 1;
const BOWSERS_CASTLE = 2;
const BANSHEE_BOARDWALK = 3;
const YOSHI_VALLEY = 4;
const ROYAL_RACEWAY = 7;
// Use a shorter sightline and leave more room on narrow cliffside sections.
const NARROW_COURSES = new Set([CHOCO_MOUNTAIN, BOWSERS_CASTLE, BANSHEE_BOARDWALK, YOSHI_VALLEY]);

const SKILL = {
  easy: { turnSpeed: 34, straightSpeed: 49, line: 0, driftCurve: Infinity, rocket: false, itemDelay: 95 },
  medium: { turnSpeed: 43, straightSpeed: 63, line: 8, driftCurve: Infinity, rocket: false, itemDelay: 55 },
  hard: { turnSpeed: 52, straightSpeed: 160, line: 16, driftCurve: 0.48, rocket: true, itemDelay: 28 },
  // Unfair drifts the bends Hard drifts, no gentler ones: its drifts on gentle bends rarely reached the
  // mini-turbo and only scrubbed speed. Measured over 28 distinct four-CouchBot races: Unfair finished
  // ahead of Hard in 15, up from 12.
  unfair: { turnSpeed: 61, straightSpeed: 160, line: 24, driftCurve: 0.48, rocket: true, itemDelay: 8 },
} as const;

const heading = (from: Point, to: Point): number => Math.atan2(to.x - from.x, from.z - to.z);
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z);
const road = (kart: RacingKart): boolean => ![7, 8, 11, 13].includes(kart.surface);
const at = (path: TrackPath, index: number): Point => path.points[(index + path.points.length) % path.points.length]!;

function closest(path: TrackPath, kart: RacingKart): number {
  const samePath = kart.pathId === path.id && kart.pathPoint < path.points.length;
  const first = samePath ? kart.pathPoint - 7 : 0;
  const last = samePath ? kart.pathPoint + 7 : path.points.length - 1;
  let result = first;
  let best = Infinity;
  for (let index = first; index <= last; index++) {
    const point = at(path, index);
    const squared = (kart.x - point.x) ** 2 + (kart.z - point.z) ** 2 + (kart.y - point.y) ** 2 * 2;
    if (squared < best) {
      best = squared;
      result = index;
    }
  }
  return result;
}

function lookAhead(path: TrackPath, start: number, look: number): number {
  let remaining = look;
  for (let index = start; index < start + path.points.length; index++) {
    remaining -= distance(at(path, index), at(path, index + 1));
    if (remaining <= 0) return index + 1;
  }
  return start + 1;
}

function navigation(path: TrackPath, kart: RacingKart, line: number, ledges: boolean, hairpin: boolean) {
  const near = closest(path, kart);
  const speed = Math.min(kart.speed, 100);
  const look = hairpin ? 28 + speed * 0.6 : ledges ? 46 + speed * 0.85 : 74 + speed * 1.05;
  const targetIndex = lookAhead(path, near, look);
  const pastTarget = lookAhead(path, targetIndex, 90);
  const here = at(path, near);
  const target = at(path, targetIndex);
  const entry = heading(here, at(path, lookAhead(path, near, 45)));
  const exit = heading(target, at(path, pastTarget));
  const turn = wrap(exit - entry);
  const offset = Math.sign(turn) * line * Math.min(1, Math.abs(turn));
  const aim = { x: target.x + Math.cos(exit) * offset, y: target.y, z: target.z + Math.sin(exit) * offset };
  return { here, aim, turn, exit, error: wrap(heading(kart, aim) - kart.heading) };
}

function route(race: KartRaceFrame, level: KartLevel): TrackPath | undefined {
  const current = race.paths.find(({ id }) => id === race.kart.pathId) ?? race.paths[0];
  if (!current || race.course !== YOSHI_VALLEY || (level !== 'unfair' && level !== 'hard')) return current;
  const shortest = race.paths.reduce((best, path) => (path.length < best.length ? path : best), current);
  const near = at(shortest, closest(shortest, race.kart));
  // Only switch paths where the routes are still close. After a bump use the road the kart is on.
  return Math.abs(race.kart.y - near.y) < 32 && distance(race.kart, near) < 64 ? shortest : current;
}

function boxTarget(race: KartRaceFrame, aim: Point): Point | undefined {
  let chosen: Point | undefined;
  let score = Infinity;
  for (const box of race.objects.itemBoxes) {
    const gap = distance(race.kart, box);
    const lineGap = distance(aim, box);
    if (gap < 5 || gap > 145 || lineGap > 95 || Math.abs(box.y - race.kart.y) > 25) continue;
    if (Math.abs(wrap(heading(race.kart, box) - race.kart.heading)) > 0.42) continue;
    const candidate = gap + lineGap * 2;
    if (candidate < score) {
      score = candidate;
      chosen = box;
    }
  }
  return chosen;
}

function hazardAhead(race: KartRaceFrame, bearing: number): { shift: number; crossing: boolean } | undefined {
  const { kart } = race;
  let closest = 60 + kart.speed * 1.1;
  let result: { shift: number; crossing: boolean } | undefined;
  for (const hazard of [...race.objects.hazards, ...courseHazards(race.course, race.mirror)]) {
    if (Math.abs(hazard.y - kart.y) > 65) continue;
    const x = hazard.x - kart.x;
    const z = hazard.z - kart.z;
    const forward = x * Math.sin(bearing) - z * Math.cos(bearing);
    const side = x * Math.cos(bearing) + z * Math.sin(bearing);
    if (forward < 5 || forward >= closest || Math.abs(side) > hazard.radius) continue;
    closest = forward;
    result = { shift: (side > 0 ? -1 : 1) * Math.min(hazard.radius + 15, 55), crossing: hazard.crossing };
  }
  return result;
}

function itemInput(race: KartRaceFrame, turn: number): 'hold' | 'fire' | undefined {
  const { kart, opponents } = race;
  const nextBox = race.objects.itemBoxes.some((box) => {
    return (
      distance(kart, box) < 220 &&
      Math.abs(box.y - kart.y) < 30 &&
      Math.abs(wrap(heading(kart, box) - kart.heading)) < 0.35
    );
  });
  const closeAhead = opponents.some((other) => {
    const lead = other.progress - kart.progress;
    return lead > 0 && lead < 0.23 && distance(kart, other) < 780 && Math.abs(other.y - kart.y) < 65;
  });
  const linedUp = opponents.some((other) => {
    return (
      distance(kart, other) < 260 &&
      Math.abs(other.y - kart.y) < 25 &&
      Math.abs(wrap(heading(kart, other) - kart.heading)) < 0.14
    );
  });
  const pursuing = opponents.some((other) => {
    const gap = kart.progress - other.progress;
    return gap > 0 && gap < 0.13 && distance(kart, other) < 300;
  });
  switch (kart.item) {
    case 1:
    case 9:
      return pursuing ? 'hold' : nextBox ? 'fire' : undefined;
    case 2:
      return (pursuing && Math.abs(turn) < 0.25) || nextBox ? 'fire' : undefined;
    case 3:
      return linedUp ? 'fire' : pursuing ? 'hold' : nextBox ? 'fire' : undefined;
    case 4:
      return linedUp || nextBox ? 'fire' : undefined;
    case 5:
    case 6:
      return (closeAhead && Math.abs(turn) < 0.35) || nextBox ? 'fire' : undefined;
    case 7:
      return opponents.some((other) => other.progress > kart.progress) ? 'fire' : undefined;
    case 8:
      return opponents.some((other) => !(other.effects & KART_EFFECTS.star)) ? 'fire' : undefined;
    case 10:
    case 11:
      return kart.speed > 25 ? 'fire' : undefined;
    case 12:
    case 13:
    case 14:
    case 15:
      return Math.abs(turn) < 0.32 && kart.speed > 32 && !(kart.effects & KART_EFFECTS.mushroom) ? 'fire' : undefined;
    default:
      return undefined;
  }
}

export function createKartRacer(level: KartLevel) {
  const skill = SKILL[level];
  let slow = 0;
  let recoveringSince = -1;
  let itemSince = 0;
  let lastItem = 0;
  let lastFire = -120;
  let driftSign = 0;
  let driftUntil = 0;
  let nextDrift = 0;
  let stick = 0;
  let lastZ = false;
  let box: Point | undefined;

  return {
    step(race: KartRaceFrame): PadFrame {
      const { kart, frame } = race;
      const pad: PadFrame = { frame, held: {}, stickX: 0, stickY: 0, stickSource: 'script' };
      if (race.raceState === 2) {
        if (skill.rocket && race.startWindow) pad.held.A = 'script';
        return pad;
      }
      if ((race.raceState !== 3 && race.raceState !== 4) || kart.retrieving || kart.lap >= 3) return pad;
      const path = route(race, level);
      if (!path) return pad;
      // Royal Raceway's elevated ramp needs a straight entry and room for the landing.
      const royalRamp = race.course === ROYAL_RACEWAY && kart.pathPoint >= 415 && kart.pathPoint <= 590;
      const ledges = NARROW_COURSES.has(race.course) || royalRamp;
      // The Choco hairpin runs above the lower loop. Follow the center closely enough to stay on the upper road.
      const chocoHairpin = race.course === CHOCO_MOUNTAIN && kart.pathPoint >= 345 && kart.pathPoint <= 482;
      const steer = navigation(path, kart, ledges ? 0 : skill.line, ledges, chocoHairpin);
      const hazard = hazardAhead(race, steer.exit);
      slow = kart.speed < 4 && !hazard?.crossing ? slow + 1 : 0;
      const error = Math.abs(steer.error);
      if (recoveringSince < 0 && (slow > 135 || (kart.wrongWay && error > 1.2))) {
        recoveringSince = frame;
        slow = 0;
      }
      if (recoveringSince >= 0) {
        const elapsed = frame - recoveringSince;
        if (elapsed < 22 || (elapsed < 120 && error > 0.55)) {
          pad.held.B = 'reflex';
          if (elapsed < 28) {
            pad.stickY = -1;
            pad.stickX = -Math.sign(steer.error);
          } else {
            if (kart.speed < 12) pad.held.A = 'reflex';
            pad.stickX = Math.sign(steer.error);
          }
          pad.stickSource = 'reflex';
          driftUntil = 0;
          return pad;
        }
        recoveringSince = -1;
        slow = 0;
      }

      const curve = Math.abs(steer.turn);
      const onRoad = road(kart);
      if (
        !kart.item &&
        !ledges &&
        onRoad &&
        curve < 0.46 &&
        (level === 'hard' || level === 'unfair') &&
        !hazard &&
        frame >= driftUntil
      ) {
        const prior = box && race.objects.itemBoxes.find((item) => item.x === box?.x && item.z === box?.z);
        box = prior && Math.abs(wrap(heading(kart, prior) - kart.heading)) < 0.7 ? prior : boxTarget(race, steer.aim);
      } else box = undefined;
      const aim =
        box ??
        (hazard && !hazard.crossing
          ? {
              x: steer.aim.x + Math.cos(steer.exit) * hazard.shift,
              y: steer.aim.y,
              z: steer.aim.z + Math.sin(steer.exit) * hazard.shift,
            }
          : steer.aim);
      const aimError = wrap(heading(kart, aim) - kart.heading);
      const needBrake = error > 0.56 || curve > (ledges ? 0.52 : 0.8) || !!hazard?.crossing;
      const turnSpeed = ledges ? Math.min(skill.turnSpeed, 46) : skill.turnSpeed;
      const liningUpRamp = royalRamp && kart.pathPoint < 499;
      const sectionLimit = chocoHairpin ? 34 : liningUpRamp ? Math.min(skill.straightSpeed, 50) : skill.straightSpeed;
      const speedLimit = hazard?.crossing ? 3 : needBrake ? Math.min(turnSpeed, sectionLimit) : sectionLimit;
      if (!hazard?.crossing && (kart.speed <= speedLimit || kart.speed < 18 || !onRoad)) pad.held.A = 'script';
      else if ((needBrake || chocoHairpin || liningUpRamp) && kart.speed > speedLimit + 4) pad.held.B = 'script';
      let targetStick = clamp(aimError * 1.75);
      const drifting = !!(kart.effects & KART_EFFECTS.drifting);
      const hopping = !!(kart.effects & KART_EFFECTS.hopping);
      const centered = distance(kart, steer.here) < 42;
      if (
        !hazard &&
        !box &&
        !ledges &&
        frame >= nextDrift &&
        onRoad &&
        centered &&
        kart.speed > 35 &&
        curve > skill.driftCurve &&
        curve < 1.1 &&
        error > 0.07 &&
        error < 0.42 &&
        Math.sign(steer.error) === Math.sign(steer.turn) &&
        !drifting &&
        !hopping
      ) {
        driftSign = Math.sign(steer.turn);
        driftUntil = frame + 55;
        nextDrift = driftUntil + 32;
      }
      if (
        frame < driftUntil &&
        !hazard &&
        !box &&
        onRoad &&
        error < 0.9 &&
        (centered || drifting) &&
        kart.driftState < 2
      ) {
        pad.held.R = 'script';
        if (drifting && !hopping && Math.abs(kart.driftAngle) > 1350 && driftSign * aimError < 0.56) {
          // Two countersteer pulses charge the boost. Release the countersteer to bank each stage.
          const direction = Math.sign(kart.driftAngle) || driftSign;
          targetStick = kart.driftCounter >= 19 ? direction * 0.58 : -direction * 0.58;
        } else {
          targetStick = driftSign * Math.max(0.6, Math.abs(targetStick));
        }
      } else if (frame < driftUntil) {
        driftUntil = 0;
      }
      const slew = drifting ? 0.6 : 0.22;
      stick += clamp(targetStick - stick, -slew, slew);
      pad.stickX = stick;

      if (kart.item !== lastItem) {
        itemSince = frame;
        lastItem = kart.item;
      }
      const item = frame - itemSince >= skill.itemDelay ? itemInput(race, steer.turn) : undefined;
      if (item === 'fire' && !lastZ && frame - lastFire > 32) lastFire = frame;
      // Split-screen can process controller edges on fewer ticks than the core frame counter.
      lastZ = frame - lastFire < 4 || item === 'hold';
      if (lastZ) pad.held.Z = 'script';
      return pad;
    },
  };
}
