#!/bin/bash
# Kontrola servera (iba čítanie; spúšťa vlastník v H1): bash deploy/server_check.sh [--dry-run] [--yes]
# Časť 1 (bez sudo, jedno ssh): verzia Dockeru a compose, voľné miesto, existencia REMOTE_DIR a vydaní, UID 10001 a vlastník `data/`;
#   v režime edge aj práva secrets/, edge-logs/, letsencrypt/ a počúvajúce porty 80/443/8081 (8081 iba na 127.0.0.1).
# Časť 2 (sudo, iba čítanie): vypíše celé príkazy s jednou vetou; s potvrdením ich spustí. Zlyhanie jedného príkazu (chýbajúci
#   kontajner pred prvým nasadením, chýbajúci certifikát) ďalšie nezastaví; na konci je súhrn (krok 06a).
#   npm:  sieť NPM, obraz NPM, kontajnery steganosaurus, RestartCount počítadla.
#   edge: kontajnery steganosaurus, RestartCount počítadla, certifikáty a ich platnosť, jail steganosaurus-edge, veľkosť logov edge, práva tajomstiev.
# Krok O1 (edge): časť 1 aj stav tor (systemctl is-active, verzia), port 8082 (web, onion) iba na 127.0.0.1 a žiadny SocksPort 9050;
#   časť 2 adresa onion služby (je verejná): pri prázdnom ONION_HOST `sudo cat …/hostname`, inak ju porovná s ONION_HOST priamo na serveri
#   (`sudo sh -c …`, ZHODA/NEZHODA). Výstup ssh sa nezachytáva, takže výzva sudo ostane viditeľná a do porovnania sa nedostane.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
parse_common_args "$@"; load_target

echo "== Časť 1: bez sudo (ssh $SSH_ALIAS, iba čítanie, režim $MODE)"
if [ "$DRY" = 1 ]; then
  echo "+ ssh $SSH_ALIAS bash -s -- '$REMOTE_DIR' '$MODE'   (docker --version, docker compose version, df -h, test -d, ls releases, getent passwd 10001, stat data$( [ "$MODE" = edge ] && echo ', stat secrets edge-logs letsencrypt, ss -Htln, systemctl is-active tor@default, tor --version'))"
else
  ssh "$SSH_ALIAS" bash -s -- "$REMOTE_DIR" "$MODE" <<'REMOTE'
echo "Docker klient:  $(docker --version 2>&1)"
echo "Docker compose: $(docker compose version 2>&1)"
echo "Voľné miesto:"
df -h "$1" 2>/dev/null || df -h /
if [ -d "$1" ]; then
  echo "REMOTE_DIR existuje:"; ls -ld "$1"
  echo "Vydania:"; ls -1 "$1/releases" 2>/dev/null || echo "(zatiaľ žiadne)"
  echo "current -> $(readlink "$1/current" 2>/dev/null || echo '(nenastavené)')"
  echo "Dáta počítadla (mimo vydaní; vlastník 10001 = počítadlo v kontajneri, obsah číta iba sudo):"; ls -ld "$1/data" 2>/dev/null || echo "(zatiaľ žiadne - vzniknú pri prvom nasadení s počítadlom)"
  if [ -d "$1/data" ]; then echo "Vlastník a práva data/ (meno:UID skupina:GID práva):"; stat -c '%U:%u %G:%g %a %n' "$1/data" 2>/dev/null || ls -ldn "$1/data"; fi
  if [ "$2" = edge ]; then
    echo "Priečinky edge (očakávané: secrets root 700, edge-logs root 750, letsencrypt root 700):"
    for d in secrets edge-logs letsencrypt; do stat -c '%U:%u %G:%g %a %n' "$1/$d" 2>/dev/null || echo "CHÝBA $1/$d - pozri README.md (Deployment), jednorazová príprava"; done
  fi
else
  echo "REMOTE_DIR NEEXISTUJE - pozri README.md (Deployment), jednorazová príprava"
