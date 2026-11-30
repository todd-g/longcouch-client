import { timeoutSignal } from '../lib/timeout-signal';
import type { FunctionArgs } from 'convex/server';
import type { api } from '../convex/_generated/api';

type Grant = FunctionArgs<typeof api.diagnostics.reserve>;
type Result = Grant['results'][number];
type Entry = { seq: number; f: number; t: number; msg: string };
type Input = { seq: number; s: string; f: number; b: number; lx: number; ly: number; cx: number; cy: number };
interface Flush {
  matchId: Grant['matchId'];
  epoch?: string;
  entries?: Entry[];
  slot?: number;
  audit?: { epoch: string; entries: Input[] };
  mode?: string;
  summary?: Record<string, unknown>;
  context?: { mobile?: boolean; forkedCore?: boolean };
}
type Ack = { lastSeq?: number; auditLastSeq?: number };
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const MAX_BYTES = 262144;
const holds = new Set([
  'REPLAY-NORUN',
  'RB-INVARIANT-VIOLATION',
  'RB-LIVE-MISMATCH',
  'STEP-THREW',
  'TICK-STUCK',
  'RB-INPUT-STALL-TIMEOUT',
  'PEER-PHANTOM',
  'LOCAL-FREEZE',
]);
const encoder = new TextEncoder();

/** A log line's longest kept length. RESULT lines carry the match's timeline, so they get more room. */
export const RESULT_MAX = 32768;
export const maxMessage = (msg: string) => (msg.startsWith('RESULT ') ? RESULT_MAX : 8192);

export function summaries(entries: Entry[]) {
  let hold: string | undefined;
  const results: Result[] = [];
  for (const { msg } of entries) {
    const tag = msg
      .replace(/^\[C\] /, '')
      .split(' ', 1)[0]
      .replace(/:$/, '');
    if (!hold) {
      if (holds.has(tag)) hold = tag;
      else if (tag.startsWith('FATAL')) hold = 'FATAL';
      else if (tag.startsWith('RB-INVARIANT-')) hold = 'RB-INVARIANT-FIXUP';
      else if (tag === 'RB-CHECK' && msg.includes('MISMATCH')) hold = 'RB-CHECK-MISMATCH';
    }
    if (tag === 'RESULT' && msg.length <= RESULT_MAX && results.length < 8) {
      try {
        const parsed = JSON.parse(msg.slice(7));
        if (count(parsed.frame) && parsed.result?.game && Array.isArray(parsed.result.players)) {
          results.push({ ...parsed.result, frame: parsed.frame });
        }
      } catch {
        /* Plain text from other core versions is retained as a log entry. */
      }
    }
  }
  return { hold, results };
}

function bounded<T>(rows: T[], budget: number) {
  const output: T[] = [];
  for (const row of rows) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (size > budget) break;
    output.push(row);
    budget -= size;
  }
  return output;
}

export class DiagnosticLog {
  private busy = false;
  private sequence = 0;
  private pendingLoss = 0;
  private totalLoss = 0;
  private missedRange?: {
    match: Grant['matchId'];
    epoch?: string;
    auditEpoch?: string;
    firstSeq?: number;
    lastSeq?: number;
    auditFirstSeq?: number;
    auditLastSeq?: number;
  };
  private inputErrors = new Map<number, number>();
  private scope: Grant['matchId'] = null;

  get missingBatches() {
    return this.totalLoss;
  }

