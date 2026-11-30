// Account (/account, web/account.html), reached from the account menu in
// the header (static/lc-shell.js, which also holds Sign out). Signed in with
// Clerk (static/lc-account.js), it shows:
//   Your name   what friends call them: their seat in the room, their room's
//               invite, our emails. Sign-in's first name until they change it
//               (LCAccount.rename, PATCH /api/me/name)
//   Your plan   Free, 3-day pass, Clubhouse or a comp, from GET /api/me/billing
//               (our own tables, never Stripe). Clubhouse: Cancel Clubhouse (it
//               stays on until the paid period ends) or Keep Clubhouse, and
//               Update card (Stripe's Customer Portal). Free: buy a 3-day pass or
//               Clubhouse (/checkout).
//   Purchases   what this account has paid for, newest first, with Stripe's
//               receipt and a Refunded tag.
// Cancel and Keep go to POST /api/me/billing/cancel | resume, which answer
// with the same shape as GET, so the page redraws from the reply.
(() => {
  const A = window.LCAccount;
  const $ = (id) => document.getElementById(id);
  // What cancelling costs, in the words of docs/rooms-spec.md.
  const CLUBHOUSE_LOSS =
    'After that you keep one room with 2 players and the daily clock; your other rooms close until you come back.';
  // Older rows and Stripe objects still say "crew" for Clubhouse.
  const isClubhouse = (plan) => plan === 'clubhouse' || plan === 'crew';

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
  const btn = (text, onClick, cls = 'button ghost') => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const note = (text, tone = '') => {
    $('plan-note').textContent = text;
    $('plan-note').dataset.tone = tone;
  };

  const date = (epoch) =>
    epoch ? new Date(epoch * 1000).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' }) : '';
  const shortDate = (epoch) =>
    new Date(epoch * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const moment = (epoch) => {
    const d = new Date(epoch * 1000);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return `today at ${time}`;
    today.setDate(today.getDate() + 1);
    if (d.toDateString() === today.toDateString()) return `tomorrow at ${time}`;
    return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
  };
  const money = (amount, currency) => {
    try {
      return new Intl.NumberFormat([], { style: 'currency', currency: currency.toUpperCase() }).format(amount / 100);
    } catch {
      return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;
    }
  };

  const show = (view) => {
    $('view-signin').hidden = view !== 'signin';
    $('view-name').hidden = view === 'signin';
    $('view-main').hidden = view !== 'main';
    $('error').hidden = view !== 'error';
    $('main').removeAttribute('aria-busy');
  };

  // ── Your name ──────────────────────────────────────────────────────────

  const nameInput = $('name-input');
  const nameNote = (text, tone = '') => {
    $('name-note').textContent = text;
    $('name-note').dataset.tone = tone;
  };
  let nameSaved = '';
  // This browser's copy first, then the server's (GET /api/me/billing), which
  // knows about a rename on another device.
  const fillName = (name = A.user()?.firstName || '') => {
    nameSaved = name;
    if (document.activeElement !== nameInput) nameInput.value = nameSaved;
    $('view-name').hidden = false;
  };
  nameInput.addEventListener('input', () => {
    nameInput.removeAttribute('aria-invalid');
    nameNote('');
  });
  $('name-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = nameInput.value.trim().replace(/\s+/g, ' ');
    if (!name) {
      nameInput.setAttribute('aria-invalid', 'true');
      nameNote('Type a name first.', 'bad');
      nameInput.focus();
      return;
    }
    if (name === nameSaved) {
      nameInput.value = name;
      nameNote('Saved.', 'ok');
      return;
    }
    $('name-save').disabled = true;
    nameNote('Saving…');
    try {
      nameSaved = await A.rename(name);
      nameInput.value = nameSaved;
      nameNote(`Saved. You're “${nameSaved}” now.`, 'ok');
    } catch (err) {
      nameNote(
        err.message && !err.message.startsWith('HTTP ') ? err.message : "Couldn't save your name. Try again.",
        'bad',
      );
    } finally {
      $('name-save').disabled = false;
    }
  });

  // ── Your plan ──────────────────────────────────────────────────────────

  let data = null;

  const portal = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    note('Opening Stripe…');
    try {
      location.assign((await A.api('POST', '/api/billing/portal', { back: 'account' })).url);
    } catch (err) {
      b.disabled = false;
      note(err.message || "Couldn't open billing. Try again.", 'bad');
    }
  };

  const change = async (action) => {
    for (const b of $('plan-card').querySelectorAll('button')) b.disabled = true;
    note(action === 'cancel' ? 'Cancelling…' : 'Keeping Clubhouse…');
    try {
      const reason = action === 'cancel' ? $('cancel-reason').value.trim() : '';
      render(await A.api('POST', `/api/me/billing/${action}`, reason ? { reason } : {}));
      for (const b of $('confirm').querySelectorAll('button')) b.disabled = false;
      note(action === 'cancel' ? 'Done.' : 'Done. Clubhouse renews as usual.', 'ok');
    } catch (err) {
      for (const b of $('plan-card').querySelectorAll('button')) b.disabled = false;
      note(err.message || 'Something went wrong. Try again.', 'bad');
    }
  };

  const askCancel = () => {
    $('cancel-reason').value = '';
    const end = date(data.subscription.current_period_end);
    $('confirm-text').textContent = `Clubhouse stays on until ${end || 'the end of this month'}. ${CLUBHOUSE_LOSS}`;
    $('confirm').hidden = false;
    $('plan-acts').hidden = true;
    note('');
    $('confirm-no').focus();
  };
  $('confirm-no').addEventListener('click', () => {
    $('confirm').hidden = true;
    $('plan-acts').hidden = false;
  });
  $('confirm-yes').addEventListener('click', () => change('cancel'));

  const renderPlan = () => {
    const card = $('plan-card');
    card.removeAttribute('data-loading');
    $('confirm').hidden = true;
    $('plan-acts').hidden = false;
    // A comp with no Stripe subscription comes back as one with no period end.
    const sub = data.subscription?.current_period_end ? data.subscription : null;
    const acts = [];
    let plan = 'free';
    let name = 'Free';
    let line = '2 players, with a daily time limit.';
    if (data.comp && !sub) {
      const club = isClubhouse(data.comp);
      plan = club ? 'clubhouse' : 'day';
      name = club ? 'Clubhouse' : 'Paid rooms';
      line = club
        ? '4 players, no time limit, up to 5 rooms. Comped: on the house.'
        : '4 players and no time limit. Comped: on the house.';
      if (club) acts.push(link('/', 'Your rooms', 'button ghost'));
    } else if (sub) {
      plan = 'clubhouse';
      name = 'Clubhouse';
      const end = date(sub.current_period_end);
      if (data.comp) {
        line = `Comped: on the house. Your paid Clubhouse renews ${end}; cancel it to stop paying.`;
        acts.push(btn('Cancel Clubhouse', askCancel));
      } else if (sub.cancel_at_period_end) {
        line = `Ends ${end}. You won't be charged again. ${CLUBHOUSE_LOSS}`;
        acts.push(btn('Keep Clubhouse', () => change('resume'), 'button'));
      } else if (sub.status === 'past_due') {
        line = `Your last payment didn't go through. Clubhouse stays on while Stripe tries again; update your card to keep it.`;
        acts.push(btn('Cancel Clubhouse', askCancel));
      } else {
        line = `4 players, no time limit, up to 5 rooms. Renews ${end} for $4.99.`;
        acts.push(btn('Cancel Clubhouse', askCancel));
      }
      if (data.portal) acts.unshift(btn('Update card', portal, sub.status === 'past_due' ? 'button' : 'button ghost'));
    } else if (data.day_pass) {
      plan = 'day';
      name = '3-day pass';
      line = `Your room has 4 players and no time limit until ${moment(data.day_pass.ends_at)}.`;
      acts.push(link('/checkout?plan=clubhouse', 'Clubhouse · $4.99/mo', 'button ghost'));
    } else {
      acts.push(
        link('/checkout?plan=day', '3-day pass · $9'),
        link('/checkout?plan=clubhouse', 'Clubhouse · $4.99/mo', 'button ghost'),
      );
    }
    $('plan-name').textContent = name;
    $('plan-line').textContent = line;
    $('plan-acts').replaceChildren(...acts);
    card.dataset.plan = plan;
  };

  // ── Purchases ──────────────────────────────────────────────────────────

  const renderBuys = () => {
    const rows = data.purchases.map((p) => {
      const li = el('li', 'session');
      const body = el('div', 'session-body');
      body.append(
        el('span', 'session-when', shortDate(p.paid_at)),
        el('span', 'session-title', isClubhouse(p.kind) ? 'Clubhouse · month' : '3-day pass'),
      );
      li.append(body);
      if (p.refunded) li.append(el('span', 'pill quiet', 'Refunded'));
      li.append(el('span', 'amount', money(p.amount, p.currency)));
      const receipt = el('span', 'receipt');
      if (p.receipt_url) {
        const a = link(p.receipt_url, 'Receipt', 'more');
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        receipt.append(a);
      }
      li.append(receipt);
      return li;
    });
    $('buys').replaceChildren(...rows);
    $('buys-empty').hidden = rows.length > 0;
  };

  const render = (answer) => {
    data = answer;
    if (answer.name) {
      fillName(answer.name);
      A.named(answer.name);
    }
    renderPlan();
    renderBuys();
    show('main');
  };

  // ── Loading ────────────────────────────────────────────────────────────

  let generation = 0;
  const load = async () => {
    const mine = ++generation;
    if (!A.user()) {
      show('signin');
      if (!$('signin').childElementCount) {
        A.mountSignIn($('signin'), {
          withSignUp: true,
          forceRedirectUrl: '/account',
          signUpForceRedirectUrl: '/account',
        });
      }
      return;
    }
    fillName();
    try {
      const answer = await A.api('GET', '/api/me/billing');
      if (mine === generation) render(answer);
    } catch (err) {
      if (mine !== generation) return;
      $('error-text').textContent =
        err.status === 503 && err.message ? err.message : "Couldn't load your plan. Check your connection.";
      show('error');
    }
  };

  $('retry').addEventListener('click', load);

  A.start().then((ready) => {
    if (!ready) {
      $('error-text').textContent = "Couldn't load sign-in. Check your connection and reload.";
      $('retry').hidden = true;
      show('error');
      return;
    }
    A.onChange(load);
    load();
  });
})();
