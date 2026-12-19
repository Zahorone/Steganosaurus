#!/bin/sh
# Vstup kontajnera steganosaurus-edge (krok 06): vygeneruje servery nginx pre mená z DOMAINS a spustí nginx.
#   sh entry.sh run     – vygeneruje /run/edge/sites.conf, spustí slučku obnovy (každých 12 h `reload`) a nginx v popredí
#   sh entry.sh reload  – znovu vygeneruje (nové certifikáty, zmenené heslo) a ak `nginx -t` prejde, `nginx -s reload`;
#                         inak vráti predošlú konfiguráciu (bežiaci nginx sa nezmení). Po vydaní certifikátu ho spustí cert.sh.
#   sh entry.sh gen     – iba vygeneruje (testy; cesty cez EDGE_GEN, EDGE_LE, EDGE_SECRETS, EDGE_LOG, EDGE_HTPASSWD_GROUP)
# Pravidlá (fail closed):
#   - meno bez certifikátu (chýba alebo je prázdny fullchain.pem/privkey.pem, alebo konfigurácia s ním neprejde `nginx -t`)
#     obsluhuje iba port 80: ACME webroot + 503; na 443 sa preň TLS odmietne. Edge preto nespadne, kým certifikát chýba.
#   - www.<meno> → 301 na https://<meno> (holé meno);
#   - test.<…> → auth_basic so súborom /secrets/htpasswd (kópia v /run/edge pre skupinu nginx); bez neho 503, nikdy bez hesla;
#   - neznáme meno: port 80 → 444 (zatvorí spojenie), 443 → odmietnutý TLS handshake (ssl_reject_handshake); nič sa nezapíše.
#   - krok O1: hlavička Onion-Location (http://$ONION_HOST$request_uri) iba na https holého mena s certifikátom (nie www., nie test.)
#     a iba pri odpovedi 200 text/html. Hodnotu vyberá mapa $edge_onion_location (tu generovaná), add_header je na úrovni http
#     v edge/nginx.conf (zdedené HSTS, nosniff a Referrer-Policy sa nezrušia). Prázdne ONION_HOST = mapa vždy "" (hlavička sa
#     neposiela); neplatné = hlásenie, hlavička sa neposiela a edge beží ďalej.
set -eu
GEN="${EDGE_GEN:-/run/edge}"
LE="${EDGE_LE:-/etc/letsencrypt}"
SECRETS="${EDGE_SECRETS:-/secrets}"
LOGDIR="${EDGE_LOG:-/var/log/edge}"
HTGROUP="${EDGE_HTPASSWD_GROUP-nginx}"
DOMAINS="${DOMAINS:-}"
ONION_HOST="${ONION_HOST:-}"

# Hlásenia vstupu (bez IP, iba stav konfigurácie): stderr + chybový log edge (Docker log je vypnutý).
msg() {
  echo "steganosaurus-edge: $*" >&2
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [entry] $*" >> "$LOGDIR/error.log" 2>/dev/null || true
}

check_domains() {
  echo "$DOMAINS" | grep -Eq '^[a-z0-9.-]+( [a-z0-9.-]+)*$' || { msg "DOMAINS je prázdne alebo neplatné"; exit 1; }
  n=0; seen=" "
  for d in $DOMAINS; do
    echo "$d" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' || { msg "neplatné meno v DOMAINS: $d"; exit 1; }
    case "$seen" in *" $d "*) msg "meno $d je v DOMAINS dvakrát"; exit 1 ;; esac
    seen="$seen$d "; n=$((n + 1))
  done
  [ "$n" -le 8 ] || { msg "DOMAINS: najviac 8 mien"; exit 1; }
}

# Adresa onion služby v3: presne 56 znakov a-z2-7 + „.onion“ (bez grep – hodnota s novým riadkom neprejde).
valid_onion() {
  case "$1" in *[!a-z2-7.]*|*.*.*) return 1 ;; ?*.onion) ;; *) return 1 ;; esac
  [ "${#1}" -eq 62 ]
}
ONION_OK=""
check_onion() {
  ONION_OK=""
  [ -n "$ONION_HOST" ] || return 0
  if valid_onion "$ONION_HOST"; then ONION_OK="$ONION_HOST"; else msg "ONION_HOST je neplatné (čaká sa 56 znakov a-z2-7 + .onion) – hlavička Onion-Location sa neposiela"; fi
}

has_cert() { [ -s "$LE/live/$1/fullchain.pem" ] && [ -s "$LE/live/$1/privkey.pem" ]; }

# Kópia htpasswd pre workery (skupina nginx, 0640) v tmpfs; zdroj na hostiteli ostáva root 0700/0600.
copy_htpasswd() {
  if [ -s "$SECRETS/htpasswd" ]; then
    cp "$SECRETS/htpasswd" "$GEN/htpasswd.new"
    chmod 0640 "$GEN/htpasswd.new"
    [ -z "$HTGROUP" ] || chgrp "$HTGROUP" "$GEN/htpasswd.new"
    mv -f "$GEN/htpasswd.new" "$GEN/htpasswd"
  else
    rm -f "$GEN/htpasswd"
  fi
}

