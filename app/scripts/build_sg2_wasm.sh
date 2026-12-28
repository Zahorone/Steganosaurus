#!/bin/bash
# Krok Org SG2b: preklad wasm/sg2core.c (kód a ceny formátu SG2) do build/sg2.wasm.
# Nástroje ako pri Argon2 (build_argon2_wasm.sh): Apple clang (cieľ wasm32), wasm-ld (Homebrew lld). Bez libc a bez importov.
# wasm/sg2core.c je kópia vzoru ../SteganosaurusSwift/docs/sg2/vzor/sg2core.c bez úprav; iný obsah = STOP.
# OUT=<cesta> zapíše inam (test opakovateľnosti). Zmena sg2.wasm mení stránku: potom build_app_page.sh.
set -euo pipefail
WEB="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$WEB/wasm/sg2core.c"
SRC_SHA=e57c34fbab44d5f2ff6b81fdf9e4d8f518f4061057afa4cfde00ae59cbcda857
OUT="${OUT:-$WEB/build/sg2.wasm}"
[ "$(shasum -a 256 "$SRC" | cut -d' ' -f1)" = "$SRC_SHA" ] || { echo "STOP: wasm/sg2core.c nesúhlasí s SHA-256 vzoru" >&2; exit 1; }
command -v wasm-ld >/dev/null || { echo "STOP: chýba wasm-ld (brew install lld)" >&2; exit 1; }
mkdir -p "$(dirname "$OUT")"
# Najviac 64 MiB: úsek má do 1 048 576 bodov (asi 21 MiB), ceny sa počítajú po dlaždiciach.
cd "$WEB"
clang --target=wasm32-unknown-unknown -O3 -ffreestanding -Wall -Wno-logical-op-parentheses -Wno-misleading-indentation \
  -nostdlib -Wl,--no-entry -Wl,--max-memory=67108864 -Wl,--strip-all wasm/sg2core.c -o "$OUT"
echo "OK: $OUT ($(stat -f %z "$OUT") B)"
shasum -a 256 "$OUT"
