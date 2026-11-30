/*
 * The room's buttons and icons as the guides show them, so a step can say
 * "click :icon[more]: in the bar under the game" and the reader sees the
 * same thing they're looking for. Used by scripts/build-guides.mjs:
 *
 *   [[Invite]]       a chip drawn like the room's buttons, with that label
 *   :icon[more]:     one of ICONS below; an unknown name stops the build
 *
 * Each icon is copied from where players meet it, so it looks the same:
 * the toolbar's ⋯ (play.html #toolbar-more), the "?" help buttons
 * (.help-q), the player list's input-type emoji (play.js
 * updatePlayerList), the guides dialog's × (modal.ts), and the toolbar's
 * mic and camera masks (play.css --icon-mic, --icon-cam). The picture is
 * aria-hidden; a visually hidden label says what it is. Styles: guides.css
 * (.g-ui, .g-icon).
 */

export interface GuideIcon {
  /** What a screen reader hears in place of the picture. */
  readonly label: string;
  /** How it's drawn: a toolbar button, the round "?", a bare emoji, the dialog's close box. */
  readonly look: 'button' | 'help' | 'emoji' | 'close';
  /** The character players see, or an SVG path (24×24) for a masked icon. */
  readonly glyph?: string;
  readonly path?: string;
}

export const ICONS = {
  more: { label: 'More options', look: 'button', glyph: '⋯' },
  help: { label: 'Help', look: 'help', glyph: '?' },
  gamepad: { label: 'Gamepad', look: 'emoji', glyph: '🎮' },
  keyboard: { label: 'Keyboard', look: 'emoji', glyph: '⌨️' },
  close: { label: 'Close', look: 'close', glyph: '×' },
  mic: {
    label: 'Microphone',
    look: 'button',
    path: 'M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z',
  },
  cam: {
    label: 'Camera',
    look: 'button',
    path: 'M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z',
  },
} as const satisfies Record<string, GuideIcon>;

export type IconName = keyof typeof ICONS;

export const isIconName = (name: string): name is IconName => Object.hasOwn(ICONS, name);

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** `:icon[name]:` as HTML, or null for a name that isn't in ICONS. */
export function iconHtml(name: string): string | null {
  if (!isIconName(name)) return null;
  const icon: GuideIcon = ICONS[name];
  const face = icon.path
    ? `<svg class="g-icon-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="${icon.path}"/></svg>`
    : `<span class="g-icon-face" aria-hidden="true">${esc(icon.glyph ?? '')}</span>`;
  return `<span class="g-icon" data-icon="${name}" data-look="${icon.look}">${face}<span class="g-sr">${esc(icon.label)}</span></span>`;
}

/** `[[Label]]` as HTML: a chip that looks like the room's button with that label. */
export function chipHtml(label: string): string {
  return `<span class="g-ui">${esc(label)}</span>`;
}
