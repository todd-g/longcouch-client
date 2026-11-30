import type { Point } from '../memory.ts';
import type { Racer } from './memory.ts';
import { TUNING } from './tuning.ts';
export interface TargetRacer extends Racer {
  forwardBasis: Point;
  sideBasis: Point;
}
/** Mirrors US v77 racer.c func_8005698C; validate against launch pointers, not distance alone. */
export function targeting(owner: TargetRacer, racers: TargetRacer[]) {
  const f = owner.forwardBasis,
    s = owner.sideBasis;
  const candidates = racers.flatMap((r) => {
    if (r.object === owner.object) return [];
    const dx = r.x - owner.x,
      dy = r.y - owner.y,
      dz = r.z - owner.z;
    const forward = -(dx * f.x + dy * f.y + dz * f.z);
    // Source uses forwardBasis.y for the owner translation, sideBasis.y for the candidate.
    const lateral = Math.abs(dx * s.x + r.y * s.y - owner.y * f.y + dz * s.z);
    return [
      {
        object: r.object,
        racerIndex: r.racerIndex,
        elevation: r.elevation,
        distance: Math.hypot(dx, dy, dz),
        forward,
        lateral,
        angleDegrees: (Math.atan2(lateral, forward) * 180) / Math.PI,
        eligible: !r.finished && r.elevation === owner.elevation && forward > 0 && lateral < forward && lateral < 10000,
      },
    ];
  });
  let selected: number | null = null,
    side = 10000;
  for (const c of candidates)
    if (c.eligible && c.lateral < side) {
      selected = c.object;
      side = c.lateral;
    }
  return { selected, nearest: [...candidates].sort((a, b) => a.distance - b.distance)[0]?.object ?? null, candidates };
}

interface AimSample {
  frame: number;
  degrees: number;
  elevation: number;
}
/** Z release reaches game physics several frames later. Track the cone's motion,
 * including body yaw and relative kart motion, instead of aiming at a stale lock. */
export class ReleaseGate {
  private readonly history = new Map<number, AimSample[]>();
  private elevation: number | undefined;
  private elevationSince = 0;
  private readonly limits: { history: number; margin: number; range: number };
  constructor(
    limits: { history: number; margin: number; range: number } = {
      history: TUNING.aimHistoryFrames,
      margin: TUNING.aimMarginDegrees,
      range: TUNING.firingRange,
    },
  ) {
    this.limits = limits;
  }
  ready(owner: TargetRacer, racers: TargetRacer[], frame: number, acquisition = targeting(owner, racers)): boolean {
    if (this.elevation !== owner.elevation) {
      this.elevation = owner.elevation;
      this.elevationSince = frame;
    }
    let safe = false;
    for (const c of acquisition.candidates) {
      const history = (this.history.get(c.object) ?? []).filter((h) => frame - h.frame < this.limits.history);
      if (history.at(-1)?.frame === frame) history.pop();
      history.push({ frame, degrees: c.angleDegrees, elevation: c.elevation });
      this.history.set(c.object, history);
      if (c.object !== acquisition.selected) continue;
      const r = racers.find((r) => r.object === c.object)!;
      let outwardRate = 0;
      for (let i = 1; i < history.length; i++) {
        const previous = history[i - 1]!,
          current = history[i]!;
        outwardRate = Math.max(outwardRate, (current.degrees - previous.degrees) / (current.frame - previous.frame));
      }
      const margin =
        this.limits.margin + TUNING.closeAimMarginDegrees * Math.max(0, 1 - c.distance / TUNING.closeAimRange);
      safe =
        c.eligible &&
        c.distance < this.limits.range &&
        frame - history[0]!.frame >= this.limits.history - 1 &&
        frame - this.elevationSince >= this.limits.history - 1 &&
        history.every((h) => h.elevation === owner.elevation) &&
        Math.abs(owner.velocity.y) < TUNING.maxShotVerticalSpeed &&
        Math.abs(r.velocity.y) < TUNING.maxShotVerticalSpeed &&
        c.angleDegrees + outwardRate * TUNING.shotInputFrames + margin < 45;
    }
    for (const id of this.history.keys())
      if (!acquisition.candidates.some((c) => c.object === id)) this.history.delete(id);
    return safe;
  }
}
