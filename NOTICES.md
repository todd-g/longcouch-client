# Third-party notices

Long Couch's client is GPL-3.0 ([LICENSE](LICENSE)). It includes or is built from the components below, each under its own licence. Where a licence asks for its text or notice to travel with the code, the file named here carries it, or the upstream link does.

## Emulator and netplay

| Component | Licence | Where | Upstream |
|---|---|---|---|
| kaillera-next | GPL-3.0 | throughout `web/`, and `build/kn_rollback/` | https://github.com/kwilson21/kaillera-next |
| EmulatorJS 4.2.3 (modified) | GPL-3.0-or-later | `web/static/ejs/`, `web/static/ejs-loader.js` | https://github.com/EmulatorJS/EmulatorJS/tree/v4.2.3 |
| mupen64plus-libretro-nx, including Mupen64Plus core and RSP HLE (modified) | GPL-2.0-or-later | built by `build/build.sh` into `web/static/ejs/cores/` | https://github.com/EmulatorJS/mupen64plus-libretro-nx/tree/4a3925d2861f17719586dffb178c1dd5339d3a68 |
| GLideN64 (modified) | GPL-2.0 | part of the core above; patches in `build/patches/` | included in the tree above |
| RetroArch (modified) | GPL-3.0-or-later | linked into the core; patches in `build/patches/` | https://github.com/EmulatorJS/RetroArch/tree/ed3265745eccec99b48f99e2a2ffc8a6a93823bb |
| Berkeley SoftFloat 3e | BSD-3-Clause | `build/softfloat/` (terms in `build/softfloat/COPYING.txt`) | http://www.jhauser.us/arithmetic/SoftFloat.html |
| Emscripten 3.1.74 runtime | MIT or NCSA | generated parts of the core's `.js` and `.wasm` | https://github.com/emscripten-core/emscripten/blob/3.1.74/LICENSE |
| zlib, libpng, minizip, xxHash, libretro-common | zlib, libpng, BSD and MIT-style terms | inside the core | in the pinned trees above |

## Browser libraries

| Component | Licence | Where | Upstream |
|---|---|---|---|
| Socket.IO client 4.8.4 | MIT | `web/static/socket.io.min.js` | https://github.com/socketio/socket.io |
| fflate 0.8.3 | MIT | `web/static/vendor/fflate.min.js` | https://github.com/101arrowz/fflate |
| mp4-muxer 5.2.2 | MIT | `web/static/vendor/mp4-muxer.min.js` | https://github.com/Vanilagy/mp4-muxer |
| qrcode-generator 2.0.4 | MIT | `web/static/vendor/qrcode.min.js` | https://github.com/kazuhikoarase/qrcode-generator |
| NippleJS | MIT | inside `web/static/ejs/emulator.min.js` | https://github.com/yoannmoinet/nipplejs |
| Font Awesome Free 6.5.1 icons | CC-BY-4.0 | inside `web/static/ejs/emulator.min.js` | https://github.com/FortAwesome/Font-Awesome/blob/6.5.1/LICENSE.txt |
| libunrar.js | UnRAR licence | `web/static/ejs/compression/` | https://github.com/tnikolai2/libunrar-js |
| Effect, XState, @xstate/effect | MIT | bundled into `web/static/dist/` | https://github.com/Effect-TS/effect, https://github.com/statelyai/xstate |
| Convex browser client | Apache-2.0 | bundled into `/static/convex-classic.js` | https://github.com/get-convex/convex-js |

## Fonts

| Font | Licence | Where |
|---|---|---|
| Barlow Condensed | SIL OFL 1.1 | `web/static/fonts/` (text in `OFL-barlow.txt`) |
| IBM Plex Sans | SIL OFL 1.1 | `web/static/fonts/` (text in `OFL-ibm-plex.txt`) |
| Inter | SIL OFL 1.1 | `web/static/og/Inter-Bold.ttf` |

This list is kept by hand. If you spot a component that's missing or wrongly labelled, tell us at hello@longcouch.com.
