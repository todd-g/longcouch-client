# Vendored Assets

Single source of truth for every third-party file checked into this repo.
Update this file whenever you re-import, replace, or remove a vendored asset.

Last updated: 2026-11-14

---

## Frontend (`web/static/`)

### `socket.io.min.js`
- **Version:** 4.8.4
- **Source:** https://registry.npmjs.org/socket.io-client — `dist/socket.io.min.js` from the official npm tarball
- **Used by:** all pages — Socket.IO client
- **Pairs with:** server `python-socketio 5.17.x` (compatible with v4 protocol; EIO4, unchanged from 5.16.x)

### `vendor/fflate.min.js`
- **Version:** 0.8.3
- **Source:** https://registry.npmjs.org/fflate — `umd/index.js` from the official npm tarball (the same file published as `unpkg`/`jsdelivr` for this package; fflate does not ship a separately-named minified bundle)
- **Used by:** `play.js` (`fflate.unzipSync` for ROM `.zip` extraction) — verified `unzipSync`/`zipSync`/`strFromU8` round-trip after replacement
- **First imported:** commit `74ecaba`; replaced unknown-version banner-stripped copy with this tagged release on 2026-10-05

### `vendor/mp4-muxer.min.js`
- **Version:** 5.2.2 (MIT, Vanilagy)
- **Source:** https://registry.npmjs.org/mp4-muxer — `build/mp4-muxer.js` (the UMD build, global `Mp4Muxer`) from the official npm tarball (sha256 of the tarball `5f6c7bae9ad005b32f7fab99268326fe767d7da23e0bb03798c9139861317162`), minified with the repo's esbuild (`esbuild build/mp4-muxer.js --minify --legal-comments=none`); the package ships no minified bundle
- **Used by:** `clips-worker.js` (`importScripts`) — muxes the clip buffer's H.264 + AAC/Opus chunks into an MP4 (`Muxer`, `ArrayBufferTarget`, `addVideoChunkRaw`/`addAudioChunkRaw`, `fastStart: 'in-memory'`)
- **First imported:** 2026-11-14 (clips)

### `vendor/qrcode.min.js`
- **Version:** 2.0.4 (MIT, Kazuhiko Arase)
- **Source:** https://registry.npmjs.org/qrcode-generator — `dist/qrcode.js` (global `qrcode`) from the official npm tarball (sha256 of the tarball `02e2e18a99a90b02dad940851f59b7c3c5fd1ab79cbdece8595cb06328878159`), minified with esbuild 0.28.2 (`esbuild dist/qrcode.js --minify --legal-comments=none`), with a one-line copyright/MIT header put back on top
- **Used by:** `clips.js` (the in-room Clips tray) and `sessions.js` (/sessions/<id>) — `qrcode(0, 'M')`, `addData`, `make`, `getModuleCount`, `isDark`; each page draws the modules as its own SVG. Loaded from `'self'` (no CDN)
- **First imported:** 2026-11-14 (clips v2)

### `ejs/emulator.min.js` + `ejs/emulator.min.css`
- **Version:** 4.2.3 (also recorded in `ejs/version.json`)
- **Source:** kaillera-next fork of https://github.com/EmulatorJS/EmulatorJS
- **Local save-state fix:** `GameManager.getState()` copies the serialized bytes and frees the native allocation by address. The staging port uses the existing Mupen64Plus WASM and core archive.
- **Notes:** patched core redirector logic lives in `core-redirector.js`; the EJS bundle
  itself is upstream + minor patches.

### `ejs/cores/mupen64plus_next_libretro.{js,wasm}` + `mupen64plus_next-wasm.data`
- **Version:** built locally by `build/build.sh` — see "Build sources" below for pinned SHAs
- **Patches applied:** see Stage 2 in `build/build.sh` (deterministic timing, SoftFloat FPU,
  rollback exports, RSP audio skip, sync v3, hidden-state fingerprint)
- **`ejs/build.json`:** records `{minimumEJSVersion, version}` for the packaged core data file

### `ejs/compression/{extract7z.js, extractzip.js, libunrar.{js,wasm}}`
- **Version:** ships with EJS 4.2.3 — covered by the EJS entry above

### `ejs/localization/*.json`
- **Version:** ships with EJS 4.2.3 — covered by the EJS entry above

---

## Build sources (`build/src/`, cloned at build time)

These are not checked into the repo, but `build/build.sh` clones them on first build.
SHAs below are the versions the current shipped WASM core was built against —
keep these pinned so future builds are reproducible.

### `mupen64plus-libretro-nx`
- **Repo:** https://github.com/EmulatorJS/mupen64plus-libretro-nx
- **Branch:** `develop`
- **Pinned SHA:** `4a3925d2861f17719586dffb178c1dd5339d3a68`
- **HEAD message:** `Merge branch 'libretro:develop' into develop`

### `RetroArch`
- **Repo:** https://github.com/EmulatorJS/RetroArch
- **Branch:** `next`
- **Pinned SHA:** `ed3265745eccec99b48f99e2a2ffc8a6a93823bb`
- **HEAD message:** `Add ability to get pointer to emulated ram`

To bump: update the SHA in `build/build.sh`, rebuild, and update both this file and
the new SHA here in one commit.

---

## Out-of-scope (not used on `main`)

### `web/webgpu-pivot-test/vendor/naga/`
- Smash64r experimental sandbox (WebGPU shader conversion). Not loaded by any page on
  the main netplay path. Tracked on the `smash64r` branch — record version there if
  it gets promoted to production.

### `build/recomp/vendor/`
- Smash64r recompilation work-in-progress (gliden64, smash64r, etc.). Not part of the
  shipping browser app; lives on the `smash64r` branch.
