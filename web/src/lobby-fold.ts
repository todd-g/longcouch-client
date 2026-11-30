/*
 * A lobby step that folds away once it's done (play.html, "Get ready"): a
 * moment after the step is done it becomes one quiet row ("✓ Mario Kart 64 ·
 * your copy   Change"), and clicking the row opens the step again. play.js
 * says where the step stands (set); this decides when to fold:
 *
 *  - a while after it's done, and never while the pointer or keyboard focus
 *    is in the step: it waits for them to leave;
 *  - at once, with no wait and no animation, the first time it's done on a
 *    page whose room remembers it folded (sessionStorage), so a reload
 *    doesn't play it again;
 *  - it opens by itself when the step comes undone (a file removed, a box
 *    unticked, a different controller);
 *  - opened by hand, it stays open until it comes undone and is done again.
 */

export interface FoldRow {
  /** What's done, after the check: "Mario Kart 64 · your copy". */
  readonly text: string;
  /** The way back in: "Change", "Check again". */
  readonly action: string;
}

export interface FoldOptions {
  /** sessionStorage key: this room's memory that the step was folded. */
  readonly storeKey: string;
  /** How long a done step stays open first. */
  readonly delayMs?: number;
  /** Opened by a click on the row (not by coming undone). */
  readonly onOpen?: () => void;
}

export interface Fold {
  /** Where the step stands, and what its row says. */
  set(done: boolean, row: FoldRow): void;
  /** Open it, as a click on the row does. */
  open(): void;
  readonly folded: boolean;
}

const LEAVE_DELAY_MS = 1500;

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const store = {
  get: (key: string): boolean => {
    try {
      return sessionStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  },
  set: (key: string, on: boolean): void => {
    try {
      if (on) sessionStorage.setItem(key, '1');
      else sessionStorage.removeItem(key);
    } catch {
      /* private mode: a reload just folds it again */
    }
  },
};

export function foldStep(step: HTMLElement, options: FoldOptions): Fold {
  const delay = options.delayMs ?? 2500;
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'step-fold';
  row.hidden = true;
  const text = document.createElement('span');
  text.className = 'step-fold-text';
  const action = document.createElement('span');
  action.className = 'step-fold-act';
  row.append(text, action);
  step.prepend(row);
  if (!step.hasAttribute('tabindex')) step.tabIndex = -1;

  let done = false;
  let folded = false;
  let pinned = false; // opened by hand: stays open until undone
  let firstDone = true;
  let pointerIn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Keyboard focus, or typing in a field: a mouse click on a checkbox doesn't count.
  const busy = (): boolean => pointerIn || !!step.querySelector(':focus-visible');

  // Change the step's shape, easing its height from the old to the new.
  const reshape = (change: () => void, instant: boolean): void => {
    const visible = step.getClientRects().length > 0;
    if (instant || !visible || reducedMotion() || typeof step.animate !== 'function') {
      change();
      return;
    }
    const from = step.getBoundingClientRect().height;
    change();
    const to = step.getBoundingClientRect().height;
    if (Math.abs(from - to) < 1) return;
    step.style.overflow = 'hidden';
    const anim = step.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: 280,
      easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
    });
    const settle = (): void => {
      step.style.overflow = '';
    };
    anim.onfinish = settle;
    anim.oncancel = settle;
  };

  const fold = (instant: boolean): void => {
    clearTimeout(timer);
    if (folded) return;
    reshape(() => {
      folded = true;
      step.dataset.folded = '1';
      row.hidden = false;
    }, instant);
    store.set(options.storeKey, true);
  };

  const unfold = (): void => {
    clearTimeout(timer);
    if (!folded) return;
    const hadFocus = document.activeElement === row;
    reshape(() => {
      folded = false;
      delete step.dataset.folded;
      row.hidden = true;
    }, false);
    store.set(options.storeKey, false);
    // The row is gone: keep focus in the step rather than losing it to the page.
    if (hadFocus) step.focus({ preventScroll: true });
  };

  const schedule = (ms: number): void => {
    clearTimeout(timer);
    if (!done || folded || pinned) return;
    timer = setTimeout(() => {
      if (!done || folded || pinned || busy()) return; // leaving reschedules it
      fold(false);
    }, ms);
  };

  step.addEventListener('pointerenter', () => {
    pointerIn = true;
  });
  step.addEventListener('pointerleave', () => {
    pointerIn = false;
    schedule(LEAVE_DELAY_MS);
  });
  step.addEventListener('focusout', () => schedule(LEAVE_DELAY_MS));

  const open = (): void => {
    pinned = true;
    unfold();
    options.onOpen?.();
  };
  row.addEventListener('click', open);

  return {
    set(nowDone: boolean, r: FoldRow): void {
      if (text.textContent !== r.text) text.textContent = r.text;
      if (action.textContent !== r.action) action.textContent = r.action;
      if (nowDone === done) return;
      done = nowDone;
      if (!done) {
        pinned = false;
        clearTimeout(timer);
        unfold();
        return;
      }
      const remembered = firstDone && store.get(options.storeKey);
      firstDone = false;
      if (remembered) fold(true);
      else schedule(delay);
    },
    open,
    get folded() {
      return folded;
    },
  };
}
