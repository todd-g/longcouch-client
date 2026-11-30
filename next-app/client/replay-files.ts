import { timeoutSignal } from '../lib/timeout-signal';
import type { FunctionArgs } from 'convex/server';
import type { api } from '../convex/_generated/api';

type Auth = FunctionArgs<typeof api.diagnostics.reserveFile>['auth'];
export interface ReplayFile {
  matchId: string;
  kind: 'state' | 'save';
  /** SHA-256 of `data`, as REPLAY-START logged it. */
  sha256: string;
  data: Uint8Array;
}
export type ReplayFileResult = { status: 'stored' | 'exists'; bytes?: number } | { status: 'failed' | 'refused' };

const gzip = async (data: Uint8Array) =>
  new Uint8Array(
    await new Response(new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
  );
const idle = () =>
  new Promise<void>((resolve) =>
    typeof requestIdleCallback === 'function'
      ? requestIdleCallback(() => resolve(), { timeout: 2000 })
      : setTimeout(resolve, 0),
  );

/**
 * The engine's 'replay-file' (REPLAY-START in netplay-rollback.js): the host's
 * starting state and cartridge save, gzipped and kept once per hash in the
 * private diagnostics store (/api/diagnostics/file, which checks the bytes
 * against the hash). One file at a time, in idle time, never retried past a
 * short backoff; the game never waits on it.
 */
export class ReplayFiles {
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * Gzipped sizes of files this page already sent or found stored. A host
   * starts every match of a ROM from the same state, so later matches ask
   * with the known size (each match still records that it uses the file)
   * and gzip several megabytes again only if the store no longer has it.
   */
  private sizes = new Map<string, number>();

  store(auth: Auth, file: ReplayFile, done?: (result: ReplayFileResult) => void) {
    this.queue = this.queue.then(() =>
      this.upload(auth, file)
        .catch((): ReplayFileResult => ({ status: 'failed' }))
        .then((result) => done?.(result)),
    );
  }

  private async upload(auth: Auth, file: ReplayFile): Promise<ReplayFileResult> {
    if (!(file.data instanceof Uint8Array) || !/^[a-f0-9]{64}$/.test(file.sha256)) return { status: 'refused' };
    await idle();
    const known = this.sizes.get(file.sha256);
    let body: Uint8Array | null = known === undefined ? await gzip(file.data) : null;
    const size = () => body?.length ?? known!;
    const meta = { auth, matchId: file.matchId, kind: file.kind, sha256: file.sha256 };
    for (let n = 0; n < 3; n++) {
      if (n) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** n));
      try {
        // Ask first: most starts reuse a state the store already has.
        const ask = await fetch('/api/diagnostics/file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...meta, bytes: size() }),
          signal: timeoutSignal(10000),
        });
        if ([400, 403, 413].includes(ask.status)) return { status: 'refused' };
        if (!ask.ok) continue;
        if ((await ask.json()).status === 'exists') {
          this.sizes.set(file.sha256, size());
          return { status: 'exists' };
        }
        body ??= await gzip(file.data);
        const sent = await fetch('/api/diagnostics/file', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/gzip', 'X-Replay-File': JSON.stringify(meta) },
          body: body as BodyInit,
          signal: timeoutSignal(60000),
        });
        if ([400, 403, 413].includes(sent.status)) return { status: 'refused' };
        if (!sent.ok) continue;
        const reply = await sent.json();
        this.sizes.set(file.sha256, body.length);
        return reply.status === 'stored' ? { status: 'stored', bytes: body.length } : { status: 'exists' };
      } catch {
        /* Retried below; the match goes on either way. */
      }
    }
    return { status: 'failed' };
  }
}
