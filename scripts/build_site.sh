#!/bin/bash
# Zostaví site/ (web okolo aplikácie + kópia aplikácie). Použitie: bash scripts/build_site.sh
# Predpoklad: ../SteganosaurusWeb/dist/steganosaurus-web.html (inak STOP, site/ sa nezmení).
# Krok 08: APP_DIR=<priečinok aplikácie> (predvolene ../SteganosaurusWeb; vo verejnom repozitári app).
# Krok L1: BUILD_LANGS=all bash scripts/build_site.sh = lokálny náhľad so VŠETKÝMI jazykmi z web/langs.json (aj live: false).
#   Aplikácia sa vtedy postaví s tými istými jazykmi do dočasného súboru (dist/ sa nemení); takýto site/ deploy.sh odmietne.
#   Predvolene (bez BUILD_LANGS) iba live jazyky a aplikácia z dist/ – to je build na nasadenie.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null || { echo "CHYBA: chýba node" >&2; exit 1; }
case "${BUILD_LANGS:-live}" in
  live) unset BUILD_LANGS; exec node scripts/build_site.mjs ;;
  all)
    [ -z "${SITE_APP:-}" ] || exec node scripts/build_site.mjs
    web="${SITE_WEB:-web}"; [[ "$web" = /* ]] || web="$PWD/$web"   # L3 N-4: ten istý zoznam jazykov ako build_site.mjs
    tmpd="$(mktemp -d)"; trap 'rm -rf "$tmpd"' EXIT
    TARGET=web BUILD_LANGS=all LANGS_FILE="$web/langs.json" OUT="$tmpd/app.html" bash "${APP_DIR:-../SteganosaurusWeb}/scripts/build_app_page.sh" >/dev/null \
      || { echo "CHYBA: aplikácia s BUILD_LANGS=all sa nepostavila" >&2; exit 1; }
    SITE_APP="$tmpd/app.html" node scripts/build_site.mjs ;;
  *) echo "CHYBA: BUILD_LANGS=$BUILD_LANGS (povolené: all, live alebo nenastavené)" >&2; exit 1 ;;
esac
