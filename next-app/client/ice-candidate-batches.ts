import type { FunctionArgs } from 'convex/server';
import type { api } from '../convex/_generated/api';

type Packet = FunctionArgs<typeof api.signals.sendCandidates>;
type Route = Omit<Packet, 'items'>;
type Item = Packet['items'][number];
type Reply = { error: string | null; results: (string | null)[] };
type Pending = { item: Item; resolve: (reply: { error: string | null }) => void; reject: (error: unknown) => void };
type Batch = { route: Route; rows: Pending[]; timer: ReturnType<typeof setTimeout> };

export class IceCandidateBatches {
  private pending = new Map<string, Batch>();
  constructor(private deliver: (packet: Packet) => Promise<Reply>) {}

  add(route: Route, item: Item) {
    let batch = this.pending.get(route.target);
    if (batch && (batch.route.auth !== route.auth || batch.route.matchId !== route.matchId)) {
      this.flush(route.target);
      batch = undefined;
    }
    if (!batch) {
      batch = { route, rows: [], timer: setTimeout(() => this.flush(route.target), 12) };
      this.pending.set(route.target, batch);
    }
    const rows = batch.rows;
    const result = new Promise<{ error: string | null }>((resolve, reject) => rows.push({ item, resolve, reject }));
    if (batch.rows.length === 8) this.flush(route.target);
    return result;
  }

  flush(target: string) {
    const batch = this.pending.get(target);
    if (!batch) return;
    this.pending.delete(target);
    clearTimeout(batch.timer);
    void this.deliver({ ...batch.route, items: batch.rows.map((row) => row.item) }).then(
      ({ error, results }) =>
        batch.rows.forEach((row, i) =>
          row.resolve({ error: error ?? (i < results.length ? results[i] : 'Incomplete candidate response') }),
        ),
      (error) => batch.rows.forEach((row) => row.reject(error)),
    );
  }

  flushAll() {
    for (const target of this.pending.keys()) this.flush(target);
  }

  close() {
    for (const batch of this.pending.values()) {
      clearTimeout(batch.timer);
      for (const row of batch.rows) row.resolve({ error: 'Room session unavailable' });
    }
    this.pending.clear();
  }
}
