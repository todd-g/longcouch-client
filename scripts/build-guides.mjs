// The guides, /guides: web/guides/content/<slug>.md rendered at build time
// into web/guides/<slug>.html, web/guides/index.html and
// web/static/dist/guides.json (the room's guides dialog reads that). All
// three are committed, like dist/. The content rules (front matter, heading
// ids, the link check) are web/src/guides/content.ts; any mistake in the
// content stops the build with every problem listed. Besides Markdown, a page
// can show the room's buttons, [[Invite]], and its icons, :icon[more]:
// (web/src/guides/icons.ts lists them).
//
// Called by scripts/build-web.mjs. GUIDES_CONTENT_DIR points it at other
// content (tests, drafts).
import fs from 'node:fs/promises';
import path from 'node:path';
import { Marked } from 'marked';
import {
  GuideError,
  INTERACTIVE,
  MAX_DIVIDERS,
  brokenLinks,
  checkSlugs,
  headingIds,
  navSections,
  parseFrontMatter,
  propProblems,
} from '../web/src/guides/content.ts';
import { ICONS, chipHtml, iconHtml, isIconName } from '../web/src/guides/icons.ts';
import { COUCHES } from '../web/src/couch-data.ts';
import { couchMark, longCouch } from '../web/src/trim/couch-art.ts';

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A heading's words without its markup: what its id is made from. */
const plainText = (tokens) =>
  tokens
    .map((t) => {
      if (t.type === 'html') return '';
      if (t.tokens) return plainText(t.tokens);
      return t.text ?? '';
    })
    .join('');

// Raw HTML in content: <kbd> and <br> only, without attributes. No comments,
// doctypes or processing instructions either: a malformed comment like
// <!--> ends early in a browser and would let what follows through.
const TAG_RE = /<\/?([A-Za-z][\w-]*)([^>]*)>/g;
const ALLOWED_TAGS = new Set(['kbd', 'br']);
const htmlProblems = (text) => {
  const problems = [];
  if (/<[!?]/.test(text)) problems.push(text.trim().slice(0, 40));
  for (const [tag, name, attrs] of text.matchAll(TAG_RE)) {
    if (!ALLOWED_TAGS.has(name.toLowerCase()) || attrs.replace('/', '').trim()) problems.push(tag);
  }
  return problems;
};
const SAFE_HREF = /^(\/|#|https?:\/\/|mailto:)/;

// The props, drawn alone by tools/couch/props.mjs: the guides' and stories'
// spot illustrations. Read from beside this script, not from `root`, so a
// build of other content (tests, drafts) still knows them.
const PROPS = JSON.parse(await fs.readFile(new URL('../web/static/props/manifest.json', import.meta.url), 'utf8'));
export const PROP_NAMES = Object.keys(PROPS).sort();

/**
 * A prop as decoration: no alt text, and its size in the markup so nothing
 * moves when it loads. `scale` is the share of its full size it's shown at.
 */
export function propImg(name, className, { scale = 1, lazy = false } = {}) {
  const prop = PROPS[name];
  if (!prop) return '';
  const size = `width="${Math.round(prop.width * scale)}" height="${Math.round(prop.height * scale)}"`;
  return `<img class="${className}" src="${prop.src}" alt="" ${size}${lazy ? ' loading="lazy" decoding="async"' : ''} />`;
}

// The couch as the pages draw it (web/src/trim/couch-art.ts): vector art from
// the logo's own mesh, the original couch with nothing on it. Read from
// beside this script, like the props.
const couchMesh = await fs.readFile(new URL(`../front${COUCHES[0].mesh}`, import.meta.url));
const COUCH_ART = longCouch(new Float32Array(couchMesh.buffer, couchMesh.byteOffset, couchMesh.byteLength / 4));

/** The long couch: the one rule that separates a page's major parts (static/guides.css). */
export const COUCH_RULE = COUCH_ART.rule;
/** The couch as the logo shows it: it ends a story. */
export const COUCH_MARK = couchMark(new Float32Array(couchMesh.buffer, couchMesh.byteOffset, couchMesh.byteLength / 4));

const CALLOUT_RE = /^<p><strong>(Tip|Heads up):<\/strong>\s*/;

// The room's UI in a sentence (web/src/guides/icons.ts): [[Invite]] is a chip
// drawn like the room's button with that label, and :icon[more]: one of the
// icons players see. Inline only, so code spans and blocks keep them literal.
const startAt = (marker) => (src) => {
  const i = src.indexOf(marker);
  return i < 0 ? undefined : i;
};
const guideUi = {
  name: 'guideUi',
  level: 'inline',
  start: startAt('[['),
  tokenizer(src) {
    const m = /^\[\[([^\[\]\n]*)\]\]/.exec(src);
    if (m) return { type: 'guideUi', raw: m[0], text: m[1].trim() };
  },
  renderer: (t) => chipHtml(t.text),
};
const guideIcon = {
  name: 'guideIcon',
  level: 'inline',
  start: startAt(':icon['),
  tokenizer(src) {
    const m = /^:icon\[([^\]\n]*)\]:/.exec(src);
    if (m) return { type: 'guideIcon', raw: m[0], name: m[1].trim(), text: '' };
  },
  renderer: (t) => iconHtml(t.name) ?? '',
};

