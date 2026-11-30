/*
 * The couch as vector art for the reading pages, drawn from the logo's own
 * mesh (front/gate/couch/01-*.bin, the original couch with nothing on it) with
 * the logo's light, so it is the same couch and not a drawing of one. The
 * colours are not baked in: every face names its part of the couch and how
 * much light falls on it, and static/guides.css turns that into the page's
 * couch colours (--couch-body, --couch-base, --couch-seat1..4).
 *
 *  - couchMark: the couch exactly as the logo shows it. It ends a story.
 *  - longCouch: the divider. The same couch made as long as the column. The
 *    logo's own view runs the couch uphill, which a rule across a page can't
 *    do, so this one keeps the couch level and leans its depth to the right
 *    (LEAN): you still see the front, the top and the near arm's side, lit
 *    as the logo lights them. The two ends are the real couch, the stretch
 *    between them repeats its cross-section, and the gaps between the four
 *    cushions are the real gaps.
 *
 * scripts/build-guides.mjs and build-stories.mjs write the markup at build
 * time; nothing here runs in the browser.
 */

type Vec3 = readonly [number, number, number];

/** A vertex is 13 floats: position, normal, colour, part, material, uv (tools/couch/build.mjs). */
const VERTEX = 13;
// The logo's camera (web/src/couch-mark.ts's vertex shader): it looks down on the couch.
const VIEW_UP = 0.882333;
const VIEW_IN = 0.470626;
const LIGHT: Vec3 = [-0.36, 0.83, 0.43];
/** The turn the logo's still and the tab icon show the couch at (tools/couch/build.mjs). */
export const LOGO_YAW = -0.55;
/** How far the long couch's depth leans to the right: sideways travel per unit of depth. */
export const LEAN = 0.3;
/** How tall the long couch is drawn, in CSS pixels. */
export const RULE_HEIGHT = 26;
/**
 * The gap between two cushions is half a pixel at that size, and the four
 * cushions are the couch's identity, so each gap's sliver is drawn this many
 * times wider than it is.
 */
export const GAP_WIDER = 3;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A way of looking at the couch. Everything is in the couch's own space. */
interface Camera {
  /** Where a point lands on the page. y runs down. */
  readonly project: (point: Vec3) => readonly [number, number];
  /** The way to the viewer: a face is seen when it faces this way, and farther along it is nearer. */
  readonly toward: Vec3;
  /** Where the light comes from. */
  readonly light: Vec3;
}

/** The logo's camera with the couch turned by `yaw`. */
function turned(yaw: number): Camera {
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  return {
    project: ([x, y, z]) => [x * cos - z * sin, -y * VIEW_UP + (x * sin + z * cos) * VIEW_IN],
    toward: [sin * VIEW_UP, VIEW_IN, cos * VIEW_UP],
    light: [cos * LIGHT[0] + sin * LIGHT[2], LIGHT[1], -sin * LIGHT[0] + cos * LIGHT[2]],
  };
}

/** The couch kept level, its depth leaning right, under the light the logo's couch sits in. */
function leaning(lean: number): Camera {
  return {
    project: ([x, y, z]) => [x + lean * z, -y * VIEW_UP + z * VIEW_IN],
    toward: [-lean, VIEW_IN / VIEW_UP, 1],
    light: turned(LOGO_YAW).light,
  };
}

export type Role = 'leg' | 'base' | 'body' | 'seat1' | 'seat2' | 'seat3' | 'seat4';

/** One triangle of the couch as a camera sees it, in couch units. */
export interface Face {
  readonly points: readonly (readonly [number, number])[];
  readonly role: Role;
  /** Share of its colour it shows, 64 (turned from the light) to 100. */
  readonly light: number;
}

const SEATS = ['seat1', 'seat2', 'seat3', 'seat4'] as const;

function roleOf(part: number, material: number): Role | null {
  // Below zero is the shadow on the floor: the page is dark, so it is left out.
  if (material < 0) return null;
  if (part >= 1 && part <= 4) return SEATS[part - 1] ?? null;
  if (material === 0) return 'leg';
  if (material === 1) return 'base';
  return 'body';
}

interface Triangle {
  readonly corners: readonly Vec3[];
  readonly normal: Vec3;
  readonly role: Role;
}

function triangles(mesh: Float32Array): Triangle[] {
  const out: Triangle[] = [];
  for (let i = 0; i + VERTEX * 3 <= mesh.length; i += VERTEX * 3) {
    const role = roleOf(mesh[i + 9] ?? 0, mesh[i + 10] ?? 0);
    if (!role) continue;
    const corner = (v: number): Vec3 => {
      const at = i + v * VERTEX;
      return [mesh[at] ?? 0, mesh[at + 1] ?? 0, mesh[at + 2] ?? 0];
    };
    out.push({
      corners: [corner(0), corner(1), corner(2)],
      normal: [mesh[i + 3] ?? 0, mesh[i + 4] ?? 0, mesh[i + 5] ?? 0],
      role,
    });
  }
  return out;
}

