// Krok G1: odkaz „GitHub“ v pätičke stránok webu a na Kontakte sekcia Offline verzia so SHA-256 offline súboru,
// ktoré build vypočíta zo súboru <APP_DIR>/dist/steganosaurus-offline.html (nikdy ručne). /app/ bez zmeny.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, DIST_APP, sha, tmp, rm, walk, runBuild, treeShas, checkSite, LIVE_LANGS } from './helpers.mjs';
import { DEPLOY, bash, fakeBin } from './deploy_helpers.mjs';

const read = (p) => readFileSync(p, 'utf8');
const count = (s, c) => s.split(c).length - 1;
const APP_DIR = join(ROOT, 'app');
const OFFLINE = join(APP_DIR, 'dist/steganosaurus-offline.html');
const APP_SHA = '50d0d9c7e4cd96db0a5378c4a985a10aad33dae2b26d8e645dbde9e2bf450d41';   // /app/ od kroku SG2b-3 (web 0.11, rada 1 %)
const REPO = 'https://github.com/Zahorone/Steganosaurus';
const texts = (c) => JSON.parse(read(join(ROOT, 'web/texts', `${c}.json`)));
const pagesOf = (c) => (c === 'sk' ? ['index.html', 'sukromie/index.html', 'kontakt/index.html'] : [`${c}/index.html`, `${c}/privacy/index.html`, `${c}/contact/index.html`]);
const contactOf = (c) => pagesOf(c)[2];
const footOf = (h) => { const m = h.match(/<footer class="foot">[\s\S]*?<\/footer>/g); assert.equal(m?.length, 1); return m[0]; };
const sectionOf = (h) => [...h.matchAll(/<section id="offline">\n[\s\S]*?\n<\/section>/g)].map((m) => m[0]);
// Znenie z reportu G1 (SK/EN schvaľuje vlastník).
const SK_P = 'Aplikácia je aj ako jeden súbor HTML na stiahnutie z <a href="{{route.releases}}">GitHubu</a>. Funguje bez internetu. Pred použitím porovnajte jeho SHA-256 s touto hodnotou:';
const EN_P = 'The app is also available as a single HTML file to download from <a href="{{route.releases}}">GitHub</a>; it works without internet access. Before using it, compare its SHA-256 with this value:';

function build(env = {}) {
  const d = tmp('sgorg-g1-'); const out = join(d, 'site');
  const r = runBuild({ SITE_OUT: out, ...env });
  return { d, out, r };
}
let DEF; const def = () => (DEF ??= build());

test('G1 texty: nav.source = „GitHub“ a contact.offline.h/p_html v 7 jazykoch; SK/EN presne; odkaz iba {{route.releases}}', () => {
  assert.equal(LIVE_LANGS.length, 7);
  for (const { code } of LIVE_LANGS) {
    const t = texts(code);
    assert.equal(t['nav.source'], 'GitHub', code);
    assert.ok(t['contact.offline.h'] && t['contact.offline.h'].trim(), code);
    const p = t['contact.offline.p_html'];
    assert.deepEqual([...p.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), ['{{route.releases}}'], code);
    assert.equal(count(p, '<a '), 1, code);
    assert.match(p, /SHA-256/, code);
    assert.doesNotMatch(p, /https?:|Mac|iPhone|iPad/, code);
  }
  assert.equal(texts('sk')['contact.offline.h'], 'Offline verzia');
  assert.equal(texts('en')['contact.offline.h'], 'Offline version');
  assert.equal(texts('sk')['contact.offline.p_html'], SK_P);
  assert.equal(texts('en')['contact.offline.p_html'], EN_P);
});

test('G1 pätička: každá stránka webu (domov, súkromie, kontakt × 7 jazykov) má práve jeden odkaz GitHub na repozitár za security.txt', () => {
  const { out, r } = def();
  assert.equal(r.status, 0, r.stderr);
  for (const { code } of LIVE_LANGS) for (const f of pagesOf(code)) {
    const foot = footOf(read(join(out, f)));
    assert.equal(count(foot, `<a href="${REPO}">GitHub</a>`), 1, f);
    assert.equal(count(foot, 'github.com'), 1, f);
    assert.match(foot, new RegExp(`<a href="/\\.well-known/security\\.txt">security\\.txt</a> · <a href="${REPO}">GitHub</a> · <a href="https://x.com/SteganosaurusX">X</a> · <a href="https://mastodon\\.social/@Steganosaurus" rel="me">Mastodon</a></p>`), f);   // S1: za GitHub odkaz X, N1: za X Mastodon
  }
  // 404 nemá pätičku (rozhodnutie T2) – ani odkaz.
  assert.equal(count(read(join(out, '404.html')), 'github.com'), 0);
  for (const f of walk(join(out, '_404'))) assert.equal(count(read(join(out, '_404', f)), 'github.com'), 0, f);
});

