// Krok L1: jazyky z jedného zoznamu (web/langs.json) – build (live / BUILD_LANGS=all), cesty /<kód>/…, hreflang, prepínač,
// dir/lang (dočasný RTL jazyk xx iba v teste), veta o jazyku prehliadača v súkromí, formát logov bez Accept-Language
// a odmietnutie nasadenia site/ s jazykom, ktorý nie je live. Kontajner (nginx = pickLang) testuje docker.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, cpSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, DIST_APP, sha, tmp, rm, treeShas, runBuild, copyWeb, walk } from './helpers.mjs';
import { DEPLOY, read, bash, fakeBin } from './deploy_helpers.mjs';
import { skEnProject } from './l4_helpers.mjs';

const LANGS = JSON.parse(readFileSync(join(ROOT, 'web/langs.json'), 'utf8'));
const LIVE = LANGS.filter((l) => l.live).map((l) => l.code);
const ALL = LANGS.map((l) => l.code);
const ORIGIN = 'https://steganosaurus.org';
const PRIV = { sk: 'Server číta jazyk vášho prehliadača iba na výber jazyka stránky; neukladá ho ani nezapisuje.',
  en: "The server reads your browser's language only to pick the page language; it does not store or log it." };

/** BUILD_LANGS=all cez build_site.sh (postaví aj aplikáciu s tými istými jazykmi do dočasného súboru). */
function buildAll(out, env = {}) {
  return spawnSync('bash', ['scripts/build_site.sh'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BUILD_LANGS: 'all', SITE_OUT: out, ...env } });
}
let ALLDIR; const allSite = () => {
  if (!ALLDIR) { ALLDIR = tmp('sgorg-l1all-'); const r = buildAll(join(ALLDIR, 'site')); assert.equal(r.status, 0, r.stderr); }
  return join(ALLDIR, 'site');
};
test.after(() => { if (ALLDIR) rm(ALLDIR); });
const appLangs = (html) => {
  const m = [...html.matchAll(/<script id="i18n-langs" type="application\/json">\n([^\n]*)\n<\/script>/g)];
  assert.equal(m.length, 1); return JSON.parse(m[0][1]).map((l) => l.code);
};
const pageFiles = (codes) => codes.flatMap((c) => (c === 'sk' ? ['index.html', 'sukromie/index.html', 'kontakt/index.html']
  : [`${c}/index.html`, `${c}/privacy/index.html`, `${c}/contact/index.html`]));
const homeUrl = (c) => (c === 'sk' ? '/?lang=sk' : `/${c}/`);
const DIR = (c) => (LANGS.find((l) => l.code === c).dir === 'rtl' ? ' dir="rtl"' : '');   // L2: fa je rtl

test('L1 bod 1: web/langs.json je jediný zoznam – všetkých 7 live (L4), de reviewed:false; aplikácia, nginx, počítadlo a deploy z neho čítajú', () => {
  // L2: + ru, zh, ja, fa (fa rtl) – podrobne tests/l2-preklady.test.mjs; L4: všetky live
  assert.deepEqual(LANGS.map((l) => [l.code, l.live, l.dir]), [['sk', true, 'ltr'], ['en', true, 'ltr'], ['de', true, 'ltr'],
    ['ru', true, 'ltr'], ['zh', true, 'ltr'], ['ja', true, 'ltr'], ['fa', true, 'rtl']]);
  for (const l of LANGS) assert.deepEqual(Object.keys(l), ['code', 'name', 'locale', 'dir', 'live', 'reviewed', 'match']);
  assert.deepEqual(LANGS.find((l) => l.code === 'de'), { code: 'de', name: 'Deutsch', locale: 'de_DE', dir: 'ltr', live: true, reviewed: false, match: ['de'] });
  assert.match(readFileSync(join(ROOT, 'app/scripts/build_app_page.sh'), 'utf8'), /SteganosaurusOrg\/web\/langs\.json/);
  assert.match(read(join(DEPLOY, 'deploy.sh')), /web\/langs\.json/);
  assert.match(read(join(DEPLOY, 'check_live.sh')), /web\/langs\.json/);
  // texty jazykov = presne jazyky zoznamu (build_site odmietne súbor navyše)
  assert.deepEqual(readdirSync(join(ROOT, 'web/texts')).sort(), ALL.map((c) => `${c}.json`).sort());
  // nginx: generovaná časť obsahuje všetky jazyky (aj nie live – rozhodne existencia súboru v site/)
  const n = read(join(DEPLOY, 'nginx.conf'));
  for (const l of LANGS) { assert.ok(n.includes(`"~*^${l.code}$" ${l.code};`), l.code); assert.ok(n.includes(`(?:${l.match.join('|')})(?![a-z])" ${l.code};`), l.code); }
});

