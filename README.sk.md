# Steganosaurus

Steganosaurus zašifruje súbor heslom a skryje ho v obrázku PNG alebo BMP. Výsledkom je obyčajne vyzerajúce PNG;
s tým istým heslom sa súbor dá znova vybrať. Všetko beží v prehliadači – heslo, súbory ani obrázky sa nikam neodosielajú.

- Web: https://steganosaurus.org
- Tor: http://2pucybrxk7sd6jtdbfuurcpys45x7ipxg3yoh375fkjuj6755i3rirqd.onion/

English: [README.md](README.md)

## Formát SG2 v kocke

Kľúč sa z hesla odvodí funkciou **Argon2id**. Sú dva režimy:

- **Počítač** – najsilnejšia ochrana, na počítači predvolený.
- **iPhone / iPad** – ľahší výpočet, funguje aj na mobile; útočník v ňom však skúša heslá lacnejšie.

Zašifrovaný súbor (AES-256-GCM) sa skryje do najnižších bitov pixelov obrázka. SG2 mení menej hodnôt ako starší SG1 a
uprednostňuje miesta s detailmi, kde je zmena menej nápadná. Poradie pixelov závisí od hesla. Stratené heslo sa nedá
obnoviť. Obrázky z oboch režimov sú kompatibilné s aplikáciami Steganosaurus pre Mac, iPhone a iPad, ktoré zatiaľ nie
sú zverejnené.

Technické podrobnosti:

| | Počítač | iPhone / iPad |
|---|---|---|
| Argon2id (verzia 0x13, výstup 32 B) | m = 2 097 152 KiB (2 GiB), t = 1, p = 4 | m = 262 144 KiB (256 MiB), t = 1, p = 4 |

Všetko ostatné je pre oba režimy rovnaké: náhodná soľ 16 B; z výstupu Argon2id sa cez HKDF-SHA256 odvodia samostatné
kľúče na šifrovanie, poradie pixelov a dĺžku; AES-256-GCM s rozmermi obrázka ako pridruženými dátami; vkladanie
zmenami o ±1 so syndrómovo-trelisovým kódom a cenami HILL. Soľ aj dĺžka idú cez ten istý kód, na pixely s verejne
známou polohou. Režim ani formát sa do obrázka nezapisuje, preto výber skúša najprv SG2 a potom SG1, na počítači a
väčšine iPadov v oboch režimoch, na telefóne iba v režime iPhone / iPad.

Argon2id (`app/build/argon2.wasm`, zostavené z `third_party/argon2`) a vkladací kód SG2 (`app/build/sg2.wasm`,
zostavené z `app/wasm/sg2core.c`) bežia ako WebAssembly, ostatná kryptografia ide cez Web Crypto API prehliadača.

## Staršie obrázky (SG1)

Vydania do `v2026.12.20` zapisovali formát SG1. Ten má slabinu: soľ ukladá na miesta, ktoré závisia iba od rozmerov
obrázka. Kto to vie, pri mnohých obrázkoch aj bez hesla zistí, že obrázok niečo skrýva, a to aj pri veľmi malom
súbore. **Obsah ostáva zašifrovaný**, slabšie je iba ukrytie. SG2 to opravuje. Od tohto vydania aplikácia zapisuje iba
SG2 a SG1 ďalej číta. Vydania do `v2026.12.20` obrázky SG2 neprečítajú.

Ak záleží na tom, aby si súbor nikto nevšimol, skryte ho znova týmto vydaním **do inej fotky** a starý obrázok už
nezdieľajte. Dve verzie toho istého obrázka sa dajú porovnať.

## Dá sa to odhaliť?

Áno. Vlastnú malú neurónovú sieť sme učili zvlášť na každý formát a veľkosť súboru na 500 fotkách a skúšali na 200
iných, odfotených v iné dni. Všetky fotky boli JPEG, zmenšili sa a orezali na 896 × 640. Toľko obrázkov so skrytým
súborom zachytila, keď smela neprávom označiť 5 % čistých:

| Skrytý súbor | SG1 | SG2 |
|---|---|---|
| 1 KB (asi 0,5 % kapacity) | nemerané* | 18 % |
| 1 % kapacity | nemerané* | 20 % |
| 2 % kapacity | nemerané* | 51 % |
| 5 % kapacity | 89 % | 69 % |
| 20 % kapacity | 98 % | 86 % |

\* Kontrola zameraná na známe miesta soli môže zachytiť SG1 pri každej veľkosti súboru.

Nenašli sme veľkosť, pri ktorej by sieť iba hádala. Čísla sú približné, väčšina sa môže líšiť asi o 10 percentuálnych
bodov. Skúška sieti pomáhala, lebo poznala zdroj fotiek aj veľkosť súboru. Na druhej strane bola malá a učila sa na
málo fotkách, takže lepšia sieť môže zachytiť viac. Použite fotku s detailmi, čo najmenší súbor, najviac asi 1 %
kapacity, a fotky, ktoré boli JPEG, najprv zmenšite. Ani potom to nie je záruka.

