#!/bin/bash
# Vynulovanie počítadla (krok 06a; pred H2 po testoch náhľadu; spúšťa vlastník): bash deploy/reset_counter.sh [--dry-run] [--yes]
# Oba režimy (edge aj npm; npm: TARGET_ENV=deploy/target.npm.env). Vypíše celý príkaz so sudo a po potvrdení ho spustí:
#  1. zastaví steganosaurus-counter,
#  2. zálohuje data/counter.json → data/counter.json.pred-H2 (existujúcu zálohu neprepíše; ďalšia dostane za meno aj čas),
#  3. zapíše {"visits":0,"extracts":0,"updated":"<dnes UTC>"} (vlastník 10001, práva 600),
#  4. vymaže denné logy návštev vo volume steganosaurus_logs,
#  5. spustí počítadlo (aj keď niektorý z krokov 2–4 zlyhal).
# Kroky 2–4 bežia v jednorazovom kontajneri bez siete ako UID 10001 (rovnako ako počítadlo), na hostiteľovi sa nič nemení priamo.
# POZOR: deň v „updated“ berie počítadlo ako už započítaný, preto návštevy zo zvyšku dňa vynulovania (UTC) ukazuje iba do konca
# toho dňa a potom ich zahodí. Stiahnuté súbory (extracts) sa počítajú normálne.
# SG_RESET_CNAME, SG_RESET_DATA, SG_RESET_LOGS menia kontajner a volume (iba lokálny test).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
parse_common_args "$@"; load_target
[ "${#ARGS[@]}" = 0 ] || die "neznámy argument: ${ARGS[0]}"

CNAME="${SG_RESET_CNAME:-steganosaurus-counter}"
DATA="${SG_RESET_DATA:-$REMOTE_DIR/data}"
LOGS="${SG_RESET_LOGS:-steganosaurus_logs}"
for v in "$CNAME" "$LOGS"; do [[ "$v" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "neplatné meno kontajnera alebo volume"; done
[[ "$DATA" =~ ^/?[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "neplatné úložisko dát"
IMG="$(sed -n 's/^ *image: *\(node:[^ ]*\)$/\1/p' "$HERE/compose.yaml" | head -n1)"
[[ "$IMG" =~ ^node:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$ ]] || die "v compose.yaml chýba pripnutý obraz node"

now="$(date -u +%s)"
day="$(date -u +%F)"
stamp="$(date -u +%Y%m%d-%H%M%S)"
midnight=$((now - now % 86400))
json="{\"visits\":0,\"extracts\":0,\"updated\":\"$day\"}"
b64="$(printf '%s\n' "$json" | base64 | tr -d '\n')"

# Vnútorný skript (sh v kontajneri): bez úvodzoviek a bez $, aby sa dal celý príkaz skopírovať.
B=counter.json.pred-H2
inner="set -eu; umask 077; cd /data"
inner="$inner; if test -e counter.json && test ! -e $B; then cp -p counter.json $B; elif test -e counter.json; then cp -p counter.json $B.$stamp; fi"
inner="$inner; echo $b64 | base64 -d > counter.json.tmp; touch -d @$midnight counter.json.tmp; mv -f counter.json.tmp counter.json"
inner="$inner; rm -f /logs/access-*.log; cat counter.json; ls -l /data"

job="sudo docker run --rm --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 10001:10001 --group-add 101"
job="$job -v $DATA:/data -v $LOGS:/logs --entrypoint sh $IMG -c \"$inner\""
pre=""; [[ "$DATA" != /* ]] || pre="sudo test -d $DATA && "
cmd="${pre}sudo docker stop $CNAME && if $job; then sudo docker start $CNAME; else sudo docker start $CNAME; echo CHYBA: nulovanie zlyhalo - skontroluj data/; false; fi"

echo "Vynulovanie počítadla na $SSH_ALIAS (režim $MODE):"
echo "  zastaví $CNAME, zálohuje $DATA/counter.json → $B, zapíše $json,"
echo "  vymaže denné logy návštev vo volume $LOGS a počítadlo znovu spustí."
echo "  Návštevy zo zvyšku dňa $day (UTC) sa po polnoci UTC zahodia (deň sa berie ako už započítaný)."
echo "  ssh -t $SSH_ALIAS '$cmd'"
if confirm "Spustiť teraz?"; then
  ssh -t "$SSH_ALIAS" "$cmd"
  echo "Hotovo. Over: curl -s https://<meno>/stats.json (za heslom: s --netrc-file)."
else
  echo "Nespustené. Príkaz vyššie skopíruj a spusti ručne."
fi