test('L1 bod 1: predvolený build (live) – žiadny jazyk mimo live; site/ v projekte je live build a aplikácia má live jazyky', () => {
  const site = join(ROOT, 'site');
  for (const c of ALL.filter((x) => !LIVE.includes(x))) {
    assert.ok(!existsSync(join(site, c)), c); assert.ok(!existsSync(join(site, '_404')), '_404');
    for (const f of walk(site).filter((x) => x.endsWith('.html') && x !== 'app/index.html')) {
      const h = readFileSync(join(site, f), 'utf8');
      assert.ok(!h.includes(`hreflang="${c}"`) && !h.includes(`href="/${c}/`), `${f}: ${c}`);
    }
  }
  assert.deepEqual(appLangs(readFileSync(join(site, 'app/index.html'), 'utf8')), LIVE);
  assert.deepEqual(appLangs(readFileSync(DIST_APP, 'utf8')), LIVE, 'dist/ = live');
});

test('L1 bod 1 + 10: BUILD_LANGS=all – všetky jazyky, dva behy bajtovo rovnaké, aplikácia s rovnakými jazykmi, dist/ sa nezmení', () => {
  const distBefore = sha(readFileSync(DIST_APP));
  const a = allSite(); const d = tmp(); const b = join(d, 'site');
  const r = buildAll(b); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(treeShas(a), treeShas(b));
  assert.equal(sha(readFileSync(DIST_APP)), distBefore, 'dist/ sa nesmie zmeniť');
  assert.deepEqual(appLangs(readFileSync(join(a, 'app/index.html'), 'utf8')), ALL);
  const files = walk(a);
  for (const c of ALL.filter((x) => x !== 'sk' && x !== 'en')) {
    for (const f of [`${c}/index.html`, `${c}/privacy/index.html`, `${c}/contact/index.html`, `_404/${c}.html`]) assert.ok(files.includes(f), f);
  }
  // live build dvakrát = rovnaké (bod 10 – aj existujúci test v site.test.mjs)
  const l1 = join(d, 'l1'), l2 = join(d, 'l2');
  assert.equal(runBuild({ SITE_OUT: l1 }).status, 0); assert.equal(runBuild({ SITE_OUT: l2 }).status, 0);
  assert.deepEqual(treeShas(l1), treeShas(l2));
  rm(d);
});

test('L1: BUILD_LANGS s inou hodnotou → chyba; aplikácia s inými jazykmi ako build → chyba, výstup sa nezmení', () => {
  const d = tmp(); const out = join(d, 'site');
  for (const bad of ['de', 'ALL', 'sk,en', ' ']) {
    const r = runBuild({ SITE_OUT: out, BUILD_LANGS: bad }); assert.notEqual(r.status, 0, bad); assert.match(r.stderr, /BUILD_LANGS/, bad);
    const s = spawnSync('bash', ['scripts/build_site.sh'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BUILD_LANGS: bad, SITE_OUT: out } });
    assert.notEqual(s.status, 0, bad);
  }
  // all-build s aplikáciou iba sk/en a naopak (L4: dist/ má všetky jazyky, preto aplikácia z kópie s live iba sk, en)
  const sken = skEnProject();
  let r = runBuild({ SITE_OUT: out, BUILD_LANGS: 'all', SITE_APP: sken.app }); assert.notEqual(r.status, 0); assert.match(r.stderr, /aplikácia má iné jazyky ako tento build/);
  r = runBuild({ SITE_OUT: out, SITE_WEB: join(sken.org, 'web'), SITE_APP: join(allSite(), 'app/index.html') }); assert.notEqual(r.status, 0); assert.match(r.stderr, /aplikácia má iné jazyky/);
  rm(sken.d);
  assert.ok(!existsSync(out), 'výstup nesmie vzniknúť');
  rm(d);
});

