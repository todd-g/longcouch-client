/**
 * Video chat's connection rules and its "can't connect" copy (KNCore.voiceChat),
 * for static/voice.js, which owns the connections, and static/faces.js.
 *
 * Chat uses the ICE list the game got from POST /ice-servers, TURN included,
 * with the usual policy ('all'): ICE tries direct paths first and relays only
 * when nothing direct works. The list is asked for once per admission (on load,
 * on reload and on a rejoin after a signaling drop), never by chat, since
 * issuing TURN credentials is budgeted per member (next-app/convex/rooms.ts
 * TURN_LIMITS). Its credentials last an hour, so past that a rebuilt chat
 * connection leaves the relay out and goes direct only, as it did before.
 *
 * `?forceRelay=1` (KN_CONFIG.forceRelay, as for the game) makes chat relay only.
 */

/** One ICE server entry, as /ice-servers answers it. */
export interface IceEntry {
  readonly urls?: string | readonly string[];
  readonly url?: string;
  readonly username?: string;
  readonly credential?: string;
}

export interface ChatIceConfig {
  readonly iceServers: IceEntry[];
  readonly iceTransportPolicy: 'all' | 'relay';
  readonly bundlePolicy: 'max-bundle';
}

/** How long TURN credentials from /ice-servers work (its ttl). */
export const TURN_CREDENTIAL_MS = 60 * 60_000;

/** A friend chat hasn't reached this long counts as "can't connect", even before a failure. */
export const TROUBLE_AFTER_MS = 15_000;

const STUN = /^stuns?:/i;
const TURN = /^turns?:/i;

/**
 * The ICE servers and policy for a new chat connection.
 *
 * - `list`: the newest /ice-servers answer (null before it arrives).
 * - `receivedAt`: when it arrived (ms); past TURN_CREDENTIAL_MS its TURN entries
 *   are left out. Unknown: kept.
 * - `fallback`: used when the list has nothing usable.
 *
 * A TURN URL without a username and credential is dropped: the browser refuses
 * to build a connection with one.
 */
export function chatIceConfig(
  list: readonly IceEntry[] | null | undefined,
  opts: {
    readonly receivedAt?: number | null;
    readonly now: number;
    readonly forceRelay?: boolean;
    readonly fallback: readonly IceEntry[];
  },
): ChatIceConfig {
  const fresh = opts.receivedAt == null || opts.now - opts.receivedAt < TURN_CREDENTIAL_MS;
  const pick = (entries: readonly IceEntry[] | null | undefined): IceEntry[] =>
    (Array.isArray(entries) ? entries : []).flatMap((entry: IceEntry) => {
      if (!entry || typeof entry !== 'object') return [];
      const raw = entry.urls ?? entry.url ?? [];
      const urls = (typeof raw === 'string' ? [raw] : Array.from(raw)).map(String);
      const stun = urls.filter((u) => STUN.test(u));
      const { username, credential } = entry;
      const turn =
        fresh && typeof username === 'string' && typeof credential === 'string'
          ? [{ urls: urls.filter((u) => TURN.test(u)), username, credential }]
          : [];
      const out: IceEntry[] = [];
      if (stun.length) out.push({ urls: stun });
      for (const relay of turn) if (relay.urls.length) out.push(relay);
      return out;
    });
  const chosen = pick(list);
  return {
    iceServers: chosen.length ? chosen : pick(opts.fallback),
    iceTransportPolicy: opts.forceRelay ? 'relay' : 'all',
    bundlePolicy: 'max-bundle',
  };
}

/**
 * Is chat with this friend in trouble? Not while connected; otherwise after
 * its first failed attempt, or once it has been trying TROUBLE_AFTER_MS.
 * `tryingSince`: when this friend's first not-yet-connected attempt began (0: none).
 */
export function chatTrouble(peer: {
  readonly connected: boolean;
  readonly failures: number;
  readonly tryingSince: number;
  readonly now: number;
}): boolean {
  if (peer.connected) return false;
  if (peer.failures > 0) return true;
  return peer.tryingSince > 0 && peer.now - peer.tryingSince >= TROUBLE_AFTER_MS;
}

/** "Dee", "Dee and Sam", "Dee, Sam and Ali". */
export function nameList(names: readonly string[]): string {
  const clean = names.map((n) => String(n || '').trim() || 'Player');
  if (clean.length <= 1) return clean[0] ?? '';
  return `${clean.slice(0, -1).join(', ')} and ${clean[clean.length - 1]}`;
}

/** On the friend's camera tile, where their video would be. */
export const tileTrouble = (name: string) => ({
  title: `Can't connect video with ${nameList([name])}`,
  detail: 'The game still works. Trying again…',
});

/** In the video chat bar's note (#voice-note); '' when nobody's in trouble. */
export const noteTrouble = (names: readonly string[]): string =>
  names.length
    ? `Can't connect video with ${nameList(names)}. The game still works. ` +
      'Their network or yours may block video calls (some work and school networks do).'
    : '';

export const voiceChat = { chatIceConfig, chatTrouble, nameList, tileTrouble, noteTrouble };
