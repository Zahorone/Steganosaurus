#!/bin/bash
# Krok 09e: zostaví dist/steganosaurus.html – jeden samostatný súbor so stránkou Steganosaurus (Vložiť, Overiť a vybrať).
# Inline: src/kdf.js, src/loader.js, src/app-util.js, src/app-worker.js (spustiteľné), src/image.js, src/sg1.js,
# src/steg.js (text bez zmeny ako text/plain; stránka ich za behu poskladá do Workera z blob:) a build/argon2.wasm
# v base64 s jeho SHA-256 (Worker ho pred použitím overí).
# Predpoklad: scripts/build_argon2_wasm.sh už vytvoril build/argon2.wasm.
# OUT=<cesta> zapíše inam (Node test stavia do dočasného priečinka a porovná s dist/).
# TARGET=artifact (predvolené) → dist/steganosaurus.html (artefakt claude.ai, šablóna bez zmeny riadkov);
# TARGET=web → dist/steganosaurus-web.html (steganosaurus.org, krok Org 01): hlavička bez claude:search, CSP bez 'self',
# značka zostavy v päte; riadky šablóny sa nahrádzajú celé a každý musí byť v šablóne práve raz (inak STOP).
# Krok Org 02: texty stránky z i18n/sk.json a i18n/en.json sa vložia bez zmeny ako <script type="application/json">
# (artefakt iba sk, web sk aj en + prepínač jazyka v hlavičke). Pred zostavením sa oba súbory skontrolujú (Node):
# platný UTF-8 JSON bez BOM, plochý objekt neprázdnych reťazcov, rovnaké kľúče a premenné {meno}, žiadne <, http(s)://.
# Chyba = STOP, nič sa nezapíše.
# Krok Org 03: < a http(s):// sa kontrolujú aj v hodnotách po JSON.parse (escape \u003c neprejde). TARGET=web: CSP
# s hashmi 'sha256-…' spúšťaných inline skriptov (aj záložného zväzku modulov, ktorý stránka vloží pri páde Workera)
# namiesto 'unsafe-inline'; presný reťazec CSP sa zapíše aj vedľa stránky do <meno>.csp.txt
# (predvolene dist/steganosaurus-web.csp.txt, pre nginx v kroku 05). Artefakt: CSP bez zmeny.
# Krok Org 07 (počítadlo B, iba TARGET=web): riadok spustenia sťahovania v Overiť a vybrať sa nahradí tým istým riadkom
# a za ním jediným `fetch('/api/count', …)` s telom presne op=extract (bez čakania, chyba sa zahodí); CSP webu dostane
# connect-src 'self'. Artefakt bez zmeny (žiadny fetch, CSP bez connect-src). Výsledok sa kontroluje (práve jeden fetch).
# Krok Org M2 (zmrazený artefakt): TARGET=artifact číta IBA zmrazené kópie v artifact/ (artifact/src/*.js, šablóna,
# artifact/i18n/sk.json a en.json – en iba na kontrolu kľúčov) a pred zostavením overí artifact/SHA256SUMS (presný zoznam
# súborov aj SHA-256; inak STOP). TARGET=web číta src/ a i18n/. Zmena src/ ani i18n/ tak artefakt nezmení.
# Krok Org L1 (iba TARGET=web): jazyky z JEDNÉHO zdroja pravdy – web/langs.json projektu SteganosaurusOrg (LANGS_FILE=…,
# predvolene ../SteganosaurusOrg/web/langs.json; chýba = STOP). BUILD_LANGS=all postaví všetky jazyky zo zoznamu (lokálny
# náhľad), predvolene (BUILD_LANGS nenastavené alebo live) iba live: true. Kontrola i18n pri každom builde prejde VŠETKY
# jazyky zo zoznamu (rovnaké kľúče a premenné {meno} ako sk). Do stránky ide blok i18n-langs ([{code,name,dir,match}]
# postavených jazykov), blok i18n-<kód> pre každý postavený jazyk a prepínač = tlačidlo lang-<kód> s natívnym názvom.
# Krok Org G1: TARGET=offline → dist/steganosaurus-offline.html – jeden súbor na otvorenie z disku (file://) bez siete.
# Vychádza z web (rovnaké src/, i18n/, jazyky, WASM; SG_PAGE.target = "web", takže stránka sa správa ako web), rozdiely:
# bez riadku počítadla B (riadok sťahovania ostáva ako v artefakte), CSP bez connect-src (default-src 'none' zakáže všetky
# spojenia), v päte okrem značky zostavy riadok ui.footer.offlineVerify s DVOMA jedinými povolenými absolútnymi odkazmi
# (OFFLINE_SITE, OFFLINE_REPO); .csp.txt sa nezapisuje. Kľúče ui.footer.offline* sú v i18n/*.json, ale do variantu web sa
# nevkladajú (ich riadky sa pred vložením vynechajú), aby výstup web ostal bajtovo bez zmeny.
# Krok Org SG2b (iba web a offline): modul src/sg2.js a build/sg2.wasm (scripts/build_sg2_wasm.sh) so SHA-256 v SG_PAGE.
set -euo pipefail
WEB="$(cd "$(dirname "$0")/.." && pwd)"
WASM="$WEB/build/argon2.wasm"
SG2_WASM="$WEB/build/sg2.wasm"   # iba web a offline (krok Org SG2b); artefakt SG2 nepozná
TARGET="${TARGET:-artifact}"
WEB_VERSION="0.11"   # značka zostavy webového variantu = číslo kroku Org (krok 07 → 0.07, krok M2 → 0.08, krok M3 → 0.09, krok L1 → 0.10, krok SG2b → 0.11); text z i18n (ui.footer.buildMark)
OFFLINE_SITE='https://steganosaurus.org'
OFFLINE_REPO='https://github.com/Zahorone/Steganosaurus'
case "$TARGET" in
  artifact) OUT="${OUT:-$WEB/dist/steganosaurus.html}"; SRC="$WEB/artifact/src"; I18N="$WEB/artifact/i18n" ;;
  web)      OUT="${OUT:-$WEB/dist/steganosaurus-web.html}"; SRC="$WEB/src"; I18N="$WEB/i18n" ;;
  offline)  OUT="${OUT:-$WEB/dist/steganosaurus-offline.html}"; SRC="$WEB/src"; I18N="$WEB/i18n" ;;
  *) echo "STOP: neznámy TARGET=$TARGET (povolené: artifact, web, offline)" >&2; exit 1 ;;
