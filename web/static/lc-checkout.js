// The checkout seam (docs/onboarding-spec.md). The room calls
//   LCCheckout.start('day' | 'clubhouse', { room_id })
// to open /checkout?plan=…&room=… in a new tab, so the game keeps running in
// this one. That page signs the host in and goes on to Stripe's hosted
// Checkout (or says checkout isn't connected yet when billing is off). Resolves to { opened, url }: opened is false when the browser
// blocked the new tab, so the caller can show url as a link instead (never
// navigate this tab away from a game).
(() => {
  const start = (plan, { room_id: roomId } = {}) => {
    const url = new URL('/checkout', location.origin);
    url.searchParams.set('plan', plan === 'clubhouse' || plan === 'crew' ? 'clubhouse' : 'day');
    if (roomId) url.searchParams.set('room', String(roomId));
    const href = url.pathname + url.search;
    let win = null;
    try {
      win = window.open(href, '_blank');
      if (win) win.opener = null;
    } catch {
      win = null;
    }
    return Promise.resolve({ opened: Boolean(win), url: href });
  };
  window.LCCheckout = { start };
})();
