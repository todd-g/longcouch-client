// Initial and late-join states include the host's save RAM. Keep them on the
// negotiated, reliable sync channel and give small gameplay messages room to drain.
const PREFIX = 'lc-state1/';
const CHUNK = 12 * 1024;
const LIMIT = 8 * 1024 * 1024;
const HIGH_WATER = 192 * 1024;
const DEADLINE_MS = 25_000;
const kinds = new Set(['save-state', 'late-join-state']);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function writable(channel: RTCDataChannel, deadline: number) {
  while (channel.readyState === 'open' && channel.bufferedAmount > HIGH_WATER) {
    if (performance.now() >= deadline) throw new Error('Snapshot channel stalled');
    await sleep(8);
  }
  if (channel.readyState !== 'open' || performance.now() >= deadline) throw new Error('Snapshot channel unavailable');
}

async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

type Snapshot = { type: string; frame: number; data: string; targetSid?: string };
type Assembly = {
  id: string;
  match: string;
  size: number;
  hash: string;
  parts: string[];
  timer: ReturnType<typeof setTimeout>;
};
const partial = new WeakMap<RTCDataChannel, Assembly>();

export async function send(getChannel: () => RTCDataChannel | undefined, snapshot: Snapshot, match: string) {
  const deadline = performance.now() + DEADLINE_MS;
  const text = JSON.stringify(snapshot);
  if (!match || !kinds.has(snapshot.type) || text.length > LIMIT) throw new Error('Invalid snapshot');
  const hash = await digest(text);
  let channel = getChannel();
  while (channel?.readyState !== 'open' && performance.now() < deadline) {
    await sleep(25);
    channel = getChannel();
  }
  if (!channel || channel.readyState !== 'open') throw new Error('Snapshot channel did not open');
  const id = crypto.randomUUID();
  channel.send(PREFIX + 'begin/' + JSON.stringify({ id, match, size: text.length, hash }));
  for (let offset = 0; offset < text.length; offset += CHUNK) {
    await writable(channel, deadline);
    if (getChannel() !== channel) throw new Error('Snapshot channel changed');
    channel.send(PREFIX + id + '/' + text.slice(offset, offset + CHUNK));
  }
}

// Validate the channel and match again after hashing; the old peer can have
// been replaced or the room can have started a different match during transfer.
export function receive(
  channel: RTCDataChannel,
  packet: string,
  currentMatch: () => string | null,
  deliver: (message: Snapshot) => void,
) {
  if (!packet.startsWith(PREFIX)) return false;
  const match = currentMatch();
  if (!match) return true;
  const offset = packet.indexOf('/', PREFIX.length);
  if (offset === -1) return true;
  const id = packet.slice(PREFIX.length, offset);
  const content = packet.slice(offset + 1);
  const state = partial.get(channel);
  if (id === 'begin') {
    if (content.length > 512) return true;
    let head;
    try {
      head = JSON.parse(content);
    } catch {
      return true;
    }
    if (
      head?.match !== match ||
      !/^[a-f0-9-]{36}$/.test(head.id) ||
      !Number.isSafeInteger(head.size) ||
      head.size < 1 ||
      head.size > LIMIT ||
      !/^[a-f0-9]{64}$/.test(head.hash)
    )
      return true;
    if (state) clearTimeout(state.timer);
    const timer = setTimeout(() => partial.delete(channel), DEADLINE_MS);
    partial.set(channel, { id: head.id, match, size: head.size, hash: head.hash, parts: [], timer });
  } else if (state?.id === id && state.match === match) {
    const left = state.size - state.parts.length * CHUNK;
    if (content.length !== Math.min(CHUNK, left)) {
      clearTimeout(state.timer);
      partial.delete(channel);
      return true;
    }
    state.parts.push(content);
    if (left <= CHUNK) {
      clearTimeout(state.timer);
      partial.delete(channel);
      const text = state.parts.join('');
      void digest(text)
        .then((hash) => {
          if (hash !== state.hash || match !== currentMatch()) throw new Error('Snapshot integrity or match changed');
          const data = JSON.parse(text);
          if (
            !kinds.has(data?.type) ||
            !Number.isSafeInteger(data.frame) ||
            data.frame < 0 ||
            typeof data.data !== 'string'
          )
            throw new Error('Invalid snapshot contents');
          deliver(data);
        })
        .catch((error) => console.warn('[snapshot]', error.message));
    }
  }
  return true;
}
