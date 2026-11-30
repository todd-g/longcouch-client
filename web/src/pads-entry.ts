/*
 * The controller guide bundle (web/static/dist/pad-guide.js), exposed as
 * window.KNPads: /guides/controller mounts the guide on [data-pad-guide];
 * the room's guides dialog loads this file and mounts it with { slot }.
 * It needs gamepad-manager.js (and what that needs) loaded first, and
 * switch2-usb.js for the Switch 2 Pro's Connect button.
 */
import { mountPadGuide } from './pads/guide.ts';

export const KNPads = { mountPadGuide };

declare global {
  interface Window {
    KNPads: typeof KNPads;
  }
}
window.KNPads = KNPads;

const mountPage = (): void => {
  const root = document.querySelector<HTMLElement>('[data-pad-guide]');
  if (root) mountPadGuide(root);
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountPage, { once: true });
else mountPage();
