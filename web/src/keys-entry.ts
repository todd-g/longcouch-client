/*
 * The keyboard guide bundle (web/static/dist/keys-guide.js), exposed as
 * window.KNKeys: the /keys page mounts the guide on [data-keys-guide], the
 * room opens it as a helper dialog (play.js), and mounts the lobby's controls
 * check (mountCheck, keys/check.ts) in "Your controls".
 */
import { mountCheck } from './keys/check.ts';
import { mountGuide } from './keys/guide.ts';
import { openHelper } from './keys/helper.ts';
import { suggestedLayout } from './keys/layouts.ts';
import { axisName, buttonName, detectFamily } from './pads/families.ts';

/** A controller's own names for its buttons and sticks, for the controller panel's mapping (controller-settings.js). */
const padNames = { detectFamily, buttonName, axisName };

export const KNKeys = { mountGuide, mountCheck, openHelper, suggestedLayout, padNames };

declare global {
  interface Window {
    KNKeys: typeof KNKeys;
  }
}
window.KNKeys = KNKeys;

const mountPage = (): void => {
  const root = document.querySelector<HTMLElement>('[data-keys-guide]');
  if (root) mountGuide(root, { list: root.dataset.keysGuide === 'list' });
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountPage, { once: true });
else mountPage();
