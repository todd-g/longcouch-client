/**
 * controller-settings.js — the controller panel
 *
 * One dialog for a player on a controller, in three parts:
 *   1. Your controller: which pad is yours (pick one when several are
 *      connected), and the Switch 2 Pro's Connect (switch2-usb.js).
 *   2. Check it: this game's "press each once" drill (KNKeys.mountCheck, the
 *      same one the lobby uses), or a live stick preview where that isn't loaded.
 *   3. Change buttons: the mapping, with Quick setup. Stick range,
 *      sensitivity and deadzone sit under a closed "Fine-tune the sticks".
 *
 * Opened from the room's Controller button (play.js) and the lobby's
 * Configure Controller; demo.html opens it too. While it's open the game
 * reads no local input (KNState.remapActive). Styles are injected here so
 * the panel looks the same on every page that loads it; they use the room's
 * tokens (play.css) with fallbacks.
 *
 * Consumed by: play.js, demo.js
 * Exposes: window.ControllerSettings { open, close, toggle, isOpen, configure, startQuickSetup }
 */
(function () {
  'use strict';

  // ── Styles ──────────────────────────────────────────────────────
  const _style = document.createElement('style');
  _style.textContent = `
#controller-settings{--cs-bg:var(--bg,#0e1218);--cs-bg2:var(--bg2,#151b25);--cs-line:var(--line,#242c39);--cs-text:var(--text,#e8ecf1);--cs-muted:var(--muted,#8b95a5);--cs-accent:var(--accent,#5aa8ff);--cs-ink:var(--accent-ink,#061020);--cs-ok:#3fb950;--cs-display:var(--font-display,'Barlow Condensed','Arial Narrow',sans-serif);--cs-body:var(--font-body,'IBM Plex Sans',system-ui,sans-serif);width:min(640px,calc(100vw - 32px));max-height:calc(100dvh - 32px);margin:auto;padding:0;overflow:auto;overscroll-behavior:contain;border:1px solid var(--cs-line);border-radius:10px;background:var(--cs-bg);color:var(--cs-text);font:400 15px/1.45 var(--cs-body);box-shadow:0 24px 80px rgb(0 0 0 / .6)}
#controller-settings::backdrop{background:rgb(4 7 12 / .72)}
#controller-settings[open]{animation:cs-in .16s ease-out}
@keyframes cs-in{from{opacity:0}}
#controller-settings *{box-sizing:border-box}
#controller-settings button{font-family:var(--cs-body)}
#controller-settings button:focus-visible,#controller-settings summary:focus-visible,#controller-settings input:focus-visible,#controller-settings a:focus-visible{outline:2px solid var(--cs-accent);outline-offset:2px}
#controller-settings .cs-head{position:relative;padding:18px 56px 0 22px}
#controller-settings .cs-title{margin:0;font:700 30px/1 var(--cs-display);letter-spacing:.02em;text-transform:uppercase}
#controller-settings .cs-sub{margin:6px 0 0;color:var(--cs-muted)}
#controller-settings button.cs-x{position:absolute;top:12px;right:12px;width:36px;height:36px;min-height:0;padding:0;border:1px solid transparent;border-radius:4px;background:none;color:var(--cs-muted);font-size:24px;line-height:1;cursor:pointer}
#controller-settings button.cs-x:hover{border-color:var(--cs-line);color:var(--cs-text)}
#controller-settings .cs-part{padding:18px 22px 0}
#controller-settings .cs-part + .cs-part{margin-top:18px;border-top:1px solid var(--cs-line)}
#controller-settings .cs-h{display:flex;align-items:center;gap:10px;margin:0 0 10px;font:700 21px/1.1 var(--cs-display);letter-spacing:.03em;text-transform:uppercase}
#controller-settings .cs-num{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--cs-line);color:var(--cs-text);font:600 14px/1 var(--cs-body);letter-spacing:0}
#controller-settings .cs-p{margin:0 0 10px;color:var(--cs-muted)}
#controller-settings .cs-p:last-child{margin-bottom:0}
#controller-settings a{color:var(--cs-accent)}
#controller-settings .cs-pads{display:grid;gap:6px;margin:0 0 10px;padding:0;list-style:none}
#controller-settings .cs-pad{display:flex;align-items:center;gap:12px;min-height:52px;padding:8px 12px;border:1px solid var(--cs-line);border-radius:8px;background:var(--cs-bg2)}
#controller-settings label.cs-pad{cursor:pointer}
#controller-settings .cs-pad:has(input:checked),#controller-settings .cs-pad.cs-only{border-color:color-mix(in srgb,var(--cs-accent) 60%,var(--cs-line))}
#controller-settings .cs-pad input{width:18px;height:18px;margin:0;accent-color:var(--cs-accent)}
#controller-settings .cs-pad-icon{flex:none;width:28px;height:28px;background:currentColor;color:var(--cs-muted);-webkit-mask:var(--cs-icon-pad) center/contain no-repeat;mask:var(--cs-icon-pad) center/contain no-repeat}
#controller-settings .cs-pad.cs-live .cs-pad-icon{color:var(--cs-accent)}
#controller-settings .cs-pad-text{display:grid;min-width:0;flex:1}
#controller-settings .cs-pad-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#controller-settings .cs-pad-note{font-size:13px;color:var(--cs-muted)}
#controller-settings .cs-tag{flex:none;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--cs-ok) 22%,transparent);color:#8be59c;font-size:13px;font-weight:600}
#controller-settings .cs-aside{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0;padding:10px 12px;border:1px dashed var(--cs-line);border-radius:8px;color:var(--cs-muted);font-size:14px}
#controller-settings .cs-aside span{flex:1 1 260px}
#controller-settings .cs-btn{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:8px 14px;border:1px solid var(--cs-line);border-radius:6px;background:var(--cs-line);color:var(--cs-text);font:600 14px/1.2 var(--cs-body);cursor:pointer;white-space:nowrap}
#controller-settings .cs-btn:hover{background:#2f3a4d}
#controller-settings .cs-btn.cs-primary{border-color:var(--cs-accent);background:var(--cs-accent);color:var(--cs-ink)}
#controller-settings .cs-btn.cs-primary:hover{filter:brightness(1.08)}
#controller-settings .cs-btn.cs-quiet{border-color:transparent;background:transparent;color:var(--cs-accent);font-weight:500;padding-inline:4px}
#controller-settings .cs-btn.cs-quiet:hover{text-decoration:underline;text-underline-offset:3px}
#controller-settings .cs-check.cc{display:grid;grid-template-columns:150px minmax(0,1fr);gap:10px 16px;align-items:start}
#controller-settings .cs-map-intro{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;margin-bottom:12px}
#controller-settings .cs-map-intro .cs-p{flex:1 1 280px;margin:0}
#controller-settings .cs-map-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 16px}
#controller-settings .cs-map-group{grid-column:1/-1;margin-top:8px;font:600 13px/1 var(--cs-body);color:var(--cs-muted)}
#controller-settings .cs-map-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:38px;padding:3px 0;border-bottom:1px solid var(--cs-line)}
#controller-settings .cs-map-label{font-size:14px;font-weight:500}
#controller-settings button.cs-bind{min-width:104px;min-height:32px;max-width:60%;padding:4px 10px;border:1px solid #3d4a5e;border-bottom-width:2px;border-radius:4px;background:var(--cs-bg2);color:var(--cs-text);font:600 13px/1.1 var(--cs-body);text-align:center;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#controller-settings button.cs-bind:hover{border-color:var(--cs-accent)}
#controller-settings button.cs-bind.cs-unset{color:var(--cs-muted);font-weight:400}
#controller-settings button.cs-bind.listening{border-color:var(--cs-accent);color:var(--cs-accent);animation:cs-pulse 1s infinite}
@keyframes cs-pulse{0%,100%{opacity:1}50%{opacity:.55}}
#controller-settings details{margin-top:14px;border:1px solid var(--cs-line);border-radius:8px;background:var(--cs-bg2)}
#controller-settings summary{display:flex;align-items:center;gap:8px;min-height:44px;padding:10px 14px;font-weight:600;cursor:pointer;list-style:none}
#controller-settings summary::-webkit-details-marker{display:none}
#controller-settings summary::before{content:'';width:8px;height:8px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(-45deg);transition:transform .15s}
#controller-settings details[open] > summary::before{transform:rotate(45deg)}
#controller-settings .cs-fine-body{padding:4px 14px 14px}
#controller-settings .cs-viz-row{display:flex;gap:24px;justify-content:center;align-items:flex-start;margin:4px 0 14px}
#controller-settings .cs-viz-label{margin-bottom:6px;font-size:13px;color:var(--cs-muted);text-align:center}
#controller-settings .cs-viz-coords{margin-top:4px;font:12px/1.2 ui-monospace,monospace;color:var(--cs-muted);text-align:center;white-space:pre}
#controller-settings .cs-no-gamepad{font-size:13px;color:var(--cs-muted);text-align:center}
#controller-settings .cs-slider-row{margin-bottom:14px}
#controller-settings .cs-slider-header{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px}
#controller-settings .cs-slider-name{font-size:14px;font-weight:600}
#controller-settings .cs-slider-val{font:600 13px/1 ui-monospace,monospace;color:var(--cs-accent)}
#controller-settings .cs-slider-hint{margin-top:3px;font-size:13px;color:var(--cs-muted)}
#controller-settings .cs-slider-scale{display:flex;justify-content:space-between}
#controller-settings input[type='range']{width:100%;margin:6px 0;accent-color:var(--cs-accent)}
#controller-settings .cs-dz-card{margin-bottom:8px}
#controller-settings .cs-dz-title{font-size:13px;color:var(--cs-muted)}
#controller-settings .cs-dz-row{display:flex;align-items:center;gap:10px}
#controller-settings .cs-dz-axis{width:14px;font-size:13px;color:var(--cs-muted)}
#controller-settings .cs-dz-val{width:36px;font:12px/1 ui-monospace,monospace;color:var(--cs-muted);text-align:right}
#controller-settings .cs-fine-foot{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid var(--cs-line)}
#controller-settings .cs-fine-foot label{display:flex;align-items:center;gap:8px;font-size:14px;cursor:pointer}
#controller-settings .cs-fine-foot input{width:16px;height:16px;accent-color:var(--cs-accent)}
#controller-settings .cs-foot{position:sticky;bottom:0;display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:22px;padding:12px 22px;border-top:1px solid var(--cs-line);background:var(--cs-bg)}
#controller-settings .cs-foot .cs-primary{margin-left:auto;min-width:96px}
#controller-settings #ingame-remap{z-index:5}
@media (max-width:560px){#controller-settings{width:calc(100vw - 16px);max-height:calc(100dvh - 16px)}#controller-settings .cs-head{padding:14px 52px 0 16px}#controller-settings .cs-title{font-size:26px}#controller-settings .cs-part{padding:16px 16px 0}#controller-settings .cs-foot{padding:10px 16px}#controller-settings .cs-check.cc{grid-template-columns:92px minmax(0,1fr);gap:8px 10px}#controller-settings .cs-map-grid{grid-template-columns:minmax(0,1fr)}}
@media (prefers-reduced-motion:reduce){#controller-settings[open],#controller-settings button.cs-bind.listening{animation:none}}
  `;
  document.head.appendChild(_style);

  const ICON_PAD =
    "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7 7h10a5 5 0 0 1 4.9 6l-.8 4a2.6 2.6 0 0 1-4.6 1.1L14.8 16H9.2l-1.7 2.1A2.6 2.6 0 0 1 2.9 17l-.8-4A5 5 0 0 1 7 7zm0 3v1.5H5.5v1.5H7v1.5h1.5V13H10v-1.5H8.5V10H7zm9.5 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm-2 2a1 1 0 1 0 0 2 1 1 0 0 0 0-2z'/%3E%3C/svg%3E\")";

  let _dialog = null; // the <dialog>, made once
  let _inner = null; // its content, rebuilt on every render
  let _isOpen = false;
  let _loopId = null;
  let _check = null; // KNKeys.mountCheck while open
  let _fineOpen = false; // "Fine-tune the sticks" stays as the player left it
  let _keysOpen = false; // so does "Keyboard keys, one at a time"
  let _wasHeld = false; // KNState.remapActive before the panel opened
  let _remapHome = null; // where #ingame-remap lives while the panel is closed

  // What the page tells the panel (play.js configure()); demo.html uses the defaults.
  const _cfg = {
    slot: () => 0, // the player's slot: their pad is the one assigned to it
    gameId: () => null, // known_roms.json game_id, for the drill
    onKeys: null, // "Use keyboard instead": opens the keys helper
  };
  const mySlot = () => {
    const s = _cfg.slot?.();
    return Number.isInteger(s) && s >= 0 ? s : 0;
  };

  // ── Key name lookup (keyCode → display string) ──────────────────
  const KEY_NAMES = {
    8: 'Bksp',
    9: 'Tab',
    13: 'Enter',
    16: 'Shift',
    17: 'Ctrl',
    18: 'Alt',
    20: 'Caps',
    27: 'Esc',
    32: 'Space',
    37: '←',
    38: '↑',
    39: '→',
    40: '↓',
    46: 'Del',
    91: 'Meta',
    186: ';',
    187: '=',
    188: ',',
    189: '-',
    190: '.',
    191: '/',
    192: '`',
    219: '[',
    220: '\\',
    221: ']',
    222: "'",
  };
  const keyName = (code) => {
    if (KEY_NAMES[code]) return KEY_NAMES[code];
    if (code >= 65 && code <= 90) return String.fromCharCode(code);
    if (code >= 48 && code <= 57) return String(code - 48);
    if (code >= 96 && code <= 105) return 'Num' + (code - 96);
    if (code >= 112 && code <= 123) return 'F' + (code - 111);
    return '?';
  };

  // ── N64 button definitions (label, bitIndex, group) ──────────────
  const N64_BUTTONS = [
    { label: 'A', bit: 0, group: 'face' },
    { label: 'B', bit: 1, group: 'face' },
    { label: 'Start', bit: 3, group: 'face' },
    { label: 'Z', bit: 12, group: 'face' },
    { label: 'L', bit: 10, group: 'face' },
    { label: 'R', bit: 11, group: 'face' },
    { label: 'D-pad up', bit: 4, group: 'dpad' },
    { label: 'D-pad down', bit: 5, group: 'dpad' },
    { label: 'D-pad left', bit: 6, group: 'dpad' },
    { label: 'D-pad right', bit: 7, group: 'dpad' },
    { label: 'Stick up', bit: 19, group: 'stick' },
    { label: 'Stick down', bit: 18, group: 'stick' },
    { label: 'Stick left', bit: 17, group: 'stick' },
    { label: 'Stick right', bit: 16, group: 'stick' },
    { label: 'C up', bit: 23, group: 'cbutton' },
    { label: 'C down', bit: 22, group: 'cbutton' },
    { label: 'C left', bit: 20, group: 'cbutton' },
    { label: 'C right', bit: 21, group: 'cbutton' },
  ];

  const GROUP_LABELS = {
    face: 'Buttons',
    dpad: 'D-pad',
    stick: 'Stick',
    cbutton: 'C buttons',
  };

  // ── DOM helpers ──────────────────────────────────────────────────
  const el = (tag, attrs, ...children) => {
    const e = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className') e.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
        else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children) {
      if (typeof c === 'string') e.appendChild(document.createTextNode(c));
      else if (c) e.appendChild(c);
    }
    return e;
  };

  // ── The game's input, held while the panel is open ───────────────
  // Quick setup and a rebind release KNState.remapActive when they end;
  // the panel's loop takes it back while it's still open.
  const hold = () => {
    if (window.KNState && _isOpen) window.KNState.remapActive = true;
  };

  // ── Keyboard map helpers ──────────────────────────────────────────
  const getKeyboardMap = () => {
    try {
      const saved = localStorage.getItem('keyboard-mapping');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Object.keys(parsed).length > 0) {
          const map = {};
          for (const k in parsed) map[parseInt(k, 10)] = parsed[k];
          return map;
        }
      }
    } catch (_) {}
    return Object.assign({}, KNShared.DEFAULT_N64_KEYMAP);
  };

  const saveKeyboardMap = (map) => {
    localStorage.setItem('keyboard-mapping', JSON.stringify(map));
    // Tell the netplay engine to re-read its cached keymap. Without
    // this, _p1KeyMap stays at whatever was loaded at emulator-ready
    // and the remap doesn't reach readLocalInput.
    window.NetplayRollback?.refreshKeyMap?.();
    window.NetplayStreaming?.refreshKeyMap?.();
  };

  // Invert { keyCode: bitIndex } → { bitIndex: keyCode }
  const invertKeyMap = (map) => {
    const inv = {};
    for (const [kc, bit] of Object.entries(map)) inv[bit] = parseInt(kc, 10);
    return inv;
  };

  // ── This player's pad ─────────────────────────────────────────────
  const myPadIndex = () => GamepadManager.getAssignments()[mySlot()]?.gamepadIndex;
  const myProfile = () => GamepadManager.getActiveProfile(mySlot());
  const myPad = () => {
    const idx = myPadIndex();
    return idx === undefined ? null : APISandbox.nativeGetGamepads()[idx] || null;
  };

  // A pad's own names for its buttons ("A", "LB", "Left stick"), from the
  // guides' controller data when the keys bundle is loaded.
  const padNamer = () => {
    const pad = myPad();
    const names = window.KNKeys?.padNames;
    if (!pad || !names) return null;
    const family = names.detectFamily(pad.id);
    return {
      button: (i) => names.buttonName(family, i, pad.mapping),
      axis: (i, positive) => {
        const name = names.axisName(family, i, pad.mapping);
        if (pad.mapping !== 'standard') return `${name} ${positive ? '+' : '−'}`;
        const dir = i % 2 === 0 ? (positive ? 'right' : 'left') : positive ? 'down' : 'up';
        return `${name} ${dir}`;
      },
    };
  };

  const getGamepadBindingName = (bit, profile, namer) => {
    if (!profile) return null;
    const button = (i) => (namer ? namer.button(Number(i)) : `Button ${i}`);
    const axis = (i, positive) => (namer ? namer.axis(Number(i), positive) : `Axis ${i} ${positive ? '+' : '−'}`);
    for (const [btnIdx, bitmask] of Object.entries(profile.buttons)) {
      if (bitmask === 1 << bit) return button(btnIdx);
    }
    // C buttons from the right stick
    if (profile.axisButtons) {
      for (const [axIdx, cfg] of Object.entries(profile.axisButtons)) {
        if (cfg.pos & (1 << bit)) return axis(axIdx, true);
        if (cfg.neg & (1 << bit)) return axis(axIdx, false);
      }
    }
    // D-pad from a hat-switch axis (GamepadManager.hatBits)
    if (profile.hat && bit >= 4 && bit <= 7) return 'D-pad';
    // Analog stick axes
    if (profile.axes) {
      for (const [, cfg] of Object.entries(profile.axes)) {
        if (cfg.bits?.[0] === bit) return axis(cfg.index, true);
        if (cfg.bits?.[1] === bit) return axis(cfg.index, false);
      }
    }
    return null;
  };

  // ── Rebind state ──────────────────────────────────────────────────
  let _rebindCell = null;
  let _rebindKeyHandler = null;
  let _rebindPollId = null;
  let _rebindBaselineAxes = null;

  const cancelRebind = () => {
    if (_rebindCell) {
      _rebindCell.classList.remove('listening');
      _rebindCell.textContent = _rebindCell.dataset.prevText || 'Not set';
    }
    if (_rebindKeyHandler) {
      document.removeEventListener('keydown', _rebindKeyHandler, true);
      _rebindKeyHandler = null;
    }
    if (_rebindPollId) {
      APISandbox.nativeCancelRAF(_rebindPollId);
      _rebindPollId = null;
    }
    _rebindCell = null;
    _rebindBaselineAxes = null;
    if (window.KNState) window.KNState.remapActive = _isOpen;
  };

  const startRebind = (cell, type, bit) => {
    cancelRebind();
    _rebindCell = cell;
    cell.dataset.prevText = cell.textContent;
    const isAxisBit = bit >= 16 && bit <= 23;
    cell.textContent = type === 'keyboard' ? 'Press a key' : isAxisBit ? 'Button or stick' : 'Press a button';
    cell.classList.add('listening');
    if (window.KNState) window.KNState.remapActive = true;

    if (type === 'keyboard') {
      _rebindKeyHandler = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          cancelRebind();
          return;
        }
        const kc = e.keyCode;
        const map = getKeyboardMap();
        // Clear old binding for this key (swap behavior)
        for (const k of Object.keys(map)) {
          if (parseInt(k, 10) === kc) delete map[k];
        }
        // Clear old key for this bit
        for (const [k, v] of Object.entries(map)) {
          if (v === bit) delete map[k];
        }
        map[kc] = bit;
        saveKeyboardMap(map);
        cancelRebind();
        refreshMappingGrid();
      };
      document.addEventListener('keydown', _rebindKeyHandler, true);
      return;
    }

    // Escape stops listening for a pad too, without closing the panel.
    _rebindKeyHandler = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancelRebind();
    };
    document.addEventListener('keydown', _rebindKeyHandler, true);

    // Capture baseline axes so sticks already held don't trigger immediately
    _rebindBaselineAxes = {};
    const initGp = myPad();
    if (initGp) {
      for (let ai = 0; ai < initGp.axes.length; ai++) _rebindBaselineAxes[ai] = initGp.axes[ai];
    }

    const isStick = bit >= 16 && bit <= 19;
    const isCButton = bit >= 20 && bit <= 23;

    // Poll this player's pad for a button press or axis movement.
    // Use native rAF (not setInterval) so gamepad state is fresh — browsers
    // only update gamepad snapshots once per animation frame.
    const pollRebind = () => {
      if (!_rebindCell) return; // cancelled
      _rebindPollId = APISandbox.nativeRAF(pollRebind);
      const gp = myPad();
      if (!gp) return;

      // Check buttons
      for (let b = 0; b < gp.buttons.length; b++) {
        if (gp.buttons[b].pressed) {
          const activeProfile = myProfile();
          if (activeProfile) {
            const profile = JSON.parse(JSON.stringify(activeProfile.profile));
            // Clear old button binding for this bit
            for (const k of Object.keys(profile.buttons)) {
              if (profile.buttons[k] === 1 << bit) delete profile.buttons[k];
            }
            profile.buttons[b] = 1 << bit;
            // Clear conflicting axis entry for stick bits
            if (isStick && profile.axes) {
              for (const name of Object.keys(profile.axes)) {
                const cfg = profile.axes[name];
                if (cfg.bits?.[0] === bit || cfg.bits?.[1] === bit) {
                  delete profile.axes[name];
                }
              }
            }
            // Clear conflicting axisButton entry for C-button bits
            if (isCButton && profile.axisButtons) {
              for (const idx of Object.keys(profile.axisButtons)) {
                const cfg = profile.axisButtons[idx];
                cfg.pos &= ~(1 << bit);
                cfg.neg &= ~(1 << bit);
                if (!cfg.pos && !cfg.neg) delete profile.axisButtons[idx];
              }
            }
            GamepadManager.saveGamepadProfile(activeProfile.id, profile);
          }
          cancelRebind();
          refreshMappingGrid();
          return;
        }
      }

      // Check axes for stick and C-button bits
      if (isStick || isCButton) {
        for (let ai = 0; ai < gp.axes.length; ai++) {
          const val = gp.axes[ai];
          const base = _rebindBaselineAxes?.[ai] ?? 0;
          // Past 1 is a hat-switch D-pad at rest; its axis is never a stick.
          if (ai === myProfile()?.profile?.hat?.index || Math.abs(val) > 1.01 || Math.abs(base) > 1.01) continue;
          if (Math.abs(val) > 0.5 && Math.abs(val - base) > 0.3) {
            const activeProfile = myProfile();
            if (activeProfile) {
              const profile = JSON.parse(JSON.stringify(activeProfile.profile));
              const isPositive = val > 0;
              // Clear old button binding for this bit
              for (const k of Object.keys(profile.buttons)) {
                if (profile.buttons[k] === 1 << bit) delete profile.buttons[k];
              }
              if (isStick) {
                const axisGroup = bit === 16 || bit === 17 ? 'stickX' : 'stickY';
                if (!profile.axes) profile.axes = {};
                const existing = profile.axes[axisGroup] || {};
                const defaultBits = axisGroup === 'stickX' ? [16, 17] : [18, 19];
                profile.axes[axisGroup] = {
                  index: ai,
                  bits: [
                    isPositive ? bit : (existing.bits?.[0] ?? defaultBits[0]),
                    isPositive ? (existing.bits?.[1] ?? defaultBits[1]) : bit,
                  ],
                };
              } else {
                if (!profile.axisButtons) profile.axisButtons = {};
                // Clear old axisButton for this bit
                for (const idx of Object.keys(profile.axisButtons)) {
                  const cfg = profile.axisButtons[idx];
                  cfg.pos &= ~(1 << bit);
                  cfg.neg &= ~(1 << bit);
                  if (!cfg.pos && !cfg.neg) delete profile.axisButtons[idx];
                }
                if (!profile.axisButtons[ai]) profile.axisButtons[ai] = { pos: 0, neg: 0 };
                if (isPositive) {
                  profile.axisButtons[ai].pos |= 1 << bit;
                } else {
                  profile.axisButtons[ai].neg |= 1 << bit;
                }
              }
              GamepadManager.saveGamepadProfile(activeProfile.id, profile);
            }
            cancelRebind();
            refreshMappingGrid();
            return;
          }
        }
      }
    };
    _rebindPollId = APISandbox.nativeRAF(pollRebind);
  };

  // ── Mapping grids ─────────────────────────────────────────────────
  let _padGridEl = null;
  let _keyGridEl = null;

  const refreshMappingGrid = () => {
    if (_padGridEl) populateMappingGrid(_padGridEl, 'gamepad');
    if (_keyGridEl) populateMappingGrid(_keyGridEl, 'keyboard');
  };

  // One column of bindings, grouped (Buttons, D-pad, Stick, C buttons).
  const populateMappingGrid = (grid, type) => {
    grid.replaceChildren();
    const invKb = type === 'keyboard' ? invertKeyMap(getKeyboardMap()) : null;
    const profile = type === 'gamepad' ? myProfile()?.profile || null : null;
    const namer = type === 'gamepad' ? padNamer() : null;
    let lastGroup = null;
    for (const btn of N64_BUTTONS) {
      if (btn.group !== lastGroup) {
        grid.appendChild(el('div', { className: 'cs-map-group' }, GROUP_LABELS[btn.group]));
        lastGroup = btn.group;
      }
      let name;
      if (type === 'keyboard') {
        const code = invKb[btn.bit];
        name = code !== undefined ? keyName(code) : null;
      } else {
        name = getGamepadBindingName(btn.bit, profile, namer);
      }
      const cell = el(
        'button',
        {
          type: 'button',
          className: `cs-bind${name ? '' : ' cs-unset'}`,
          'aria-label': `${btn.label}: ${name || 'not set'}. Change it`,
          onClick: () => startRebind(cell, type, btn.bit),
        },
        name || 'Not set',
      );
      grid.appendChild(
        el('div', { className: 'cs-map-row' }, el('span', { className: 'cs-map-label' }, btn.label), cell),
      );
    }
  };

  // ── Stick preview ─────────────────────────────────────────────────
  let _vizLeftDot = null;
  let _vizLeftDzRing = null;
  let _vizLeftRangeRing = null;
  let _vizLeftCoords = null;
  let _vizRightDot = null;
  let _vizRightDzRing = null;
  let _vizRightCoords = null;
  let _vizNoGamepad = null;
  let _vizTrailDots = [];
  let _trailHistory = [
    { x: 60, y: 60 },
    { x: 60, y: 60 },
  ];

  const resetViz = () => {
    _vizLeftDot = null;
    _vizLeftDzRing = null;
    _vizLeftRangeRing = null;
    _vizLeftCoords = null;
    _vizRightDot = null;
    _vizRightDzRing = null;
    _vizRightCoords = null;
    _vizNoGamepad = null;
    _vizTrailDots = [];
    _trailHistory = [
      { x: 60, y: 60 },
      { x: 60, y: 60 },
    ];
  };

  const buildViz = (parent) => {
    const row = el('div', { className: 'cs-viz-row' });

    // Stick (120×120)
    const leftDiv = el('div');
    leftDiv.appendChild(el('div', { className: 'cs-viz-label' }, 'Stick'));
    const leftSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    leftSvg.setAttribute('width', '120');
    leftSvg.setAttribute('height', '120');
    leftSvg.setAttribute('aria-hidden', 'true');
    leftSvg.innerHTML = `
      <circle cx="60" cy="60" r="56" fill="none" stroke="#242c39" stroke-width="1.5"/>
      <circle cx="60" cy="60" r="37" fill="none" stroke="#3d4a5e" stroke-width="1" stroke-dasharray="3,3" class="cs-range-ring"/>
      <circle cx="60" cy="60" r="8" fill="rgba(255,123,114,0.08)" stroke="#ff7b72" stroke-width="1" stroke-opacity="0.5" class="cs-dz-ring"/>
      <line x1="60" y1="8" x2="60" y2="112" stroke="#242c39" stroke-width="0.5"/>
      <line x1="8" y1="60" x2="112" y2="60" stroke="#242c39" stroke-width="0.5"/>
      <circle cx="60" cy="60" r="2.5" fill="#5aa8ff" opacity="0.2" class="cs-trail-2"/>
      <circle cx="60" cy="60" r="3" fill="#5aa8ff" opacity="0.4" class="cs-trail-1"/>
      <circle cx="60" cy="60" r="5" fill="#5aa8ff" class="cs-dot"/>
    `;
    _vizLeftDot = leftSvg.querySelector('.cs-dot');
    _vizLeftDzRing = leftSvg.querySelector('.cs-dz-ring');
    _vizLeftRangeRing = leftSvg.querySelector('.cs-range-ring');
    _vizTrailDots = [leftSvg.querySelector('.cs-trail-1'), leftSvg.querySelector('.cs-trail-2')];
    leftDiv.appendChild(leftSvg);
    _vizLeftCoords = el('div', { className: 'cs-viz-coords' }, 'X:   0%  Y:   0%');
    leftDiv.appendChild(_vizLeftCoords);

    // C stick (80×80)
    const rightDiv = el('div');
    rightDiv.appendChild(el('div', { className: 'cs-viz-label' }, 'C stick'));
    const rightSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    rightSvg.setAttribute('width', '80');
    rightSvg.setAttribute('height', '80');
    rightSvg.setAttribute('aria-hidden', 'true');
    rightSvg.innerHTML = `
      <circle cx="40" cy="40" r="36" fill="none" stroke="#242c39" stroke-width="1.5"/>
      <circle cx="40" cy="40" r="24" fill="none" stroke="#3d4a5e" stroke-width="1" stroke-dasharray="3,3"/>
      <circle cx="40" cy="40" r="5" fill="rgba(255,123,114,0.08)" stroke="#ff7b72" stroke-width="1" stroke-opacity="0.5" class="cs-dz-ring"/>
      <line x1="40" y1="6" x2="40" y2="74" stroke="#242c39" stroke-width="0.5"/>
      <line x1="6" y1="40" x2="74" y2="40" stroke="#242c39" stroke-width="0.5"/>
      <circle cx="40" cy="40" r="4" fill="#f5c518" class="cs-dot"/>
    `;
    _vizRightDot = rightSvg.querySelector('.cs-dot');
    _vizRightDzRing = rightSvg.querySelector('.cs-dz-ring');
    rightDiv.appendChild(rightSvg);
    _vizRightCoords = el('div', { className: 'cs-viz-coords' }, 'X:   0%  Y:   0%');
    rightDiv.appendChild(_vizRightCoords);

    row.appendChild(leftDiv);
    row.appendChild(rightDiv);
    parent.appendChild(row);

    _vizNoGamepad = el('p', { className: 'cs-no-gamepad', hidden: true }, 'No controller yet.');
    parent.appendChild(_vizNoGamepad);
  };

  // Read hardware stick axes with polarity, rest position and axisRange applied (see GamepadManager.axisTransform),
  // but before deadzone/range/sensitivity, so the dot moves the way the stick does
  const readRawAxes = () => {
    const activeProfile = myProfile();
    if (!activeProfile) return null;
    const gpIndex = myPadIndex();
    if (gpIndex === undefined) return null;
    const gp = APISandbox.nativeGetGamepads()[gpIndex];
    if (!gp) return null;
    const profile = activeProfile.profile;
    const axes = profile.axes || {};

    // Find C-stick axes from profile.axisButtons (fallback to 2,3)
    let cxIdx = -1,
      cyIdx = -1;
    const axBtn = profile.axisButtons;
    if (axBtn) {
      for (const [idx, cfg] of Object.entries(axBtn)) {
        const ai = parseInt(idx, 10);
        if (cfg.pos & ((1 << 20) | (1 << 21)) || cfg.neg & ((1 << 20) | (1 << 21))) cxIdx = ai;
        if (cfg.pos & ((1 << 22) | (1 << 23)) || cfg.neg & ((1 << 22) | (1 << 23))) cyIdx = ai;
      }
    }
    if (cxIdx < 0) cxIdx = 2;
    if (cyIdx < 0) cyIdx = 3;

    const read = (name, index) =>
      index < gp.axes.length
        ? GamepadManager.axisTransform(profile, name)(gp.axes[index], GamepadManager.axisCenter(gpIndex, index))
        : 0;
    return {
      lx: axes.stickX ? read('lx', axes.stickX.index) : 0,
      ly: axes.stickY ? read('ly', axes.stickY.index) : 0,
      cx: read('cx', cxIdx),
      cy: read('cy', cyIdx),
    };
  };

  const updateViz = () => {
    if (!_vizLeftDot) return;
    const settings = GamepadManager.getCurrentSettings();

    // Update deadzone + range rings
    const dzRadiusL = Math.round(56 * settings.deadzones.lx);
    _vizLeftDzRing?.setAttribute('r', String(Math.max(dzRadiusL, 2)));
    const rangeRadius = Math.round(56 * (settings.range / 100));
    _vizLeftRangeRing?.setAttribute('r', String(rangeRadius));
    const dzRadiusR = Math.round(36 * settings.deadzones.cx);
    _vizRightDzRing?.setAttribute('r', String(Math.max(dzRadiusR, 2)));

    const raw = readRawAxes();
    if (_vizNoGamepad) _vizNoGamepad.hidden = !!raw;
    if (!raw) return;

    // Map raw [-1, 1] to SVG coords
    const lx = 60 + raw.lx * 52;
    const ly = 60 + raw.ly * 52;

    _trailHistory.push({ x: lx, y: ly });
    if (_trailHistory.length > 3) _trailHistory.shift();
    if (_vizTrailDots[0]) {
      _vizTrailDots[0].setAttribute('cx', String(_trailHistory[1]?.x ?? 60));
      _vizTrailDots[0].setAttribute('cy', String(_trailHistory[1]?.y ?? 60));
    }
    if (_vizTrailDots[1]) {
      _vizTrailDots[1].setAttribute('cx', String(_trailHistory[0]?.x ?? 60));
      _vizTrailDots[1].setAttribute('cy', String(_trailHistory[0]?.y ?? 60));
    }

    _vizLeftDot.setAttribute('cx', String(lx));
    _vizLeftDot.setAttribute('cy', String(ly));
    const fmtPct = (v) => `${String(Math.round(v * 100)).padStart(4)}%`;
    if (_vizLeftCoords) _vizLeftCoords.textContent = `X:${fmtPct(raw.lx)}  Y:${fmtPct(raw.ly)}`;

    const cx = 40 + raw.cx * 33;
    const cy = 40 + raw.cy * 33;
    _vizRightDot?.setAttribute('cx', String(cx));
    _vizRightDot?.setAttribute('cy', String(cy));
    if (_vizRightCoords) _vizRightCoords.textContent = `X:${fmtPct(raw.cx)}  Y:${fmtPct(raw.cy)}`;
  };

  // ── Per-game scope ────────────────────────────────────────────────
  let _perGameCheckbox = null;
  const getScope = () => (_perGameCheckbox?.checked ? 'game' : 'global');

  // ── Fine-tune: range, sensitivity, deadzones ──────────────────────
  const slider = ({ name, value, display, min, max, step, onInput, hint }) => {
    const val = el('span', { className: 'cs-slider-val' }, display(value));
    const input = el('input', {
      type: 'range',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(value),
      'aria-label': name,
      onInput: (e) => {
        const v = parseInt(e.target.value, 10);
        val.textContent = display(v);
        onInput(v);
      },
    });
    return el(
      'div',
      { className: 'cs-slider-row' },
      el('div', { className: 'cs-slider-header' }, el('span', { className: 'cs-slider-name' }, name), val),
      input,
      hint,
    );
  };

  const buildAnalog = (parent) => {
    const settings = GamepadManager.getCurrentSettings();
    parent.appendChild(
      slider({
        name: 'Reach',
        value: settings.range,
        display: (v) => `${v}%`,
        min: 10,
        max: 100,
        step: 1,
        onInput: (v) => GamepadManager.setSetting('kn-analog-range', v, getScope()),
        hint: el(
          'div',
          { className: 'cs-slider-hint' },
          'How far the stick reaches when you push it all the way. 66% feels like an N64 stick.',
        ),
      }),
    );
    parent.appendChild(
      slider({
        name: 'Sensitivity',
        value: Math.round(settings.sensitivity * 100),
        display: (v) => `${(v / 100).toFixed(1)}×`,
        min: 50,
        max: 200,
        step: 5,
        onInput: (v) => GamepadManager.setSetting('kn-analog-sensitivity', v / 100, getScope()),
        hint: el(
          'div',
          { className: 'cs-slider-hint cs-slider-scale' },
          el('span', null, 'Gentle'),
          el('span', null, 'Even'),
          el('span', null, 'Quick'),
        ),
      }),
    );
  };

  const buildDzSlider = (label, axisName, key, value) => {
    const val = el('span', { className: 'cs-dz-val' }, value.toFixed(2));
    const input = el('input', {
      type: 'range',
      min: '0',
      max: '50',
      value: String(Math.round(value * 100)),
      step: '1',
      'aria-label': `${label} deadzone, ${axisName}`,
      style: { flex: '1' },
      onInput: (e) => {
        const v = parseInt(e.target.value, 10) / 100;
        val.textContent = v.toFixed(2);
        GamepadManager.setSetting(key, v, getScope());
      },
    });
    return el('div', { className: 'cs-dz-row' }, el('span', { className: 'cs-dz-axis' }, axisName), input, val);
  };

  const buildDeadzones = (parent) => {
    const settings = GamepadManager.getCurrentSettings();
    parent.appendChild(
      el(
        'div',
        { className: 'cs-slider-row' },
        el('div', { className: 'cs-slider-name' }, 'Deadzone'),
        el(
          'div',
          { className: 'cs-slider-hint' },
          'How far a stick moves before the game notices. Raise it if your player drifts on their own.',
        ),
      ),
    );
    parent.appendChild(
      el(
        'div',
        { className: 'cs-dz-card' },
        el('div', { className: 'cs-dz-title' }, 'Stick'),
        buildDzSlider('Stick', 'X', 'kn-deadzone-lx', settings.deadzones.lx),
        buildDzSlider('Stick', 'Y', 'kn-deadzone-ly', settings.deadzones.ly),
      ),
    );
    parent.appendChild(
      el(
        'div',
        { className: 'cs-dz-card' },
        el('div', { className: 'cs-dz-title' }, 'C stick'),
        buildDzSlider('C stick', 'X', 'kn-deadzone-cx', settings.deadzones.cx),
        buildDzSlider('C stick', 'Y', 'kn-deadzone-cy', settings.deadzones.cy),
      ),
    );
  };

  const onReset = () => {
    if (!confirm('Put every button, key and stick setting back the way it started?')) return;
    const keys = [
      'kn-analog-range',
      'kn-analog-sensitivity',
      'kn-deadzone-lx',
      'kn-deadzone-ly',
      'kn-deadzone-cx',
      'kn-deadzone-cy',
    ];
    const hash = window.KNState?.romHash;
    for (const k of keys) {
      localStorage.removeItem(k);
      if (hash) localStorage.removeItem(`kn-gamepad:${hash}:${k}`);
    }
    localStorage.removeItem('keyboard-mapping');
    // Same propagation as saveKeyboardMap — the engine caches
    // _p1KeyMap, so clearing localStorage isn't enough on its own.
    window.NetplayRollback?.refreshKeyMap?.();
    window.NetplayStreaming?.refreshKeyMap?.();
    const activeProfile = myProfile();
    if (activeProfile) GamepadManager.clearGamepadProfile(activeProfile.id);
    render();
  };

  const buildFine = (parent) => {
    const details = el('details', { className: 'cs-fine', open: _fineOpen });
    details.addEventListener('toggle', () => {
      _fineOpen = details.open;
    });
    details.appendChild(el('summary', null, 'Fine-tune the sticks'));
    const body = el('div', { className: 'cs-fine-body' });
    if (!_vizLeftDot) buildViz(body); // unless Check it already shows the sticks
    buildAnalog(body);
    buildDeadzones(body);

    _perGameCheckbox = el('input', { type: 'checkbox' });
    if (window.KNState?.romHash) {
      const testKey = `kn-gamepad:${KNState.romHash}:kn-analog-range`;
      _perGameCheckbox.checked = localStorage.getItem(testKey) !== null;
    }
    body.appendChild(
      el(
        'div',
        { className: 'cs-fine-foot' },
        el('label', null, _perGameCheckbox, 'Only for this game'),
        el('button', { type: 'button', className: 'cs-btn', onClick: onReset }, 'Reset everything'),
      ),
    );
    details.appendChild(body);
    parent.appendChild(details);
  };

  // ── The three parts ──────────────────────────────────────────────
  const partHead = (n, text, id) =>
    el('h3', { className: 'cs-h', id }, el('span', { className: 'cs-num', 'aria-hidden': 'true' }, String(n)), text);

  const howToConnect = () =>
    el(
      'a',
      { href: '/guides/controller', 'data-guide': 'controller', target: '_blank', rel: 'noopener' },
      'How to connect yours',
    );

  let _padRows = []; // [{ index, row }] for lighting the one being pressed

  const buildWhich = (parent) => {
    const part = el('section', { className: 'cs-part', 'aria-labelledby': 'cs-h-which' });
    part.appendChild(partHead(1, 'Your controller', 'cs-h-which'));
    const detected = GamepadManager.getDetected();
    // One controller is yours. (A pad seen before the room gave you your
    // slot stays on slot 0 until something moves it.)
    if (detected.length === 1 && myPadIndex() !== detected[0].index) {
      GamepadManager.reassignSlot(mySlot(), detected[0].index);
    }
    const mine = myPadIndex();
    _padRows = [];

    if (!detected.length) {
      part.appendChild(
        el('p', { className: 'cs-p' }, 'No controller yet. Plug it in or pair it, then press any button on it.'),
      );
      part.appendChild(el('p', { className: 'cs-p' }, howToConnect()));
    } else {
      const many = detected.length > 1;
      if (many) {
        part.appendChild(
          el('p', { className: 'cs-p' }, 'Pick the one in your hands. Press a button and its picture lights up.'),
        );
      }
      const list = el('ul', {
        className: 'cs-pads',
        role: many ? 'radiogroup' : undefined,
        'aria-labelledby': many ? 'cs-h-which' : undefined,
      });
      for (const pad of detected) {
        const name = GamepadManager.displayName(pad.id).substring(0, 60);
        const isMine = pad.index === mine;
        const text = el(
          'span',
          { className: 'cs-pad-text' },
          el('span', { className: 'cs-pad-name' }, name),
          pad.profileName === 'Custom' ? el('span', { className: 'cs-pad-note' }, 'Buttons changed by you') : null,
        );
        const icon = el('span', { className: 'cs-pad-icon', 'aria-hidden': 'true' });
        let row;
        if (many) {
          const radio = el('input', {
            type: 'radio',
            name: 'cs-pad',
            value: String(pad.index),
            checked: isMine,
            'data-cs-focus': `pad-${pad.index}`,
            onChange: () => {
              GamepadManager.reassignSlot(mySlot(), pad.index);
              render();
            },
          });
          row = el(
            'label',
            { className: 'cs-pad' },
            radio,
            icon,
            text,
            isMine ? el('span', { className: 'cs-tag' }, 'Yours') : null,
          );
        } else {
          row = el(
            'div',
            { className: 'cs-pad cs-only' },
            icon,
            text,
            el('span', { className: 'cs-tag' }, 'Connected'),
          );
        }
        _padRows.push({ index: pad.index, row });
        list.appendChild(el('li', null, row));
      }
      part.appendChild(list);
    }

    // Switch 2 Pro: its Connect lives here, so it works in every room and mid-game.
    const hasPro2 = detected.some((p) => p.profileName === 'Switch 2 Pro');
    if (window.Switch2USB?.isSupported?.() && !hasPro2) {
      part.appendChild(
        el(
          'p',
          { className: 'cs-aside' },
          el(
            'span',
            null,
            'Switch 2 Pro controller? Plug it in with a USB-C cable, press Connect, and pick it from the list. Once per browser.',
          ),
          el(
            'button',
            { type: 'button', className: 'cs-btn', onClick: () => window.Switch2USB.connect?.() },
            'Connect Switch 2 Pro',
          ),
        ),
      );
    }
    parent.appendChild(part);
  };

  const buildCheck = (parent) => {
    const part = el('section', { className: 'cs-part', 'aria-labelledby': 'cs-h-check' });
    part.appendChild(partHead(2, 'Check it', 'cs-h-check'));
    if (myPadIndex() === undefined) {
      part.appendChild(el('p', { className: 'cs-p' }, 'Once your controller shows up above, try each button here.'));
    } else if (window.KNKeys?.mountCheck) {
      const root = el('div', { className: 'cs-check' });
      part.appendChild(root);
      _check = window.KNKeys.mountCheck(root, {
        gameId: () => _cfg.gameId?.() ?? null,
        slot: () => mySlot(),
        active: () => _isOpen,
        only: 'gamepad',
      });
    } else {
      part.appendChild(el('p', { className: 'cs-p' }, 'Move the sticks: the dots follow.'));
      buildViz(part);
    }
    parent.appendChild(part);
  };

  const buildChange = (parent) => {
    const part = el('section', { className: 'cs-part', 'aria-labelledby': 'cs-h-change' });
    part.appendChild(partHead(3, 'Change buttons', 'cs-h-change'));
    const hasPad = myPadIndex() !== undefined;
    const canQuick = typeof window._startIngameRemap === 'function';
    if (hasPad) {
      part.appendChild(
        el(
          'div',
          { className: 'cs-map-intro' },
          el(
            'p',
            { className: 'cs-p' },
            canQuick
              ? 'Click one below, then press the button you want for it. Or let Quick setup ask for each in turn.'
              : 'Click one below, then press the button you want for it.',
          ),
          canQuick
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'cs-btn',
                  'data-cs-focus': 'quick',
                  onClick: () => window.ControllerSettings.startQuickSetup(),
                },
                'Quick setup',
              )
            : null,
        ),
      );
      _padGridEl = el('div', { className: 'cs-map-grid', role: 'group', 'aria-labelledby': 'cs-h-change' });
      populateMappingGrid(_padGridEl, 'gamepad');
      part.appendChild(_padGridEl);
    } else {
      part.appendChild(el('p', { className: 'cs-p' }, 'Connect a controller to change what its buttons do.'));
    }

    // Single keyboard keys (the keys helper switches whole layouts).
    const keys = el('details', { className: 'cs-keys', open: _keysOpen });
    keys.addEventListener('toggle', () => {
      _keysOpen = keys.open;
    });
    keys.appendChild(el('summary', null, 'Keyboard keys, one at a time'));
    _keyGridEl = el('div', { className: 'cs-map-grid cs-fine-body', role: 'group', 'aria-label': 'Keyboard keys' });
    populateMappingGrid(_keyGridEl, 'keyboard');
    keys.appendChild(_keyGridEl);

    if (hasPad) buildFine(part);
    part.appendChild(keys);
    parent.appendChild(part);
  };

  // ── Build ────────────────────────────────────────────────────────
  const ensureDialog = () => {
    if (_dialog) return;
    _dialog = el('dialog', { id: 'controller-settings', 'aria-labelledby': 'cs-title' });
    _dialog.style.setProperty('--cs-icon-pad', ICON_PAD);
    _inner = el('div', { className: 'cs-inner' });
    _dialog.appendChild(_inner);
    // Escape: stop a rebind or Quick setup first (they listen for it), else close.
    _dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      if (_rebindCell || remapShowing()) return;
      close();
    });
    // A click on the backdrop closes it.
    _dialog.addEventListener('click', (e) => {
      if (e.target === _dialog) close();
    });
    document.body.appendChild(_dialog);
  };

  const render = () => {
    if (!_dialog) return;
    const focusKey = document.activeElement?.closest?.('#controller-settings')
      ? document.activeElement.dataset?.csFocus
      : null;
    cancelRebind();
    _check?.destroy();
    _check = null;
    _padGridEl = null;
    _keyGridEl = null;
    resetViz();

    const head = el(
      'header',
      { className: 'cs-head' },
      el('h2', { id: 'cs-title', className: 'cs-title' }, 'Controller'),
      el('p', { className: 'cs-sub' }, 'Which one is yours, a quick button check, and what each button does.'),
      el(
        'button',
        { type: 'button', className: 'cs-x', 'aria-label': 'Close', 'data-cs-focus': 'x', onClick: () => close() },
        '×',
      ),
    );
    const body = el('div', { className: 'cs-body' });
    buildWhich(body);
    buildCheck(body);
    buildChange(body);

    const foot = el(
      'footer',
      { className: 'cs-foot' },
      typeof _cfg.onKeys === 'function'
        ? el(
            'button',
            {
              type: 'button',
              className: 'cs-btn cs-quiet',
              'data-cs-focus': 'keys',
              onClick: () => {
                close();
                _cfg.onKeys();
              },
            },
            'Use keyboard instead',
          )
        : null,
      el(
        'button',
        { type: 'button', className: 'cs-btn cs-primary', 'data-cs-focus': 'done', onClick: () => close() },
        'Done',
      ),
    );
    _inner.replaceChildren(head, body, foot);

    const again = focusKey && _inner.querySelector(`[data-cs-focus="${focusKey}"]`);
    if (again) again.focus({ preventScroll: true });
  };

  // ── Live: hold input, light the pad being pressed, move the stick dots ──
  const loop = () => {
    if (!_isOpen) return;
    _loopId = APISandbox.nativeRAF(loop);
    if (!_rebindCell) hold();
    if (_padRows.length > 1) {
      const pads = APISandbox.nativeGetGamepads();
      for (const { index, row } of _padRows) {
        const gp = pads[index];
        row.classList.toggle('cs-live', !!gp && gp.buttons.some((b) => b.pressed));
      }
    }
    updateViz();
  };

  // ── Quick setup's prompt shows inside the panel ───────────────────
  // The panel is a modal dialog, so anything outside it can't be seen or
  // clicked. play.js's in-game remap prompt (#ingame-remap) moves in while
  // the panel is open, and back out when it closes.
  const remapShowing = () => {
    const ig = document.getElementById('ingame-remap');
    return !!ig && !ig.classList.contains('hidden');
  };
  const adoptRemap = () => {
    const ig = document.getElementById('ingame-remap');
    if (!ig || ig.parentNode === _dialog) return;
    _remapHome = { parent: ig.parentNode, next: ig.nextSibling };
    _dialog.appendChild(ig);
  };
  const returnRemap = () => {
    const ig = document.getElementById('ingame-remap');
    if (!ig || !_remapHome || ig.parentNode !== _dialog) return;
    _remapHome.parent.insertBefore(ig, _remapHome.next);
    _remapHome = null;
  };

  // ── Open / Close ─────────────────────────────────────────────────
  const open = () => {
    if (!window.GamepadManager) return;
    ensureDialog();
    if (!_isOpen) _wasHeld = !!window.KNState?.remapActive;
    _isOpen = true;
    render();
    adoptRemap();
    if (!_dialog.open) _dialog.showModal();
    _dialog.classList.add('open');
    hold();
    if (_loopId) APISandbox.nativeCancelRAF(_loopId);
    _loopId = APISandbox.nativeRAF(loop);
  };

  const close = () => {
    if (!_dialog || !_isOpen) return;
    _isOpen = false;
    cancelRebind();
    _check?.destroy();
    _check = null;
    if (_loopId) {
      APISandbox.nativeCancelRAF(_loopId);
      _loopId = null;
    }
    returnRemap();
    _dialog.classList.remove('open');
    if (_dialog.open) _dialog.close();
    window.KNShared?.clearHeldKeys?.();
    if (window.KNState) window.KNState.remapActive = _wasHeld || remapShowing();
  };

  const toggle = () => {
    if (_isOpen) close();
    else open();
  };

  const configure = (opts) => {
    for (const k of Object.keys(_cfg)) if (opts && k in opts) _cfg[k] = opts[k];
  };

  // ── Quick setup integration ──────────────────────────────────────
  const startQuickSetup = () => {
    if (window._startIngameRemap) window._startIngameRemap();
  };

  // ── Gamepad hot-plug — re-render when controllers change ─────────
  // Defer with setTimeout so GamepadManager.poll() (which also listens
  // for gamepadconnected) finishes processing before we rebuild the UI.
  const _onGamepadChange = () => {
    setTimeout(() => {
      if (_isOpen) render();
    }, 0);
  };
  window.addEventListener('gamepadconnected', _onGamepadChange);
  window.addEventListener('gamepaddisconnected', _onGamepadChange);

  // While Quick setup runs inside the panel, its Escape (play.js) cancels it;
  // keep that same press from also closing the panel.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && _isOpen && remapShowing()) e.preventDefault();
    },
    true,
  );

  // ── Public API ───────────────────────────────────────────────────
  window.ControllerSettings = {
    open,
    close,
    toggle,
    isOpen: () => _isOpen,
    configure,
    startQuickSetup,
    // Quick setup saved (play.js): the pad's name and buttons change.
    _refreshGrid: () => (_isOpen ? render() : refreshMappingGrid()),
  };
})();
