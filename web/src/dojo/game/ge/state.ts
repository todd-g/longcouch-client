import { digest, coreIdentity } from '../dkr/state.ts';
import type { CoreIdentity } from '../dkr/state.ts';
import { DEFAULT_ORDER, charactersFor, orderFor } from './characters.ts';
import { START_COUNT } from './openings.ts';
import type { CharacterOrder } from './characters.ts';
export { digest, coreIdentity };
export const ROM_SHA1 = 'abe01e4aeb033b6c0836819f549c791b26cfde83';
/** Settings are part of both the envelope and private object key. Ten minutes makes even a cautious game end itself. */
export const SETTINGS = {
  stage: 38,
  players: 2,
  scenario: 0,
  weapons: 3,
  aim: 1,
  length: 2,
  characters: charactersFor(DEFAULT_ORDER),
  health: [5, 5],
  controls: [0, 0],
} as const;
/** `starts` lists the observed start pad of each active port. */
export const settingsFor = (order: CharacterOrder, starts: readonly number[]) => {
  const characters = charactersFor(order);
  return {
    ...SETTINGS,
    players: characters.length,
    characters,
    health: characters.map(() => 5),
    controls: characters.map(() => 0),
    starts: [...starts],
  };
};
/** v3 adds the opening: P1's start pad. v2 keys (one opening per character order) are retired. */
export const settingsKey = (order: CharacterOrder, start: number) =>
  `temple-normal-automatics-sight-noauto-10minutes-${order}-start${start}-v${order === 'temple-ffa' ? 4 : 3}`;
export const SETTINGS_KEY = settingsKey(DEFAULT_ORDER, 0);
const validStarts = (v: unknown, seats: number): v is number[] =>
  Array.isArray(v) &&
  v.length === seats &&
  v.every((n) => Number.isInteger(n) && n >= 0 && n < START_COUNT) &&
  new Set(v).size === seats;
export interface StateMetadata {
  format: 'dojo-goldeneye-match';
  version: 1;
  romSha1: string;
  core: CoreIdentity;
  slots: number;
  settings: ReturnType<typeof settingsFor>;
  settingsKey: string;
  stateBytes: number;
  stateSha256: string;
}
const magic = new TextEncoder().encode('GE7STATE');
export function packState(metadata: StateMetadata, state: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify(metadata));
  const bytes = new Uint8Array(12 + header.length + state.length);
  bytes.set(magic);
  new DataView(bytes.buffer).setUint32(8, header.length);
  bytes.set(header, 12);
  bytes.set(state, 12 + header.length);
  return bytes;
}
export interface DecodedState {
  metadata: StateMetadata;
  state: Uint8Array;
}
export function unpackState(bytes: Uint8Array): DecodedState {
  if (bytes.length < 12 || !magic.every((n, i) => bytes[i] === n)) throw Error('Invalid GoldenEye state magic');
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8);
  if (n > 16384 || n + 12 >= bytes.length) throw Error('Invalid GoldenEye state header');
  const v = JSON.parse(new TextDecoder().decode(bytes.subarray(12, n + 12)));
  const order = orderFor(v?.settings?.characters),
    starts: unknown = v?.settings?.starts;
  const seats = charactersFor(order).length;
  if (!validStarts(starts, seats)) throw Error('Invalid GoldenEye state opening');
  if (
    v?.format !== 'dojo-goldeneye-match' ||
    v.version !== 1 ||
    v.romSha1 !== ROM_SHA1 ||
    v.slots !== seats ||
    !/^[a-f0-9]{16}$/.test(v.core?.hash) ||
    !/^[a-f0-9]{16}$/.test(v.core?.workerHash) ||
    v.settingsKey !== settingsKey(order, starts[0]!) ||
    JSON.stringify(v.settings) !== JSON.stringify(settingsFor(order, starts)) ||
    v.stateBytes !== bytes.length - 12 - n ||
    !/^[a-f0-9]{64}$/.test(v.stateSha256)
  )
    throw Error('Invalid GoldenEye state metadata/settings');
  // SAFETY: complete schema and exact supported settings checked above.
  return { metadata: v as StateMetadata, state: bytes.slice(n + 12) };
}
export function mismatch(m: StateMetadata, core: CoreIdentity): string | null {
  return m.romSha1 !== ROM_SHA1
    ? 'ROM differs'
    : m.core.hash !== core.hash || m.core.workerHash !== core.workerHash
      ? 'Core differs'
      : null;
}
