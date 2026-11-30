import fabricShader from '../../tools/couch/art/fabrics.glsl';
import { COUCHES, LABELS_URL } from './couch-data.ts';
import { pageBrand } from './brand-pick.ts';
type Couch = (typeof COUCHES)[number];

// The page's pick, for scripts outside the bundles (clips.js reads it as KNCore.Brand.pageBrand).
export { pageBrand };

const vertexShader = `
precision highp float;
attribute vec3 aPosition,aNormal,aColor;attribute float aPart,aMat;attribute vec2 aUV;
uniform float uYaw,uTime,uSquash,uOffset;uniform vec2 uScale;uniform vec4 uPress;
varying vec3 vPos,vNormal,vColor;varying float vMat,vLight,vPart;varying vec2 vUV;
void main(){
 vec3 local=aPosition;float pulse=0.0;
 if(aPart>.5&&aPart<4.5){
  if(aPart<1.5)pulse=uPress.x;else if(aPart<2.5)pulse=uPress.y;else if(aPart<3.5)pulse=uPress.z;else pulse=uPress.w;
  if(aMat>3.5||aMat<0.0)local.y-=.092*pulse;else local.y=.60+(local.y-.60)*(1.0-.46*pulse);
 }
 if(aPart>4.5){
  float nearby=aPart<5.5?max(uPress.x,uPress.y):max(uPress.z,uPress.w);
  float lean=.10*sin(uTime*15.0)*nearby,px=aPart<5.5?-1.76:1.76;
  float dx=local.x-px,dy=local.y-1.135;
  local.x=px+dx*cos(lean)-dy*sin(lean);local.y=1.135+dx*sin(lean)+dy*cos(lean);
 }
 local.y*=uSquash;float c=cos(uYaw),s=sin(uYaw);
 vec3 p=vec3(local.x*c-local.z*s,local.y,local.x*s+local.z*c);
 vec3 n=vec3(aNormal.x*c-aNormal.z*s,aNormal.y,aNormal.x*s+aNormal.z*c);
 gl_Position=vec4(p.x*uScale.x,(p.y*.882333-p.z*.470626)*uScale.y+uOffset,-(p.y*.470626+p.z*.882333)/12.0,1.0);
 vPos=aPosition;vNormal=aNormal;vColor=min(aColor*(1.0+.11*pulse),vec3(1.0));
 vMat=aMat;vPart=aPart;vUV=aUV;vLight=.64+.36*max(0.0,dot(n,vec3(-.36,.83,.43)));
}`;

type Renderer = {
  draw: (now: number, presses: readonly number[], yaw: number, turning: boolean) => void;
  dispose: () => void;
};

function createRenderer(
  canvas: HTMLCanvasElement,
  couch: Couch,
  mesh: ArrayBuffer,
  labels: HTMLImageElement,
): Renderer {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false });
  if (!gl) throw new Error('WebGL unavailable');
  if (mesh.byteLength !== couch.vertices * 13 * 4) throw new Error('Couch asset version mismatch');
  const shaders: WebGLShader[] = [];
  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Shader unavailable');
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Couch shader failed');
    return shader;
  };
  const program = gl.createProgram();
  if (!program) throw new Error('Program unavailable');
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexShader));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fabricShader));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Couch program failed');
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh), gl.STATIC_DRAW);
  const attributes: readonly [string, number, number][] = [
    ['aPosition', 3, 0],
    ['aNormal', 3, 3],
    ['aColor', 3, 6],
    ['aPart', 1, 9],
    ['aMat', 1, 10],
    ['aUV', 2, 11],
  ];
  for (const [name, size, offset] of attributes) {
    const location = gl.getAttribLocation(program, name);
    if (location < 0) continue;
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 52, offset * 4);
  }
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const u = {
    yaw: uniform('uYaw'),
    time: uniform('uTime'),
    squash: uniform('uSquash'),
    offset: uniform('uOffset'),
    scale: uniform('uScale'),
    presses: uniform('uPress'),
    pattern: uniform('uPattern'),
    wear: uniform('uWear'),
    arms: uniform('uArms'),
    seed: uniform('uSeed'),
    seats: uniform('uSeatPatterns'),
    labels: uniform('uLabels'),
  };
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, labels);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(u.labels, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);
  return {
    draw(now, presses, yaw, turning) {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const pixelsWide = Math.round(width * ratio);
      const pixelsHigh = Math.round(height * ratio);
      if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
        canvas.width = pixelsWide;
        canvas.height = pixelsHigh;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // Full-turn bounds include tall props on the far arm of every couch.
      const scale = Math.min(width / 5.2, height / (turning ? 3.85 : 3.25));
      gl.uniform1f(u.yaw, yaw);
      gl.uniform1f(u.time, now / 1000);
      gl.uniform1f(u.squash, 1);
      gl.uniform1f(u.offset, 1 - (2 * (height * 0.5 + (turning ? 0.76 : 0.62) * scale)) / height);
      gl.uniform2f(u.scale, (scale * 2) / width, (scale * 2) / height);
      gl.uniform4fv(u.presses, new Float32Array(presses));
      gl.uniform1f(u.pattern, couch.pattern);
      gl.uniform1f(u.wear, couch.wear);
      gl.uniform1f(u.arms, couch.arms);
      gl.uniform1f(u.seed, couch.id);
      gl.uniform4fv(u.seats, new Float32Array(couch.seatPatterns));
      gl.depthMask(true);
      gl.drawArrays(gl.TRIANGLES, 0, couch.opaque);
      if (couch.vertices > couch.opaque) {
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, couch.opaque, couch.vertices - couch.opaque);
        gl.depthMask(true);
      }
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      for (const shader of shaders) gl.deleteShader(shader);
    },
  };
}

