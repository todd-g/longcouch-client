import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build, transform } from 'esbuild';
import { prepareSite } from './prepare-site.mjs';
import { discoverArchives, discoverLiveBuilds, retentionOptions } from './game-build-retention.mjs';

const app = fileURLToPath(new URL('..', import.meta.url));
const web = join(app, '../web');
const output = join(app, 'public');
const staticDir = join(output, 'static');
try {
  process.loadEnvFile(join(app, '.env.local'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const convexUrl = new URL(process.env.NEXT_PUBLIC_CONVEX_URL);
if (!['https:', 'http:'].includes(convexUrl.protocol)) throw Error('Invalid Convex URL');
const { offline, remote, keepCount, maxCount, keepHours, archiveDays } = retentionOptions(process.env);
await prepareSite(app, web, output);
const PROTOCOL_VERSION = 1;

// ── Shared static files (front pages, and tabs from before builds had their own path) ──
await mkdir(join(output, 'api'), { recursive: true });
await cp(join(web, 'static'), staticDir, {
  recursive: true,
  dereference: true,
  filter: (source) => !/(?:^|[/\\])roms?(?:[/\\]|$)|\.(?:z64|n64|v64|zip)$/i.test(source),
});
await build({
  entryPoints: [join(app, 'client/classic-adapter.ts')],
  outfile: join(staticDir, 'convex-classic.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
});
const corePath = 'ejs/cores/mupen64plus_next-wasm.data';
const core = await readFile(join(staticDir, corePath));
const hash = createHash('sha256').update(core).digest('hex').slice(0, 16);
const worker = createHash('sha256').update(core);
for (const extension of ['js', 'wasm']) {
  worker.update(await readFile(join(staticDir, 'ejs/cores/mupen64plus_next_libretro.' + extension)));
}
const workerHash = worker.digest('hex').slice(0, 16);
const coreFile = 'mupen64plus_next-' + hash + '.data';
await writeFile(join(staticDir, 'ejs/cores', coreFile), core);
// Older releases could cache a CDN fallback under the bundled core's version.
// Change only the emulator binary cache key, leaving cartridge saves intact.
const reports = join(staticDir, 'ejs/cores/reports');
const cacheVersion = createHash('sha256').update('bundled-n64-core:').update(core).digest('hex');
const report = JSON.stringify({ buildStart: parseInt(cacheVersion.slice(0, 13), 16) });
for (const name of ['mupen64plus_next.json', 'parallel_n64.json']) await writeFile(join(reports, name), report);
// KN_STATE_FORMAT: which save-state layout the bundled core writes. Every solo
// spot records it, and a spot loads only into a core with the same number
// (docs/solo-spots-spec.md). Bump it by hand when a patch under build/patches
// changes what savestates.c reads or writes, or when build/build.sh moves
// MUPEN_SHA. A new core hash alone doesn't need a bump. It belongs next to
// the patches in build.sh; it lives here until the next core rebuild.
const KN_STATE_FORMAT = 1;
const coreInfo = (prefix, file = coreFile) =>
  JSON.stringify({
    url: prefix + '/static/ejs/cores/' + file,
    hash,
    size: core.length,
    available: true,
    workerHash,
    stateFormat: KN_STATE_FORMAT,
  });
await writeFile(join(output, 'api/core-info.json'), coreInfo(''));
const roms = JSON.parse(await readFile(join(app, '../server/config/known_roms.json'), 'utf8'));
const romHashes = JSON.stringify(Object.fromEntries(roms.map(({ sha256, ...details }) => [sha256, details])));
await writeFile(join(output, 'api/rom-hashes.json'), romHashes);
const html = await readFile(join(web, 'play.html'), 'utf8');
const script = '<script src="/static/socket.io.min.js"></script>';
if (!html.includes(script)) throw Error('Cannot locate the signaling client in play.html');

// ── The game build: every file the play page loads, under /g/<build>/ ──
//
// A room's pages all load one build (the host's, or the running match's), so a
// deploy never splits a room. Each deployment carries its own build plus the
// recent ones still in rooms, and the build id is the hash of the whole tree:
// one id is always the same files.
const builds = join(output, 'g');
// Exclude assets that /play never loads (front/admin/dojo/demo/lab pages) and
// large shared immutable assets (ejs/, couch/, wordmarks/, fonts/) that stay
// under /static/ so browser caches survive JS-only deploys and each /g/<build>/
// stays ~2 MB (~600 KB .tgz) instead of ~18 MB.
const GAME_EXCLUDE = new RegExp(
  [
    '^(?:admin|email|og|shots|ejs|couch|wordmarks|fonts)(?:/|$)',
    '^dist/(?:dojo(?:-dkr|-game|-live)?|lab|results|snap-print|stories|trim)\\.js$',
    '^(?:account|admin|checkout|clip-kit|crew-door|demo|fake-peer|hover-lab|join|lagviz|landing|lc-account|lc-checkout|lc-enter|lc-shell|lc-stats|longcouch-brand\\.min|pad-test|rollback-timeline|rom-library|rooms|s|sessions|socket\\.io\\.min|ssb64-menu-autopilot|start)\\.js$',
    '^(?:admin|doc|dojo|dojo-live|lab|landing|lc-app|pad-test|stories)\\.css$',
    '^(?:changelog\\.json|hover-lab\\.html|VENDORED\\.md)$',
  ].join('|'),
);
const TEXT = /\.(?:js|mjs|css|html|json|svg)$/;
const staging = join(builds, '.staging-' + process.pid);
await rm(staging, { recursive: true, force: true });
await cp(staticDir, join(staging, 'static'), {
  recursive: true,
  filter: (source) => {
    const path = relative(staticDir, source).split(sep).join('/');
    return !path || !GAME_EXCLUDE.test(path);
  },
});

// Bundle and minify /play's blocking CSS and classic <script> tags into 3
// immutable build-scoped files (play.min.css, play-head.min.js, play-app.min.js)
// while keeping web/play.html unbundled for local inspection and privacy tests.
const STATIC_LINK_RE = /[ \t]*<link\s+rel="stylesheet"\s+href="\/static\/([^"]+)"\s*\/>\r?\n?/g;
const STATIC_SCRIPT_RE = /[ \t]*<script\s+src="\/static\/([^"]+)"><\/script>\r?\n?/g;
const cssFiles = [];
const headScripts = [];
const appScripts = [];
const bundledSources = new Set();
const KEEP_UNBUNDLED = new Set(['guides.css']);

