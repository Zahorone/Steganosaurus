#!/bin/bash
# Vygeneruje deploy/csp-app.conf (mapa $uri → $csp) z dist/steganosaurus-web.csp.txt a z meta CSP stránok v site/.
# Fail-closed: chýbajúci/prázdny csp.txt, stránka bez meta CSP, rôzne meta CSP stránok alebo meta CSP /app/ ≠ csp.txt → chyba.
# Použitie: bash deploy/gen_csp.sh [--check]   (--check iba porovná, nezapisuje)
set -euo pipefail
cd "$(dirname "$0")/.."
CSP_TXT="${CSP_TXT:-../SteganosaurusWeb/dist/steganosaurus-web.csp.txt}"
SITE="${SITE_DIR:-site}"
OUT="${CSP_OUT:-deploy/csp-app.conf}"
fail() { echo "CHYBA: $*" >&2; exit 1; }

[ -s "$CSP_TXT" ] || fail "chýba alebo je prázdny $CSP_TXT"
app_csp="$(tr -d '\r\n' < "$CSP_TXT")"
[ -n "$app_csp" ] || fail "prázdna CSP aplikácie"
case "$app_csp" in *\"*|*\\*|*\$*) fail "CSP aplikácie obsahuje nepovolený znak";; esac

meta_of() { sed -n 's/.*<meta http-equiv="Content-Security-Policy" content="\([^"]*\)".*/\1/p' "$1" | head -n1; }
[ -d "$SITE" ] || fail "chýba $SITE"
site_csp=""
count=0
while IFS= read -r f; do
  m="$(meta_of "$f")"
  [ "$f" = "$SITE/app/index.html" ] && { [ "$m" = "$app_csp" ] || fail "meta CSP v $f ≠ csp.txt"; continue; }
  [ -n "$m" ] || fail "stránka $f nemá meta CSP"
  [ -z "$site_csp" ] && site_csp="$m"
  [ "$m" = "$site_csp" ] || fail "stránky majú rôzne meta CSP ($f)"
  count=$((count+1))
done < <(find "$SITE" -name '*.html' | sort)
[ "$count" -ge 1 ] || fail "v $SITE nie je žiadna stránka"
case "$site_csp" in *\"*|*\\*|*\$*) fail "CSP stránok obsahuje nepovolený znak";; esac

tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<CONF
# GENEROVANÉ skriptom deploy/gen_csp.sh – needitovať ručne.
# /app/ = presne obsah dist/steganosaurus-web.csp.txt + frame-ancestors 'none'; ostatné = meta CSP stránok z kroku 04 + frame-ancestors 'none'.
map \$uri \$csp {
    default "$site_csp; frame-ancestors 'none'";
    ~^/app(/|\$) "$app_csp; frame-ancestors 'none'";
}
CONF
if [ "${1:-}" = "--check" ]; then
  cmp -s "$tmp" "$OUT" || fail "$OUT je neaktuálny (spusti bash deploy/gen_csp.sh)"
  echo "OK: $OUT je aktuálny"
else
  cp "$tmp" "$OUT"; chmod 644 "$OUT"; echo "Zapísané: $OUT"
fi
