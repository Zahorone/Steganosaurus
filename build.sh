#!/bin/bash
# Build and test commands of the public repository. Usage: bash build.sh <app|offline|site|wasm|test|all>
#   app     – app page app/dist/steganosaurus-web.html (= https://steganosaurus.org/app/) and its SHA-256
#   offline – offline file app/dist/steganosaurus-offline.html (GitHub release) and its SHA-256
#   site    – site/ (website around the app; builds app and offline first: site/app/index.html is a copy of the
#             app page, the contact page shows the SHA-256 of the offline file)
#   wasm – rebuild app/build/argon2.wasm from third_party/argon2 (clang wasm32-wasip1, wasm-ld, wasi-libc)
#          and app/build/sg2.wasm from app/wasm/sg2core.c (clang wasm32-unknown-unknown, wasm-ld)
#   test – node --test in app/ and in the repository root (builds app and site first)
#   all  – app, site, test
# The scripts are shared with the private project layout; here their paths are set by environment variables.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
export APP_DIR="$ROOT/app" LANGS_FILE="$ROOT/web/langs.json"
unset BUILD_LANGS OUT TARGET SITE_OUT SITE_WEB SITE_APP SITE_NGINX
app()     { TARGET=web bash app/scripts/build_app_page.sh; shasum -a 256 app/dist/steganosaurus-web.html; }
offline() { TARGET=offline bash app/scripts/build_app_page.sh; shasum -a 256 app/dist/steganosaurus-offline.html; }
site()    { app >/dev/null; offline >/dev/null; bash scripts/build_site.sh; shasum -a 256 site/app/index.html; }
wasm()    { CORE_ARGON2_DIR="$ROOT/third_party/argon2" bash app/scripts/build_argon2_wasm.sh; bash app/scripts/build_sg2_wasm.sh; }
tst()     { site >/dev/null; (cd app && node --test tests/); node --test tests/; }
case "${1:-}" in
  app) app ;; offline) offline ;; site) site ;; wasm) wasm ;; test) tst ;;
  all) site; tst ;;
  *) echo "Usage: bash build.sh <app|offline|site|wasm|test|all>" >&2; exit 2 ;;
esac
