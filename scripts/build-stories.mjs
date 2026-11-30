// The stories, /stories: web/stories/content/<slug>.md rendered at build time
// into web/stories/<slug>.html and web/stories/index.html, committed like the
// guides. Each page is a hook (title), our take (the Markdown body), one link
// to whoever told it best, and a nudge to play it tonight. The content rules
// are web/src/stories/content.ts; any mistake stops the build with every
// problem listed. The drip emails read the same files.
//
// Called by scripts/build-web.mjs. STORIES_CONTENT_DIR points it at other
// content (tests, drafts).
import fs from 'node:fs/promises';
import path from 'node:path';
import { Marked } from 'marked';
import { GuideError, propProblems } from '../web/src/guides/content.ts';
import {
  checkStorySlugs,
  firstSentence,
  gameGroups,
  gameName,
  groupChatText,
  parseStory,
} from '../web/src/stories/content.ts';
import {
  COUCH_MARK,
  COUCH_RULE,
  GENERATED,
  PROP_NAMES,
  esc,
  footer,
  pageHead,
  propImg,
  topBar,
} from './build-guides.mjs';

const SAFE_HREF = /^(\/|https?:\/\/)/;
const NEW_TAB = '<span class="g-sr"> (opens in a new tab)</span>';

// The take and more_text: plain sentences and links. No raw HTML, images or
// headings; the page gives the take its place.
const md = new Marked({
  gfm: true,
  renderer: {
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const external = /^https?:\/\//.test(href);
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''}${external ? ` target="_blank" rel="noopener">${text}${NEW_TAB}` : `>${text}`}</a>`;
    },
  },
});

/** Problems in some Markdown: anything but text, emphasis and site or web links. */
function markdownProblems(file, field, tokens) {
  const problems = [];
  md.walkTokens(tokens, (t) => {
    if (t.type === 'link' && !SAFE_HREF.test(t.href)) {
      problems.push(`${file}: ${field} link "${t.href}" isn't a site path or http(s) URL`);
    } else if (t.type === 'html')
      problems.push(`${file}: ${field} has HTML (${t.text.trim().slice(0, 30)}), which isn't allowed`);
    else if (t.type === 'image') problems.push(`${file}: ${field} has an image, which stories don't show`);
    else if (t.type === 'heading') problems.push(`${file}: ${field} has a heading; the take is just sentences`);
  });
  return problems;
}

/** A take's words without markup, for the meta description. */
const plain = (tokens) =>
  tokens
    .map((t) => {
      if (t.type === 'html') return '';
      if (t.tokens) return plain(t.tokens);
      return t.text ?? '';
    })
    .join(' ');

function renderStory(file, source) {
  const slug = path.basename(file, '.md');
  const { data, body } = parseStory(source, file);
  const tokens = md.lexer(body);
  const problems = [...propProblems(file, data.prop, PROP_NAMES), ...markdownProblems(file, 'the take', tokens)];
  let more = '';
  if (data.more_text) {
    const moreTokens = md.lexer(data.more_text);
    problems.push(...markdownProblems(file, 'more_text', moreTokens));
    if (moreTokens.length !== 1 || moreTokens[0].type !== 'paragraph') {
      problems.push(`${file}: more_text is one line`);
    } else {
      more = md
        .parser(moreTokens)
        .trim()
        .replace(/^<p>|<\/p>$/g, '');
    }
  }
  const html = md.parser(tokens).trim();
  const description = firstSentence(plain(tokens).replace(/\s+([.,!?;:])/g, '$1'));
  return { slug, file, data, html, more, description, problems };
}

// ── Pages ──────────────────────────────────────────────────────────────────

const STYLES = ['/static/couch.css', '/static/guides.css', '/static/stories.css'];
const FOOTER = footer('We link to whoever told it best. Long Couch · Not affiliated with Nintendo.');

