// Zostaví site/ zo web/ (šablóny + texty po jazykoch) a aplikácie. Node bez balíkov.
// Fail-closed: akákoľvek chyba → nič sa nezapíše do výstupu, kód 1.
// Premenné prostredia (pre testy): SITE_OUT (predvolene site), SITE_WEB (web), SITE_APP (../SteganosaurusWeb/dist/steganosaurus-web.html),
// SITE_NGINX (deploy/nginx.conf – iba kontrola/zápis generovanej časti jazykov).
// Krok 08: APP_DIR (predvolene ../SteganosaurusWeb) – priečinok aplikácie pre predvolené SITE_APP (verejný repozitár: app).
// Krok L1: jazyky z JEDNÉHO zdroja – web/langs.json ([{code, name, locale, dir, live, reviewed, match}]). BUILD_LANGS=all postaví všetky
// (lokálny náhľad), inak (nenastavené alebo live) iba live: true. Aplikácia (SITE_APP) musí mať v bloku i18n-langs presne
// postavené jazyky. Generovaná časť deploy/nginx.conf (mapy jazykov) musí zodpovedať langs.json (inak chyba);
// `node scripts/build_site.mjs --nginx` ju prepíše a skončí (site/ sa nemení).
// Krok T2: riadok „Aj cez Tor“ v pätičke stránok webu (domov, súkromie, kontakt) z ONION_HOST v deploy/target.env priečinka
// projektu – vždy tento súbor, nie TARGET_ENV (ONION_HOST je iba v režime edge; site/ tak nezávisí od zvoleného cieľa
// a kontrolný build v deploy.sh číta ten istý súbor). SITE_ONION_HOST (pre testy; aj prázdne) súbor nahradí.
// Prázdne/chýbajúce ONION_HOST alebo chýbajúci súbor → riadok sa nevygeneruje; neplatná hodnota → chyba buildu.
// Krok G1: odkaz „GitHub“ v pätičke (route.github) a na Kontakte sekcia Offline verzia so SHA-256 offline súboru
// <APP_DIR>/dist/steganosaurus-offline.html, ktoré build vypočíta zo súboru (nikdy ručne). Chýbajúci súbor alebo súbor,
// ktorý nie je offline variant (bez riadku id="offline-verify", so connect-src alebo fetch) → chyba buildu.
// Krok S1: náhľad pri zdieľaní – og:site_name, og:url (= canonical, tá istá premenná), og:image (absolútna URL z ORIGIN, aj na
// onione – iba meta pre crawlery), og:image:width/height/alt (meta.ogImageAlt), twitter:card, twitter:site. Blok ide cez head_extra
// (ako canonical/hreflang), takže 404 (head_extra '') ho nemá. Odkaz „X“ v pätičke (route.x). Obrázok assets/og-image.jpg sa kopíruje.
// Krok N1: odkaz „Mastodon“ v pätičke hneď za X (route.mastodon); rel="me" (overenie profilu Mastodonom) má iba tento odkaz.
// Krok P1: Kontakt (sekcia Offline verzia) ukáže dva verejné kľúče minisign, ktorými vlastník podpisuje offline súbor –
// minisign 2 (SLH-DSA, kľúč U0…) a starší Ed25519 (RW…). Build ich číta zo súborov <MINISIGN_DIR>/minisign2.pub
// a minisign.pub (predvolene docs/; verejný repozitár: koreň), nikdy ručne. Chýbajúci súbor alebo iný tvar (presne dva
// riadky „untrusted comment: minisign2 public key <ID>“ / „minisign public key <ID>“ + kľúč U0… / RW…) → chyba buildu.
import { readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, existsSync, copyFileSync, statSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, process.env.SITE_OUT || 'site');
const WEB = resolve(ROOT, process.env.SITE_WEB || 'web');
const APP = resolve(ROOT, process.env.SITE_APP || join(process.env.APP_DIR || '../SteganosaurusWeb', 'dist/steganosaurus-web.html'));
const OFFLINE = resolve(ROOT, join(process.env.APP_DIR || '../SteganosaurusWeb', 'dist/steganosaurus-offline.html'));
const GITHUB = 'https://github.com/Zahorone/Steganosaurus';
const X = 'https://x.com/SteganosaurusX';
const MASTODON = 'https://mastodon.social/@Steganosaurus';
const X_HANDLE = '@SteganosaurusX';
const NGINX = resolve(ROOT, process.env.SITE_NGINX || 'deploy/nginx.conf');
const MODE = process.env.BUILD_LANGS || 'live';
const ORIGIN = 'https://steganosaurus.org';
const OG_IMAGE = `${ORIGIN}/assets/og-image.jpg`;   // = web/assets/og-image.jpg, 1200 × 630
const TARGET = join(ROOT, 'deploy/target.env');
const ONION_RE = /^[a-z2-7]{56}\.onion$/;   // = deploy/_common.sh
const TOR_DOWNLOAD = 'https://www.torproject.org/download/';
const KEY_DIR = resolve(ROOT, process.env.MINISIGN_DIR || '.');
// P1: tvar verejných kľúčov minisign (súkromný kľúč má „secret key“ v komentári a iný obsah → odmietne sa).
const MINISIGN_KEYS = [
  { file: 'minisign2.pub', comment: /^untrusted comment: minisign2 public key [0-9A-F]{16}$/, key: /^U0[A-Za-z0-9+/]{54}$/ },
  { file: 'minisign.pub', comment: /^untrusted comment: minisign public key [0-9A-F]{16}$/, key: /^RW[A-Za-z0-9+/]{54}$/ },
];

