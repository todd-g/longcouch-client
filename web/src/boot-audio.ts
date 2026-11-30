/** Preserve the Start/ROM click's audio permission for the later emulator boot. */
declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

let prepared: AudioContext | null = null;
let keepAlive: OscillatorNode | null = null;

function discard(): void {
  keepAlive?.stop();
  keepAlive = null;
  void prepared?.close().catch(() => {});
  prepared = null;
}

function prepare(): void {
  if (prepared?.state === 'running') return;
  discard();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    prepared = new AC();
    const gain = prepared.createGain();
    gain.gain.value = 0;
    keepAlive = prepared.createOscillator();
    keepAlive.connect(gain);
    gain.connect(prepared.destination);
    keepAlive.start();
    void prepared.resume().catch(() => {});
  } catch {
    discard();
  }
}

function ready(): boolean {
  return prepared?.state === 'running';
}

function take(): AudioContext | null {
  if (!ready()) {
    discard();
    return null;
  }
  const context = prepared;
  // EmulatorJS now owns the context, including its silent keep-alive graph.
  // It can load asynchronously without the original gesture expiring.
  prepared = null;
  keepAlive = null;
  return context;
}

export const bootAudio = { prepare, ready, take, discard };
