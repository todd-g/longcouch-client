/** The reading period precedes engine startup, so no one plays behind a tip. */
export const MIN_LOADING_MS = 7000;
let began: number | null = null;
let generation = 0;
const pending = new Set<ReturnType<typeof setTimeout>>();

function begin(): void {
  if (began === null) began = performance.now();
}

function afterMinimum(run: () => void): void {
  const remaining = began === null ? 0 : Math.max(0, MIN_LOADING_MS - (performance.now() - began));
  if (!remaining) {
    run();
    return;
  }
  const current = generation;
  const timer = setTimeout(() => {
    pending.delete(timer);
    if (current === generation) run();
  }, remaining);
  pending.add(timer);
}

function cancel(): void {
  generation++;
  began = null;
  for (const timer of pending) clearTimeout(timer);
  pending.clear();
}

export const loading = { begin, afterMinimum, cancel };
