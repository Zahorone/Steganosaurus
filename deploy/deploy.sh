#!/bin/bash
# Nasadenie vydania na server (spúšťa vlastník): bash deploy/deploy.sh [--dry-run] [--yes]
#  1. skontroluje čistý build (site/ = čerstvý build, SHA /app/ = dist, csp-app.conf aktuálny),
#  2. rsync do REMOTE_DIR/releases/<dátum-čas>/ (predošlé vydania ostanú) a overí SHA /app/ na serveri,
#  3. prepne symlink REMOTE_DIR/current,
#  4. vypíše a s potvrdením spustí: ssh -t <alias> "… sudo docker compose --env-file target.env -f compose.yaml -f compose.<MODE>.yaml up -d --force-recreate".
# Krok 06: režim podľa MODE v target.env (edge = vlastný VPS so steganosaurus-edge a certbotom, npm = za NPM). Do vydania ide vybraný
# súbor cieľa (TARGET_ENV) ako target.env, compose.yaml + compose.<MODE>.yaml a v režime edge priečinok edge/ (nginx.conf, entry.sh, proxy.conf).
# Krok 07: vydanie obsahuje aj counter/ (počítadlo) a texts/ (<kód>.json live jazykov – šablóna riadku počítadla). Dáta počítadla
# sú mimo vydaní v REMOTE_DIR/data (vytvorí ich Docker pri prvom `up`, práva nastaví steganosaurus-init) – deploy ich nemení.
# Krok L1: na ostrý web idú iba jazyky s live: true v web/langs.json – site/ s iným jazykom (napr. z BUILD_LANGS=all: priečinok
# site/<kód>/, site/_404/<kód>.html alebo jazyk v bloku i18n-langs aplikácie) skript odmietne pred akoukoľvek zmenou na serveri;
# kontrolný build beží vždy bez BUILD_LANGS (iba live). Do texts/ vydania idú iba <kód>.json live jazykov.
# Krok 06a: potrebuje rsync 3.x (RSYNC=…, /opt/homebrew/bin/rsync alebo rsync v PATH), inak skončí pred akoukoľvek zmenou na serveri.
# Ak po vytvorení releases/<nové> niečo zlyhá skôr, než sa naň prepne current, skript tento priečinok (iba ten) odstráni.
# --dry-run iba vypíše príkazy (nič sa nespustí, nič sa nepýta). --yes potvrdí krok 4 bez otázky (testy).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
parse_common_args "$@"; load_target
cd "$ROOT"
DIST="../SteganosaurusWeb/dist/steganosaurus-web.html"

