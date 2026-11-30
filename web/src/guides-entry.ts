/*
 * The guides bundle (web/static/dist/guides.js), exposed as window.KNGuides.
 * On the /guides pages it runs the Menu button and "On this page"; in the
 * room (play.html) play.js calls configure() with its hooks and the guides
 * open as a dialog over the game, from Guides and the "?" buttons. On the
 * front door, help links with data-answer open one answer (answer.ts).
 */
import { openAnswer, wireAnswerLinks } from './guides/answer.ts';
import { closeGuides, configureRoom, openGuides, wireHelpLinks } from './guides/modal.ts';
import { initPage } from './guides/page.ts';

export const KNGuides = {
  configure: configureRoom,
  open: openGuides,
  close: closeGuides,
  openAnswer,
};

declare global {
  interface Window {
    KNGuides: typeof KNGuides;
  }
}
window.KNGuides = KNGuides;
wireHelpLinks();
wireAnswerLinks();

const start = (): void => {
  if (document.body.classList.contains('gd')) initPage();
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
