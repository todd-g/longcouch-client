/*
 * The guides' content rules (web/guides/content/*.md), shared by the build
 * (scripts/build-guides.mjs) and its tests: the sections, front matter,
 * heading ids, the order pages are listed in, and the internal link check.
 * Plain functions over strings: no DOM, no Node, no Markdown parser.
 */

export const SECTIONS = [
  { id: 'getting-started', title: 'Getting started' },
  { id: 'controls', title: 'Controls' },
  { id: 'playing-online', title: 'Playing online' },
  { id: 'fixing-problems', title: 'Fixing problems' },
] as const;
export type SectionId = (typeof SECTIONS)[number]['id'];

/** Pages that mount a live guide under their text. */
export const INTERACTIVE = ['controller', 'keyboard'] as const;
export type Interactive = (typeof INTERACTIVE)[number];

/** A page's slug: its file name, and the only thing /guides/{slug} serves. */
export const SLUG_RE = /^[a-z0-9-]+$/;

export interface FrontMatter {
  readonly title: string;
  readonly section: SectionId;
  readonly order: number;
  readonly summary: string;
  readonly interactive?: Interactive;
  /** The page's spot illustration: one of the drawn props (web/static/props/manifest.json). */
  readonly prop?: string;
}

/** A content mistake; the build stops on the first batch of them. */
export class GuideError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuideError';
  }
}

const KEYS = ['title', 'section', 'order', 'summary', 'interactive', 'prop'] as const;
type Key = (typeof KEYS)[number];
const isKey = (k: string): k is Key => KEYS.some((x) => x === k);
const isSection = (s: string): s is SectionId => SECTIONS.some((x) => x.id === s);
const isInteractive = (s: string): s is Interactive => INTERACTIVE.some((x) => x === s);

const unquote = (v: string): string => {
  const q = v[0];
  return (q === '"' || q === "'") && v.length >= 2 && v.at(-1) === q ? v.slice(1, -1) : v;
};

/**
 * Split a page into its front matter and its Markdown body. The front matter
 * is `key: value` lines between `---` fences; values may be quoted.
 */
export interface ParsedPage {
  readonly data: FrontMatter;
  /** The Markdown after the front matter. */
  readonly body: string;
}

export function parseFrontMatter(source: string, file: string): ParsedPage {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!m)
    throw new GuideError(
      `${file}: no front matter. Start the file with --- lines holding title, section, order and summary.`,
    );
  const raw: Partial<Record<Key, string>> = {};
  for (const [i, line] of m[1]!.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const kv = /^([A-Za-z_]+):\s*(.*?)\s*$/.exec(line);
    if (!kv) throw new GuideError(`${file}: front matter line ${i + 2} isn't "key: value": ${line}`);
    const key = kv[1]!;
    if (!isKey(key)) throw new GuideError(`${file}: unknown front matter key "${key}" (use ${KEYS.join(', ')})`);
    if (raw[key] !== undefined) throw new GuideError(`${file}: front matter has "${key}" twice`);
    raw[key] = unquote(kv[2]!);
  }
  for (const key of ['title', 'section', 'order', 'summary'] as const) {
    if (!raw[key]) throw new GuideError(`${file}: front matter is missing "${key}"`);
  }
  const section = raw.section!;
  if (!isSection(section)) {
    throw new GuideError(`${file}: section "${section}" isn't one of ${SECTIONS.map((s) => s.id).join(', ')}`);
  }
  if (!/^-?\d+(\.\d+)?$/.test(raw.order!)) throw new GuideError(`${file}: order "${raw.order}" isn't a number`);
  const interactive = raw.interactive;
  if (interactive !== undefined && !isInteractive(interactive)) {
    throw new GuideError(`${file}: interactive "${interactive}" isn't one of ${INTERACTIVE.join(', ')}`);
  }
  const base: FrontMatter = { title: raw.title!, section, order: Number(raw.order), summary: raw.summary! };
  const withGuide: FrontMatter = interactive ? { ...base, interactive } : base;
  const data: FrontMatter = raw.prop ? { ...withGuide, prop: raw.prop } : withGuide;
  return { data, body: source.slice(m[0].length) };
}

