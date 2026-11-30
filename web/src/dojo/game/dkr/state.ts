/** A portable envelope around the core's save bytes. Never contains ROM bytes. */
export const ROM_SHA1 = '0cb115d8716dbbc2922fda38e533b9fe63bb9670';
export interface CoreIdentity {
  hash: string;
  workerHash: string;
}
export interface StateMetadata {
  format: 'dojo-dkr-countdown';
  version: 1;
  romSha1: string;
  core: CoreIdentity;
  slots: number;
  stateSha256: string;
  stateBytes: number;
}
const magic = new TextEncoder().encode('DKRSTATE');
export function packState(metadata: StateMetadata, state: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify(metadata));
  const bytes = new Uint8Array(12 + header.length + state.length);
  bytes.set(magic);
  new DataView(bytes.buffer).setUint32(8, header.length, false);
  bytes.set(header, 12);
  bytes.set(state, 12 + header.length);
  return bytes;
}
export interface DecodedState {
  metadata: StateMetadata;
  state: Uint8Array;
}
export function unpackState(bytes: Uint8Array): DecodedState {
  if (bytes.length < 12 || !magic.every((n, i) => bytes[i] === n)) throw new Error('Invalid DKR state magic');
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, false);
  if (length > 16384 || length + 12 >= bytes.length) throw new Error('Invalid DKR state header length');
  const value = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length)));
  if (
    value?.format !== 'dojo-dkr-countdown' ||
    value.version !== 1 ||
    typeof value.romSha1 !== 'string' ||
    typeof value.core?.hash !== 'string' ||
    typeof value.core?.workerHash !== 'string' ||
    !Number.isInteger(value.slots) ||
    value.slots < 1 ||
    value.slots > 4 ||
    !/^[a-f0-9]{64}$/.test(value.stateSha256) ||
    value.stateBytes !== bytes.length - 12 - length
  )
    throw new Error('Invalid DKR state metadata');
  // SAFETY: every required metadata field and payload length is checked above.
  return { metadata: value as StateMetadata, state: bytes.slice(12 + length) };
}
export function mismatch(metadata: StateMetadata, core: CoreIdentity): string | null {
  if (metadata.romSha1 !== ROM_SHA1) return 'ROM SHA-1 differs';
  if (metadata.core.hash !== core.hash || metadata.core.workerHash !== core.workerHash)
    return 'Patched core build differs';
  return null;
}
export async function digest(bytes: Uint8Array): Promise<string> {
  const buffer = new Uint8Array(bytes).buffer;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
}
export async function coreIdentity(): Promise<CoreIdentity> {
  const response = await fetch('/api/core-info');
  if (!response.ok) throw new Error('Cannot read patched core identity');
  const core = await response.json();
  if (typeof core.hash !== 'string' || typeof core.workerHash !== 'string')
    throw new Error('Missing patched core identity');
  return { hash: core.hash, workerHash: core.workerHash };
}
