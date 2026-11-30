/* crew-door.js — the front door (/ and /join): everyone who opens the site
   lands in the one crew room, which play.js joins or opens
   (auto=1). /?left=1 is where Leave goes, so it shows a Rejoin button
   instead of sending you straight back in. Loaded in <head> so the redirect
   starts before the page paints. */
(() => {
  if (new URLSearchParams(window.location.search).get('left') === '1') {
    document.documentElement.classList.add('left');
    return;
  }
  // replace(): Back from the room skips this redirect.
  // game=n64: a neutral hint for ROMs the server doesn't know (unset, it means SSB64).
  window.location.replace('/play.html?room=crew&mode=rollback&game=n64&auto=1');
})();
