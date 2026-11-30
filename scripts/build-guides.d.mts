// Types for scripts/build-guides.mjs, so tests/ts can build guides from fixtures.
import type { GuidesData } from '../web/src/guides/modal.ts';

/** Builds root/web/guides and root/web/static/dist/guides.json from contentDir; throws a GuideError listing every problem. */
export function buildGuides(root: string, contentDir?: string): Promise<GuidesData>;

/** The drawn props a page's `prop:` may name (web/static/props/manifest.json), sorted. */
export const PROP_NAMES: string[];