const md = new Marked({
  gfm: true,
  extensions: [guideUi, guideIcon],
  renderer: {
    heading({ tokens, depth, gdId }) {
      const inner = this.parser.parseInline(tokens);
      const label = esc(`Link to “${plainText(tokens)}”`);
      return `<h${depth} id="${gdId}">${inner}<a class="gd-anchor" href="#${gdId}" aria-label="${label}">#</a></h${depth}>\n`;
    },
    blockquote({ tokens }) {
      const inner = this.parser.parse(tokens);
      const m = CALLOUT_RE.exec(inner);
      if (!m) return `<blockquote>\n${inner}</blockquote>\n`;
      const kind = m[1] === 'Tip' ? 'tip' : 'warn';
      return `<div class="gd-callout" data-kind="${kind}" role="note"><p class="gd-callout-title">${m[1]}</p>\n<p>${inner.slice(m[0].length)}</div>\n`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const external = /^https?:\/\//.test(href);
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''}${external ? ' target="_blank" rel="noopener"' : ''}>${text}</a>`;
    },
  },
});

/** One page: its front matter, body HTML, headings and links, or the problems in it. */
function renderPage(file, source) {
  const slug = path.basename(file, '.md');
  const { data, body } = parseFrontMatter(source, file);
  const tokens = md.lexer(body);
  const headings = [];
  const links = [];
  const problems = propProblems(file, data.prop, PROP_NAMES);
  // The page's own long couch sits above Previous/Next.
  const ownDividers = 1;
  const written = tokens.filter((t) => t.type === 'hr').length;
  if (written + ownDividers > MAX_DIVIDERS) {
    problems.push(
      `${file}: ${written} "---" divider(s), but there's room for ${MAX_DIVIDERS - ownDividers}: a page shows at most ${MAX_DIVIDERS} long couches, and this one already has ${ownDividers}`,
    );
  }
  md.walkTokens(tokens, (t) => {
    if (t.type === 'heading') {
      if (t.depth === 1)
        problems.push(
          `${file}: "# ${t.text}" is a page title; start headings at ## (the title comes from the front matter)`,
        );
      headings.push(t);
    } else if (t.type === 'link') {
      if (!SAFE_HREF.test(t.href)) problems.push(`${file}: link "${t.href}" isn't a site path, #anchor or http(s) URL`);
      links.push(t.href);
    } else if (t.type === 'html') {
      for (const tag of htmlProblems(t.text)) problems.push(`${file}: HTML ${tag} isn't allowed (only <kbd> and <br>)`);
    } else if (t.type === 'image') {
      problems.push(`${file}: images aren't supported yet (${t.href})`);
    } else if (t.type === 'guideIcon' && !isIconName(t.name)) {
      problems.push(`${file}: :icon[${t.name}]: isn't an icon (use ${Object.keys(ICONS).join(', ')})`);
    } else if (t.type === 'guideUi' && !t.text) {
      problems.push(`${file}: [[ ]] needs the button's label, like [[Invite]]`);
    }
  });
  const ids = headingIds(headings.map((h) => plainText(h.tokens)));
  headings.forEach((h, i) => {
    h.gdId = ids[i];
  });
  const toc = headings.filter((h) => h.depth === 2).map((h) => ({ id: h.gdId, text: plainText(h.tokens) }));
  // Wide tables scroll on their own instead of the page.
  const html = md
    .parser(tokens)
    .replace(/<table>/g, '<div class="gd-table"><table>')
    .replace(/<\/table>/g, '</table></div>');
  return { slug, file, data, html, ids: new Set(ids), links, toc, problems };
}

// ── Page shell ─────────────────────────────────────────────────────────────