esac
# WEBLIKE: web aj offline (jazyky z langs.json, prepínač, hlavička, CSP s hashmi); PAGE_TARGET = SG_PAGE.target.
if [ "$TARGET" = artifact ]; then WEBLIKE=0; PAGE_TARGET=artifact; else WEBLIKE=1; PAGE_TARGET=web; fi
TPL="$SRC/app.template.html"
if [ "$TARGET" = artifact ]; then
  # Zmrazené vstupy artefaktu: presne súbory zo SHA256SUMS (nič navyše, nič nechýba) a ich SHA-256.
  ART="$WEB/artifact"
  [ -f "$ART/SHA256SUMS" ] || { echo "STOP: chýba artifact/SHA256SUMS" >&2; exit 1; }
  ART_LIST="$(cd "$ART" && find src i18n -type f | LC_ALL=C sort)"
  SUM_LIST="$(awk '{print $2}' "$ART/SHA256SUMS" | LC_ALL=C sort)"
  [ "$ART_LIST" = "$SUM_LIST" ] || { echo "STOP: artifact/ nemá presne súbory zo SHA256SUMS" >&2; exit 1; }
  (cd "$ART" && shasum -a 256 -c SHA256SUMS >/dev/null 2>&1) || { echo "STOP: artifact/ ≠ SHA256SUMS (zmrazené vstupy artefaktu sa zmenili)" >&2; exit 1; }
fi
CSP_TXT="${OUT%.html}.csp.txt"   # iba web (offline: iba dočasný súbor, nezapisuje sa)
[ "$WEBLIKE" != 1 ] || [ "$CSP_TXT" != "$OUT" ] || { echo "STOP: OUT musí končiť .html (vedľa sa zapíše .csp.txt)" >&2; exit 1; }
LIMIT=$((16 * 1024 * 1024))
[ -f "$WASM" ] || { echo "Chýba $WASM – najprv scripts/build_argon2_wasm.sh" >&2; exit 1; }
[ "$WEBLIKE" != 1 ] || [ -f "$SG2_WASM" ] || { echo "Chýba $SG2_WASM – najprv scripts/build_sg2_wasm.sh" >&2; exit 1; }
[ -f "$TPL" ] || { echo "STOP: chýba $TPL" >&2; exit 1; }

# Vkladaný text nesmie ukončiť ani otvoriť <script>, ani otvoriť HTML komentár.
SG2_FILE=""; SG2_MARK=""
if [ "$WEBLIKE" = 1 ]; then SG2_FILE="sg2.js"; SG2_MARK="SG2_JS"; fi
for f in kdf.js image.js sg1.js $SG2_FILE steg.js loader.js app-util.js app-worker.js; do
  [ -f "$SRC/$f" ] || { echo "STOP: chýba ${SRC#$WEB/}/$f" >&2; exit 1; }
  if grep -qiE '</script|<script|<!--' "$SRC/$f"; then echo "STOP: ${SRC#$WEB/}/$f obsahuje <script, </script alebo <!--" >&2; exit 1; fi
done
for m in KDF_JS IMAGE_JS SG1_JS $SG2_MARK STEG_JS LOADER_JS PAGE_DATA APP_UTIL_JS APP_WORKER_JS I18N; do
  [ "$(grep -c "^//@@${m}@@\$" "$TPL")" = 1 ] || { echo "STOP: šablóna nemá práve jednu značku //@@${m}@@" >&2; exit 1; }
done

command -v node >/dev/null 2>&1 || { echo "STOP: na kontrolu i18n treba node" >&2; exit 1; }
# Jazyky (krok Org L1, iba web): zoznam z LANGS_FILE, výber podľa BUILD_LANGS. Výstup: kódy postavených jazykov (riadok),
# blok i18n-langs (súbor) a riadky prepínača (súbor). Artefakt: iba sk a en (en iba na kontrolu kľúčov), bez zoznamu.
LANGS_BLOCK="$(mktemp "${TMPDIR:-/tmp}/sg-app-langs.XXXXXX")"
LANGS_HEADER="$(mktemp "${TMPDIR:-/tmp}/sg-app-langhdr.XXXXXX")"
LANGS_CODES="$(mktemp "${TMPDIR:-/tmp}/sg-app-langcodes.XXXXXX")"
trap 'rm -f "$LANGS_BLOCK" "$LANGS_HEADER" "$LANGS_CODES"' EXIT
if [ "$WEBLIKE" = 1 ]; then
  LANGS_FILE="${LANGS_FILE:-$WEB/../SteganosaurusOrg/web/langs.json}"
  [ -f "$LANGS_FILE" ] || { echo "STOP: chýba zoznam jazykov $LANGS_FILE (LANGS_FILE=…)" >&2; exit 1; }
  case "${BUILD_LANGS:-live}" in live|all) ;; *) echo "STOP: BUILD_LANGS=${BUILD_LANGS} (povolené: all, live alebo nenastavené)" >&2; exit 1 ;; esac
  node - "$LANGS_FILE" "${BUILD_LANGS:-live}" "$LANGS_BLOCK" "$LANGS_HEADER" > "$LANGS_CODES" <<'JS' || { echo "STOP: zoznam jazykov neprešiel kontrolou (pozri vyššie)" >&2; exit 1; }
