import { timeoutSignal } from '../lib/timeout-signal';
import { IceCandidateBatches } from './ice-candidate-batches';
import { SignalAcknowledgements } from './signal-acknowledgements';
import { GamePresence, type GamePeer } from './game-presence';
import { CommandJournal } from './command-journal';
import { followBuild } from './game-build';
import { DiagnosticLog } from './diagnostics';
import { ReplayFiles } from './replay-files';
import { Telemetry } from './telemetry';
import * as snapshotWire from './peer-snapshots';
import { ConvexClient } from 'convex/browser';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';

type Auth = FunctionArgs<typeof api.rooms.view>['auth'];
type View = NonNullable<FunctionReturnType<typeof api.rooms.view>>;
type Inbox = NonNullable<FunctionReturnType<typeof api.signals.inbox>>;
type Signal = Inbox['messages'][number];
type SignalEvent = Signal['event'];
type Data = Record<string, any>;
type Listener = (...args: any[]) => unknown;
type Ack = (...args: any[]) => void;
type Unsubscribe = () => void;

const classic = window as Window & {
  KN_CONFIG?: { convexUrl?: string; gameBuild?: string; protocolVersion?: number; forceRelay?: boolean };
  KNState?: { peers?: Record<string, GamePeer> };
  KNVoice?: { setIceServers(servers: RTCIceServer[] | null): void };
  _iceServers?: RTCIceServer[];
  KNStorage?: { get(store: string, key: string): string | null; set(store: string, key: string, value: string): void };
  LCPortStatus?: () => ReturnType<ClassicSocket['status']>;
  KNGetClipPresence?: () => Auth | undefined;
  io?: () => ClassicSocket;
};

const commands = new Set([
  'set-name',
  'input-type',
  'device-type',
  'leave-room',
  'start-game',
  'end-game',
  'claim-slot',
  'release-slot',
  'set-mode',
  'set-game-id',
  'set-bot-seat',
  'set-couch-seat',
  'rom-ready',
  'rom-sharing-toggle',
  'set-listed',
  'game-running',
]);
const snapshotMessages = new Set(['save-state', 'late-join-state', 'sync-state-socket']);
const signalEvents = new Set<SignalEvent>(['webrtc-signal', 'voice-signal', 'rom-signal', 'data-message']);

// The room member credential survives a reload. A new page always has its own session credential.
function memberSecret(room: string) {
  const key = 'lc-convex-member:' + room;
  const existing = classic.KNStorage!.get('sessionStorage', key);
  if (existing) return existing;
  const secret = crypto.randomUUID();
  classic.KNStorage!.set('sessionStorage', key, secret);
  return secret;
}

interface Link {
  active?: string;
  sequence: number;
  ufrags: Map<string, string>;
  pending: Data[];
}

class ClassicSocket {
  readonly snapshotWire = snapshotWire;
  private diagnostics = new DiagnosticLog();
  private replayFiles = new ReplayFiles();
  /** The engine hands its starting state and save here ('replay-file'). */
  readonly storesReplayFiles = true;
  private telemetry = new Telemetry();
  connected = false;
  id?: string;
  iceServers?: RTCIceServer[];
  readonly managesIceServers = true;
  private client: ConvexClient;
  private journal?: CommandJournal;
  private auth?: Auth;
  private session = crypto.randomUUID();
  private listeners = new Map<string, Set<Listener>>();
  private links = new Map<string, Link>();
  private cursor = 0;
  private match: View['snapshot']['matchId'] = null;
  private lastRoster = '';
  private players = new Set<string>();
  private hostSocket: string | null = null;
  private gamePresence = new GamePresence();
  private pinnedBuild: unknown;
  private inbox?: Inbox;
  private batchIce = false;
  private candidates = new IceCandidateBatches((packet) => this.client.mutation(api.signals.sendCandidates, packet));
  private acknowledgements?: SignalAcknowledgements;
  private processed = new Set<Signal['id']>();
  private expired = new Set<string>();
  private draining = false;
  private drainAgain = false;
  private closed = false;
  private stopConnection: Unsubscribe;
  private stopView?: Unsubscribe;
  private stopInbox?: Unsubscribe;
  private timer?: ReturnType<typeof setInterval>;
  private counts = { signalsSent: 0, signalBytesSent: 0, signalsReceived: 0, signalBytesReceived: 0, disconnects: 0 };
  private lastLeave?: Promise<unknown>;