class BuildError extends Error {}
const fail = (m) => { throw new BuildError(m); };

const read = (p) => {
  if (!existsSync(p)) fail(`chýba súbor ${p}`);
  return readFileSync(p);
};
const readText = (p) => read(p).toString('utf8');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Stránky: id, cesta SK (pevná), šablóna. Ostatné jazyky: /<kód>/, /<kód>/privacy/, /<kód>/contact/ (anglické mená, ASCII).
const PAGES = [
  { id: 'home', sk: '/', rest: '', tpl: 'home.html' },
  { id: 'privacy', sk: '/sukromie/', rest: 'privacy/', tpl: 'privacy.html' },
  { id: 'contact', sk: '/kontakt/', rest: 'contact/', tpl: 'contact.html' },
];
const pathOf = (page, lang) => (lang === 'sk' ? page.sk : `/${lang}/${page.rest}`);
// Kľúče, ktoré nevkladá build, ale počítadlo (krok 07): riadok úvodnej stránky cez nginx SSI (/_stats/<jazyk>).
// Build overí tvar (každá premenná práve raz, nič iné v { }, bez <) a označí ich ako použité. L1: + oddeľovač tisícov.
const EXTERNAL = { 'home.stats': ['{visits}', '{extracts}'] };
const GROUP_KEY = 'home.stats.group';
const GROUP_SEPARATORS = [',', '.', ' ', ' ', "'", '’'];   // = counter/counter.mjs
// L1: kľúče iba prekladov (nie sk, en): kontakt – odpovedáme po anglicky alebo slovensky; súkromie – pri rozdieloch platí EN.
// L3: foot.translationNote_html (preklad s pomocou AI) sa ukáže v pätičke, kým má jazyk v langs.json reviewed: false;
// kľúč je povinný v každom preklade aj po kontrole, aby stačilo prepnúť jedno pole (sk, en ho nemajú).
const TRANSLATION_ONLY = ['contact.replyLanguages', 'privacy.translationNote_html', 'foot.translationNote_html'];
const SECURITY = '/.well-known/security.txt';
// M3b: `/` presmeruje nginx podľa Accept-Language; výslovná slovenská adresa úvodu (odkazy, canonical, hreflang sk).
const HOME_SK = '/?lang=sk';
const NGINX_BEGIN = '    # BEGIN jazyky';
const NGINX_END = '    # END jazyky';

