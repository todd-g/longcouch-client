#!/usr/bin/env python3
"""Record every distinct stack that starts an Asyncify suspend, for checking asyncify-add.json.

    python3 build/asyncify-stack-recorder.py <core>/mupen64plus_next_libretro.js

Patches a core's JS glue in place (a test copy, never a shipped core) so that each
emscripten_sleep and emscripten_fiber_swap that begins an unwind counts its wasm stack in
globalThis.__knStk (a Map: stack -> count). Link the core with --profiling-funcs so the frames
have names, rebuild the .data archive from the patched .js, play it (boot, race, solo, load a
state, reset), then save [...globalThis.__knStk] from each page as JSON and run
asyncify-edges.js on it.

To make OpenAL's blocking write sleep on purpose (the rare path), slow the page's audio clock:
an init script that scales BaseAudioContext.prototype.currentTime by 0.5 does it.
"""
import sys

path = sys.argv[1]
src = open(path, encoding="utf-8").read()
record = (
    "(()=>{try{const g=globalThis;g.__knStk=g.__knStk||new Map();const o=Error.stackTraceLimit;"
    "Error.stackTraceLimit=500;const e=new Error();Error.stackTraceLimit=o;"
    "const k=String(e.stack).split('\\n').map(l=>l.trim()).filter(l=>/wasm|invoke_/.test(l)).join(' < ');"
    "g.__knStk.set(k,(g.__knStk.get(k)||0)+1)}catch(_){}})();"
)
sites = [
    "handleSleep(startAsync){if(ABORT)return;if(Asyncify.state===Asyncify.State.Normal){",
    "var _emscripten_fiber_swap=(oldFiber,newFiber)=>{if(ABORT)return;if(Asyncify.state===Asyncify.State.Normal){",
]
for site in sites:
    if src.count(site) != 1:
        sys.exit(f"suspend site not found exactly once (Emscripten version changed?): {site[:40]}")
    src = src.replace(site, site + record)
open(path, "w", encoding="utf-8").write(src)
print(f"patched {path}")
