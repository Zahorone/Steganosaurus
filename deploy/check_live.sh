#!/bin/bash
# Kontrola nasadeného webu: bash deploy/check_live.sh <URL>   (napr. http://127.0.0.1:8045 alebo https://test.example.org)
# Stiahne stránky, overí stavy, SHA-256 obsahu voči site/ (aj /app/), presné hlavičky vrátane CSP, cache a Server.
# Krok 07: / a /en/ (SSI) = site/ po odstránení riadku počítadla, riadok počítadla presne podľa web/texts (home.stats);
# /stats.json platný JSON; POST /api/count s INÝM telom než op=extract → 4xx (počet sa nemení), GET → 405; /_stats/* zvonka 404.
# Krok L1: jazyky z web/langs.json – postavené = tie, ktorých úvod je v site/ (<kód>/index.html; predvolený build = live).
# Pre každý postavený jazyk okrem sk: /<kód>/ (SSI), /<kód>/privacy/, /<kód>/contact/, presmerovanie / podľa Accept-Language a ?lang=<KÓD>
# (aj veľkými písmenami). Jazyk zo zoznamu, ktorý v site/ nie je: ?lang= ani hlavička naň nepresmerujú (→ SK alebo /en/; bez 4xx,
# jeho adresy sa neskúšajú). Oddeľovač tisícov riadku počítadla z home.stats.group.
# Krok L3 – zámerné 4xx: ak site/ obsahuje iba live jazyky (to je ostrý web), pošle ich NAJVIAC 5 a pred prvou požiadavkou
# ich spočíta; pri vyššom počte odmietne bežať. Náhľad všetkých jazykov (BUILD_LANGS=all) skúša aj 404 každého jazyka, a preto
# beží iba proti tomuto počítaču (127.0.0.1, localhost, *.localhost alebo CHECK_RESOLVE na 127.0.0.1).
# Výstup: PASS/FAIL na riadok; nenulový výstup pri akejkoľvek chybe. Počty nemení (nikdy nepošle op=extract).
# Časť kontrol zámerne vyvolá 4xx (404, 405, 400, 413); vstupný server ich zapíše a fail2ban počíta (maxretry 20 za 10 min).
# Skript na konci vypíše, koľko 4xx dostal; pri viac behoch za sebou pozri README.md (Deployment) (fail2ban pri teste náhľadu).
# Prístup s Access Listom (test.example.org): CHECK_NETRC=/cesta/k/netrc bash deploy/check_live.sh https://test.example.org
#   `netrc` je súbor MIMO projektu (chmod 600) s riadkom `machine test.example.org login <meno> password <heslo>`; heslo sa nikdy nedáva
#   do argumentov, prostredia ani výpisu skriptu (curl ho číta zo súboru). S CHECK_NETRC je povolené iba https (výnimka: 127.0.0.1/localhost).
# Iba pre lokálny test (mini-NPM s vlastným certifikátom): CHECK_CACERT=<cert.pem>, CHECK_RESOLVE=<host:port:adresa> (curl --cacert / --resolve).
# Krok O1 – Onion-Location: ak je ONION_HOST v target.env (TARGET_ENV, predvolene deploy/target.env; CHECK_ONION_HOST ho nahradí, aj prázdnym)
#   a URL je https holého mena (nie www., test., IP ani localhost bez .localhost), každá odpoveď 200 text/html musí mať presne jednu hlavičku
#   Onion-Location = http://<ONION_HOST><cesta>, ostatné odpovede ju nesmú mať; navyše https://www.<meno>/ → 301 bez nej. Žiadne nové 4xx.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
BASE="${1:-}"; [[ "$BASE" =~ ^https?://[A-Za-z0-9.:_-]+/?$ ]] || { echo "Použitie: check_live.sh <URL> (napr. https://test.example.org)" >&2; exit 2; }
BASE="${BASE%/}"
CURL_EXTRA=()
if [ -n "${CHECK_NETRC:-}" ]; then
  [ -f "$CHECK_NETRC" ] && [ -r "$CHECK_NETRC" ] || { echo "CHYBA: CHECK_NETRC nie je čitateľný súbor" >&2; exit 2; }
  [[ "$BASE" =~ ^https:// || "$BASE" =~ ^http://(127\.0\.0\.1|localhost)(:|$) ]] || { echo "CHYBA: s CHECK_NETRC je povolené iba https (heslo by išlo nešifrovane)" >&2; exit 2; }
  case "$(stat -f '%Lp' "$CHECK_NETRC" 2>/dev/null || stat -c '%a' "$CHECK_NETRC" 2>/dev/null)" in
    *00|"") ;; *) echo "UPOZORNENIE: CHECK_NETRC by mal mať práva 600 (chmod 600)" >&2 ;;
  esac
  CURL_EXTRA+=(--netrc-file "$CHECK_NETRC")
fi
[ -n "${CHECK_CACERT:-}" ] && CURL_EXTRA+=(--cacert "$CHECK_CACERT")
[ -n "${CHECK_RESOLVE:-}" ] && CURL_EXTRA+=(--resolve "$CHECK_RESOLVE")
# Krok O1: adresa onion služby (prázdna = Onion-Location sa neoveruje). CHECK_ONION_HOST (aj prázdne) nahradí target.env.
# Z target.env sa berie aj DOMAINS: hlavička sa overuje iba pre holé meno z DOMAINS (nie www./test.), nie pre iné hosty (napr. mini-NPM).
ONION_SRC=env; ONION_BARE=""
if [ -n "${CHECK_ONION_HOST+x}" ]; then ONION="$CHECK_ONION_HOST"
else
  ONION_SRC=target
  ONION="$( { grep -E '^ONION_HOST=' "${TARGET_ENV:-deploy/target.env}" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2-)"
  for d in $( { grep -E '^DOMAINS=' "${TARGET_ENV:-deploy/target.env}" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2-); do
    [[ "$d" =~ ^(www|test)\. ]] || ONION_BARE="$ONION_BARE $d"
  done
fi
[ -z "$ONION" ] || [[ "$ONION" =~ ^[a-z2-7]{56}\.onion$ ]] || { echo "CHYBA: ONION_HOST je neplatný (prázdne alebo 56 znakov a-z2-7 + .onion)" >&2; exit 2; }
ONION_CHECK=0
SITE="${SITE_DIR:-site}"
TEXTS="${TEXTS_DIR:-web/texts}"
command -v perl >/dev/null || { echo "CHYBA: chýba perl (porovnanie stránok s SSI)" >&2; exit 2; }
CSP_TXT="${CSP_TXT:-../SteganosaurusWeb/dist/steganosaurus-web.csp.txt}"
[ -s "$CSP_TXT" ] && [ -d "$SITE" ] || { echo "CHYBA: chýba $CSP_TXT alebo $SITE" >&2; exit 2; }
app_csp="$(tr -d '\r\n' < "$CSP_TXT"); frame-ancestors 'none'"
site_csp="$(sed -n 's/.*<meta http-equiv="Content-Security-Policy" content="\([^"]*\)".*/\1/p' "$SITE/index.html" | head -n1); frame-ancestors 'none'"

FAILS=0; N4XX=0; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILS=$((FAILS+1)); }
sha() { shasum -a 256 "$1" | awk '{print $1}'; }

# Stránka s SSI (krok 07): odstráni direktívu (súbor v site/) alebo vložený riadok počítadla (odpoveď servera).
ssi_site() { perl -0pe 's/<!--# include virtual="\/_stats\/[a-z]{2}" -->//g' "$1"; }
ssi_live() { perl -0pe 's/<p class="muted" id="stats">[^<\n]*<\/p>//g' "$1"; }
# Počet riadkov počítadla v odpovedi presne podľa šablóny home.stats (jazyk $2), čísla s oddeľovačom tisícov jazyka.
ssi_lines() { perl -MJSON::PP -0e '
  my ($tf, $lang, $bf) = @ARGV;
  open(my $t, "<:raw", $tf) or die; my $j = JSON::PP->new->utf8->decode(do { local $/; <$t> });
  my $tpl = $j->{"home.stats"}; utf8::encode($tpl);
  for ($tpl) { s/&/&amp;/g; s/</&lt;/g; s/>/&gt;/g; s/"/&quot;/g; s/\x27/&#39;/g; }
  my $g = $j->{"home.stats.group"}; utf8::encode($g);
  my $num = qr/[0-9]{1,3}(?:\Q$g\E[0-9]{3})*/;
  my @p = split(/\{(visits|extracts)\}/, $tpl, -1);
  my $re = join("", map { $_ % 2 ? $num : quotemeta($p[$_]) } 0..$#p);
  open(my $b, "<:raw", $bf) or die; my $body = do { local $/; <$b> };
  my $n = () = $body =~ /<p class="muted" id="stats">$re<\/p>/g;
  my $all = () = $body =~ /id="stats"/g;
  print $n == $all ? $n : -1;' "$TEXTS/$2.json" "$2" "$1"; }

# check <cesta> <očakávaný stav> <CSP> <Cache-Control> [súbor v site/ na porovnanie SHA] [ssi:<jazyk>]
check() {
  local path="$1" status="$2" csp="$3" cache="$4" file="${5:-}" mode="${6:-}" h="$TMP/h" b="$TMP/b" got
  rm -f "$h" "$b"
  if ! curl -sS --max-time 60 ${CURL_EXTRA[@]+"${CURL_EXTRA[@]}"} ${AL[@]+"${AL[@]}"} -D "$h" -o "$b" "$BASE$path" 2>"$TMP/err"; then fail "$path: curl zlyhal ($(head -c 120 "$TMP/err"))"; return; fi
  got="$(awk 'NR==1{print $2}' "$h")"
  [[ "$got" != 4[0-9][0-9] ]] || N4XX=$((N4XX+1))
  if [ "$got" = 401 ]; then
    if [ -z "${CHECK_NETRC:-}" ]; then fail "$path stav 401: adresa vyžaduje prihlásenie (Access List) – nastav CHECK_NETRC=<súbor netrc mimo projektu>, pozri hlavičku skriptu"
    else fail "$path stav 401: meno alebo heslo v CHECK_NETRC neplatí (alebo chýba riadok machine pre tento host)"; fi
    echo "INFO  zámerné 4xx odpovede v tomto behu: $N4XX (fail2ban: maxretry 20 za 10 min)"
    echo "VÝSLEDOK: FAIL (401, $BASE)"; exit 1
  fi
  [ "$got" = "$status" ] && pass "$path stav $got" || fail "$path stav $got (čakal sa $status)"
  hdr() { tr -d '\r' < "$h" | awk -v n="$(printf '%s' "$1" | tr 'A-Z' 'a-z')" 'BEGIN{FS=": "} tolower($1)==n {sub(/^[^:]*: /,""); print}'; }
  hcheck() { # <názov> <očakávaná hodnota>
    local vals n; vals="$(hdr "$1")"; n="$(printf '%s' "$vals" | grep -c '^' || true)"; [ -z "$vals" ] && n=0
    if [ "$n" != 1 ]; then fail "$path $1: ${n}x (čakalo sa presne 1)"; elif [ "$vals" != "$2" ]; then fail "$path $1: '$vals' ≠ '$2'"; else pass "$path $1"; fi
  }
  hcheck Content-Security-Policy "$csp"
  hcheck Strict-Transport-Security "max-age=31536000"
  hcheck X-Content-Type-Options "nosniff"
  hcheck Referrer-Policy "no-referrer"
  hcheck Permissions-Policy "camera=(), microphone=(), geolocation=()"
  hcheck Cross-Origin-Opener-Policy "same-origin"
  hcheck Cross-Origin-Resource-Policy "same-origin"
  hcheck Cache-Control "$cache"
  local srv; srv="$(hdr Server)"
  case "$srv" in *[0-9]*) fail "$path Server prezrádza verziu: $srv";; *) pass "$path Server '$srv' bez verzie";; esac
  if [ "$ONION_CHECK" = 1 ]; then   # krok O1
    local ol ct; ol="$(hdr Onion-Location)"; ct="$(hdr Content-Type)"
    if [ "$got" = 200 ] && [[ "$ct" == text/html* ]]; then
      [ "$ol" = "http://$ONION$path" ] && pass "$path Onion-Location" || fail "$path Onion-Location '$ol' (čakalo sa presne http://$ONION$path)"
    else
      [ -z "$ol" ] && pass "$path bez Onion-Location ($got)" || fail "$path Onion-Location pri $got $ct: '$ol' (iba pri 200 text/html)"
    fi
  fi
  if [ -n "$mode" ]; then
    local lang="${mode#ssi:}" n
    n="$(ssi_lines "$b" "$lang")"
    [ "$n" = 1 ] && pass "$path riadok počítadla (SSI) presne raz podľa home.stats ($lang)" || fail "$path riadok počítadla: ${n}× (čakal sa presne 1 podľa web/texts/$lang.json; počítadlo nebeží alebo SSI nefunguje)"
    grep -q '<!--#' "$b" && fail "$path obsahuje nespracovanú direktívu SSI" || pass "$path bez nespracovanej direktívy SSI"
    [ "$(ssi_live "$b" | shasum -a 256 | awk '{print $1}')" = "$(ssi_site "$SITE/$file" | shasum -a 256 | awk '{print $1}')" ] \
      && pass "$path SHA-256 = $SITE/$file (bez riadku počítadla)" || fail "$path SHA-256 ≠ $SITE/$file (bez riadku počítadla)"
  elif [ -n "$file" ]; then
    [ "$(sha "$b")" = "$(sha "$SITE/$file")" ] && pass "$path SHA-256 = $SITE/$file" || fail "$path SHA-256 ≠ $SITE/$file"
  fi
}

# --- L1: jazyky z web/langs.json ---
LANGS_ALL="$(perl -MJSON::PP -0e 'open(my $f, "<:raw", $ARGV[0]) or die; my $l = JSON::PP->new->utf8->decode(do { local $/; <$f> });
  print join(" ", map { $_->{code} . ":" . $_->{match}[0] . ":" . ($_->{live} ? 1 : 0) } @$l)' web/langs.json)" || { echo "CHYBA: web/langs.json"; exit 2; }
BUILT=""; for e in $LANGS_ALL; do c="${e%%:*}"; [ "$c" = sk ] || [ ! -f "$SITE/$c/index.html" ] || BUILT="$BUILT $c"; done
echo "INFO  jazyky v site/ (okrem sk):$BUILT"
# --- L3: zámerné 4xx (fail2ban: 20 za 10 min). Plán sa zostaví a spočíta PRED prvou požiadavkou. ---
MAX4XX=5
ALL_PREVIEW=0
for e in $LANGS_ALL; do IFS=: read -r c m lv <<<"$e"; [[ "$lv" = 1 || " $BUILT " != *" $c "* ]] || ALL_PREVIEW=1; done
host="${BASE#*://}"; host="${host%%:*}"; LOCAL=0
[[ ! "$host" =~ ^(127\.0\.0\.1|localhost|[A-Za-z0-9-]+\.localhost)$ ]] || LOCAL=1
[[ "${CHECK_RESOLVE:-}" != "$host:"*":127.0.0.1" ]] || LOCAL=1
# Krok O1: Onion-Location posiela iba edge na https holého mena.
if [ -n "$ONION" ] && [ "$ONION_SRC" = target ] && [[ " $ONION_BARE " != *" $host "* ]]; then
  echo "INFO  Onion-Location: neoveruje sa (meno $host nie je holé meno z DOMAINS v ${TARGET_ENV:-deploy/target.env}:${ONION_BARE:- žiadne})"
elif [ -n "$ONION" ] && [[ "$BASE" == https://* ]] && [[ ! "$host" =~ ^(www|test)\. ]] && [[ "$host" == *.* ]] && [[ ! "$host" =~ ^[0-9.]+$ ]]; then
  ONION_CHECK=1; echo "INFO  Onion-Location: overuje sa (http://${ONION}…)"
else
  if [ -n "$ONION" ]; then echo "INFO  Onion-Location: neoveruje sa (ONION_HOST je nastavené, ale URL nie je https holého mena)"
  else echo "INFO  Onion-Location: neoveruje sa (ONION_HOST je prázdne)"; fi
fi
if [ "$ALL_PREVIEW" = 1 ] && [ "$LOCAL" = 0 ]; then echo "CHYBA: $SITE obsahuje jazyk, ktorý nie je live (BUILD_LANGS=all) – proti $BASE nebežím; postav live: bash scripts/build_site.sh" >&2; exit 2; fi
# Položka: stav, cesta, Cache-Control, súbor v site/ na porovnanie (alebo -).
PROBES=("404 /neexistuje-404-test no-cache 404.html" "405 /api/count no-store -" "404 /_stats/sk no-cache 404.html" "404 /_404/ no-cache 404.html")
POSTS=('op=check_live')                                   # nikdy op=extract – počty sa nesmú zmeniť → 400
if [ "$ALL_PREVIEW" = 1 ]; then
  PROBES+=("404 /api/ no-cache 404.html" "404 /_stats/en no-cache 404.html")
  POSTS+=('op=extract_check_live_too_long')               # telo nad 16 B → 413
  for c in $BUILT; do [ "$c" = en ] || PROBES+=("404 /$c/neexistuje-404-test no-cache _404/$c.html" "404 /_stats/$c no-cache 404.html"); done
fi
PLANNED=$(( ${#PROBES[@]} + ${#POSTS[@]} ))
if [ "$ALL_PREVIEW" = 1 ]; then echo "INFO  náhľad všetkých jazykov (iba tento počítač): plánované zámerné 4xx: $PLANNED"
else
  echo "INFO  režim ostrého webu (iba live jazyky): plánované zámerné 4xx: $PLANNED (strop $MAX4XX)"
  [ "$PLANNED" -le "$MAX4XX" ] || { echo "CHYBA: plánovaných zámerných 4xx je $PLANNED, strop je $MAX4XX – nič som neposlal" >&2; exit 2; }
fi

# M3b: `/` podľa jazyka prehliadača. curl sám Accept-Language neposiela (= angličtina).
AL=(-H 'Accept-Language: sk')
check /                          200 "$site_csp" no-cache index.html ssi:sk
vary() { tr -d '\r' < "$TMP/h" | grep -Eiq '^Vary:.*Accept-Language' && pass "$1 Vary: Accept-Language" || fail "$1 bez Vary: Accept-Language"; }
vary "/"
AL=()
loc() { local l w="${2:-/en/}"; l="$(tr -d '\r' < "$TMP/h" | awk 'tolower($1)=="location:"{print $2}')"; [ "$l" = "$w" ] && pass "$1 Location: $w" || fail "$1 Location: '$l' (čakalo sa $w)"; }
check /                          302 "$site_csp" no-cache
loc "/ bez Accept-Language"; vary "/ (302)"
check '/?lang=sk'                200 "$site_csp" no-cache index.html ssi:sk
AL=(-H 'Accept-Language: sk')
check '/?lang=en'                302 "$site_csp" no-cache
loc "/?lang=en"
AL=()
check /en/                       200 "$site_csp" no-cache en/index.html ssi:en

# --- L1 B-1: nepodporovaný jazyk (ko) a neznámy ?lang= bez Accept-Language → /en/ ---
AL=(-H 'Accept-Language: ko-KR,ko;q=0.9'); check /           302 "$site_csp" no-cache; loc "/ Accept-Language ko-KR" /en/
AL=(); check "/?lang=ko"                                       302 "$site_csp" no-cache; loc "/?lang=ko bez Accept-Language" /en/
check "/?lang=xx"                                              302 "$site_csp" no-cache; loc "/?lang=xx bez Accept-Language" /en/

for e in $LANGS_ALL; do
  IFS=: read -r c m lv <<<"$e"; [ "$c" != sk ] || continue
  if [ -f "$SITE/$c/index.html" ]; then
    up="$(printf '%s' "$c" | tr 'a-z' 'A-Z')"
    AL=(-H "Accept-Language: $m"); check /                     302 "$site_csp" no-cache; loc "/ Accept-Language $m" "/$c/"
    AL=(-H 'Accept-Language: sk'); check "/?lang=$up"          302 "$site_csp" no-cache; loc "/?lang=$up" "/$c/"
    AL=()
    [ "$c" = en ] && continue
    check "/$c/"                  200 "$site_csp" no-cache "$c/index.html" "ssi:$c"
    check "/$c/privacy/"          200 "$site_csp" no-cache "$c/privacy/index.html"
    check "/$c/contact/"          200 "$site_csp" no-cache "$c/contact/index.html"
  else
    # Jazyk mimo site/ (nie live): žiadne presmerovanie naň (bez 4xx – jeho adresy sa neskúšajú).
    AL=(-H 'Accept-Language: sk'); check "/?lang=$c"           200 "$site_csp" no-cache index.html ssi:sk
    AL=(-H "Accept-Language: $m"); check /                     302 "$site_csp" no-cache; loc "/ Accept-Language $m (nie je v site/)" /en/
    AL=()
  fi
done
# --- L2: varianty jazykov – zh-TW a zh-Hant-HK → zh (ak je zh v site/, inak en); uk-UA a be → en (bez vlastného jazyka) ---
zhw=/en/; [ -f "$SITE/zh/index.html" ] && zhw=/zh/
for al in zh-TW zh-Hant-HK; do AL=(-H "Accept-Language: $al"); check / 302 "$site_csp" no-cache; loc "/ Accept-Language $al" "$zhw"; done
for al in uk-UA be; do AL=(-H "Accept-Language: $al"); check / 302 "$site_csp" no-cache; loc "/ Accept-Language $al" /en/; done
AL=()
check /app/                      200 "$app_csp"  no-cache app/index.html
check /sukromie/                 200 "$site_csp" no-cache sukromie/index.html
check /robots.txt                200 "$site_csp" no-cache robots.txt
check /.well-known/security.txt  200 "$site_csp" no-cache .well-known/security.txt
check /apple-touch-icon.png      200 "$site_csp" max-age=86400 assets/apple-touch-icon.png
check /apple-touch-icon-precomposed.png 200 "$site_csp" max-age=86400 assets/apple-touch-icon.png
check /favicon.ico               200 "$site_csp" max-age=86400 favicon.ico
check /stats.json                200 "$site_csp" max-age=60
if grep -Eqx '\{"visits":[0-9]+,"extracts":[0-9]+,"updated":"[0-9]{4}-[0-9]{2}-[0-9]{2}"\}' "$TMP/b"; then pass "/stats.json platný JSON {visits, extracts, updated}"
else fail "/stats.json nie je presne {\"visits\":N,\"extracts\":N,\"updated\":\"RRRR-MM-DD\"}: $(head -c 120 "$TMP/b")"; fi
# Zámerné 4xx z plánu vyššie.
for p in "${PROBES[@]}"; do
  read -r st path cache file <<<"$p"; [ "$file" != - ] || file=""
  check "$path" "$st" "$site_csp" "$cache" "$file"
done
# POST s iným telom (nikdy op=extract – počty sa nesmú zmeniť) → 400; telo nad 16 B → 413.
for body in "${POSTS[@]}"; do
  st="$(curl -s --max-time 30 ${CURL_EXTRA[@]+"${CURL_EXTRA[@]}"} -o /dev/null -w '%{http_code}' -X POST --data-binary "$body" "$BASE/api/count" 2>/dev/null)"
  [[ "$st" != 4[0-9][0-9] ]] || N4XX=$((N4XX+1))
  [[ "$st" =~ ^4[0-9][0-9]$ ]] && [ "$st" != 404 ] && [ "$st" != 401 ] && pass "POST /api/count s iným telom (${#body} B) → $st" || fail "POST /api/count s iným telom (${#body} B) → $st (čakalo sa 400/413)"
done

# Krok O1: presmerovanie www. → holé meno nesmie niesť Onion-Location (301, nie 4xx).
if [ "$ONION_CHECK" = 1 ]; then
  WWW="https://www.${BASE#https://}"
  if curl -sS --max-time 30 ${CURL_EXTRA[@]+"${CURL_EXTRA[@]}"} -D "$TMP/hw" -o /dev/null "$WWW/" 2>"$TMP/err"; then
    st="$(awk 'NR==1{print $2}' "$TMP/hw")"; ol="$(tr -d '\r' < "$TMP/hw" | awk 'BEGIN{FS=": "} tolower($1)=="onion-location"{print $2}')"
    [[ "$st" != 4[0-9][0-9] ]] || N4XX=$((N4XX+1))
    [ "$st" = 301 ] && [ -z "$ol" ] && pass "$WWW/ → 301 bez Onion-Location" || fail "$WWW/ → $st, Onion-Location '$ol' (čakalo sa 301 bez nej)"
  else fail "$WWW/: curl zlyhal ($(head -c 120 "$TMP/err"))"; fi
fi

# Explicitný riadok SHA-256 /app/.
echo "INFO  zámerné 4xx odpovede v tomto behu: $N4XX (fail2ban: maxretry 20 za 10 min)"
echo "INFO  /app/ SHA-256 lokálne: $(sha "$SITE/app/index.html")"
if [ "$FAILS" -eq 0 ]; then echo "VÝSLEDOK: PASS ($BASE)"; exit 0; else echo "VÝSLEDOK: FAIL ($FAILS chýb, $BASE)"; exit 1; fi