export const GENERATED = (from) =>
  `<!-- Generated by scripts/build-web.mjs from ${from}. Edit the Markdown, then run the build. -->`;

const SCRIPTS = {
  controller: [
    '/static/api-sandbox.js',
    '/static/storage.js',
    '/static/kn-state.js',
    '/static/gamepad-manager.js',
    '/static/switch2-usb.js',
    '/static/dist/pad-guide.js',
  ],
  keyboard: ['/static/dist/keys-guide.js'],
};
const STYLES = {
  controller: ['/static/keys-guide.css', '/static/pad-guide.css'],
  keyboard: ['/static/keys-guide.css'],
};

function head({ title, description, interactive }) {
  return pageHead({
    title,
    description,
    styles: ['/static/couch.css', ...(interactive ? STYLES[interactive] : []), '/static/guides.css'],
    scripts: [...(interactive ? SCRIPTS[interactive] : []), '/static/dist/guides.js'],
  });
}

/**
 * The <head> the guides and the stories share (scripts/build-stories.mjs).
 * trim.js is the one script that isn't deferred: it picks this load's couch
 * and sets the page's colours before anything is painted (web/src/trim).
 * The preloads are the headline's and the body's fonts, at the URLs
 * couch.css's @font-face uses, so they arrive before the styles are parsed.
 */
export function pageHead({ title, description, styles, scripts }) {
  return `  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta name="theme-color" content="#0e1218" />
    <link rel="icon" type="image/svg+xml" href="/static/favicon.svg" />
    <link rel="apple-touch-icon" href="/static/apple-touch-icon.png" />
    <link rel="preload" href="/static/fonts/barlow-condensed-700-latin.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="preload" href="/static/fonts/ibm-plex-sans-var-latin.woff2" as="font" type="font/woff2" crossorigin />
    <script src="/static/dist/trim.js"></script>
${[
  ...styles.map((href) => `    <link rel="stylesheet" href="${href}" />`),
  ...scripts.map((src) => `    <script src="${src}" defer></script>`),
].join('\n')}
    <link rel="stylesheet" href="/static/longcouch-brand.css" />
    <script src="/static/lc-account.js" defer></script>
    <script src="/static/lc-enter.js" defer></script>
    <script src="/static/lc-shell.js" defer></script>
    <script src="/static/longcouch-brand.min.js" defer></script>
    <script src="/lc-stats.js" defer></script>
  </head>`;
}

// Signed out; static/lc-shell.js (NAV_OUT, which this matches) swaps in the
// signed-in nav and the account menu when this browser is signed in.
const SECTIONS_NAV = [
  { id: 'home', href: '/', text: 'Home' },
  { id: 'guides', href: '/guides', text: 'Guides' },
  { id: 'stories', href: '/stories', text: 'Stories' },
];

/**
 * The top bar the guides and the stories share. `current` is the section the
 * page is in; `home` says the page is that section's index.
 */
export function topBar({ menu = false, current = 'guides', home = !menu }) {
  const links = SECTIONS_NAV.map(
    (s) =>
      `          <a href="${s.href}"${s.id === current ? ` aria-current="${home ? 'page' : 'true'}"` : ''}>${s.text}</a>`,
  ).join('\n');
  return `    <a class="gd-skip" href="#gd-content">Skip to content</a>
    <header class="gd-top" data-lc-site data-current="${current}">
      <div class="gd-top-in">
        <a class="brand gd-brand" href="/">Long Couch</a>
        <nav class="gd-top-nav" aria-label="Site" data-lc-nav>
${links}
        </nav>
        <span class="gd-top-gap"></span>${
          menu
            ? `
        <button type="button" class="gd-menu-btn ghost" id="gd-menu-btn" aria-expanded="false" aria-controls="gd-side">
          <span class="gd-menu-icon" aria-hidden="true"></span>Menu
        </button>`
            : ''
        }
        <a class="gd-top-signin" href="/start?next=home" data-lc-end>Sign in</a>
      </div>
    </header>
    ${COUCH_ART.defs}`;
}

/** The footer the guides and the stories share, with the page's own line. */
export const footer = (
  line = 'Bring your own games. Long Couch is not affiliated with Nintendo.',
) => `    <footer class="gd-foot">
      <p>${line}</p>
      <nav aria-label="Legal"><a href="/guides">Guides</a><a href="/stories">Stories</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a></nav>
    </footer>`;
const FOOTER = footer();