let playHtml = html;
const headEnd = playHtml.indexOf('</head>');
const gameMarker = playHtml.indexOf('<div id="game"></div>');
const socketIdx = playHtml.indexOf(script);
if (headEnd === -1 || gameMarker === -1 || socketIdx === -1) {
  throw Error('Unexpected play.html structure while bundling assets');
}

const headHtml = playHtml.slice(0, headEnd);
const headHtmlBundled = headHtml.replace(STATIC_LINK_RE, (_, rel) => {
  cssFiles.push(rel);
  bundledSources.add(rel);
  return cssFiles.length === 1 ? '    <link rel="stylesheet" href="/static/play.min.css" />\n' : '';
});

const preGameHtml = playHtml.slice(headEnd, gameMarker);
const preGameBundled = preGameHtml.replace(STATIC_SCRIPT_RE, (_, rel) => {
  headScripts.push(rel);
  bundledSources.add(rel);
  return headScripts.length === 1 ? '    <script src="/static/play-head.min.js"></script>\n' : '';
});

const midHtml = playHtml.slice(gameMarker, socketIdx);
const postSocketHtml = playHtml.slice(socketIdx + script.length);
const statsTag = '<script src="/lc-stats.js"></script>';
const hasStatsTag = postSocketHtml.includes(statsTag);
const postSocketBundled = postSocketHtml
  .replace(/[ \t]*<script\s+src="\/lc-stats\.js"><\/script>\r?\n?/, '')
  .replace(STATIC_SCRIPT_RE, (_, rel) => {
    appScripts.push(rel);
    bundledSources.add(rel);
    return appScripts.length === 1 ? '    <script src="/static/play-app.min.js"></script>\n' : '';
  });

const readConcat = async (paths, sepStr) =>
  (await Promise.all(paths.map((rel) => readFile(join(staticDir, rel), 'utf8')))).join(sepStr);

const [cssBundle, headBundle, appBundle] = await Promise.all([
  transform(await readConcat(cssFiles, '\n'), { loader: 'css', minify: true }),
  transform(await readConcat(headScripts, '\n;\n'), { loader: 'js', minify: true, target: 'es2022' }),
  transform(await readConcat(appScripts, '\n;\n'), { loader: 'js', minify: true, target: 'es2022' }),
]);

