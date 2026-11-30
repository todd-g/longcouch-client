import type { Point } from '../memory.ts';
import type { GeMemory, Player, Prop } from './memory.ts';
import type { Mesh } from './navigation.ts';
import { angle, bearing, distance, SCALE, tileFor, floorHeight } from './navigation.ts';
import { heading, REACQUIRE_TICKS } from './controller.ts';
import { facingError } from './pursuit.ts';
import { DEFAULT_REFLEXES } from './reflexes.ts';
import type { SkillProfile } from './reflexes.ts';
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: Point, b: Point): Point => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;
export type Triangle = readonly [Point, Point, Point];
/** Conservative segment/AABB test, including a ray that begins inside the object. */
export function rayBox(a: Point, b: Point, min: Point, max: Point): boolean {
  let near = 0,
    far = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = b[axis] - a[axis];
    if (Math.abs(d) < 1e-8) {
      if (a[axis] < min[axis] || a[axis] > max[axis]) return false;
    } else {
      const u = (min[axis] - a[axis]) / d,
        v = (max[axis] - a[axis]) / d;
      near = Math.max(near, Math.min(u, v));
      far = Math.min(far, Math.max(u, v));
      if (near > far) return false;
    }
  }
  return near < 0.99999 && far > 0.00001;
}
/** Horizontal-and-vertical distance from point c to segment ab. */
export function segmentDistance(a: Point, b: Point, c: Point): number {
  const d = sub(b, a),
    len = dot(d, d),
    t = len ? Math.max(0, Math.min(1, dot(sub(c, a), d) / len)) : 0;
  return Math.hypot(a.x + d.x * t - c.x, a.y + d.y * t - c.y, a.z + d.z * t - c.z);
}
/** A pickup or dropped gun whose model bounds cannot be read is opaque only near the ray (they
 * are all smaller than this), not across the level. Doors and other objects stay opaque. */
export const UNKNOWN_PROP_REACH = 150;
/** Two-sided segment/triangle intersection. Strict interior of the ray avoids its own surface. */
export function rayTriangle(a: Point, b: Point, tri: Triangle): number | null {
  const d = sub(b, a),
    e1 = sub(tri[1], tri[0]),
    e2 = sub(tri[2], tri[0]),
    h = cross(d, e2),
    det = dot(e1, h);
  if (Math.abs(det) < 1e-7) return null;
  const s = sub(a, tri[0]),
    u = dot(s, h) / det;
  if (u < -0.00001 || u > 1.00001) return null;
  const q = cross(s, e1),
    v = dot(d, q) / det;
  if (v < -0.00001 || u + v > 1.00001) return null;
  const t = dot(e2, q) / det;
  return t > 0.00001 && t < 0.99999 ? t : null;
}
/** Half-angles of the rendered two-player view, with a small margin. bondview2.c gives each
 * split-screen player a 320×109 (NTSC) viewport at a 60° vertical FOV: ±30° vertical and
 * atan(tan 30° × 320/109) = ±59.5° horizontal. */
export const VIEW_HALF = { horizontal: 57, vertical: 28 } as const;
// Three- and four-player quadrants are 160×109 with the same vertical field of view.
const FFA_VIEW_HALF = { horizontal: 38, vertical: 28 };
export function inFov(p: Player, target: Point, view: { horizontal: number; vertical: number } = VIEW_HALF): boolean {
  const horizontal = Math.hypot(target.x - p.eye.x, target.z - p.eye.z);
  const yaw = angle(bearing(p.eye, target) - heading(p)),
    pitch = (p.pitch * Math.PI) / 180,
    dy = target.y - p.eye.y,
    forwardHorizontal = horizontal * Math.cos(yaw),
    forward = forwardHorizontal * Math.cos(pitch) + dy * Math.sin(pitch),
    up = dy * Math.cos(pitch) - forwardHorizontal * Math.sin(pitch),
    right = horizontal * Math.sin(yaw);
  // Camera-plane bounds: independent world yaw/elevation limits wrongly admit the
  // corners above the rendered frustum.
  return (
    forward > 0 &&
    Math.abs(right) < forward * Math.tan((view.horizontal * Math.PI) / 180) &&
    Math.abs(up) < forward * Math.tan((view.vertical * Math.PI) / 180)
  );
}
/** Points on a player's body, relative to their eye height: any of them on screen with a
 * clear ray is a player you can see (a head over a crate, legs below a ledge). Chest first:
 * it is where we aim when it is in view. */
