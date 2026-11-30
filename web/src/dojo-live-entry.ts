import { mountLive } from './dojo/live/page.ts';

// The dojo's channel, /dojo/live (web/dojo-live.html).
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountLive, { once: true });
else mountLive();