/**
 * The couch's blocks: each leg, the base, the back, each arm, each cushion.
 * A block is the triangles of one part that touch each other.
 */
function blocks(all: readonly Triangle[]): Triangle[][] {
  const parent = all.map((_, i) => i);
  const find = (i: number): number => {
    let at = i;
    while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
    return at;
  };
  const owner = new Map<string, number>();
  all.forEach((triangle, i) => {
    for (const corner of triangle.corners) {
      const key = `${triangle.role}:${corner.map((c) => Math.round(c * 1e4)).join(',')}`;
      const other = owner.get(key);
      if (other === undefined) owner.set(key, i);
      else parent[find(i)] = find(other);
    }
  });
  const grouped = new Map<number, Triangle[]>();
  all.forEach((triangle, i) => {
    const root = find(i);
    grouped.set(root, [...(grouped.get(root) ?? []), triangle]);
  });
  return [...grouped.values()];
}

const widthOf = (block: readonly Triangle[]): number => {
  const xs = block.flatMap((triangle) => triangle.corners.map((corner) => corner[0]));
  return Math.max(...xs) - Math.min(...xs);
};

/**
 * The faces a camera sees, in drawing order: what is drawn later covers what
 * came before.
 *
 * Sorting single triangles by distance goes wrong on a couch (a cushion's
 * long top face sorts ahead of the back it sits in front of), so the order is
 * by block, the way the couch is put together: the legs, the base on them,
 * the back, then the arms and cushions from the far end to the near one.
 * Each block is a solid with no dents, so its own faces never cover each other.
 */
function facesFrom(mesh: Float32Array, camera: Camera): Face[] {
  const solids = blocks(triangles(mesh));
  // The back is the widest block of the body; its other blocks are the arms.
  const backWidth = Math.max(...solids.filter((block) => block[0]!.role === 'body').map(widthOf));
  const tier = (block: readonly Triangle[]): number => {
    const role = block[0]!.role;
    if (role === 'leg') return 0;
    if (role === 'base') return 1;
    if (role === 'body' && widthOf(block) === backWidth) return 2;
    return 3;
  };
  const ordered = solids
    .map((block) => {
      const corners = block.flatMap((triangle) => triangle.corners);
      const depth = corners.reduce((sum, corner) => sum + dot(corner, camera.toward), 0) / corners.length;
      return { block, tier: tier(block), depth };
    })
    .sort((a, b) => a.tier - b.tier || a.depth - b.depth);

  const faces: Face[] = [];
  for (const { block } of ordered) {
    for (const triangle of block) {
      // Facing away from the camera.
      if (dot(triangle.normal, camera.toward) <= 1e-9) continue;
      const lit = Math.max(0, dot(triangle.normal, camera.light));
      faces.push({
        points: triangle.corners.map(camera.project),
        role: triangle.role,
        light: Math.round((0.64 + 0.36 * lit) * 100),
      });
    }
  }
  return faces;
}

/** The faces of the couch as the logo shows it (or turned some other way). */
export const couchFaces = (mesh: Float32Array, yaw: number = LOGO_YAW): Face[] => facesFrom(mesh, turned(yaw));

interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function boxOf(faces: readonly Face[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const face of faces) {
    for (const [x, y] of face.points) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY };
}

const px = (value: number): string => String(Math.round(value * 100) / 100);

// The part and the light as classes, not a style attribute: the pages carry no inline styles.
const attrs = (role: Role, light: number): string => `class="lc-f lc-f-${role} lc-l${light}"`;

/**
 * Faces as SVG paths, in pixels from the box's top left corner. Neighbours
 * in drawing order with the same part and light share one path: fewer
 * elements, and no hairline of background between two triangles of one face.
 */
function paths(faces: readonly Face[], box: Box, scale: number): string {
  const out: string[] = [];
  let d = '';
  let last: Face | undefined;
  const flush = (): void => {
    if (last && d) out.push(`<path ${attrs(last.role, last.light)} d="${d}"/>`);
    d = '';
  };
  for (const face of faces) {
    if (last && (last.role !== face.role || last.light !== face.light)) flush();
    d += `M${face.points.map(([x, y]) => `${px((x - box.minX) * scale)},${px((y - box.minY) * scale)}`).join('L')}Z`;
    last = face;
  }
  flush();
  return out.join('');
}