export const BODY_POINTS = [
  ['chest', -40],
  ['head', -5],
  ['hips', -90],
] as const;
interface Portal {
  a: number;
  b: number;
  points: Point[];
}
export type SightMemory = Pick<GeMemory, 'ptr' | 'u8' | 'u32' | 's16' | 's32' | 'f32' | 'point'>;
export interface VisibilityResult {
  visible: boolean;
  reason: string;
  /** The body point that was seen: where to aim. */
  point?: Point;
}
export class Sight {
  private cache = new Map<number, { key: string; triangles: Triangle[] | null }>();
  readonly portals: Portal[];
  readonly mem: SightMemory;
  readonly mesh: Mesh;
  private readonly fieldOfView: { horizontal: number; vertical: number };
  constructor(mem: SightMemory, mesh: Mesh, seats = 2) {
    this.mem = mem;
    this.mesh = mesh;
    this.fieldOfView = seats >= 3 ? FFA_VIEW_HALF : VIEW_HALF;
    const m = mem,
      base = m.ptr(0x8007ff80);
    this.portals = [];
    if (!base) return;
    for (let i = 0; i < 200; i++) {
      const p = base + i * 8,
        v = m.ptr(p);
      if (!v) break;
      const n = m.u8(v);
      if (n < 3 || n > 16) break;
      this.portals.push({
        a: m.u8(p + 4),
        b: m.u8(p + 5),
        points: Array.from({ length: n }, (_, j) => {
          const pt = m.point(v + 4 + j * 12);
          return { x: pt.x / SCALE, y: pt.y / SCALE, z: pt.z / SCALE };
        }),
      });
    }
  }
  /** The ray must pass through actual room portal polygons in order. */
  rooms(from: Point, to: Point, start: number, end: number): number[] | null {
    const crossings = this.portals
      .flatMap((p) => {
        for (let i = 1; i < p.points.length - 1; i++) {
          const t = rayTriangle(from, to, [p.points[0]!, p.points[i]!, p.points[i + 1]!]);
          if (t !== null) return [{ p, t }];
        }
        return [];
      })
      .sort((a, b) => a.t - b.t);
    let room = start;
    const rooms = [start];
    for (const { p } of crossings) {
      if (p.a === room) room = p.b;
      else if (p.b === room) room = p.a;
      else continue;
      rooms.push(room);
    }
    return room === end ? rooms : null;
  }
  /** Mirrors bg.c's collision batches. An unloaded/null batch is UNKNOWN. */
  triangles(room: number): Triangle[] | null {
    const m = this.mem,
      r = 0x80041414 + room * 0x50,
      vertices = m.ptr(r + 4),
      dl = m.ptr(r + 8),
      bounds = m.ptr(r + 0x2c),
      n = m.s16(r + 0x30);
    const key = `${vertices}:${dl}:${bounds}:${n}`;
    if (this.cache.get(room)?.key === key) return this.cache.get(room)!.triangles;
    let triangles: Triangle[] | null = [];
    const table = m.ptr(0x8007ff8c);
    if (!vertices || !dl || !bounds || n < 1 || n > 2048 || !table) triangles = null;
    else {
      const pos = m.point(table + room * 24 + 12);
      const vertex = (base: number, index: number): Point => ({
        x: (m.s16(base + index * 16) + pos.x) / SCALE,
        y: (m.s16(base + index * 16 + 2) + pos.y) / SCALE,
        z: (m.s16(base + index * 16 + 4) + pos.z) / SCALE,
      });
      for (let i = 0; i < n && triangles; i++) {
        let cmd = dl + m.s16(bounds + i * 0x1c) * 8;
        if (m.u8(cmd) !== 4) {
          triangles = null;
          break;
        }
        const offset = m.u8(cmd + 1) & 15,
          base = vertices + (m.u32(cmd + 4) & 0xffffff);
        let ended = false;
        for (let j = 0; j < 4096; j++) {
          cmd += 8;
          const op = m.u8(cmd);
          if (op === 4 || op === 0xb8) {
            ended = true;
            break;
          }
          const w0 = m.u32(cmd),
            w1 = m.u32(cmd + 4);
          const faces: number[][] =
            op === 0xbf
              ? [[m.u8(cmd + 5) / 10, m.u8(cmd + 6) / 10, m.u8(cmd + 7) / 10]]
              : op === 0xb1
                ? [
                    [w1 & 15, (w1 >>> 4) & 15, w0 & 15],
                    [(w1 >>> 8) & 15, (w1 >>> 12) & 15, (w0 >>> 4) & 15],
                    [(w1 >>> 16) & 15, (w1 >>> 20) & 15, (w0 >>> 8) & 15],
                    [(w1 >>> 24) & 15, w1 >>> 28, (w0 >>> 12) & 15],
                  ]
                : [];
          for (const f of faces) {
            const indices = f.map((k) => k - offset);
            if (indices.some((k) => !Number.isInteger(k) || k < 0 || k > 15)) {
              triangles = null;
              break;
            }
            triangles.push([vertex(base, indices[0]!), vertex(base, indices[1]!), vertex(base, indices[2]!)]);
          }
          if (!triangles) break;
        }
        if (!ended) triangles = null;
      }
    }
    this.cache.set(room, { key, triangles });
    return triangles;
  }
  objectBlocks(a: Point, b: Point, props: Prop[]): boolean {
    const m = this.mem;
    for (const p of props) {
      if (p.hidden || ![1, 2, 4].includes(p.type)) continue;
      if (p.type === 4 || [7, 20, 21].includes(p.def)) {
        const box = this.modelBox(p);
        if (box ? rayBox(a, b, box.min, box.max) : segmentDistance(a, b, p) < UNKNOWN_PROP_REACH) return true;
        continue;
      }
      const c = m.ptr(p.object + 0x68, 0x4c);
      if (!c) {
        // A model's enclosing volume can prove a ray misses it even when it has
        // no movement collision polygon. Missing both bounds remains unknown/opaque.
        const box = this.modelBox(p);
        if (!box || rayBox(a, b, box.min, box.max)) return true;
        continue;
      }
      const n = m.s32(c),
        top = m.f32(c + 0x44),
        bottom = m.f32(c + 0x48);
      if (n === 0) continue; // propobj.c: fully open doors explicitly have zero collision edges.
      if (n < 3 || n > 8) return true;
      const points = Array.from({ length: n }, (_, i) => ({ x: m.f32(c + 4 + i * 8), z: m.f32(c + 8 + i * 8) }));
      for (let i = 0; i < n; i++) {
        const x = points[i]!,
          y = points[(i + 1) % n]!;
        const lo = { x: x.x, y: bottom, z: x.z },
          hi = { x: x.x, y: top, z: x.z },
          lo2 = { x: y.x, y: bottom, z: y.z },
          hi2 = { x: y.x, y: top, z: y.z };
        if (rayTriangle(a, b, [lo, hi, lo2]) !== null || rayTriangle(a, b, [hi, hi2, lo2]) !== null) return true;
      }
    }
    return false;
  }
  /** propobj.c chrobjGetBboxFromObjFile + object world matrix. Pickups lack collision polygons,
   * but their visible models can still obscure a player on stairs. An enclosing box only
   * removes visibility; it cannot reveal a player through an opaque part of the model. */
  modelBox(p: Prop): { min: Point; max: Point } | null {
    const m = this.mem,
      model = m.ptr(p.object + 0x14),
      file = model && m.ptr(model + 8),
      root = file && m.ptr(file),
      pending = root ? [m.ptr(root + 0x14)] : [],
      seen = new Set<number>();
    let bbox = 0;
    while (pending.length && seen.size < 128) {
      const node = pending.pop()!;
      if (!node || seen.has(node)) continue;
      seen.add(node);
      if (m.s16(node) === 10) {
        bbox = m.ptr(node + 4, 28);
        break;
      }
      pending.push(m.ptr(node + 0xc), m.ptr(node + 0x14));
    }
    if (!bbox) return null;
    const bounds = Array.from({ length: 6 }, (_, i) => m.f32(bbox + 4 + i * 4)),
      matrix = Array.from({ length: 12 }, (_, i) => m.f32(p.object + 0x18 + i * 4)),
      pos = m.point(p.object + 0x58);
    if ([...bounds, ...matrix, pos.x, pos.y, pos.z].some((v) => !Number.isFinite(v) || Math.abs(v) > 1e7)) return null;
    if ([0, 2, 4].some((i) => bounds[i]! > bounds[i + 1]!)) return null;
    const min = { x: Infinity, y: Infinity, z: Infinity },
      max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const x of bounds.slice(0, 2))
      for (const y of bounds.slice(2, 4))
        for (const z of bounds.slice(4, 6)) {
          const corner = {
            x: pos.x + x * matrix[0]! + y * matrix[4]! + z * matrix[8]!,
            y: pos.y + x * matrix[1]! + y * matrix[5]! + z * matrix[9]!,
            z: pos.z + x * matrix[2]! + y * matrix[6]! + z * matrix[10]!,
          };
          for (const axis of ['x', 'y', 'z'] as const) {
            min[axis] = Math.min(min[axis], corner[axis]);
            max[axis] = Math.max(max[axis], corner[axis]);
          }
        }
    return { min, max };
  }
  /** Rooms sharing a portal with `room`, and `room` itself. */
  neighbours(room: number): number[] {
    return [room, ...this.portals.flatMap((p) => (p.a === room ? [p.b] : p.b === room ? [p.a] : []))];
  }
  clearReason(a: Point, b: Point, startRoom: number, endRoom: number, props: Prop[]): string | null {
    // The portal walk misses some clear views between neighbouring rooms (a ray through an
    // opening that crosses no listed portal polygon: 232 of 1838 same/adjacent-room tile
    // pairs on Temple). For the same or adjacent rooms, check every triangle of both rooms
    // and their neighbours instead; unknown geometry there still blocks.
    const near = startRoom === endRoom || this.neighbours(startRoom).includes(endRoom);
    const rooms =
      this.rooms(a, b, startRoom, endRoom) ??
      (near ? [...new Set([...this.neighbours(startRoom), ...this.neighbours(endRoom)])] : null);
    if (!rooms) return 'room/portal rejection';
    for (const room of rooms) {
      const triangles = this.triangles(room);
      if (!triangles) return `unknown geometry in room ${room}`;
      if (triangles.some((t) => rayTriangle(a, b, t) !== null)) return `wall in room ${room}`;
    }
    return this.objectBlocks(a, b, props) ? 'door or object obstruction' : null;
  }
  clear(a: Point, b: Point, startRoom: number, endRoom: number, props: Prop[]): boolean {
    return this.clearReason(a, b, startRoom, endRoom, props) === null;
  }
  inView(p: Player, point: Point): boolean {
    return inFov(p, point, this.fieldOfView);
  }
  inspect(p: Player, other: Player, props: Prop[], headOnly = false, unrestricted = false): VisibilityResult {
    if (p.dead) return { visible: false, reason: 'self dead' };
    if (other.dead) return { visible: false, reason: 'opponent dead' };
    const startRoom = tileFor(this.mesh, p, p.tile).room,
      endRoom = tileFor(this.mesh, other, other.tile).room;
    let reason = 'outside field of view';
    for (const [name, dy] of BODY_POINTS) {
      if (headOnly && name !== 'head') continue;
      const point = { x: other.x, y: other.eye.y + dy, z: other.z };
      if (!unrestricted && !this.inView(p, point)) continue;
      const blocked = this.clearReason(p.eye, point, startRoom, endRoom, props);
      if (blocked === null) return { visible: true, reason: `clear eye-to-${name} ray`, point };
      reason = blocked;
    }
    return { visible: false, reason };
  }
  visible(p: Player, other: Player, props: Prop[]): boolean {
    return this.inspect(p, other, props).visible;
  }
}
export interface KnownPickup extends Point {
  id: number;
  tile?: number;
  item: number;
  kind: 'weapon' | 'ammo' | 'armour';
  available: boolean | null;
  /** Navigation tried this spawn without collecting it; not a presence observation. */
  attemptedAt?: number;
  /** We stood on it believing it present and collected nothing: skip it for ten seconds whatever memory says. */
  failedAt?: number;
  observedAt: number | null;
  due: number | null;
}
/** A compact human control loop: the armour and the closest D5K spawn, not both
 * D5Ks on opposite sides of the map. This uses static spawn knowledge only. */
