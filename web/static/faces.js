/**
 * faces.js — the players' faces: small tiles over the game, tiny ones in the
 * lobby, and a row of them on the loading screen between the two.
 *
 * The video comes from voice.js (each voice connection carries a camera
 * channel); this file only places it. play.js feeds it:
 *   KNFaces.setSeats([{ pid, name, photo, self } | { bot: level, name } | null, ×4])
 *                                                  on every player-list render
 *   KNFaces.setGame({ key, name })                 when the room's ROM is known
 *   KNFaces.setScores([kills | null, ×4] | null)   while a bot match runs (room-bots.ts)
 *
 * In game every seat gets a tile, camera or not: someone whose camera is off
 * gets a card with their photo (or initial) and name, and a bot one with its
 * level ("CouchBot · Hard"). Your own seat shows only while your camera is on.
 *
 * While a game reports kills, each tile's seat tab carries the count ("P2 ⌖ 12"),
 * and a seat with no tile (yours with the camera off, or any seat in a room
 * without video chat) gets just that tab, as a small chip.
 *
 * In game, each seat's tile starts by that player's part of the screen, by
 * how the game splits it (SPLITS, GAMES below; anything unknown gets the
 * usual N64 split). The picture is 4:3, so a wide window has empty bars left
 * and right of it: when they're wide enough, tiles start there, beside their
 * player's view, and cover nothing. Otherwise they start in the view's corner,
 * a little see-through. Tiles can be dragged anywhere and resized from the
 * corner grip; where they end up is remembered per game and split, in this
 * browser only, so everyone arranges their own screen.
 *
 * While the game loads, a small row by the room's sign shows everyone in a seat
 * (you too, camera or not; nobody if you're alone), since everyone can already
 * hear each other. When the loading screen goes, each face there flies to its
 * tile. "Show faces" is about the game, so it doesn't hide this row.
 *
 * The game is "on" while the lobby overlay is hidden, and loading while
 * #game-loading shows: no play.js hook needed.
 */