/** The couch as the logo shows it, `height` pixels tall: an inline <svg>. */
export function couchMark(mesh: Float32Array, height: number = 36): string {
  const faces = couchFaces(mesh);
  const box = boxOf(faces);
  const scale = height / (box.maxY - box.minY);
  const width = Math.ceil((box.maxX - box.minX) * scale);
  return `<svg class="lc-mark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">${paths(faces, box, scale)}</svg>`;
}

/** Where a face crosses the vertical line at `x`: the top and bottom of the crossing, or null. */
function crossing(face: Face, x: number): readonly [number, number] | null {
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < 3; i++) {
    const [ax, ay] = face.points[i]!;
    const [bx, by] = face.points[(i + 1) % 3]!;
    if (ax === bx || (ax - x) * (bx - x) > 0) continue;
    const y = ay + ((x - ax) / (bx - ax)) * (by - ay);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return bottom > top ? [top, bottom] : null;
}

interface Band {
  role: Role;
  light: number;
  top: number;
  bottom: number;
}

// Two heights closer than this are the same height (couch units).
const SAME = 1e-6;

/**
 * The couch cut down a vertical line: the stripes you see along that line,
 * top to bottom. Faces are laid down in drawing order, each covering what it
 * overlaps, so what is hidden (a far leg behind the base) leaves no stripe.
 */
function section(faces: readonly Face[], x: number): Band[] {
  let seen: Band[] = [];
  for (const face of faces) {
    const span = crossing(face, x);
    if (!span) continue;
    const [top, bottom] = span;
    const kept: Band[] = [];
    for (const band of seen) {
      if (band.bottom <= top + SAME || band.top >= bottom - SAME) {
        kept.push(band);
        continue;
      }
      if (band.top < top - SAME) kept.push({ ...band, bottom: top });
      if (band.bottom > bottom + SAME) kept.push({ ...band, top: bottom });
    }
    kept.push({ role: face.role, light: face.light, top, bottom });
    seen = kept;
  }
  seen.sort((a, b) => a.top - b.top);
  // Two triangles of one face meet edge to edge: one stripe.
  const stripes: Band[] = [];
  for (const band of seen) {
    const above = stripes.at(-1);
    if (above && above.role === band.role && above.light === band.light && band.top <= above.bottom + SAME) {
      above.bottom = Math.max(above.bottom, band.bottom);
    } else {
      stripes.push({ ...band });
    }
  }
  return stripes;
}

/** A section's stripes written down, whichever cushion they pass through, for telling two sections apart. */
const written = (bands: readonly Band[]): string =>
  bands
    .map((b) => `${b.role.replace(/\d/, '')} ${b.light} ${(b.top + 10).toFixed(4)} ${(b.bottom + 10).toFixed(4)}`)
    .join('|');

/** The id of the leaning couch the long couches on a page are all cut from. */
export const LONG_ID = 'lc-couch-long';
/** The id of a short run of the couch's stripes, for covering the edge of a cut piece. */
export const STRIPES_ID = 'lc-couch-stripes';
// How finely the couch is searched for where its section changes, in couch units.
const STEP = 0.005;
/**
 * A piece cut from the real couch has layers (the back runs on behind the
 * cushions), and a browser softens the cut edge of each layer separately, so
 * the darker layer shows through as a hairline down the cut. So no cut edge
 * is left showing: every piece is cut this many pixels wider than it needs to
 * be, into where the couch is only stripes, and plain stripes are laid over
 * its edge.
 */
const SPARE = 3;
/** How far the stripes run over an end piece, in pixels (static/guides.css pulls them in by as much). */
export const OVERLAP = 1;

export interface LongCouch {
  /** Goes in the page once: the couch every long couch on it is cut from. */
  readonly defs: string;
  /** One long couch, as wide as whatever holds it. */
  readonly rule: string;
}

/**
 * The long couch. Cut down the middle of any cushion, the couch shows the
 * same stripes: the back, the cushion, the base. Only its two ends (an arm,
 * the legs under it) and the three gaps between cushions differ. So the long
 * couch is an end of the real couch on each side, those stripes run between
 * them with each cushion's quarter in its own colour, and a sliver of the
 * real couch laid over each join.
 *
 * Throws if the mesh isn't that kind of couch any more.
 */