export type CouchMark = {
  ready: Promise<void>;
  setPlayers: (count: number) => void;
  setRotating: (rotating: boolean) => void;
  destroy: () => void;
};

export function mountCouchMark(
  container: HTMLElement,
  assetRoot: '/gate/couch' | '/static/couch' = '/gate/couch',
): CouchMark {
  const canvas = container.querySelector<HTMLCanvasElement>('canvas');
  const poster = container.querySelector<HTMLImageElement>('img');
  if (!canvas || !poster) throw new Error('Couch mark needs a poster and canvas');
  const id = pageBrand().couchId;
  const couch = COUCHES.find((item) => item.id === id) ?? COUCHES[0];
  container.dataset.couchId = String(couch.id);
  container.dataset.renderer = 'poster';
  const assetUrl = (url: string) => url.replace('/gate/couch/', `${assetRoot}/`);
  const fallback = `${assetRoot}-fallback.webp`;
  poster.src = assetUrl(couch.poster);
  poster.addEventListener(
    'error',
    () => {
      if (poster.getAttribute('src') !== fallback) poster.src = fallback;
    },
    { once: true },
  );
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const abort = new AbortController();
  const starts = [-Infinity, -Infinity, -Infinity, -Infinity];
  let renderer: Renderer | null = null;
  let frame: number | null = null;
  let disposed = false;
  let initializing = false;
  let players = 0;
  let rotating = false;
  let rotationStart = 0;
  const yaw = (now: number) => -0.55 + (rotating ? ((now - rotationStart) / 7000) * Math.PI * 2 : 0);
  const stop = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  const showPoster = () => {
    stop();
    canvas.hidden = true;
    poster.hidden = false;
    container.dataset.renderer = 'poster';
  };
  const presses = (now: number) =>
    starts.map((start) => {
      const age = (now - start) / 850;
      return age <= 0 || age >= 1 ? 0 : Math.sin(age * Math.PI) ** 2;
    });
  const requestFrame = () => {
    if (
      frame !== null ||
      disposed ||
      reduce.matches ||
      document.hidden ||
      !renderer ||
      !container.getClientRects().length
    )
      return;
    frame = requestAnimationFrame(tick);
  };
  const tick = (now: number) => {
    frame = null;
    if (disposed || reduce.matches || document.hidden || !renderer || !container.getClientRects().length) return;
    renderer.draw(now, presses(now), yaw(now), rotating);
    if (rotating || starts.some((start) => now < start + 850)) requestFrame();
  };
  const introduce = () => {
    const now = performance.now();
    for (let i = 0; i < 4; i++) starts[i] = now + i * 180;
    requestFrame();
  };
  const initialize = async () => {
    if (disposed || reduce.matches || initializing) return;
    if (renderer) {
      poster.hidden = true;
      canvas.hidden = false;
      container.dataset.renderer = 'webgl';
      renderer.draw(performance.now(), [0, 0, 0, 0], yaw(performance.now()), rotating);
      introduce();
      return;
    }
    initializing = true;
    try {
      const image = new Image();
      image.src = assetUrl(LABELS_URL);
      const [response] = await Promise.all([
        fetch(assetUrl(couch.mesh), { signal: abort.signal, cache: 'force-cache' }),
        image.decode(),
      ]);
      if (!response.ok) throw new Error('Couch mesh unavailable');
      const mesh = await response.arrayBuffer();
      if (disposed || reduce.matches) return;
      canvas.hidden = false;
      renderer = createRenderer(canvas, couch, mesh, image);
      renderer.draw(performance.now(), [0, 0, 0, 0], yaw(performance.now()), rotating);
      poster.hidden = true;
      container.dataset.renderer = 'webgl';
      introduce();
    } catch {
      showPoster();
    } finally {
      initializing = false;
    }
  };
  const resize = new ResizeObserver(() => {
    if (renderer && !reduce.matches && !disposed && !document.hidden) {
      const now = performance.now();
      renderer.draw(now, presses(now), yaw(now), rotating);
      if (rotating) requestFrame();
    }
  });
  resize.observe(container);
  reduce.addEventListener(
    'change',
    () => {
      if (reduce.matches) showPoster();
      else void initialize();
    },
    { signal: abort.signal },
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) stop();
      else requestFrame();
    },
    { signal: abort.signal },
  );
  canvas.addEventListener(
    'webglcontextlost',
    (event) => {
      event.preventDefault();
      showPoster();
      renderer = null;
    },
    { signal: abort.signal },
  );
  const destroy = () => {
    disposed = true;
    stop();
    abort.abort();
    resize.disconnect();
    renderer?.dispose();
    renderer = null;
    showPoster();
  };
  window.addEventListener('pagehide', destroy, { once: true, signal: abort.signal });
  return {
    ready: initialize(),
    setPlayers(count) {
      const next = Number.isFinite(count) ? Math.max(0, Math.min(4, Math.floor(count))) : players;
      if (next > players && !reduce.matches) {
        const now = performance.now();
        for (let i = players; i < next; i++) starts[i] = now + (i - players) * 130;
        requestFrame();
      }
      players = next;
    },
    setRotating(next) {
      if (rotating === next) return;
      rotating = next;
      if (next) rotationStart = performance.now();
      container.dataset.motion = next && !reduce.matches ? 'rotating' : 'rest';
      stop();
      requestFrame();
    },
    destroy,
  };
}
