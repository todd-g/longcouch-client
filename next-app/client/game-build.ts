// Rolling deploys: every page in a room loads the same game build (the host's,
// or the running match's). A tab on another build moves to the room's build at
// /g/<build>/play.html, keeping its query (room, name, spectate) and #invite
// grant. The member credential is in sessionStorage, so the seat is kept too.

const FOLLOW_KEY = 'lc-build-follows';
const FOLLOW_LIMIT = 3;
const FOLLOW_WINDOW_MS = 60_000;

type Storage = { get(store: string, key: string): string | null; set(store: string, key: string, value: string): void };

export function buildPath(build: string) {
  return `/g/${build}/play.html`;
}

const RETRY_MS = 5_000;
const RETRIES = 6;

/**
 * Moves this tab to the room's build when it differs and is served; true when
 * leaving. `latest` reads the room's pin now, so a pin that changed while the
 * build was checked is not followed.
 */
export async function followBuild(
  pinned: unknown,
  own: string | undefined,
  storage: Storage | undefined,
  latest: () => unknown,
  attempt = 0,
): Promise<boolean> {
  if (typeof pinned !== 'string' || !/^[0-9a-f]{16}$/.test(pinned) || !own || pinned === own) return false;
  if (latest() !== pinned) return false;
  // A room whose host keeps changing builds shouldn't bounce a tab forever.
  const now = Date.now();
  let recent: number[] = [];
  try {
    recent = JSON.parse(storage?.get('sessionStorage', FOLLOW_KEY) || '[]');
  } catch {}
  recent = recent.filter((time) => now - time < FOLLOW_WINDOW_MS);
  if (recent.length >= FOLLOW_LIMIT) {
    console.warn('[game-build] not following', pinned, ': followed too often');
    return false;
  }
  let status = 0;
  try {
    status = (await fetch(buildPath(pinned), { method: 'HEAD', cache: 'no-store' })).status;
  } catch (error) {
    console.warn('[game-build] checking room build', pinned, error);
  }
  if (latest() !== pinned) return false;
  if (status !== 200) {
    // 404: this deployment doesn't serve that build. Anything else may pass.
    if (status === 404 || attempt >= RETRIES) {
      console.warn('[game-build] room build', pinned, 'is not served here (' + status + ')');
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    return followBuild(pinned, own, storage, latest, attempt + 1);
  }
  storage?.set('sessionStorage', FOLLOW_KEY, JSON.stringify([...recent, now]));
  console.info('[game-build] following the room from', own, 'to', pinned);
  location.replace(buildPath(pinned) + location.search + location.hash);
  return true;
}
