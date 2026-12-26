#!/bin/bash
# Builds 7-Zip for the browser from the official source, which isn't changed. Runs in the
# container of Emscripten, see .github/workflows/seven-zip.yml. Gives 7zz.js and 7zz.wasm.
set -euo pipefail

VERSION=26.06
SHA256=a4e374c8f864f51df48c2cfd0e1413ec3b2ea030deae852d6a655402ebb61ac4

here=$(cd "$(dirname "$0")" && pwd)
output=${1:-$here}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

name=7z${VERSION/./}-src.tar.xz
curl -fsSL -o "$work/$name" "https://github.com/ip7z/7zip/releases/download/$VERSION/$name"
echo "$SHA256  $work/$name" | sha256sum --check --quiet
tar -xJf "$work/$name" -C "$work"

cd "$work/CPP/7zip/Bundles/Alone2"
compiler="-I$here/browser"
linker=(
  -O2
  -sENVIRONMENT=web,worker,node
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=SevenZip
  -sINVOKE_RUN=0
  -sALLOW_MEMORY_GROWTH=1
  -sEXPORTED_RUNTIME_METHODS=FS,callMain
)
make -j"$(nproc)" -f makefile.gcc PROG=7zz.js ST_MODE=1 CC="emcc $compiler" CXX="em++ $compiler" \
  CFLAGS_WARN_WALL= LFLAGS_STRIP= LDFLAGS="${linker[*]}"
cp _o/7zz.js _o/7zz.wasm "$output"