export function longCouch(mesh: Float32Array, height: number = RULE_HEIGHT): LongCouch {
  const faces = facesFrom(mesh, leaning(LEAN));
  const box = boxOf(faces);
  const scale = height / (box.maxY - box.minY);
  const toX = (x: number): number => (x - box.minX) * scale;
  const toY = (y: number): number => (y - box.minY) * scale;
  const full = toX(box.maxX);

  // The middle of each cushion, and the stripes the couch shows there.
  const middles = SEATS.map((role) => {
    const seat = boxOf(faces.filter((face) => face.role === role));
    return (seat.minX + seat.maxX) / 2;
  });
  const stripes = section(faces, middles[0]!);
  const same = written(stripes);
  if (middles.some((x) => written(section(faces, x)) !== same)) {
    throw new Error('couch-art: the couch no longer looks the same through each cushion');
  }
  /** From the middle of cushion `i`, how far the couch keeps showing those stripes going `way`, in pixels. */
  const reach = (i: number, way: -1 | 1): number => {
    let at = middles[i]!;
    while (at > box.minX && at < box.maxX && written(section(faces, at + way * STEP)) === same) at += way * STEP;
    return toX(at);
  };
  /** A cut `spare` pixels into cushion `i`'s stripes from where they begin (`way`: the side they begin on). */
  const into = (i: number, way: -1 | 1, spare: number): number => {
    const cut = reach(i, way) - way * spare;
    if ((reach(i, way === 1 ? -1 : 1) - cut) * way > 0) {
      throw new Error('couch-art: a cushion is too short to cut the couch in the middle of it');
    }
    return cut;
  };

  const rects = (band: Band, i: number, x: string, role: string): string => {
    // A stripe runs a little way under the one below it, so no line of the page shows between them.
    const next = stripes[i + 1];
    const under = next && next.top <= band.bottom + SAME ? Math.min(0.5, (next.bottom - next.top) * scale) : 0;
    return `<rect class="lc-f lc-f-${role} lc-l${band.light}" ${x} y="${px(toY(band.top))}" height="${px((band.bottom - band.top) * scale + under)}"/>`;
  };
  const isSeat = (band: Band): boolean => band.role === 'seat1';
  const bands = stripes.flatMap((band, i) =>
    // Each cushion's quarter in its own colour; the joins are under the gap pieces.
    isSeat(band)
      ? SEATS.map((role, quarter) => rects(band, i, `x="${quarter * 25}%" width="25%"`, role))
      : [rects(band, i, 'x="0" width="100%"', band.role)],
  );
  // The same stripes a few pixels long, the cushion's in whichever colour the piece using them names.
  const cover = SPARE + 1;
  const short = stripes.map((band, i) => rects(band, i, `x="0" width="${cover}"`, isSeat(band) ? 'seat' : band.role));

  const hidden = 'aria-hidden="true" focusable="false"';
  const cut = (id: string, from: number, width: number, extra: string, wider = 1): string =>
    `<svg ${extra} width="${px(width * wider)}" height="${height}" viewBox="${px(from)} 0 ${px(width)} ${height}"${wider === 1 ? '' : ' preserveAspectRatio="none"'}><use href="#${id}"/></svg>`;

  // The ends: everything out to where the stripes begin and a little more, to a whole pixel.
  const leftWidth = Math.ceil(into(0, -1, OVERLAP + 0.5));
  const rightWidth = Math.ceil(full - into(3, 1, OVERLAP + 0.5));
  if (leftWidth > reach(0, 1) || full - rightWidth < reach(3, -1)) {
    throw new Error('couch-art: a cushion is too short to end the couch in the middle of it');
  }

  // A gap: the cut corners of the cushions either side and what shows between
  // them, drawn wider, with stripes over the cut on each side.
  const gaps = [0, 1, 2].map((i) => {
    const from = into(i, 1, SPARE / GAP_WIDER);
    const width = (into(i + 1, -1, SPARE / GAP_WIDER) - from) * GAP_WIDER;
    const half = width / 2;
    const over = (seat: number, x: number): string => cut(STRIPES_ID, 0, cover, `class="lc-seat${seat}" x="${px(x)}"`);
    return (
      `<svg x="${(i + 1) * 25}%" overflow="visible">` +
      cut(LONG_ID, from, width / GAP_WIDER, `x="${px(-half)}"`, GAP_WIDER) +
      over(i + 1, -half - cover / 2) +
      over(i + 2, half - cover / 2) +
      `</svg>`
    );
  });

  const rule =
    `<div class="lc-rule" role="separator">` +
    cut(LONG_ID, 0, leftWidth, `class="lc-rule-end" ${hidden}`) +
    `<svg class="lc-rule-mid" height="${height}" ${hidden}>${bands.join('')}${gaps.join('')}</svg>` +
    cut(LONG_ID, full - rightWidth, rightWidth, `class="lc-rule-end" ${hidden}`) +
    `</div>`;
  const defs =
    `<svg class="lc-defs" width="0" height="0" ${hidden}>` +
    `<symbol id="${LONG_ID}" overflow="visible">${paths(faces, box, scale)}</symbol>` +
    `<symbol id="${STRIPES_ID}" overflow="visible">${short.join('')}</symbol></svg>`;
  return { defs, rule };
}
