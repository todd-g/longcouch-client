import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// /lc-stats.js's settings (web/static/lc-stats.js), from the environment.
// Session replay records POSTHOG_REPLAY_SAMPLE percent of browser sessions
// (0-100, default 10) on POSTHOG_REPLAY_SCOPE's pages: `all` (default), or
// `signed-in` (signed-in visitors, and the room's own page, /play).
export function statsConfig(env) {
  const cfg = {};
  const key = env.POSTHOG_KEY?.trim() || '';
  const host = (env.POSTHOG_HOST || 'https://us.i.posthog.com').trim().replace(/\/$/, '');
  const region = /^https:\/\/(us|eu)\.i\.posthog\.com$/.exec(host)?.[1];
  if (region && /^phc_[A-Za-z0-9]{20,64}$/.test(key)) {
    cfg.posthog = {
      key,
      host,
      assets: 'https://' + region + '-assets.i.posthog.com',
      ui: 'https://' + region + '.posthog.com',
      replay: { sample: replaySample(env.POSTHOG_REPLAY_SAMPLE), scope: replayScope(env.POSTHOG_REPLAY_SCOPE) },
    };
  }
  if (/^G-[A-Z0-9]{4,16}$/.test(env.GA_MEASUREMENT_ID || '')) cfg.ga = env.GA_MEASUREMENT_ID;
  return cfg;
}

function replaySample(value) {
  const text = value?.trim() || '';
  if (!text) return 10;
  const sample = Number(text);
  if (/^\d+(\.\d+)?$/.test(text) && sample <= 100) return sample;
  console.warn(`POSTHOG_REPLAY_SAMPLE=${JSON.stringify(value)} isn't a percent from 0 to 100: recording 10%`);
  return 10;
}

function replayScope(value) {
  const scope = value?.trim() || 'all';
  if (scope === 'all' || scope === 'signed-in') return scope;
  console.warn(`POSTHOG_REPLAY_SCOPE=${JSON.stringify(value)} isn't all or signed-in: recording all pages`);
  return 'all';
}

export async function prepareSite(app, web, output) {
  const front = join(app, '../front');
  const pages = {};
  for (const name of [
    'account',
    'checkout',
    'error',
    'privacy',
    'rooms',
    's',
    'sessions',
    'start',
    'terms',
    'pad-test',
    'demo',
    'dojo',
    'dojo-live',
    'lag-test',
    'lab',
    'admin',
  ]) {
    pages[name] = await readFile(join(web, name + '.html'), 'utf8');
  }
  pages.home = await readFile(join(front, 'home.html'), 'utf8');
  pages.door = await readFile(join(front, 'room.html'), 'utf8');
  for (const dir of ['guides', 'stories']) {
    for (const file of (await readdir(join(web, dir))).sort()) {
      if (/^[a-z0-9-]+\.html$/.test(file)) {
        pages[dir + '/' + file.slice(0, -5)] = await readFile(join(web, dir, file), 'utf8');
      }
    }
  }
  await mkdir(output, { recursive: true });
  for (const dir of ['gate', 'home']) {
    await cp(join(front, dir), join(output, dir), { recursive: true });
  }

  const cfg = statsConfig(process.env);
  const stats = await readFile(join(web, 'static/lc-stats.js'), 'utf8');
  await writeFile(
    join(output, 'lc-stats.js'),
    stats.replace('__LC_STATS__', JSON.stringify(Object.keys(cfg).length ? cfg : null)),
  );
  const hash = createHash('sha256').update(JSON.stringify(pages));
  for (const dir of ['gate', 'home']) {
    const base = join(output, dir);
    for (const file of (await readdir(base, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()) {
      hash.update(file.slice(output.length)).update(await readFile(file));
    }
  }
  const pagesDir = join(app, 'lib/site-pages.generated');
  await rm(pagesDir, { recursive: true, force: true });
  await Promise.all(
    Object.entries(pages).map(async ([name, content]) => {
      const target = join(pagesDir, name + '.html');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }),
  );
  await rm(join(app, 'lib/site-pages.generated.json'), { force: true });
  await writeFile(
    join(app, 'lib/site-meta.generated.json'),
    JSON.stringify({
      names: Object.keys(pages).sort(),
      stats: cfg,
      id: hash.digest('hex').slice(0, 16),
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = fileURLToPath(new URL('..', import.meta.url));
  try {
    process.loadEnvFile(join(app, '.env.local'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await prepareSite(app, join(app, '../web'), join(app, 'public'));
}