function sidebar(sections, current) {
  const groups = sections
    .map(
      (s) => `          <li class="gd-side-group">
            <p class="gd-side-title" id="gd-side-${s.id}">${esc(s.title)}</p>
            <ul aria-labelledby="gd-side-${s.id}">
${s.pages
  .map(
    (p) =>
      `              <li><a href="/guides/${p.slug}"${p.slug === current ? ' aria-current="page"' : ''}>${esc(p.data.title)}</a></li>`,
  )
  .join('\n')}
            </ul>
          </li>`,
    )
    .join('\n');
  return `      <nav class="gd-side" id="gd-side" aria-label="Guides">
        <ul class="gd-side-list">
${groups}
        </ul>
      </nav>`;
}

/** What goes under an interactive page's text: the live guide, and where to go next. */
function liveGuide(kind, has) {
  const link = (slug, text) => (has(slug) ? `<a href="/guides/${slug}">${text}</a>` : text);
  if (kind === 'controller') {
    return `          <section class="gd-live" aria-label="Controller guide">
            <div class="pad-guide" data-pad-guide></div>
            <p class="gd-live-foot">
              Playing on a keyboard? ${link('keyboard', 'See which key does what')}.
              Want a controller button to save clips, or need button numbers? <a href="/pad-test">Open the pad test</a>.
            </p>
          </section>`;
  }
  return `          <section class="gd-live" aria-label="Keyboard guide">
            <div class="keys-guide" data-keys-guide="list"></div>
            <p class="gd-live-foot">
              Want different keys? In a room, open <b>Configure Controller</b> and click any key to change it.
              Using a controller? ${link('controller', 'Connect and test it')}.
            </p>
          </section>`;
}

function docPage(page, sections, flat) {
  const at = flat.findIndex((p) => p.slug === page.slug);
  const prev = flat[at - 1];
  const next = flat[at + 1];
  const section = sections.find((s) => s.id === page.data.section);
  const has = (slug) => flat.some((p) => p.slug === slug);
  const pager = (p, rel, label) =>
    p
      ? `<a class="gd-pager-${rel}" href="/guides/${p.slug}" rel="${rel}"><span class="gd-pager-label">${label}</span><span class="gd-pager-title">${esc(p.data.title)}</span></a>`
      : '<span></span>';
  const toc = page.toc.length
    ? `
      <aside class="gd-toc" aria-labelledby="gd-toc-title">
        <p class="gd-toc-title" id="gd-toc-title">On this page</p>
        <ul>
${page.toc.map((h) => `          <li><a href="#${h.id}">${esc(h.text)}</a></li>`).join('\n')}
        </ul>
      </aside>`
    : '';
  return `<!doctype html>
${GENERATED(`web/guides/content/${page.slug}.md`)}
<html lang="en">
${head({ title: `${page.data.title} · Long Couch guides`, description: page.data.summary, interactive: page.data.interactive })}
  <body class="gd">
${topBar({ menu: true })}
    <div class="gd-layout${page.data.interactive ? ' gd-wide' : ''}${toc ? '' : ' gd-no-toc'}">
${sidebar(sections, page.slug)}
      <main class="gd-main" id="gd-content">
        <nav class="gd-crumbs" aria-label="Breadcrumb">
          <a href="/guides">Guides</a><span aria-hidden="true">/</span><span>${esc(section.title)}</span>
        </nav>
        <article class="gd-doc">
          <header class="gd-doc-head">
            <div class="gd-doc-title">
              <h1>${esc(page.data.title)}</h1>
              <p class="gd-lede">${esc(page.data.summary)}</p>
            </div>${page.data.prop ? `\n            ${propImg(page.data.prop, 'gd-prop')}` : ''}
          </header>
          <div class="gd-body">
${page.html.trimEnd().replaceAll('<hr>', COUCH_RULE)}
          </div>
${page.data.interactive ? liveGuide(page.data.interactive, has) : ''}
        </article>
        ${COUCH_RULE}
        <nav class="gd-pager" aria-label="More guides">
          ${pager(prev, 'prev', 'Previous')}
          ${pager(next, 'next', 'Next')}
        </nav>
      </main>${toc}
    </div>
${FOOTER}
  </body>
</html>
`;
}

