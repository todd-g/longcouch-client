type Channel = Pick<RTCDataChannel, 'readyState'>;
type Connection = Pick<RTCPeerConnection, 'connectionState'>;
export type GamePeer = { pc?: Connection; dc?: Channel; rbDc?: Channel };
const open = (peer: GamePeer | undefined) =>
  peer?.pc?.connectionState === 'connected' && (peer.dc?.readyState === 'open' || peer.rbDc?.readyState === 'open');

export class GamePresence {
  private established = new Map<string, GamePeer>();
  remember(id: string, pc: Connection, dc: Channel) {
    this.established.set(id, { pc, dc });
  }
  clear() {
    this.established.clear();
  }
  report(players: Set<string>, host: string | null, current: Record<string, GamePeer>) {
    for (const id of this.established.keys()) if (!players.has(id)) this.established.delete(id);
    const peers = [...players].filter((id) => open(current[id]) || open(this.established.get(id))).slice(0, 3);
    // A missing, never-established, or still-negotiating link is unknown.
    // Retain the established connection reference when the engine starts an ICE retry.
    const last = host ? this.established.get(host) : undefined;
    const lost =
      last &&
      (last.dc?.readyState === 'closed' ||
        ['disconnected', 'failed', 'closed'].includes(last.pc?.connectionState ?? ''));
    return { peers, ...(host && players.has(host) && !peers.includes(host) && lost ? { goneHost: host } : {}) };
  }
}