const fs = require('node:fs');
const fail = (m) => { console.error('STOP: langs.json: ' + m); process.exit(1); };
const [file, mode, blockOut, headerOut] = process.argv.slice(2);
let list;
try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail('neplatný JSON'); }
if (!Array.isArray(list) || list.length < 2) fail('nie je pole aspoň dvoch jazykov');
const FIELDS = 'code,name,locale,dir,live,reviewed,match';
const codes = new Set(), prefixes = new Set();
for (const l of list) {
  if (!l || typeof l !== 'object' || Array.isArray(l) || Object.keys(l).join() !== FIELDS) fail('položka nemá presne polia ' + FIELDS);
  if (typeof l.code !== 'string' || !/^[a-z]{2}$/.test(l.code) || codes.has(l.code)) fail('neplatný alebo zdvojený kód ' + l.code);
  codes.add(l.code);
  if (typeof l.name !== 'string' || !l.name.trim() || /[<>&"'\u0000-\u001f]/.test(l.name)) fail('neplatný názov ' + l.code);
  if (typeof l.locale !== 'string' || !/^[a-z]{2}_[A-Z]{2}$/.test(l.locale)) fail('neplatné locale ' + l.code);
  if (l.dir !== 'ltr' && l.dir !== 'rtl') fail('neplatný dir ' + l.code);
  if (typeof l.live !== 'boolean') fail('live nie je true/false ' + l.code);
  if (typeof l.reviewed !== 'boolean') fail('reviewed nie je true/false ' + l.code);
  if (!Array.isArray(l.match) || !l.match.length) fail('chýba match ' + l.code);
  for (const m of l.match) { if (typeof m !== 'string' || !/^[a-z]{2,3}$/.test(m) || prefixes.has(m)) fail('neplatný match ' + l.code); prefixes.add(m); }
}
if (list[0].code !== 'sk' || list[1].code !== 'en' || !list[0].live || !list[1].live) fail('prvý musí byť sk, druhý en, oba live');
const built = list.filter((l) => mode === 'all' || l.live);
fs.writeFileSync(blockOut, JSON.stringify(built.map(({ code, name, dir, match }) => ({ code, name, dir, match }))) + '\n');
fs.writeFileSync(headerOut, built.map((l) => `    <button type="button" id="lang-${l.code}" lang="${l.code}" dir="${l.dir}" aria-pressed="false">${l.name}</button>`).join('\n') + '\n');
console.log(list.map((l) => l.code).join(' '));
console.log(built.map((l) => l.code).join(' '));
JS
  ALL_CODES="$(sed -n 1p "$LANGS_CODES")"; BUILT_CODES="$(sed -n 2p "$LANGS_CODES")"
  I18N_FILES=(); for c in $ALL_CODES; do I18N_FILES+=("$I18N/$c.json"); done
else
  BUILT_CODES="sk"; I18N_FILES=("$I18N/sk.json" "$I18N/en.json")
fi

# Texty (i18n): kontrola všetkých jazykov pri každom variante (fail closed); prvý (sk) je vzor kľúčov a premenných.
node - "${I18N_FILES[@]}" <<'JS' || { echo "STOP: i18n neprešlo kontrolou (pozri vyššie)" >&2; exit 1; }
const fs = require('node:fs');
const fail = (m) => { console.error('STOP: ' + m); process.exit(1); };
const KEY = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/;
const vars = (s) => [...s.matchAll(/\{([A-Za-z]+)\}/g)].map((m) => m[1]).sort().join(',');
const load = (f) => {
  if (!fs.existsSync(f)) fail('chýba ' + f);
  const b = fs.readFileSync(f);
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) fail(f + ': BOM');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (_) { fail(f + ': neplatné UTF-8'); }
  if (!text.endsWith('\n')) fail(f + ': nekončí novým riadkom');
  if (text.includes('<')) fail(f + ': obsahuje < (HTML, </script, <!--)');
  if (/https?:\/\//i.test(text)) fail(f + ': obsahuje http(s)://');
  let o;
  try { o = JSON.parse(text); } catch (e) { fail(f + ': neplatný JSON'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fail(f + ': nie je objekt');
  // Zdvojený kľúč JSON.parse ticho prepíše: každý kľúč musí byť na vlastnom riadku a počet riadkov = počet kľúčov.
  const lines = text.split('\n').filter((l) => /^\s*"/.test(l)).length;
  if (lines !== Object.keys(o).length) fail(f + ': zdvojený kľúč alebo viac kľúčov na riadku');
  for (const [k, v] of Object.entries(o)) {
    if (!KEY.test(k)) fail(f + ': neplatný kľúč ' + JSON.stringify(k));
    if (typeof v !== 'string') fail(f + ': ' + k + ' nie je reťazec');
    if (!v.length) fail(f + ': ' + k + ' je prázdny');
    if (/[\u0000-\u001f\u007f]/.test(v)) fail(f + ': ' + k + ' obsahuje riadiaci znak');
    // Aj po JSON.parse (02 MINOR 2): escape \u003c alebo \/ v súbore nesmie prepašovať HTML ani adresu.
    if (v.includes('<') || k.includes('<')) fail(f + ': ' + k + ' obsahuje < (aj ako escape)');
    if (/https?:\/\//i.test(v)) fail(f + ': ' + k + ' obsahuje http(s):// (aj ako escape)');
    if (v.replace(/\{[A-Za-z]+\}/g, '').match(/[{}]/)) fail(f + ': ' + k + ' má premennú mimo tvaru {meno}');
  }
  return o;
};
const files = process.argv.slice(2);
const [sk, ...rest] = files.map(load);
const ks = Object.keys(sk).sort();
rest.forEach((o, i) => {
  const name = require('node:path').basename(files[i + 1]);
  for (const k of ks) if (!(k in o)) fail(name + ': chýba kľúč ' + k);
  for (const k of Object.keys(o)) if (!(k in sk)) fail('sk.json: chýba kľúč ' + k + ' (je v ' + name + ')');
  for (const k of ks) if (vars(sk[k]) !== vars(o[k])) fail(k + ': rozdielne premenné {…} v sk.json a ' + name);
});
JS

# Krok Org G1: texty, ktoré sa vložia do stránky. Web: kópie i18n/<kód>.json bez riadkov kľúčov ui.footer.offline*
# (každý na vlastnom riadku s čiarkou na konci, teda nie posledný; po vynechaní platný JSON s presne ostatnými kľúčmi,
# inak STOP). Offline: súbory bez zmeny. Artefakt: zmrazené artifact/i18n/ bez zmeny.
I18N_INLINE="$I18N"; I18N_TMP=""
if [ "$TARGET" = web ]; then
  I18N_TMP="$(mktemp -d "${TMPDIR:-/tmp}/sg-app-i18n.XXXXXX")"
  trap 'rm -f "$LANGS_BLOCK" "$LANGS_HEADER" "$LANGS_CODES"; rm -rf "$I18N_TMP"' EXIT
  node - "$I18N" "$I18N_TMP" $BUILT_CODES <<'JS' || { echo "STOP: vynechanie kľúčov ui.footer.offline* (web) zlyhalo (pozri vyššie)" >&2; exit 1; }
const fs = require('node:fs'), path = require('node:path');
const fail = (m) => { console.error('STOP: ' + m); process.exit(1); };
const [src, dst, ...codes] = process.argv.slice(2);
const OFF = /^ui\.footer\.offline[A-Za-z0-9]*$/;
const LINE = /^  "ui\.footer\.offline[A-Za-z0-9]*": "(?:[^"\\]|\\.)*",$/;
for (const c of codes) {
  const text = fs.readFileSync(path.join(src, c + '.json'), 'utf8');
  const full = JSON.parse(text);
  const lines = text.split('\n');
  const kept = lines.filter((l) => !LINE.test(l));
  const out = kept.join('\n');
  let o;
  try { o = JSON.parse(out); } catch (_) { fail(c + '.json: po vynechaní ui.footer.offline* neplatný JSON'); }
  const want = Object.keys(full).filter((k) => !OFF.test(k));
  if (Object.keys(o).join('\n') !== want.join('\n')) fail(c + '.json: po vynechaní iné kľúče (kľúč ui.footer.offline* nie je na vlastnom riadku s čiarkou)');
  for (const k of want) if (o[k] !== full[k]) fail(c + '.json: po vynechaní zmenený text ' + k);
  if (lines.length - kept.length !== Object.keys(full).length - want.length) fail(c + '.json: vynechaný iný počet riadkov ako kľúčov');
  fs.writeFileSync(path.join(dst, c + '.json'), out);
}
JS
  I18N_INLINE="$I18N_TMP"
fi

# Riadky šablóny, ktoré variant web nahrádza celé (musia existovať práve raz).
L_CSP_ART='<meta http-equiv="Content-Security-Policy" content="default-src '"'none'"'; script-src '"'self' 'unsafe-inline' 'wasm-unsafe-eval'"'; worker-src blob:; style-src '"'unsafe-inline'"'; base-uri '"'none'"'; form-action '"'none'"'">'
# Web: zástupný text @@SCRIPT_HASHES@@ nahradí po zostavení zoznam 'sha256-…' (Node nižšie; presne raz, inak STOP).
L_CSP_WEB='<meta http-equiv="Content-Security-Policy" content="default-src '"'none'"'; script-src @@SCRIPT_HASHES@@ '"'wasm-unsafe-eval'"'; worker-src blob:; style-src '"'unsafe-inline'"'; connect-src '"'self'"'; base-uri '"'none'"'; form-action '"'none'"'">'
L_SELF_ART='<!-- CSP = testovacia stránka G1 + '"'self'"' iba v script-src: runtime artefaktu claude.ai načítava moduly schopností hostiteľa (napr. downloads) ako skript z vlastného pôvodu (/_runtime/), bez '"'self'"' ich prehliadač zablokuje (09g). -->'
L_SELF_WEB='<!-- CSP = testovacia stránka G1 (script-src bez '"'self'"'): webový variant nepoužíva runtime artefaktu a rovnakú CSP posiela aj server; connect-src '"'self'"' iba pre počítadlo B (POST /api/count, krok Org 07). -->'
# Krok Org G1 (offline): CSP ako web bez connect-src – súbor z disku sa nikam nepripája (ani počítadlo B).
L_CSP_OFF='<meta http-equiv="Content-Security-Policy" content="default-src '"'none'"'; script-src @@SCRIPT_HASHES@@ '"'wasm-unsafe-eval'"'; worker-src blob:; style-src '"'unsafe-inline'"'; base-uri '"'none'"'; form-action '"'none'"'">'
L_SELF_OFF='<!-- CSP = testovacia stránka G1 (script-src bez '"'self'"'), offline súbor (krok Org G1): bez connect-src, default-src '"'none'"' zakáže všetky spojenia; nič sa neodosiela ani nepočíta. -->'
L_FOOT_ART='</footer>'
L_FOOT_WEB="  <div id=\"build-mark\" data-i18n=\"ui.footer.buildMark\" data-version=\"$WEB_VERSION\"></div>
</footer>"
# Offline (G1): značka zostavy + overenie pravosti; text z i18n (bez adries), odkazy pevné, v novom okne (stav ostane).
L_OFF_VERIFY="  <div id=\"offline-verify\"><span data-i18n=\"ui.footer.offlineVerify\"></span> <a href=\"$OFFLINE_SITE\" target=\"_blank\" rel=\"noopener noreferrer\">steganosaurus.org</a> · <a href=\"$OFFLINE_REPO\" target=\"_blank\" rel=\"noopener noreferrer\">GitHub</a></div>"
L_FOOT_OFF="  <div id=\"build-mark\" data-i18n=\"ui.footer.buildMark\" data-version=\"$WEB_VERSION\"></div>
$L_OFF_VERIFY
</footer>"
L_HEADER_ART='</header>'
# Prepínač (L1): tlačidlá postavených jazykov s natívnymi názvami (lang a dir jazyka tlačidla), aria-pressed nastaví stránka.
L_HEADER_WEB="  <div class=\"lang\" role=\"group\" data-i18n-aria-label=\"ui.lang.label\">
$(cat "$LANGS_HEADER")
  </div>
</header>"
# Počítadlo B (krok Org 07): po kliknutí na Stiahnuť súbor v Overiť a vybrať, bez čakania (stiahnutie sa spustí skôr
# a od výsledku nezávisí), chyba (aj synchrónna) sa ticho zahodí, žiadne vlastné hlavičky, telo presne op=extract.
L_DL_ART='        download(X, p.filename, bytes);'
L_DL_WEB="        download(X, p.filename, bytes);
        try { fetch('/api/count', { method: 'POST', body: 'op=extract', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', keepalive: true }).catch(() => {}); } catch (_) {}"
RE_SEARCH='^<meta name="claude:search" content="[^"]+">$'
if [ "$WEBLIKE" = 1 ]; then
  for l in "$L_CSP_ART" "$L_SELF_ART" "$L_FOOT_ART" "$L_HEADER_ART" "$L_DL_ART"; do
    [ "$(grep -cxF -- "$l" "$TPL")" = 1 ] || { echo "STOP: šablóna nemá práve raz riadok: $l" >&2; exit 1; }
  done
  [ "$(grep -cE "$RE_SEARCH" "$TPL")" = 1 ] || { echo "STOP: šablóna nemá práve raz riadok <meta name=\"claude:search\" …>" >&2; exit 1; }
  # Krok Org O1: popis webu je vlastný text (nie veta claude:search artefaktu) – bez Mac/iPhone a „plného režimu“.
  DESC="Steganosaurus skryje zašifrovaný súbor do obrázka PNG alebo BMP a heslom ho overí a vyberie späť – na počítači aj na mobile. Šifrovanie (Argon2id, AES-256-GCM) beží celé v prehliadači a nič sa neodosiela."
  L_HEAD_WEB="<meta name=\"description\" content=\"$DESC\">
<meta property=\"og:title\" content=\"Steganosaurus\">
<meta property=\"og:description\" content=\"$DESC\">
<meta property=\"og:type\" content=\"website\">
<meta property=\"og:locale\" content=\"sk_SK\">"
  # Čo sa nahradí: web = CSP s connect-src, päta so značkou, počítadlo B; offline = CSP bez connect-src, päta so značkou
  # a overením, riadok sťahovania bez zmeny (náhrada sebou samým, počet náhrad ostáva 6).
  if [ "$TARGET" = web ]; then N_CSP="$L_CSP_WEB"; N_SELF="$L_SELF_WEB"; N_FOOT="$L_FOOT_WEB"; N_DL="$L_DL_WEB"
  else N_CSP="$L_CSP_OFF"; N_SELF="$L_SELF_OFF"; N_FOOT="$L_FOOT_OFF"; N_DL="$L_DL_ART"; fi
fi

DATA="$(mktemp "${TMPDIR:-/tmp}/sg-app-data.XXXXXX")"
TPLX="$(mktemp "${TMPDIR:-/tmp}/sg-app-tpl.XXXXXX")"
trap 'rm -f "$DATA" "$TPLX" "$OUT.tmp" "$CSP_TXT.tmp" "$LANGS_BLOCK" "$LANGS_HEADER" "$LANGS_CODES"; [ -z "$I18N_TMP" ] || rm -rf "$I18N_TMP"' EXIT
if [ "$WEBLIKE" = 1 ]; then
  # Náhrada celých riadkov (porovnanie reťazcov, nie regulárne výrazy); hodnoty cez prostredie (awk -v by menil \).
  L_CSP_ART="$L_CSP_ART" L_CSP_WEB="$N_CSP" L_SELF_ART="$L_SELF_ART" L_SELF_WEB="$N_SELF" \
  L_FOOT_ART="$L_FOOT_ART" L_FOOT_WEB="$N_FOOT" L_HEAD_WEB="$L_HEAD_WEB" \
  L_HEADER_ART="$L_HEADER_ART" L_HEADER_WEB="$L_HEADER_WEB" L_DL_ART="$L_DL_ART" L_DL_WEB="$N_DL" awk '
    BEGIN { n = 0 }
    $0 ~ /^<meta name="claude:search" content="[^"]+">$/ { print ENVIRON["L_HEAD_WEB"]; n++; next }
    $0 == ENVIRON["L_CSP_ART"]  { print ENVIRON["L_CSP_WEB"];  n++; next }
    $0 == ENVIRON["L_SELF_ART"] { print ENVIRON["L_SELF_WEB"]; n++; next }
    $0 == ENVIRON["L_FOOT_ART"] { print ENVIRON["L_FOOT_WEB"]; n++; next }
    $0 == ENVIRON["L_HEADER_ART"] { print ENVIRON["L_HEADER_WEB"]; n++; next }
    $0 == ENVIRON["L_DL_ART"]   { print ENVIRON["L_DL_WEB"];   n++; next }
    { print }
    END { if (n != 6) exit 3 }
  ' "$TPL" > "$TPLX" || { echo "STOP: náhrada riadkov šablóny ($TARGET) zlyhala" >&2; exit 1; }
else
  cp "$TPL" "$TPLX"
fi

{
  printf 'globalThis.SG_PAGE = {\n'
  printf 'target: "%s",\n' "$PAGE_TARGET"
  printf 'wasmBase64: "%s",\n' "$(base64 -i "$WASM" | tr -d '\n')"
  printf 'wasmSha256: "%s",\n' "$(shasum -a 256 "$WASM" | cut -d' ' -f1)"
  if [ "$WEBLIKE" = 1 ]; then
    printf 'sg2WasmBase64: "%s",\n' "$(base64 -i "$SG2_WASM" | tr -d '\n')"
    printf 'sg2WasmSha256: "%s",\n' "$(shasum -a 256 "$SG2_WASM" | cut -d' ' -f1)"
  fi
  printf '};\n'
} > "$DATA"

mkdir -p "$(dirname "$OUT")"
awk -v src="$SRC" -v data="$DATA" -v i18n="$I18N_INLINE" -v target="$PAGE_TARGET" -v codes="$BUILT_CODES" -v langs="$LANGS_BLOCK" '
  function inc(f,   l) { while ((getline l < f) > 0) print l; close(f) }
  function lang(c) { print "<script id=\"i18n-" c "\" type=\"application/json\">"; inc(i18n "/" c ".json"); print "</script>" }
  $0 == "//@@I18N@@"          {
    if (target == "web") { print "<script id=\"i18n-langs\" type=\"application/json\">"; inc(langs); print "</script>" }
    n = split(codes, cs, " "); for (i = 1; i <= n; i++) lang(cs[i]); next }
  $0 == "//@@KDF_JS@@"        { inc(src "/kdf.js");        next }
  $0 == "//@@IMAGE_JS@@"      { inc(src "/image.js");      next }
  $0 == "//@@SG1_JS@@"        { inc(src "/sg1.js");        next }
  $0 == "//@@SG2_JS@@"        { inc(src "/sg2.js");        next }
  $0 == "//@@STEG_JS@@"       { inc(src "/steg.js");       next }
  $0 == "//@@LOADER_JS@@"     { inc(src "/loader.js");     next }
  $0 == "//@@APP_UTIL_JS@@"   { inc(src "/app-util.js");   next }
  $0 == "//@@APP_WORKER_JS@@" { inc(src "/app-worker.js"); next }
  $0 == "//@@PAGE_DATA@@"     { inc(data);                 next }
  { print }
' "$TPLX" > "$OUT.tmp"
SIZE=$(stat -f %z "$OUT.tmp")
[ "$SIZE" -lt "$LIMIT" ] || { echo "STOP: stránka má $SIZE B (limit < 16 MiB)" >&2; exit 1; }
if [ "$TARGET" = offline ]; then
  # G1: jediné absolútne adresy = dva odkazy v päte, každý práve raz a iba v riadku offline-verify; inak žiadne http(s)://.
  [ "$(grep -cxF -- "$L_OFF_VERIFY" "$OUT.tmp")" = 1 ] || { echo "STOP: offline: riadok overenia v päte nie je práve raz" >&2; exit 1; }
  [ "$(grep -oiE 'https?://[^"<> ]*' "$OUT.tmp" | LC_ALL=C sort | tr '\n' ' ')" = "$OFFLINE_REPO $OFFLINE_SITE " ] \
    || { echo "STOP: offline súbor obsahuje inú adresu http(s):// ako $OFFLINE_SITE a $OFFLINE_REPO (každú práve raz)" >&2; exit 1; }
  if grep -vxF -- "$L_OFF_VERIFY" "$OUT.tmp" | grep -qiE 'https?://'; then echo "STOP: offline: adresa http(s):// mimo riadku overenia" >&2; exit 1; fi
  # Žiadne sieťové API (fetch, XHR, beacon, WebSocket, EventSource) – aj v komentároch.
  if grep -qE 'fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource' "$OUT.tmp"; then echo "STOP: offline súbor obsahuje sieťové API" >&2; exit 1; fi
elif grep -qiE 'https?://' "$OUT.tmp"; then echo "STOP: stránka obsahuje http:// alebo https://" >&2; exit 1; fi
if grep -q '//@@' "$OUT.tmp"; then echo "STOP: v stránke ostala značka //@@" >&2; exit 1; fi
if [ "$WEBLIKE" = 1 ]; then
  # CSP s hashmi (krok Org 03, bod 22): spúšťané inline skripty = <script id="…"> bez type; bloky text/plain
  # a application/json sa nespúšťajú. Zoznam id je pevný (iný/chýbajúci skript, atribút on…= alebo src= = STOP).
  # Navyše hash záložného zväzku modulov (SGLoader.bundle z textov mod-image/sg1/sg2/steg), ktorý stránka v hlavnom
  # vlákne vloží ako inline skript, keď sa Worker nedá spustiť. Hash = SHA-256 textu medzi <script…> a </script>.
  node - "$OUT.tmp" "$CSP_TXT.tmp" "$BUILT_CODES" <<'JS' || { echo "STOP: CSP s hashmi sa nedala zostaviť (pozri vyššie)" >&2; exit 1; }
const fs = require('node:fs'), crypto = require('node:crypto'), vm = require('node:vm');
const [file, cspOut, builtCodes] = process.argv.slice(2);
const fail = (m) => { console.error('STOP: ' + m); process.exit(1); };
let html = fs.readFileSync(file, 'utf8');
const RUN = ['kdf-src', 'loader-src', 'page-data', 'app-util', 'app-worker', 'app-ui'];
const DATA = { 'mod-image': 'text/plain', 'mod-sg1': 'text/plain', 'mod-sg2': 'text/plain', 'mod-steg': 'text/plain', 'worker-glue': 'text/plain',
  'i18n-langs': 'application/json' };
for (const c of builtCodes.split(' ')) DATA['i18n-' + c] = 'application/json';   // L1: bloky textov postavených jazykov
const opens = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
const run = [], text = {};
for (const m of html.matchAll(/<script id="([\w-]+)"( type="([\w/]+)")?>([\s\S]*?)<\/script>/g)) {
  const [, id, , type, body] = m;
  if (text[id] !== undefined) fail('skript ' + id + ' viackrát');
  text[id] = body;
  if (type === undefined) { if (!RUN.includes(id)) fail('neznámy spúšťaný skript ' + id); run.push(id); }
  else if (DATA[id] !== type) fail('neznámy blok ' + id + ' (' + type + ')');
}
if (opens.length !== Object.keys(text).length) fail('<script> mimo očakávaného tvaru');
if (run.join() !== RUN.join()) fail('spúšťané skripty ' + run.join() + ' ≠ ' + RUN.join());
const outside = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style>[\s\S]*?<\/style>/, '').replace(/<!--[\s\S]*?-->/g, '');
if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(outside)) fail('inline obsluha udalosti (on…=) – hash ju nepovolí');
if (/<[a-z][^>]*\s(src|href)\s*=\s*"?javascript:/i.test(outside)) fail('javascript: adresa');
const h = (s) => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'";
// Záložný zväzok: presne ako stránka (window.SGLoader.bundle({image, sg1, sg2, steg}) z textContent blokov).
const ctx = vm.createContext({});
vm.runInContext(text['loader-src'], ctx);
const bundle = ctx.SGLoader.bundle({ image: text['mod-image'], sg1: text['mod-sg1'], sg2: text['mod-sg2'], steg: text['mod-steg'] });
const hashes = RUN.map((id) => h(text[id])).concat([h(bundle)]);
if (new Set(hashes).size !== hashes.length) fail('zdvojený hash');
const marker = '@@SCRIPT_HASHES@@';
if (html.split(marker).length !== 2) fail('zástupný text CSP nie je práve raz');
html = html.replace(marker, () => hashes.join(' '));
const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)[1];
const scriptSrc = (csp.match(/(?:^|; )script-src ([^;]*)/) || [])[1] || '';
if (/'unsafe-inline'|'self'|@@/.test(scriptSrc) || scriptSrc.split(' ').length !== hashes.length + 1) fail('script-src: ' + scriptSrc);
fs.writeFileSync(file, html);
fs.writeFileSync(cspOut, csp + '\n');
JS
  CSP_LINE="<meta http-equiv=\"Content-Security-Policy\" content=\"$(tr -d '\n' < "$CSP_TXT.tmp")\">"
  # Kontrola výsledku webového variantu (druhá vrstva k náhrade riadkov).
  if grep -q 'claude:search' "$OUT.tmp"; then echo "STOP: webový variant obsahuje claude:search" >&2; exit 1; fi
  [ "$(grep -cxF -- "$CSP_LINE" "$OUT.tmp")" = 1 ] && [ "$(grep -c 'http-equiv="Content-Security-Policy"' "$OUT.tmp")" = 1 ] \
    || { echo "STOP: webový variant nemá práve jednu CSP s hashmi" >&2; exit 1; }
  CSP_SCRIPT="$(grep 'http-equiv="Content-Security-Policy"' "$OUT.tmp" | sed -E 's/.*script-src ([^;]*);.*/\1/')"
  if grep -q "'self'\|'unsafe-inline'\|@@SCRIPT_HASHES@@" <<<"$CSP_SCRIPT" || grep -q '@@SCRIPT_HASHES@@' "$OUT.tmp"; then
    echo "STOP: CSP webu obsahuje 'self' alebo 'unsafe-inline' v script-src alebo zástupný text" >&2; exit 1
  fi
  if [ "$TARGET" = web ]; then
  # connect-src práve raz a presne 'self' (krok Org 07); jediný fetch v stránke = riadok počítadla B.
  [ "$(grep 'http-equiv="Content-Security-Policy"' "$OUT.tmp" | grep -o "connect-src [^;\"]*")" = "connect-src 'self'" ] || { echo "STOP: CSP webu nemá práve jedno connect-src 'self'" >&2; exit 1; }
  [ "$(grep -c 'fetch' "$OUT.tmp")" = 1 ] && [ "$(grep -cxF -- "$(printf '%s\n' "$L_DL_WEB" | tail -n 1)" "$OUT.tmp")" = 1 ] \
    || { echo "STOP: webový variant nemá práve jeden fetch počítadla B" >&2; exit 1; }
  if grep -q 'ui\.footer\.offline' "$OUT.tmp"; then echo "STOP: webový variant obsahuje kľúč ui.footer.offline*" >&2; exit 1; fi
  else
  # Offline (G1): CSP bez connect-src a riadok sťahovania presne raz ako v artefakte; texty overenia vo všetkých jazykoch.
  if grep 'http-equiv="Content-Security-Policy"' "$OUT.tmp" | grep -q 'connect-src'; then echo "STOP: offline CSP obsahuje connect-src" >&2; exit 1; fi
  [ "$(grep -cxF -- "$L_DL_ART" "$OUT.tmp")" = 1 ] || { echo "STOP: offline: riadok sťahovania nie je práve raz" >&2; exit 1; }
  [ "$(grep -c '^  "ui\.footer\.offlineVerify": ' "$OUT.tmp")" = "$(wc -w <<<"$BUILT_CODES" | tr -d ' ')" ] || { echo "STOP: offline: text ui.footer.offlineVerify nie je v každom jazyku" >&2; exit 1; }
  fi
  [ "$(grep -c "<div id=\"build-mark\" data-i18n=\"ui.footer.buildMark\" data-version=\"$WEB_VERSION\"></div>" "$OUT.tmp")" = 1 ] || { echo "STOP: chýba značka zostavy" >&2; exit 1; }
  [ "$(grep -c 'id="i18n-en"' "$OUT.tmp")" = 1 ] && [ "$(grep -c 'id="lang-en"' "$OUT.tmp")" = 1 ] \
    || { echo "STOP: webový variant nemá texty en alebo prepínač jazyka" >&2; exit 1; }
  # L1: presne postavené jazyky – blok i18n-langs raz, každý jazyk práve raz blok textov aj tlačidlo, žiadny iný.
  [ "$(grep -c 'id="i18n-langs"' "$OUT.tmp")" = 1 ] || { echo "STOP: webový variant nemá práve jeden blok i18n-langs" >&2; exit 1; }
  [ "$(grep -oE 'id="i18n-[a-z]{2}"' "$OUT.tmp" | sed -E 's/id="i18n-(..)"/\1/' | tr '\n' ' ' | sed 's/ $//')" = "$BUILT_CODES" ] \
    && [ "$(grep -oE 'id="lang-[a-z]{2}"' "$OUT.tmp" | sed -E 's/id="lang-(..)"/\1/' | tr '\n' ' ' | sed 's/ $//')" = "$BUILT_CODES" ] \
    || { echo "STOP: bloky textov alebo tlačidlá jazykov ≠ postavené jazyky ($BUILT_CODES)" >&2; exit 1; }
else
  # Artefakt: iba sk, bez prepínača jazyka.
  if grep -qE 'id="(i18n-en|lang-sk|lang-en|build-mark)"' "$OUT.tmp"; then echo "STOP: artefakt obsahuje en, prepínač alebo značku" >&2; exit 1; fi
  # Krok Org 07: artefakt nikdy neodosiela počítadlo (žiadny fetch, CSP bez connect-src).
  if grep -q 'fetch\|connect-src' "$OUT.tmp"; then echo "STOP: artefakt obsahuje fetch alebo connect-src" >&2; exit 1; fi
fi
SIZE=$(stat -f %z "$OUT.tmp")
if [ "$TARGET" = web ]; then mv "$CSP_TXT.tmp" "$CSP_TXT"; else rm -f "$CSP_TXT.tmp"; fi
mv "$OUT.tmp" "$OUT"
echo "OK: $OUT ($SIZE B)"
shasum -a 256 "$OUT"
