// The owner's way in from a room's link: straight into the room once the
// server is up. Only for the browser that holds the room's host pass
// (gate/room.js isHost); everyone else gets gate/join.js. (Home doesn't come
// through here at all: "Go to your room" goes straight to the room.)
//
// The room is where the host invites friends, loads the game and checks their
// controls, so nothing here waits on any of that. The pass skips the door
// code. What can still stop them: a link that leads nowhere, or a room that's
// closed for now (a lapsed Clubhouse room). Back from the room (?left=1) they
// get a "Rejoin the room" button instead of being sent straight back in.
//
// A /<slug> link this browser hasn't opened before only learns its room's id
// from the door's lookup; if that's a room whose pass this browser holds, this
// lane takes over from the guest's then (nobody can go in before the lookup).
(() => {
  const room = window.LCRoom;
  if (!room || room.kind === 'open') return;

  const SETTLE_MS = 6000; // the room lookup hasn't answered by then: go anyway (play.js handles the rest)

  const $ = (id) => document.getElementById(id);
  const door = () => window.LCDoor || null;
  const setText = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };

  let upSince = 0;
  document.addEventListener('lc-server', (e) => {
    if (!e.detail?.up) {
      upSince = 0;
      return;
    }
    upSince = performance.now();
    setTimeout(changed, SETTLE_MS + 50);
  });
  const settled = () => room.status !== 'unknown' || (upSince > 0 && performance.now() - upSince >= SETTLE_MS);

  const screen = () => {
    if (door()?.closed()) return 'notice';
    if (door()?.todo() === 'door code') return 'door';
    return window.LCGate?.state.left ? 'join' : 'auto';
  };

  const linkButton = (label, href, ghost = false) => {
    const a = document.createElement('a');
    a.className = ghost ? 'button ghost' : 'button';
    a.href = href;
    a.textContent = label;
    return a;
  };

  const render = () => {
    const s = screen();
    $('join').hidden = true;
    $('notice').hidden = s !== 'notice';
    if (s !== 'notice') return;
    const closed = door().closed();
    const yours = closed.kind === 'inactive';
    setText($('notice-title'), closed.title);
    setText(
      $('notice-body'),
      yours ? 'It opens again, just as you left it, when you come back to Clubhouse.' : closed.body,
    );
    $('notice-more').hidden = true;
    $('notice-name').hidden = true;
    const acts = $('notice-acts');
    if (acts.dataset.key !== closed.kind) {
      acts.dataset.key = closed.kind;
      acts.replaceChildren(
        ...(yours
          ? [
              linkButton('Clubhouse · $4.99/mo', '/checkout?plan=clubhouse'),
              linkButton('Go to your room', '/start', true),
            ]
          : [linkButton('Go to your room', '/start')]),
      );
    }
  };

  const changed = () => window.LCGate?.render();

  const lane = {
    lane: 'host',
    screen,
    render,
    label: () => 'Join the room', // shown only on the way back in: "Rejoin the room"
    todo: () => (settled() ? [] : ['room']),
    todoNote: () => 'Opening your room…',
  };

  if (room.isHost) {
    window.LCLane = lane;
    return;
  }
  const takeOver = () => {
    if (!room.isHost) return;
    document.removeEventListener('lc-door', takeOver);
    window.LCLane = lane;
    document.dispatchEvent(new Event('lc-lane'));
  };
  document.addEventListener('lc-door', takeOver);
})();
