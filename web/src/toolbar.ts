/** The game engines keep their detailed reports; the bar shows a brief status. */
export function setToolbarStatus(message: string): void {
  const status = document.getElementById('toolbar-status');
  if (!status) return;
  let text = message.replace(/^[🟢🔴🟡]\s*/u, '').replace(/\.{3}/g, '…');
  let state = 'waiting';
  if (/game on|connected.*streaming/i.test(text)) {
    text = 'Playing';
    state = 'playing';
  } else if (/refocus controls/i.test(text)) {
    text = 'Click game to use controls';
    state = 'attention';
  } else if (/spectating/i.test(text)) {
    text = 'Watching';
    state = 'playing';
  } else if (/failed|error|mismatch|timed out|no peer connection/i.test(text)) {
    state = 'error';
  } else if (/running solo/i.test(text)) {
    text = 'Playing solo';
    state = 'playing';
  } else if (/reconnect|retrying|retry in/i.test(text)) {
    text = /resync/i.test(text) ? 'Reconnecting · syncing' : 'Reconnecting';
    state = 'attention';
  } else if (/unstable|stalled|disconnected|dropped/i.test(text)) {
    state = 'attention';
  } else if (/syncing/i.test(text)) {
    text = 'Syncing';
  } else if (/connecting to players/i.test(text)) {
    text = 'Connecting';
  } else if (/connected to /i.test(text)) {
    text = 'Connected';
  } else if (/booting emulator|loading emulator/i.test(text)) {
    text = 'Loading';
  }
  status.textContent = text;
  status.title =
    text === 'Playing' ? 'Connected · Game running' : text === 'Watching' ? 'Connected · Watching game' : message;
  status.dataset.state = state;
}

interface CrestOptions {
  name: string;
  year: number | undefined;
  initials?: string | null;
  colors: string[];
  size: number;
}

interface RoomBrand {
  colors: string[];
  year: number | undefined;
  initials: string | null;
}

/** A Clubhouse room's look, as its door page (front/gate/door.js) or home remembered it. */
function readRoomBrand(roomId: string): RoomBrand {
  try {
    const cached: unknown = JSON.parse(localStorage.getItem(`lc-room:${roomId}`) || 'null');
    const colors =
      typeof cached === 'object' && cached && 'colors' in cached && Array.isArray(cached.colors)
        ? cached.colors.filter((color): color is string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))
        : [];
    const year =
      typeof cached === 'object' && cached && 'est_year' in cached && typeof cached.est_year === 'number'
        ? cached.est_year
        : undefined;
    const initials =
      typeof cached === 'object' && cached && 'initials' in cached && typeof cached.initials === 'string'
        ? cached.initials
        : null;
    return { colors, year, initials };
  } catch {
    // A direct game link can reach the room before its door page has been seen.
    return { colors: [], year: undefined, initials: null };
  }
}

declare global {
  interface Window {
    N65Crest?: { svg(options: CrestOptions): string };
  }
}

/**
 * The room's name in the toolbar. `brandedRoomId` is a Clubhouse room's id:
 * it then wears the same cached colours and crest as its front door.
 */
export function setToolbarRoom(brandedRoomId: string | null, name: string): void {
  const room = document.getElementById('toolbar-room');
  if (!room) return;
  room.replaceChildren();
  room.classList.toggle('is-crew', !!brandedRoomId);
  room.title = brandedRoomId ? name : `Room ${name}`;
  if (brandedRoomId) {
    const { colors, year, initials } = readRoomBrand(brandedRoomId);
    room.style.setProperty('--crew-primary', colors[0] || '#8771bc');
    room.style.setProperty('--crew-secondary', colors[1] || '#b7a1e4');
    if (window.N65Crest) {
      const crest = document.createElement('img');
      crest.src = `data:image/svg+xml,${encodeURIComponent(window.N65Crest.svg({ name, year, initials, colors, size: 28 }))}`;
      crest.alt = '';
      crest.className = 'toolbar-crew-crest';
      room.append(crest);
    }
  }
  const label = document.createElement('span');
  label.className = 'toolbar-room-name';
  label.textContent = name;
  room.append(label);
}

export const toolbar = { setStatus: setToolbarStatus, setRoom: setToolbarRoom };
