/** Authored callouts for the decoded Temple rooms; north is decreasing world Z.
 * Shared by navigation, question wording and observer telemetry. These are dojo
 * callouts, not names claimed to come from the original game. */
import type { Point } from '../memory.ts';
import type { Mesh } from './navigation.ts';
import { tileFor } from './navigation.ts';
export const TEMPLE_AREAS = new Map<number, string>([
  [1, 'east D5K stairs'],
  [2, 'armour passage'],
  [3, 'lower east passage'],
  [4, 'lower central D5K room'],
  [5, 'south central stairs'],
  [6, 'south hall'],
  [7, 'southeast stairs'],
  [8, 'southwest stairs'],
  [9, 'upper southeast passage'],
  [10, 'upper southwest passage'],
  [11, 'upper central gallery'],
  [12, 'west south stairs'],
  [13, 'west pistol room'],
  [14, 'west middle stairs'],
  [15, 'northwest DD44 room'],
  [16, 'lower northwest stairs'],
  [17, 'upper northwest stairs'],
  [18, 'upper northeast stairs'],
  [19, 'northeast Klobb room'],
  [20, 'upper east hall'],
  [21, 'upper east corner'],
  [22, 'upper east DD44 room'],
  [23, 'east middle stairs'],
]);
export const placeName = (mesh: Mesh, point: Point, hint?: number): string =>
  TEMPLE_AREAS.get(tileFor(mesh, point, hint).room) ?? 'Temple passage';