# --- 1. kontrola buildu (lokálne, iba čítanie + dočasný priečinok) ---
[ -f "$DIST" ] || die "chýba $DIST"
find_rsync
tmpd="$(mktemp -d)"; NEWREL=""
cleanup() {
  local rc=$?
  trap - EXIT
  rm -rf "$tmpd"
  if [ -n "$NEWREL" ]; then
    echo "Nasadenie zlyhalo – odstraňujem nedokončené vydanie releases/$NEWREL (iba ak nie je current)." >&2
    ssh "$SSH_ALIAS" "cd '$REMOTE_DIR' && if [ \"\$(readlink current 2>/dev/null)\" != 'releases/$NEWREL' ]; then rm -rf -- 'releases/$NEWREL'; fi" \
      || echo "Odstránenie zlyhalo – skontroluj a zmaž ručne: $SSH_ALIAS:$REMOTE_DIR/releases/$NEWREL" >&2
  fi
  exit "$rc"
}
trap cleanup EXIT
# L1: jazyky site/ = presne live jazyky (fail closed); vypíše kódy live jazykov.
LIVE_LANGS="$(node - "$ROOT/web/langs.json" "$ROOT/site" <<'JS'
const fs = require('node:fs'), path = require('node:path');
const [file, site] = process.argv.slice(2);
const die = (m) => { console.error('CHYBA: ' + m); process.exit(1); };
let list; try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { die('web/langs.json: ' + e.message); }
if (!Array.isArray(list)) die('web/langs.json nie je pole');
const live = list.filter((l) => l && l.live === true).map((l) => l.code);
if (live[0] !== 'sk' || live[1] !== 'en' || !live.every((c) => /^[a-z]{2}$/.test(c))) die('web/langs.json: live musí začínať sk, en');
const bad = new Set();
for (const n of fs.readdirSync(site)) if (/^[a-z]{2}$/.test(n) && !live.includes(n)) bad.add(n);
if (fs.existsSync(path.join(site, '_404'))) for (const n of fs.readdirSync(path.join(site, '_404'))) { const c = n.replace(/\.html$/, ''); if (!live.includes(c)) bad.add(c); }
const app = fs.readFileSync(path.join(site, 'app/index.html'), 'utf8');
const m = [...app.matchAll(/<script id="i18n-langs" type="application\/json">\n([^\n]*)\n<\/script>/g)];
if (m.length !== 1) die('site/app/index.html: chýba blok i18n-langs');
for (const l of JSON.parse(m[0][1])) if (!live.includes(l.code)) bad.add(l.code);
if (bad.size) die('site/ obsahuje jazyk, ktorý nie je live (' + [...bad].join(', ') + ') – na ostrý web ide iba live; spusti: bash scripts/build_site.sh (bez BUILD_LANGS)');
console.log(live.join(' '));
JS
)" || die "site/ obsahuje neschválený jazyk alebo web/langs.json je chybný"
env -u BUILD_LANGS SITE_OUT="$tmpd/site" node scripts/build_site.mjs >/dev/null || die "build_site zlyhal"
diff -r "$tmpd/site" site >/dev/null || die "site/ nie je čerstvý build (spusti: bash scripts/build_site.sh)"
want="$(shasum -a 256 "$DIST" | awk '{print $1}')"
have="$(shasum -a 256 site/app/index.html | awk '{print $1}')"
[ "$want" = "$have" ] || die "site/app/index.html ≠ dist/steganosaurus-web.html"
bash deploy/gen_csp.sh --check >/dev/null || die "deploy/csp-app.conf je neaktuálny"
TEXT_FILES=(); for c in $LIVE_LANGS; do TEXT_FILES+=("$ROOT/web/texts/$c.json"); done
for f in counter/server.mjs counter/counter.mjs "${TEXT_FILES[@]}"; do [ -s "$f" ] || die "chýba $f"; done
if [ "$MODE" = edge ]; then
  for f in deploy/edge/nginx.conf deploy/edge/entry.sh deploy/edge/proxy.conf deploy/compose.edge.yaml; do [ -s "$f" ] || die "chýba $f"; done
  ! grep -q 'PIN-CERTBOT-DIGEST' deploy/compose.edge.yaml || die "compose.edge.yaml: obraz certbotu nie je pripnutý digestom"
fi
node --check counter/server.mjs && node --check counter/counter.mjs || die "counter/*.mjs sa nedá načítať"
echo "Build OK: /app/ SHA-256 $have; jazyky (live): $LIVE_LANGS"

# --- 2. rsync do nového vydania ---
rel="$(date +%Y%m%d-%H%M%S)"
dest="$REMOTE_DIR/releases/$rel"
echo "Cieľ: $SSH_ALIAS:$dest"
# Priečinok vydania vytvára jeden vzdialený príkaz: bez REMOTE_DIR skončí s hláškou, existujúce releases/<rel> (druhé nasadenie
# v tej istej sekunde) odmietne. NEWREL (= upratať pri chybe) sa nastaví až po úspechu, takže cudzie vydanie sa nikdy nezmaže.
NOREMOTE="CHYBA: $REMOTE_DIR na serveri neexistuje - pozri README.md (Deployment) (jednorazova priprava)"
MKREL="mkdir -p '$REMOTE_DIR/releases' && { mkdir '$dest' 2>/dev/null || { echo 'CHYBA: releases/$rel sa neda vytvorit (uz existuje? skus znova o sekundu)' >&2; exit 1; }; }"
if [ "$MODE" = edge ]; then
  # Jednorazová príprava (README): bez nej by Docker vytvoril chýbajúce priečinky s inými právami.
  run ssh "$SSH_ALIAS" "test -d '$REMOTE_DIR' || { echo '$NOREMOTE' >&2; exit 1; }; test -d '$REMOTE_DIR/secrets' && test -d '$REMOTE_DIR/edge-logs' && test -d '$REMOTE_DIR/letsencrypt' || { echo 'CHYBA: secrets/, edge-logs/ alebo letsencrypt/ neexistuje - pozri README.md (Deployment) (jednorazova priprava, rezim edge)' >&2; exit 1; }; $MKREL && mkdir -p '$dest/counter' '$dest/texts' '$dest/edge'"
