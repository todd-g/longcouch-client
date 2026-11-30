import { mountDojo } from './dojo/ui/page.ts';

// The dojo screen, /dojo (web/dojo.html). Loads after dist/dojo-game.js, which
// sets window.KNDojoGame when the game side is present.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountDojo, { once: true });
else mountDojo();
