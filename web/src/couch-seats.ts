/**
 * Couch seats: more players on the host's screen, each on their own controller.
 *
 * The room keeps which seats are on this screen (Convex `couchSeats`); this page
 * keeps which controller plays in each (GamepadManager's slot assignments). The
 * way in lives under the host's own controls, not in the open seats, which are
 * for friends online: "Someone sitting next to you?" there, and pressing a
 * button on a second controller seats it in the next open seat by itself. A seat
 * added with the button takes the first controller nobody plays on whose button
 * is pressed. In the game the solo rollback engine writes each seat's controller
 * to its port (netplay-rollback.js `couchSlots`).
 */
import './pads/guide.ts';

const PAIR_EVERY_MS = 50;

type Acknowledge = (error?: string | null) => void;

/** Where a player on this screen can sit now: the host, alone, in the lobby. */
export interface CouchOffer {
  /** The next open seat (a couch player takes it), or undefined when every seat is taken. */
  readonly slot: number | undefined;
  /** Seats (or unseats) a player on this screen. */
  readonly change: (slot: number, seated: boolean, acknowledge: Acknowledge) => void;
}

let seats: readonly number[] = [];
let offer: CouchOffer | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let changed: (() => void) | undefined;
/** A seat request is on its way: no second one until it's answered. */
let asking = false;
/**
 * Controllers whose seat the host removed: pressing them doesn't seat them again
 * by itself (until they're unplugged, or the host adds a seat with the button).
 */
const declined = new Set<number>();
/**
 * Free controllers' buttons at the last look: a seat needs a press, not a button
 * held since before (a controller just seen counts: its first press shows it).
 */
const wasPressed = new Map<number, boolean>();
/** Fresh presses on free controllers, oldest first, each waiting for an open seat. */
let queued: number[] = [];
/**
 * Seats this page gave a controller before the room said they were taken. The
 * room has the last word: one it doesn't list once the request is answered (a
 * friend came in, which clears couch seats) gives its controller back.
 */
const provisional = new Set<number>();

const pads = () => window.GamepadManager ?? null;

/** The slot -> controller index assignments, for every slot. */
function assigned(): Map<number, number> {
  const out = new Map<number, number>();
  for (const [slot, entry] of Object.entries(pads()?.getAssignments() ?? {})) {
    if (entry) out.set(Number(slot), entry.gamepadIndex);
  }
  return out;
}

/** Controllers nobody plays on. */
function freePads(): number[] {
  const taken = new Set(assigned().values());
  return (pads()?.getDetected() ?? []).map((pad) => pad.index).filter((index) => !taken.has(index));
}

function pressed(index: number | undefined): boolean {
  if (index === undefined) return false;
  const pad = pads()?.nativeGetGamepads()[index];
  return !!pad?.buttons?.some((button) => button.pressed);
}

/** Seats on this screen that have no controller yet. */
function waiting(): number[] {
  const slots = assigned();
  return seats.filter((slot) => !slots.has(slot));
}

/** The host plays on a controller. Until then, the next controller pressed is theirs, not a couch seat's. */
function hostPad(): boolean {
  return assigned().has(0);
}

/** A seat added with the button: the first free controller pressed is theirs. */
function pairPressed(slot: number) {
  const index = freePads().find(pressed);
  if (index === undefined) return;
  declined.delete(index);
  pads()?.reassignSlot(slot, index);
  changed?.();
}

/**
 * Looks at the free controllers: a fresh press joins the queue for a seat. Not
 * while the host is pressing too: a controller that echoes the host's (Steam's
 * virtual pad, say) isn't another person. Nor before the host has a controller:
 * the next one pressed is theirs.
 */
function look() {
  const free = freePads();
  const host = assigned().get(0);
  const hostDown = pressed(host);
  const listening = offer?.slot !== undefined && host !== undefined;
  for (const pad of free) {
    const down = pressed(pad);
    const fresh = down && wasPressed.get(pad) !== true;
    if (fresh && listening && !hostDown && !declined.has(pad) && !queued.includes(pad)) queued.push(pad);
    wasPressed.set(pad, down);
  }
  for (const pad of wasPressed.keys()) if (!free.includes(pad)) wasPressed.delete(pad);
  queued = listening ? queued.filter((pad) => free.includes(pad) && !declined.has(pad)) : [];
}

/** A second controller pressed while there's an open seat: that player sits down. */
function seatPressed(current: CouchOffer) {
  const slot = current.slot;
  const gm = pads();
  if (slot === undefined || !gm || asking || assigned().has(slot)) return;
  const index = queued.shift();
  if (index === undefined) return;
  // Asking first: the reassignment redraws the seats, which mustn't take it back.
  asking = true;
  provisional.add(slot);
  gm.reassignSlot(slot, index);
  changed?.();
  current.change(slot, true, (error) => {
    asking = false;
    if (!error) return;
    provisional.delete(slot);
    gm.clearSlot?.(slot);
    changed?.();
  });
}

function tick() {
  const detected = new Set((pads()?.getDetected() ?? []).map((pad) => pad.index));
  for (const index of declined) if (!detected.has(index)) declined.delete(index);
  look();
  const open = waiting();
  if (open.length) pairPressed(open[0]!);
  else if (offer) seatPressed(offer);
}

