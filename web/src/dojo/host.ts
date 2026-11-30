import type { DojoBattleRun } from './battle-types.ts';
import type { DojoMultiHost } from './multi-types.ts';
import type { DojoRun } from './types.ts';

/*
 * What dist/dojo-game.js puts on window beyond the contract (types.ts, which
 * both sides keep byte-identical): how the page signs Jev's requests.
 * One declaration, shared by both bundles.
 */
export interface DojoGameHost extends Partial<DojoMultiHost> {
  create(container: HTMLElement, rom: ArrayBuffer): Promise<DojoRun | DojoBattleRun>;
  /** Headers for every /api/dojo/decide request: the signed-in admin's bearer in production. */
  authorize(headers: () => Promise<Record<string, string>>): void;
}

declare global {
  interface Window {
    KNDojoGame?: DojoGameHost;
  }
}
