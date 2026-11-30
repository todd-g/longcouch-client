/*
 * The room's sounds, before a game: a door creaks open when someone arrives
 * and shuts when they leave, a camcorder beeps when a camera turns on, a
 * click when this browser sees a controller, and a cartridge going in when
 * the host starts the game. One in a game: the winner's photobooth shutter
 * (photobooth.ts). The files are web/static/sounds.
 *
 * play.js and voice.js say what happened (roster, camera, controller,
 * gameStarted, gameEnded, leftRoom); this decides whether it makes a sound:
 *
 *  - never for yourself arriving, and never for the people already there
 *    when you walk in;
 *  - someone who leaves and is back within LEAVE_HOLD_MS (a refresh, a
 *    dropped socket) makes neither sound: the door shuts only after the hold;
 *  - a camera beeps only for someone we have seen in the room for a moment,
 *    so walking in on three cameras isn't three beeps, and neither is a
 *    friend walking in with theirs on. Your own always beeps: it says you're
 *    on camera;
 *  - nothing during a game except the start itself (not that either for
 *    someone who walks in on a game already running) and the shutter;
 *  - nothing at all with "Room sounds" off (localStorage lc-room-sounds).
 */

export type Sound = 'arrive' | 'leave' | 'camera' | 'controller' | 'start' | 'shutter';

/** How long someone must be gone before the door shuts. */
export const LEAVE_HOLD_MS = 3000;
/** How long we must have seen someone in the room before their camera beeps. */
export const CAMERA_SETTLE_MS = 4000;
/** The same sound twice within this is one sound. */
export const REPEAT_GAP_MS = 500;

export interface SoundDeps<Timer> {
  readonly play: (sound: Sound) => void;
  readonly now: () => number;
  readonly later: (run: () => void, ms: number) => Timer;
  readonly cancel: (timer: Timer) => void;
}

export interface RoomSounds {
  /**
   * Everyone in the room now, players and people watching, by persistent id.
   * `playing`: the room's game is on. Only the first roster's answer is used:
   * it says we walked in on a game, which isn't a game starting.
   */
  roster(ids: readonly string[], self: string, playing?: boolean): void;
  /** A camera turned on: someone's (their id), or your own. */
  camera(who: string | { readonly self: true }): void;
  /** This browser sees a controller it didn't before. */
  controller(): void;
  gameStarted(): void;
  gameEnded(): void;
  /** The winner's photobooth took its shot. In game too: it's the moment everyone is watching. */
  shutter(): void;
  /** You left: the next room starts from nothing. */
  leftRoom(): void;
}

export function createRoomSounds<Timer>(deps: SoundDeps<Timer>): RoomSounds {
  // null until the first roster: whoever is there then didn't just arrive.
  let known: Map<string, number> | null = null;
  const leaving = new Map<string, Timer>();
  const lastPlayed = new Map<Sound, number>();
  let inGame = false;

  const play = (sound: Sound): void => {
    const now = deps.now();
    const last = lastPlayed.get(sound);
    if (last !== undefined && now - last < REPEAT_GAP_MS) return;
    lastPlayed.set(sound, now);
    deps.play(sound);
  };

  const forget = (): void => {
    for (const timer of leaving.values()) deps.cancel(timer);
    leaving.clear();
  };

  return {
    roster(ids, self, playing = false) {
      if (!known && playing) inGame = true;
      const now = deps.now();
      const next = new Map<string, number>();
      let arrived = false;
      for (const id of ids) {
        if (id === self) continue;
        const since = known?.get(id);
        if (since !== undefined) {
          next.set(id, since);
          continue;
        }
        if (leaving.has(id)) {
          // Back within the hold: they never left, as far as the door goes.
          // SAFETY: has(id) was just true.
          deps.cancel(leaving.get(id) as Timer);
          leaving.delete(id);
          next.set(id, now - CAMERA_SETTLE_MS);
          continue;
        }
        // New to us: someone through the door, or already here as we walk in.
        next.set(id, now);
        if (known) arrived = true;
      }
      if (known) {
        for (const id of known.keys()) {
          if (next.has(id) || leaving.has(id)) continue;
          leaving.set(
            id,
            deps.later(() => {
              leaving.delete(id);
              if (!inGame) play('leave');
            }, LEAVE_HOLD_MS),
          );
        }
      }
      known = next;
      if (arrived && !inGame) play('arrive');
    },

    camera(who) {
      if (inGame) return;
      if (typeof who !== 'string') return play('camera');
      const since = known?.get(who);
      if (since !== undefined && deps.now() - since >= CAMERA_SETTLE_MS) play('camera');
    },

    controller() {
      if (known && !inGame) play('controller');
    },

    gameStarted() {
      if (inGame) return;
      if (known) play('start');
      inGame = true;
      // Whoever is on their way out leaves quietly: the game is on.
      forget();
    },

    gameEnded() {
      inGame = false;
    },

    shutter() {
      if (known) play('shutter');
    },

    leftRoom() {
      forget();
      known = null;
      inGame = false;
    },
  };
}

