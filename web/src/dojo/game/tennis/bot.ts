import type { Level } from '../../../couchbots/levels.ts';
import type { PadButton, PadFrame } from '../../types.ts';
import type { TennisMatch, TennisSlot } from './memory.ts';
import { aimShot, chooseShot, TENNIS_LEVELS, type TennisShot } from './shots.ts';
import { BALL_UPDATE_FRAMES, isStrikeHeight, movementTarget, predictContact, type CourtPoint } from './trajectory.ts';

const aimButtons = {
  topspin: ['A'],
  slice: ['B'],
  lob: ['A', 'B'],
  drop: ['B', 'A'],
  smash: ['A', 'B'],
} as const satisfies Record<TennisShot, readonly PadButton[]>;

const serveButtons = { easy: ['B'], medium: ['A', 'B'], hard: ['A', 'B'], unfair: ['A', 'B'] } as const;
const serveOffset = { easy: 9, medium: 5, hard: -1, unfair: 0 } as const;
const serveAim = { easy: 0, medium: 0, hard: 0.46, unfair: 0.72 } as const;

function pad(frame: number, buttons: readonly PadButton[] = [], stickX = 0, stickY = 0): PadFrame {
  const held: PadFrame['held'] = {};
  for (const button of buttons) held[button] = 'script';
  return { frame, held, stickX, stickY, stickSource: 'script' };
}

function move(frame: number, from: CourtPoint, to: CourtPoint, pace: number): PadFrame {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 10) return pad(frame);
  const scale = pace / Math.max(distance, 37);
  return pad(frame, [], dx * scale, -dz * scale);
}

interface Swing {
  shot: TennisShot;
  frame: number;
  aimX: number;
}

export function createTennisBot(level: Level, slot: TennisSlot) {
  const dials = TENNIS_LEVELS[level];
  let flightStart = -1;
  let flightTick = -1;
  let shotNumber = -1;
  let swing: Swing | null = null;
  let servePress = -1;
  let serveDirection = 0;
  let opponentAtLaunch = 0;

  function step(match: TennisMatch, frame: number): PadFrame {
    const { ball, smash } = match;
    const self = match.players[slot];
    const opponent = match.players[slot === 0 ? 1 : 0];
    const end = Math.sign(self.z) || 1;
    if (ball.phase !== 'toss') servePress = -1;
    const serving = match.server === slot;
    if (serving && ball.phase === 'ready' && self.pose === 2) {
      serveDirection = -Math.sign(self.x || ball.x);
      return frame % 16 < 4 ? pad(frame, ['A']) : pad(frame);
    }
    if (serving && ball.phase === 'toss') {
      flightStart = -1;
      swing = null;
      // The input is read on the simulation update after this sample, but
      // the game's NICE check uses the toss tick from this sample.
      const niceTick = self.servePeakTick - 6;
      if (servePress < 0 && ball.tick >= niceTick + serveOffset[level]) servePress = frame;
      if (servePress < 0) return pad(frame);
      return pad(frame, frame - servePress < 4 ? serveButtons[level] : [], serveDirection * serveAim[level]);
    }

    const inFlight = ball.phase === 'rally' || ball.phase === 'serve-flight';
    const incoming = inFlight && ball.lastHitter !== null && ball.lastHitter !== slot;
    if (!incoming) {
      flightStart = -1;
      swing = null;
      return ball.phase === 'rally' ? move(frame, self, { x: 0, z: end * 690 }, dials.pace) : pad(frame);
    }

    if (flightStart < 0 || ball.tick < flightTick) {
      flightStart = frame;
      shotNumber++;
      opponentAtLaunch = opponent.x;
      swing = null;
    }
    flightTick = ball.tick;

    if (swing) {
      const age = frame - swing.frame;
      if (age < 24 || (age < 46 && self.swing !== 'idle')) {
        const buttons = aimButtons[swing.shot];
        // The game distinguishes simultaneous A+B from the two ordered
        // combinations. A release gap keeps the second press distinct.
        const ordered = swing.shot === 'lob' || swing.shot === 'drop';
        return pad(frame, ordered ? [buttons[age < 4 ? 0 : 1]!] : buttons, swing.aimX);
      }
      if (age < 28) return pad(frame);
      swing = null;
    }

    const pace = 5.55 * dials.pace;
    const contact = predictContact(ball, self, pace, dials.approach);
    const star = level === 'unfair' && smash && smash.z * end > 45 ? smash : null;
    const starFrames = star ? (star.tick - ball.tick) * BALL_UPDATE_FRAMES : Infinity;
    const starTarget = star && movementTarget(star, end);
    const canReachStar =
      !!starTarget &&
      starFrames >= -4 &&
      Math.hypot(starTarget.x - self.x, starTarget.z - self.z) <= Math.max(0, starFrames) * pace + 58;
    const target = canReachStar && starTarget ? starTarget : contact?.target;
    // A mistaken early read persists until the bounce gives the bot a
    // chance to correct its footwork.
    const miss = dials.misread;
    if (miss && ball.phase === 'rally' && ball.bounces === 0 && shotNumber % miss.every === miss.every - 1) {
      if (frame - flightStart < dials.reaction) return pad(frame);
      const contactX = target?.x ?? ball.x;
      const alternating = Math.floor(shotNumber / miss.every) % 2 === 0 ? 1 : -1;
      const direction = Math.abs(contactX) > 330 - miss.width ? -Math.sign(contactX) : alternating;
      const x = contactX + direction * miss.width;
      return move(frame, self, { x: Math.max(-330, Math.min(330, x)), z: target?.z ?? end * 690 }, dials.pace);
    }
    const distanceToTarget = target ? Math.hypot(target.x - self.x, target.z - self.z) : Infinity;
    const charge = shotNumber % dials.chargeEvery === 0;
    const lead = charge ? dials.chargeLead : 5;
    const distanceToBall = Math.hypot(ball.x - self.x, ball.z - self.z);
    const ballOnSide = ball.z * end > 35 && (ball.phase === 'rally' || ball.bounces >= 1);
    const atBall = ballOnSide && isStrikeHeight(ball.y) && distanceToBall < 75;
    const atContact = !!contact && contact.frames <= lead && distanceToTarget < (charge ? 63 : 55);
    const smashNow = canReachStar && starFrames <= 21 && distanceToTarget < 52;
    const waitingForStar = canReachStar && !smashNow;
    if (smashNow || (!waitingForStar && (atBall || atContact))) {
      const shot = chooseShot(level, self, opponent, shotNumber, smashNow);
      const aimX = aimShot(level, opponent, shotNumber, opponent.x - opponentAtLaunch);
      swing = { shot, frame, aimX };
      return pad(frame, shot === 'lob' || shot === 'drop' ? [aimButtons[shot][0]!] : aimButtons[shot], aimX);
    }

    if (frame - flightStart < dials.reaction) return pad(frame);
    if (target) return move(frame, self, target, dials.pace);
    // Maintain an intercept line while the ball is too far away for a useful
    // height estimate, or the estimated contact has moved outside our reach.
    return move(frame, self, { x: Math.max(-255, Math.min(255, ball.x)), z: end * 690 }, dials.pace);
  }

  return { step };
}
