/*
 * The stories bundle (web/static/dist/stories.js): on the /stories pages,
 * the Copy for the group chat button. The pages live under the strict CSP,
 * so this is a file, not an inline script.
 */
import { initStoryPage } from './stories/page.ts';

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initStoryPage, { once: true });
else initStoryPage();
