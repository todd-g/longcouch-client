#!/bin/bash
# build/link-only.sh — relink the core from the bitcode a full build.sh left in
# build/src (stages 4-5 only: link, denan fix, 7z), in about 3 minutes instead
# of a full rebuild. For trying link flags (Asyncify lists, wasm-opt passes).
#
#   docker run --rm -v $(pwd)/build:/build <builder image> \
#     bash /build/link-only.sh <name> [link flags...]
#
# Output: build/variants/<name>/ (.data archive, .js, .wasm, core.json ...).
# With no flags it links the fully instrumented core (build.sh with
# KN_ASYNCIFY_NARROW=0). Flags become KN_EXTRA_LDFLAGS; build.sh's default is
#   -sASYNCIFY_IGNORE_INDIRECT=1 -sASYNCIFY_ADD=@/build/asyncify-add.json
# plus `-sASSERTIONS=1 --profiling-funcs` to check that list with named frames.
set -euo pipefail
V="$1"; shift
EXTRA="$*"
LINK_PY="/opt/emsdk/upstream/emscripten/tools/link.py"
grep -q "'--denan'" "$LINK_PY" || sed -i "s|passes += \['--asyncify'\]|passes += ['--denan']\n    passes += ['--asyncify']|" "$LINK_PY"
cd /build/src/RetroArch
grep -q 'KN_EXTRA_LDFLAGS' Makefile.emulatorjs ||
    sed -i 's|^include Makefile.common$|include Makefile.common\nLDFLAGS += $(KN_EXTRA_LDFLAGS)|' Makefile.emulatorjs
rm -f mupen64plus_next_libretro.js mupen64plus_next_libretro.wasm
SF=""; [ -f libsoftfloat.a ] && SF=libsoftfloat.a
emmake make -f Makefile.emulatorjs HAVE_OPENGLES3=1 ASYNC=1 HAVE_7ZIP=1 HAVE_CHD=1 \
    STACK_SIZE=134217728 INITIAL_HEAP=536870912 TARGET=mupen64plus_next_libretro.js LTO=1 \
    additional_libs="$SF" KN_EXTRA_LDFLAGS="$EXTRA" -j"${KN_BUILD_JOBS:-4}"
python3 /build/fix-denan.py mupen64plus_next_libretro.wasm
O=/build/variants/$V; rm -rf "$O"; mkdir -p "$O"; cd "$O"
cp /build/src/RetroArch/mupen64plus_next_libretro.js /build/src/RetroArch/mupen64plus_next_libretro.wasm .
echo '{"name":"mupen64plus_next","extensions":["n64","v64","z64","bin","u1","ndd","gb"],"options":{"defaultWebGL2":true},"save":"srm","license":"LICENSE","repo":"https://github.com/EmulatorJS/mupen64plus-libretro-nx"}' > core.json
echo '{"minimumEJSVersion":"4.2.2","version":"2.0.2"}' > build.json
echo "GPL-3.0" > license.txt
7z a -t7z mupen64plus_next-wasm.data mupen64plus_next_libretro.js mupen64plus_next_libretro.wasm core.json build.json license.txt > /dev/null
ls -la; sha256sum mupen64plus_next_libretro.wasm