# $1 = "nocert" → všetky mená ako bez certifikátu (núdzový štart).
gen_sites() {
  force="${1:-}"
  out="$GEN/sites.conf.new"
  {
    echo "# GENEROVANÉ deploy/edge/entry.sh – DOMAINS: $DOMAINS"
    echo "# Onion-Location (krok O1): ${ONION_OK:-nie}"
    echo 'map "$scheme:$server_name:$status:$upstream_http_content_type" $edge_onion_location {'
    echo '    default "";'
    if [ -n "$ONION_OK" ]; then
      for d in $DOMAINS; do
        case "$d" in www.*|test.*) continue ;; esac
        if [ "$force" != nocert ] && has_cert "$d"; then
          echo "    \"~^https:$(echo "$d" | sed 's/\./\\./g'):200:text/html\" \"http://$ONION_OK\$request_uri\";"
        fi
      done
    fi
    echo "}"
    echo "server {"
    echo "    listen 80 default_server;"
    echo "    listen [::]:80 default_server;"
    echo "    server_name _;"
    echo "    access_log off;"
    echo "    return 444;"
    echo "}"
    echo "server {"
    echo "    listen 443 ssl default_server;"
    echo "    listen [::]:443 ssl default_server;"
    echo "    server_name _;"
    echo "    ssl_reject_handshake on;"
    echo "    access_log off;"
    echo "    return 444;"
    echo "}"
    for d in $DOMAINS; do
      cert=0
      if [ "$force" != nocert ] && has_cert "$d"; then cert=1; fi
      case "$d" in www.*) target="${d#www.}" ;; *) target="$d" ;; esac
      echo "# $d: certifikát $( [ "$cert" = 1 ] && echo áno || echo NIE – iba port 80 s ACME a 503 )"
      echo "server {"
      echo "    listen 80;"
      echo "    listen [::]:80;"
      echo "    server_name $d;"
      echo "    location ^~ /.well-known/acme-challenge/ {"
      echo "        root /var/www/acme;"
      echo "        default_type text/plain;"
      echo "        access_log off;"
      echo "    }"
      if [ "$cert" = 1 ]; then
        echo "    location / { return 301 https://$target\$request_uri; }"
      else
        echo "    location / { return 503; }"
      fi
      echo "}"
      [ "$cert" = 1 ] || continue
      echo "server {"
      echo "    listen 443 ssl;"
      echo "    listen [::]:443 ssl;"
      echo "    http2 on;"
      echo "    server_name $d;"
      echo "    ssl_certificate     $LE/live/$d/fullchain.pem;"
      echo "    ssl_certificate_key $LE/live/$d/privkey.pem;"
      if [ "$target" != "$d" ]; then
        echo "    return 301 https://$target\$request_uri;"
      else
        echo "    location / {"
        case "$d" in
          test.*)
            if [ -s "$GEN/htpasswd" ]; then
              echo "        auth_basic \"steganosaurus test\";"
              echo "        auth_basic_user_file $GEN/htpasswd;"
              echo "        include /etc/nginx/edge/proxy.conf;"
            else
              echo "        return 503;   # chýba ${SECRETS}/htpasswd – náhľad sa bez hesla nezverejní"
            fi
            ;;
          *)
            echo "        include /etc/nginx/edge/proxy.conf;"
            ;;
        esac
        echo "    }"
      fi
      echo "}"
    done
  } > "$out"
  chmod 0644 "$out"
  mv -f "$out" "$GEN/sites.conf"
}

gen_all() {
  mkdir -p "$GEN"
  check_domains
  check_onion
  copy_htpasswd
  case " $DOMAINS " in *" test."*) [ -s "$GEN/htpasswd" ] || msg "chýba $SECRETS/htpasswd – test. mená vracajú 503" ;; esac
  gen_sites "${1:-}"
  for d in $DOMAINS; do has_cert "$d" || msg "meno $d zatiaľ nemá certifikát – iba port 80 (ACME + 503)"; done
}

case "${1:-run}" in
  gen)
    gen_all "${2:-}"
    ;;
  run)
    gen_all
    if ! nginx -t -q; then
      msg "konfigurácia s certifikátmi neprešla nginx -t – štart iba s portom 80 (ACME + 503)"
      gen_all nocert
      nginx -t -q || { msg "nginx -t zlyhal aj bez certifikátov"; exit 1; }
    fi
    ( while sleep 43200; do /bin/sh "$0" reload || true; done ) &
    exec nginx -g 'daemon off;'
    ;;
  reload)
    cp -f "$GEN/sites.conf" "$GEN/sites.conf.prev"
    [ ! -f "$GEN/htpasswd" ] || cp -pf "$GEN/htpasswd" "$GEN/htpasswd.prev"
    gen_all
    if nginx -t -q; then
      nginx -s reload
    else
      mv -f "$GEN/sites.conf.prev" "$GEN/sites.conf"
      [ ! -f "$GEN/htpasswd.prev" ] || mv -f "$GEN/htpasswd.prev" "$GEN/htpasswd"
      msg "nová konfigurácia neprešla nginx -t – ostáva predošlá"
      exit 1
    fi
    rm -f "$GEN/sites.conf.prev" "$GEN/htpasswd.prev"
    ;;
  *)
    echo "použitie: entry.sh run|reload|gen" >&2; exit 2
    ;;
esac