fi
# Kontajner počítadla beží ako UID/GID 10001 a data/ má práva 700 – pozri README.md (Deployment) (Počítadlo, UID 10001). Iba výpis, nič sa nemení.
if ! command -v getent >/dev/null 2>&1; then echo "Používateľ s UID 10001 na hostiteli: nezistené (getent nie je dostupný)"
elif getent passwd 10001 >/dev/null 2>&1; then echo "Používateľ s UID 10001 na hostiteli: EXISTUJE ($(getent passwd 10001 | cut -d: -f1,3)) - nečakané, pozri README"; else echo "Používateľ s UID 10001 na hostiteli: NEEXISTUJE (správne)"; fi
if [ "$2" = edge ]; then
  echo "Počúvajúce porty 80/443 (edge, IPv4 aj IPv6), 8081 a 8082 (web a onion, iba 127.0.0.1), 9050 (SocksPort tor – nemá byť):"
  ss -Htln '( sport = :80 or sport = :443 or sport = :8081 or sport = :8082 or sport = :9050 )' 2>/dev/null | awk '{print $4}' | sort -u || echo "(ss nie je dostupný)"
  # Krok O1: 8082 smie počúvať iba na 127.0.0.1 (tor na hostiteľovi), nikdy na 0.0.0.0/[::].
  p8082="$(ss -Htln '( sport = :8082 )' 2>/dev/null | awk '{print $4}' | sort -u | tr '\n' ' ')"
  case "$p8082" in
    "") echo "Port 8082 (onion): NEPOČÚVA (vydanie pred krokom O1 alebo web nebeží)" ;;
    "127.0.0.1:8082 ") echo "Port 8082 (onion): iba 127.0.0.1 (správne)" ;;
    *) echo "Port 8082 (onion): POZOR – počúva aj inde: $p8082" ;;
  esac
  ss -Htln '( sport = :9050 )' 2>/dev/null | grep -q . && echo "SocksPort 9050: POČÚVA – nečakané (torrc má SocksPort 0, README.md (Deployment))" || echo "SocksPort 9050: nepočúva (správne)"
  if command -v tor >/dev/null 2>&1; then tv="$(tor --version 2>/dev/null | head -n 1)"; else tv="tor nie je nainštalovaný"; fi
  echo "Tor (onion, README.md (Deployment)): tor@default $(systemctl is-active tor@default 2>/dev/null || true); ${tv:-tor --version nič nevypísal}"
fi
REMOTE
fi

echo
echo "== Časť 2: príkazy so sudo (iba čítanie, na serveri nič nemenia)"
# Krok O1: cesta k adrese onion – nastavená pred vetvou režimu, lebo ju slučka nižšie číta v každom režime (set -u).
ONION_HN=/var/lib/tor/steganosaurus/hostname
if [ "$MODE" = npm ]; then
  cmds=(
    "sudo docker network inspect $NPM_NETWORK --format '{{.Name}} {{.Driver}} {{.Scope}}'"
    "sudo docker inspect nginx-proxy-manager --format '{{.Config.Image}} {{.Image}} {{.State.Status}}'"
    "sudo docker ps --filter name=steganosaurus --format '{{.Names}} {{.Status}}'"
    "sudo docker inspect steganosaurus-counter --format '{{.Name}} RestartCount={{.RestartCount}} {{.State.Status}} exit={{.State.ExitCode}}'"
  )
  desc=(
    "Overí, že existuje Docker sieť NPM '$NPM_NETWORK' (výpis názvu, ovládača a rozsahu)."
    "Vypíše obraz (verzia NPM je v jeho značke), stav kontajnera Nginx Proxy Managera; do kontajnera sa nevstupuje."
    "Vypíše už bežiace kontajnery steganosaurus (na novom serveri ich nemá byť žiadny)."
    "Vypíše počet reštartov kontajnera počítadla (RestartCount); opakovane rastúci počet = poškodený counter.json, postup obnovy je v README.md (Deployment) (Počítadlo). Kontajner ešte nemusí existovať."
  )