/** G1: SHA-256 offline súboru (hex). Súbor musí byť offline variant aplikácie: práve raz riadok overenia v päte,
 *  CSP bez connect-src a žiadny fetch – inak by Kontakt zverejnil SHA iného súboru. */
function offlineSha() {
  if (!existsSync(OFFLINE) || !statSync(OFFLINE).isFile()) fail(`chýba offline súbor ${OFFLINE} (TARGET=offline bash scripts/build_app_page.sh v priečinku aplikácie)`);
  const b = readFileSync(OFFLINE), t = b.toString('utf8');
  const csp = [...t.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  if (t.split('<div id="offline-verify">').length !== 2 || csp.length !== 1 || /connect-src/.test(csp[0][1]) || /fetch/.test(t)) {
    fail(`${OFFLINE} nie je offline variant aplikácie (riadok offline-verify, CSP bez connect-src, bez fetch)`);
  }
  return createHash('sha256').update(b).digest('hex');
}

/** P1: verejné kľúče minisign zo súborov → [U0…, RW…]. Presne dva riadky (komentár, kľúč), inak chyba buildu. */
function minisignKeys() {
  return MINISIGN_KEYS.map(({ file, comment, key }) => {
    const p = join(KEY_DIR, file);
    if (!existsSync(p) || !statSync(p).isFile()) fail(`chýba verejný kľúč minisign ${p}`);
    const lines = readFileSync(p, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    if (lines.length !== 2 || !comment.test(lines[0]) || !key.test(lines[1])) fail(`${p}: nie je verejný kľúč minisign v očakávanom tvare`);
    return lines[1];
  });
}

/** ONION_HOST: SITE_ONION_HOST, inak posledný riadok ONION_HOST= v deploy/target.env (ako _common.sh); '' = bez riadku. */
function loadOnion() {
  let v;
  if (process.env.SITE_ONION_HOST !== undefined) v = process.env.SITE_ONION_HOST;
  else if (!existsSync(TARGET)) v = '';
  else {
    const m = readText(TARGET).split('\n').filter((l) => l.startsWith('ONION_HOST='));
    v = m.length ? m[m.length - 1].slice('ONION_HOST='.length) : '';
  }
  if (v !== '' && !ONION_RE.test(v)) fail(`ONION_HOST je neplatný (prázdne alebo 56 znakov a-z2-7 + .onion): ${JSON.stringify(v.slice(0, 80))}`);
  return v;
}

/** web/langs.json: presné polia, kódy ^[a-z]{2}$, predpony match jedinečné, sk prvý a en druhý (oba live). */
function loadLangs() {
  let list;
  try { list = JSON.parse(readText(join(WEB, 'langs.json'))); } catch (e) { fail(`langs.json: ${e.message}`); }
  if (!Array.isArray(list) || list.length < 2) fail('langs.json: nie je pole aspoň dvoch jazykov');
  const FIELDS = 'code,name,locale,dir,live,reviewed,match';
  const codes = new Set(), prefixes = new Set();
  for (const l of list) {
    if (!l || typeof l !== 'object' || Array.isArray(l) || Object.keys(l).join() !== FIELDS) fail(`langs.json: položka nemá presne polia ${FIELDS}`);
    if (typeof l.code !== 'string' || !/^[a-z]{2}$/.test(l.code) || codes.has(l.code)) fail(`langs.json: neplatný alebo zdvojený kód ${l.code}`);
    codes.add(l.code);
    if (typeof l.name !== 'string' || !l.name.trim() || /[<>&"'\u0000-\u001f]/.test(l.name)) fail(`langs.json: neplatný názov ${l.code}`);
    if (typeof l.locale !== 'string' || !/^[a-z]{2}_[A-Z]{2}$/.test(l.locale)) fail(`langs.json: neplatné locale ${l.code}`);
    if (l.dir !== 'ltr' && l.dir !== 'rtl') fail(`langs.json: neplatný dir ${l.code}`);
    if (typeof l.live !== 'boolean') fail(`langs.json: live nie je true/false ${l.code}`);
    if (typeof l.reviewed !== 'boolean') fail(`langs.json: reviewed nie je true/false ${l.code}`);
    if (!Array.isArray(l.match) || !l.match.length) fail(`langs.json: chýba match ${l.code}`);
    for (const m of l.match) {
      if (typeof m !== 'string' || !/^[a-z]{2,3}$/.test(m) || prefixes.has(m)) fail(`langs.json: neplatný match ${l.code}`);
      prefixes.add(m);
    }
  }
  if (list[0].code !== 'sk' || list[1].code !== 'en' || !list[0].live || !list[1].live) fail('langs.json: prvý musí byť sk, druhý en, oba live');
  if (!list[0].reviewed || !list[1].reviewed) fail('langs.json: sk a en musia mať reviewed: true');
  return list;
}

/** Generovaná časť nginx.conf (http): prvý jazyk Accept-Language → kód ($sg_al, inak en) a ?lang= → kód ($sg_arg, inak prázdne). */
function nginxBlock(langs) {
  const L = [];
  L.push(`${NGINX_BEGIN} – GENEROVANÉ z web/langs.json (node scripts/build_site.mjs --nginx); needitovať ručne.`);
  L.push('    # Všetky jazyky zoznamu (aj nie live): či sa na jazyk presmeruje, rozhodne existencia jeho úvodu v site/ (location = /index.html).');
  L.push('    map $http_accept_language $sg_al {');
  L.push('        default en;');
  for (const l of langs) L.push(`        "~*^\\s*(?:${l.match.join('|')})(?![a-z])" ${l.code};`);
  L.push('    }');
  L.push('    map $arg_lang $sg_arg {');
  L.push('        default "";');
  for (const l of langs) L.push(`        "~*^${l.code}$" ${l.code};`);
  L.push('    }');
  L.push(NGINX_END);
  return L.join('\n');
}
function nginxRegion(text) {
  const a = text.indexOf(NGINX_BEGIN), b = text.indexOf(NGINX_END);
  if (a < 0 || b < a || text.indexOf(NGINX_BEGIN, a + 1) >= 0 || text.indexOf(NGINX_END, b + 1) >= 0) fail(`${NGINX}: chýba práve jedna generovaná časť jazykov`);
  return { a, b: b + NGINX_END.length };
}

function build(tmp) {
  const LANGS = loadLangs();
  if (MODE !== 'live' && MODE !== 'all') fail(`BUILD_LANGS=${MODE} (povolené: all, live alebo nenastavené)`);
  const BUILT = LANGS.filter((l) => MODE === 'all' || l.live);
  const CODES = BUILT.map((l) => l.code);
  const ONION = loadOnion();
  const OFFLINE_SHA = offlineSha();
  const [MINISIGN2_PUB, MINISIGN_PUB] = minisignKeys();

  // --- nginx: generovaná časť musí zodpovedať langs.json (všetky jazyky) ---
  {
    const t = readText(NGINX), { a, b } = nginxRegion(t);
    if (t.slice(a, b) !== nginxBlock(LANGS)) fail(`${NGINX}: mapy jazykov nezodpovedajú web/langs.json (spusti: node scripts/build_site.mjs --nginx)`);
  }

  // --- texty: všetky jazyky zoznamu (aj nie live), žiadny súbor navyše ---
  const texts = {};
  for (const f of readdirSync(join(WEB, 'texts'))) {
    const m = /^([a-z]{2})\.json$/.exec(f);
    if (!m || !LANGS.some((l) => l.code === m[1])) fail(`texts/${f}: jazyk mimo web/langs.json`);
  }
  for (const { code: l } of LANGS) {
    let j;
    try { j = JSON.parse(readText(join(WEB, 'texts', `${l}.json`))); } catch (e) { fail(`texts/${l}.json: ${e.message}`); }
    for (const [k, v] of Object.entries(j)) {
      if (k === GROUP_KEY) { if (!GROUP_SEPARATORS.includes(v)) fail(`texts/${l}.json: ${GROUP_KEY} nie je povolený oddeľovač tisícov`); continue; }
      if (typeof v !== 'string' || v.trim() === '') fail(`texts/${l}.json: prázdny alebo nie text: ${k}`);
    }
    texts[l] = j;
  }
  // T2: foot.onion má práve raz {{onion}} a inak nič v {}, <>; foot.onionBrowser bez {}, <>. Kontrola aj pri prázdnom ONION_HOST.
  for (const { code: l } of LANGS) {
    const o = texts[l]['foot.onion'], b = texts[l]['foot.onionBrowser'];
    if (o === undefined || b === undefined) fail(`chýba kľúč foot.onion alebo foot.onionBrowser (${l})`);
    if (o.split('{{onion}}').length !== 2 || /[{}<>]/.test(o.replace('{{onion}}', ''))) fail(`foot.onion (${l}): {{onion}} nie je práve raz alebo nepovolený znak`);
    if (/[{}<>]/.test(b)) fail(`foot.onionBrowser (${l}): nepovolený znak`);
  }
  // Kľúče mimo šablón (riadok počítadla) – vo všetkých jazykoch zoznamu, pred porovnaním so sk (presnejšie hlásenie).
  const used = Object.fromEntries(CODES.map((l) => [l, new Set([GROUP_KEY])]));   // použité kľúče samostatne pre každý jazyk
  for (const { code: l } of LANGS) for (const [k, vars] of Object.entries(EXTERNAL)) {
    const v = texts[l][k];
    if (v === undefined) fail(`chýba kľúč ${k} (${l})`);
    for (const x of vars) if (v.split(x).length !== 2) fail(`${k} (${l}): ${x} nie je práve raz`);
    if (/[{}<>]/.test(vars.reduce((s, x) => s.replace(x, ''), v))) fail(`${k} (${l}): nepovolený znak alebo premenná`);
    if (used[l]) used[l].add(k);
  }
  // Rovnaké kľúče ako sk (preklady navyše TRANSLATION_ONLY) a rovnaké premenné {{…}}, {…} a odkazy href v každom kľúči.
  const marks = (v) => [...v.matchAll(/\{\{[^}]*\}\}|\{[^{}]*\}|href="[^"]*"/g)].map((m) => m[0]).sort().join(' ');
  const base = Object.keys(texts.sk);
  for (const k of TRANSLATION_ONLY) if (k in texts.sk || k in texts.en) fail(`kľúč ${k} patrí iba prekladom (nie sk, en)`);
  for (const { code: l } of LANGS) {
    const want = new Set(['sk', 'en'].includes(l) ? base : [...base, ...TRANSLATION_ONLY]);
    for (const k of want) if (!(k in texts[l])) fail(`kľúč ${k} chýba v ${l}.json`);
    for (const k of Object.keys(texts[l])) if (!want.has(k)) fail(`kľúč ${k} navyše v ${l}.json (nie je v sk.json)`);
    for (const k of base) if (k !== GROUP_KEY && marks(texts[l][k]) !== marks(texts.sk[k])) fail(`${k} (${l}): iné premenné alebo odkazy ako sk.json`);
  }

  const tpl = (name) => readText(join(WEB, 'templates', name));
  const langOf = (code) => LANGS.find((l) => l.code === code);

  const routes = (lang) => ({
    'route.home': lang === 'sk' ? HOME_SK : `/${lang}/`,
    'route.privacy': pathOf(PAGES[1], lang),
    'route.contact': pathOf(PAGES[2], lang),
    'route.app': `/app/?lang=${lang}`,
    'route.security': SECURITY,
    'route.privacyEn': pathOf(PAGES[1], 'en'),
    'route.github': GITHUB,
    'route.x': X,
    'route.mastodon': MASTODON,
    'route.releases': `${GITHUB}/releases`,
  });
  const pageHref = (page, lang) => (page.id === 'home' && lang === 'sk' ? HOME_SK : pathOf(page, lang));

  // Dosadí {{kľúč}} z kontextu: texty (escapované, okrem kľúčov *_html) a premenné (surové).
  function render(template, lang, vars, what) {
    const t = texts[lang];
    return template.replace(/\{\{([A-Za-z0-9_.\-]+)\}\}/g, (m, key) => {
      if (key in vars) return vars[key];
      if (key in t) {
        used[lang].add(key);
        let v = t[key];
        v = v.replace(/\{\{(route\.[A-Za-z]+)\}\}/g, (mm, rk) => {
          if (!(rk in vars)) fail(`${what}: neznáma cesta ${rk} v texte ${key}`);
          return vars[rk];
        });
        return key.endsWith('_html') ? v : esc(v);
      }
      return fail(`${what}: neznámy kľúč ${key}`);
    });
  }
  const textOf = (lang, key) => { if (!(key in texts[lang])) fail(`chýba kľúč ${key} (${lang})`); used[lang].add(key); return texts[lang][key]; };
  const htmlDir = (lang) => (langOf(lang).dir === 'rtl' ? ' dir="rtl"' : '');
  const translated = (lang) => lang !== 'sk' && lang !== 'en';

  const write = (rel, data) => {
    const p = join(tmp, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, data);
  };

  const L = { layout: tpl('layout.html'), header: tpl('header.html'), header404: tpl('header-404.html'), footer: tpl('footer.html') };

  // Prepínač jazyka (L1, bez skriptov): odkazy na tú istú stránku v každom postavenom jazyku, natívny názov,
  // lang + hreflang (+ dir pri RTL) na každom odkaze, aktuálny jazyk aria-current="page".
  const langSwitch = (page, lang) =>
    `  <nav class="langs" aria-label="${esc(textOf(lang, 'nav.langs'))}">\n` +
    BUILT.map((l) => `    <a href="${pageHref(page, l.code)}" hreflang="${l.code}" lang="${l.code}"` +
      `${l.dir === 'rtl' ? ' dir="rtl"' : ''}${l.code === lang ? ' aria-current="page"' : ''}>${esc(l.name)}</a>\n`).join('') +
    '  </nav>\n';

  for (const page of PAGES) {
    for (const lang of CODES) {
      const path = pathOf(page, lang);
      const vars = { ...routes(lang), lang, locale: langOf(lang).locale, html_dir: htmlDir(lang), lang_switch: langSwitch(page, lang), offline_sha: OFFLINE_SHA,
        minisign2_pub: MINISIGN2_PUB, minisign_pub: MINISIGN_PUB };
      for (const p of PAGES) vars[`cur.${p.id}`] = p.id === page.id ? ' aria-current="page"' : '';
      const what = `${page.id}/${lang}`;
      vars.contact_reply = translated(lang) && page.id === 'contact' ? `\n<p>${esc(textOf(lang, 'contact.replyLanguages'))}</p>` : '';
      vars.privacy_note = translated(lang) && page.id === 'privacy'
        ? `\n<p class="muted">${render('{{privacy.translationNote_html}}', lang, vars, what)}</p>` : '';
      const note = translated(lang) ? render('{{foot.translationNote_html}}', lang, vars, what) : '';   // kľúč je použitý aj pri reviewed
      vars.translation_note = note && !langOf(lang).reviewed ? `\n  <p>${note}</p>` : '';
      // T2: adresa ako text (nie odkaz), dir="ltr" izoluje LTR adresu v RTL; kľúče sú použité aj bez ONION_HOST.
      const onionText = textOf(lang, 'foot.onion'), onionBrowser = textOf(lang, 'foot.onionBrowser');
      vars.onion_line = ONION ? `\n  <p>${esc(onionText).replace('{{onion}}', `<code class="onion" dir="ltr" translate="no">${ONION}</code>`)}` +
        ` · <a href="${TOR_DOWNLOAD}">${esc(onionBrowser)}</a></p>` : '';
      const content = render(tpl(page.tpl), lang, vars, what);
      const header = render(L.header, lang, vars, what);
      const footer = render(L.footer, lang, vars, what);
      const skPath = page.id === 'home' ? HOME_SK : page.sk;
      // hreflang: všetky postavené jazyky (predvolený build = live) + x-default ako doteraz.
      const canonicalUrl = `${ORIGIN}${lang === 'sk' ? skPath : path}`;
      // S1: og:url = canonical (jedna premenná); alt v jazyku stránky.
      const headExtra =
        '<meta property="og:site_name" content="Steganosaurus">\n' +
        `<meta property="og:url" content="${esc(canonicalUrl)}">\n` +
        `<meta property="og:image" content="${OG_IMAGE}">\n` +
        '<meta property="og:image:width" content="1200">\n' +
        '<meta property="og:image:height" content="630">\n' +
        `<meta property="og:image:alt" content="${esc(textOf(lang, 'meta.ogImageAlt'))}">\n` +
        '<meta name="twitter:card" content="summary_large_image">\n' +
        `<meta name="twitter:site" content="${X_HANDLE}">\n` +
        `<link rel="canonical" href="${esc(canonicalUrl)}">\n` +
        BUILT.map((l) => `<link rel="alternate" hreflang="${l.code}" href="${ORIGIN}${pageHref(page, l.code)}">\n`).join('') +
        `<link rel="alternate" hreflang="x-default" href="${ORIGIN}${page.sk}">\n`;
      const html = render(L.layout, lang, {
        ...vars,
        meta_title: esc(textOf(lang, `${page.id}.title`)),
        meta_description: esc(textOf(lang, `${page.id}.description`)),
        head_extra: headExtra, header, content, footer,
      }, what);
      write(`${path.slice(1)}index.html`, html);
    }
  }

  // 404: SK aj EN pod sebou (všetko okrem /<kód>/… ďalších jazykov)
  {
    const v = (lang) => ({ ...routes(lang), lang, locale: langOf(lang).locale, html_dir: htmlDir(lang) });
    const sk = render(tpl('404.html'), 'sk', v('sk'), '404/sk');
    const en = render(tpl('404-en.html'), 'en', v('en'), '404/en');
    const html = render(L.layout, 'sk', {
      ...v('sk'),
      meta_title: esc(`${textOf('sk', 'notfound.h1')} · ${textOf('en', 'notfound.h1')}`),
      meta_description: esc(`${textOf('sk', 'notfound.p')} ${textOf('en', 'notfound.p')}`),
      head_extra: '', header: render(L.header404, 'sk', { brand_href: '/' }, '404'), content: `${sk}${en}`, footer: '',
    }, '404');
    write('404.html', html);
  }
  // L1: 404 pod /<kód>/… v danom jazyku (ďalšie jazyky; nginx ho vyberie podľa adresy, zvonka nedostupné).
  for (const lang of CODES.filter(translated)) {
    const v = { ...routes(lang), lang, locale: langOf(lang).locale, html_dir: htmlDir(lang) };
    const html = render(L.layout, lang, {
      ...v,
      meta_title: esc(textOf(lang, 'notfound.h1')),
      meta_description: esc(textOf(lang, 'notfound.p')),
      head_extra: '', header: render(L.header404, lang, { brand_href: `/${lang}/` }, `404/${lang}`),
      content: render(tpl('404-lang.html'), lang, v, `404/${lang}`), footer: '',
    }, `404/${lang}`);
    write(`_404/${lang}.html`, html);
  }

  // nepoužité kľúče
  for (const l of CODES) for (const k of Object.keys(texts[l])) if (!used[l].has(k)) fail(`nepoužitý kľúč ${k} (${l})`);

  // --- statické súbory ---
  const copy = (src, rel) => { const p = join(tmp, rel); mkdirSync(dirname(p), { recursive: true }); copyFileSync(src, p); };
  for (const [src, dst] of [
    ['assets/site.css', 'assets/site.css'],
    ['assets/icon-192.png', 'assets/icon-192.png'],
    ['assets/og-image.jpg', 'assets/og-image.jpg'],   // S1
    ['assets/apple-touch-icon.png', 'assets/apple-touch-icon.png'],
    ['assets/favicon.ico', 'favicon.ico'],
    ['robots.txt', 'robots.txt'],
    ['security.txt', '.well-known/security.txt'],
  ]) {
    const s = join(WEB, src);
    if (!existsSync(s) || !statSync(s).isFile()) fail(`chýba ${s}`);
    copy(s, dst);
  }
  if (!existsSync(APP)) fail(`chýba aplikácia ${APP}`);
  // L1: aplikácia musí mať presne postavené jazyky (blok i18n-langs = langs.json bez locale a live).
  {
    const m = [...readText(APP).matchAll(/<script id="i18n-langs" type="application\/json">\n([^\n]*)\n<\/script>/g)];
    if (m.length !== 1) fail(`aplikácia ${APP}: chýba práve jeden blok i18n-langs`);
    const want = JSON.stringify(BUILT.map(({ code, name, dir, match }) => ({ code, name, dir, match })));
    if (m[0][1] !== want) fail(`aplikácia má iné jazyky ako tento build (BUILD_LANGS=${MODE}): postav ju s tým istým BUILD_LANGS`);
  }
  copy(APP, 'app/index.html');

  // --- kontrola výstupu ---
  const walk = (d, acc = []) => {
    for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, acc) : acc.push(p); }
    return acc;
  };
  for (const p of walk(tmp)) {
    if (!/\.(html|css|txt)$/.test(p) || p.endsWith('app/index.html')) continue;
    if (readText(p).includes('{{')) fail(`nenahradené {{…}} v ${p.slice(tmp.length + 1)}`);
  }
}

if (process.argv.includes('--nginx')) {
  try {
    const t = readText(NGINX), { a, b } = nginxRegion(t);
    writeFileSync(NGINX, t.slice(0, a) + nginxBlock(loadLangs()) + t.slice(b));
    console.log(`OK: ${NGINX} (mapy jazykov z web/langs.json)`);
    process.exit(0);
  } catch (e) {
    console.error(`CHYBA: ${e instanceof BuildError ? e.message : e.stack}`);
    process.exit(1);
  }
}

const tmp = `${OUT}.tmp-${process.pid}`;
try {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  build(tmp);
  const old = `${OUT}.old-${process.pid}`;
  const hadOld = existsSync(OUT);
  if (hadOld) renameSync(OUT, old);
  try {
    if (process.env.SITE_TEST_FAIL_SWAP === '1' || process.env.SITE_TEST_FAIL_SWAP === '2') throw new Error('simulované zlyhanie výmeny');
    renameSync(tmp, OUT);
  } catch (e) {
    // druhý rename zlyhal: pôvodný site/ sa vráti, aby nikdy nezmizol
    if (hadOld) {
      try {
        if (process.env.SITE_TEST_FAIL_SWAP === '2') throw new Error('simulované zlyhanie návratu');
        renameSync(old, OUT);
      } catch (e2) {
        // ani návrat nevyšiel: pôvodný výstup ostal v site.old-*, nesmie sa zmazať
        throw new BuildError(`výmena site/ zlyhala (${e.message}) a návrat tiež (${e2.message}); pôvodný výstup ostal v ${old}`);
      }
    }
    throw e;
  }
  rmSync(old, { recursive: true, force: true });
  console.log(`OK: ${OUT}`);
} catch (e) {
  rmSync(tmp, { recursive: true, force: true });
  console.error(`CHYBA: ${e instanceof BuildError ? e.message : e.stack}`);
  process.exit(1);
}
