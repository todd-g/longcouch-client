import { timeoutSignal } from '../lib/timeout-signal';
import type { ConvexClient } from 'convex/browser';
import type { FunctionArgs } from 'convex/server';
import { api } from '../convex/_generated/api';

type Auth = FunctionArgs<typeof api.rooms.view>['auth'];
type Notice = { name: string; reason: string; at: number };
type Ack = (...args: any[]) => void;

const page = window as Window & {
  KNState?: { uploadToken?: string | null; boardFrame?: boolean };
  KNCapture?: { allowed?: () => boolean };
};

// A diagnostic screenshot at most this often per page (legacy captured every
// ~5 s; the board frame of a listed room's host still refreshes at that rate).
export const DIAGNOSTIC_SCREENSHOT_MS = 12_000;

/**
 * The play page's telemetry over Convex: the room-scoped upload token that
 * shared.js (KNEvent → /api/client-event), the rollback engine's session-log
 * fallback read from KNState.uploadToken, gameplay
 * screenshots and board frames, and "not set up" notices for the host.
 */
export class Telemetry {
  private stopNotices?: () => void;
  private seen = new Set<string>();
  private uploading = false;
  private lastDiagnostic = 0;
  private generation = 0;

  /** Called once per admission; resolves when the upload token is bound (or failed). */
  async start(client: ConvexClient, auth: Auth, dispatch: (event: string, data: unknown) => void) {
    this.stop();
    const generation = ++this.generation;
    this.stopNotices = client.onUpdate(api.gameplaySupport.notices, { auth }, (rows) => {
      if (generation !== this.generation) return;
      const first = this.seen.size === 0;
      for (const row of rows as Notice[]) {
        const key = row.name + '\0' + row.at;
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        // Reports already there when this page arrived are old news.
        if (!first) dispatch('not-set-up', { name: row.name, reason: row.reason });
      }
      if (first) this.seen.add('\0');
    });
    const token = crypto.randomUUID() + crypto.randomUUID().replaceAll('-', '');
    try {
      const granted = await client.mutation(api.gameplaySupport.grantTelemetry, { auth, token });
      if (granted && generation === this.generation && page.KNState) page.KNState.uploadToken = token;
      else if (!granted) console.warn('[convex] telemetry token refused');
    } catch (err) {
      console.warn('[convex] telemetry token:', err instanceof Error ? err.message : err);
    }
  }

  stop() {
    this.generation++;
    this.stopNotices?.();
    this.stopNotices = undefined;
    this.seen.clear();
    if (page.KNState) page.KNState.uploadToken = null;
  }

  reportNotSetUp(client: ConvexClient, auth: Auth, data: Record<string, unknown>, ack?: Ack) {
    if (data.reason !== 'no-file' && data.reason !== 'version') {
      ack?.('Invalid reason');
      return;
    }
    void client
      .mutation(api.gameplaySupport.reportNotSetUp, { auth, reason: data.reason })
      .then((error) => ack?.(error))
      .catch((err) => ack?.(err.message));
  }

  /** 'game-screenshot' {matchId, slot, frame, data}: private diagnostics, and the board frame for a listed host. */
  screenshot(auth: Auth, data: Record<string, unknown>, ack?: Ack) {
    if (page.KNCapture?.allowed?.() !== true) {
      ack?.('Screenshot disabled');
      return;
    }
    const board = page.KNState?.boardFrame === true;
    const now = Date.now();
    const diagnostic = now - this.lastDiagnostic >= DIAGNOSTIC_SCREENSHOT_MS;
    if (this.uploading || (!board && !diagnostic) || typeof data.data !== 'string' || !data.matchId) {
      ack?.('Screenshot skipped');
      return;
    }
    if (diagnostic) this.lastDiagnostic = now;
    this.uploading = true;
    void fetch('/api/game-screenshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auth,
        matchId: data.matchId,
        slot: data.slot,
        frame: data.frame,
        data: data.data,
        diagnostic,
      }),
      signal: timeoutSignal(10000),
    })
      .then((res) => ack?.(res.ok ? null : 'Screenshot not stored'))
      .catch((err) => ack?.(err.message))
      .finally(() => {
        this.uploading = false;
      });
  }
}
