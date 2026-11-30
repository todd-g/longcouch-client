/*
 * The still controller drawing (tools/controller/gen.mjs, MODE=guide), shared
 * by the keyboard guide, the controls check and the controller guide.
 *
 * The drawing builds its shell from clip paths, masks and gradients it finds
 * by id. A room can hold several copies at once (the lobby's check, the keys
 * helper, the guides dialog), and url(#id) finds the first element in the
 * document with that id. When that first copy is hidden (display: none), its
 * clip paths and gradients don't render, so every later copy draws its shell
 * unclipped and unshaded: a pale slab spilling over the top. Each copy gets
 * ids of its own.
 */

const SVG_URL = '/static/controller-guide.svg';
let svgText: Promise<string> | null = null;
// The keys and pads bundles each carry this module, so a counter alone could
// repeat across them; the random tag keeps their copies apart.
const tag = Math.random().toString(36).slice(2, 6);
let copies = 0;

/** The drawing's markup, fetched once per page. */
export const loadControllerSvg = (): Promise<string> =>
  (svgText ??= fetch(SVG_URL).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`controller ${r.status}`)))));

/** Puts a copy of the drawing in `host` with ids no other copy uses, sized by CSS. */
export function mountControllerSvg(host: HTMLElement, text: string): SVGSVGElement | null {
  const prefix = `kc${tag}${++copies}-`;
  host.innerHTML = text.replace(/\b(id="|href="#|url\(#)/g, `$1${prefix}`);
  const svg = host.querySelector('svg');
  svg?.removeAttribute('width');
  svg?.removeAttribute('height');
  return svg;
}
