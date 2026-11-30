// The pad test, /pad-test: every controller the browser sees (its id and
// mapping), each button lit while held with its number, the last one
// pressed, and a way to make that button save clips in a room
// (localStorage 'lc-pad-save' = the button's index; play page reads it).
//
// With the "standard" mapping, buttons 0–15 are the game's (face buttons,
// shoulders, triggers, Select/Start, stick presses, d-pad); 16 is Home and
// anything past it is extra (Capture, a touchpad). Without it we can't
// tell, so the page says so instead of guessing.
(() => {
  const SAVE_KEY = 'lc-pad-save';
  const STANDARD = [
    'bottom face button',
    'right face button',
    'left face button',
    'top face button',
    'left bumper',
    'right bumper',
    'left trigger',
    'right trigger',
    'Select / Share',
    'Start',
    'left stick press',
    'right stick press',
    'd-pad up',
    'd-pad down',
    'd-pad left',
    'd-pad right',
    'Home',
  ];
  const GAME_USES = 16; // standard indices below this are the game's

  const $ = (id) => document.getElementById(id);
  const isMac = /Mac/.test(navigator.platform || navigator.userAgent) && navigator.maxTouchPoints < 2;

  const store = {
    get: () => {
      try {
        const v = localStorage.getItem(SAVE_KEY);
        return v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v);
      } catch {
        return null;
      }
    },
    set: (i) => {
      try {
        if (i == null) localStorage.removeItem(SAVE_KEY);
        else localStorage.setItem(SAVE_KEY, String(i));
      } catch {}
    },
  };

  const nameOf = (pad, i) => {
    if (pad.mapping !== 'standard') return '';
    return STANDARD[i] || 'extra button (often Capture)';
  };

  // The friendly part of an id: "Xbox Wireless Controller (STANDARD GAMEPAD
  // Vendor: 045e Product: 0b13)" → "Xbox Wireless Controller".
  const shortName = (id) =>
    String(id || 'Controller')
      .replace(/\s*\((?:STANDARD GAMEPAD\s*)?Vendor:.*$/i, '')
      .replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '') || 'Controller';

  const warningFor = (pad, i) => {
    if (pad.mapping !== 'standard') {
      return "This controller has no standard layout, so we can't tell if the game uses this button. Try it in a room first.";
    }
    if (i < GAME_USES) {
      return `The game uses button ${i} (${STANDARD[i]}), so saving a clip would also press it in the game. Pick one the game leaves alone, like Home or Capture.`;
    }
    return '';
  };

  // ── Per controller ──────────────────────────────────────────────────────

  const cards = new Map(); // gamepad index → { el, chips, last, … }

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  const makeCard = (pad) => {
    const card = el('section', 'card pad');
    const head = el('div', 'pad-head');
    const title = el('h2', 'label', `Controller ${pad.index + 1}`);
    const name = el('p', 'pad-name', shortName(pad.id));
    const facts = el('p', 'pad-facts');
    const id = el('code', null, pad.id);
    facts.append(id, el('span', null, ` · mapping: ${pad.mapping || 'none'}`));
    head.append(title, name, facts);

    const chips = el('div', 'chips');
    chips.setAttribute('aria-hidden', 'true');
    const last = el('div', 'last');
    const lastNum = el('span', 'last-num', '–');
    const lastWhat = el('span', 'last-what', 'Press a button');
    last.append(lastNum, lastWhat);
    last.setAttribute('role', 'status');
    last.setAttribute('aria-live', 'polite');

    const warn = el('p', 'note');
    warn.dataset.tone = 'warn';
    const acts = el('div', 'acts');
    const use = el('button', null, 'Use this button to save clips');
    use.type = 'button';
    use.disabled = true;
    acts.append(use);
    const done = el('p', 'note');
    done.setAttribute('role', 'status');

    card.append(head, last, chips, warn, acts, done);
    $('pads').append(card);

    const st = { card, chips, chipEls: [], lastNum, lastWhat, warn, use, done, pressed: [], lastIndex: null, pad };
    use.addEventListener('click', () => {
      if (st.lastIndex == null) return;
      store.set(st.lastIndex);
      use.disabled = true;
      use.textContent = `Button ${st.lastIndex} saves clips`;
      done.dataset.tone = 'ok';
      done.textContent = 'Saved. It works in every room on this computer.';
      renderSaved();
      paintChosen();
    });
    return st;
  };

  const syncChips = (st, pad) => {
    while (st.chipEls.length < pad.buttons.length) {
      const i = st.chipEls.length;
      const chip = el('span', 'chip', String(i));
      chip.title = nameOf(pad, i);
      st.chips.append(chip);
      st.chipEls.push(chip);
      st.pressed.push(false);
    }
  };

  const paintChosen = () => {
    const chosen = store.get();
    for (const st of cards.values()) {
      st.chipEls.forEach((c, i) => {
        c.classList.toggle('chosen', i === chosen);
      });
    }
  };

  const pressedNow = (st, pad, i) => {
    st.lastIndex = i;
    st.lastNum.textContent = String(i);
    st.lastWhat.textContent = nameOf(pad, i) || `Button ${i}`;
    st.warn.textContent = warningFor(pad, i);
    const chosen = store.get() === i;
    st.use.disabled = chosen;
    st.use.textContent = chosen ? `Button ${i} saves clips` : `Use button ${i} to save clips`;
    st.done.textContent = '';
  };

  // ── Loop ────────────────────────────────────────────────────────────────

  const tick = () => {
    const pads = [...(navigator.getGamepads?.() || [])].filter(Boolean);
    const seen = new Set();
    for (const pad of pads) {
      seen.add(pad.index);
      let st = cards.get(pad.index);
      if (!st || st.pad.id !== pad.id) {
        st?.card.remove();
        st = makeCard(pad);
        cards.set(pad.index, st);
        paintChosen();
      }
      st.pad = pad;
      syncChips(st, pad);
      pad.buttons.forEach((b, i) => {
        const down = b.pressed || b.value > 0.5;
        if (down !== st.pressed[i]) {
          st.pressed[i] = down;
          st.chipEls[i].classList.toggle('on', down);
          if (down) pressedNow(st, pad, i);
        }
      });
    }
    for (const [i, st] of cards) {
      if (!seen.has(i)) {
        st.card.remove();
        cards.delete(i);
      }
    }
    $('waiting').hidden = cards.size > 0;
    requestAnimationFrame(tick);
  };

  // ── Saved choice ────────────────────────────────────────────────────────

  const renderSaved = () => {
    const i = store.get();
    $('save-now').textContent =
      i == null
        ? 'No controller button saves clips yet. Press one above, then pick it.'
        : `Button ${i} saves clips on this computer.`;
    $('save-acts').hidden = i == null;
  };

  $('save-clear').addEventListener('click', () => {
    store.set(null);
    renderSaved();
    paintChosen();
    for (const st of cards.values()) if (st.lastIndex != null) pressedNow(st, st.pad, st.lastIndex);
  });

  $('mac-card').hidden = !isMac;
  renderSaved();
  requestAnimationFrame(tick);
})();