## Ako overiť, že web beží z tohto zdroja

Stránka aplikácie https://steganosaurus.org/app/ je jeden samostatný súbor HTML (všetky skripty, texty aj oba moduly
WebAssembly sú vložené). Jej SHA-256 sa musí zhodovať s reprodukovateľným buildom z tohto repozitára:

```
curl -s https://steganosaurus.org/app/ | shasum -a 256      # Linux: sha256sum
```

Očakávaná hodnota pre vydanie `v2026.12.28`: `50d0d9c7e4cd96db0a5378c4a985a10aad33dae2b26d8e645dbde9e2bf450d41` (pozri `SHA256SUMS.txt`).

Vlastný build z čistého klonu:

```
bash build.sh app                  # → app/dist/steganosaurus-web.html a jeho SHA-256
bash build.sh offline              # → app/dist/steganosaurus-offline.html (pozri Offline verzia)
shasum -a 256 -c SHA256SUMS.txt    # stránka aplikácie, offline súbor a oba moduly .wasm
```

`build.sh app` potrebuje iba `bash`, `node` a bežné nástroje macOS (`shasum`, `base64`, `awk`, `stat`). Skripty buildu
používajú voľby BSD/macOS (`stat -f`); build na Linuxe nie je otestovaný.

Voliteľne prestavba oboch modulov WebAssembly, `argon2.wasm` z `third_party/argon2` a `sg2.wasm` z `app/wasm/sg2core.c`
(treba clang s cieľmi `wasm32-wasip1` a `wasm32-unknown-unknown`, `wasm-ld` a wasi-libc):

```
bash build.sh wasm                 # prepíše app/build/argon2.wasm a app/build/sg2.wasm
git diff --exit-code app/build/ && shasum -a 256 -c SHA256SUMS.txt
```

Oba moduly sa 2026-12-27 podarilo zostaviť bajtovo zhodne s: macOS 27.3.1 (Apple Silicon), Apple clang 21.0.0
(clang-2100.5.3.3), Homebrew LLD 23.1.7, Homebrew wasi-libc 34, Node.js v26.15.0. Stránka aplikácie a offline súbor
vydania `v2026.12.28` boli 2026-12-28 zostavené z čistého klonu bajtovo zhodne s Node.js v26.15.0.

## Offline verzia

Aplikácia je aj ako jeden súbor HTML, `steganosaurus-offline.html`, priložený k
[vydaniam (Releases)](https://github.com/Zahorone/Steganosaurus/releases) tohto repozitára. Stiahnite ho a otvorte
v prehliadači priamo z disku: netreba internet, server ani inštaláciu a dá sa ďalej poslať ako každý iný súbor. Je to tá
istá aplikácia ako https://steganosaurus.org/app/, ibaže sa nikam nepripája (jej Content-Security-Policy nemá
`connect-src`, takže počítadlo stiahnutí sa neodosiela) a v päte odkazuje na web a na tento repozitár.

Upravenú kópiu môže ďalej poslať ktokoľvek, preto súbor pred použitím overte. Jeho SHA-256 musí byť rovnaké ako vo
vydaní, v `SHA256SUMS.txt` a na stránke Kontakt https://steganosaurus.org/kontakt/:

```
shasum -a 256 steganosaurus-offline.html     # Linux: sha256sum; Windows: certutil -hashfile steganosaurus-offline.html SHA256
```

Očakávaná hodnota: `08645a4c5b46f96b55a345a2e110d718a04d74fffc6000a6ae819c4b29fba6fb`. Súbor je výstup buildu a v gite nie je; postavte ho príkazom
`bash build.sh offline` a porovnajte.

