/** The dojo's contract: the game side emits these, the screen draws them. Everything is plain JSON so a run can be relayed to people watching later. */
export type PadButton = "A" | "B" | "Z" | "START" | "L" | "R" | "DU" | "DD" | "DL" | "DR" | "CU" | "CD" | "CL" | "CR";
export type InputSource = "jev" | "script" | "reflex" | "random" | "human";
export type Pilot = "jev" | "script" | "random" | "human";

/** One emulated frame of controller input, with who is responsible for each press. */
export interface PadFrame {
  frame: number;
  held: Partial<Record<PadButton, InputSource>>;
  /** -1..1, right and up positive. */
  stickX: number;
  stickY: number;
  stickSource: InputSource;
}

export interface QuestionOption { name: string; description: string; probability: number }
export interface QuestionResult {
  id: string;
  /** Short human label, e.g. "Racing line". */
  label: string;
  type: "choice" | "noul";
  instructions: string;
  /** choice: every option. noul: exactly two, "yes" and "no". */
  options: QuestionOption[];
  picked: string;
  /** Fair evidence captured with this exact request, when supplied by the game. */
  evidence?: string[];
}

export interface DecisionSent { seq: number; frame: number; sentAtMs: number; triggers?: readonly string[] }
export interface Decision {
  seq: number;
  frameSent: number;
  /** Frame the answer arrived on. */
  frameAnswered: number;
  latencyMs: number;
  /** applied: now latched. stale: a newer answer was already applied. failed: error or timeout. */
  status: "applied" | "stale" | "failed";
  pilot: Pilot;
  /** The exact state object sent. */
  state: Record<string, unknown>;
  questions: QuestionResult[];
  /** One line for the stream, e.g. "inside line · lift · hold shell". */
  summary: string;
  inputTokens: number;
  /** Cadence or debounced situation edges that woke this request. */
  triggers?: readonly string[];
}

export interface ReflexEvent { frame: number; name: string; detail: string }

export interface RaceStatus {
  frame: number;
  phase: "booting" | "menus" | "countdown" | "racing" | "finished";
  track: string;
  lap: number;
  totalLaps: number;
  lapTimeMs: number;
  raceTimeMs: number;
  position: number;
  racers: number;
  speedKmh: number;
  item: string;
  offRoad: boolean;
  wrongWay: boolean;
}

export interface DojoStats {
  decisionsPerSecond: number;
  medianLatencyMs: number;
  inFlight: number;
  gameFps: number;
  applied: number;
  stale: number;
  failed: number;
  /** Share of recent frames where a reflex overrode the pilot, 0..1. */
  reflexShare: number;
  inputTokens: number;
  estCostUsd: number;
}

export interface LapFinished { lap: number; timeMs: number }
export interface RunFinished { pilot: Pilot; track: string; position: number; raceTimeMs: number; lapTimesMs: number[]; stats: DojoStats }

export interface DojoEvents {
  pad: PadFrame;
  decisionSent: DecisionSent;
  decision: Decision;
  reflex: ReflexEvent;
  race: RaceStatus;
  stats: DojoStats;
  lap: LapFinished;
  finished: RunFinished;
}

export interface DojoRun {
  readonly pilot: Pilot;
  setPilot(pilot: Pilot): void;
  /** Go to the start of the race and begin. Also restarts. */
  start(): Promise<void>;
  stop(): void;
  on<K extends keyof DojoEvents>(event: K, handler: (payload: DojoEvents[K]) => void): () => void;
}

/** What the game bundle puts on window for the page. */
export interface DojoGame {
  /** Boots the emulator inside `container` with the user's ROM and returns the run. */
  create(container: HTMLElement, rom: ArrayBuffer): Promise<DojoRun>;
}