else
  run ssh "$SSH_ALIAS" "test -d '$REMOTE_DIR' || { echo '$NOREMOTE' >&2; exit 1; }; $MKREL && mkdir -p '$dest/counter' '$dest/texts'"
fi
[ "$DRY" = 1 ] || NEWREL="$rel"   # od tejto chvíle pri chybe upratať
run "$RSYNC" -a --chmod=D755,F644 "$ROOT/site/" "$SSH_ALIAS:$dest/site/"
cfiles=(); for c in $COMPOSE_FILES; do cfiles+=("$HERE/$c"); done
run "$RSYNC" -a --chmod=D755,F644 "${cfiles[@]}" "$HERE/nginx.conf" "$HERE/headers.conf" "$HERE/csp-app.conf" "$HERE/counter-proxy.conf" "$SSH_ALIAS:$dest/"
run "$RSYNC" -a --chmod=D755,F644 "$TARGET_FILE" "$SSH_ALIAS:$dest/target.env"
[ "$MODE" != edge ] || run "$RSYNC" -a --chmod=D755,F644 "$HERE/edge/nginx.conf" "$HERE/edge/entry.sh" "$HERE/edge/proxy.conf" "$SSH_ALIAS:$dest/edge/"
run "$RSYNC" -a --chmod=D755,F644 "$ROOT/counter/server.mjs" "$ROOT/counter/counter.mjs" "$SSH_ALIAS:$dest/counter/"
run "$RSYNC" -a --chmod=D755,F644 "${TEXT_FILES[@]}" "$SSH_ALIAS:$dest/texts/"
if [ "$DRY" = 1 ]; then
  echo "+ ssh $SSH_ALIAS sha256sum '$dest/site/app/index.html'   (porovná s $have)"
else
  remote="$(ssh "$SSH_ALIAS" "sha256sum '$dest/site/app/index.html'" | awk '{print $1}')"
  [ "$remote" = "$have" ] || die "SHA-256 /app/ na serveri ($remote) ≠ lokálny ($have)"
  echo "SHA-256 /app/ na serveri zhodné"
fi

# --- 3. prepnutie symlinku ---
run ssh "$SSH_ALIAS" "cd '$REMOTE_DIR' && ln -sfn 'releases/$rel' current.new && mv -T current.new current"
NEWREL=""   # vydanie je current – už sa neodstraňuje

# --- 4. reštart kontajnera (sudo; spúšťa vlastník) ---
cmd="$(compose_up_cmd)"
echo
if [ "$MODE" = edge ]; then
  echo "Posledný krok (sudo) – znovu vytvorí kontajnery steganosaurus-web, -counter, -edge a -certbot z vydania $rel (dáta počítadla v $REMOTE_DIR/data a certifikáty ostanú; edge sa reštartuje):"
else
  echo "Posledný krok (sudo) – znovu vytvorí kontajnery steganosaurus-web a steganosaurus-counter z vydania $rel (dáta počítadla v $REMOTE_DIR/data ostanú):"
fi
echo "  ssh -t $SSH_ALIAS '$cmd'"
if confirm "Spustiť teraz?"; then
  ssh -t "$SSH_ALIAS" "$cmd"
  echo "Hotovo. Skontroluj: bash deploy/check_live.sh <URL>"
else
  echo "Nespustené. Príkaz vyššie skopíruj a spusti ručne; vrátenie: bash deploy/rollback.sh"
fi
