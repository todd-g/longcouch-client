# Long Couch client source

This is the source of everything [longcouch.com](https://longcouch.com) sends to your browser: the room and play pages, the netplay engine, the patched N64 emulator core and the scripts that build them. It's published to meet the GNU General Public License, version 3, which covers this code. See [LICENSE](LICENSE).

The server side (accounts, rooms, payments and admin) runs on our servers and never reaches a browser, so it isn't included.

## Built on kaillera-next

Long Couch is built on [kaillera-next](https://github.com/kwilson21/kaillera-next) by Kazon Wilson. kaillera-next provides the browser netplay, the GGPO-style rollback engine (`build/kn_rollback/`) and the deterministic emulator patches. Long Couch adds the room, video chat, clips, results and CouchBots around them.

## What's here

| Path | What it is |
|---|---|
| `build/` | How the patched mupen64plus-next WebAssembly core is built: `build.sh`, the `Dockerfile`, every patch in `build/patches/`, the C rollback engine in `build/kn_rollback/`, and Berkeley SoftFloat 3e in `build/softfloat/`. The script pins the exact upstream commits it builds from. |
| `web/static/` | The browser app as served: netplay (`netplay-rollback.js`, `netplay-streaming.js`), the room (`play.js`, `lc-room.js`), EmulatorJS 4.2.3 with our changes (`ejs/`), and the built bundles in `dist/`. |
| `web/src/` | TypeScript sources of the `web/static/dist/` bundles, including the results readers and CouchBots. |
| `web/*.html`, `front/` | The pages. |
| `scripts/`, `tools/couch/` | `npm run build` (`scripts/build-web.mjs`) and its data inputs. |
| `next-app/client/`, `next-app/scripts/prepare-*.mjs` | The browser-side connection code bundled into `/static/convex-classic.js`, and the scripts that minify and lay out the pages for deployment. |

Some media (gameplay footage and a photo used on the home page) are left out. They aren't code.

## Building

- **Web bundles:** run `npm install` and `npm run build`. Building needs Node 22.
- **Emulator core:** run `build/build.sh`. It uses Docker and the Emscripten version pinned in `build/Dockerfile`.

## No games here

This repository contains no game files, and Long Couch never provides them. Players load their own copies. Long Couch is not affiliated with, endorsed by or sponsored by Nintendo. Game names belong to their owners.

## Licences

The project as a whole is GPL-3.0. Third-party components keep their own licences, listed in [NOTICES.md](NOTICES.md).