  // Ring entries and inputs are already bounded by the engine. Build and upload
  // one batch outside its tick. Overlapping flushes can read the ring again.
  flush(auth: Grant['auth'], payload: Flush, ack?: (value: Ack | null) => void) {
    if (this.busy) {
      ack?.(null);
      return;
    }
    this.busy = true;
    const run = () =>
      this.upload(auth, payload, ack)
        .catch(() => ack?.(null))
        .finally(() => {
          this.busy = false;
        });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1000 });
    else setTimeout(run, 0);
  }

  private async upload(auth: Grant['auth'], payload: Flush, ack?: (value: Ack | null) => void) {
    const { matchId, epoch, audit } = payload;
    if (this.scope !== matchId) {
      this.inputErrors.clear();
      this.scope = matchId;
    }
    const lost = this.missedRange?.match === matchId ? this.missedRange : undefined;
    const last = lost?.epoch === epoch ? (lost?.lastSeq ?? -1) : -1;
    const lastInput = lost?.auditEpoch === audit?.epoch ? (lost?.auditLastSeq ?? -1) : -1;
    const logs: Entry[] = [];
    let remaining = MAX_BYTES / 2 - 2048;
    for (const row of payload.entries ?? []) {
      if (!count(row.seq) || row.seq <= last || typeof row.msg !== 'string') continue;
      const entry = {
        seq: row.seq,
        f: Math.max(0, Math.trunc(row.f) || 0),
        t: Math.trunc(row.t) || 0,
        msg: row.msg.slice(0, maxMessage(row.msg)),
      };
      const bytes = encoder.encode(JSON.stringify(entry)).length + 1;
      if (bytes > remaining) break;
      remaining -= bytes;
      logs.push(entry);
    }
    const inputs = bounded(
      (audit?.entries ?? [])
        .filter((r) => count(r.seq) && r.seq > lastInput)
        .map(({ seq, s, f, b, lx, ly, cx, cy }) => ({ seq, s: String(s).slice(0, 16), f, b, lx, ly, cx, cy })),
      MAX_BYTES / 2 - 2048,
    );
    const hasNewEntries = logs.length > 0 || inputs.length > 0;
    if (!hasNewEntries && last === -1 && lastInput === -1) {
      ack?.(null);
      return;
    }
    const sequence = ++this.sequence;
    const summary = Object.fromEntries(
      ['desyncs', 'stalls', 'reconnects', 'frames', 'duration_sec', 'peers']
        .filter((key) => count(payload.summary?.[key]))
        .map((key) => [key, payload.summary![key]]),
    );
    const body = JSON.stringify({
      version: 1,
      sequence,
      summary,
      slot: payload.slot,
      mode: payload.mode === 'streaming' ? 'streaming' : payload.mode === 'rollback' ? 'rollback' : undefined,
      context: payload.context && { mobile: !!payload.context.mobile, forkedCore: !!payload.context.forkedCore },
      memberId: auth.memberId,
      generation: auth.generation,
      matchId,
      epoch,
      entries: logs,
      audit: { epoch: audit?.epoch, entries: inputs },
      missingBatches: this.pendingLoss || undefined,
      missingRange: lost,
    });
    const rawBytes = encoder.encode(body);
    let uploadBody: BodyInit = body;
    let contentType = 'application/json';
    let encoding: 'gzip' | undefined;
    let uploadBytes = rawBytes;
    if (typeof CompressionStream === 'function' && rawBytes.byteLength >= 1024) {
      try {
        const compressed = new Uint8Array(
          await new Response(new Blob([rawBytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
        );
        if (compressed.byteLength > 0 && compressed.byteLength < rawBytes.byteLength) {
          uploadBytes = compressed;
          uploadBody = compressed;
          contentType = 'application/gzip';
          encoding = 'gzip';
        }
      } catch {
        // Fall back to uncompressed JSON if browser CompressionStream fails.
      }
    }
    const bytes = uploadBytes.byteLength;
    const contentHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', uploadBytes)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('');
    const { hold: signal, results } = summaries(logs);
    const slot = payload.slot ?? -1;
    const oor =
      (this.inputErrors.get(slot) ?? 0) +
      logs.filter((r) => r.msg.replace(/^\[C\] /, '').startsWith('INPUT-OOR ')).length;
    this.inputErrors.set(slot, oor);
    const hold = signal ?? (oor >= 20 ? 'INPUT-OOR-STORM' : undefined);
    // A full engine flush may consist entirely of the previously dropped range.
    // Once we store its gap marker, advance past it so later ring entries can flow.
    const cursor = {
      lastSeq: logs.at(-1)?.seq ?? (last >= 0 ? last : undefined),
      auditLastSeq: inputs.at(-1)?.seq ?? (lastInput >= 0 ? lastInput : undefined),
    };
    for (let n = 0; n < 3; n++) {
      try {
        const grant = await fetch('/api/diagnostics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            auth,
            matchId,
            sequence,
            bytes,
            contentHash,
            hold,
            results,
            ...(encoding ? { encoding } : {}),
          }),
          signal: timeoutSignal(7000),
        });
        if (!grant.ok) {
          if ([400, 401, 403].includes(grant.status)) break;
          throw Error('Grant unavailable');
        }
        const { uploadUrl } = await grant.json();
        const uploaded = await fetch(uploadUrl, {
          method: 'PUT',
          // Blob takes the type from the pathname (.json) unless X-Content-Type
          // names it, and the grant allows only the type we asked for.
          headers: { 'Content-Type': contentType, 'X-Content-Type': contentType },
          body: uploadBody,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: timeoutSignal(10000),
        });
        if (!uploaded.ok) throw Error('Upload unavailable');
        this.pendingLoss = 0;
        this.missedRange = undefined;
        ack?.(cursor);
        return;
      } catch {
        if (n < 2) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** n));
      }
    }
    if (hasNewEntries) {
      this.totalLoss++;
      this.pendingLoss++;
      this.missedRange = {
        match: matchId,
        epoch,
        auditEpoch: audit?.epoch,
        firstSeq: last >= 0 ? lost?.firstSeq : logs[0]?.seq,
        auditFirstSeq: lastInput >= 0 ? lost?.auditFirstSeq : inputs[0]?.seq,
        ...cursor,
      };
    }
    ack?.(null);
  }
}