function indexPage(sections) {
  const first = sections[0]?.pages[0];
  const problems = sections.find((s) => s.id === 'fixing-problems')?.pages[0];
  const cards = sections
    .map(
      (s) => `        <section class="gd-card" aria-labelledby="gd-card-${s.id}">
          <h2 id="gd-card-${s.id}">${esc(s.title)}</h2>
          <ul>
${s.pages
  .map(
    (p) => `            <li>
              <a href="/guides/${p.slug}"><span class="gd-card-page">${esc(p.data.title)}</span><span class="gd-card-say">${esc(p.data.summary)}</span>${p.data.prop ? propImg(p.data.prop, 'gd-card-prop', { scale: 0.5, lazy: true }) : ''}</a>
            </li>`,
  )
  .join('\n')}
          </ul>
        </section>`,
    )
    .join('\n');
  return `<!doctype html>
${GENERATED('web/guides/content/*.md')}
<html lang="en">
${head({
  title: 'Guides · Long Couch',
  description:
    'How to play N64 online with friends on Long Couch: go to your room, connect a controller, and keep the game smooth.',
})}
  <body class="gd gd-index">
${topBar({ menu: false })}
    <main class="gd-home" id="gd-content">
      <section class="gd-hero" aria-labelledby="gd-hero-title">
        <p class="gd-kicker">Long Couch guides</p>
        <h1 id="gd-hero-title">Get everyone on the couch</h1>
        <p class="gd-lede">Go to your room, hook up a controller, and keep the game smooth. Short answers, one page each.</p>
        <div class="gd-hero-go">
${first ? `          <a class="button" href="/guides/${first.slug}">New here? Start with the basics</a>\n` : ''}${
    problems ? `          <a class="button ghost" href="/guides/${problems.slug}">Something’s wrong</a>\n` : ''
  }        </div>
      </section>
      ${COUCH_RULE}
      <div class="gd-cards">
${cards}
      </div>
    </main>
${FOOTER}
  </body>
</html>
`;
}

// ── Build ──────────────────────────────────────────────────────────────────

/**
 * Render every page, check them all, and write the site and the JSON.
 * Throws a GuideError listing every problem found, before writing anything.
 */
export async function buildGuides(root, contentDir = path.join(root, 'web/guides/content')) {
  const outDir = path.join(root, 'web/guides');
  let names;
  try {
    names = (await fs.readdir(contentDir)).filter((n) => n.endsWith('.md')).sort();
  } catch {
    throw new GuideError(`guides: no content at ${contentDir}`);
  }
  if (!names.length) throw new GuideError(`guides: ${contentDir} has no .md pages`);

  const problems = [];
  const pages = [];
  for (const name of names) {
    const rel = path.relative(root, path.join(contentDir, name));
    const file = rel.startsWith('..') ? path.join(contentDir, name) : rel;
    try {
      const page = renderPage(file, await fs.readFile(path.join(contentDir, name), 'utf8'));
      problems.push(...page.problems);
      pages.push(page);
    } catch (err) {
      if (!(err instanceof GuideError)) throw err;
      problems.push(err.message);
    }
  }
  problems.push(...checkSlugs(pages), ...brokenLinks(pages));
  if (problems.length) throw new GuideError(`guides: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);

  const sections = navSections(pages);
  const flat = sections.flatMap((s) => s.pages);
  for (const kind of INTERACTIVE) {
    if (!pages.some((p) => p.data.interactive === kind)) console.warn(`guides: no page mounts the ${kind} guide`);
  }

  await fs.mkdir(outDir, { recursive: true });
  // Pages from content that's gone go with it.
  for (const name of await fs.readdir(outDir)) {
    if (name.endsWith('.html')) await fs.rm(path.join(outDir, name));
  }
  for (const page of pages) await fs.writeFile(path.join(outDir, `${page.slug}.html`), docPage(page, sections, flat));
  await fs.writeFile(path.join(outDir, 'index.html'), indexPage(sections));

  const json = {
    sections: sections.map((s) => ({
      id: s.id,
      title: s.title,
      pages: s.pages.map((p) => ({ slug: p.slug, title: p.data.title, summary: p.data.summary })),
    })),
    pages: Object.fromEntries(
      flat.map((p) => [
        p.slug,
        {
          title: p.data.title,
          section: p.data.section,
          html: p.html,
          ...(p.data.interactive ? { interactive: p.data.interactive } : {}),
        },
      ]),
    ),
  };
  await fs.mkdir(path.join(root, 'web/static/dist'), { recursive: true });
  await fs.writeFile(path.join(root, 'web/static/dist/guides.json'), `${JSON.stringify(json)}\n`);
  console.log(`guides: ${pages.length} pages from ${path.relative(root, contentDir) || contentDir}`);
  return json;
}
