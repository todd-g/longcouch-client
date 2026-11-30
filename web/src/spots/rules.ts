/**
 * When the play page takes a spot (docs/solo-spots-spec.md, "What it does").
 * A small state machine, pure so the tests can walk it:
 *
 *   idle ──game starts, you alone──▶ solo ──anyone else comes in──▶ stopped
 *     ▲                               │                               │
 *     └──────── the game ends ────────┴───────────────────────────────┘
 *
 * Solo is one player, you, seated, with nobody watching and no bots. A game
 * that starts with anyone else in the room (a netplay match), a streaming
 * game, watching, and the stock CDN core never become solo. Once anyone else
 * is present during a game it stays stopped for the rest of that game, even
 * if they leave. Leaving ends it for good.
 */
import type { SpotsOff } from './check.ts';
import { SPOT_FRAME_MS, startPlayClock, type PlayClock } from './play-time.ts';

export interface SpotRoomMember {
  readonly socketId?: string | null | undefined;
}

/** The room as `users-updated` carries it: only what spots need. */
export interface SpotRoom {
  readonly players?: Readonly<Record<string, SpotRoomMember>> | null;
  readonly spectators?: Readonly<Record<string, SpotRoomMember>> | null;
  /** Only how many: any bot at all means you're not alone. */
  readonly botSeats?: readonly object[] | null;
  /** Players on this screen with their own controllers: also not alone. */
  readonly couchSeats?: readonly object[] | null;
  /** The match this snapshot belongs to (the Convex room view carries it). */
  readonly matchId?: string | null;
}

/** One player, this page, seated; nobody watching; no bots. */
export const isAlone = (room: SpotRoom | null | undefined, socketId: string | null | undefined): boolean => {
  if (!room || !socketId) return false;
  const players = Object.values(room.players ?? {});
  return (
    players.length === 1 &&
    players[0]?.socketId === socketId &&
    Object.keys(room.spectators ?? {}).length === 0 &&
    !room.botSeats?.length &&
    !room.couchSeats?.length
  );
};

/** What makes a spot: every 5 minutes of play, pause (the tab hidden), the ⋯ menu, End game and Leave. */
export type SpotReason = 'timer' | 'pause' | 'menu' | 'end' | 'leave';

/** Every 5 minutes of play (Todd's decision 6), counted in emulated frames: a pause doesn't count. */
export const SPOT_EVERY_MS = 5 * 60_000;

/** The game a solo run is taking spots of. */
export interface SpotGame {
  readonly romHash: string;
  readonly matchId: string | null;
  /** The frame of the last spot taken, or the game's first frame (0). */
  readonly lastFrame: number;
  readonly clock: PlayClock;
}

export type SpotPhase =
  | { readonly tag: 'idle' }
  | { readonly tag: 'solo'; readonly game: SpotGame }
  /** Someone else came in during this game: no more spots until the next one. */
  | { readonly tag: 'stopped'; readonly game: SpotGame }
  /** Leaving the room: nothing more is taken on this page. */
  | { readonly tag: 'gone' };

export const IDLE: SpotPhase = { tag: 'idle' };

/** Why a game didn't become solo. */
export type NotSolo = 'netplay' | 'streaming' | 'watching' | 'no-rom' | SpotsOff;

export interface GameStart {
  /** The match's mode, as game-started carries it ('lockstep' is the old name of 'rollback'). */
  readonly mode: string | null | undefined;
  readonly matchId: string | null | undefined;
  readonly romHash: string | null | undefined;
  /** This page has a seat (it isn't watching). */
  readonly seated: boolean;
  /** isAlone, when the game started. */
  readonly alone: boolean;
  /** spots.off(core, subtle): stock core, no stateFormat, no WebCrypto. */
  readonly off: SpotsOff | null;
}

export interface GameStarted {
  readonly phase: SpotPhase;
  /** Why the game isn't solo, or null when it is. */
  readonly why: NotSolo | null;
}

/** A game starts: solo, or idle and why not. Each start is a fresh run (no Continue yet: carried 0). */
export const startGame = (start: GameStart): GameStarted => {
  const idle = (why: NotSolo): GameStarted => ({ phase: IDLE, why });
  if (start.off) return idle(start.off);
  if (!start.seated) return idle('watching');
  if (start.mode === 'streaming') return idle('streaming');
  if (start.mode !== 'rollback' && start.mode !== 'lockstep') return idle('netplay');
  if (!start.alone) return idle('netplay');
  if (!start.romHash) return idle('no-rom');
  const game: SpotGame = {
    romHash: start.romHash,
    matchId: start.matchId ?? null,
    lastFrame: 0,
    clock: startPlayClock(0, 0),
  };
  return { phase: { tag: 'solo', game }, why: null };
};

/** The room changed. Anyone else in it during a solo game stops spots for the rest of that game. */
export const roomChanged = (phase: SpotPhase, alone: boolean): SpotPhase =>
  phase.tag === 'solo' && !alone ? { tag: 'stopped', game: phase.game } : phase;

export const gameEnded = (phase: SpotPhase): SpotPhase => (phase.tag === 'gone' ? phase : IDLE);

/** Frames in `ms` of play. */
export const framesIn = (ms: number): number => Math.max(1, Math.round(ms / SPOT_FRAME_MS));

/**
 * Whether to take a spot now, at `frame`. Only while solo, and only if the
 * game moved since the last spot (a pause or a second menu open at the same
 * frame would save the same spot again). The timer also waits for
 * `everyFrames` of play.
 */
export const isDue = (phase: SpotPhase, reason: SpotReason, frame: number | null, everyFrames: number): boolean => {
  if (phase.tag !== 'solo' || frame === null || !Number.isFinite(frame)) return false;
  const moved = frame - phase.game.lastFrame;
  if (moved <= 0) return false;
  return reason !== 'timer' || moved >= everyFrames;
};

/** A spot was taken at `frame`. */
export const taken = (phase: SpotPhase, frame: number): SpotPhase =>
  phase.tag === 'solo' && frame > phase.game.lastFrame
    ? { tag: 'solo', game: { ...phase.game, lastFrame: frame } }
    : phase;

/** The quiet line in the ⋯ menu, if any (check.ts names them; page.ts has the words). */
export const menuNotice = (phase: SpotPhase, failuresInARow: number): 'not-solo' | 'upload-failing' | null => {
  if (phase.tag === 'stopped') return 'not-solo';
  if (phase.tag === 'solo' && failuresInARow >= 2) return 'upload-failing';
  return null;
};
