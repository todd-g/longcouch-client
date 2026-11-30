// /checkout?plan=day|clubhouse&room=<id>: the sell, the payment, and the
// welcome after it (docs/onboarding-spec.md). When this server sells a plan
// (<meta name="lc-billing"> lists them) it takes payment through Stripe's
// hosted Checkout.
//
//   Choose     both plans side by side, the one asked for picked. Picking the
//              other rewrites ?plan= in place. Signed in, GET /api/me/account
//              says what they already have (a Clubhouse member isn't sold a
//              3-day pass; a running 3-day pass says where another would end) and
//              which room is theirs, which also makes their first room if
//              they've never had one, so a buyer from the front page has a
//              room to pay for.
//   Pay        signed in (static/lc-account.js): POST /api/checkout {plan, room}
//              → {url}, then this tab goes to Stripe. Signed out: Clerk's
//              sign-in card first; the purchase carries on once they're back.
//   Welcome    Stripe returns with &session_id=…: GET /api/checkout/{id} until
//              it says paid (the server grants the plan then, without waiting
//              for Stripe's webhook), expired, or we stop asking. Paid, the
//              page says what changed in their room and the one next step:
//              a 3-day pass sends the link to more friends; Clubhouse sets the
//              room up (name, link, crest), which is what it's for.
//   Not sold   no plans in the meta, or the server answers 503: "Checkout
//              isn't connected yet."
//
// The room opens this page in a new tab (lc-checkout.js), so the game keeps
// going in the first one. That tab is remembered (sessionStorage survives the
// trip to Stripe), and "Back to your room" closes this one rather than
// opening the room a second time.
(() => {
  const q = new URLSearchParams(location.search);
  // Old links say plan=crew: that's Clubhouse now.
  let plan = ['clubhouse', 'crew'].includes(q.get('plan')) ? 'clubhouse' : 'day';
  let room = (q.get('room') || '').trim();
  const sessionId = (q.get('session_id') || '').trim();
  const $ = (id) => document.getElementById(id);
  const A = window.LCAccount;
  // The funnel (LCStats.track, /lc-stats.js): viewed, picked, Pay, paid, and
  // the next step taken. lc-stats.js loads after this file, so the first
  // steps wait for the page to finish loading.
  const track = (name, props) => {
    if (window.LCStats?.track) window.LCStats.track(name, props);
    else addEventListener('DOMContentLoaded', () => window.LCStats?.track?.(name, props), { once: true });
  };
  const PENDING_KEY = 'lc-checkout-pending'; // sessionStorage: carry on after signing in
  const FROM_ROOM_KEY = 'lc-checkout-from-room'; // sessionStorage: this tab was opened by a room

  const session = {
    get: (k) => {
      try {
        return sessionStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        if (v == null) sessionStorage.removeItem(k);
        else sessionStorage.setItem(k, v);
      } catch {}
    },
  };
  // The room's own tab opens checkout with ?room= and nothing behind it.
  if (!sessionId && room && history.length <= 1) session.set(FROM_ROOM_KEY, room);
  const fromRoom = () => Boolean(room) && session.get(FROM_ROOM_KEY) === room;

  // ── The plans, in the pitch's words ────────────────────────────────────

  const PASS_SECONDS = 3 * 24 * 60 * 60; // PASS in next-app/convex/clockPolicy.ts
  const PLANS = {
    day: {
      name: '3-day pass',
      button: 'Pay $9',
      gets: [
        ['4 players.', 'You and 3 friends, on controllers or keyboards.'],
        ['No time limit for 3 days,', 'from the moment you pay.'],
        ['Clips kept 90 days,', 'instead of 14.'],
        ['For everyone in your room.', 'Only you pay.'],
        ['One payment.', 'Nothing renews, nothing to cancel.'],
      ],
      other: 'clubhouse',
      switchText:
        'Play most weeks, or just want a better deal? Clubhouse is $4.99 a month (less than one 3-day pass), cancel anytime.',
      switchLabel: 'See Clubhouse',
    },
    clubhouse: {
      name: 'Clubhouse',
      button: 'Start Clubhouse · $4.99/mo',
      gets: [
        ['4 players and no time limit,', 'every time you play.'],
        ['Your own name and link,', `like longcouch.com/tuesday.`],
        ['A crest, colors and a door code,', 'so the room feels like yours and stays your group’s.'],
        ['Up to 5 rooms,', 'one for each group of friends.'],
        ['Clips kept 90 days,', 'instead of 14.'],
      ],
      other: 'day',
      switchText: 'Just need a few days? A 3-day pass is $9, once, with nothing to cancel.',
      switchLabel: 'See the 3-day pass',
    },
  };

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const link = (href, text, cls = 'button') => {
    const a = el('a', cls, text);
    a.href = href;
    return a;
  };
  const getsList = (rows) =>
    rows.map(([lead, rest]) => {
      const li = el('li');
      li.append(el('strong', '', lead), ` ${rest}`);
      return li;
    });

  const clock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
  const when = (epoch) => {
    const d = new Date(epoch * 1000);
    const day = new Date();
    if (d.toDateString() === day.toDateString()) return `today at ${clock(d)}`;
    day.setDate(day.getDate() + 1);
    if (d.toDateString() === day.toDateString()) return `tomorrow at ${clock(d)}`;
    return `${d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} at ${clock(d)}`;
  };
  const dateOf = (epoch) => new Date(epoch * 1000).toLocaleDateString([], { month: 'long', day: 'numeric' });

  // A room's id is "rm" + its 8-character code, and its link /r/<first 4>-<last 4>.
  const validRoom = () => /^[a-z0-9-]{3,32}$/i.test(room);
  const doorOf = (id) => {
    const own = /^rm([a-z0-9]{4})([a-z0-9]{4})$/.exec(id);
    return own ? `/r/${own[1]}-${own[2]}` : `/play.html?room=${encodeURIComponent(id)}`;
  };
  const back = $('back');
  const goBack = (e) => {
    // Opened by the room: closing this tab is the way back, and the room in
    // the other tab already has the change. A browser that won't close it
    // goes to the room's door instead.
    if (!fromRoom()) return;
    e.preventDefault();
    const href = e.currentTarget.href; // gone from the event once this handler returns
    window.close();
    setTimeout(() => location.assign(href), 200);
  };
  back.addEventListener('click', goBack);
  const placeBack = () => {
    if (!validRoom()) return;
    back.href = doorOf(room);
    back.hidden = false;
  };
  placeBack();

  const meta = document.querySelector('meta[name="lc-billing"]');
  const sold = (meta?.content || '').split(/\s+/);

  const notYet = () => {
    $('pay').hidden = true;
    $('welcome').hidden = true;
    $('not-yet').hidden = false;
  };
  const note = (text, tone = '') => {
    $('pay-note').textContent = text;
    $('pay-note').dataset.tone = tone;
  };
  // The plan they pressed Pay for, kept while they sign in: Clerk comes back
  // to the address it was given, so a plan picked after that wins over ?plan=.
  const pending = {
    plan: () => {
      const want = session.get(PENDING_KEY);
      return PLANS[want] && sold.includes(want) ? want : null;
    },
    set: (on) => session.set(PENDING_KEY, on ? plan : null),
  };
  const resume = () => {
    const want = pending.plan();
    if (!want) return;
    if (want !== plan) choose(want);
    pay();
  };

  // ── What they already have (signed in) ─────────────────────────────────

  let account = null; // GET /api/me/account, once signed in
  let accountLoad = null;
  const loadAccount = () => {
    if (!A.user()) return Promise.resolve(null);
    accountLoad ||= A.api('GET', '/api/me/account')
      .then((answer) => {
        account = answer;
        // No room asked for (the front page, an email): their first open room.
        if (!validRoom()) {
          const first = (answer?.rooms || []).find((r) => r.active !== false);
          if (first?.code) {
            room = `rm${first.code}`;
            placeBack();
          }
        }
        return answer;
      })
      .catch(() => {
        accountLoad = null;
        return null;
      });
    return accountLoad;
  };

  // Says what they already have when it changes the answer, and whether
  // there's anything to pay for.
  const renderStanding = () => {
    const already = $('plan-already');
    already.replaceChildren();
    already.hidden = true;
    let canPay = sold.includes(plan);
    if (account?.plan === 'clubhouse') {
      canPay = false;
      already.append(
        el('strong', '', 'You’re on Clubhouse.'),
        ' Every room you have already holds 4 players with no time limit. ',
        link('/', 'Your rooms', 'more'),
      );
      already.hidden = false;
    } else if (account?.plan === 'day' && account.day_pass_until) {
      const end = account.day_pass_until;
      already.append(
        el('strong', '', `Your 3-day pass is on until ${when(end)}.`),
        plan === 'day'
          ? ` Another adds 3 days after that, to ${when(end + PASS_SECONDS)}.`
          : ' Clubhouse keeps your room this way for good.',
      );
      already.hidden = false;
    }
    $('pay').hidden = !canPay;
    $('pay-hint').textContent = A.user()
      ? "Secure payment on Stripe. You come straight back here when it's done."
      : "You'll sign in first, then pay securely on Stripe. You come straight back here when it's done.";
    $('plan-switch').hidden = !canPay || !sold.includes(PLANS[plan].other);
    return canPay;
  };

  // ── Choose ─────────────────────────────────────────────────────────────

  const choose = (which, { push = true } = {}) => {
    plan = which;
    const p = PLANS[plan];
    for (const input of document.querySelectorAll('input[name="plan"]')) input.checked = input.value === plan;
    for (const opt of document.querySelectorAll('.plan-opt'))
      opt.toggleAttribute('data-picked', opt.dataset.plan === plan);
    $('gets-title').textContent = `What you get with ${plan === 'day' ? 'the 3-day pass' : 'Clubhouse'}`;
    $('gets').replaceChildren(...getsList(p.gets));
    $('pay-go').textContent = p.button;
    document.title = `${p.name} · Long Couch`;
    const ends = $('plan-ends');
    if (plan === 'day') {
      const from = account?.plan === 'day' && account.day_pass_until ? account.day_pass_until : Date.now() / 1000;
      ends.textContent = `Bought now, it runs until ${when(from + PASS_SECONDS)}.`;
    } else {
      ends.textContent = 'Renews each month. Cancel anytime, and it stays on until the end of the month you paid for.';
    }
    ends.hidden = false;
    const sw = $('plan-switch');
    const go = el('button', 'link', p.switchLabel);
    go.type = 'button';
    go.addEventListener('click', () => {
      choose(p.other);
      $('plan-pick').querySelector(`input[value="${p.other}"]`)?.focus();
    });
    sw.replaceChildren(`${p.switchText} `, go);
    note('');
    if (push && pending.plan()) pending.set(true); // they switched while signing in: pay for this one
    renderStanding();
    if (push) {
      track('checkout_plan_picked', { plan });
      const url = new URL(location.href);
      url.searchParams.set('plan', plan);
      history.replaceState(history.state, '', url.pathname + url.search);
    }
  };
  for (const input of document.querySelectorAll('input[name="plan"]')) {
    input.addEventListener('change', () => input.checked && choose(input.value));
  }

  // ── Pay ────────────────────────────────────────────────────────────────

  let signInShown = false;
  const showSignIn = () => {
    pending.set(true);
    note('Sign in first, so the purchase goes on your account. It’s free.');
    if (signInShown) return;
    signInShown = true;
    $('signin').hidden = false;
    $('signin-clickwrap').hidden = false;
    A.mountSignIn($('signin'), {
      withSignUp: true,
      forceRedirectUrl: location.href,
      signUpForceRedirectUrl: location.href,
    });
    $('signin').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const pay = async () => {
    track('checkout_pay_pressed', { plan, signed_in: Boolean(A.user()) });
    if (!A.user()) return showSignIn();
    pending.set(false);
    $('pay-go').disabled = true;
    $('pay-go').setAttribute('aria-busy', 'true');
    note('Opening checkout…');
    await loadAccount();
    if (!renderStanding()) {
      $('pay-go').disabled = false;
      $('pay-go').removeAttribute('aria-busy');
      note('');
      return;
    }
    try {
      const body = { plan };
      if (validRoom()) body.room = room.toLowerCase();
      const { url } = await A.api('POST', '/api/checkout', body);
      location.assign(url);
    } catch (err) {
      $('pay-go').disabled = false;
      $('pay-go').removeAttribute('aria-busy');
      if (err.status === 503) return notYet();
      note(err.status ? err.message : "Couldn't reach checkout. Check your connection and try again.", 'bad');
    }
  };
  $('pay-go').addEventListener('click', pay);

  // ── Welcome: back from Stripe ──────────────────────────────────────────

  // busy: still asking Stripe (the spinner); otherwise an answer.
  const waiting = (title, hint = '', acts = [], busy = false) => {
    $('choose').hidden = true;
    $('welcome').hidden = false;
    $('welcome-wait').hidden = false;
    $('welcome-done').hidden = true;
    $('welcome-wait').toggleAttribute('data-busy', busy);
    $('wait-title').textContent = title;
    $('wait-hint').textContent = hint;
    $('wait-acts').replaceChildren(...acts);
  };

  // From the room: back to its tab (goBack closes this one). Otherwise /start,
  // which takes a signed-in host straight into their room.
  const roomBack = (primary) => {
    const a = link(fromRoom() ? doorOf(room) : '/start', fromRoom() ? 'Back to your room' : 'Go to your room');
    a.className = primary ? 'button big' : 'button ghost';
    a.addEventListener('click', goBack);
    return a;
  };

  // Best effort, never longer than a few seconds: the welcome shows without it.
  const soon = (promise, ms = 3000) =>
    Promise.race([promise.catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);

  const welcome = async (result) => {
    const club = result.plan === 'clubhouse' || result.plan === 'crew';
    const bought = club ? 'clubhouse' : 'day';
    // Once per payment, however often this page is reloaded.
    if (session.get('lc-checkout-tracked') !== sessionId) {
      session.set('lc-checkout-tracked', sessionId);
      track('checkout_paid', { plan: bought, from_room: fromRoom() });
    }
    const step = (action) => () => track('checkout_next_step', { plan: bought, action });
    const [acct, billing] = await Promise.all([
      soon(loadAccount()),
      club ? soon(A.api('GET', '/api/me/billing')) : null,
    ]);
    const mine = (acct?.rooms || []).find((r) => `rm${r.code}` === room || r.id === room) || acct?.rooms?.[0] || null;
    const settings = mine
      ? `/rooms/${encodeURIComponent(mine.slug || `${String(mine.code).slice(0, 4)}-${String(mine.code).slice(4)}`)}`
      : '/';

    $('welcome-wait').hidden = true;
    $('welcome-done').hidden = false;
    back.hidden = true;
    const img = $('welcome-img');
    img.src = club ? '/home/plans/clubhouse-1.webp' : '/home/plans/day.webp';
    img.width = 480;
    img.height = 335;

    const next = $('next-body');
    next.replaceChildren();
    const print = $('welcome-print');
    print.replaceChildren();
    const billingLink = () => link('/account', 'Plan & billing', '');

    if (club) {
      document.title = 'Welcome to the Clubhouse · Long Couch';
      $('welcome-kicker').textContent = 'Clubhouse';
      $('welcome-title').textContent = 'Welcome to the Clubhouse.';
      $('welcome-lede').textContent =
        'Every room you have now holds 4 players, with no time limit. Next, make your room your own.';
      $('welcome-gets').replaceChildren(
        ...getsList([
          ['4 players and no time limit.', 'On now, in every room.'],
          ['Your own name and link.', `Like longcouch.com/tuesday. The link you sent before keeps working.`],
          ['A crest, colors and a door code.', 'Set them on your room’s page.'],
          ['Up to 5 rooms.', 'One for each group of friends.'],
        ]),
      );
      $('next-lead').textContent =
        'Name your room. Pick its name, its link and its colors. It takes a minute, and everyone you play with sees it in the lobby.';
      const setUp = link(settings, 'Set up your room', 'button big');
      setUp.addEventListener('click', step('set_up_room'));
      const back = roomBack(false);
      back.addEventListener('click', step('back_to_room'));
      const acts = [setUp, back];
      if ((acct?.rooms?.length || 0) < (Number(acct?.room_limit) || 5)) {
        const another = link('/rooms/new', 'Make another room', 'button ghost');
        another.addEventListener('click', step('another_room'));
        acts.push(another);
      }
      $('next-acts').replaceChildren(...acts);
      const sub = billing?.subscription?.current_period_end ? billing.subscription : null;
      print.append(
        sub ? `$4.99 a month, next on ${dateOf(sub.current_period_end)}. ` : '$4.99 a month. ',
        'Cancel anytime in ',
        billingLink(),
        '. Stripe emailed your receipt.',
      );
      return;
    }

    const until = result.ends_at || acct?.day_pass_until || null;
    document.title = 'Your couch just got longer · Long Couch';
    $('welcome-kicker').textContent = '3-day pass';
    $('welcome-title').textContent = 'Your couch just got longer.';
    $('welcome-lede').textContent =
      `Your room has 4 players and no time limit${until ? ` until ${when(until)}` : ' for 3 days'}.`;
    $('welcome-gets').replaceChildren(
      ...getsList([
        ['4 players.', 'Room for 2 more friends.'],
        ['No time limit.', 'Play as long as you like.'],
        ['Everyone in your room gets it.', 'Nobody else pays.'],
      ]),
    );
    $('next-lead').textContent = fromRoom()
      ? 'Send your link to 2 more friends. Anyone already in your room has the change now.'
      : 'Send your link to 2 more friends, then go to your room.';
    if (mine && window.LCShell?.copyBox) {
      const box = window.LCShell.copyBox(mine.invite_url || mine.url);
      box.addEventListener('click', step('copy_link'), { once: true });
      next.append(box);
    }
    const toRoom = roomBack(true);
    toRoom.addEventListener('click', step('back_to_room'));
    $('next-acts').replaceChildren(toRoom);
    print.append('Stripe emailed your receipt. It’s also in ', billingLink(), '.');
  };

  const wait = async () => {
    waiting('Confirming your payment…', 'This takes a few seconds.', [], true);
    if (!A.user()) {
      waiting('Sign in to see your purchase.');
      if (!signInShown) {
        signInShown = true;
        $('signin').hidden = false;
        $('welcome').after($('signin'));
        A.mountSignIn($('signin'), { forceRedirectUrl: location.href, signUpForceRedirectUrl: location.href });
      }
      return;
    }
    $('signin').hidden = true;
    $('signin-clickwrap').hidden = true;
    const path = `/api/checkout/${encodeURIComponent(sessionId)}`;
    for (let i = 0; i < 8; i++) {
      try {
        const result = await A.api('GET', path);
        if (result.status === 'paid') return welcome(result);
        if (result.status === 'expired') {
          track('checkout_expired', { plan });
          const again = `/checkout?plan=${plan}${validRoom() ? `&room=${encodeURIComponent(room)}` : ''}`;
          waiting('That checkout expired. Nothing was charged.', '', [link(again, 'Try again')]);
          return;
        }
      } catch (err) {
        if (err.status === 503) return notYet();
        if (err.status === 404)
          return waiting("We couldn't find that checkout.", 'Nothing was charged on this account.', [roomBack(false)]);
        if (err.status === 401) return waiting('Your sign-in expired. Sign in again to see your purchase.');
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    waiting(
      'Your payment is still going through.',
      "Stripe emails a receipt when it's done, and your room updates by itself. Questions: hello@longcouch.com.",
      [roomBack(false)],
    );
  };

  // ── Start ──────────────────────────────────────────────────────────────

  if (!sold.length || !sold.some((p) => PLANS[p])) {
    $('choose').hidden = true;
    return notYet();
  }
  $('not-yet').hidden = true;
  // A plan this server doesn't sell can't be picked.
  for (const opt of document.querySelectorAll('.plan-opt')) {
    if (!sold.includes(opt.dataset.plan)) opt.hidden = true;
  }
  if (!sold.includes(plan)) plan = sold.find((p) => PLANS[p]);
  if (sessionId) {
    back.hidden = true;
    waiting('Confirming your payment…', 'This takes a few seconds.', [], true);
  } else {
    choose(plan, { push: false });
    track('checkout_viewed', { plan, from_room: fromRoom() });
  }
  $('pay-go').disabled = true;

  A.start().then(async (ready) => {
    $('pay-go').disabled = false;
    if (!ready) {
      note("Couldn't load sign-in. Check your connection and reload.", 'bad');
      $('pay-go').disabled = true;
      return;
    }
    A.onChange((user) => {
      if (!user) return;
      $('signin').hidden = true;
      $('signin-clickwrap').hidden = true;
      if (sessionId) return wait();
      loadAccount().then(() => {
        choose(plan, { push: false });
        resume();
      });
    });
    if (sessionId) return wait();
    if (A.user()) {
      await loadAccount();
      choose(plan, { push: false });
      resume();
    }
  });
})();
