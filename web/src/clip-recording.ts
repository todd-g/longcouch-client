/** Recording on this device; separate from sharing a player's camera/voice. */
const KEY = 'lc-clip-recording';
let preference: boolean | undefined;

function enabled(): boolean {
  if (preference === undefined) {
    try {
      preference = localStorage.getItem(KEY) !== 'off';
    } catch {
      preference = true;
    }
  }
  return preference;
}

function set(value: boolean): void {
  preference = value;
  try {
    localStorage.setItem(KEY, value ? 'on' : 'off');
  } catch {
    // The choice still works for this page when storage is unavailable.
  }
}

export const clipRecording = { enabled, set };
