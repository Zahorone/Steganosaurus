// Testy webu okolo aplikácie (krok 04). Spustenie: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, DIST_APP, EXPECTED_FILES, sha, tmp, rm, treeShas, runBuild, copyWeb, checkSite, walk } from './helpers.mjs';

const distSha = sha(readFileSync(DIST_APP));
const buildTo = (out, env = {}) => runBuild({ SITE_OUT: out, ...env });

test('build prejde a výstup spĺňa všetky kontroly', () => {
  const d = tmp(); const out = join(d, 'site');
  const r = buildTo(out);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(checkSite(out), []);
  rm(d);
});

test('dva behy buildu = rovnaké SHA-256 všetkých súborov', () => {
  const d = tmp(); const a = join(d, 'a'), b = join(d, 'b');
  assert.equal(buildTo(a).status, 0); assert.equal(buildTo(b).status, 0);
  const ta = treeShas(a), tb = treeShas(b);
  assert.equal(Object.keys(ta).length, EXPECTED_FILES.length);
  assert.deepEqual(ta, tb);
  rm(d);
});

test('site/ v projekte = čerstvý build (nikto ho needitoval ručne)', () => {
  const d = tmp(); const out = join(d, 'site');
  assert.equal(buildTo(out).status, 0);
  assert.deepEqual(treeShas(join(ROOT, 'site')), treeShas(out));
  rm(d);
});

test('site/app/index.html je bajtová kópia dist/steganosaurus-web.html', () => {
  assert.equal(sha(readFileSync(join(ROOT, 'site/app/index.html'))), distSha);
});

