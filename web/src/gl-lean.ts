/**
 * Sends the game's graphics to the browser in far fewer WebGL calls.
 *
 * GLideN64 draws from memory the GPU can't see, so Emscripten uploads the same
 * vertices once per attribute (bind, upload, point: four times over) for every
 * draw, and it sets texture wrapping, texture units and other state it has
 * already set. One Mario Kart 64 split-screen picture was 6,500 calls for 250
 * draws. In Safari every call is a message to another process, and that is
 * where an iPad's time went.
 *
 * Three savings, none of which changes a pixel:
 *
 * 1. Vertices: one upload per picture, at whole-vertex steps in one buffer, so
 *    the attribute pointers stay put.
 * 2. Draws: triangles that follow each other with no state change between them
 *    are one draw.
 * 3. State: set only when it differs from what the GPU has, at the next draw
 *    that needs it.
 *
 * To send a whole picture's vertices at once, calls wait in a queue until the
 * end of the task or until something needs them: a draw to the screen itself,
 * or any call not handled here, which then sees exactly the state the game set.
 *
 * What the GPU has is only assumed for calls WebGL is sure to accept. A call it
 * might refuse (an object deleted, made for something else, or not seen being
 * made; a value out of range) goes straight through, in order, and the state
 * is read back from WebGL rather than guessed.
 *
 * The calls a picture makes by the thousand take fixed arguments and allocate
 * nothing. On for Apple touch devices; ?gl=lean and ?gl=plain (kn-present.js).
 */

const ARRAY_BUFFER = 0x8892;
const ELEMENT_ARRAY_BUFFER = 0x8893;
const PIXEL_PACK_BUFFER = 0x88eb;
const STREAM_DRAW = 0x88e0;
const TEXTURE_2D = 0x0de1;
const TEXTURE0 = 0x84c0;
const FRAMEBUFFER = 0x8d40;
const READ_FRAMEBUFFER = 0x8ca8;
const DRAW_FRAMEBUFFER = 0x8ca9;
const READ_FRAMEBUFFER_BINDING = 0x8caa;
const DRAW_FRAMEBUFFER_BINDING = 0x8ca6;
const ARRAY_BUFFER_BINDING = 0x8894;
const PIXEL_PACK_BUFFER_BINDING = 0x88ed;
const TEXTURE_BINDING_2D = 0x8069;
const CURRENT_PROGRAM = 0x8b8d;
const VERTEX_ARRAY_BINDING = 0x85b5;
const TEXTURE_MAG_FILTER = 0x2800;
const TEXTURE_MIN_FILTER = 0x2801;
const TEXTURE_WRAP_S = 0x2802;
const TEXTURE_WRAP_T = 0x2803;
const FLOAT = 0x1406;
const TRIANGLES = 4;
const QUEUE_BYTES = 2 << 20;
const STREAMS = 4;
const VECTOR_WORDS = 16 * 1024;

// What's in the queue.
const DRAW = 0;
const BIND_TEXTURE = 1;
const ACTIVE_TEXTURE = 2;
const BIND_ARRAY = 3;
const POINT = 4;
const ENABLE_ATTRIB = 5;
const DISABLE_ATTRIB = 6;
const USE_PROGRAM = 7;
const BIND_FRAMEBUFFER = 8;
const CLEAR = 9;
const ENABLE = 10;
const DISABLE = 11;
const STATE = 12;
const SCALAR = 13;
const VECTOR = 14;
const TEXTURE_PARAMETER = 15;

// Pieces of fixed state.
const DEPTH_FUNC = 0;
const DEPTH_MASK = 1;
const DEPTH_RANGE = 2;
const CULL_FACE = 3;
const FRONT_FACE = 4;
const POLYGON_OFFSET = 5;
const STENCIL_MASK = 6;
const VIEWPORT = 7;
const SCISSOR = 8;
const CLEAR_COLOR = 9;
const COLOR_MASK = 10;
const BLEND_FUNC = 11;
const BLEND_EQUATION = 12;
const STATES = 13;

const CAPS = new Set([2884, 2929, 3024, 3042, 2960, 3089, 32823, 32926, 32928, 35977]);
// Not the constant-color factors: WebGL refuses some pairs of them.
const BLEND_FACTORS = new Set([0, 1, 768, 769, 770, 771, 772, 773, 774, 775, 776]);
const BLEND_EQUATIONS = new Set([32774, 32775, 32776, 32778, 32779]);

/** What's known of an object made through here; `epoch` is the context it was made in. */
interface Known {
  epoch: number;
  deleted: boolean;
}
interface KnownTexture extends Known {
  target: number;
  mag: number;
  min: number;
  wrapS: number;
  wrapT: number;
}
interface KnownBuffer extends Known {
  /** Bound as an index buffer: never as anything else. */
  element: boolean;
  /** Bound as something other than an index buffer. */
  data: boolean;
}
interface KnownProgram extends Known {
  /** useProgram has accepted it since it was linked. */
  usable: boolean;
  /** Counts links: a location from before the last one is dead. */
  links: number;
  /** A uniform's locations, by name without any [index]. */
  names: Map<string, { count: number }>;
}
/** A uniform's location, and the value last sent to it. */
interface KnownLocation {
  epoch: number;
  program: KnownProgram;
  links: number;
  of: { count: number };
  kind: number;
  a: number;
  b: number;
  c: number;
  d: number;
}

interface Noted<T> {
  lean?: T;
  name?: number;
}

/** One vertex attribute: where its pointer is. */
interface Attr {
  known: boolean;
  buffer: WebGLBuffer | null;
  size: number;
  type: number;
  norm: boolean;
  stride: number;
  offset: number;
}

/** An attribute Emscripten is about to upload from the game's memory. */
interface Client {
  buffer: WebGLBuffer | null;
  view: Uint8Array;
  size: number;
  type: number;
  norm: boolean;
  stride: number;
}

interface Unit {
  want: WebGLTexture | null;
  real: WebGLTexture | null;
}

/** A piece of fixed state: what the game last asked for, and what the GPU has. */
interface Slot {
  op: number;
  id: number;
  known: boolean;
  dirty: boolean;
  a: number;
  b: number;
  c: number;
  d: number;
  realA: number;
  realB: number;
  realC: number;
  realD: number;
}

export interface GlLean {
  stats: GlLeanStats;
  /** Send what's waiting now. */
  submit(): void;
}
export interface GlLeanStats {
  /** Calls the game made, and calls that reached the browser. */
  asked: number;
  sent: number;
  /** Draws the game made, and draws that reached the browser. */
  drawsAsked: number;
  draws: number;
  /** Vertex bytes sent. */
  bytes: number;
}

const NOTHING = new Uint8Array(0);
const bytesOf = (type: number): number => {
  if (type === FLOAT || type === 0x1404 || type === 0x1405) return 4;
  if (type === 0x1402 || type === 0x1403) return 2;
  return type === 0x1400 || type === 0x1401 ? 1 : 0;
};
const changed = (s: Slot): boolean =>
  !s.known || s.a !== s.realA || s.b !== s.realB || s.c !== s.realC || s.d !== s.realD;

