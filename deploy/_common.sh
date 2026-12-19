# Spoločné funkcie skriptov nasadenia (načítava sa cez `source`, nespúšťa sa samostatne).
# Skripty pracujú iba v REMOTE_DIR a s kontajnermi/projektom `steganosaurus*`; cieľ je iba v target.env.
# Krok 06: dva režimy (MODE v target.env):
#   edge – vlastný VPS bez NPM: vstupný nginx steganosaurus-edge (network_mode host, TLS Let's Encrypt) + certbot,
#          web iba na 127.0.0.1:8081 (compose.yaml + compose.edge.yaml); predvolený deploy/target.env,
#   npm  – za Nginx Proxy Managerom (compose.yaml + compose.npm.yaml); deploy/target.npm.env (TARGET_ENV=deploy/target.npm.env).
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
DRY=0; YES=0

die() { echo "CHYBA: $*" >&2; exit 1; }

parse_common_args() {
  ARGS=()
  for a in "$@"; do
    case "$a" in
      --dry-run) DRY=1 ;;
      --yes) YES=1 ;;
      -h|--help) sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
      *) ARGS+=("$a") ;;
    esac
  done
}

# Načíta target.env a overí hodnoty (zoznam povolených kľúčov a znakov; REMOTE_DIR aspoň dve zložky, bez „..“).
# Súbor sa nespúšťa (žiadne `source`): číta sa iba KĽÚČ=hodnota. Neznámy kľúč alebo kľúč iného režimu = chyba.
load_target() {
  TARGET_FILE="${TARGET_ENV:-$HERE/target.env}"
  local f="$TARGET_FILE" k v line
  [ -f "$f" ] || die "chýba $f"
  MODE="$( { grep -E '^MODE=' "$f" || true; } | tail -n 1 | cut -d= -f2-)"
  case "$MODE" in
    edge) KEYS="MODE SSH_ALIAS REMOTE_DIR DOMAINS ACME_EMAIL ONION_HOST"; REQ="SSH_ALIAS REMOTE_DIR DOMAINS" ;;
    npm)  KEYS="MODE SSH_ALIAS REMOTE_DIR NPM_NETWORK";        REQ="SSH_ALIAS REMOTE_DIR NPM_NETWORK" ;;
    "")   die "v $f chýba MODE (edge alebo npm)" ;;
    *)    die "MODE v $f musí byť edge alebo npm" ;;
  esac
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    k="${line%%=*}"
    [[ " $KEYS " == *" $k "* ]] || die "neznámy kľúč v $f (režim $MODE): ${k:0:40}"
  done < "$f"
  SSH_ALIAS=""; REMOTE_DIR=""; NPM_NETWORK=""; DOMAINS=""; ACME_EMAIL=""; ONION_HOST=""
  for k in $KEYS; do
    v="$( { grep -E "^$k=" "$f" || true; } | tail -n 1 | cut -d= -f2-)"
    printf -v "$k" '%s' "$v"
  done
  for k in $REQ; do [ -n "${!k}" ] || die "v $f chýba $k"; done
  [[ "$SSH_ALIAS" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "SSH_ALIAS v target.env je neplatný (nesmie začínať „-“)"
  [[ "$REMOTE_DIR" =~ ^/[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)+$ ]] || die "REMOTE_DIR musí byť absolútna cesta aspoň o dvoch zložkách (napr. /opt/steganosaurus)"
  [[ "$REMOTE_DIR" != *..* ]] || die "REMOTE_DIR nesmie obsahovať „..“"
  [[ ! "$REMOTE_DIR" =~ (^|/)\.(/|$) ]] || die "REMOTE_DIR nesmie obsahovať segment „.“"
  if [ "$MODE" = npm ]; then
    [[ "$NPM_NETWORK" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "NPM_NETWORK v target.env je neplatný (nesmie začínať „-“)"
    COMPOSE_FILES="compose.yaml compose.npm.yaml"
  else
    check_domains "$DOMAINS"
    # Krok O1: prázdne (bez Onion-Location) alebo adresa onion služby v3 (56 znakov base32 + .onion).
    [ -z "$ONION_HOST" ] || [[ "$ONION_HOST" =~ ^[a-z2-7]{56}\.onion$ ]] || die "ONION_HOST v target.env je neplatný (prázdne alebo 56 znakov a-z2-7 + .onion)"
    [ -z "$ACME_EMAIL" ] || [[ "$ACME_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || die "ACME_EMAIL v target.env je neplatný"
    COMPOSE_FILES="compose.yaml compose.edge.yaml"
  fi
  COMPOSE_F=""; for k in $COMPOSE_FILES; do COMPOSE_F="$COMPOSE_F -f $k"; done
  COMPOSE_F="${COMPOSE_F# }"
}

# DOMAINS: mená oddelené jednou medzerou, malé písmená, aspoň dve zložky, bez opakovania, najviac 8.
# Rovnaké pravidlo kontroluje aj vstup kontajnera edge (deploy/edge/entry.sh).
check_domains() {
  local d n=0 seen=" "
  [[ "$1" =~ ^[a-z0-9.-]+( [a-z0-9.-]+)*$ ]] || die "DOMAINS v target.env: mená oddelené jednou medzerou, iba a-z 0-9 . -"
  for d in $1; do
    [[ "$d" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] || die "DOMAINS: neplatné meno $d"
    [[ "$seen" != *" $d "* ]] || die "DOMAINS: meno $d je dvakrát"
    seen="$seen$d "; n=$((n+1))
  done
  [ "$n" -le 8 ] || die "DOMAINS: najviac 8 mien"
}

# Celý príkaz na znovuvytvorenie kontajnerov v aktuálnom vydaní (spúšťa vlastník cez sudo).
compose_up_cmd() {
  echo "cd $REMOTE_DIR && cd \"\$(readlink -f current)\" && sudo docker compose --env-file target.env $COMPOSE_F up -d --force-recreate"
}

# Nájde rsync 3.x a nastaví RSYNC (krok 06a): macOS 26 má v /usr/bin openrsync, ktorý nepozná --chmod.
# Poradie: RSYNC z prostredia (ak nevyhovuje, chyba – nič iné sa neskúša), inak Homebrew, inak `rsync` z PATH.
# SG_RSYNC_BREW mení cestu Homebrew rsync (iba testy).
find_rsync() {
  local r="${RSYNC:-}" brew="${SG_RSYNC_BREW:-/opt/homebrew/bin/rsync}" ver
  if [ -z "$r" ]; then
    if [ -x "$brew" ]; then r="$brew"; else r="$(command -v rsync || true)"; fi
  fi
  [ -n "$r" ] || die "nenašiel sa rsync – nainštaluj plný rsync 3.x: brew install rsync"
  ver="$("$r" --version 2>/dev/null || true)"; ver="${ver%%$'\n'*}"
  [[ "$ver" =~ ^rsync[[:space:]]+version[[:space:]]+v?3\. ]] || die "$r nie je rsync 3.x (${ver:-bez výpisu verzie}) – nainštaluj ho: brew install rsync"
  RSYNC="$r"
}

# Vypíše príkaz a (ak nie je --dry-run) ho vykoná.
run() {
  printf '+ %s\n' "$*"
  [ "$DRY" = 1 ] || "$@"
}

# Potvrdenie používateľa (s --yes automaticky áno; s --dry-run nikdy nepýta).
confirm() {
  [ "$DRY" = 1 ] && { echo "(dry-run) vynechané potvrdenie: $1"; return 1; }
  [ "$YES" = 1 ] && return 0
  local ans; read -r -p "$1 [y/N] " ans || return 1
  [[ "$ans" =~ ^[yY]$ ]]
}
