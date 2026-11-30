import { TENNIS_COURT, type TennisBall } from './memory.ts';

export const BALL_UPDATE_FRAMES = 2;

// Initial Hard Court estimates from controller-only serve and return traces.
// The bot observes and replans from the next real sample throughout the flight.
const floorY = 3.06;
const gravity = 0.94;
const drag = 0.986;
const bounceSpeed = 0.84;
const bounceHeight = 0.73;
const strikeHeight = 65;

export interface CourtPoint {
  x: number;
  z: number;
}

export interface Contact extends CourtPoint {
  y: number;
  /** Core video frames from the current sample. */
  frames: number;
  bounces: number;
  approach: boolean;
  target: CourtPoint;
}

interface Sample extends CourtPoint {
  y: number;
  bounces: number;
  frames: number;
}

function forecast(ball: TennisBall, end: number): Sample[] {
  let { x, y, z, bounces } = ball;
  let { x: vx, y: vy, z: vz } = ball.velocity;
  const fall = ball.shotCode === 17 && bounces === 0 ? 0.49 : gravity;
  const samples: Sample[] = [{ x, y, z, bounces, frames: 0 }];
  for (let update = 1; update <= 95; update++) {
    x += vx;
    y += vy;
    z += vz;
    vx *= drag;
    vz *= drag;
    vy = vy * drag - (bounces === ball.bounces ? fall : gravity);
    if (y <= floorY && vy < 0) {
      if (
        bounces === 0 &&
        (end * z < 0 || Math.abs(x) > TENNIS_COURT.singlesSidelineX + 30 || Math.abs(z) > TENNIS_COURT.baselineZ + 35)
      )
        break;
      if (bounces === 1) {
        samples.push({ x, y: floorY, z, bounces: 2, frames: update * BALL_UPDATE_FRAMES });
        break;
      }
      bounces++;
      y = floorY;
      vx *= bounceSpeed;
      vz *= bounceSpeed;
      vy *= -bounceHeight;
    }
    if (end * z > 1030 || Math.abs(x) > 460) break;
    samples.push({ x, y, z, bounces, frames: update * BALL_UPDATE_FRAMES });
  }
  return samples;
}

export function movementTarget(ball: CourtPoint, end: number): CourtPoint {
  return {
    x: Math.max(-330, Math.min(330, ball.x)),
    z: end * Math.max(65, Math.min(880, ball.z * end + 16)),
  };
}

export function isStrikeHeight(height: number): boolean {
  return height >= 11 && height <= 126;
}

/**
 * Select the contact closest to the preferred court depth among balls the
 * player can reach. A short ball draws aggressive players across the service
 * line. The serve must bounce before any return.
 */
export function predictContact(ball: TennisBall, self: CourtPoint, pace: number, mayApproach: boolean): Contact | null {
  if (!ball.live || (ball.phase !== 'rally' && ball.phase !== 'serve-flight') || ball.bounces >= 2) return null;
  const end = Math.sign(self.z) || 1;
  const samples = forecast(ball, end);
  const firstBounce = ball.bounces === 0 ? samples.find((sample) => sample.bounces === 1) : undefined;
  const secondBounce = samples.find((sample) => sample.bounces === 2);
  const approach = mayApproach && ball.phase === 'rally' && !!secondBounce && secondBounce.z * end < 620;
  const preferredDepth = approach ? Math.max(105, (firstBounce?.z ?? end * 260) * end - 18) : 675;
  const minDepth = approach ? 65 : 385;
  let best: Contact | null = null;
  let bestCost = Infinity;
  for (const sample of samples) {
    const depth = sample.z * end;
    if (depth < minDepth || !isStrikeHeight(sample.y) || sample.bounces >= 2) continue;
    if (ball.phase === 'serve-flight' && sample.bounces === 0) continue;
    const target = movementTarget(sample, end);
    const reach = Math.hypot(target.x - self.x, target.z - self.z);
    if (reach > sample.frames * pace + 53) continue;
    const cost =
      Math.abs(depth - preferredDepth) * 0.62 +
      Math.abs(sample.y - strikeHeight) * 0.88 +
      reach * 0.18 +
      sample.frames * 0.15 +
      (approach && sample.bounces > ball.bounces ? 52 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = { ...sample, approach, target };
    }
  }
  return best;
}