test('L1 bod 1: generovaná časť nginx.conf musí zodpovedať langs.json (zmena zoznamu bez --nginx → chyba; --nginx ju prepíše)', () => {
  const d = tmp(); const web = copyWeb(); const ng = join(d, 'nginx.conf');
  writeFileSync(ng, read(join(DEPLOY, 'nginx.conf')));
  // L4: match všetkých jazykov je aj v aplikácii; build nginx.conf preto skúšame s live iba sk, en a ich aplikáciou.
  const sken = skEnProject(); writeFileSync(join(web, 'langs.json'), readFileSync(join(sken.org, 'web/langs.json')));
  const APP = { SITE_APP: sken.app };
  const L = JSON.parse(readFileSync(join(web, 'langs.json'), 'utf8')); L[2].match = ['de', 'gsw']; writeFileSync(join(web, 'langs.json'), JSON.stringify(L));
  let r = runBuild({ ...APP, SITE_OUT: join(d, 'site'), SITE_WEB: web, SITE_NGINX: ng }); assert.notEqual(r.status, 0); assert.match(r.stderr, /mapy jazykov nezodpovedajú/);
  r = spawnSync(process.execPath, [join(ROOT, 'scripts/build_site.mjs'), '--nginx'], { encoding: 'utf8', env: { ...process.env, SITE_WEB: web, SITE_NGINX: ng } });
  assert.equal(r.status, 0, r.stderr); assert.match(read(ng), /\(\?:de\|gsw\)/);
  assert.ok(!existsSync(join(d, 'site')), '--nginx nestavia site/');
  r = runBuild({ ...APP, SITE_OUT: join(d, 'site'), SITE_WEB: web, SITE_NGINX: ng }); assert.equal(r.status, 0, r.stderr);
  // ručná úprava mapy v projekte by tiež zlyhala
  writeFileSync(ng, read(join(DEPLOY, 'nginx.conf')).replace('"~*^de$" de;', '"~*^de$" en;'));
  r = runBuild({ ...APP, SITE_OUT: join(d, 's2'), SITE_NGINX: ng }); assert.notEqual(r.status, 0); assert.match(r.stderr, /mapy jazykov nezodpovedajú/);
  rm(d); rm(web); rm(sken.d);
});

test('L1 bod 1: chybný langs.json (sk nie prvý, zdvojený kód, zlý dir, pole navyše, zdieľaná predpona, de bez textov) → chyba', () => {
  const base = JSON.parse(readFileSync(join(ROOT, 'web/langs.json'), 'utf8'));
  const cases = [
    ['en prvý', (L) => [L[1], L[0], L[2]], /prvý musí byť sk/],
    ['zdvojený kód', (L) => [...L, { ...L[2] }], /zdvojený kód|neplatný match/],
    ['zlý dir', (L) => { L[2].dir = 'rl'; return L; }, /neplatný dir/],
    ['pole navyše', (L) => { L[2].x = 1; return L; }, /presne polia/],
    ['zdieľaná predpona', (L) => { L[2].match = ['de', 'en']; return L; }, /neplatný match/],
    ['kód veľkými', (L) => { L[2].code = 'DE'; return L; }, /neplatný alebo zdvojený kód/],
    ['jazyk bez textov', (L) => [...L, { code: 'fr', name: 'Français', locale: 'fr_FR', dir: 'ltr', live: false, reviewed: false, match: ['fr'] }], /fr\.json|nezodpovedajú/],
    ['texty bez jazyka', (L) => L.slice(0, 2), /de\.json: jazyk mimo|nezodpovedajú/],
  ];
  for (const [what, fn, re] of cases) {
    const web = copyWeb(); writeFileSync(join(web, 'langs.json'), JSON.stringify(fn(structuredClone(base))));
    const r = runBuild({ SITE_OUT: join(web, 'out'), SITE_WEB: web }); assert.notEqual(r.status, 0, what); assert.match(r.stderr, re, `${what}: ${r.stderr}`);
    rm(web);
  }
});

test('L1 bod 3: cesty, lang, hreflang všetkých postavených jazykov + x-default, canonical; žiadne {{ (live aj all)', () => {
  for (const [site, codes] of [[join(ROOT, 'site'), LIVE], [allSite(), ALL]]) {
    for (const c of codes) {
      for (const [i, f] of pageFiles([c]).entries()) {
        const h = readFileSync(join(site, f), 'utf8');
        assert.match(h, new RegExp(`^<!doctype html>\\n<html lang="${c}"${DIR(c)}>\\n`), f);
        assert.ok(!h.includes('{{'), f);
        const alts = [...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => m[1]);
        assert.deepEqual(alts, [...codes, 'x-default'], `${f}: hreflang`);
        for (const o of codes) {
          const want = ORIGIN + (i === 0 ? (o === 'sk' ? '/?lang=sk' : `/${o}/`) : pageFiles([o])[i].replace(/index\.html$/, '').replace(/^/, '/'));
          assert.ok(h.includes(`<link rel="alternate" hreflang="${o}" href="${want}">`), `${f}: hreflang ${o} → ${want}`);
        }
        const self = ORIGIN + (i === 0 && c === 'sk' ? '/?lang=sk' : '/' + f.replace(/index\.html$/, ''));
        assert.ok(h.includes(`<link rel="canonical" href="${self}">`), `${f}: canonical ${self}`);
      }
    }
  }
});