(function () {
  'use strict';

  const SEATS = 4;
  const M = 0.015; // a tile's default gap from the picture's edge, in picture widths/heights
  const SNAP_PX = 14; // a dragged tile closer than this to a picture edge sits on the edge
  const BASE_SHARE = 0.15; // a tile's default width as a share of the picture's
  const MIN_W = 72;
  const MAX_W = 320;
  const GAP = 10; // px between a tile beside the picture and the picture
  const BESIDE_MIN = 110; // the bars beside the picture fit tiles from this wide
  const STORE_PREFIX = 'kn-faces:';
  const HIDDEN_KEY = 'kn-faces-hidden';

  // Where each seat's tile starts: the point (x, y) of the game picture, from
  // 0 to 1, that the tile's own point (ax, ay) sits on. A seat past the end of
  // a split falls back to 'quad'.
  const corner = (x, y) => ({ x: x ? 1 - M : M, y: y ? 1 - M : M, ax: x, ay: y });
  const SPLITS = {
    // Four views, P1 top left to P4 bottom right: each face in its view's outer corner.
    quad: [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)],
    // Four views, but the top corners hold each view's HUD (DKR's place
    // number): every face in its view's bottom outer corner.
    quadLow: [{ x: M, y: 0.5 - M, ax: 0, ay: 1 }, { x: 1 - M, y: 0.5 - M, ax: 1, ay: 1 }, corner(0, 1), corner(1, 1)],
    // Two views stacked: faces on the right edge of each.
    rows: [corner(1, 0), corner(1, 1)],
    // Two views side by side: faces at the bottom outer corners.
    cols: [corner(0, 1), corner(1, 1)],
    // One shared screen with the players' stats along the bottom (Smash):
    // each face just above its player's.
    strip: [0, 1, 2, 3].map((i) => ({ x: 0.125 + i * 0.25, y: 0.8, ax: 0.5, ay: 1 })),
  };
  // ROM header names, lowercased with spaces dropped. splits: by how many
  // controllers the game sees (the highest occupied seat), 'all' for any.
  const GAMES = [
    { test: /diddykong/, splits: { 2: 'rows', 3: 'quadLow', 4: 'quadLow' } },
    { test: /mariokart/, splits: { 2: 'cols' } },
    { test: /goldeneye|perfectdark/, splits: { 2: 'rows' } },
    { test: /smash/, splits: { all: 'strip' } },
    { test: /marioparty/, splits: { all: 'quad' } },
  ];
  const DEFAULT_SPLITS = { 2: 'rows' };

  const local = {
    get: (key) => window.KNState?.safeGet?.('localStorage', key) ?? null,
    set: (key, value) => window.KNState?.safeSet?.('localStorage', key, value),
  };
  const $ = (id) => document.getElementById(id);

  let seats = new Array(SEATS).fill(null);
  let scores = null; // kills by seat while a game reports them
  let game = { key: '', name: '' };
  let playing = false;
  let loading = false; // the loading screen is up, or fading out
  let hidden = local.get(HIDDEN_KEY) === '1';
  let layer = null;
  const tiles = new Map(); // seat -> { el, video, card, label, stream, cardKey }
  let saved = null; // this game and split's arrangement: { pos: { seat: { x, y } }, scale }
  let savedKey = '';
  let drag = null;

  // ── Layout ─────────────────────────────────────────────────────────────

  const norm = (name) =>
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  const seatCount = () => {
    for (let i = SEATS - 1; i >= 0; i--) if (seats[i]) return i + 1;
    return 1;
  };
  const splitName = () => {
    const rule = GAMES.find((g) => g.test.test(norm(game.name)))?.splits || DEFAULT_SPLITS;
    const n = seatCount();
    return rule.all || rule[n] || DEFAULT_SPLITS[n] || 'quad';
  };
  const anchorFor = (split, seat) => SPLITS[split][seat] || SPLITS.quad[seat];

  const storeKey = () => `${STORE_PREFIX}${norm(game.name) || game.key || 'any'}:${splitName()}`;
  const loadSaved = () => {
    const key = storeKey();
    if (key === savedKey && saved) return saved;
    savedKey = key;
    try {
      const parsed = JSON.parse(local.get(key) || 'null');
      saved = parsed && typeof parsed === 'object' ? { pos: parsed.pos || {}, scale: Number(parsed.scale) || 1 } : null;
    } catch (_) {
      saved = null;
    }
    saved ||= { pos: {}, scale: 1 };
    return saved;
  };
  const persist = () => {
    if (!saved) return;
    local.set(savedKey, JSON.stringify(saved));
  };

  // The game picture: 4:3, fitted inside whichever view is showing (the
  // emulator's, or the host's stream for spectators and streaming guests).
  const pictureRect = () => {
    for (const id of ['game', 'stream-overlay']) {
      const el = $(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 30) continue;
      if (getComputedStyle(el).display === 'none') continue;
      let w = r.width;
      let h = r.height;
      if (w / h > 4 / 3) w = (h * 4) / 3;
      else h = (w * 3) / 4;
      return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h };
    }
    return null;
  };

  // The bars left and right of the picture (it's centered).
  const barWidth = (pic) => Math.min(pic.x, document.documentElement.clientWidth - pic.x - pic.w);
  const beside = (pic) => barWidth(pic) >= BESIDE_MIN;

  // Unscaled tile width: filling the bar beside the picture, else a share of it.
  const baseWidth = (pic) =>
    beside(pic) ? Math.min(MAX_W, barWidth(pic) - 2 * GAP) : Math.min(MAX_W, Math.max(MIN_W, pic.w * BASE_SHARE));
  const tileWidth = (pic) => Math.round(Math.min(MAX_W, Math.max(MIN_W, baseWidth(pic) * (saved?.scale || 1))));

  // Keep at least a grabbable piece of every tile on screen.
  const clampToView = (left, top, w, h) => {
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    return {
      left: Math.min(Math.max(left, 0), Math.max(0, vw - w)),
      top: Math.min(Math.max(top, 0), Math.max(0, vh - h)),
    };
  };

  // Picture-relative position (the tile's top left, in picture fractions):
  // saved by dragging, else the split's anchor.
  const placeOf = (seat, pic, w, h) => {
    const pos = saved?.pos?.[seat];
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      return { left: pic.x + pos.x * pic.w, top: pic.y + pos.y * pic.h };
    }
    const a = anchorFor(splitName(), seat);
    const top = pic.y + a.y * pic.h - a.ay * h;
    // Beside the picture, on the side of the view's corner.
    if (beside(pic) && a.ax === 0) return { left: pic.x - GAP - w, top };
    if (beside(pic) && a.ax === 1) return { left: pic.x + pic.w + GAP, top };
    return { left: pic.x + a.x * pic.w - a.ax * w, top };
  };

  const overlaps = (pic, left, top, w, h) =>
    left < pic.x + pic.w && left + w > pic.x && top < pic.y + pic.h && top + h > pic.y;

  // ── Tiles ──────────────────────────────────────────────────────────────

  const ensureLayer = () => {
    if (layer) return layer;
    layer = document.createElement('div');
    layer.id = 'faces';
    layer.setAttribute('aria-label', "Players' cameras");
    document.body.appendChild(layer);
    return layer;
  };

  const makeTile = (seat) => {
    const el = document.createElement('div');
    el.className = 'face';
    el.dataset.seat = String(seat);
    const video = document.createElement('video');
    video.muted = true; // their voice plays through voice.js
    video.autoplay = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    const card = document.createElement('div');
    card.className = 'face-card';
    const label = document.createElement('span');
    label.className = 'face-label';
    label.textContent = `P${seat + 1}`;
    const grip = document.createElement('span');
    grip.className = 'face-grip';
    grip.title = 'Drag to resize all faces';
    el.append(video, card, label, grip);
    el.addEventListener('pointerdown', (e) => beginDrag(e, seat, e.target === grip ? 'resize' : 'move'));
    el.addEventListener('dblclick', () => {
      // Back to where the game's split puts it.
      if (!saved?.pos?.[seat]) return;
      delete saved.pos[seat];
      persist();
      render();
    });
    ensureLayer().appendChild(el);
    const kills = document.createElement('span');
    kills.className = 'face-kills';
    kills.hidden = true;
    kills.addEventListener('animationend', () => kills.classList.remove('bump'));
    label.append(kills); // the count rides in the seat's tab: "P2 ⌖ 12"
    const tile = { el, video, card, label, kills, stream: null, cardKey: '', count: null };
    tiles.set(seat, tile);
    return tile;
  };

  const setStream = (video, holder, stream) => {
    if (holder.stream === stream) return;
    holder.stream = stream;
    video.srcObject = stream;
    if (stream) video.play?.()?.catch?.(() => {});
  };

  // What a tile shows without a camera: who's in the seat. A photo that won't
  // load shows the initial instead. While video chat can't reach them
  // (KNVoice.trouble), an in-game tile says so instead: "Can't connect video with Dee".
  const brokenPhotos = new Set();
  const fillCard = (tile, who, inGame = false) => {
    const photo = who.photo && !brokenPhotos.has(who.photo) ? who.photo : '';
    const trouble = inGame && !who.bot && who.pid ? window.KNVoice?.trouble?.(who.pid) || null : null;
    const key = JSON.stringify([who.bot || '', who.name, photo, trouble?.title || '']);
    if (key === tile.cardKey) return;
    tile.cardKey = key;
    tile.card.classList.toggle('trouble', !!trouble);
    if (trouble) {
      const title = document.createElement('span');
      title.className = 'face-trouble';
      title.textContent = trouble.title;
      const detail = document.createElement('span');
      detail.className = 'face-trouble-detail';
      detail.textContent = trouble.detail;
      tile.card.replaceChildren(title, detail);
      return;
    }
    const avatar = document.createElement('span');
    avatar.className = 'face-avatar';
    const name = document.createElement('span');
    name.className = 'face-name';
    if (who.bot) {
      // Its face for its level (the eyes and brow), and its bars after the name
      // in the text colour (KNCore.couchbots; KNCouchBots where kn-core isn't loaded).
      avatar.classList.add('bot');
      const cb = window.KNCore?.couchbots || window.KNCouchBots;
      const level = cb?.parseLevel(who.bot);
      const text = document.createElement('span');
      text.className = 'face-name-text';
      text.textContent = `CouchBot · ${who.bot}`;
      name.append(text);
      if (level) {
        avatar.innerHTML = cb.face(level);
        const bars = document.createElement('span');
        bars.className = 'face-bot-bars';
        bars.innerHTML = cb.bars(level);
        name.append(bars);
      }
      tile.card.replaceChildren(avatar, name);
      return;
    }
    const initial = (who.name || '?').trim().charAt(0).toUpperCase() || '?';
    if (photo) {
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener(
        'error',
        () => {
          brokenPhotos.add(photo);
          tile.cardKey = '';
          render();
        },
        { once: true },
      );
      img.src = photo;
      avatar.append(img);
    } else {
      avatar.textContent = initial;
    }
    name.textContent = who.name || 'Player';
    const camOff = document.createElement('span');
    camOff.className = 'face-cam-off';
    camOff.title = 'Camera off';
    tile.card.replaceChildren(avatar, name, camOff);
  };

  // A seat's kill count on its tile; a new kill pops it.
  const showCount = (tile, count) => {
    tile.kills.hidden = count === null;
    if (count === tile.count) return;
    if (count !== null && tile.count !== null && count > tile.count) tile.kills.classList.add('bump');
    tile.count = count;
    tile.kills.textContent = count === null ? '' : String(count);
  };

  const faceOf = (seat) => {
    const who = seats[seat];
    return who?.pid ? window.KNVoice?.face?.(who.pid) || null : null;
  };

  const renderTiles = () => {
    const pic = playing && !hidden ? pictureRect() : null;
    const cards = videoChat();
    loadSaved();
    for (let seat = 0; seat < SEATS; seat++) {
      const who = seats[seat];
      const face = pic ? faceOf(seat) : null;
      // No camera: a bot, or someone else with theirs off, still gets a tile.
      const card = pic && !face && cards && who && (who.bot || !who.self) ? who : null;
      const count = pic && who && Number.isInteger(scores?.[seat]) ? scores[seat] : null;
      // No tile but a count to show: just the seat and its count.
      const chip = !face && !card && count !== null;
      let tile = tiles.get(seat);
      if (!face && !card && !chip) {
        if (tile) {
          setStream(tile.video, tile, null);
          tile.el.hidden = true;
        }
        continue;
      }
      tile ||= makeTile(seat);
      setStream(tile.video, tile, face?.stream || null);
      if (card) fillCard(tile, card, true);
      tile.el.hidden = false;
      tile.el.classList.toggle('card', !!card);
      tile.el.classList.toggle('chip', chip);
      showCount(tile, count);
      tile.el.classList.toggle('self', !!face?.self);
      tile.el.classList.toggle('talking', !!(who.pid && window.KNVoice?.talking?.(who.pid)));
      const name = who.bot ? `CouchBot, ${who.bot}` : who.name || `Player ${seat + 1}`;
      const tally = count === null ? '' : `, ${count} ${count === 1 ? 'kill' : 'kills'}`;
      tile.el.title = `P${seat + 1} ${name}${tally}. Drag to move, double-click to put back.`;
      if (drag?.seat === seat) continue; // the pointer owns it
      let w = tileWidth(pic);
      let h = Math.round((w * 3) / 4);
      if (chip) {
        // As wide as its count: measured, then placed like a tile.
        Object.assign(tile.el.style, { width: '', height: '' });
        w = tile.el.offsetWidth;
        h = tile.el.offsetHeight;
      }
      const at = placeOf(seat, pic, w, h);
      const { left, top } = clampToView(at.left, at.top, w, h);
      if (chip) tile.el.style.transform = `translate(${left}px, ${top}px)`;
      else
        Object.assign(tile.el.style, {
          width: `${w}px`,
          height: `${h}px`,
          transform: `translate(${left}px, ${top}px)`,
        });
      tile.el.classList.toggle('over', overlaps(pic, left, top, w, h)); // see-through only over the game
    }
  };

  // ── Drag and resize ────────────────────────────────────────────────────

  const beginDrag = (e, seat, kind) => {
    if (e.button !== 0) return;
    const tile = tiles.get(seat);
    const pic = pictureRect();
    if (!tile || !pic) return;
    e.preventDefault();
    const r = tile.el.getBoundingClientRect();
    drag = { seat, kind, pic, startX: e.clientX, startY: e.clientY, left: r.left, top: r.top, w: r.width, h: r.height };
    tile.el.classList.add('dragging');
    tile.el.setPointerCapture(e.pointerId);
    const move = (ev) => onDrag(ev);
    const end = () => {
      tile.el.removeEventListener('pointermove', move);
      tile.el.removeEventListener('pointerup', end);
      tile.el.removeEventListener('pointercancel', end);
      endDrag();
    };
    tile.el.addEventListener('pointermove', move);
    tile.el.addEventListener('pointerup', end);
    tile.el.addEventListener('pointercancel', end);
  };

  const snap = (value, edges) => {
    for (const edge of edges) if (Math.abs(value - edge) <= SNAP_PX) return edge;
    return value;
  };

  const onDrag = (e) => {
    if (!drag) return;
    const tile = tiles.get(drag.seat);
    if (!tile) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const { pic } = drag;
    if (drag.kind === 'resize') {
      if (tile.el.classList.contains('chip')) return; // a chip is as big as its count
      const w = Math.round(Math.min(MAX_W, Math.max(MIN_W, drag.w + Math.max(dx, (dy * 4) / 3))));
      drag.newW = w;
      Object.assign(tile.el.style, { width: `${w}px`, height: `${Math.round((w * 3) / 4)}px` });
      return;
    }
    const mx = pic.w * M;
    const my = pic.h * M;
    let left = drag.left + dx;
    let top = drag.top + dy;
    left = snap(left, [pic.x + mx, pic.x + pic.w - mx - drag.w, pic.x - GAP - drag.w, pic.x + pic.w + GAP]);
    top = snap(top, [pic.y + my, pic.y + pic.h - my - drag.h, pic.y + pic.h / 2 - my - drag.h, pic.y + pic.h / 2 + my]);
    ({ left, top } = clampToView(left, top, drag.w, drag.h));
    drag.left2 = left;
    drag.top2 = top;
    tile.el.style.transform = `translate(${left}px, ${top}px)`;
    tile.el.classList.toggle('over', overlaps(pic, left, top, drag.w, drag.h));
  };

  const endDrag = () => {
    if (!drag) return;
    const { seat, kind, pic } = drag;
    tiles.get(seat)?.el.classList.remove('dragging');
    loadSaved();
    if (kind === 'resize' && drag.newW) {
      saved.scale = Math.round((drag.newW / baseWidth(pic)) * 100) / 100;
      persist();
    } else if (kind === 'move' && drag.left2 !== undefined) {
      saved.pos[seat] = {
        x: Math.round(((drag.left2 - pic.x) / pic.w) * 1000) / 1000,
        y: Math.round(((drag.top2 - pic.y) / pic.h) * 1000) / 1000,
      };
      persist();
    }
    drag = null;
    render();
  };

  // ── Lobby ──────────────────────────────────────────────────────────────

  // A tiny live face at the start of each occupied slot.
  const lobbyHolders = new Map(); // seat -> { video, stream }
  const renderLobby = () => {
    for (let seat = 0; seat < SEATS; seat++) {
      const slot = document.querySelector(`.player-slot[data-slot="${seat}"]`);
      if (!slot) continue;
      let holder = lobbyHolders.get(seat);
      if (!holder || !slot.contains(holder.video)) {
        const video = document.createElement('video');
        video.className = 'face-mini';
        video.muted = true;
        video.autoplay = true;
        video.playsInline = true;
        video.disablePictureInPicture = true;
        video.setAttribute('aria-hidden', 'true');
        video.hidden = true;
        slot.querySelector('.slot-num')?.after(video);
        holder = { video, stream: null };
        lobbyHolders.set(seat, holder);
      }
      // Only while the lobby shows: the in-game tiles take over from there.
      const face = playing ? null : faceOf(seat);
      setStream(holder.video, holder, face?.stream || null);
      holder.video.hidden = !face;
      holder.video.classList.toggle('self', !!face?.self);
      holder.video.classList.toggle('talking', !!(face && window.KNVoice?.talking?.(seats[seat].pid)));
    }
  };

  // ── Loading screen ─────────────────────────────────────────────────────

  const FLIGHT_MS = 520;
  let row = null; // #game-loading-faces: a fixed place per seat, in seat order
  const rowFaces = []; // seat -> { el, video, card, stream, cardKey }

  const makeRow = () => {
    const who = $('game-loading-who');
    if (!who) return null;
    row = document.createElement('div');
    row.id = 'game-loading-faces';
    row.hidden = true;
    for (let seat = 0; seat < SEATS; seat++) {
      const el = document.createElement('div');
      el.className = 'load-face';
      el.dataset.seat = String(seat);
      el.hidden = true;
      const video = document.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.disablePictureInPicture = true;
      const card = document.createElement('div');
      card.className = 'face-card';
      el.append(video, card);
      row.append(el);
      rowFaces.push({ el, video, card, stream: null, cardKey: '' });
    }
    who.append(row); // after the room's sign
    return row;
  };

  const renderLoading = () => {
    const show = playing && loading && seats.filter(Boolean).length > 1;
    if (!row && !(show && makeRow())) return;
    const cards = videoChat();
    let count = 0;
    for (let seat = 0; seat < SEATS; seat++) {
      const holder = rowFaces[seat];
      const who = show ? seats[seat] : null;
      const face = who ? faceOf(seat) : null;
      const card = !face && cards ? who : null;
      setStream(holder.video, holder, face?.stream || null);
      if (card) fillCard(holder, card);
      holder.el.hidden = !face && !card;
      holder.el.classList.toggle('card', !!card);
      holder.el.classList.toggle('self', !!face?.self);
      holder.el.classList.toggle('talking', !!(who?.pid && window.KNVoice?.talking?.(who.pid)));
      holder.el.title = who?.name || '';
      if (!holder.el.hidden) count++;
    }
    row.hidden = !count;
  };

  // The game is up: every face in the row with a tile in the game flies there
  // from the row, over the fading loading screen.
  const flyToTiles = () => {
    if (!row || row.hidden || !layer || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const flights = [];
    for (const [seat, tile] of tiles) {
      const from = rowFaces[seat].el;
      if (from.hidden || tile.el.hidden || tile.el.classList.contains('chip') || !tile.el.animate) continue;
      const a = from.getBoundingClientRect();
      const b = tile.el.getBoundingClientRect();
      if (!a.width || !b.width) continue;
      flights.push({ from, tile, a, b });
    }
    if (!flights.length) return;
    layer.classList.add('arriving');
    const done = flights.map(({ from, tile, a, b }) => {
      from.classList.add('gone');
      return tile.el
        .animate(
          [
            { transform: `translate(${a.left}px, ${a.top}px) scale(${a.width / b.width})`, opacity: 1 },
            { transform: `translate(${b.left}px, ${b.top}px) scale(1)`, opacity: getComputedStyle(tile.el).opacity },
          ],
          { duration: FLIGHT_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        )
        .finished.catch(() => {});
    });
    Promise.all(done).then(() => {
      layer.classList.remove('arriving');
      for (const { from } of flights) from.classList.remove('gone');
    });
  };

  // ── Menu ───────────────────────────────────────────────────────────────

  // Faces come with video chat: a free room has neither (lc-plan.js).
  const videoChat = () => window.LCPlan?.has?.('video_chat') ?? true;

  const renderMenu = () => {
    const toggle = $('toolbar-faces');
    if (toggle) {
      toggle.setAttribute('aria-checked', String(!hidden));
      toggle.hidden = !videoChat();
    }
    const reset = $('toolbar-faces-reset');
    if (reset) {
      reset.disabled = !saved || (!Object.keys(saved.pos).length && saved.scale === 1);
      reset.hidden = !videoChat();
    }
  };

  const wireMenu = () => {
    window.LCPlan?.on?.((ev) => ev.type === 'plan' && render());
    // A switch: the menu stays open so the switch is seen to flip.
    $('toolbar-faces')?.addEventListener('click', () => {
      hidden = !hidden;
      local.set(HIDDEN_KEY, hidden ? '1' : '0');
      render();
    });
    $('toolbar-faces-reset')?.addEventListener('click', () => {
      window.KNCloseMoreDropdown?.();
      loadSaved();
      saved = { pos: {}, scale: 1 };
      persist();
      render();
    });
  };

  // ── Render ─────────────────────────────────────────────────────────────

  let frame = 0;
  function render() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      try {
        renderTiles();
        renderLobby();
        renderLoading();
        renderMenu();
      } catch (e) {
        console.log('[faces] render error:', e?.message);
      }
    });
  }

  const watchGame = () => {
    const overlay = $('overlay');
    const update = () => {
      const now = !!overlay && overlay.classList.contains('hidden');
      if (now !== playing) {
        playing = now;
        render();
      }
    };
    if (overlay) new MutationObserver(update).observe(overlay, { attributes: true, attributeFilter: ['class'] });
    update();
    const screen = $('game-loading');
    let leaving = false;
    const updateLoading = () => {
      const now = !screen.classList.contains('hidden');
      const fading = now && screen.classList.contains('fade-out');
      if (fading && !leaving) flyToTiles();
      leaving = fading;
      if (now === loading) return;
      loading = now;
      render();
    };
    if (screen) {
      new MutationObserver(updateLoading).observe(screen, { attributes: true, attributeFilter: ['class'] });
      updateLoading();
    }
    for (const id of ['game', 'stream-overlay']) {
      const el = $(id);
      if (el && window.ResizeObserver) new ResizeObserver(render).observe(el);
    }
    addEventListener('resize', render);
  };

  const init = () => {
    watchGame();
    wireMenu();
    window.KNVoice?.onFaces?.(render);
    render();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // play.js calls these from its render paths: a faces bug must not take
  // those down with it.
  const guarded =
    (fn) =>
    (...args) => {
      try {
        return fn(...args);
      } catch (e) {
        console.log('[faces] error:', e?.message);
        return undefined;
      }
    };

  window.KNFaces = {
    setSeats: guarded((list) => {
      seats = Array.from({ length: SEATS }, (_, i) => {
        const who = list?.[i];
        if (who?.bot) return { pid: null, name: `CouchBot · ${who.bot}`, bot: String(who.bot) };
        if (!who?.pid) return null;
        return { pid: who.pid, name: who.name || '', photo: who.photo || '', self: !!who.self };
      });
      render();
    }),
    // Kills by seat while a game reports them (room bots); null when it stops.
    setScores: guarded((list) => {
      const next = Array.isArray(list)
        ? Array.from({ length: SEATS }, (_, i) => (Number.isInteger(list[i]) && list[i] >= 0 ? list[i] : null))
        : null;
      if (JSON.stringify(next) === JSON.stringify(scores)) return;
      scores = next;
      render();
    }),
    setGame: guarded(({ key = '', name = '' } = {}) => {
      if (key === game.key && name === game.name) return;
      game = { key: String(key || ''), name: String(name || '') };
      render();
    }),
    // For clips.js: who sits where, and how the game splits the screen.
    layout: () => ({ split: splitName(), seats: seats.map((s) => (s ? { ...s } : null)) }),
    // For tests and the console.
    debug: () => ({
      playing,
      loading,
      hidden,
      game,
      split: splitName(),
      seats,
      scores,
      saved,
      tiles: [...tiles].map(([seat, t]) => ({
        seat,
        shown: !t.el.hidden,
        rect: t.el.getBoundingClientRect().toJSON(),
      })),
    }),
  };
})();