Súbor je aj podpísaný programom [minisign](https://jedisct1.github.io/minisign/), dvoma kľúčmi: vo vydaní je
`steganosaurus-offline.html.minisig2` (minisign 2, postkvantový SLH-DSA) a `steganosaurus-offline.html.minisig`
(Ed25519, pre starší minisign 0.x). Verejné kľúče `minisign2.pub` a `minisign.pub` sú v tomto repozitári a na stránke
Kontakt. Súbor a podpis dajte do jedného priečinka a spustite:

```
minisign -Vm steganosaurus-offline.html -p minisign2.pub     # minisign 2
minisign -Vm steganosaurus-offline.html -p minisign.pub      # minisign 0.x
```

Platný podpis vypíše `Signature and comment signature verified` a trusted comment
`steganosaurus-offline.html <vydanie> sha256:<SHA-256>`.

Obmedzenia:

- Režim Počítač potrebuje veľa pamäte (Argon2id s 2 GiB); na telefónoch web ponúka iba režim iPhone / iPad.
- Na iPhone sa súbor HTML otvorený z aplikácie Súbory nespustí; tam použite https://steganosaurus.org.

## Build a testy

```
bash build.sh app     # stránka aplikácie (app/dist/)
bash build.sh offline # offline súbor (app/dist/steganosaurus-offline.html)
bash build.sh site    # web okolo aplikácie (site/: úvod, súkromie, kontakt, 404 vo všetkých jazykoch)
bash build.sh test    # node --test v app/ a v koreni repozitára
```

Netreba balíky ani `npm install`, stačí Node.js a bežné nástroje macOS uvedené vyššie. V repozitári sú testy, ktoré
bežia bez súkromných častí projektu. Nie sú tu napríklad: testy nezverejneného variantu aplikácie, testy,
ktoré potrebujú testovacie vektory a pomocné programy (nezverejneného) jadra Mac/iPhone, a testy servera a nasadenia
v Dockeri. Štyri zahrnuté testy sa preskočia: tri potrebujú súkromný cieľ nasadenia, jeden nezverejnený variant aplikácie.

## Štruktúra

```
app/              aplikácia (jedna stránka HTML): src/ moduly JavaScript a šablóna, i18n/ texty,
                  wasm/ zdroje C modulov WebAssembly (kód SG2, väzba Argon2), build/ argon2.wasm a sg2.wasm,
                  scripts/ build, tests/
web/              web okolo aplikácie: šablóny, texty po jazykoch, ikony, robots.txt, security.txt
scripts/          build site/ (build_site.sh, build_site.mjs)
counter/          služba počítadla (Node.js bez balíkov)
deploy/           nastavenie nginx a Docker Compose, skripty nasadenia (vlastný server s nginx a Let's Encrypt;
                  deploy/target.env.example), onion služba Tor (deploy/onion/)
tests/            testy webu a počítadla
third_party/argon2/  referenčná implementácia Argon2 bez zmeny (LICENSE, SHA256SUMS)
build.sh          príkazy buildu a testov tohto repozitára
minisign2.pub, minisign.pub  verejné kľúče podpisov offline súboru
```

## Nasadenie

`deploy/` obsahuje nastavenie ostrého servera: kontajner `steganosaurus-web` (nginx s bezpečnostnými hlavičkami),
kontajner počítadla a vstupný nginx `steganosaurus-edge` s Let's Encrypt (`compose.edge.yaml`, `edge/`). Cieľ sa nastaví
v `deploy/target.env` (kópia `deploy/target.env.example`); `deploy.sh` nahrá nové vydanie, `rollback.sh` prepne späť,
`check_live.sh` a `server_check.sh` iba kontrolujú. Jednorazová príprava servera a jeho prevádzkový postup nie sú súčasťou
tohto repozitára.

Onion služba Tor je tor na hostiteľovi, nie v Dockeri (`deploy/onion/steganosaurus.torrc`). Jej `HiddenServicePort`
smeruje na samostatný server blok nginx na `127.0.0.1:8082`, ktorý ignoruje `X-Real-IP`, takže všetci návštevníci cez
onion majú spoločný limit požiadaviek. Kľúč služby sa zálohuje mimo servera.

## Súkromie

Aplikácia neodosiela heslo, súbor ani obrázok. Web nepoužíva cookies, nič neukladá v prehliadači a nič nenačítava
z iných serverov. Počítajú sa iba dva súčty, oba verejne na úvodnej stránke:

- **A – návštevy:** z prístupového logu webového servera, ktorý neobsahuje IP adresu, User-Agent ani presný čas.
- **B – stiahnuté súbory:** po kliknutí na *Stiahnuť súbor* v časti *Overiť a vybrať* aplikácia odošle prázdnu požiadavku
  s jediným údajom `op=extract` (`POST /api/count`). Nič iné sa neposiela ani neukladá.

Vstupný server (reverzná proxy) zapisuje iba chybové a zablokované požiadavky s IP adresou, časom a adresou požiadavky
na automatické blokovanie útokov a riešenie porúch; najneskôr po 8 dňoch sa zmažú, v automatických zálohách servera
môžu ostať ešte najviac 10 dní. Podrobne: https://steganosaurus.org/sukromie/

## Podpora

Steganosaurus je zadarmo, bez reklám a bez sledovania; ak vám pomáha, môžete ho podporiť cez Buy Me a Coffee: https://buymeacoffee.com/peterdelac

## Bezpečnosť

Bezpečnostné nedostatky hláste súkromne – pozri [SECURITY.md](SECURITY.md).

## Licencia

Steganosaurus je pod licenciou GNU Affero General Public License v3.0 alebo novšou (AGPL-3.0-or-later), pozri
[LICENSE](LICENSE). `third_party/argon2` je referenčná implementácia Argon2 pod licenciou CC0 1.0 alebo Apache License 2.0
(podľa vašej voľby), pozri [third_party/argon2/LICENSE](third_party/argon2/LICENSE).
