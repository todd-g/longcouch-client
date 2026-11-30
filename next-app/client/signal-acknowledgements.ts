import type { Id } from '../convex/_generated/dataModel';

export class SignalAcknowledgements {
  private pending = new Map<Id<'signals'>, number>();
  private timer?: ReturnType<typeof setTimeout>;
  private sending = false;
  private closed = false;
  private retryMs = 100;

  constructor(private acknowledge: (ids: Id<'signals'>[]) => Promise<unknown>) {}

  add(id: Id<'signals'>, expiresAt: number) {
    if (this.closed) return;
    this.pending.set(id, expiresAt);
    this.schedule(12);
  }

  private schedule(delay: number) {
    if (this.closed || this.sending || this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, delay);
  }

  private async flush() {
    const now = Date.now();
    for (const [id, end] of this.pending) if (end <= now) this.pending.delete(id);
    const ids = [...this.pending.keys()].slice(0, 96);
    if (!ids.length) return;
    this.sending = true;
    let delay = 0;
    try {
      await this.acknowledge(ids);
      for (const id of ids) this.pending.delete(id);
      this.retryMs = 100;
    } catch (error) {
      // ACK by ID is idempotent. Retry the receipt without invoking the
      // game/voice listeners again or monopolizing the inbound delivery loop.
      delay = this.retryMs;
      this.retryMs = Math.min(2000, this.retryMs * 2);
      console.warn('[convex] signal acknowledgement:', error);
    } finally {
      this.sending = false;
      this.schedule(delay);
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.pending.clear();
  }
}
