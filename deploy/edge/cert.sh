#!/bin/bash
# Vydanie certifikátu Let's Encrypt v režime edge (krok 06; spúšťa vlastník na Macu, príkazy idú cez ssh so sudo):
#   bash deploy/edge/cert.sh [--staging] [--dry-run] [--yes] [meno …]
# Bez mien = všetky mená z DOMAINS v target.env; jeden certifikát na meno (--cert-name = meno), webroot /var/www/acme
# (volume zdieľaný s edge, ktorý ho obsluhuje na porte 80). Po úspešnom vydaní znovu načíta edge (entry.sh reload),
# takže meno prejde z „iba port 80 + 503“ na https.
#   --staging  skúška celého postupu proti testovaciemu serveru Let's Encrypt (certbot --dry-run): nič sa neuloží ani nevymení,
#              nečerpá limity ostrého servera. Spusti NAJPRV so --staging; až keď prejde, bez neho.
#   --dry-run  iba vypíše príkazy (nič sa nespustí, nič sa nepýta). --yes potvrdí bez otázky.
# Predpoklad: DNS mena ukazuje na server (A, pri IPv6 aj AAAA), nasadené vydanie v režime edge, edge beží.
# Kľúč RSA 2048 (nie ECDSA): systémový curl macOS (LibreSSL 3.3.6), ktorý používa check_live.sh, zlyhá v TLS 1.3 s ECDSA
# certifikátom proti OpenSSL 3.5 v obraze nginx („alert decode error“, overené lokálne v kroku 06); s RSA prejde. Prehliadače zvládnu oboje.
# Obnova je automatická (kontajner steganosaurus-certbot, 2× denne `certbot renew`; edge sa sám znovu načíta každých 12 h).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../_common.sh"
STAGING=0; rest=()
for a in "$@"; do [ "$a" = --staging ] && STAGING=1 || rest+=("$a"); done
parse_common_args ${rest[@]+"${rest[@]}"}; load_target
[ "$MODE" = edge ] || die "cert.sh je iba pre režim edge (MODE=$MODE)"
names="${ARGS[*]:-$DOMAINS}"
check_domains "$names"
for d in $names; do [[ " $DOMAINS " == *" $d "* ]] || die "meno $d nie je v DOMAINS (target.env)"; done

if [ -n "$ACME_EMAIL" ]; then acct="--email $ACME_EMAIL"; else acct="--register-unsafely-without-email"; fi
extra=""; [ "$STAGING" = 0 ] || extra=" --dry-run"
base="cd $REMOTE_DIR && cd \"\$(readlink -f current)\" && sudo docker compose --env-file target.env $COMPOSE_F"
reload="sudo docker exec steganosaurus-edge /bin/sh /etc/nginx/edge/entry.sh reload"

for d in $names; do
  cmd="$base run --rm --no-deps --entrypoint certbot steganosaurus-certbot certonly --webroot -w /var/www/acme --cert-name $d -d $d --non-interactive --agree-tos $acct --key-type rsa --rsa-key-size 2048$extra"
  [ "$STAGING" = 1 ] || cmd="$cmd && $reload"
  echo
  if [ "$STAGING" = 1 ]; then
    echo "Skúška (staging, nič sa neuloží) pre $d:"
  else
    echo "Vydanie certifikátu pre $d (ostrý Let's Encrypt) a znovunačítanie edge:"
  fi
  echo "  ssh -t $SSH_ALIAS '$cmd'"
  if confirm "Spustiť teraz?"; then
    ssh -t "$SSH_ALIAS" "$cmd"
  else
    echo "Nespustené. Príkaz vyššie skopíruj a spusti ručne."
  fi
done
[ "$STAGING" = 1 ] && echo && echo "Ak skúška prešla: bash deploy/edge/cert.sh (bez --staging)." || true
