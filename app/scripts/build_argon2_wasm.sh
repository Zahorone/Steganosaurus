#!/bin/bash
# Krok 09: preklad CArgon2 (priamo zo ../SteganosaurusCore, bez kópií) do build/argon2.wasm.
# Nástroje: Apple clang (cieľ wasm32-wasip1), wasm-ld (Homebrew lld), wasi-libc (Homebrew wasi-libc).
set -euo pipefail
WEB="$(cd "$(dirname "$0")/.." && pwd)"
# Krok Org 08: CORE_ARGON2_DIR=<priečinok CArgon2> (napr. third_party/argon2 vo verejnom repozitári); predvolene ../SteganosaurusCore.
C="$(cd "${CORE_ARGON2_DIR:-$WEB/../SteganosaurusCore/Sources/CArgon2}" && pwd)"
SYSROOT="${WASI_SYSROOT:-/opt/homebrew/share/wasi-sysroot}"
OUT="$WEB/build/argon2.wasm"

# 1. Zdroje jadra musia sedieť so SHA256SUMS (nesúhlas = stop).
( cd "$C" && shasum -a 256 -c --quiet SHA256SUMS ) || { echo "STOP: CArgon2 nesúhlasí so SHA256SUMS" >&2; exit 1; }
echo "CArgon2 SHA256SUMS: OK"

command -v wasm-ld >/dev/null || { echo "STOP: chýba wasm-ld (brew install lld)" >&2; exit 1; }
[ -f "$SYSROOT/include/wasm32-wasip1/string.h" ] || { echo "STOP: chýba wasi-libc ($SYSROOT)" >&2; exit 1; }

mkdir -p "$WEB/build"
# 2. Preklad bez vlákien (thread.c vynechaný), pamäť: rast povolený, maximum podľa $1 (bajty).
#    libc sa linkuje explicitne (-nostdlib -lc): Apple clang nemá libclang_rt.builtins pre wasm32 a CArgon2 ho nepotrebuje.
build() {
  clang --target=wasm32-wasip1 --sysroot="$SYSROOT" -O2 -Wall \
    -DARGON2_NO_THREADS -I"$C/include" -I"$C/src" \
    -nostdlib -L"$SYSROOT/lib/wasm32-wasip1" -Wl,--no-entry \
    -Wl,--export=sg_argon2id -Wl,--export=sg_malloc -Wl,--export=sg_free \
    -Wl,--max-memory="$1" -Wl,--strip-all \
    "$C/src/argon2.c" "$C/src/core.c" "$C/src/ref.c" "$C/src/encoding.c" "$C/src/blake2/blake2b.c" \
    "$WEB/wasm/sg_argon2.c" \
    -lc -o "$2"
  echo "OK: $2 ($(stat -f %z "$2") B)"
  shasum -a 256 "$2"
}
build 4294967296 "$OUT"                                  # produkčný modul: maximum 4 GiB (65536 strán)
build 67108864 "$WEB/build/argon2-test-max64m.wasm"      # iba pre test chyby alokácie v Node (maximum 64 MiB)