  constructor(url: string) {
    this.client = new ConvexClient(url);
    const update = () => {
      const up = this.client.connectionState().isWebSocketConnected;
      if (up === this.connected || this.closed) return;
      this.connected = up;
      if (!up) this.counts.disconnects++;
      else this.heartbeat();
      this.dispatch(up ? 'connect' : 'disconnect', up ? undefined : 'transport close');
    };
    this.stopConnection = this.client.subscribeToConnectionState(update);
    queueMicrotask(update);
  }

  status() {
    return {
      connected: this.connected,
      socketId: this.id,
      memberId: this.auth?.memberId,
      generation: this.auth?.generation,
      matchId: this.match,
      cursor: this.cursor,
      missingDiagnosticBatches: this.diagnostics.missingBatches,
      ...this.counts,
    };
  }

  get admitted() {
    return !!this.auth;
  }

  clipPresence() {
    return this.closed ? undefined : this.auth;
  }

  on(event: string, listener: Listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
    if (signalEvents.has(event as SignalEvent)) queueMicrotask(() => this.drain());
    return this;
  }

  once(event: string, listener: Listener) {
    const wrapper: Listener = (...args) => {
      this.off(event, wrapper);
      return listener(...args);
    };
    return this.on(event, wrapper);
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  private dispatch(event: string, data: unknown) {
    return [...(this.listeners.get(event) ?? [])].map((listener) => listener(data));
  }

  emit(event: string, data: Data = {}, ack?: Ack) {
    if (event === 'open-room' || event === 'join-room') {
      void this.admit(event === 'open-room', data.extra, ack).catch((err) => ack?.(err.message));
      return this;
    }
    const auth = this.auth;
    if (this.closed || !auth) {
      ack?.('Room session unavailable');
      return this;
    }
    if (event === 'session-log') {
      this.diagnostics.flush(auth, { ...data, matchId: data.matchId ?? this.match }, ack);
      return this;
    }
    if (event === 'replay-file') {
      if (!data.matchId || data.matchId !== this.match) ack?.({ status: 'refused' });
      else
        this.replayFiles.store(
          auth,
          { matchId: data.matchId, kind: data.kind, sha256: data.sha256, data: data.data },
          ack,
        );
      return this;
    }
    if (event === 'debug-logs' && data.info?.type === 'breadcrumbs' && Array.isArray(data.logs)) {
      this.diagnostics.flush(auth, {
        matchId: this.match,
        epoch: 'admission',
        entries: data.logs.slice(-50).map((msg: string, seq: number) => ({ msg, seq, f: 0, t: Date.now() })),
      });
      return this;
    }
    if (event === 'game-screenshot') {
      this.telemetry.screenshot(auth, data, ack);
      return this;
    }
    if (event === 'knock-answer') {
      void this.client.mutation(api.roomKnocks.answer, { auth, waitingId: String(data.waiting_id ?? '') }).then(
        ({ error }) => ack?.(error),
        () => ack?.('Room unavailable'),
      );
      return this;
    }
    if (event === 'not-set-up') {
      this.telemetry.reportNotSetUp(this.client, auth, data, ack);
      return this;
    }
    // Delayed video callbacks and game-ended listeners can report the previous match.
    if (event === 'game-running' && (!this.match || data.matchId !== this.match)) return this;
    let pending: Promise<{ error: string | null }>;
    // Strip undefined fields and serialize RTCSessionDescription/RTCIceCandidate through their toJSON.
    if (commands.has(event)) {
      this.candidates.flushAll();
      const command = {
        commandId: crypto.randomUUID(),
        matchId: this.match,
        event,
        data: JSON.parse(JSON.stringify(data)),
      };
      const journal = this.journal;
      journal?.remember(command, this.cursor);
      pending = this.client.mutation(api.rooms.command, { auth, ...command }).then((result) => {
        journal?.finish(command.commandId);
        return result;
      });
      if (event === 'leave-room') this.lastLeave = pending;
    } else if (signalEvents.has(event as SignalEvent)) {
      pending = this.send(event as SignalEvent, JSON.parse(JSON.stringify(data)), auth);
    } else {
      // The local gameplay prototype has no telemetry or account backend.
      ack?.(null);
      return this;
    }
    void pending
      .then(({ error }) => {
        const endedReport = event === 'game-running' && error === 'Match changed';
        if (error && !ack && !endedReport) console.warn('[convex]', event, error);
        ack?.(error);
      })
      .catch((err) => {
        console.warn('[convex]', event, err.message);
        ack?.(err.message);
      });
    return this;
  }

  private async admit(open: boolean, extra: Data, ack?: Ack) {
    const roomCode: string = extra.sessionid;
    const inviteSecret = new URLSearchParams(location.hash.slice(1)).get('invite');
    const args: FunctionArgs<typeof api.rooms.admit> = {
      roomCode,
      open,
      name: extra.player_name || 'Player',
      spectate: !!extra.spectate,
      memberSecret: memberSecret(roomCode),
      sessionSecret: this.session,
      ...(inviteSecret ? { inviteSecret } : {}),
      ...(typeof extra.door === 'string' ? { doorCode: extra.door } : {}),
      ...(extra.game_id ? { gameId: extra.game_id } : {}),
      ...(classic.KN_CONFIG?.gameBuild ? { gameBuild: classic.KN_CONFIG.gameBuild } : {}),
      ...(classic.KN_CONFIG?.protocolVersion ? { protocolVersion: classic.KN_CONFIG.protocolVersion } : {}),
    };
    // Hosted-room entry uses the request's Clerk identity. The game socket
    // receives only its room-scoped session grant.
    const result = roomCode.startsWith('rm')
      ? await fetch('/api/rooms/admit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
          signal: timeoutSignal(12000),
        }).then((res) => res.json() as Promise<FunctionReturnType<typeof api.rooms.admit>>)
      : await this.client.mutation(api.rooms.admit, args);
    if (!result.auth || !result.view) {
      // A running match on another build: reload onto it instead of failing.
      if (
        'gameBuild' in result &&
        (await followBuild(result.gameBuild, classic.KN_CONFIG?.gameBuild, classic.KNStorage, () => result.gameBuild))
      )
        return;
      ack?.(result.error);
      return;
    }
    if (this.closed) return;
    // Bind delayed receipts to the generation that received the signals.
    // Same-page readmission can reuse its pending receipts.
    if (!this.auth || this.auth.memberId !== result.auth.memberId || this.auth.generation !== result.auth.generation) {
      this.acknowledgements?.close();
      const grant = result.auth;
      this.acknowledgements = new SignalAcknowledgements((ids) =>
        this.client.mutation(api.signals.ack, { auth: grant, ids }),
      );
    }
    this.batchIce = result.batchIce === true;
    this.auth = result.auth;
    this.journal = new CommandJournal(this.auth.memberId, {
      getItem: (key) => classic.KNStorage!.get('sessionStorage', key),
      setItem: (key, value) => classic.KNStorage!.set('sessionStorage', key, value),
    });
    const journal = this.journal;
    for (const entry of journal.pending()) {
      const confirmation = await this.client.mutation(api.rooms.command, {
        auth: this.auth,
        ...entry.command,
        retryCursor: entry.cursor,
      });
      journal.finish(entry.command.commandId);
      if (confirmation.error) console.info('[convex] Previous room command:', confirmation.error);
    }
    this.id = result.socketId;
    this.cursor = result.view.cursor;
    this.match = result.view.snapshot.matchId;
    // The upload token is set before play.js hears of the admission.
    const telemetry = this.telemetry.start(this.client, this.auth, (event, data) => this.dispatch(event, data));
    // A late join can create its first RTC connection directly inside the admission callback.
    try {
      const response = await fetch('/ice-servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode, auth: this.auth }),
        signal: timeoutSignal(5000),
      });
      if (!response.ok) throw new Error('ICE configuration unavailable');
      const servers: RTCIceServer[] = await response.json();
      this.iceServers = servers;
      classic._iceServers = servers;
      classic.KNVoice?.setIceServers(servers);
    } catch (err) {
      console.warn('[convex] ICE settings:', err);
    }
    await Promise.race([telemetry, new Promise((resolve) => setTimeout(resolve, 3000))]);
    ack?.(null, result.view.snapshot);
    this.roster(result.view.snapshot);
    this.watchView();
    this.stopInbox?.();
    this.stopInbox = this.client.onUpdate(api.signals.inbox, { auth: this.auth }, (inbox) => {
      this.inbox = inbox ?? undefined;
      void this.drain();
    });
    clearInterval(this.timer);
    this.timer = setInterval(() => this.heartbeat(), 20000);
  }

  observeGamePeer(id: string, pc: RTCPeerConnection, channel: RTCDataChannel) {
    if (this.match) this.gamePresence.remember(id, pc, channel);
  }

  private heartbeat() {
    if (!this.connected || this.closed || !this.auth) return;
    const report = this.match
      ? this.gamePresence.report(this.players, this.hostSocket, classic.KNState?.peers ?? {})
      : {};
    void this.client
      .mutation(api.rooms.heartbeat, { auth: this.auth, matchId: this.match, ...report })
      .catch((err) => console.warn('[convex] heartbeat:', err.message));
  }

  private knocks = new Map<string, number>();

  private watchView() {
    this.stopView?.();
    const cursor = this.cursor;
    this.stopView = this.client.onUpdate(api.rooms.view, { auth: this.auth!, cursor }, (view) => {
      if (this.closed || cursor !== this.cursor) return;
      if (!view) {
        this.disconnect();
        this.dispatch('room-closed', { reason: 'Session replaced or room closed' });
        return;
      }
      if (view.reset && this.match !== view.snapshot.matchId) {
        if (this.match) this.transition('game-ended', { matchId: this.match });
        if (view.snapshot.match) this.transition('game-started', view.snapshot.match);
      } else {
        for (const entry of view.events) this.transition(entry.event, entry.data);
      }
      this.roster(view.snapshot);
      const knocks = new Map<string, number>(view.knocks?.map((knock) => [knock.waiting_id, knock.revision]));
      for (const id of this.knocks.keys()) if (!knocks.has(id)) this.dispatch('knock-cleared', { waiting_id: id });
      for (const knock of view.knocks ?? []) {
        if (this.knocks.get(knock.waiting_id) !== knock.revision) this.dispatch('knock', knock);
      }
      this.knocks = knocks;
      if (view.cursor !== cursor) {
        this.cursor = view.cursor;
        this.watchView();
      }
      void this.drain();
    });
  }

  private transition(event: string, data: Data) {
    if (event === 'game-started' || event === 'game-ended') {
      this.gamePresence.clear();
      this.match = event === 'game-started' ? data.matchId : null;
      for (const key of this.links.keys()) if (!key.startsWith('voice-signal/')) this.links.delete(key);
    }
    this.dispatch(event, data);
  }

  private roster(snapshot: View['snapshot']) {
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.lastRoster) return;
    this.lastRoster = serialized;
    this.hostSocket = snapshot.owner;
    this.players = new Set(Object.values(snapshot.players).map((player) => player.socketId));
    // Pages follow the room's game build (client/game-build.ts): in the lobby,
    // and during a match unless this page is playing in it.
    this.pinnedBuild = snapshot.gameBuild;
    const playing = Object.values(snapshot.players).some((player) => player.socketId === this.id);
    if (!snapshot.matchId || !playing) {
      void followBuild(snapshot.gameBuild, classic.KN_CONFIG?.gameBuild, classic.KNStorage, () => this.pinnedBuild);
    }
    this.dispatch('users-updated', snapshot);
  }

  private link(event: SignalEvent, peer: string) {
    const key = event + '/' + peer;
    let link = this.links.get(key);
    if (!link) {
      link = { sequence: 0, ufrags: new Map(), pending: [] };
      this.links.set(key, link);
    }
    return link;
  }

  private async send(event: SignalEvent, data: Data, auth: Auth): Promise<{ error: string | null }> {
    const target = data.target || data.targetSid;
    const link = this.link(event, target || 'room');
    let negotiationId = 'room';
    if (event === 'webrtc-signal' || event === 'rom-signal') {
      if (data.offer) link.active = crypto.randomUUID();
      const description = data.offer ?? data.answer;
      if (description?.sdp && link.active) {
        const fragment = /^a=ice-ufrag:([^\r\n]+)/m.exec(description.sdp)?.[1];
        if (fragment) link.ufrags.set(fragment, link.active);
      }
      const candidateFragment = data.candidate?.usernameFragment;
      const epoch = candidateFragment ? link.ufrags.get(candidateFragment) : link.active;
      if (data.candidate && !epoch) {
        if (link.pending.length < 64) link.pending.push(data);
        return { error: null };
      }
      if (data.candidate && epoch !== link.active) return { error: null };
      negotiationId = link.active || 'control';
    } else if (event === 'voice-signal') {
      negotiationId = data.sdp?.pc || data.candidate?.pc || 'voice-control';
    }
    if (event === 'data-message' && snapshotMessages.has(data.type)) {
      return { error: 'Save states require the peer channel' };
    }
    const size = new TextEncoder().encode(JSON.stringify(data)).length;
    if (size > (event === 'data-message' ? 16 : 64) * 1024) return { error: 'Signal exceeds size limit' };
    this.counts.signalsSent++;
    this.counts.signalBytesSent += size;
    const sequence = ++link.sequence;
    if (
      this.batchIce &&
      target &&
      this.match &&
      event === 'webrtc-signal' &&
      data.candidate &&
      Object.keys(data).every((key) => key === 'target' || key === 'candidate') &&
      size <= 8192
    ) {
      return this.candidates.add(
        { auth, target, matchId: this.match },
        { negotiationId, sequence, candidate: data.candidate },
      );
    }
    if (target) this.candidates.flush(target);
    const pending = this.client.mutation(api.signals.send, {
      auth,
      event,
      matchId: event === 'voice-signal' ? null : this.match,
      negotiationId,
      sequence,
      data,
      ...(target ? { target } : {}),
    });
    if (data.offer || data.answer) {
      const buffered = link.pending.splice(0);
      for (const candidate of buffered) void this.send(event, candidate, auth).catch(console.warn);
    }
    return pending;
  }

  private async drain() {
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    if (!this.inbox || !this.auth || this.closed) return;
    this.draining = true;
    try {
      do {
        this.drainAgain = false;
        const inbox = this.inbox;
        if (!inbox || this.closed) break;
        const unread = new Set(inbox.messages.filter((row) => row.expiresAt > Date.now()).map((row) => row.id));
        for (const id of this.processed) if (!unread.has(id)) this.processed.delete(id);
        const acknowledgements = this.acknowledgements;
        for (const row of inbox.messages) {
          if (this.processed.has(row.id) || row.expiresAt <= Date.now()) continue;
          if (row.event !== 'voice-signal' && this.match !== row.matchId) continue;
          if (!this.listeners.get(row.event)?.size) continue;
          const link = this.link(row.event, row.sender);
          let deliver = true;
          if (row.event === 'webrtc-signal' || row.event === 'rom-signal') {
            if (row.data.offer) link.active = row.negotiationId;
            else if (row.data.answer || row.data.candidate) deliver = link.active === row.negotiationId;
          }
          this.counts.signalsReceived++;
          this.counts.signalBytesReceived += new TextEncoder().encode(JSON.stringify(row.data)).length;
          if (deliver) {
            await Promise.allSettled(this.dispatch(row.event, { ...row.data, sender: row.sender }));
          }
          this.processed.add(row.id);
          acknowledgements?.add(row.id, row.expiresAt);
        }
        for (const notice of inbox.expired) {
          const key = JSON.stringify(notice);
          if (this.expired.has(key)) continue;
          this.expired.add(key);
          this.dispatch('negotiation-expired', notice);
        }
        this.expired = new Set(inbox.expired.map((n) => JSON.stringify(n)));
      } while (this.drainAgain);
    } catch (error) {
      console.warn('[convex] inbox:', error);
    } finally {
      this.draining = false;
    }
  }

  disconnect() {
    if (this.closed) return;
    this.closed = true;
    this.acknowledgements?.close();
    this.candidates.close();
    this.connected = false;
    this.stopConnection();
    this.stopView?.();
    this.stopInbox?.();
    clearInterval(this.timer);
    this.telemetry.stop();
    this.dispatch('disconnect', 'io client disconnect');
    void Promise.resolve(this.lastLeave).finally(() => this.client.close());
  }
}

if (!classic.KN_CONFIG?.convexUrl) throw new Error('Missing room backend URL');
classic.KN_CONFIG.forceRelay = new URLSearchParams(location.search).get('forceRelay') === '1';
classic.io = () => {
  const socket = new ClassicSocket(classic.KN_CONFIG!.convexUrl!);
  classic.LCPortStatus = () => socket.status();
  classic.KNGetClipPresence = () => socket.clipPresence();
  return socket;
};