else
  cmds=(
    "sudo docker ps -a --filter name=steganosaurus --format '{{.Names}} | {{.Status}} | {{.Ports}}'"
    "sudo docker inspect steganosaurus-counter --format '{{.Name}} RestartCount={{.RestartCount}} {{.State.Status}} exit={{.State.ExitCode}}'"
    "sudo fail2ban-client status steganosaurus-edge"
    "sudo sh -c 'du -sh $REMOTE_DIR/edge-logs; ls -l $REMOTE_DIR/edge-logs'"
    "sudo stat -c '%U:%u %G:%g %a %n' $REMOTE_DIR/secrets $REMOTE_DIR/secrets/htpasswd $REMOTE_DIR/edge-logs $REMOTE_DIR/letsencrypt $REMOTE_DIR/data"
  )
  desc=(
    "Vypíše kontajnery steganosaurus a publikované porty (web iba 127.0.0.1:8081 a 127.0.0.1:8082 – onion, edge a certbot bez portov – edge je na sieti hostiteľa)."
    "Vypíše počet reštartov kontajnera počítadla (RestartCount); rastúci počet = poškodený counter.json (README.md (Deployment), Počítadlo). Kontajner ešte nemusí existovať."
    "Vypíše stav väzenia fail2ban steganosaurus-edge (počet chýb a banov; zoznam IP ignoruj pri zdieľaní výstupu)."
    "Vypíše veľkosť a súbory logov edge (access.log, error.log a rotované)."
    "Vypíše vlastníka a práva tajomstiev, logov, certifikátov a dát (očakávané: secrets 700 a htpasswd 600 root, edge-logs 750 root, letsencrypt 700 root, data 700 10001)."
  )
  # Krok O1: adresa onion služby (verejná). S ONION_HOST sa porovná priamo na serveri: kód 0 = ZHODA, 3 = NEZHODA, 2 = súbor chýba
  # (iný kód = zlyhalo ssh alebo sudo). ONION_HOST overil load_target (56 znakov a-z2-7 + .onion) – v úvodzovkách je bezpečné.
  if [ -n "$ONION_HOST" ]; then
    cmds+=("sudo sh -c 'h=\$(cat $ONION_HN) || exit 2; echo \"\$h\"; if [ \"\$h\" = $ONION_HOST ]; then echo ZHODA; else echo NEZHODA; exit 3; fi'")
    desc+=("Porovná adresu onion služby na serveri (verejná, kľúč sa nečíta) s ONION_HOST v target.env: $ONION_HOST – vypíše ju a ZHODA alebo NEZHODA. Pred inštaláciou tor zlyhá – to je v poriadku.")
  else
    cmds+=("sudo cat $ONION_HN")
    desc+=("Vypíše adresu onion služby (verejná, kľúč sa nečíta); ONION_HOST v target.env je prázdne – Onion-Location sa neposiela. Pred inštaláciou tor zlyhá – to je v poriadku.")
  fi
  # Certifikát každého mena z DOMAINS (bez premenných v príkaze, aby sa dal skopírovať tak, ako je vypísaný).
  for d in $DOMAINS; do
    cmds+=("sudo openssl x509 -noout -subject -issuer -enddate -in $REMOTE_DIR/letsencrypt/live/$d/fullchain.pem")
    desc+=("Vypíše certifikát mena $d (meno, vydavateľ, koniec platnosti; súkromný kľúč sa nečíta). Pred vydaním certifikátu zlyhá – to je v poriadku.")
  done
fi
# Na skopírovanie: príkaz v "…" pre lokálny shell – \ " $ ` sa zapíšu so spätnou lomkou, takže na server príde presne ${cmds[$i]}.
shown() { local c="$1"; c="${c//\\/\\\\}"; c="${c//\"/\\\"}"; c="${c//\$/\\\$}"; c="${c//\`/\\\`}"; printf '%s' "$c"; }
for i in "${!cmds[@]}"; do
  echo "$((i+1)). ${desc[$i]}"
  echo "   ssh -t $SSH_ALIAS \"$(shown "${cmds[$i]}")\""
done
if confirm "Spustiť príkazy 1-${#cmds[@]} (iba čítanie)?"; then
  failed=()
  for i in "${!cmds[@]}"; do
    echo "--- $((i+1)). ${cmds[$i]}"
    rc=0
    # Výstup ide priamo na terminál (aj výzva sudo); nič sa nezachytáva ani neporovnáva lokálne.
    ssh -t "$SSH_ALIAS" "${cmds[$i]}" || rc=$?
    if [[ "${cmds[$i]}" == *"$ONION_HN"* ]]; then
      if [ -z "$ONION_HOST" ]; then [ "$rc" = 0 ] && echo "ONION_HOST: v target.env prázdne – adresu zapíš do target.env (README.md (Deployment))"
      else case "$rc" in
        0) echo "ONION_HOST: ZHODA s hostname na serveri" ;;
        3) echo "ONION_HOST: NEZHODA (target.env: $ONION_HOST)" ;;
        2) echo "ONION_HOST: súbor $ONION_HN chýba (tor nie je nainštalovaný alebo služba ešte nevznikla)" ;;
        *) echo "ONION_HOST: neporovnané (zlyhalo ssh alebo sudo)" ;;
      esac; fi
    fi
    [ "$rc" = 0 ] || { echo "(príkaz zlyhal, kód $rc - pozri vyššie; pokračujem)"; failed+=("$((i+1))"); }
  done
  echo
  echo "== Súhrn časti 2: $(( ${#cmds[@]} - ${#failed[@]} )) z ${#cmds[@]} príkazov OK, zlyhalo: ${#failed[@]}"
  for n in ${failed[@]+"${failed[@]}"}; do echo "  $n. ${desc[$((n-1))]}"; done
  [ "${#failed[@]}" = 0 ] || echo "Pred prvým nasadením (kontajnery) alebo pred vydaním certifikátu je zlyhanie očakávané."
fi
