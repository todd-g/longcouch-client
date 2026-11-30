import type { InputSource, Pilot } from '../types.ts';

/*
 * Who pressed what. The colours match dojo.css's --src-* tokens (canvas
 * drawing can't read CSS custom properties cheaply, so they live here too).
 */

export const SOURCES: readonly InputSource[] = ['jev', 'script', 'reflex', 'random', 'human'];

export const SOURCE_COLORS: Readonly<Record<InputSource, string>> = {
  jev: '#5fd27a',
  script: '#5aa8ff',
  reflex: '#ff9a3c',
  random: '#c08cff',
  human: '#f2c84b',
};

export const SOURCE_NAMES: Readonly<Record<InputSource, string>> = {
  jev: 'Jev',
  script: 'Script',
  reflex: 'Reflex',
  random: 'Random',
  human: 'You',
};

export const PILOT_NAMES: Readonly<Record<Pilot, string>> = {
  jev: 'Jev',
  script: 'Script only',
  random: 'Random',
  human: 'You',
};

/** A pilot's name on a battle screen: the script is rules there, not a racing line. */
export const pilotName = (pilot: Pilot, battle: boolean): string =>
  battle && pilot === 'script' ? 'Rules only' : PILOT_NAMES[pilot];

/** Colours for the first question's options, in order: what the timeline and stream are painted with. */
export const ACTION_COLORS: readonly string[] = ['#3fd0c9', '#e8ecf1', '#ff7eb6', '#ffc857', '#9db4ff'];
