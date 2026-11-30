import type { FunctionArgs } from 'convex/server';
import type { api } from '../convex/_generated/api';

type Args = FunctionArgs<typeof api.rooms.command>;
type Command = Pick<Args, 'event' | 'commandId' | 'matchId' | 'data'>;
type Entry = { command: Command; cursor: number; expires: number };
const durable = new Set(['start-game', 'end-game', 'claim-slot', 'release-slot']);

// Per-tab and per-member, so a new visit to a reused room code cannot replay a previous visit's commands.
export class CommandJournal {
  private readonly key: string;
  constructor(
    member: string,
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>,
  ) {
    this.key = 'lc-pending-commands:' + member;
  }
  pending(): Entry[] {
    try {
      const items: Entry[] = JSON.parse(this.storage.getItem(this.key) || '[]');
      return items.filter((e) => e.expires > Date.now() && durable.has(e.command.event));
    } catch {
      return [];
    }
  }
  remember(command: Command, cursor: number) {
    if (!durable.has(command.event)) return;
    this.save([...this.pending(), { command, cursor, expires: Date.now() + 60_000 }]);
  }
  finish(commandId: string) {
    const entries = this.pending();
    if (entries.some((e) => e.command.commandId === commandId)) {
      this.save(entries.filter((e) => e.command.commandId !== commandId));
    }
  }
  private save(entries: Entry[]) {
    try {
      this.storage.setItem(this.key, JSON.stringify(entries.slice(-32)));
    } catch {
      /* The current page can still deliver the mutation if tab storage is unavailable. */
    }
  }
}