/**
 * A page's prop must be one that has been drawn. The build passes the names
 * in web/static/props/manifest.json; a wrong one is listed with the right ones.
 */
export function propProblems(file: string, prop: string | undefined, names: readonly string[]): string[] {
  if (prop === undefined || names.includes(prop)) return [];
  return [`${file}: prop "${prop}" isn't one of ${names.join(', ')}`];
}

/** How many long-couch dividers one page shows, the build's own included. */
export const MAX_DIVIDERS = 2;

/** A heading's id: the text lowercased, spaces as hyphens, punctuation dropped. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

/** Ids for a page's headings in order; a repeated heading gets -1, -2 after it. */
export function headingIds(texts: readonly string[]): string[] {
  const used = new Set<string>();
  return texts.map((text) => {
    const base = slugify(text) || 'section';
    let id = base;
    for (let n = 1; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  });
}

export interface PageRef {
  readonly slug: string;
  readonly data: FrontMatter;
}

/** Slugs must be well formed and unique. Returns every problem found. */
export function checkSlugs(pages: readonly { readonly slug: string; readonly file: string }[]): string[] {
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const { slug, file } of pages) {
    if (!SLUG_RE.test(slug)) errors.push(`${file}: "${slug}" isn't a valid slug (lowercase letters, digits and -)`);
    const other = seen.get(slug);
    if (other) errors.push(`${file}: slug "${slug}" is already used by ${other}`);
    else seen.set(slug, file);
  }
  return errors;
}

export interface NavSection {
  readonly id: SectionId;
  readonly title: string;
  readonly pages: readonly PageRef[];
}

/** Sections in their fixed order, each page list by order then title; empty sections are left out. */
export function navSections<P extends PageRef>(pages: readonly P[]): (NavSection & { pages: readonly P[] })[] {
  return SECTIONS.map((s) => ({
    id: s.id,
    title: s.title,
    pages: pages
      .filter((p) => p.data.section === s.id)
      .sort((a, b) => a.data.order - b.data.order || a.data.title.localeCompare(b.data.title)),
  })).filter((s) => s.pages.length > 0);
}

export interface LinkedPage {
  readonly slug: string;
  /** Every heading id on the page. */
  readonly ids: ReadonlySet<string>;
  /** Every link href in the page's body. */
  readonly links: readonly string[];
}

/**
 * Links to /guides, /guides/<slug> and /guides/<slug>#<id> (and #<id> on the
 * same page) must land on a page that exists and a heading it has. Returns
 * every broken link; other links aren't checked.
 */
export function brokenLinks(pages: readonly LinkedPage[]): string[] {
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const errors: string[] = [];
  for (const page of pages) {
    for (const href of page.links) {
      const hashAt = href.indexOf('#');
      const path = hashAt < 0 ? href : href.slice(0, hashAt);
      const hash = hashAt < 0 ? '' : decodeURIComponent(href.slice(hashAt + 1));
      let target: LinkedPage | undefined;
      if (path === '') target = page;
      else if (path === '/guides' || path === '/guides/') {
        if (hash) errors.push(`${page.slug}: link ${href} points at a heading on the guides index, which has none`);
        continue;
      } else if (path.startsWith('/guides/')) {
        const slug = path.slice('/guides/'.length).replace(/\/$/, '');
        target = bySlug.get(slug);
        if (!target) {
          errors.push(`${page.slug}: link ${href} goes to /guides/${slug}, which isn't a guide`);
          continue;
        }
      } else continue;
      if (hash && !target.ids.has(hash)) {
        errors.push(`${page.slug}: link ${href} points at #${hash}, but ${target.slug} has no heading with that id`);
      }
    }
  }
  return errors;
}
