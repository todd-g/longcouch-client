// A night on your phone, /s/<token>: GET /api/s/{token}, then the night's
// snaps and clips in one row, in the order they happened (each clip a 9:16
// tile that plays in place, with Share and a save action: clip-kit.js), and
// its results (beta) under them. Each part only when the night has it.
(() => {
  const C = window.LCClips;
  const $ = (id) => document.getElementById(id);
  const VIEWS = ['loading', 'clips', 'gone', 'error'];
  const show = (view) => {
    for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  };

  const token = decodeURIComponent(location.pathname.replace(/^\/s\/?/, '').split('/')[0] || '');

  let data = null;

  const load = async () => {
    const res = await fetch(`/api/s/${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  // Video URLs last an hour; a page left open longer asks again.
  const fresh = (id) => async () => {
    const again = await load();
    if (again) data = again;
    return again?.clips?.find((c) => c.id === id) || null;
  };

  // ── Render ──────────────────────────────────────────────────────────────

  const render = () => {
    const s = data.session || {};
    const clips = Array.isArray(data.clips) ? data.clips : [];
    const races = Array.isArray(data.results) ? data.results : [];
    const n = clips.length;
    const room = s.room_name || '';
    const headline = s.game_name || room || 'Your session';

    $('day').textContent = C.dayLabel(s);
    $('title').textContent = '';
    $('title').append(headline);
    if (room && s.game_name) {
      const sub = document.createElement('span');
      sub.className = 'sub';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.textContent = '· ';
      sub.append(dot, room);
      $('title').append(' ', sub);
    }
    $('meta').textContent = [C.playersLabel(s.players), C.lengthLabel(s.length_min)].filter(Boolean).join(' · ');
    document.title = `${headline} · ${C.dayLabel(s)} · Long Couch`;

    const clipTile = (i) => {
      const clip = clips[i];
      const fig = C.tile(clip, {
        caption: C.timeLabel(clip.recorded_at),
        fresh: fresh(clip.id),
        onPlay: () => C.warm(clip, fresh(clip.id)),
      });
      fig.id = `clip-${i + 1}`;
      fig.append(C.actions(clip, { fresh: fresh(clip.id), n: n > 1 ? i + 1 : 0 }));
      return fig;
    };

    // The night's snaps and clips in one row, then its races, each linking
    // the clips saved during it. Without the results bundle, just the clips.
    const R = window.KNResults;
    const drawn = R
      ? R.renderNight($('results-list'), races, {
          moments: $('clips'),
          clips,
          clipTile,
          clipHref: (i) => `#clip-${i + 1}`,
          view: R.snapViewer?.open,
        })
      : null;
    if (!drawn) $('clips').replaceChildren(...clips.map((_, i) => clipTile(i)));
    const has = { clips: n, snaps: drawn?.snaps.length ?? 0, results: drawn?.results ?? 0 };
    const parts = R?.nightSections(has) ?? { moments: n > 0, results: false, nothing: n === 0 };
    $('moments').hidden = !parts.moments;
    $('moments-count').textContent = R ? R.momentsLabel(has) : C.plural(n, 'clip');
    $('nothing').hidden = !parts.nothing;
    $('results').hidden = !parts.results;
    $('results-count').textContent = parts.results ? R.resultsLabel(drawn.games) : '';
    show('clips');
  };

  const start = async () => {
    show('loading');
    try {
      data = token ? await load() : null;
    } catch {
      show('error');
      return;
    }
    if (!data) {
      document.title = 'Link expired · Long Couch';
      show('gone');
      return;
    }
    render();
  };

  $('retry').addEventListener('click', start);
  start();
})();