test('L1 bod 4: prepínač – odkazy s natívnymi názvami, lang/hreflang, aktuálny aria-current="page" (na každej stránke všetky postavené jazyky)', () => {
  for (const [site, codes] of [[join(ROOT, 'site'), LIVE], [allSite(), ALL]]) {
    for (const c of codes) for (const [i, f] of pageFiles([c]).entries()) {
      const h = readFileSync(join(site, f), 'utf8');
      const nav = h.match(/<nav class="langs" aria-label="([^"]+)">\n([\s\S]*?)\n  <\/nav>/);
      assert.ok(nav, `${f}: prepínač`);
      assert.equal(nav[1], JSON.parse(readFileSync(join(ROOT, `web/texts/${c}.json`), 'utf8'))['nav.langs']);
      const links = nav[2].split('\n').map((x) => x.trim());
      assert.equal(links.length, codes.length, f);
      for (const [j, o] of codes.entries()) {
        const L = LANGS.find((x) => x.code === o);
        const href = i === 0 ? homeUrl(o) : '/' + pageFiles([o])[i].replace(/index\.html$/, '');
        assert.equal(links[j], `<a href="${href}" hreflang="${o}" lang="${o}"${DIR(o)}${o === c ? ' aria-current="page"' : ''}>${L.name}</a>`, `${f}: ${o}`);
      }
    }
  }
});

test('L1 bod 3: 404 pod /<kód>/ v jazyku (iba ďalšie jazyky; SK+EN 404.html bez zmeny), odkazy na úvod jazyka', () => {
  const a = allSite();
  assert.equal(readFileSync(join(a, '404.html'), 'utf8'), readFileSync(join(ROOT, 'site/404.html'), 'utf8'), 'hlavná 404 rovnaká v live aj all');
  for (const c of ALL.filter((x) => x !== 'sk' && x !== 'en')) {
    const h = readFileSync(join(a, `_404/${c}.html`), 'utf8'); const t = JSON.parse(readFileSync(join(ROOT, `web/texts/${c}.json`), 'utf8'));
    assert.match(h, new RegExp(`<html lang="${c}"${DIR(c)}>`)); assert.ok(h.includes(`<a class="brand" href="/${c}/">`));
    assert.ok(h.includes(`href="/${c}/"`)); assert.ok(!/hreflang|canonical/.test(h), 'stránka 404 bez hreflang a canonical');
    for (const k of Object.keys(t).filter((x) => x.startsWith('notfound.'))) assert.ok(h.includes(t[k].replaceAll("'", '&#39;')) || h.includes(t[k]), `${c}: ${k}`);
  }
});