export function controlPickups(pickups: KnownPickup[]): KnownPickup[] {
  const armour = pickups.find((k) => k.kind === 'armour');
  const weapon = pickups
    .filter((k) => k.item === 10)
    .sort((a, b) => (armour ? distance(a, armour) - distance(b, armour) : a.id - b.id))[0];
  return [weapon, armour].filter((k): k is KnownPickup => !!k);
}
export type Opponent = Player & {
  floorY: number;
  room: number;
  speed: number;
  unarmed: boolean;
  empty: boolean;
  reloading: boolean;
};
export const reloading = (p: Player) =>
  [p.weaponState ?? 0, p.weaponAnimation ?? 0].some((state) => state >= 9 && state <= 12);

export interface FireTarget {
  opponent: Opponent;
  point: Point;
  reason: string;
  sightedAt: number | undefined;
}

/** Split-screen views supply opponent state. The bot's own view alone gates fire. */
export class Perception {
  readonly pickups: KnownPickup[];
  opponents: readonly Opponent[] = [];
  opponent: Opponent | null = null;
  visibleSlots: readonly number[] = [];
  visible = false;
  visibilityReason = 'not observed yet';
  visiblePoint: Point | null = null;
  fireTarget: FireTarget | null = null;
  predictedSpawns: readonly { slot: number; pad: Point }[] = [];
  fightTargets: readonly Opponent[] = [];
  samplesMs: number[] = [];
  underFireUntil = -1;
  private props: Prop[] = [];
  private lastPlayers = new Map<number, Player>();
  private sightings = new Map<number, { first: number; last: number }>();
  private combat = new Map<number, { shot: number; hurt: number }>();
  private taken = new Map<number, number>();
  private rawReady = new Map<number, boolean>();
  private previousOwn: Player | null = null;
  private awareness = new Map<number, { other: Opponent; at: number }>();
  readonly sight: Sight;
  private readonly profile: Readonly<SkillProfile>;
  constructor(sight: Sight, staticProps: Prop[], profile: Readonly<SkillProfile> = DEFAULT_REFLEXES) {
    this.sight = sight;
    this.profile = profile;
    this.pickups = staticProps.flatMap((p): KnownPickup[] => {
      if (![7, 8, 20, 21].includes(p.def)) return [];
      const pickup: KnownPickup = {
        x: p.x,
        y: p.y,
        z: p.z,
        id: p.id,
        item: p.item,
        kind: p.def === 8 ? 'weapon' : p.def === 21 ? 'armour' : 'ammo',
        available: null,
        observedAt: null,
        due: null,
      };
      if (p.tile) pickup.tile = p.tile;
      return [pickup];
    });
  }
  update(
    p: Player,
    players: readonly Player[],
    props: Prop[],
    tick: number,
    observePickups = true,
    raid?: { preferredSlot: number | undefined },
  ) {
    const at = performance.now();
    const currentPlayers = players.flatMap((other): Opponent[] => {
      if (other.slot === p.slot) return [];
      const tile = tileFor(this.sight.mesh, other, other.tile);
      return [
        {
          ...other,
          tile: tile.id,
          floorY: floorHeight(tile, other),
          room: tile.room,
          speed: Math.hypot(other.velocity.x, other.velocity.z),
          unarmed: other.weapon <= 1,
          empty: other.weapon > 1 && other.loaded + other.reserve <= 0,
          reloading: reloading(other),
        },
      ];
    });
    const rays = new Map(
      currentPlayers.map((other) => [
        other.slot,
        this.sight.inspect(p, other, props, this.profile.instantAim, this.profile.instantAim),
      ]),
    );
    this.opponents = this.knownPlayers(p, currentPlayers, rays, tick);
    const candidates = this.opponents
      .filter((other) => !other.dead)
      .map((other) => ({
        other,
        sight: rays.get(other.slot) ?? { visible: false, reason: 'last known position' },
        range: distance(p, other),
      }));
    candidates.sort(
      (a, b) =>
        Number(b.sight.visible) - Number(a.sight.visible) ||
        a.range - b.range ||
        a.other.health + a.other.armour - b.other.health - b.other.armour ||
        a.other.slot - b.other.slot,
    );
    const nearest = candidates[0];
    const current = candidates.find(
      ({ other, sight }) => other.slot === this.fireTarget?.opponent.slot && sight.visible,
    );
    // Hold sight on an opponent until another visible one is at least 25% closer.
    const clearlyCloser = nearest && current && nearest.range < current.range && nearest.range <= 0.75 * current.range;
    this.fightTargets = raid && !p.dead ? this.otherFights(p, props, tick) : [];
    const raidSlot =
      this.fightTargets.find((other) => other.slot === raid?.preferredSlot)?.slot ?? this.fightTargets[0]?.slot;
    const contact = current && !clearlyCloser ? current : nearest;
    const raidTarget = candidates.find(({ other }) => other.slot === raidSlot);
    const target = raidTarget ?? contact;
    const shoot = raidTarget?.sight.visible ? raidTarget : contact;
    this.visibleSlots = candidates.flatMap(({ other, sight }) => (sight.visible ? [other.slot] : []));
    // Reaction starts on sight of each opponent, whether or not it is selected yet.
    const last = this.lastPlayers.get(p.slot);
    if (p.dead || last?.dead) this.sightings.clear();
    for (const other of currentPlayers) if (other.dead) this.sightings.delete(other.slot);
    for (const slot of this.visibleSlots) {
      const previous = this.sightings.get(slot);
      if (previous && tick - previous.last <= REACQUIRE_TICKS) previous.last = tick;
      else this.sightings.set(slot, { first: tick, last: tick });
    }
    this.opponent = target?.other ?? null;
    this.visible = target?.sight.visible ?? false;
    this.visibilityReason = target?.sight.reason ?? (p.dead ? 'self dead' : 'opponent dead');
    this.visiblePoint = target?.sight.point ?? null;
    this.fireTarget =
      shoot?.sight.visible && shoot.sight.point
        ? {
            opponent: shoot.other,
            point: shoot.sight.point,
            reason: shoot.sight.reason,
            sightedAt: this.sightings.get(shoot.other.slot)?.first,
          }
        : null;
    this.props = props;
    if (p.dead || last?.dead) this.underFireUntil = -1;
    else if (
      (last && (p.health < last.health || p.armour < last.armour)) ||
      this.opponents.some(
        (other) =>
          other.shots > (this.lastPlayers.get(other.slot)?.shots ?? other.shots) && this.sight.visible(other, p, props),
      )
    )
      this.underFireUntil = tick + 75;
    this.lastPlayers = new Map(players.map((player) => [player.slot, player]));
    this.lastPlayers.set(p.slot, p);
    if (observePickups || this.profile.exactPickupTimers) this.observePickups(p, props, tick);
    this.samplesMs.push(performance.now() - at);
  }
  private knownPlayers(
    p: Player,
    others: readonly Opponent[],
    rays: ReadonlyMap<number, VisibilityResult>,
    tick: number,
  ): readonly Opponent[] {
    const { awarenessTicks, ownContactsOnly, hearingRadius } = this.profile;
    if (!awarenessTicks) return others;
    if (p.dead) this.awareness.clear();
    return others.flatMap((other) => {
      const visible = !!rays.get(other.slot)?.visible;
      const heard =
        other.shots > (this.lastPlayers.get(other.slot)?.shots ?? other.shots) &&
        Math.hypot(distance(other, p), other.y - p.y) <= hearingRadius;
      let known = this.awareness.get(other.slot);
      if (
        (!ownContactsOnly || visible || heard) &&
        (!known || tick - known.at >= awarenessTicks || (visible && known.other.dead))
      ) {
        known = { other, at: tick };
        this.awareness.set(other.slot, known);
      }
      if (visible) return [other];
      if (!known || (ownContactsOnly && tick - known.at >= awarenessTicks * 3)) return [];
      return [known.other];
    });
  }
  private otherFights(p: Player, props: Prop[], tick: number): Opponent[] {
    const alive = this.opponents.filter((opponent) => !opponent.dead);
    for (const other of this.opponents) {
      const previous = this.lastPlayers.get(other.slot);
      if (other.dead || !previous || previous.dead) {
        this.combat.delete(other.slot);
        continue;
      }
      const recent = this.combat.get(other.slot) ?? { shot: -Infinity, hurt: -Infinity };
      if (other.shots > previous.shots) recent.shot = tick;
      if (other.health < previous.health || other.armour < previous.armour) recent.hurt = tick;
      this.combat.set(other.slot, recent);
    }
    const firingAt = (a: Opponent, b: Opponent) =>
      tick - (this.combat.get(a.slot)?.shot ?? -Infinity) <= 110 &&
      facingError(a, b) < Math.PI / 4 &&
      this.sight.visible(a, b, props);
    const tookFire = (a: Opponent) => tick - (this.combat.get(a.slot)?.hurt ?? -Infinity) <= 110;
    const pool = (opponent: Opponent) => opponent.health + opponent.armour;
    const targets = new Set<Opponent>();
    for (const [i, a] of alive.entries()) {
      for (const b of alive.slice(i + 1)) {
        if (Math.hypot(distance(a, b), a.floorY - b.floorY) > 1400) continue;
        const ab = firingAt(a, b);
        const ba = firingAt(b, a);
        if (!(ab && (ba || tookFire(b))) && !(ba && tookFire(a))) continue;
        const weak = Math.min(pool(a), pool(b));
        // Offer both targets only when they're comparably weak.
        if (pool(a) <= weak + 0.12) targets.add(a);
        if (pool(b) <= weak + 0.12) targets.add(b);
      }
    }
    return [...targets].sort((a, b) => pool(a) - pool(b) || distance(p, a) - distance(p, b) || a.slot - b.slot);
  }
  /** Geometry-only check for prospective movement, independent of camera facing. */
  clearFrom(eye: Point, room: number, other: Opponent): boolean {
    return BODY_POINTS.some(([, dy]) =>
      this.sight.clear(eye, { ...other.eye, y: other.eye.y + dy }, room, other.room, this.props),
    );
  }
  /** The head gets the same camera and ray checks as the other body points. */
  headTarget(p: Player, other: Opponent): Point | null {
    return this.sight.inspect(p, other, this.props, true, this.profile.instantAim).point ?? null;
  }
  opponentSees(point: Point, room: number): boolean {
    const opponent = this.opponent;
    return (
      !!opponent &&
      !opponent.dead &&
      this.sight.inView(opponent, point) &&
      this.sight.clear(opponent.eye, point, opponent.room, room, this.props)
    );
  }
  pickedUpSince(id: number, tick: number): boolean {
    return (this.taken.get(id) ?? -1) >= tick;
  }
  private observePickups(p: Player, props: Prop[], tick: number) {
    const room = tileFor(this.sight.mesh, p, p.tile).room;
    const newlyTaken = this.pickups.filter((k) => {
      const live = props.find((q) => q.id === k.id);
      return (
        live &&
        live.timer > 0 &&
        this.rawReady.get(k.id) === true &&
        distance(p, k) < 190 &&
        this.previousOwn &&
        (k.kind === 'armour'
          ? p.armour > this.previousOwn.armour
          : p.reserve + p.loaded > this.previousOwn.reserve + this.previousOwn.loaded ||
            (k.kind === 'weapon' && p.ownedWeapons.includes(k.item) && !this.previousOwn.ownedWeapons.includes(k.item)))
      );
    });
    // An ambiguous nearby change does not prove which pickup we took.
    const ownTaken = new Set(newlyTaken.length === 1 ? [newlyTaken[0]!.id] : []);
    for (const k of this.pickups) {
      const live = props.find((q) => q.id === k.id);
      if (!live) continue;
      const target = { x: k.x, y: k.y + 20, z: k.z };
      const near = ownTaken.has(k.id);
      if (near) this.taken.set(k.id, tick);
      this.rawReady.set(k.id, live.timer <= 0);
      const visible =
        this.sight.inView(p, target) &&
        this.sight.clear(
          p.eye,
          target,
          room,
          tileFor(this.sight.mesh, k, k.tile).room,
          props.filter((q) => q.id !== k.id),
        );
      if (this.profile.exactPickupTimers) {
        k.available = live.timer <= 0;
        k.due = live.timer > 0 ? tick + live.timer : null;
        k.observedAt = tick;
        continue;
      }
      if (!near && !visible) continue;
      const ready = live.timer <= 0;
      if ((k.available === true || near) && !ready) k.due = tick + 1200;
      if (
        !ready &&
        k.due !== null &&
        k.due - tick < 60 &&
        (distance(p, k) < 400 || (this.visible && this.opponent !== null && distance(this.opponent, k) < 400))
      )
        k.due = Math.max(k.due, tick + 60);
      k.available = ready;
      k.observedAt = tick;
      if (ready) k.due = null;
    }
    this.previousOwn = p;
  }
}