test('sk.json a en.json: rovnaké kľúče, žiadny prázdny text (home.stats.group = povolený oddeľovač)', () => {
  const sk = JSON.parse(readFileSync(join(ROOT, 'web/texts/sk.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(ROOT, 'web/texts/en.json'), 'utf8'));
  assert.deepEqual(Object.keys(sk).sort(), Object.keys(en).sort());
  assert.equal(sk['home.stats.group'], '\u00a0'); assert.equal(en['home.stats.group'], ',');
  for (const o of [sk, en]) for (const [k, v] of Object.entries(o)) if (k !== 'home.stats.group') assert.ok(typeof v === 'string' && v.trim() !== '', k);
});

test('žiadne {{ vo výstupe (okrem aplikácie)', () => {
  for (const f of ['index.html', 'sukromie/index.html', 'kontakt/index.html', 'en/index.html', 'en/privacy/index.html', 'en/contact/index.html', '404.html']) {
    assert.ok(!readFileSync(join(ROOT, 'site', f), 'utf8').includes('{{'), f);
  }
});

test('počítadlo: úvod a súkromie opisujú presne op=extract a verejné počty', () => {
  for (const f of ['index.html', 'en/index.html', 'sukromie/index.html', 'en/privacy/index.html']) {
    const h = readFileSync(join(ROOT, 'site', f), 'utf8');
    assert.ok(h.includes('op=extract'), f);
    assert.ok(/IP/.test(h) && /User-Agent/.test(h), f);
  }
});

test('texty: žiadna veta „nič sa neodosiela“ / „nothing is sent“ ani „Nikde sa neukladá“', () => {
  for (const l of ['sk', 'en']) {
    const raw = readFileSync(join(ROOT, `web/texts/${l}.json`), 'utf8');
    assert.ok(!/nič sa neodosiela/i.test(raw), `${l}: nič sa neodosiela`);
    assert.ok(!/nothing is sent/i.test(raw), `${l}: nothing is sent`);
    assert.ok(!/Nikde sa neukladá/i.test(raw), `${l}: Nikde sa neukladá`);
  }
});

test('texty: zakázané vety o logoch a „nič ďalšie“ (texty aj stránky v site/)', () => {
  const FORBIDDEN = [
    /keeps no access log/i, /prístupový log pre túto stránku nezapisuje/i,
    /Nothing else is counted or stored/i, /neukladá nič ďalšie/i,
  ];
  const sources = [];
  for (const l of ['sk', 'en']) sources.push([`texts/${l}.json`, readFileSync(join(ROOT, `web/texts/${l}.json`), 'utf8')]);
  for (const f of EXPECTED_FILES.filter((x) => x.endsWith('.html') && x !== 'app/index.html')) {
    sources.push([`site/${f}`, readFileSync(join(ROOT, 'site', f), 'utf8')]);
  }
  for (const [name, text] of sources) for (const re of FORBIDDEN) assert.ok(!re.test(text), `${name}: ${re}`);
});

test('06a M-1 + 06b + 06c: privacy.logs.p presne podľa schváleného textu (SK aj EN, texty aj stránky súkromia)', () => {
  const APPROVED = {
    sk: "Prístupový log samotného webu je bez IP adresy, User-Agenta a presného času a požiadavky na počítadlo (adresa /api/) do neho nezapisuje vôbec. Pred webom je vstupný server (reverzná proxy), ktorý na ochranu pred útokmi zapisuje iba chybové a zablokované požiadavky (napríklad neexistujúcu adresu, pokus o útok alebo príliš veľa požiadaviek), a to s IP adresou, časom a adresou požiadavky, bez User-Agenta. Pri poruche servera a pri niektorých odmietnutých požiadavkách (napríklad príliš veľká požiadavka) sa IP adresa, čas a adresa požiadavky zapíšu aj do jeho chybového logu. Úspešné načítania stránok a stiahnutia sa v ňom nezapisujú. Záznamy slúžia na automatické blokovanie útokov a pri riešení porúch; najneskôr po 8 dňoch sa zmažú. V automatických zálohách servera môžu ostať ešte najviac 10 dní.",
    en: "The site's own access log contains no IP address, no User-Agent and no exact time, and requests to the counter (the /api/ address) are not written to it at all. In front of the site is an entry server (reverse proxy) which, to protect against attacks, logs only failed and blocked requests (for example a non-existent address, an attack attempt or too many requests), with the IP address, time and requested address, but without the User-Agent. If the server malfunctions, and for some rejected requests (for example a request that is too large), the IP address, time and requested address are also written to its error log. Successful page loads and downloads are not written to it. These records are used to block attacks automatically and to fix malfunctions; they are deleted after 8 days at the latest. Automatic server backups may keep them for up to 10 more days.",
  };
  for (const [l, f] of [['sk', 'sukromie/index.html'], ['en', 'en/privacy/index.html']]) {
    assert.equal(JSON.parse(readFileSync(join(ROOT, `web/texts/${l}.json`), 'utf8'))['privacy.logs.p'], APPROVED[l], l);
    const h = readFileSync(join(ROOT, 'site', f), 'utf8').replaceAll('&#39;', "'").replaceAll('&quot;', '"');
    assert.ok(h.includes(`<p>${APPROVED[l]}</p>`), f);
    assert.ok(!/vrátane IP adresy, User-Agenta|including the IP address, User-Agent|po čase sa mažú|deleted after a while/.test(h), f);
  }
});

test('M3: úvod SK/EN opisuje počítač aj mobil a oba režimy, mobileSecurity hneď za memory; nikde „iba počítač“', () => {
  for (const [l, f, want] of [
    ['sk', 'index.html', ['Na počítači aj na mobile.', 'Režimy Počítač a iPhone / iPad', 'útočník v ňom však skúša heslá lacnejšie', 'Pre citlivé súbory použite režim Počítač a dlhé heslo.']],
    ['en', 'en/index.html', ['Works on computers and phones.', 'Computer and iPhone / iPad modes', 'it makes guessing passwords cheaper for an attacker', 'For sensitive files, use Computer mode and a long password.']],
  ]) {
    const t = JSON.parse(readFileSync(join(ROOT, `web/texts/${l}.json`), 'utf8'));
    const h = readFileSync(join(ROOT, 'site', f), 'utf8');
    for (const w of want) assert.ok(h.includes(w), `${f}: ${w}`);
    assert.ok(h.includes(`<li>${t['home.know.memory']}</li>\n    <li>${t['home.know.mobileSecurity']}</li>`), f);
    assert.ok(!/Iba počítačov|iba pre počítačov|Desktop browsers only|desktop browsers only|nefunguje spoľahlivo|does not work reliably/.test(h), f);
    // Krok L6: úvod bez starých názvov režimov, bez MiB/GiB a bez zmienky o aplikáciách pre Mac a iPhone.
    assert.ok(!/plný|plnom|mobilnom režime|full mode|mobile mode|MiB|GiB|Mac a iPhone|Mac and iPhone/.test(h), f);
  }
});

test('site/ má presne očakávaných 35 súborov (L4: 7 jazykov, S1: og-image.jpg)', () => {
  assert.equal(EXPECTED_FILES.length, 35);
  assert.deepEqual(walk(join(ROOT, 'site')).sort(), [...EXPECTED_FILES].sort());
});

// ---- fail-closed ----
function failClosed(name, mutate, expectRe) {
  test(`fail-closed: ${name}`, () => {
    const d = tmp(); const out = join(d, 'site'); mkdirSync(out);
    writeFileSync(join(out, 'sentinel.txt'), 'pôvodný výstup');
    const web = copyWeb();
    const env = { SITE_OUT: out, SITE_WEB: web };
    mutate(web, env);
    const before = treeShas(out);
    const r = runBuild(env);
    assert.notEqual(r.status, 0, 'build mal zlyhať');
    assert.match(r.stderr, expectRe);
    assert.deepEqual(treeShas(out), before, 'výstup sa nesmel zmeniť');
    assert.deepEqual(readdirSync(d), ['site'], 'nesmie ostať dočasný priečinok');
    rm(d); rm(web);
  });
}
const editJson = (web, f, fn) => { const p = join(web, 'texts', f); const o = JSON.parse(readFileSync(p, 'utf8')); fn(o); writeFileSync(p, JSON.stringify(o)); };
// L1: kľúč navyše do všetkých jazykov zoznamu (inak build skončí skôr na rozdielnych kľúčoch).
const addAll = (web, k) => { for (const f of readdirSync(join(web, 'texts'))) editJson(web, f, (o) => { o[k] = 'x'; }); };
failClosed('chýbajúci kľúč v en.json', (w) => editJson(w, 'en.json', (o) => delete o['home.h1']), /home\.h1/);
failClosed('chýbajúci kľúč v sk.json', (w) => editJson(w, 'sk.json', (o) => delete o['nav.home']), /nav\.home/);
failClosed('nepoužitý kľúč', (w) => { addAll(w, 'navyse'); }, /nepoužitý kľúč navyse/);
failClosed('prázdny text', (w) => editJson(w, 'en.json', (o) => { o['home.h1'] = ' '; }), /prázdny/);
failClosed('šablóna používa neexistujúci kľúč', (w) => writeFileSync(join(w, 'templates/home.html'), readFileSync(join(w, 'templates/home.html'), 'utf8') + '{{neexistuje}}'), /neznámy kľúč neexistuje/);
failClosed('chýbajúci dist súbor', (w, env) => { env.SITE_APP = join(w, 'nie-je.html'); }, /chýba aplikácia/);
failClosed('kľúč použitý iba v SK šablóne (404) chýba v EN použití', (w) => {
  addAll(w, 'navyse');
  writeFileSync(join(w, 'templates/404.html'), readFileSync(join(w, 'templates/404.html'), 'utf8') + '{{navyse}}');
}, /nepoužitý kľúč navyse \(en\)/);
failClosed('kľúč použitý iba v EN šablóne (404) chýba v SK použití', (w) => {
  addAll(w, 'navyse');
  writeFileSync(join(w, 'templates/404-en.html'), readFileSync(join(w, 'templates/404-en.html'), 'utf8') + '{{navyse}}');
}, /nepoužitý kľúč navyse \(sk\)/);
failClosed('zlyhanie výmeny site/ (druhý rename): pôvodný site/ ostane', (w, env) => { env.SITE_TEST_FAIL_SWAP = '1'; }, /simulované zlyhanie výmeny/);
test('zlyhanie výmeny aj návratu: hlásenie uvedie cestu site.old-*, pôvodný výstup ostane tam', () => {
  const d = tmp(); const out = join(d, 'site'); mkdirSync(out);
  writeFileSync(join(out, 'sentinel.txt'), 'pôvodný výstup');
  const r = runBuild({ SITE_OUT: out, SITE_TEST_FAIL_SWAP: '2' });
  assert.notEqual(r.status, 0);
  const m = r.stderr.match(/ostal v (\S+site\.old-\d+)/);
  assert.ok(m, r.stderr);
  assert.equal(readFileSync(join(m[1], 'sentinel.txt'), 'utf8'), 'pôvodný výstup');
  assert.ok(!readdirSync(d).some((n) => n.includes('.tmp-')), 'dočasný priečinok sa musí upratať');
  rm(d);
});
failClosed('chýbajúca ikona', (w) => rm(join(w, 'assets/favicon.ico')), /favicon\.ico/);

// ---- mutácie: kontrola výstupu ich musí zachytiť ----
function mutation(name, mutate, expectRe) {
  test(`mutácia: ${name}`, () => {
    const d = tmp(); const out = join(d, 'site'); const web = copyWeb();
    const env = { SITE_OUT: out, SITE_WEB: web };
    mutate(web, env);
    const r = runBuild(env);
    assert.equal(r.status, 0, r.stderr);
    const bad = checkSite(out, distSha);
    assert.ok(bad.length > 0 && bad.some((b) => expectRe.test(b)), `nezachytené: ${JSON.stringify(bad)}`);
    rm(d); rm(web);
  });
}
const appendTpl = (name, s) => (w) => { const p = join(w, 'templates', name); writeFileSync(p, readFileSync(p, 'utf8') + s); };
mutation('<script> v šablóne', appendTpl('home.html', '<script>1</script>\n'), /<script/);
mutation('style= v šablóne', appendTpl('privacy.html', '<p style="color:red">x</p>\n'), /style=/);
mutation('on…= v šablóne', appendTpl('contact.html', '<p onclick="x()">x</p>\n'), /on…=/);
mutation('http:// v šablóne', appendTpl('home.html', '<p>http://example.com</p>\n'), /http:\/\//);
mutation('pokazený interný odkaz', appendTpl('home.html', '<p><a href="/nenajdene/">x</a></p>\n'), /nevedie na súbor/);
mutation('cudzí externý odkaz', appendTpl('home.html', '<p><a href="https://example.org/">x</a></p>\n'), /nepovolený externý odkaz/);
for (const [name, snippet, re] of [
  ['<style> v šablóne', '<style>p{}</style>', /<style/], ['<iframe> v šablóne', '<iframe src="/app/"></iframe>', /<iframe/],
  ['<form> v šablóne', '<form action="/"></form>', /<form/], ['<object> v šablóne', '<object data="/app/"></object>', /<object/],
  ['<embed> v šablóne', '<embed src="/app/">', /<embed/], ['srcset v šablóne', '<img src="/assets/icon-192.png" srcset="/assets/icon-192.png 2x" alt="">', /srcset/],
  ['javascript: v šablóne', '<a href="javascript:void(0)">x</a>', /javascript:/],
]) mutation(name, appendTpl('home.html', `<p>${snippet}</p>\n`), re);
// javascript: mimo href/src: starú kontrolu odkazov obíde, zachytí ju iba nová kontrola
mutation('javascript: v atribúte mimo href/src', appendTpl('home.html', '<p title="javascript:void(0)">x</p>\n'), /index\.html: javascript:$/);
mutation('zmena CSP', (w) => { const p = join(w, 'templates/layout.html'); writeFileSync(p, readFileSync(p, 'utf8').replace("img-src 'self'", "img-src *")); }, /CSP sa líši/);
mutation('zmena 1 bajtu v kópii aplikácie', (w, env) => {
  const b = Buffer.from(readFileSync(DIST_APP)); b[100] ^= 1;
  const p = join(w, 'app-mutant.html'); writeFileSync(p, b); env.SITE_APP = p;
}, /app\/index\.html SHA/);
mutation('pokazená ikona (nie PNG)', (w) => writeFileSync(join(w, 'assets/icon-192.png'), 'nie png'), /icon-192\.png/);
mutation('security.txt s iným dátumom', (w) => { writeFileSync(join(w, 'security.txt'), readFileSync(join(w, 'security.txt'), 'utf8').replace('2027-12-01', '2020-01-01')); }, /Expires/);
mutation('robots.txt s inou hodnotou', (w) => writeFileSync(join(w, 'robots.txt'), 'User-agent: *\nDisallow: /\n'), /robots\.txt/);

test('mutácia výstupu: súbor navyše v site/', () => {
  const d = tmp(); const out = join(d, 'site');
  assert.equal(buildTo(out).status, 0);
  writeFileSync(join(out, 'navyse.txt'), 'x');
  const bad = checkSite(out, distSha);
  assert.ok(bad.some((b) => /súbor navyše navyse\.txt/.test(b)), JSON.stringify(bad));
  rm(d);
});

// ---- mutácie hotového výstupu (po builde) ----
function postMutation(name, file, fn, expectRe) {
  test(`mutácia výstupu: ${name}`, () => {
    const d = tmp(); const out = join(d, 'site');
    assert.equal(buildTo(out).status, 0);
    const p = join(out, file);
    const orig = readFileSync(p);
    writeFileSync(p, fn(orig));
    const bad = checkSite(out, distSha);
    assert.ok(bad.some((b) => expectRe.test(b)), `nezachytené: ${JSON.stringify(bad)}`);
    rm(d);
  });
}
const str = (fn) => (b) => fn(b.toString('utf8'));
postMutation('hreflang en ukazuje inam', 'index.html', str((h) => h.replace('hreflang="en" href="https://steganosaurus.org/en/"', 'hreflang="en" href="https://steganosaurus.org/"')), /hreflang/);
postMutation('canonical nie je vlastná cesta', 'kontakt/index.html', str((h) => h.replace('rel="canonical" href="https://steganosaurus.org/kontakt/"', 'rel="canonical" href="https://steganosaurus.org/"')), /canonical/);
postMutation('hreflang sk úvodu bez ?lang=sk', 'index.html', str((h) => h.replace('hreflang="sk" href="https://steganosaurus.org/?lang=sk"', 'hreflang="sk" href="https://steganosaurus.org/"')), /hreflang/);
postMutation('canonical SK úvodu je /', 'index.html', str((h) => h.replace('rel="canonical" href="https://steganosaurus.org/?lang=sk"', 'rel="canonical" href="https://steganosaurus.org/"')), /canonical/);
test('M3b: odkazy na SK úvod (prepínač z EN, Úvod a logo na SK stránkach, 404) vedú na /?lang=sk; nikde holé href="/" okrem hlavičky 404', () => {
  const h = (f) => readFileSync(join(ROOT, 'site', f), 'utf8');
  assert.match(h('en/index.html'), /<a href="\/\?lang=sk" hreflang="sk" lang="sk">/);
  assert.match(h('en/privacy/index.html'), /<a href="\/sukromie\/" hreflang="sk" lang="sk">/);
  assert.match(h('en/contact/index.html'), /<a href="\/kontakt\/" hreflang="sk" lang="sk">/);
  for (const f of ['index.html', 'sukromie/index.html', 'kontakt/index.html']) {
    assert.ok(h(f).includes('<a class="brand" href="/?lang=sk">'), f);
    assert.ok(!h(f).includes('<a href="/"') && !h(f).includes('<a class="brand" href="/">'), f);
  }
  assert.equal((h('404.html').match(/href="\/"/g) ?? []).length, 1);
});
postMutation('zlý lang', 'en/index.html', str((h) => h.replace('<html lang="en">', '<html lang="sk">')), /lang/);
postMutation('dvojitá meta CSP', 'index.html', str((h) => h.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`)), /počet meta CSP/);
postMutation('ICO s iným rozmerom', 'favicon.ico', (b) => { const c = Buffer.from(b); c[6] = 16; return c; }, /favicon\.ico/);
postMutation('security.txt bez Contact', '.well-known/security.txt', str((h) => h.replace('Contact:', 'Kontakt:')), /security\.txt/);

// ---- krok 07: riadok počítadla (SSI) a kľúč home.stats ----
test('krok 07: úvod SK/EN má práve jednu direktívu SSI /_stats/<jazyk> za textom o súkromí, iné stránky ani aplikácia žiadnu; bez skriptu', () => {
  for (const [f, l] of [['index.html', 'sk'], ['en/index.html', 'en']]) {
    const h = readFileSync(join(ROOT, 'site', f), 'utf8');
    assert.equal(h.match(/<!--#[^>]*-->/g).join(), `<!--# include virtual="/_stats/${l}" -->`);
    assert.ok(!/<script|connect-src|stats\.json/.test(h), f);
  }
  assert.deepEqual(checkSite(join(ROOT, 'site')), []);
});
failClosed('home.stats bez {extracts}', (w) => editJson(w, 'sk.json', (o) => { o['home.stats'] = 'Návštevy: {visits}'; }), /home\.stats \(sk\): \{extracts\} nie je práve raz/);
failClosed('home.stats so zdvojeným {visits}', (w) => editJson(w, 'en.json', (o) => { o['home.stats'] = 'Visits: {visits} {visits} · {extracts}'; }), /home\.stats \(en\): \{visits\} nie je práve raz/);
failClosed('home.stats s inou premennou alebo HTML', (w) => editJson(w, 'en.json', (o) => { o['home.stats'] = '<b>Visits</b>: {visits} · {extracts}'; }), /home\.stats \(en\): nepovolený znak/);
failClosed('home.stats chýba', (w) => { for (const f of readdirSync(join(w, 'texts'))) editJson(w, f, (o) => delete o['home.stats']); }, /chýba kľúč home\.stats/);
mutation('SSI direktíva mimo úvodnej stránky', appendTpl('privacy.html', '<!--# include virtual="/_stats/sk" -->\n'), /SSI mimo úvodnej stránky/);
mutation('úvod bez riadku počítadla', (w) => { const p = join(w, 'templates/home.html'); writeFileSync(p, readFileSync(p, 'utf8').replace('  <!--# include virtual="/_stats/{{lang}}" -->\n', '')); }, /direktíva SSI počítadla/);
mutation('SSI s iným jazykom', (w) => { const p = join(w, 'templates/home.html'); writeFileSync(p, readFileSync(p, 'utf8').replace('/_stats/{{lang}}', '/_stats/sk')); }, /en\/index\.html: direktíva SSI počítadla/);
