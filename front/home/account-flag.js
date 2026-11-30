// Runs in <head>, before the page paints: a browser that was signed in last
// time (web/static/lc-account.js keeps localStorage 'lc-account' = '1') gets
// the home (#dash) rather than the pitch, with no flash of the wrong one.
// Clerk's own cookie counts too, for a sign-in from before that flag existed.
// home/dash.js checks with Clerk and puts the pitch back if it was wrong.
(() => {
  let on = false;
  try {
    on = localStorage.getItem('lc-account') === '1';
  } catch {}
  if (!on) on = /(?:^|;\s*)__client_uat=(?!0(?:;|$))\d+/.test(document.cookie);
  if (on) document.documentElement.classList.add('signed-in');
})();

// A phone can't run the game, so its Play CouchBot keys become "Watch the
// CouchBots train" and "Send yourself the link for later" (html.lc-phone:
// .only-phone and .only-play in home/home.css). Decided here, before the page
// paints. Tablets keep Play, an iPad that says it's a Mac among them.
(() => {
  const ua = navigator.userAgent;
  if (/iPad|Macintosh/.test(ua)) return;
  const phone =
    navigator.userAgentData?.mobile === true || /iPhone|iPod|Android.+Mobile|Mobile.+Firefox|Windows Phone/i.test(ua);
  if (phone) document.documentElement.classList.add('lc-phone');
})();