test('G1 Kontakt: sekcia Offline verzia práve raz, odkaz na Releases, SHA-256 = súbor dist/steganosaurus-offline.html; iné stránky SHA nemajú', () => {
  const { out, r } = def();
  assert.equal(r.status, 0, r.stderr);
  const want = sha(readFileSync(OFFLINE));
  for (const { code } of LIVE_LANGS) {
    const t = texts(code);
    const h = read(join(out, contactOf(code)));
    const s = sectionOf(h);
    assert.equal(s.length, 1, code);
    // Krok P1: za riadkom SHA nasledujú podpisové kľúče minisign (presné znenie kontroluje tests/p1-podpis.test.mjs).
    assert.ok(s[0].startsWith(`<section id="offline">\n  <h2>${t['contact.offline.h']}</h2>\n  <p>${t['contact.offline.p_html'].replace('{{route.releases}}', `${REPO}/releases`)}</p>\n` +
      `  <p class="sha256">SHA-256 <code dir="ltr" translate="no">${want}</code></p>\n`), code);
    assert.ok(s[0].endsWith('\n</section>'), code);
    assert.equal(count(h, want), 1, code);
    // poradie: úvod → offline → bezpečnostné hlásenia
    assert.ok(h.indexOf('class="lead"') < h.indexOf('id="offline"') && h.indexOf('id="offline"') < h.indexOf(`<h2>${t['contact.security.h']}</h2>`), code);
    for (const f of pagesOf(code).slice(0, 2)) assert.equal(count(read(join(out, f)), want), 0, f);
  }
  assert.ok(checkSite(out).length === 0, checkSite(out).join('\n'));
});

test('G1 /app/ = SG2b-3 (50d0d9c7…0d41) a site/ projektu = čerstvý build (Kontakt so SHA offline súboru)', () => {
  const { out, r } = def();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(sha(readFileSync(join(out, 'app/index.html'))), APP_SHA);
  assert.equal(sha(readFileSync(DIST_APP)), APP_SHA);
  assert.deepEqual(treeShas(join(ROOT, 'site')), treeShas(out), 'site/ ≠ čerstvý build (spusti bash scripts/build_site.sh)');
});

test('G1 SHA sa počíta zo súboru: iný offline súbor → iné SHA; chýbajúci súbor alebo web namiesto offline → build FAIL, nič sa nezapíše', () => {
  const app = tmp('sgorg-g1app-'); mkdirSync(join(app, 'dist'));
  const env = { APP_DIR: app, SITE_APP: DIST_APP };
  // chýba
  let b = build(env);
  assert.equal(b.r.status, 1); assert.match(b.r.stderr, /chýba offline súbor/); assert.ok(!existsSync(b.out));
  // web namiesto offline (má fetch a connect-src, nemá riadok overenia)
  copyFileSync(DIST_APP, join(app, 'dist/steganosaurus-offline.html'));
  b = build(env);
  assert.equal(b.r.status, 1); assert.match(b.r.stderr, /nie je offline variant/); assert.ok(!existsSync(b.out));
  // pozmenený offline súbor (jeden bajt v komentári) → SHA na Kontakte = SHA pozmeneného súboru
  const changed = read(OFFLINE).replace('<!-- CSP = testovacia stránka G1', '<!-- CSP = testovacia stránka G1 ');
  writeFileSync(join(app, 'dist/steganosaurus-offline.html'), changed);
  b = build(env);
  assert.equal(b.r.status, 0, b.r.stderr);
  const want = sha(Buffer.from(changed));
  assert.notEqual(want, sha(readFileSync(OFFLINE)));
  for (const { code } of LIVE_LANGS) assert.equal(count(read(join(b.out, contactOf(code))), want), 1, code);
});

test('G1 (z T2 M2): deploy.sh --dry-run porovná site/ s buildom bez SITE_ONION_HOST z prostredia (env -u) – nastavená premenná ho nezhodí', { skip: 'potrebuje deploy/target.npm.env (súkromný cieľ nasadenia, nie je vo verejnom repozitári)' }, () => {
  assert.match(read(join(DEPLOY, 'deploy.sh')), /^env -u BUILD_LANGS -u SITE_ONION_HOST SITE_OUT="\$tmpd\/site" node scripts\/build_site\.mjs /m);
  for (const v of ['', `${'c'.repeat(56)}.onion`]) {
    const f = fakeBin();
    const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, FAKE_LOG: f.log, FAKE_SHA: sha(readFileSync(DIST_APP)),
      TARGET_ENV: join(DEPLOY, 'target.npm.env'), RSYNC: `${f.bin}/rsync`, SITE_ONION_HOST: v };
    const r = bash(['deploy/deploy.sh', '--dry-run'], { env, input: '' });
    assert.equal(r.status, 0, `SITE_ONION_HOST=${JSON.stringify(v)}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /nie je čerstvý build/);
    assert.equal(readFileSync(f.log, 'utf8'), '', 'dry-run zavolal ssh/rsync');
    rm(f.dir);
  }
});
