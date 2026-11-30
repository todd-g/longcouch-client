// window.N65Crest (static/crest.js) is typed in toolbar.ts.

/**
 * The loading screen in a room with a sign (a Clubhouse room): its crest,
 * name and Established year, small, beside everyone's faces (faces.js), and
 * its two colors in the background and the tip's accent. A room without a
 * sign keeps the plain loading screen.
 *
 * play.js says the sign whenever the room's info changes (renderLobbyRoom),
 * so it's in place before a game starts: KNCore.loadingRoom(sign | null).
 */

export interface LoadingRoomSign {
  readonly name: string;
  readonly est_year?: number | null;
  readonly initials?: string | null;
  readonly colors?: readonly string[];
}

const HEX = /^#[0-9a-f]{6}$/i;
// crest.js's own default, for a sign that came without colors.
const DEFAULT_COLORS = ['#e5484d', '#f5c518'] as const;
const CREST_PX = 32;

const luminance = (hex: string): number => {
  const channel = (i: number): number => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

let shown = '';

export function loadingRoom(sign: LoadingRoomSign | null | undefined): void {
  const loading = document.getElementById('game-loading');
  const who = document.getElementById('game-loading-who');
  const crest = window.N65Crest;
  if (!loading || !who) return;

  const name = typeof sign?.name === 'string' ? sign.name.trim() : '';
  const given = (sign?.colors ?? []).filter((c) => typeof c === 'string' && HEX.test(c));
  const colors = [given[0] ?? DEFAULT_COLORS[0], given[1] ?? given[0] ?? DEFAULT_COLORS[1]] as const;
  const year = Number.isInteger(sign?.est_year) && Number(sign?.est_year) > 0 ? Number(sign?.est_year) : null;
  const initials = typeof sign?.initials === 'string' ? sign.initials : null;
  const on = !!name && !!crest;
  const key = on ? JSON.stringify([name, year, initials, colors]) : '';
  if (key === shown) return;
  shown = key;

  let el = document.getElementById('game-loading-room');
  if (!on || !crest) {
    el?.remove();
    delete loading.dataset.room;
    for (const prop of ['--room-main', '--room-trim', '--room-accent']) loading.style.removeProperty(prop);
    return;
  }

  if (!el) {
    el = document.createElement('div');
    el.id = 'game-loading-room';
    el.className = 'game-loading-room';
    who.prepend(el); // before the faces
  }
  const template = document.createElement('template');
  template.innerHTML = crest.svg({ name, year: undefined, initials, colors: [...colors], size: CREST_PX });
  const svg = template.content.firstElementChild;
  svg?.setAttribute('aria-hidden', 'true');
  const words = document.createElement('span');
  words.className = 'game-loading-room-text';
  const title = document.createElement('span');
  title.className = 'game-loading-room-name';
  title.textContent = name;
  words.append(title);
  if (year) {
    const est = document.createElement('span');
    est.className = 'game-loading-room-est';
    est.textContent = `Est. ${year}`;
    words.append(est);
  }
  el.replaceChildren(...(svg ? [svg] : []), words);

  loading.dataset.room = '1';
  loading.style.setProperty('--room-main', colors[0]);
  loading.style.setProperty('--room-trim', colors[1]);
  // The tip's kicker is small text on the dark screen: the lighter color.
  loading.style.setProperty('--room-accent', luminance(colors[0]) >= luminance(colors[1]) ? colors[0] : colors[1]);
}
