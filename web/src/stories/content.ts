/*
 * The stories' content rules (web/stories/content/*.md), shared by the build
 * (scripts/build-stories.mjs) and its tests: the games, the front matter,
 * and the order stories are listed in. The drip emails read the same files;
 * the keys only they use are accepted here and not shown on the pages.
 * Plain functions over strings: no DOM, no Node, no Markdown parser.
 */
import { GuideError, SLUG_RE } from '../guides/content.ts';

/** The games, in the order the /stories index lists them. */
export const GAMES = [
  { id: 'n64', name: 'The N64' },
  { id: 'ssb64', name: 'Super Smash Bros.' },
  { id: 'mk64', name: 'Mario Kart 64' },
  { id: 'goldeneye', name: 'GoldenEye 007' },
  { id: 'mario-tennis', name: 'Mario Tennis' },
  { id: 'mario-golf', name: 'Mario Golf' },
  { id: 'dkr', name: 'Diddy Kong Racing' },
] as const;
export type GameId = (typeof GAMES)[number]['id'];

export const AUDIENCES = ['everyone', 'played', 'friends'] as const;
export type Audience = (typeof AUDIENCES)[number];

export interface StoryData {
  readonly title: string;
  readonly game: GameId;
  readonly audience: Audience;
  readonly order: number;
  readonly read_url: string;
  readonly read_label: string;
  readonly read_verb: string;
  /** One optional line of Markdown with a link, under the Read it link. */
  readonly more_text?: string;
  readonly play_line: string;
  readonly group_chat: string;
  /** Short 1-line teaser, shown under the title on /stories and used in drip emails. */
  readonly preview?: string;
  /** The story's spot illustration, where one fits: a drawn prop (web/static/props/manifest.json). */
  readonly prop?: string;
}

const SHOWN = [
  'title',
  'game',
  'audience',
  'order',
  'read_url',
  'read_label',
  'read_verb',
  'more_text',
  'play_line',
  'group_chat',
  'preview',
  'prop',
] as const;
/** Read by the drip emails only. */
const EMAIL_ONLY = ['preview_friend', 'nudge', 'nudge_friend'] as const;
const KEYS = [...SHOWN, ...EMAIL_ONLY] as const;
type Key = (typeof KEYS)[number];
const REQUIRED = ['title', 'game', 'audience', 'order', 'read_url', 'read_label', 'play_line', 'group_chat'] as const;

const isKey = (k: string): k is Key => KEYS.some((x) => x === k);
const isGame = (s: string): s is GameId => GAMES.some((g) => g.id === s);
const isAudience = (s: string): s is Audience => AUDIENCES.some((a) => a === s);

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const unquote = (v: string): string => {
  const q = v[0];
  return (q === '"' || q === "'") && v.length >= 2 && v.at(-1) === q ? v.slice(1, -1) : v;
};

export const gameName = (id: GameId): string => GAMES.find((g) => g.id === id)?.name ?? id;

export interface ParsedStory {
  readonly data: StoryData;
  /** Our take: the Markdown after the front matter. */
  readonly body: string;
}

/** Split a story into its front matter (`key: value` lines between `---` fences) and its take. */
export function parseStory(source: string, file: string): ParsedStory {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!m) throw new GuideError(`${file}: no front matter. Start the file with --- lines holding the story's fields.`);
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
  const need = (key: (typeof REQUIRED)[number]): string => {
    const value = raw[key];
    if (!value) throw new GuideError(`${file}: front matter is missing "${key}"`);
    return value;
  };
  for (const key of REQUIRED) need(key);
  const game = need('game');
  if (!isGame(game)) throw new GuideError(`${file}: game "${game}" isn't one of ${GAMES.map((g) => g.id).join(', ')}`);
  const audience = need('audience');
  if (!isAudience(audience)) {
    throw new GuideError(`${file}: audience "${audience}" isn't one of ${AUDIENCES.join(', ')}`);
  }
  const order = need('order');
  if (!/^-?\d+(\.\d+)?$/.test(order)) throw new GuideError(`${file}: order "${order}" isn't a number`);
  const readUrl = need('read_url');
  if (!/^https:\/\/[^\s"<>]+$/.test(readUrl)) {
    throw new GuideError(`${file}: read_url "${readUrl}" isn't an https:// link`);
  }
  const data: Mutable<StoryData> = {
    title: need('title'),
    game,
    audience,
    order: Number(order),
    read_url: readUrl,
    read_label: need('read_label'),
    read_verb: raw.read_verb || 'Read it',
    play_line: need('play_line'),
    group_chat: need('group_chat'),
  };
  if (raw.more_text) data.more_text = raw.more_text;
  if (raw.preview) data.preview = raw.preview;
  if (raw.prop) data.prop = raw.prop;
  const body = source.slice(m[0].length);
  if (!body.trim()) throw new GuideError(`${file}: no take. Write 2 to 4 sentences after the front matter.`);
  return { data, body };
}

/** Slugs must be well formed and unique. Returns every problem found. */
export function checkStorySlugs(stories: readonly { readonly slug: string; readonly file: string }[]): string[] {
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const { slug, file } of stories) {
    if (!SLUG_RE.test(slug)) errors.push(`${file}: "${slug}" isn't a valid slug (lowercase letters, digits and -)`);
    const other = seen.get(slug);
    if (other) errors.push(`${file}: slug "${slug}" is already used by ${other}`);
    else seen.set(slug, file);
  }
  return errors;
}

export interface StoryRef {
  readonly slug: string;
  readonly data: StoryData;
}

export interface GameGroup<S extends StoryRef> {
  readonly id: GameId;
  readonly name: string;
  readonly stories: readonly S[];
}

/** Games in their fixed order, each story list by order then title; games with no stories are left out. */
export function gameGroups<S extends StoryRef>(stories: readonly S[]): GameGroup<S>[] {
  return GAMES.flatMap((g) => {
    const mine = stories
      .filter((s) => s.data.game === g.id)
      .sort((a, b) => a.data.order - b.data.order || a.data.title.localeCompare(b.data.title));
    return mine.length ? [{ id: g.id, name: g.name, stories: mine }] : [];
  });
}

/** The first sentence of some plain text: a page's meta description. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = /^.+?[.!?](?=\s+[A-Z“"'(]|$)/.exec(flat);
  return m ? m[0] : flat;
}

/** What Copy for the group chat puts on the clipboard. */
export const groupChatText = (data: StoryData, slug: string): string =>
  `${data.group_chat} longcouch.com/stories/${slug}`;
