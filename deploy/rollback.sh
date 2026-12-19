#!/bin/bash
# Vrátenie na predošlé vydanie (spúšťa vlastník): bash deploy/rollback.sh [<vydanie>] [--dry-run] [--yes]
# Bez argumentu vráti `current` na najbližšie staršie vydanie v REMOTE_DIR/releases. Potom (s potvrdením)
# znovu vytvorí kontajnery cez sudo docker compose. Pracuje iba v REMOTE_DIR.
# Dáta počítadla (REMOTE_DIR/data) sú mimo vydaní – návrat ich nemení. Pri návrate na vydanie spred kroku 07 (bez počítadla)
# ostane kontajner steganosaurus-counter bežať bez využitia (pozri README.md (Deployment), Vrátenie späť).
# Krok 06: súbory compose podľa MODE v lokálnom target.env (edge: compose.yaml + compose.edge.yaml); vydanie musí byť z rovnakého režimu.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
parse_common_args "$@"; load_target
target="${ARGS[0]:-}"
[ -z "$target" ] || [[ "$target" =~ ^[0-9]{8}-[0-9]{6}$ ]] || die "názov vydania má tvar RRRRMMDD-HHMMSS"

if [ "$DRY" = 1 ]; then
  echo "+ ssh $SSH_ALIAS bash -s -- '$REMOTE_DIR' '${target:-<predošlé>}'   (iba čítanie: zistí current a predošlé vydanie)"
  echo "+ ssh $SSH_ALIAS \"cd '$REMOTE_DIR' && ln -sfn 'releases/<vydanie>' current.new && mv -T current.new current\""
  echo "+ ssh -t $SSH_ALIAS '$(compose_up_cmd)'"
  exit 0
fi

# Iba čítanie: vypíše „CURRENT <názov>“ a „TARGET <názov>“.
plan="$(ssh "$SSH_ALIAS" bash -s -- "$REMOTE_DIR" "$target" <<'REMOTE'
set -eu
cd "$1"
cur="$(basename "$(readlink current)")"
want="$2"
if [ -z "$want" ]; then
  want="$(ls -1 releases | awk -v c="$cur" '$0 < c' | sort | tail -n 1)"
fi
[ -n "$want" ] || { echo "ERR žiadne staršie vydanie" ; exit 0; }
[ -d "releases/$want" ] || { echo "ERR vydanie $want neexistuje"; exit 0; }
echo "CURRENT $cur"
echo "TARGET $want"
REMOTE
)"
case "$plan" in ERR*) die "${plan#ERR }";; esac
cur="$(printf '%s\n' "$plan" | awk '$1=="CURRENT"{print $2}')"
want="$(printf '%s\n' "$plan" | awk '$1=="TARGET"{print $2}')"
[[ "$want" =~ ^[0-9]{8}-[0-9]{6}$ ]] || die "server vrátil neplatné vydanie"
echo "Teraz: $cur  →  vrátiť na: $want"

run ssh "$SSH_ALIAS" "cd '$REMOTE_DIR' && ln -sfn 'releases/$want' current.new && mv -T current.new current"
cmd="$(compose_up_cmd)"
echo
echo "Posledný krok (sudo) – znovu vytvorí kontajnery z vydania $want (dáta počítadla v $REMOTE_DIR/data ostanú):"
echo "  ssh -t $SSH_ALIAS '$cmd'"
if confirm "Spustiť teraz?"; then
  ssh -t "$SSH_ALIAS" "$cmd"
  echo "Hotovo. Skontroluj: bash deploy/check_live.sh <URL>"
else
  echo "Nespustené. Príkaz vyššie skopíruj a spusti ručne."
fi
