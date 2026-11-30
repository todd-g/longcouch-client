// lc-shell.js — the one header (and footer) of the signed-in pages, styled by
// static/lc-app.css: home (#dash in front/home.html), a room's page
// (/rooms/<key>), Clips (/clips), Sessions (/sessions), Account
// (/account), and, with the logo alone, checkout (/checkout) and sign-in
// (/start). It also signs in the drawn headers of the static pages (the
// guides, the stories, /terms, /privacy): see "A drawn header" below.
//
// A page leaves two placeholders and loads this after static/lc-account.js
// and before static/longcouch-brand.min.js (which turns the .brand link into
// the couch-and-LONGCOUCH lockup):
//
//   <header class="lc-top" id="lc-shell" data-shell="app" data-current="rooms"></header>
//   <footer class="lc-foot" id="lc-foot"></footer>
//
//   data-shell    "app": logo, nav [Rooms · Clips · Sessions · Guides ·
//                 Stories] and the account menu (photo or initial, first
//                 name; under it the email, Account and Sign out).
//                 Signed out, it's the logo, [Home · Guides · Stories] and a
//                 Sign in link at the far end.
//                 "focus": the logo alone.
//   data-current  which nav item this page is: "rooms" | "clips" | "sessions"
//                 | "guides" | "stories" (or none).
//   data-when     "signed-in": only draw when <html> has .signed-in (the front
//                 page's signed-out landing has its own header, and no Clerk).
//
// Who's here comes from LCAccount (our sign-in cookie; Clerk only when it's
// needed). Sign out goes through LCAccount.signOut (the cookie, Clerk's
// session and this browser's host passes, LCEnter.forget), then home.
//
//   LCShell.copyBox(url, { label })      the lobby's link-and-Copy box
//   LCShell.tabs(tablist, { onChange })   wires a role="tablist" of buttons:
//       each [role=tab] names its panel in aria-controls; arrow keys, Home
//       and End move; returns { select(id), current() }.
(() => {
  // Signed in, and signed out (Sign in goes at the far end). The static
  // pages draw the signed-out one themselves (scripts/build-guides.mjs
  // topBar, web/terms.html, web/privacy.html): keep them the same.
  const NAV = [
    { id: 'rooms', href: '/', text: 'Rooms' },
    { id: 'clips', href: '/clips', text: 'Clips' },
    { id: 'sessions', href: '/sessions', text: 'Sessions' },
    { id: 'guides', href: '/guides', text: 'Guides' },
    { id: 'stories', href: '/stories', text: 'Stories' },
  ];
  const NAV_OUT = [
    { id: 'home', href: '/', text: 'Home' },
    { id: 'guides', href: '/guides', text: 'Guides' },
    { id: 'stories', href: '/stories', text: 'Stories' },
  ];

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const link = (href, text, cls) => {
    const a = el('a', cls, text);
    a.href = href;
    return a;
  };

  // ── A link to copy ──────────────────────────────────────────────────────
  // The lobby's invite box (play.html #seat-invite-box), for the signed-in
  // pages: the link in a read-only field and a Copy button; a click anywhere
  // on it copies the whole link and the button says so for two seconds. A
  // link too long for the box shows its end (the part that differs) with a
  // fade on the left.
  // On a phone (a touch screen that can share), an invite link also gets
  // Share: the phone's own share sheet, straight into the group chat, with a
  // line that says what the link is.
  //   LCShell.copyBox(url, { label })   → element
  const SHARE_TEXT = 'Come play N64 on Long Couch. Open the link, type your name, and load your own copy of the game.';
  const canShare = () => !!navigator.share && matchMedia('(pointer: coarse)').matches;
  const copyBox = (url, { label = 'Invite link' } = {}) => {
    const href = new URL(url, location.origin).href;
    const box = el('div', 'copy-box ph-no-capture');
    box.title = 'Click to copy';
    const input = el('input');
    input.type = 'text';
    input.readOnly = true;
    input.spellcheck = false;
    input.value = href.replace(/^https?:\/\//, '');
    input.setAttribute('aria-label', label);
    const btn = el('button', 'copy-box-btn');
    btn.type = 'button';
    const idle = `Copy ${label.toLowerCase()}`;
    btn.setAttribute('aria-label', idle);
    const text = el('span', 'copy-box-text', 'Copy');
    btn.append(text);
    box.append(input, btn);
    if (label === 'Invite link' && canShare()) {
      const share = el('button', 'copy-box-btn copy-box-share');
      share.type = 'button';
      share.append(el('span', 'copy-box-text', 'Share'));
      share.setAttribute('aria-label', 'Share invite link');
      share.addEventListener('click', (e) => {
        e.stopPropagation(); // the box itself copies
        navigator.share({ title: 'Long Couch', text: SHARE_TEXT, url: href }).catch(() => {});
      });
      box.append(share);
    }

    let done = null;
    box.addEventListener('click', async () => {
      input.select();
      try {
        await navigator.clipboard.writeText(href);
      } catch {
        return; // left selected: Cmd/Ctrl+C copies it
      }
      text.textContent = 'Copied';
      btn.dataset.done = '1';
      btn.setAttribute('aria-label', `${label} copied`);
      clearTimeout(done);
      done = setTimeout(() => {
        text.textContent = 'Copy';
        delete btn.dataset.done;
        btn.setAttribute('aria-label', idle);
      }, 2000);
    });

    const fit = () => {
      if (!input.offsetParent) return;
      input.scrollLeft = input.scrollWidth;
      box.classList.toggle('clipped', input.scrollWidth > input.clientWidth + 1);
    };
    if ('ResizeObserver' in window) new ResizeObserver(fit).observe(input);
    requestAnimationFrame(fit);
    return box;
  };

  // ── Tabs ────────────────────────────────────────────────────────────────

  const tabs = (list, { onChange = null } = {}) => {
    const all = [...list.querySelectorAll('[role="tab"]')];
    const panelOf = (tab) => document.getElementById(tab.getAttribute('aria-controls'));
    let current = null;
    const select = (id, { focus = false, quiet = false } = {}) => {
      const tab = all.find((t) => t.id === id || t.dataset.tab === id) || all[0];
      if (!tab) return;
      for (const t of all) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = panelOf(t);
        if (panel) panel.hidden = !on;
      }
      if (focus) tab.focus();
      const changed = current !== tab.dataset.tab;
      current = tab.dataset.tab;
      if (changed && !quiet) onChange?.(current);
    };
    for (const tab of all) {
      tab.addEventListener('click', () => select(tab.dataset.tab));
      tab.addEventListener('keydown', (e) => {
        const i = all.indexOf(tab);
        const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        select(all[(to + all.length) % all.length].dataset.tab, { focus: true });
      });
    }
    return { select, current: () => current };
  };

  // ── The header ──────────────────────────────────────────────────────────

  const host = document.getElementById('lc-shell');
  const foot = document.getElementById('lc-foot');
  const root = document.documentElement;
  const wanted = (node) => node && (node.dataset.when !== 'signed-in' || root.classList.contains('signed-in'));

  const brand = () => {
    const a = link('/', null, 'brand');
    const mark = el('span', 'brand-mark');
    mark.setAttribute('aria-hidden', 'true');
    a.append(mark, el('span', 'brand-word', 'Long Couch'));
    return a;
  };

  const navLinks = (signedIn, current, currentValue = 'page') =>
    (signedIn ? NAV : NAV_OUT).map((item) => {
      const a = link(item.href, item.text);
      if (item.id === current) a.setAttribute('aria-current', currentValue);
      return a;
    });

  const nav = (signedIn, current) => {
    const n = el('nav', 'lc-nav');
    n.setAttribute('aria-label', signedIn ? 'Your Long Couch' : 'Site');
    n.append(...navLinks(signedIn, current));
    return n;
  };

  // The name they go by, whole ("Big Cee"); only a full name is cut to its first word.
  const firstName = (user) =>
    String(user?.firstName || user?.username || '').trim() ||
    String(user?.fullName || '')
      .trim()
      .split(/\s+/)[0];

  // The account menu: a button that shows and hides a short list of links.
  const accountMenu = (A) => {
    const user = A.user();
    const name = firstName(user);
    const email = A.email();
    const wrap = el('div', 'lc-me');
    const btn = el('button', 'lc-me-btn');
    btn.type = 'button';
    btn.id = 'lc-me-btn';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'lc-me-menu');
    btn.setAttribute('aria-label', `Your account${name ? `, ${name}` : ''}`);
    const avatar = el('span', 'lc-avatar', (name || email || '?').slice(0, 1));
    avatar.setAttribute('aria-hidden', 'true');
    if (user?.hasImage && user.imageUrl) {
      const img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('load', () => avatar.replaceChildren(img));
      img.src = user.imageUrl;
    }
    const caret = el('span', 'lc-me-caret');
    caret.setAttribute('aria-hidden', 'true');
    btn.append(avatar, el('span', 'lc-me-name', name || 'Account'), caret);

    const menu = el('div', 'lc-me-menu');
    menu.id = 'lc-me-menu';
    menu.hidden = true;
    const billing = link('/account', 'Account');
    if (location.pathname === '/account') billing.setAttribute('aria-current', 'page');
    const out = el('button', '', 'Sign out');
    out.type = 'button';
    out.id = 'sign-out';
    const mail = el('p', 'lc-me-email ph-no-capture', email);
    menu.append(mail, billing, out);

    const open = (on, { refocus = false } = {}) => {
      menu.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
      if (refocus) btn.focus();
    };
    btn.addEventListener('click', () => open(menu.hidden));
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.hidden) {
        e.stopPropagation();
        open(false, { refocus: true });
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !wrap.contains(e.target)) open(false);
    });
    wrap.addEventListener('focusout', (e) => {
      if (!menu.hidden && e.relatedTarget && !wrap.contains(e.relatedTarget)) open(false);
    });
    out.addEventListener('click', async () => {
      out.disabled = true;
      try {
        await A.signOut();
      } finally {
        location.assign('/');
      }
    });
    wrap.append(btn, menu);
    return wrap;
  };

  // Signed out (Sessions works on this browser's identity alone). Only
  // where sign-in is on: the server hands over <meta name="n65-clerk">.
  const signInLink = (cls = 'lc-signin') => {
    if (!document.querySelector('meta[name="n65-clerk"]')) return '';
    const next = /^\/(sessions|clips)(\/|$)/.exec(location.pathname)?.[1] || 'home';
    return link(`/start?next=${next}`, 'Sign in', cls);
  };

  // Signed in last time, by this browser's own say: lc-account.js keeps
  // 'lc-account' at '1', and Clerk's cookie counts for a sign-in from before
  // that (front/home/account-flag.js reads the same two).
  const signedInHere = () => {
    try {
      if (localStorage.getItem('lc-account') === '1') return true;
    } catch {}
    return /(?:^|;\s*)__client_uat=(?!0(?:;|$))\d+/.test(document.cookie);
  };

  const drawHeader = () => {
    const mode = host.dataset.shell === 'focus' ? 'focus' : 'app';
    const A = window.LCAccount;
    host.classList.add('lc-top');
    const end = el('div', 'lc-top-end');
    const theBrand = brand();
    if (mode === 'focus' || !A) {
      host.replaceChildren(theBrand);
      return;
    }
    const current = host.dataset.current || '';
    let guess = false; // signed in last time: hold the menu's place, don't flash "Sign in"
    try {
      guess = localStorage.getItem('lc-account') === '1';
    } catch {}
    let theNav = nav(guess, current);
    const wait = el('span', 'sk lc-me-wait');
    wait.setAttribute('aria-hidden', 'true');
    if (guess) end.append(wait);
    host.replaceChildren(theBrand, theNav, end);

    const settle = () => {
      const signedIn = Boolean(A.user());
      const next = nav(signedIn, current);
      theNav.replaceWith(next);
      theNav = next;
      end.replaceChildren(signedIn ? accountMenu(A) : signInLink());
    };
    A.start().then(() => {
      settle();
      A.onChange(settle);
    });
  };

  const drawFooter = () => {
    const legal = el('nav');
    legal.setAttribute('aria-label', 'Legal');
    legal.append(
      link('/guides', 'Guides'),
      link('/stories', 'Stories'),
      link('/terms', 'Terms'),
      link('/privacy', 'Privacy'),
    );
    foot.classList.add('lc-foot');
    foot.replaceChildren(el('p', '', 'Bring your own games. Not affiliated with Nintendo.'), legal);
  };

  // ── A drawn header ──────────────────────────────────────────────────────
  // The guides, the stories, /terms and /privacy are static and cached for
  // everyone, so their header comes drawn signed out:
  //
  //   <header data-lc-site data-current="guides">
  //     … <nav data-lc-nav>[Home · Guides · Stories]</nav> … <a data-lc-end>Sign in</a>
  //
  // A browser that says it's signed in gets the signed-in nav at once (an
  // aria-current the page drew stays on its item), then the account menu in
  // Sign in's place once LCAccount answers (our cookie; Clerk only for a
  // sign-in from before the cookie). Signed out, nothing more loads.
  const signInSite = (header) => {
    const A = window.LCAccount;
    const navEl = header.querySelector('[data-lc-nav]');
    const endEl = header.querySelector('[data-lc-end]');
    if (!A || !navEl || !endEl || !signedInHere()) return;
    const current = header.dataset.current || '';
    const mark = navEl.querySelector('[aria-current]')?.getAttribute('aria-current') || 'page';
    const label = navEl.getAttribute('aria-label') || 'Site';
    const signedOutNav = [...navEl.childNodes];
    const show = (signedIn) => {
      navEl.setAttribute('aria-label', signedIn ? 'Your Long Couch' : label);
      navEl.replaceChildren(...(signedIn ? navLinks(true, current, mark) : signedOutNav));
    };
    // Until LCAccount answers: a shape where the account menu will be.
    show(true);
    let shown = el('span', 'lc-me-wait');
    shown.setAttribute('aria-hidden', 'true');
    endEl.replaceWith(shown);
    const settle = () => {
      const signedIn = Boolean(A.user());
      show(signedIn);
      const next = signedIn ? accountMenu(A) : endEl;
      if (next !== shown) shown.replaceWith(next);
      shown = next;
    };
    A.start().then(() => {
      settle();
      A.onChange(settle);
    });
  };

  if (wanted(host)) drawHeader();
  if (wanted(foot)) drawFooter();
  for (const header of document.querySelectorAll('[data-lc-site]')) signInSite(header);

  window.LCShell = { tabs, copyBox };
})();
