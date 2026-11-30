// Types for scripts/build-stories.mjs, so tests/ts can build stories from fixtures.

/** Builds root/web/stories from contentDir; throws a GuideError listing every problem. */
export function buildStories(
  root: string,
  contentDir?: string,
): Promise<{ groups: { id: string; name: string; slugs: string[] }[] }>;