// ── In the browser ─────────────────────────────────────────────────────────

const FILES: Record<Sound, string> = {
  arrive: '/static/sounds/door-open.mp3',
  leave: '/static/sounds/door-shut.mp3',
  camera: '/static/sounds/camera-on.mp3',
  controller: '/static/sounds/controller-in.mp3',
  start: '/static/sounds/game-start.mp3',
  shutter: '/static/sounds/shutter.mp3',
};
// Under the voices in the room, not over them.
const VOLUME = 0.5;
const PREF_KEY = 'lc-room-sounds';
const TOGGLE_ID = 'opt-room-sounds';

const pref = {
  on: (): boolean => {
    try {
      return localStorage.getItem(PREF_KEY) !== 'off';
    } catch {
      return true;
    }
  },
  set: (on: boolean): void => {
    try {
      if (on) localStorage.removeItem(PREF_KEY);
      else localStorage.setItem(PREF_KEY, 'off');
    } catch {
      /* private mode: the choice lasts until the page goes */
    }
  },
};

interface Player {
  play(sound: Sound): void;
  /** The page is in a room: load the files on the next click or key (or now, if there has been one). */
  arm(): void;
}

/**
 * Plays the files. A browser only lets a page make sound once it has been
 * clicked or typed in, so the files load on the first click or key after the
 * page is in a room (arm), and a sound asked for before that is skipped, not
 * queued: a door that creaks ten seconds late says the wrong thing.
 */
function createPlayer(): Player {
  let context: AudioContext | undefined;
  let gain: GainNode | undefined;
  const buffers = new Map<Sound, AudioBuffer>();
  let on = pref.on();
  let armed = false;

  const load = async (sound: Sound, into: AudioContext): Promise<void> => {
    try {
      const reply = await fetch(FILES[sound]);
      if (!reply.ok) return;
      buffers.set(sound, await into.decodeAudioData(await reply.arrayBuffer()));
    } catch {
      /* a sound that didn't load stays silent */
    }
  };

  const wake = (): void => {
    if (!on || !armed) return;
    if (context) {
      // Suspended, or interrupted by a phone call on iOS.
      if (context.state !== 'running' && context.state !== 'closed') void context.resume().catch(() => undefined);
      return;
    }
    try {
      context = new AudioContext();
    } catch {
      return;
    }
    gain = context.createGain();
    gain.gain.value = VOLUME;
    gain.connect(context.destination);
    // SAFETY: FILES has exactly the Sound keys.
    for (const sound of Object.keys(FILES) as Sound[]) void load(sound, context);
  };

  const play = (sound: Sound): void => {
    const buffer = buffers.get(sound);
    if (!on || !context || !gain || !buffer || context.state !== 'running') return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.start();
  };

  for (const type of ['pointerdown', 'keydown'] as const) {
    window.addEventListener(type, wake, { capture: true, passive: true });
  }

  // "Room sounds" in the room's settings. Turning it on plays the door, so
  // the switch says what it's for.
  const bind = (): void => {
    const box = document.getElementById(TOGGLE_ID);
    if (!(box instanceof HTMLInputElement)) return;
    box.checked = on;
    box.addEventListener('change', () => {
      on = box.checked;
      pref.set(on);
      if (!on) return;
      armed = true;
      wake();
      // The files may still be loading on the very first tick of the box.
      setTimeout(() => play('arrive'), buffers.has('arrive') ? 0 : 400);
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();

  return {
    play,
    arm: () => {
      if (armed) return;
      armed = true;
      if (navigator.userActivation?.hasBeenActive) wake();
    },
  };
}

/** The page's room sounds. Where there is no page, or no sound, they do nothing. */
export function pageRoomSounds(): RoomSounds {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof AudioContext === 'undefined') {
    return createRoomSounds({ play: () => undefined, now: () => 0, later: () => 0, cancel: () => undefined });
  }
  const player = createPlayer();
  const sounds = createRoomSounds({
    play: player.play,
    now: () => Date.now(),
    later: (run, ms) => window.setTimeout(run, ms),
    cancel: (timer: number) => window.clearTimeout(timer),
  });
  return {
    ...sounds,
    roster(ids, self, playing) {
      // In a room: from here the first click or key loads the files.
      player.arm();
      sounds.roster(ids, self, playing);
    },
  };
}
