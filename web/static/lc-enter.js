// Going into your own room (docs/rooms-spec.md): straight to the lobby, no
// gate and no loading page. Home ("Go to your room") and /start (after
// signing in) ask the server as the signed-in account (our sign-in cookie,
// or the Clerk bearer; static/lc-account.js):
//
//   POST /api/rooms/enter              "your room" (the oldest), made if needed
//   POST /api/rooms/{room_id}/enter    one of your rooms
//     → {room_id, url, invite_url, play_url, host_token, plan}
//
// and this keeps what the room's pages need before the caller goes to play_url:
//
//   lc-host:<room_id>       the host pass: play.js sends it, and the room's
//                           door page lets this browser skip the door code
//   lc-host-path:<path>     the room's links (/r/xxxx-xxxx and a Clubhouse
//                           room's /<slug>), so its door page knows the owner
//   lc-room:<room_id>       {name, path, kind, colors, est_year, initials}: the lobby's
//                           title, where Leave goes, the toolbar's crest
//   lc-door-code:<room_id>  the door code, for the invite link the lobby copies
//
// window.LCEnter.enter(api, room?) does both: `api` is LCAccount.api (or
// start.js's own), `room` a RoomView from GET /api/me/account (omit it for
// "your room"). It resolves to the server's answer; errors are the api's, or
// one with `plain` set (its message is for people) when this browser won't
// keep the pass, so the owner isn't left waiting at their own door as a guest.
//
//   LCEnter.update(room)     a RoomView the owner just changed on /rooms (name,
//                            link, door code): the lobby's copy of it, when
//                            this browser holds the room's pass
//   LCEnter.forget()         sign-out: every room's pass, links, memo and code
//   LCEnter.seedName(who, force?)  the account's name (a string, or the Clerk
//                            user's first name) as the room's 'kaillera-name',
//                            so a host never walks in as "Player". A name typed
//                            in the room stays until the account's name changes
(() => {
  const KEPT = ['lc-host:', 'lc-host-path:', 'lc-room:', 'lc-door-code:'];

  const local = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        if (v === null) localStorage.removeItem(k);
        else localStorage.setItem(k, v);
      } catch {}
    },
  };

  const pathOf = (url) => {
    try {
      return new URL(url, location.origin).pathname.toLowerCase().replace(/\/+$/, '');
    } catch {
      return '';
    }
  };

  const keep = (answer, view = null) => {
    const id = String(answer?.room_id || '');
    if (!/^[a-z0-9]{3,16}$/.test(id)) return;
    if (answer.host_token) local.set(`lc-host:${id}`, answer.host_token);

    let before = {};
    try {
      before = JSON.parse(local.get(`lc-room:${id}`) || 'null') || {};
    } catch {}

    const short = /^rm([a-z0-9]{4})([a-z0-9]{4})$/.exec(id);
    const shortPath = short ? `/r/${short[1]}-${short[2]}` : '';
    const home = pathOf(answer.url || '') || shortPath;
    const paths = new Set([home, shortPath, view?.slug ? `/${String(view.slug).toLowerCase()}` : '']);
    for (const p of paths) {
      if (p) local.set(`lc-host-path:${p}`, '1');
    }
    // A slug the owner gave up isn't theirs any more: someone else may take it.
    if (typeof before.path === 'string' && before.path && !paths.has(before.path) && !before.path.startsWith('/r/')) {
      local.set(`lc-host-path:${before.path}`, null);
    }

    let code = '';
    try {
      code = new URL(answer.invite_url || '', location.origin).searchParams.get('code') || '';
    } catch {}
    local.set(`lc-door-code:${id}`, code ? code.toUpperCase() : null);

    const memo = {
      name: view?.display_name || answer.display_name || answer.name || before.name || '',
      path: home,
      kind: answer.plan || before.kind || '',
      colors: view?.colors || before.colors || null,
      est_year: view?.est_year ?? before.est_year ?? null,
      initials: view ? (view.initials ?? null) : (before.initials ?? null),
    };
    local.set(`lc-room:${id}`, JSON.stringify(memo));
  };

  const enter = async (api, view = null) => {
    const path = view?.id ? `/api/rooms/${encodeURIComponent(view.id)}/enter` : '/api/rooms/enter';
    const answer = await api('POST', path);
    if (!answer?.play_url || !answer.room_id) throw new Error("Couldn't open your room. Try again.");
    keep(answer, view);
    if (answer.host_token && local.get(`lc-host:${answer.room_id}`) !== answer.host_token) {
      throw Object.assign(
        new Error(
          "Your browser isn't saving data for this site, so it can't remember that this is your room. Turn off private browsing or blocked storage and try again.",
        ),
        { plain: true },
      );
    }
    return answer;
  };

  // Only a room whose pass this browser holds: anywhere else, marking its
  // links would send the owner down the host's way in without a pass.
  const update = (view) => {
    if (!view?.id) return;
    const short = /^rm([a-z0-9]{4})([a-z0-9]{4})$/.exec(view.id);
    const marked = short && local.get(`lc-host-path:/r/${short[1]}-${short[2]}`);
    if (!marked && !local.get(`lc-host:${view.id}`)) return;
    keep({ room_id: view.id, url: view.url, invite_url: view.invite_url }, view);
  };

  const forget = () => {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
      for (const k of keys) if (k && KEPT.some((p) => k.startsWith(p))) localStorage.removeItem(k);
    } catch {}
  };

  // 'kaillera-name-from': the account name the room's name was last set
  // from. Missing (before this, or a first visit), a name already typed in
  // the room stays; after that, each new account name replaces it. `force`:
  // they just picked it (/account), so it replaces whatever's there.
  const NAME_FROM = 'kaillera-name-from';
  const seedName = (who, force = false) => {
    const signIn =
      who?.firstName ||
      String(who?.fullName || '')
        .trim()
        .split(/\s+/)[0];
    const name = String((typeof who === 'string' ? who : signIn) || '')
      .trim()
      .slice(0, 24);
    const from = local.get(NAME_FROM);
    if (!name || (from === name && !force)) return;
    if (force || from !== null || !(local.get('kaillera-name') || '').trim()) local.set('kaillera-name', name);
    local.set(NAME_FROM, name);
  };

  window.LCEnter = { enter, keep, update, forget, seedName };
})();
