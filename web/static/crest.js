/* crest.js — a Clubhouse room's crest as an SVG string: a shield in the
   room's two colors, its initials, and "EST. '04" from the year the friends
   go back to (no year, no EST.).

   Plain script, no dependencies. In a page it defines window.N65Crest; under
   Node (tests, build scripts) it's module.exports. Used by the room's door
   (front/gate/crest.js is a byte-for-byte copy, checked by the tests), home,
   the owner page (/rooms) and anything else that shows a room's look, such
   as clips.

     N65Crest.svg({ name: 'The DKR Crew', year: 2004, colors: ['#e5484d', '#3b82f6'] })
     N65Crest.initials('The DKR Crew')  // 'DKR'
     N65Crest.letters(' dk r ')         // 'DKR' (what a picked value keeps)
     N65Crest.shortYear(2004)           // "'04"
     N65Crest.ink('#f5c518')            // text color that reads on it: '#0e1218'

   Options for svg(): name, year, colors [main, trim], initials (the room's
   own crest letters, picked by its owner: up to three of A-Z and 0-9; empty
   falls back to the ones from the name), size (CSS px width; default 120). The same inputs
   always give the same SVG apart from its clip-path id. Text uses Barlow
   Condensed when the page has it (both N65 pages do) and a narrow system
   face otherwise; inside an <img> only the fallback applies. */
((root) => {
  const DEFAULT_COLORS = ['#e5484d', '#f5c518'];
  const HEX = /^#[0-9a-f]{6}$/i;
  const SKIP = new Set(['the', 'a', 'an', 'of', 'and', '&']);
  const FONT = "'Barlow Condensed','Arial Narrow','Roboto Condensed',sans-serif";
  const SHIELD = 'M10 8H110V70C110 104 86 124 60 134C34 124 10 104 10 70Z';
  let uid = 0;

  const escapeXml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // Up to three letters: a word that's already initials ("The DKR Crew":
  // DKR), else the first letter of each word, skipping "The", "of"...; a
  // one-word name gives its first two letters.
  const initials = (name) => {
    const words = String(name || '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .split(/[^A-Za-z0-9&]+/)
      .filter(Boolean);
    const kept = words.filter((w) => !SKIP.has(w.toLowerCase()));
    const use = kept.length ? kept : words;
    if (!use.length) return 'N';
    const acronym = use.find((w) => /^[A-Z0-9]{2,3}$/.test(w));
    if (acronym) return acronym;
    if (use.length === 1) return use[0].replace(/&/g, '').slice(0, 2).toUpperCase() || 'N';
    return use
      .slice(0, 3)
      .map((w) => w.charAt(0))
      .join('')
      .toUpperCase();
  };

  // A room's picked letters as the crest shows them: A-Z and 0-9, up to three.
  const letters = (value) =>
    String(value || '')
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 3)
      .toUpperCase();

  const shortYear = (year) => {
    const n = Number.parseInt(year, 10);
    return Number.isFinite(n) ? `'${String(((n % 100) + 100) % 100).padStart(2, '0')}` : '';
  };

  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  // White ink where it reads as large text (3:1, WCAG AA), else near-black.
  const ink = (hex) => (!HEX.test(hex || '') || 1.05 / (luminance(hex) + 0.05) >= 3 ? '#ffffff' : '#0e1218');

  const svg = (opts = {}) => {
    const colors = Array.isArray(opts.colors) ? opts.colors : [];
    const main = HEX.test(colors[0] || '') ? colors[0].toLowerCase() : DEFAULT_COLORS[0];
    const trim = HEX.test(colors[1] || '') ? colors[1].toLowerCase() : DEFAULT_COLORS[1];
    const shown = escapeXml(letters(opts.initials) || initials(opts.name));
    const est = shortYear(opts.year);
    const size = opts.size || 120;
    const id = `n65crest${++uid}`;
    const label = escapeXml(`${opts.name ? `${opts.name} ` : ''}crest`);
    const big = shown.length >= 3 ? 46 : shown.length === 2 ? 54 : 62;
    // The lower field sits under a notched line, like a pennant's.
    const notch = 'M0 88H48L60 98L72 88H120';
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 140" width="${size}" height="${Math.round((size * 140) / 120)}" role="img" aria-label="${label}">`,
      `<defs><clipPath id="${id}"><path d="${SHIELD}"/></clipPath></defs>`,
      `<g clip-path="url(#${id})">`,
      `<rect width="120" height="140" fill="${main}"/>`,
      `<path d="${notch}V140H0Z" fill="${trim}"/>`,
      `<path d="${notch}" fill="none" stroke="#0e1218" stroke-opacity=".35" stroke-width="2"/>`,
      '</g>',
      `<path d="${SHIELD}" fill="none" stroke="${trim}" stroke-width="6" stroke-linejoin="round"/>`,
      `<path d="${SHIELD}" fill="none" stroke="#0e1218" stroke-opacity=".45" stroke-width="1.5" transform="translate(6 6.2) scale(.9)"/>`,
      `<text x="60" y="${52 + big * 0.36}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="${big}" letter-spacing="1" fill="${ink(main)}">${shown}</text>`,
      est
        ? `<text x="60" y="119" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="13" letter-spacing="1.6" fill="${ink(trim)}">EST. ${est}</text>`
        : '',
      '</svg>',
    ].join('');
  };

  const api = { svg, initials, letters, shortYear, ink, DEFAULT_COLORS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.N65Crest = api;
})(typeof self !== 'undefined' ? self : globalThis);