await Promise.all([
  writeFile(join(staging, 'static/play.min.css'), cssBundle.code),
  writeFile(join(staging, 'static/play-head.min.js'), headBundle.code),
  writeFile(join(staging, 'static/play-app.min.js'), appBundle.code),
  ...Array.from(bundledSources).flatMap((rel) =>
    KEEP_UNBUNDLED.has(rel) ? [] : [rm(join(staging, 'static', rel), { force: true })],
  ),
]);

const playHtmlTemplate =
  headHtmlBundled +
  preGameBundled +
  midHtml +
  '__KN_CONFIG_SLOT__' +
  (hasStatsTag ? '\n    ' + statsTag : '') +
  postSocketBundled;

async function files(root, base = root) {
  const entries = await readdir(root, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((entry) =>
        entry.isDirectory()
          ? files(join(root, entry.name), base)
          : [relative(base, join(root, entry.name)).split(sep).join('/')],
      ),
  );
  return nested.flat();
}

const gameFiles = await files(staging);

// Every /static/ file the build's pages and workers name must ship in it (or be
// one of the shared trees). A worker's importScripts of a file GAME_EXCLUDE
// dropped 404s only when it runs: clips broke that way (couch-brand.js).
{
  const shipped = new Set(gameFiles);
  const missing = new Map();
  for (const path of [...gameFiles.filter((path) => TEXT.test(path)), 'play.html']) {
    const text = path === 'play.html' ? playHtmlTemplate : await readFile(join(staging, path), 'utf8');
    for (const [, ref] of text.matchAll(
      /['"`(]\/static\/([\w./-]+?\.(?:js|mjs|css|json|wasm|data|svg|webp|png|woff2))['"`)?#]/g,
    )) {
      if (/^(?:ejs|couch|wordmarks|fonts)\//.test(ref) || shipped.has('static/' + ref)) continue;
      missing.set(ref, [...(missing.get(ref) || []), path]);
    }
  }
  if (missing.size)
    throw Error(
      'The game build names /static/ files it does not ship:\n' +
        [...missing].map(([ref, from]) => `  ${ref} <- ${from.join(', ')}`).join('\n'),
    );
}
// GAME_BUILD_SALT forces a distinct build from the same files (deploy drills).
const salt = process.env.GAME_BUILD_SALT || '';
const tree = createHash('sha256').update(
  JSON.stringify([
    convexUrl.origin,
    PROTOCOL_VERSION,
    playHtmlTemplate,
    romHashes,
    hash,
    workerHash,
    KN_STATE_FORMAT,
    salt,
  ]),
);
for (const path of gameFiles)
  tree
    .update(path + '\0')
    .update(await readFile(join(staging, path)))
    .update('\0');
const gameBuild = tree.digest('hex').slice(0, 16);
const prefix = '/g/' + gameBuild;

// Absolute asset paths in the build point inside it, except shared immutable
// trees (ejs/, couch/, wordmarks/, fonts/) which stay under /static/.
const rewrite = (text) =>
  text
    .replace(/(['"`(=,\s])\/static\/(?!(?:ejs|couch|wordmarks|fonts)(?:\/|['"`)\s]))/g, `$1${prefix}/static/`)
    .replace(/(['"`])\/api\/(core-info|rom-hashes)(?=['"`?])/g, `$1${prefix}/api/$2.json`);
for (const path of gameFiles.filter((path) => TEXT.test(path))) {
  const text = await readFile(join(staging, path), 'utf8');
  const updated = rewrite(text);
  if (updated !== text) await writeFile(join(staging, path), updated);
}
await mkdir(join(staging, 'api'), { recursive: true });
await writeFile(join(staging, 'api/core-info.json'), coreInfo(''));
await writeFile(join(staging, 'api/rom-hashes.json'), romHashes);
const config = {
  convexUrl: convexUrl.origin,
  romSharingEnabled: false,
  gameBuild,
  protocolVersion: PROTOCOL_VERSION,
};
await writeFile(
  join(staging, 'play.html'),
  rewrite(
    playHtmlTemplate.replace(
      '__KN_CONFIG_SLOT__',
      '<script>window.KN_CONFIG = ' +
        JSON.stringify(config) +
        ';</script>\n' +
        '    <script src="/static/convex-classic.js"></script>',
    ),
  ),
);
const meta = {
  id: gameBuild,
  createdAt: Date.now(),
  convexOrigin: convexUrl.origin,
  protocolVersion: PROTOCOL_VERSION,
};
await writeFile(join(staging, 'build.json'), JSON.stringify(meta));
if (existsSync(join(builds, gameBuild, 'build.json'))) await rm(staging, { recursive: true, force: true });
else await rename(staging, join(builds, gameBuild));

// ── Retention: builds this deployment keeps serving ──
const run = promisify(execFile);
const local = new Map();
for (const entry of await readdir(builds, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
  try {
    const info = JSON.parse(await readFile(join(builds, entry.name, 'build.json'), 'utf8'));
    if (info.id === entry.name && info.convexOrigin === convexUrl.origin) local.set(info.id, info);
  } catch {}
}

// See both active status ranges at one timestamp. A room can move from
// playing to lobby between pages, without releasing its game build.
let live = new Set();
if (!offline) {
  try {
    const { ConvexHttpClient } = await import('convex/browser');
    const { anyApi } = await import('convex/server');
    const client = new ConvexHttpClient(convexUrl.origin);
    live = await discoverLiveBuilds((args) => client.consistentQuery(anyApi.rooms.liveBuildPage, args), gameBuild);
  } catch (error) {
    if (remote) throw new Error('Could not discover all game builds used by open rooms', { cause: error });
    // Local development can start while Convex is unavailable. Keep every
    // local build for this backend since its live pins could not be checked.
    live = new Set(local.keys());
    live.delete(gameBuild);
    console.warn('[game-build] keeping all local builds after live lookup failed:', error.message);
  }
}

// On Vercel, builds live in Blob between deployments, one archive per build
// and Convex backend (a build only talks to the backend it was made for).
let remoteBuilds = new Map();
let pruneArchives = async () => {};
let fetchBuild = async ({ id }) => {
  throw Error('no build store holds ' + id);
};
// A build's core-info names its core archive by content hash under the shared
// /static/ejs/cores/, which only ever holds this deployment's core. So each core
// archive is kept beside the builds, and a retained build that loads an older
// core gets it back below: without it, a room pinned across a core update 404s
// on its core (the served .js/.wasm no longer match it, so it needs the archive).
const coreDir = join(staticDir, 'ejs/cores');
const CORE_FILE = /^\/static\/ejs\/cores\/(mupen64plus_next-([0-9a-f]{16})\.data)$/;
const keepCore = async (file, bytes) => {
  const expected = file.match(/-([0-9a-f]{16})\.data$/)[1];
  if (createHash('sha256').update(bytes).digest('hex').slice(0, 16) !== expected)
    throw Error(file + ' does not match its hash');
  await writeFile(join(coreDir, file), bytes);
};
const coreSources = [];
// The deployment being replaced still serves its own core while this one builds.
if (process.env.VERCEL_PROJECT_PRODUCTION_URL)
  coreSources.push(async (file) => {
    const response = await fetch(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/static/ejs/cores/${file}`);
    if (!response.ok) throw Error(`production ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  });
if (remote) {
  const blob = await import('@vercel/blob');
  const access = process.env.GAME_BUILD_BLOB_ACCESS || 'private';
  const folder = (process.env.GAME_BUILD_PREFIX || 'game-builds') + '/' + convexUrl.host + '/';
  const pathname = folder + gameBuild + '.tgz';
  const cores = (process.env.GAME_BUILD_PREFIX || 'game-builds') + '/cores/';
  const notFound = (error) => {
    if (error instanceof blob.BlobNotFoundError) return null;
    throw error;
  };
  if (!(await blob.head(cores + coreFile).catch(notFound)))
    await blob.put(cores + coreFile, core, {
      access,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/octet-stream',
    });
  coreSources.unshift(async (file) => {
    const result = await blob.get(cores + file, { access });
    if (!result?.stream) throw Error('not in the build store');
    return new Uint8Array(await new Response(result.stream).arrayBuffer());
  });
  const existing = await blob.head(pathname).catch((error) => {
    if (error instanceof blob.BlobNotFoundError) return null;
    throw error;
  });
  if (!existing) {
    const archive = join(builds, '.upload-' + gameBuild + '.tgz');
    await run('tar', ['-czf', archive, '-C', join(builds, gameBuild), '.']);
    await blob.put(pathname, createReadStream(archive), {
      access,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/gzip',
      multipart: true,
    });
    await rm(archive, { force: true });
    console.log('[game-build] uploaded', gameBuild);
  }
  // Listed after uploading, so a deployment building alongside this one
  // shows up here if it finished first.
  remoteBuilds = await discoverArchives(blob.list, folder);
  // Archives outlive every deployment that could still serve them.
  const expired = [...remoteBuilds.values()].filter(
    (info) => info.id !== gameBuild && !live.has(info.id) && info.createdAt < Date.now() - archiveDays * 86400_000,
  );
  for (const info of expired) remoteBuilds.delete(info.id);
  if (expired.length)
    pruneArchives = async () => {
      await blob.del(expired.map((info) => info.pathname));
      console.log('[game-build] pruned', expired.map((info) => info.id).join(', '));
    };
  fetchBuild = async ({ id, pathname }) => {
    const result = await blob.get(pathname, { access });
    if (!result?.stream) throw Error('Missing build archive ' + id);
    const archive = join(builds, '.download-' + id + '.tgz');
    const target = join(builds, '.download-' + id);
    await pipeline(Readable.fromWeb(result.stream), createWriteStream(archive));
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    await run('tar', ['-xzf', archive, '-C', target]);
    await rm(archive, { force: true });
    const info = JSON.parse(await readFile(join(target, 'build.json'), 'utf8'));
    if (info.id !== id || info.convexOrigin !== convexUrl.origin) throw Error('Build archive does not match ' + id);
    await rename(target, join(builds, id));
    return info;
  };
}

// Kept: this build, the builds open rooms use, the newest GAME_BUILD_KEEP, and
// any made in the last GAME_BUILD_MAX_AGE_HOURS, up to GAME_BUILD_MAX in all.
const candidates = new Map([...remoteBuilds, ...local]);
const cutoff = Date.now() - keepHours * 3600_000;
const newest = [...candidates.values()]
  .filter((info) => info.id !== gameBuild)
  .sort((a, b) => b.createdAt - a.createdAt);
const required = [gameBuild, ...[...live].filter((id) => candidates.has(id))];
const missingLive = [...live].filter((id) => !candidates.has(id));
if (missingLive.length) console.warn('[game-build] open rooms use builds no store holds:', missingLive.join(', '));
const optional = newest
  .filter((info, index) => index < keepCount - 1 || info.createdAt >= cutoff)
  .map((info) => info.id);
const retained = [...new Set([...required, ...optional])].slice(0, Math.max(maxCount, required.length));
for (const id of [...retained]) {
  if (local.has(id)) continue;
  try {
    local.set(id, await fetchBuild(candidates.get(id)));
  } catch (error) {
    // Deploying without a build a room is on would strand that room.
    if (required.includes(id)) throw Error(`Could not retain ${id}, which an open room uses: ${error.message}`);
    console.warn('[game-build] could not retain', id, error.message);
    retained.splice(retained.indexOf(id), 1);
  }
}
for (const id of [...retained]) {
  let file;
  try {
    file = JSON.parse(await readFile(join(builds, id, 'api/core-info.json'), 'utf8')).url?.match(CORE_FILE)?.[1];
  } catch {}
  if (!file || existsSync(join(coreDir, file))) continue;
  const errors = [];
  for (const source of coreSources) {
    try {
      await keepCore(file, await source(file));
      break;
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (existsSync(join(coreDir, file))) {
    console.log('[game-build] kept core', file, 'for', id);
    continue;
  }
  const why = errors.join('; ') || 'no core store';
  // An open room keeps its build even so: its core 404s, as it did before cores were kept, and the
  // deploy goes on. The core can only be gone if it was replaced before this keeping first ran.
  if (required.includes(id)) {
    console.warn('[game-build] open room build', id, 'is missing its core', file, why);
    continue;
  }
  // Serving a build without its core strands whoever opens it; unlisted, it falls back to this one.
  console.warn('[game-build] dropping', id, 'without its core', file, why);
  retained.splice(retained.indexOf(id), 1);
}
// Complete and validate restoration before deleting any archives.
await pruneArchives();
for (const entry of await readdir(builds)) {
  // Dot entries are other runs' work in progress.
  if (!entry.startsWith('.') && !retained.includes(entry))
    await rm(join(builds, entry), { recursive: true, force: true });
}
await writeFile(
  join(app, 'lib/game-builds.generated.json'),
  JSON.stringify({ current: gameBuild, retained }, null, 2) + '\n',
);
// /play.html is now the build router (app/play), not a file.
await rm(join(output, 'play.html'), { force: true });
console.log('[game-build] current', gameBuild, 'retained', retained.join(', '));