function storyPage(story, groups) {
  const { data, slug } = story;
  const game = gameName(data.game);
  const others = groups.find((g) => g.id === data.game).stories.filter((s) => s.slug !== slug);
  const message = groupChatText(data, slug);
  const moreStories = others.length
    ? `
      <nav class="st-next" aria-labelledby="st-next-title">
        <h2 class="st-label" id="st-next-title">More ${esc(game)} stories</h2>
        <ul>
${others.map((s) => `          <li><a href="/stories/${s.slug}">${esc(s.data.title)}</a></li>`).join('\n')}
        </ul>
        <p><a class="st-all" href="/stories">All stories</a></p>
      </nav>`
    : `
      <nav class="st-next" aria-label="More stories">
        <p><a class="st-all" href="/stories">All stories</a></p>
      </nav>`;
  return `<!doctype html>
${GENERATED(`web/stories/content/${slug}.md`)}
<html lang="en">
${pageHead({
  title: `${data.title} · Long Couch stories`,
  description: story.description,
  styles: STYLES,
  scripts: ['/static/dist/stories.js'],
})}
  <body class="gd st">
${topBar({ current: 'stories', home: false })}
    <main class="st-main" id="gd-content">
      <article class="st-story">
        <header class="st-head">${data.prop ? `\n          ${propImg(data.prop, 'st-prop')}` : ''}
          <p class="st-eyebrow"><span>${esc(game)}</span><span aria-hidden="true">·</span><a href="/stories">Stories</a></p>
          <h1>${esc(data.title)}</h1>
        </header>
        <div class="st-take">
${story.html}
        </div>
        ${COUCH_RULE}
        <section class="st-read" aria-labelledby="st-read-title">
          <h2 class="st-label" id="st-read-title">${esc(data.read_verb)}</h2>
          <a class="st-read-link" href="${esc(data.read_url)}" target="_blank" rel="noopener">
            <span class="st-read-text">${esc(data.read_label)}</span><span class="st-read-go" aria-hidden="true">↗</span>${NEW_TAB}
          </a>${story.more ? `\n          <p class="st-more">${story.more}</p>` : ''}
        </section>
        <section class="st-play" aria-labelledby="st-play-title">
          <h2 id="st-play-title">Play it tonight</h2>
          <p class="st-play-line">${esc(data.play_line)}</p>
          <p class="st-play-about">Long Couch is free N64 online multiplayer in your browser, with video chat built in. Nothing to install.</p>
          <p class="st-chat" id="st-chat"><span class="g-sr">The message: </span>${esc(data.group_chat)}<span class="st-chat-url">longcouch.com/stories/${esc(slug)}</span></p>
          <div class="st-play-go">
            <a class="button" href="/start">Start playing</a>
            <button type="button" class="ghost" data-copy="${esc(message)}" aria-describedby="st-chat">
              <span data-copy-label>Copy for the group chat</span>
            </button>
            <span class="g-sr" role="status" data-copy-status></span>
          </div>
        </section>
        <div class="st-end" aria-hidden="true">${COUCH_MARK}</div>
      </article>${moreStories}
    </main>
${FOOTER}
  </body>
</html>
`;
}

const INDEX_LEDE = 'Short stories about the games we grew up on, and a link to whoever told each one best.';
// The index's own illustration: the pile of games the stories are about.
const INDEX_PROP = 'cartridges';

function indexPage(groups) {
  const sections = groups
    .map(
      (g) => `        <section class="st-game" aria-labelledby="st-game-${g.id}">
          <h2 id="st-game-${g.id}">${esc(g.name)}</h2>
          <ul>
${g.stories
  .map(
    (s) =>
      `            <li><a href="/stories/${s.slug}"><span class="st-item-title">${esc(s.data.title)}</span>${
        s.data.preview ? `<span class="st-item-say">${esc(s.data.preview)}</span>` : ''
      }</a></li>`,
  )
  .join('\n')}
          </ul>
        </section>`,
    )
    .join('\n');
  return `<!doctype html>
${GENERATED('web/stories/content/*.md')}
<html lang="en">
${pageHead({ title: 'Stories · Long Couch', description: INDEX_LEDE, styles: STYLES, scripts: [] })}
  <body class="gd st st-index">
${topBar({ current: 'stories', home: true })}
    <main class="st-main" id="gd-content">
      <header class="st-head">
        ${propImg(INDEX_PROP, 'st-prop')}
        <h1>Stories</h1>
        <p class="gd-lede">${esc(INDEX_LEDE)}</p>
      </header>
      ${COUCH_RULE}
      <div class="st-games">
${sections}
      </div>
    </main>
${FOOTER}
  </body>
</html>
`;
}

// ── Build ──────────────────────────────────────────────────────────────────

/**
 * Render every story, check them all, and write the pages. Throws a
 * GuideError listing every problem found, before writing anything.
 */
export async function buildStories(root, contentDir = path.join(root, 'web/stories/content')) {
  const outDir = path.join(root, 'web/stories');
  let names;
  try {
    names = (await fs.readdir(contentDir)).filter((n) => n.endsWith('.md')).sort();
  } catch {
    throw new GuideError(`stories: no content at ${contentDir}`);
  }
  if (!names.length) throw new GuideError(`stories: ${contentDir} has no .md stories`);

  const problems = [];
  const stories = [];
  for (const name of names) {
    const rel = path.relative(root, path.join(contentDir, name));
    const file = rel.startsWith('..') ? path.join(contentDir, name) : rel;
    try {
      const story = renderStory(file, await fs.readFile(path.join(contentDir, name), 'utf8'));
      problems.push(...story.problems);
      stories.push(story);
    } catch (err) {
      if (!(err instanceof GuideError)) throw err;
      problems.push(err.message);
    }
  }
  problems.push(...checkStorySlugs(stories));
  if (problems.length) throw new GuideError(`stories: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);

  const groups = gameGroups(stories);
  await fs.mkdir(outDir, { recursive: true });
  // Pages from content that's gone go with it.
  for (const name of await fs.readdir(outDir)) {
    if (name.endsWith('.html')) await fs.rm(path.join(outDir, name));
  }
  for (const story of stories) await fs.writeFile(path.join(outDir, `${story.slug}.html`), storyPage(story, groups));
  await fs.writeFile(path.join(outDir, 'index.html'), indexPage(groups));
  console.log(`stories: ${stories.length} stories from ${path.relative(root, contentDir) || contentDir}`);
  return { groups: groups.map((g) => ({ id: g.id, name: g.name, slugs: g.stories.map((s) => s.slug) })) };
}
