import type { DojoStats } from '../types.ts';
interface BrainCounters {
  latencies: number[];
  applied: number;
  stale: number;
  failed: number;
  inputTokens: number;
  requests: Set<AbortController>;
}
export function stats(
  brain: BrainCounters,
  elapsedMs: number,
  frames: number,
  intervalMs: number,
  reflexFrames: number,
): DojoStats {
  const sorted = [...brain.latencies].sort((a, b) => a - b),
    mid = Math.floor(sorted.length / 2);
  return {
    decisionsPerSecond: (brain.applied + brain.stale + brain.failed) / Math.max(0.001, elapsedMs / 1000),
    medianLatencyMs: sorted.length ? (sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2) : 0,
    inFlight: brain.requests.size,
    gameFps: (frames * 1000) / Math.max(1, intervalMs),
    applied: brain.applied,
    stale: brain.stale,
    failed: brain.failed,
    reflexShare: reflexFrames / Math.max(1, frames),
    inputTokens: brain.inputTokens,
    estCostUsd: (brain.inputTokens / 1_000_000) * 0.042,
  };
}