export const leanGl = (gl: WebGL2RenderingContext): GlLean => {
  const stats: GlLeanStats = { asked: 0, sent: 0, drawsAsked: 0, draws: 0, bytes: 0 };
  // SAFETY: a context's prototype has every method of the context; they are
  // only ever called with the context as `this`.
  const real = Object.getPrototypeOf(gl) as WebGL2RenderingContext;
  const makeStore: (this: WebGL2RenderingContext, target: number, size: number, usage: number) => void =
    real.bufferData;
  const replace: (this: WebGL2RenderingContext, target: number, offset: number, view: AllowSharedBufferSource) => void =
    real.bufferSubData;
  let epoch = 1;

  // ── State ─────────────────────────────────────────────────────────────
  const makeSlot = (op: number, id: number): Slot => ({
    op,
    id,
    known: false,
    dirty: false,
    a: 0,
    b: 0,
    c: 0,
    d: 0,
    realA: 0,
    realB: 0,
    realC: 0,
    realD: 0,
  });
  const states = Array.from({ length: STATES }, (_, id) => makeSlot(STATE, id));
  const stateSlot = (id: number): Slot => states[id] ?? (states[id] = makeSlot(STATE, id));
  const caps = new Map<number, Slot>();
  const dirty: Slot[] = [];
  let dirtyCount = 0;
  const pixelStore = new Map<number, GLint | GLboolean>();
  const units: Unit[] = [];
  let unitsDirty = false;
  let unit = 0;
  let unitReal = 0;
  let program: WebGLProgram | null = null;
  let programReal: WebGLProgram | null = null;
  let array: WebGLBuffer | null = null;
  let arrayReal: WebGLBuffer | null | undefined = null; // undefined: bind it again
  let boundInQueue = false;
  let pack: WebGLBuffer | null = null;
  let readsBuffers = false; // something reads buffers back, so a copy into one matters
  let drawFb: WebGLFramebuffer | null = null;
  let readFb: WebGLFramebuffer | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let enabled = 0;
  let enabledReal = 0;
  let instanced = 0; // attributes that step per instance
  let unusual = false; // something here isn't tracked: draw as asked
  let feedback = false;
  const attrs: Attr[] = [];
  const attrAt = (i: number): Attr =>
    (attrs[i] ??= { known: false, buffer: null, size: 0, type: 0, norm: false, stride: 0, offset: 0 });
  const unitAt = (i: number): Unit => (units[i] ??= { want: null, real: null });

  // ── The queue ─────────────────────────────────────────────────────────
  // Calls wait here, in order, until something needs them done: what each is,
  // its numbers, and its objects. The lists are reused from picture to picture.
  const ops: number[] = [];
  const nums: number[] = [];
  const textures: (WebGLTexture | null)[] = [];
  const programs: (WebGLProgram | null)[] = [];
  const buffers: (WebGLBuffer | null)[] = [];
  const framebuffers: (WebGLFramebuffer | null)[] = [];
  const locations: WebGLUniformLocation[] = [];
  let opCount = 0;
  let numCount = 0;
  let textureCount = 0;
  let programCount = 0;
  let bufferCount = 0;
  let framebufferCount = 0;
  let locationCount = 0;
  const vectors = new Float32Array(VECTOR_WORDS);
  const vectorInts = new Int32Array(vectors.buffer);
  const vectorUints = new Uint32Array(vectors.buffer);
  let vectorAt = 0;

  // ── Vertices the queued draws use ─────────────────────────────────────
  // One upload for the whole queue. bufferData would do, but Safari adds up
  // the memory of every texture each time it's called.
  let staging = new Uint8Array(256 * 1024);
  let used = 0;
  const streams: { buffer: WebGLBuffer | null; size: number }[] = [];
  let streamAt = 0;
  let streaming = -1; // this queue's, in streams
  const clients: Client[] = [];
  let clientMask = 0;
  let uploadedTo: WebGLBuffer | null = null;
  let uploaded: Uint8Array = NOTHING;
  let drawOp = -1; // the last draw's place in the queue and its numbers, if a draw can join it
  let drawNums = 0;
  let drawEnd = 0;

  let scheduled = false;
  const atTaskEnd = () => {
    scheduled = false;
    submit();
  };
  const op = (kind: number) => {
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(atTaskEnd);
    }
    ops[opCount++] = kind;
  };
  const set = (s: Slot, a: number, b: number, c: number, d: number) => {
    if ((s.known || s.dirty) && s.a === a && s.b === b && s.c === c && s.d === d) return;
    s.a = a;
    s.b = b;
    s.c = c;
    s.d = d;
    if (s.dirty) return;
    s.dirty = true;
    dirty[dirtyCount++] = s;
  };
  const bindArray = (buffer: WebGLBuffer | null) => {
    if (arrayReal === buffer) return;
    arrayReal = buffer;
    op(BIND_ARRAY);
    boundInQueue = true;
    buffers[bufferCount++] = buffer;
  };
  const activate = (index: number) => {
    if (unitReal === index) return;
    unitReal = index;
    op(ACTIVE_TEXTURE);
    nums[numCount++] = TEXTURE0 + index;
  };
  const useProgram = () => {
    if (program === programReal) return;
    programReal = program;
    op(USE_PROGRAM);
    programs[programCount++] = program;
  };
  const point = (
    index: number,
    buffer: WebGLBuffer | null,
    size: number,
    type: number,
    norm: boolean,
    stride: number,
    offset: number,
  ) => {
    const has = attrAt(index);
    if (
      has.known &&
      has.buffer === buffer &&
      has.size === size &&
      has.type === type &&
      has.norm === norm &&
      has.stride === stride &&
      has.offset === offset
    )
      return;
    has.known = true;
    has.buffer = buffer;
    has.size = size;
    has.type = type;
    has.norm = norm;
    has.stride = stride;
    has.offset = offset;
    // The upload that goes ahead of the queue binds another buffer.
    if (!boundInQueue) arrayReal = undefined;
    bindArray(buffer);
    op(POINT);
    nums[numCount++] = index;
    nums[numCount++] = size;
    nums[numCount++] = type;
    nums[numCount++] = norm ? 1 : 0;
    nums[numCount++] = stride;
    nums[numCount++] = offset;
  };

  const sendState = (id: number, a: number, b: number, c: number, d: number) => {
    if (id === SCISSOR) real.scissor.call(gl, a, b, c, d);
    else if (id === VIEWPORT) real.viewport.call(gl, a, b, c, d);
    else if (id === DEPTH_FUNC) real.depthFunc.call(gl, a);
    else if (id === DEPTH_MASK) real.depthMask.call(gl, a !== 0);
    else if (id === BLEND_FUNC) real.blendFuncSeparate.call(gl, a, b, c, d);
    else if (id === BLEND_EQUATION) real.blendEquationSeparate.call(gl, a, b);
    else if (id === POLYGON_OFFSET) real.polygonOffset.call(gl, a, b);
    else if (id === CULL_FACE) real.cullFace.call(gl, a);
    else if (id === FRONT_FACE) real.frontFace.call(gl, a);
    else if (id === CLEAR_COLOR) real.clearColor.call(gl, a, b, c, d);
    else if (id === COLOR_MASK) real.colorMask.call(gl, a !== 0, b !== 0, c !== 0, d !== 0);
    else if (id === STENCIL_MASK) real.stencilMask.call(gl, a);
    else if (id === DEPTH_RANGE) real.depthRange.call(gl, a, b);
  };
  // Uniform kinds: 4 floats, 4 ints, 4 unsigned, by how many numbers they take.
  const sendScalar = (kind: number, at: WebGLUniformLocation, a: number, b: number, c: number, d: number) => {
    if (kind === 1) real.uniform2f.call(gl, at, a, b);
    else if (kind === 4) real.uniform1i.call(gl, at, a);
    else if (kind === 0) real.uniform1f.call(gl, at, a);
    else if (kind === 3) real.uniform4f.call(gl, at, a, b, c, d);
    else if (kind === 2) real.uniform3f.call(gl, at, a, b, c);
    else if (kind === 5) real.uniform2i.call(gl, at, a, b);
    else if (kind === 6) real.uniform3i.call(gl, at, a, b, c);
    else if (kind === 7) real.uniform4i.call(gl, at, a, b, c, d);
    else if (kind === 8) real.uniform1ui.call(gl, at, a);
    else if (kind === 9) real.uniform2ui.call(gl, at, a, b);
    else if (kind === 10) real.uniform3ui.call(gl, at, a, b, c);
    else real.uniform4ui.call(gl, at, a, b, c, d);
  };
  const sendVector = (kind: number, at: WebGLUniformLocation, start: number, length: number) => {
    if (kind === 3) real.uniform4fv.call(gl, at, vectors, start, length);
    else if (kind === 0) real.uniform1fv.call(gl, at, vectors, start, length);
    else if (kind === 1) real.uniform2fv.call(gl, at, vectors, start, length);
    else if (kind === 2) real.uniform3fv.call(gl, at, vectors, start, length);
    else if (kind === 4) real.uniform1iv.call(gl, at, vectorInts, start, length);
    else if (kind === 5) real.uniform2iv.call(gl, at, vectorInts, start, length);
    else if (kind === 6) real.uniform3iv.call(gl, at, vectorInts, start, length);
    else if (kind === 7) real.uniform4iv.call(gl, at, vectorInts, start, length);
    else if (kind === 8) real.uniform1uiv.call(gl, at, vectorUints, start, length);
    else if (kind === 9) real.uniform2uiv.call(gl, at, vectorUints, start, length);
    else if (kind === 10) real.uniform3uiv.call(gl, at, vectorUints, start, length);
    else real.uniform4uiv.call(gl, at, vectorUints, start, length);
  };

  /** Do everything in the queue. */
  const submit = () => {
    if (!opCount) return;
    const count = opCount;
    let num = 0;
    let texture = 0;
    let prog = 0;
    let buffer = 0;
    let framebuffer = 0;
    let location = 0;
    opCount = numCount = textureCount = programCount = bufferCount = framebufferCount = locationCount = vectorAt = 0;
    drawOp = -1;
    boundInQueue = false;
    stats.sent += count;
    if (streaming >= 0) {
      // The array binding is this buffer when the queue's first draw needs it,
      // because append() queues that bind too.
      const stream = streams[streaming];
      streaming = -1;
      if (stream) {
        real.bindBuffer.call(gl, ARRAY_BUFFER, stream.buffer);
        if (stream.size < used) {
          stream.size = Math.max(64 * 1024, 2 ** Math.ceil(Math.log2(used)));
          makeStore.call(gl, ARRAY_BUFFER, stream.size, STREAM_DRAW);
        }
        real.bufferSubData.call(gl, ARRAY_BUFFER, 0, staging, 0, used);
        stats.sent += 2;
        stats.bytes += used;
      }
      used = 0;
    }
    for (let i = 0; i < count; i++) {
      switch (ops[i]) {
        case DRAW:
          stats.draws++;
          real.drawArrays.call(gl, nums[num++] ?? 0, nums[num++] ?? 0, nums[num++] ?? 0);
          break;
        case BIND_TEXTURE:
          real.bindTexture.call(gl, TEXTURE_2D, textures[texture++] ?? null);
          break;
        case ACTIVE_TEXTURE:
          real.activeTexture.call(gl, nums[num++] ?? 0);
          break;
        case BIND_ARRAY:
          real.bindBuffer.call(gl, ARRAY_BUFFER, buffers[buffer++] ?? null);
          break;
        case POINT:
          real.vertexAttribPointer.call(
            gl,
            nums[num++] ?? 0,
            nums[num++] ?? 0,
            nums[num++] ?? 0,
            nums[num++] === 1,
            nums[num++] ?? 0,
            nums[num++] ?? 0,
          );
          break;
        case ENABLE_ATTRIB:
          real.enableVertexAttribArray.call(gl, nums[num++] ?? 0);
          break;
        case DISABLE_ATTRIB:
          real.disableVertexAttribArray.call(gl, nums[num++] ?? 0);
          break;
        case USE_PROGRAM:
          real.useProgram.call(gl, programs[prog++] ?? null);
          break;
        case BIND_FRAMEBUFFER:
          real.bindFramebuffer.call(gl, nums[num++] ?? 0, framebuffers[framebuffer++] ?? null);
          break;
        case CLEAR:
          real.clear.call(gl, nums[num++] ?? 0);
          break;
        case TEXTURE_PARAMETER:
          real.texParameteri.call(gl, TEXTURE_2D, nums[num++] ?? 0, nums[num++] ?? 0);
          break;
        case ENABLE:
          real.enable.call(gl, nums[num++] ?? 0);
          break;
        case DISABLE:
          real.disable.call(gl, nums[num++] ?? 0);
          break;
        case STATE:
          sendState(nums[num++] ?? 0, nums[num++] ?? 0, nums[num++] ?? 0, nums[num++] ?? 0, nums[num++] ?? 0);
          break;
        case SCALAR: {
          const at = locations[location++];
          const kind = nums[num++] ?? 0;
          const a = nums[num++] ?? 0;
          const b = nums[num++] ?? 0;
          const c = nums[num++] ?? 0;
          const d = nums[num++] ?? 0;
          if (at) sendScalar(kind, at, a, b, c, d);
          break;
        }
        case VECTOR: {
          const at = locations[location++];
          const kind = nums[num++] ?? 0;
          const start = nums[num++] ?? 0;
          const length = nums[num++] ?? 0;
          if (at) sendVector(kind, at, start, length);
          break;
        }
      }
    }
  };

  /** Queue whatever the game has set that the GPU doesn't have. */
  const sync = () => {
    useProgram();
    if (enabled !== enabledReal) {
      for (let i = 0, diff = enabled ^ enabledReal; diff; i++, diff >>>= 1) {
        if (!(diff & 1)) continue;
        op(enabled & (1 << i) ? ENABLE_ATTRIB : DISABLE_ATTRIB);
        nums[numCount++] = i;
      }
      enabledReal = enabled;
    }
    if (unitsDirty) {
      unitsDirty = false;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (!u || u.want === u.real) continue;
        activate(i);
        u.real = u.want;
        op(BIND_TEXTURE);
        textures[textureCount++] = u.want;
      }
    }
    if (!dirtyCount) return;
    for (let i = 0; i < dirtyCount; i++) {
      const s = dirty[i];
      if (!s) continue;
      s.dirty = false;
      if (!changed(s)) continue;
      s.known = true;
      s.realA = s.a;
      s.realB = s.b;
      s.realC = s.c;
      s.realD = s.d;
      if (s.op === ENABLE) {
        op(s.a ? ENABLE : DISABLE);
        nums[numCount++] = s.id;
        continue;
      }
      op(STATE);
      nums[numCount++] = s.id;
      nums[numCount++] = s.a;
      nums[numCount++] = s.b;
      nums[numCount++] = s.c;
      nums[numCount++] = s.d;
    }
    dirtyCount = 0;
  };

  /** For a call this file doesn't handle: the GPU is exactly where the game thinks it is. */
  const settle = () => {
    sync();
    activate(unit);
    bindArray(array);
    submit();
    stats.sent++; // the call itself
  };

  /** Upload client attributes one by one, as Emscripten asked. */
  const materialize = () => {
    for (let i = 0, mask = clientMask; mask; i++, mask >>>= 1) {
      const c = clients[i];
      if (!(mask & 1) || !c) continue;
      bindArray(c.buffer);
      submit();
      if (c.view.length) {
        stats.sent++;
        replace.call(gl, ARRAY_BUFFER, 0, c.view);
      }
      point(i, c.buffer, c.size, c.type, c.norm, c.stride, 0);
    }
    clientMask = 0;
  };

  /** Queue a draw of `count` vertices from the game's memory; false if it can't be. */
  const append = (mode: number, first: number, count: number): boolean => {
    if (unusual || vao || enabled !== clientMask || clientMask & instanced || mode < 0 || mode > 6 || first < 0)
      return false;
    let base = Infinity;
    let stride = 0;
    let lead: Client | undefined;
    for (let i = 0, mask = clientMask; mask; i++, mask >>>= 1) {
      const c = clients[i];
      if (!(mask & 1) || !c) continue;
      if (!stride) stride = c.stride;
      // A view that isn't the size asked for was cut off when the memory grew.
      if (c.stride !== stride || c.view.length !== (first + count) * stride) return false;
      if (c.view.byteOffset < base) {
        base = c.view.byteOffset;
        lead = c;
      }
    }
    const bytes = count * stride;
    if (!(stride > 0) || stride > 255 || !lead || bytes > QUEUE_BYTES) return false;
    for (let i = 0, mask = clientMask; mask; i++, mask >>>= 1) {
      const c = clients[i];
      if (!(mask & 1) || !c) continue;
      const size = bytesOf(c.type);
      const offset = c.view.byteOffset - base;
      if (!size || c.size < 1 || c.size > 4 || offset % size || stride % size) return false;
      if (offset + c.size * size > stride || c.view.buffer !== lead.view.buffer) return false;
    }

    // Whole vertices from the start of the buffer, so `first` finds them.
    let at = Math.ceil(used / stride) * stride;
    if (at + bytes > QUEUE_BYTES) {
      submit();
      at = 0;
    }
    if (streaming < 0) {
      streaming = streamAt;
      streamAt = (streamAt + 1) % STREAMS;
      const made = (streams[streaming] ??= { buffer: null, size: 0 });
      made.buffer ??= real.createBuffer.call(gl);
      arrayReal = made.buffer;
      op(BIND_ARRAY);
      boundInQueue = true;
      buffers[bufferCount++] = made.buffer;
    }
    const stream = streams[streaming]?.buffer ?? null;
    sync();
    for (let i = 0, mask = clientMask; mask; i++, mask >>>= 1) {
      const c = clients[i];
      if (mask & 1 && c) point(i, stream, c.size, c.type, c.norm, stride, c.view.byteOffset - base);
    }
    if (at + bytes > staging.length) {
      const bigger = new Uint8Array(Math.max(staging.length * 2, at + bytes));
      bigger.set(staging.subarray(0, used));
      staging = bigger;
    }
    staging.set(first ? lead.view.subarray(first * stride) : lead.view, at);
    used = at + bytes;
    clientMask = 0;
    if (mode === TRIANGLES && drawOp >= 0 && drawOp === opCount - 1 && drawEnd === at && count % 3 === 0) {
      nums[drawNums] = (nums[drawNums] ?? 0) + count;
    } else {
      op(DRAW);
      nums[numCount++] = mode;
      nums[numCount++] = at / stride;
      nums[numCount++] = count;
      drawOp = mode === TRIANGLES && count % 3 === 0 ? opCount - 1 : -1;
      drawNums = numCount - 1;
    }
    drawEnd = used;
    // The screen's own picture is read as soon as it's drawn.
    if (!drawFb) submit();
    return true;
  };

  const reset = () => {
    epoch++;
    for (const s of states) s.known = s.dirty = false;
    for (const s of caps.values()) s.known = s.dirty = false;
    dirtyCount = 0;
    pixelStore.clear();
    units.length = attrs.length = clients.length = streams.length = 0;
    unitsDirty = false;
    unit = unitReal = enabled = enabledReal = instanced = clientMask = used = streamAt = vectorAt = 0;
    opCount = numCount = textureCount = programCount = bufferCount = framebufferCount = locationCount = 0;
    drawOp = streaming = -1;
    boundInQueue = false;
    program = programReal = null;
    array = arrayReal = pack = uploadedTo = null;
    drawFb = readFb = null;
    vao = null;
    uploaded = NOTHING;
  };
  // Both: calls between the loss and the restore do nothing.
  gl.canvas.addEventListener('webglcontextlost', reset);
  gl.canvas.addEventListener('webglcontextrestored', reset);

  // ── Everything else: exactly as asked, after what's waiting ───────────
  const seen = new Set<string>(['constructor']);
  for (let proto: unknown = real; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const method = Object.getOwnPropertyDescriptor(proto, name)?.value;
      if (typeof method !== 'function' || seen.has(name)) continue;
      seen.add(name);
      Object.defineProperty(gl, name, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: (...args: number[]) => {
          stats.asked++;
          settle();
          return method.apply(gl, args);
        },
      });
    }
  }

  // ── State ─────────────────────────────────────────────────────────────
  /** A value WebGL may refuse: let it decide, and don't assume it took. */
  const unsure = (s: Slot) => {
    settle();
    s.known = false;
  };
  gl.depthFunc = (f) => {
    stats.asked++;
    const s = stateSlot(DEPTH_FUNC);
    if (f >= 512 && f <= 519) return set(s, f, 0, 0, 0);
    unsure(s);
    real.depthFunc.call(gl, f);
  };
  gl.depthMask = (on) => {
    stats.asked++;
    set(stateSlot(DEPTH_MASK), on ? 1 : 0, 0, 0, 0);
  };
  gl.depthRange = (near, far) => {
    stats.asked++;
    const s = stateSlot(DEPTH_RANGE);
    if (near <= far) return set(s, near, far, 0, 0);
    unsure(s);
    real.depthRange.call(gl, near, far);
  };
  gl.cullFace = (mode) => {
    stats.asked++;
    const s = stateSlot(CULL_FACE);
    if (mode === 1028 || mode === 1029 || mode === 1032) return set(s, mode, 0, 0, 0);
    unsure(s);
    real.cullFace.call(gl, mode);
  };
  gl.frontFace = (mode) => {
    stats.asked++;
    const s = stateSlot(FRONT_FACE);
    if (mode === 2304 || mode === 2305) return set(s, mode, 0, 0, 0);
    unsure(s);
    real.frontFace.call(gl, mode);
  };
  gl.polygonOffset = (factor, offset) => {
    stats.asked++;
    set(stateSlot(POLYGON_OFFSET), factor, offset, 0, 0);
  };
  gl.stencilMask = (mask) => {
    stats.asked++;
    set(stateSlot(STENCIL_MASK), mask, 0, 0, 0);
  };
  gl.stencilMaskSeparate = (face, mask) => {
    stats.asked++;
    unsure(stateSlot(STENCIL_MASK));
    real.stencilMaskSeparate.call(gl, face, mask);
  };
  gl.viewport = (x, y, w, h) => {
    stats.asked++;
    const s = stateSlot(VIEWPORT);
    if (w >= 0 && h >= 0) return set(s, x, y, w, h);
    unsure(s);
    real.viewport.call(gl, x, y, w, h);
  };
  gl.scissor = (x, y, w, h) => {
    stats.asked++;
    const s = stateSlot(SCISSOR);
    if (w >= 0 && h >= 0) return set(s, x, y, w, h);
    unsure(s);
    real.scissor.call(gl, x, y, w, h);
  };
  gl.clearColor = (r, g, b, a) => {
    stats.asked++;
    set(stateSlot(CLEAR_COLOR), r, g, b, a);
  };
  gl.colorMask = (r, g, b, a) => {
    stats.asked++;
    set(stateSlot(COLOR_MASK), r ? 1 : 0, g ? 1 : 0, b ? 1 : 0, a ? 1 : 0);
  };
  const blendFunc = (a: number, b: number, c: number, d: number) => {
    stats.asked++;
    const s = stateSlot(BLEND_FUNC);
    if (BLEND_FACTORS.has(a) && BLEND_FACTORS.has(b) && BLEND_FACTORS.has(c) && BLEND_FACTORS.has(d))
      return set(s, a, b, c, d);
    unsure(s);
    real.blendFuncSeparate.call(gl, a, b, c, d);
  };
  gl.blendFunc = (source, dest) => blendFunc(source, dest, source, dest);
  gl.blendFuncSeparate = blendFunc;
  const blendEquation = (rgb: number, alpha: number) => {
    stats.asked++;
    const s = stateSlot(BLEND_EQUATION);
    if (BLEND_EQUATIONS.has(rgb) && BLEND_EQUATIONS.has(alpha)) return set(s, rgb, alpha, 0, 0);
    unsure(s);
    real.blendEquationSeparate.call(gl, rgb, alpha);
  };
  gl.blendEquation = (mode) => blendEquation(mode, mode);
  gl.blendEquationSeparate = blendEquation;
  const cap = (id: number, on: number) => {
    let s = caps.get(id);
    if (!s) caps.set(id, (s = makeSlot(ENABLE, id)));
    set(s, on, 0, 0, 0);
  };
  gl.enable = (id) => {
    stats.asked++;
    if (CAPS.has(id)) return cap(id, 1);
    settle();
    real.enable.call(gl, id);
  };
  gl.disable = (id) => {
    stats.asked++;
    if (CAPS.has(id)) return cap(id, 0);
    settle();
    real.disable.call(gl, id);
  };
  gl.pixelStorei = (name, value) => {
    stats.asked++;
    if (pixelStore.get(name) === value) return;
    pixelStore.set(name, value);
    stats.sent++;
    real.pixelStorei.call(gl, name, value);
  };

  // ── Programs and uniforms ─────────────────────────────────────────────
  const notedProgram = (p: Noted<KnownProgram> | null) => {
    const known = p?.lean;
    return known && known.epoch === epoch && !known.deleted ? known : undefined;
  };
  gl.createProgram = () => {
    stats.asked++;
    stats.sent++;
    const made: (WebGLProgram & Noted<KnownProgram>) | null = real.createProgram.call(gl);
    if (made) made.lean = { epoch, deleted: false, usable: false, links: 0, names: new Map() };
    return made;
  };
  gl.linkProgram = (p) => {
    stats.asked++;
    settle();
    const known = notedProgram(p);
    if (known) {
      known.usable = false;
      known.links++;
      known.names.clear();
    }
    real.linkProgram.call(gl, p);
  };
  gl.deleteProgram = (p) => {
    stats.asked++;
    settle();
    const known = notedProgram(p);
    if (known) known.deleted = true;
    real.deleteProgram.call(gl, p);
  };
  gl.useProgram = (p) => {
    stats.asked++;
    if (p === program) return;
    const known = notedProgram(p);
    if (!feedback && (!p || known?.usable)) {
      program = p;
      return;
    }
    settle();
    real.useProgram.call(gl, p);
    program = programReal = real.getParameter.call(gl, CURRENT_PROGRAM);
    if (known) known.usable = program === p;
  };
  gl.getUniformLocation = (p, name) => {
    stats.asked++;
    settle();
    const at: (WebGLUniformLocation & Noted<KnownLocation>) | null = real.getUniformLocation.call(gl, p, name);
    const known = notedProgram(p);
    if (!at || !known) return at;
    // Two locations can be one uniform (u and u[0]); those are never assumed.
    const base = name.split('[')[0] ?? name;
    let of = known.names.get(base);
    if (!of) known.names.set(base, (of = { count: 0 }));
    of.count++;
    at.lean = { epoch, program: known, links: known.links, of, kind: -1, a: 0, b: 0, c: 0, d: 0 };
    return at;
  };
  /** The uniform at `at` is one the current program has. */
  const notedLocation = (at: Noted<KnownLocation>) => {
    const known = at.lean;
    if (!known || known.epoch !== epoch || known.links !== known.program.links) return undefined;
    const current: Noted<KnownProgram> | null = program;
    return current?.lean === known.program ? known : undefined;
  };
  const scalar = (kind: number, at: WebGLUniformLocation | null, a: number, b: number, c: number, d: number) => {
    stats.asked++;
    if (!at) return;
    const known = notedLocation(at);
    if (!known) {
      settle();
      sendScalar(kind, at, a, b, c, d);
      return;
    }
    if (known.of.count === 1) {
      if (known.kind === kind && known.a === a && known.b === b && known.c === c && known.d === d) return;
      known.kind = kind;
      known.a = a;
      known.b = b;
      known.c = c;
      known.d = d;
    }
    useProgram();
    op(SCALAR);
    locations[locationCount++] = at;
    nums[numCount++] = kind;
    nums[numCount++] = a;
    nums[numCount++] = b;
    nums[numCount++] = c;
    nums[numCount++] = d;
  };
  const vector = (
    kind: number,
    at: WebGLUniformLocation | null,
    list: Float32List | Int32List | Uint32List,
    from: number | undefined,
    many: number | undefined,
  ) => {
    stats.asked++;
    if (!at) return;
    const known = notedLocation(at);
    if (known) known.kind = -1;
    const start = from ?? 0;
    const length = many || list.length - start;
    const each = (kind & 3) + 1;
    // Anything odd, or too long to keep: as asked.
    if (!known || start < 0 || length <= 0 || length % each || start + length > list.length || length > VECTOR_WORDS) {
      settle();
      const copy = Array.from(list.slice(start, start + Math.max(0, length)));
      if (kind < 4) sendVectorList(kind, at, copy);
      else sendIntList(kind, at, copy);
      return;
    }
    if (vectorAt + length > VECTOR_WORDS) submit();
    useProgram();
    const into = kind < 4 ? vectors : kind < 8 ? vectorInts : vectorUints;
    for (let i = 0; i < length; i++) into[vectorAt + i] = list[start + i] ?? 0;
    op(VECTOR);
    locations[locationCount++] = at;
    nums[numCount++] = kind;
    nums[numCount++] = vectorAt;
    nums[numCount++] = length;
    vectorAt += length;
  };
  const sendVectorList = (kind: number, at: WebGLUniformLocation, list: number[]) => {
    if (kind === 0) real.uniform1fv.call(gl, at, list);
    else if (kind === 1) real.uniform2fv.call(gl, at, list);
    else if (kind === 2) real.uniform3fv.call(gl, at, list);
    else real.uniform4fv.call(gl, at, list);
  };
  const sendIntList = (kind: number, at: WebGLUniformLocation, list: number[]) => {
    if (kind === 4) real.uniform1iv.call(gl, at, list);
    else if (kind === 5) real.uniform2iv.call(gl, at, list);
    else if (kind === 6) real.uniform3iv.call(gl, at, list);
    else if (kind === 7) real.uniform4iv.call(gl, at, list);
    else if (kind === 8) real.uniform1uiv.call(gl, at, list);
    else if (kind === 9) real.uniform2uiv.call(gl, at, list);
    else if (kind === 10) real.uniform3uiv.call(gl, at, list);
    else real.uniform4uiv.call(gl, at, list);
  };
  gl.uniform1f = (at, a) => scalar(0, at, a, 0, 0, 0);
  gl.uniform2f = (at, a, b) => scalar(1, at, a, b, 0, 0);
  gl.uniform3f = (at, a, b, c) => scalar(2, at, a, b, c, 0);
  gl.uniform4f = (at, a, b, c, d) => scalar(3, at, a, b, c, d);
  gl.uniform1i = (at, a) => scalar(4, at, a, 0, 0, 0);
  gl.uniform2i = (at, a, b) => scalar(5, at, a, b, 0, 0);
  gl.uniform3i = (at, a, b, c) => scalar(6, at, a, b, c, 0);
  gl.uniform4i = (at, a, b, c, d) => scalar(7, at, a, b, c, d);
  gl.uniform1ui = (at, a) => scalar(8, at, a, 0, 0, 0);
  gl.uniform2ui = (at, a, b) => scalar(9, at, a, b, 0, 0);
  gl.uniform3ui = (at, a, b, c) => scalar(10, at, a, b, c, 0);
  gl.uniform4ui = (at, a, b, c, d) => scalar(11, at, a, b, c, d);
  gl.uniform1fv = (at: WebGLUniformLocation | null, v: Float32List, from?: number, many?: number) =>
    vector(0, at, v, from, many);
  gl.uniform2fv = (at: WebGLUniformLocation | null, v: Float32List, from?: number, many?: number) =>
    vector(1, at, v, from, many);
  gl.uniform3fv = (at: WebGLUniformLocation | null, v: Float32List, from?: number, many?: number) =>
    vector(2, at, v, from, many);
  gl.uniform4fv = (at: WebGLUniformLocation | null, v: Float32List, from?: number, many?: number) =>
    vector(3, at, v, from, many);
  gl.uniform1iv = (at: WebGLUniformLocation | null, v: Int32List, from?: number, many?: number) =>
    vector(4, at, v, from, many);
  gl.uniform2iv = (at: WebGLUniformLocation | null, v: Int32List, from?: number, many?: number) =>
    vector(5, at, v, from, many);
  gl.uniform3iv = (at: WebGLUniformLocation | null, v: Int32List, from?: number, many?: number) =>
    vector(6, at, v, from, many);
  gl.uniform4iv = (at: WebGLUniformLocation | null, v: Int32List, from?: number, many?: number) =>
    vector(7, at, v, from, many);
  gl.uniform1uiv = (at: WebGLUniformLocation | null, v: Uint32List, from?: number, many?: number) =>
    vector(8, at, v, from, many);
  gl.uniform2uiv = (at: WebGLUniformLocation | null, v: Uint32List, from?: number, many?: number) =>
    vector(9, at, v, from, many);
  gl.uniform3uiv = (at: WebGLUniformLocation | null, v: Uint32List, from?: number, many?: number) =>
    vector(10, at, v, from, many);
  gl.uniform4uiv = (at: WebGLUniformLocation | null, v: Uint32List, from?: number, many?: number) =>
    vector(11, at, v, from, many);

  // ── Textures ──────────────────────────────────────────────────────────
  const maxUnits: number = real.getParameter.call(gl, 0x8b4d) ?? 32;
  const notedTexture = (t: Noted<KnownTexture> | null) => {
    const known = t?.lean;
    return known && known.epoch === epoch && !known.deleted ? known : undefined;
  };
  gl.createTexture = () => {
    stats.asked++;
    stats.sent++;
    const made: (WebGLTexture & Noted<KnownTexture>) | null = real.createTexture.call(gl);
    if (made) made.lean = { epoch, deleted: false, target: 0, mag: 0, min: 0, wrapS: 0, wrapT: 0 };
    return made;
  };
  gl.activeTexture = (id) => {
    stats.asked++;
    const index = id - TEXTURE0;
    if (index >= 0 && index < maxUnits) {
      unit = index;
      return;
    }
    settle();
    real.activeTexture.call(gl, id);
  };
  gl.bindTexture = (target, texture) => {
    stats.asked++;
    const known = notedTexture(texture);
    if (target === TEXTURE_2D && (!texture || (known && (!known.target || known.target === TEXTURE_2D)))) {
      if (known) known.target = TEXTURE_2D;
      unitAt(unit).want = texture;
      unitsDirty = true;
      return;
    }
    settle();
    real.bindTexture.call(gl, target, texture);
    if (target === TEXTURE_2D) {
      const u = unitAt(unit);
      u.want = u.real = real.getParameter.call(gl, TEXTURE_BINDING_2D);
    } else if (known && !known.target) known.target = target;
  };
  gl.deleteTexture = (texture) => {
    stats.asked++;
    settle();
    const known = notedTexture(texture);
    if (known) known.deleted = true;
    if (texture) {
      for (const u of units) {
        if (!u) continue;
        if (u.want === texture) u.want = null;
        if (u.real === texture) u.real = null;
      }
    }
    real.deleteTexture.call(gl, texture);
  };
  gl.texParameteri = (target, name, value) => {
    stats.asked++;
    if (target === TEXTURE_2D) {
      const texture: Noted<KnownTexture> | null = units[unit]?.want ?? null;
      if (!texture) return; // the core does this before its first texture; the browser would only warn
      const known = notedTexture(texture);
      if (known) {
        const wrap = value === 0x2901 || value === 0x812f || value === 0x8370;
        const filter = value === 0x2600 || value === 0x2601;
        const mipmap = value >= 0x2700 && value <= 0x2703;
        if (name === TEXTURE_WRAP_S && wrap) {
          if (known.wrapS === value) return;
          known.wrapS = value;
        } else if (name === TEXTURE_WRAP_T && wrap) {
          if (known.wrapT === value) return;
          known.wrapT = value;
        } else if (name === TEXTURE_MAG_FILTER && filter) {
          if (known.mag === value) return;
          known.mag = value;
        } else if (name === TEXTURE_MIN_FILTER && (filter || mipmap)) {
          if (known.min === value) return;
          known.min = value;
        }
      }
      const u = unitAt(unit);
      activate(unit);
      if (u.real !== u.want) {
        u.real = u.want;
        op(BIND_TEXTURE);
        textures[textureCount++] = u.want;
      }
      op(TEXTURE_PARAMETER);
      nums[numCount++] = name;
      nums[numCount++] = value;
      return;
    }
    settle();
    real.texParameteri.call(gl, target, name, value);
  };
  gl.texParameterf = (target, name, value) => {
    stats.asked++;
    const known = target === TEXTURE_2D ? notedTexture(units[unit]?.want ?? null) : undefined;
    if (known) known.wrapS = known.wrapT = known.mag = known.min = 0;
    settle();
    real.texParameterf.call(gl, target, name, value);
  };

  // ── Framebuffers ──────────────────────────────────────────────────────
  gl.createFramebuffer = () => {
    stats.asked++;
    stats.sent++;
    const made: (WebGLFramebuffer & Noted<Known>) | null = real.createFramebuffer.call(gl);
    if (made) made.lean = { epoch, deleted: false };
    return made;
  };
  gl.bindFramebuffer = (target, framebuffer) => {
    stats.asked++;
    const noted: Noted<Known> | null = framebuffer;
    const known = noted?.lean;
    const draw = target === FRAMEBUFFER || target === DRAW_FRAMEBUFFER;
    const read = target === FRAMEBUFFER || target === READ_FRAMEBUFFER;
    if ((draw || read) && (!framebuffer || (known && known.epoch === epoch && !known.deleted))) {
      if ((!draw || drawFb === framebuffer) && (!read || readFb === framebuffer)) return;
      if (draw) drawFb = framebuffer;
      if (read) readFb = framebuffer;
      op(BIND_FRAMEBUFFER);
      nums[numCount++] = target;
      framebuffers[framebufferCount++] = framebuffer;
      return;
    }
    settle();
    real.bindFramebuffer.call(gl, target, framebuffer);
    drawFb = real.getParameter.call(gl, DRAW_FRAMEBUFFER_BINDING);
    readFb = real.getParameter.call(gl, READ_FRAMEBUFFER_BINDING);
  };
  gl.deleteFramebuffer = (framebuffer) => {
    stats.asked++;
    settle();
    const noted: Noted<Known> | null = framebuffer;
    if (noted?.lean) noted.lean.deleted = true;
    if (framebuffer && drawFb === framebuffer) drawFb = null;
    if (framebuffer && readFb === framebuffer) readFb = null;
    real.deleteFramebuffer.call(gl, framebuffer);
  };
  gl.clear = (mask) => {
    stats.asked++;
    sync();
    op(CLEAR);
    nums[numCount++] = mask;
    if (!drawFb) submit();
  };
  // Pixels asked for into memory (diagnostics, screenshots) are always read.
  // Into a buffer, nothing reads them: this core's glMapBufferRange refuses to,
  // and the page never does. The copy would only make the GPU stop and start.
  const readInto: (
    this: WebGL2RenderingContext,
    x: number,
    y: number,
    w: number,
    h: number,
    format: number,
    type: number,
    to: ArrayBufferView<ArrayBufferLike> | null,
  ) => void = real.readPixels;
  const readAt: (
    this: WebGL2RenderingContext,
    x: number,
    y: number,
    w: number,
    h: number,
    format: number,
    type: number,
    to: number,
  ) => void = real.readPixels;
  gl.readPixels = (
    x: number,
    y: number,
    w: number,
    h: number,
    format: number,
    type: number,
    to: ArrayBufferView<ArrayBufferLike> | number | null,
    at?: number,
  ) => {
    stats.asked++;
    if (pack && typeof to === 'number' && !readsBuffers) return;
    settle();
    if (typeof to === 'number') readAt.call(gl, x, y, w, h, format, type, to);
    else if (at !== undefined && to) real.readPixels.call(gl, x, y, w, h, format, type, to, at);
    else readInto.call(gl, x, y, w, h, format, type, to);
  };
  const getBufferSubData = gl.getBufferSubData;
  gl.getBufferSubData = (target, from, into, at?: number, many?: number) => {
    readsBuffers = true;
    getBufferSubData.call(gl, target, from, into, at, many);
  };
  const copyBufferSubData = gl.copyBufferSubData;
  gl.copyBufferSubData = (source, target, from, to, size) => {
    readsBuffers = true;
    copyBufferSubData.call(gl, source, target, from, to, size);
  };

  // ── Buffers and attributes ────────────────────────────────────────────
  const notedBuffer = (b: Noted<KnownBuffer> | null) => {
    const known = b?.lean;
    return known && known.epoch === epoch && !known.deleted ? known : undefined;
  };
  gl.createBuffer = () => {
    stats.asked++;
    stats.sent++;
    const made: (WebGLBuffer & Noted<KnownBuffer>) | null = real.createBuffer.call(gl);
    if (made) made.lean = { epoch, deleted: false, element: false, data: false };
    return made;
  };
  gl.bindBuffer = (target, buffer) => {
    stats.asked++;
    const known = notedBuffer(buffer);
    if (target === ARRAY_BUFFER && (!buffer || (known && !known.element))) {
      if (known) known.data = true;
      array = buffer;
      return;
    }
    if (target === ELEMENT_ARRAY_BUFFER && (!buffer || (known && !known.data))) {
      // Nothing queued uses it.
      if (known) known.element = true;
      stats.sent++;
      real.bindBuffer.call(gl, target, buffer);
      return;
    }
    settle();
    real.bindBuffer.call(gl, target, buffer);
    if (known && !known.element) known.data = true;
    if (target === ARRAY_BUFFER) array = arrayReal = real.getParameter.call(gl, ARRAY_BUFFER_BINDING);
    if (target === PIXEL_PACK_BUFFER) pack = real.getParameter.call(gl, PIXEL_PACK_BUFFER_BINDING);
  };
  gl.deleteBuffer = (buffer) => {
    stats.asked++;
    settle();
    const known = notedBuffer(buffer);
    if (known) known.deleted = true;
    if (buffer) {
      if (array === buffer) array = null;
      if (arrayReal === buffer) arrayReal = null;
      if (pack === buffer) pack = null;
      for (const a of attrs) if (a?.buffer === buffer) a.known = false;
    }
    real.deleteBuffer.call(gl, buffer);
  };
  const bufferSubData: (
    this: WebGL2RenderingContext,
    target: number,
    offset: number,
    view: AllowSharedBufferSource,
    from?: number,
    many?: number,
  ) => void = gl.bufferSubData;
  gl.bufferSubData = (target: number, offset: number, view: AllowSharedBufferSource, from?: number, many?: number) => {
    if (target === ARRAY_BUFFER && offset === 0 && from === undefined && !vao && view instanceof Uint8Array) {
      // Emscripten's own upload buffers have no GL name; the game's do.
      const noted: Noted<KnownBuffer> | null = array;
      if (noted && noted.name === undefined && notedBuffer(noted)) {
        stats.asked++;
        uploadedTo = array;
        uploaded = view;
        return;
      }
    }
    if (from === undefined) bufferSubData.call(gl, target, offset, view);
    else bufferSubData.call(gl, target, offset, view, from, many);
  };
  gl.vertexAttribPointer = (index, size, type, norm, stride, offset) => {
    stats.asked++;
    if (uploadedTo && uploadedTo === array && offset === 0) {
      const c = (clients[index] ??= { buffer: null, view: NOTHING, size: 0, type: 0, norm: false, stride: 0 });
      c.buffer = uploadedTo;
      c.view = uploaded;
      c.size = size;
      c.type = type;
      c.norm = !!norm;
      c.stride = stride;
      clientMask |= 1 << index;
      uploadedTo = null;
      uploaded = NOTHING;
      return;
    }
    clientMask &= ~(1 << index);
    if (vao) {
      settle();
      real.vertexAttribPointer.call(gl, index, size, type, norm, stride, offset);
      return;
    }
    bindArray(array);
    point(index, array, size, type, !!norm, stride, offset);
  };
  gl.vertexAttribIPointer = (index, size, type, stride, offset) => {
    stats.asked++;
    settle();
    clientMask &= ~(1 << index);
    attrAt(index).known = false;
    real.vertexAttribIPointer.call(gl, index, size, type, stride, offset);
  };
  gl.vertexAttribDivisor = (index, divisor) => {
    stats.asked++;
    settle();
    if (divisor) instanced |= 1 << index;
    else instanced &= ~(1 << index);
    real.vertexAttribDivisor.call(gl, index, divisor);
  };
  gl.enableVertexAttribArray = (index) => {
    stats.asked++;
    if (!vao && index >= 0 && index < 16) {
      enabled |= 1 << index;
      return;
    }
    settle();
    if (!vao) unusual = true;
    real.enableVertexAttribArray.call(gl, index);
  };
  gl.disableVertexAttribArray = (index) => {
    stats.asked++;
    if (!vao && index >= 0 && index < 16) {
      enabled &= ~(1 << index);
      return;
    }
    settle();
    real.disableVertexAttribArray.call(gl, index);
  };
  gl.bindVertexArray = (v) => {
    stats.asked++;
    settle();
    real.bindVertexArray.call(gl, v);
    vao = real.getParameter.call(gl, VERTEX_ARRAY_BINDING);
  };
  // While one is running, WebGL refuses to change programs.
  const beginTransformFeedback = gl.beginTransformFeedback;
  gl.beginTransformFeedback = (mode) => {
    feedback = true;
    beginTransformFeedback.call(gl, mode);
  };
  gl.deleteVertexArray = (v) => {
    stats.asked++;
    settle();
    real.deleteVertexArray.call(gl, v);
    vao = real.getParameter.call(gl, VERTEX_ARRAY_BINDING);
  };

  // ── Draws ─────────────────────────────────────────────────────────────
  gl.drawArrays = (mode, first, count) => {
    stats.asked++;
    stats.drawsAsked++;
    if (clientMask && count > 0 && append(mode, first, count)) return;
    sync();
    materialize();
    op(DRAW);
    nums[numCount++] = mode;
    nums[numCount++] = first;
    nums[numCount++] = count;
    drawOp = -1;
    if (!drawFb || vao) submit();
  };
  const drawing = () => {
    stats.asked++;
    stats.drawsAsked++;
    stats.draws++;
    sync();
    materialize();
    submit();
    stats.sent++;
  };
  gl.drawElements = (mode, count, type, offset) => {
    drawing();
    real.drawElements.call(gl, mode, count, type, offset);
  };
  gl.drawRangeElements = (mode, start, end, count, type, offset) => {
    drawing();
    real.drawRangeElements.call(gl, mode, start, end, count, type, offset);
  };
  gl.drawArraysInstanced = (mode, first, count, instances) => {
    drawing();
    real.drawArraysInstanced.call(gl, mode, first, count, instances);
  };
  gl.drawElementsInstanced = (mode, count, type, offset, instances) => {
    drawing();
    real.drawElementsInstanced.call(gl, mode, count, type, offset, instances);
  };

  const getParameter = gl.getParameter;
  gl.getParameter = (name: number) => {
    // Emscripten asks for this one as it makes each upload buffer.
    if (name === ARRAY_BUFFER_BINDING) return array;
    if (name === TEXTURE_BINDING_2D) return units[unit]?.want ?? null;
    return getParameter.call(gl, name);
  };
  return { stats, submit };
};