test('L1 bod 6: dočasný RTL jazyk xx (iba v teste) – <html lang dir="rtl">, prepínač s dir, ostatné jazyky bez dir; CSS bez left/right', () => {
  const web = copyWeb(); const d = tmp();
  const L = JSON.parse(readFileSync(join(web, 'langs.json'), 'utf8'));
  L.push({ code: 'xx', name: 'Xx-RTL', locale: 'xx_XX', dir: 'rtl', live: false, reviewed: false, match: ['xx'] });
  writeFileSync(join(web, 'langs.json'), JSON.stringify(L));
  writeFileSync(join(web, 'texts/xx.json'), readFileSync(join(web, 'texts/de.json')));
  const ng = join(d, 'nginx.conf'); writeFileSync(ng, read(join(DEPLOY, 'nginx.conf')));
  let r = spawnSync(process.execPath, [join(ROOT, 'scripts/build_site.mjs'), '--nginx'], { encoding: 'utf8', env: { ...process.env, SITE_WEB: web, SITE_NGINX: ng } });
  assert.equal(r.status, 0, r.stderr);
  // aplikácia s blokom i18n-langs pre sk, en, de, xx (build_site kontroluje iba blok)
  const app = readFileSync(join(allSite(), 'app/index.html'), 'utf8').replace(/(<script id="i18n-langs" type="application\/json">\n)([^\n]*)(\n)/,
    (m, a, j, b) => a + JSON.stringify([...JSON.parse(j), { code: 'xx', name: 'Xx-RTL', dir: 'rtl', match: ['xx'] }]) + b);
  writeFileSync(join(d, 'app.html'), app);
  r = runBuild({ SITE_OUT: join(d, 'site'), SITE_WEB: web, SITE_NGINX: ng, SITE_APP: join(d, 'app.html'), BUILD_LANGS: 'all' });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['xx/index.html', 'xx/privacy/index.html', 'xx/contact/index.html', '_404/xx.html']) {
    assert.match(readFileSync(join(d, 'site', f), 'utf8'), /^<!doctype html>\n<html lang="xx" dir="rtl">\n/, f);
  }
  for (const f of ['index.html', 'en/index.html', 'de/index.html', 'de/privacy/index.html']) {
    const h = readFileSync(join(d, 'site', f), 'utf8');
    assert.ok(!/<html[^>]*dir=/.test(h), `${f}: ltr bez dir`);
    assert.ok(h.includes('hreflang="xx" lang="xx" dir="rtl">Xx-RTL</a>'), `${f}: odkaz na RTL jazyk s dir`);
  }
  // RTL nesmie zmeniť live ani all build bez xx
  rm(web); rm(d);
  const css = readFileSync(join(ROOT, 'web/assets/site.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/(margin|padding|border)-(left|right)\b|\b(left|right)\s*:|text-align:\s*(left|right)|float:\s*(left|right)/.test(css), 'site.css: iba logické vlastnosti');
  assert.match(css, /:lang\(zh\)/); assert.match(css, /:lang\(ja\)/); assert.match(css, /:lang\(fa\)/);
});

test('L1 bod 7: nemčina – kontakt (odpovedáme po anglicky alebo slovensky), súkromie končí odkazom na anglickú verziu, SSI /_stats/de', () => {
  const a = allSite();
  const c = readFileSync(join(a, 'de/contact/index.html'), 'utf8');
  assert.ok(c.includes('<p>Wir antworten auf Englisch oder Slowakisch.</p>'));
  const p = readFileSync(join(a, 'de/privacy/index.html'), 'utf8');
  assert.ok(p.includes('<p class="muted">Bei Abweichungen gilt die <a href="/en/privacy/" hreflang="en" lang="en">englische Fassung</a>.</p>\n</main>') ||
    /Bei Abweichungen gilt die <a href="\/en\/privacy\/" hreflang="en" lang="en">englische Fassung<\/a>\.<\/p>\s*<\/main>/.test(p), 'poznámka na konci súkromia');
  const h = readFileSync(join(a, 'de/index.html'), 'utf8');
  assert.equal(h.match(/<!--#[^>]*-->/g).join(), '<!--# include virtual="/_stats/de" -->');
  assert.ok(h.includes('href="/app/?lang=de"'));
  // sk/en nemajú vety iba pre preklady
  for (const l of ['sk', 'en']) { const t = JSON.parse(readFileSync(join(ROOT, `web/texts/${l}.json`), 'utf8')); assert.ok(!('contact.replyLanguages' in t) && !('privacy.translationNote_html' in t), l); }
  for (const f of ['sukromie/index.html', 'en/privacy/index.html', 'kontakt/index.html', 'en/contact/index.html']) assert.ok(!/Abweichungen|Bei |Englisch/.test(readFileSync(join(ROOT, 'site', f), 'utf8')), f);
  // nemčina vykaná (Sie), nie tykanie
  const de = Object.values(JSON.parse(readFileSync(join(ROOT, 'web/texts/de.json'), 'utf8'))).join(' ');
  assert.ok(!/\b(du|dich|dir|dein|deine|deinen|deinem|deiner)\b/i.test(de), 'de: tykanie');
  assert.match(de, /\bSie\b/);
});

test('L1 bod 8: veta o jazyku prehliadača v súkromí SK/EN presne, DE preložená; texty aj stránky', () => {
  for (const [l, f] of [['sk', 'sukromie/index.html'], ['en', 'en/privacy/index.html']]) {
    assert.equal(JSON.parse(readFileSync(join(ROOT, `web/texts/${l}.json`), 'utf8'))['privacy.logs.lang'], PRIV[l]);
    assert.ok(readFileSync(join(ROOT, 'site', f), 'utf8').replaceAll('&#39;', "'").includes(`<p>${PRIV[l]}</p>`), f);
  }
  const de = JSON.parse(readFileSync(join(ROOT, 'web/texts/de.json'), 'utf8'))['privacy.logs.lang'];
  assert.ok(de && /Sprache/.test(de) && /Browser/.test(de));
  assert.ok(readFileSync(join(allSite(), 'de/privacy/index.html'), 'utf8').includes(`<p>${de}</p>`));
});

test('L1 bod 8: formát logov (web aj edge aj NPM) neobsahuje Accept-Language; $http_accept_language iba v mape výberu jazyka', () => {
  const confs = [];
  const walkConf = (dir) => { for (const n of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, n.name); if (n.isDirectory()) walkConf(p); else if (/\.conf$/.test(n.name)) confs.push(p); } };
  walkConf(DEPLOY);
  assert.ok(confs.some((p) => p.endsWith('edge/nginx.conf')) && confs.some((p) => p.endsWith('deploy/nginx.conf')));
  let formats = 0;
  for (const p of confs) {
    const s = read(p).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    for (const m of s.matchAll(/log_format\s+\w+[^;]*;/g)) { formats++; assert.ok(!/accept/i.test(m[0]), `${p}: ${m[0]}`); }
    for (const line of s.split('\n').filter((l) => /accept_language/i.test(l))) assert.match(line, /^\s*map \$http_accept_language \$sg_al \{$/, `${p}: ${line}`);
  }
  assert.ok(formats >= 2, 'nájdené formáty logov');
  // web: presne pôvodný formát (dátum, cesta, stav)
  assert.match(read(join(DEPLOY, 'nginx.conf')), /log_format stegano '\$log_date \$uri \$status';/);
});

test('L1 bod 1: deploy.sh odmietne site/ s jazykom, ktorý nie je live (priečinok, _404, aplikácia) – pred ssh/rsync; texty iba live jazykov', { skip: 'potrebuje deploy/target.npm.env (súkromný cieľ nasadenia, nie je vo verejnom repozitári)' }, () => {
  const variants = [
    ['all build', (proj) => { rm(join(proj, 'site')); cpSync(allSite(), join(proj, 'site'), { recursive: true }); }, /nie je live \(de, fa, ja, ru, zh\)/],
    ['iba _404/de.html', (proj) => { mkdirSync(join(proj, 'site/_404')); writeFileSync(join(proj, 'site/_404/de.html'), 'x'); }, /nie je live \(de\)/],
    ['iba priečinok de/', (proj) => { mkdirSync(join(proj, 'site/de')); }, /nie je live \(de\)/],
    ['aplikácia s de (L2: a ru, zh, ja, fa)', (proj) => { writeFileSync(join(proj, 'site/app/index.html'), readFileSync(join(allSite(), 'app/index.html'))); }, /nie je live \(de, ru, zh, ja, fa\)/],
  ];
  for (const [what, mutate, re] of variants) {
    const { d, org: proj, app } = skEnProject();
    mutate(proj);
    const f = fakeBin();
    const r = bash(['deploy/deploy.sh', '--yes'], { cwd: proj, input: '', env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, FAKE_LOG: f.log, FAKE_SHA: sha(readFileSync(app)), TARGET_ENV: join(proj, 'deploy/target.npm.env'), RSYNC: `${f.bin}/rsync` } });
    assert.notEqual(r.status, 0, what); assert.match(r.stderr, re, `${what}: ${r.stderr}`);
    assert.equal(readFileSync(f.log, 'utf8'), '', `${what}: ssh/rsync sa nesmie zavolať`);
    rm(d); rm(f.dir);
  }
  // BUILD_LANGS=all v prostredí neovplyvní kontrolný build (čistý live site/ prejde a texts/ = iba live jazyky)
  const f = fakeBin();
  const r = bash(['deploy/deploy.sh', '--yes'], { input: '', env: { ...process.env, BUILD_LANGS: 'all', PATH: `${f.bin}:${process.env.PATH}`, FAKE_LOG: f.log, FAKE_SHA: sha(readFileSync(DIST_APP)), TARGET_ENV: join(DEPLOY, 'target.npm.env'), RSYNC: `${f.bin}/rsync` } });
  assert.equal(r.status, 0, r.stderr + r.stdout); assert.match(r.stdout, new RegExp(`jazyky \\(live\\): ${LIVE.join(' ')}`));
  const log = readFileSync(f.log, 'utf8');
  const texts = log.split('\n').find((l) => /\/texts\/\]$/.test(l)) ?? '';
  assert.deepEqual([...texts.matchAll(/\/web\/texts\/([a-z]{2})\.json\]/g)].map((m) => m[1]), LIVE, texts);
  rm(f.dir);
});