/**
 * The seats on this screen right now, and where the next one could go (null:
 * nobody can be added, so nothing listens). A seat that leaves gives its
 * controller back.
 */
function sync(slots: readonly number[], onChange?: () => void, next: CouchOffer | null = null) {
  const now = [...new Set(slots)]
    .filter((slot) => Number.isInteger(slot) && slot > 0 && slot < 4)
    .sort((a, b) => a - b);
  const gm = pads();
  for (const slot of seats) if (!now.includes(slot)) gm?.clearSlot?.(slot);
  for (const slot of provisional) {
    if (now.includes(slot)) provisional.delete(slot);
    else if (!asking) {
      provisional.delete(slot);
      gm?.clearSlot?.(slot);
    }
  }
  seats = now;
  offer = next;
  changed = onChange;
  if (!offer) queued = [];
  if (!seats.length && !offer) {
    clearInterval(timer);
    timer = undefined;
    wasPressed.clear();
    return;
  }
  timer ??= setInterval(tick, PAIR_EVERY_MS);
}

/** The name of the controller playing in this seat, or null while it waits for one. */
function padName(slot: number): string | null {
  const gm = pads();
  const entry = gm?.getAssignments()[String(slot)];
  return entry && gm ? gm.displayName(entry.gamepadId) : null;
}

/** A controller is plugged in that the host doesn't play on. */
function spareController(): boolean {
  return freePads().length > 0;
}

export interface CouchSeatView {
  /** This seat is on the host's screen. */
  readonly seated: boolean;
  /** Removing it is allowed (the host, alone, in the lobby); otherwise no controls. */
  readonly change?: (seated: boolean, acknowledge: Acknowledge) => void;
}

/** "?": the guide to playing on one screen (opens as the room's guides dialog). */
function helpLink(): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'help-q';
  link.href = '/guides/couch';
  link.dataset.guide = 'couch';
  link.target = '_blank';
  link.rel = 'noopener';
  link.setAttribute('aria-label', 'Help: playing on one screen');
  link.title = 'Play on one screen';
  link.textContent = '?';
  return link;
}

/**
 * A couch seat's name row: which controller it's on (or what to do), and Remove.
 * Open seats have no couch controls: they hold the link for friends online.
 */
function renderSeat(seat: Element, slot: number, view: CouchSeatView) {
  const existing = seat.querySelector('.seat-couch');
  const { change, seated } = view;
  if (!change || !seated) {
    existing?.remove();
    return;
  }
  const pad = padName(slot);
  const status = pad
    ? `On ${pad}`
    : hostPad()
      ? 'Hand them a controller and have them press any button'
      : 'Player 1 first: press a button on your controller';
  if (existing?.getAttribute('data-state') === status) return;

  const controls = document.createElement('div');
  controls.className = 'seat-couch';
  controls.dataset.state = status;
  const label = document.createElement('span');
  label.className = 'seat-couch-status';
  label.textContent = status;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'small-btn';
  button.textContent = 'Remove';
  button.setAttribute('aria-label', `Remove Player ${slot + 1}, sitting next to you`);
  button.addEventListener('click', () => {
    // Pressing that controller again shouldn't put them straight back.
    const index = assigned().get(slot);
    if (index !== undefined) declined.add(index);
    button.disabled = true;
    change(false, () => {
      button.disabled = false;
    });
  });
  controls.append(label, button);
  if (existing) existing.replaceWith(controls);
  else (seat.querySelector('.seat-info') ?? seat).append(controls);
}

/**
 * Under the host's own controls: "Someone sitting next to you?", what to do
 * next, and Add Player N for the next open seat. Hidden when nobody can be added
 * (a guest's page, someone else in the room, a game on, or every seat taken).
 */
function renderOffer(box: HTMLElement) {
  const slot = offer?.slot;
  const current = offer;
  if (!current || slot === undefined) {
    box.hidden = true;
    box.replaceChildren();
    delete box.dataset.state;
    return;
  }
  const open = waiting();
  const player = `Player ${(open[0] ?? slot) + 1}`;
  const hint = !hostPad()
    ? 'You each need a controller. Press a button on yours first, then hand them theirs.'
    : open.length
      ? `${player}: press any button on your controller.`
      : 'Hand them a second controller and have them press any button. They play right here on your screen, no link needed.';
  const withButton = !open.length;
  const state = `${hint}:${withButton ? slot : ''}`;
  box.hidden = false;
  if (box.dataset.state === state) return;
  box.dataset.state = state;

  const head = document.createElement('div');
  head.className = 'couch-offer-head';
  const title = document.createElement('span');
  title.className = 'couch-offer-title';
  title.textContent = 'Someone sitting next to you?';
  head.append(title, helpLink());
  const text = document.createElement('p');
  text.className = 'couch-offer-hint';
  text.textContent = hint;
  box.replaceChildren(head, text);
  if (!withButton) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'small-btn';
  button.textContent = `Add them as Player ${slot + 1}`;
  button.setAttribute('aria-label', `Add them as Player ${slot + 1}: someone sitting next to you`);
  button.addEventListener('click', () => {
    button.disabled = true;
    // Any controller pressed now is theirs, one they removed included.
    declined.clear();
    current.change(slot, true, () => {
      button.disabled = false;
    });
  });
  head.append(button);
}

export const couchSeats = { sync, padName, spareController, hostPad, renderSeat, renderOffer, waiting };
