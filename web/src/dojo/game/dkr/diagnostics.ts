import type { Racer, Node } from './memory.ts';
import { angle, distance } from './navigation.ts';
/** Overlapping diagnostics, counted on living fighting frames only. Not a policy input. */
export class DrivingDiagnostics {
  frames = 0;
  stuck = 0;
  circling = 0;
  reversing = 0;
  wrongLevel = 0;
  firstHomingMs: number | null = null;
  private node: number | undefined;
  private bearing = 0;
  private sweep = 0;
  private best = Infinity;
  private progress = 0;
  private last: Racer | undefined;
  observe(r: Racer, waypoint: Node | undefined, objectiveElevation: number | undefined, timeMs: number): void {
    if (r.health <= 0) return;
    this.frames++;
    const moving = this.last ? distance(r, this.last) : Infinity;
    if (Math.abs(r.forwardVelocity) < 1 && moving < 0.5) this.stuck++;
    if (r.forwardVelocity > 0.5) this.reversing++;
    if (objectiveElevation !== undefined && r.elevation !== objectiveElevation) this.wrongLevel++;
    if (this.firstHomingMs === null && r.balloon === 1 && r.ammo > 0 && r.level >= 1) this.firstHomingMs = timeMs;
    if (waypoint) {
      const bearing = Math.atan2(r.x - waypoint.x, r.z - waypoint.z),
        d = distance(r, waypoint);
      if (this.node !== waypoint.id) {
        this.node = waypoint.id;
        this.best = d;
        this.progress = this.frames;
        this.sweep = 0;
      } else {
        this.sweep += Math.abs(angle(bearing - this.bearing));
        if (d < this.best - 40) {
          this.best = d;
          this.progress = this.frames;
          this.sweep = 0;
        }
        if (this.frames - this.progress > 180 && this.sweep > Math.PI && moving > 0.5) this.circling++;
      }
      this.bearing = bearing;
    } else this.node = undefined;
    this.last = r;
  }
  summary() {
    return {
      frames: this.frames,
      stuckShare: this.stuck / Math.max(1, this.frames),
      circlingShare: this.circling / Math.max(1, this.frames),
      reversingShare: this.reversing / Math.max(1, this.frames),
      wrongLevelShare: this.wrongLevel / Math.max(1, this.frames),
      firstHomingMs: this.firstHomingMs,
    };
  }
}
