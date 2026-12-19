// Krok Org G1: TARGET=offline → dist/steganosaurus-offline.html (jeden súbor na otvorenie z disku, bez siete).
// Overuje: čerstvý build = dist, rozdiel oproti webu iba v očakávaných riadkoch, CSP bez connect-src s prepočítanými
// hashmi, žiadne sieťové API, jediné adresy = dva odkazy v päte, texty ui.footer.offlineVerify v 7 jazykoch, web
// a artefakt bajtovo bez zmeny (web bez kľúčov ui.footer.offline*), chybné vstupy → STOP (nič sa nezapíše).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, cpSync, writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { root, sha256hex, scriptText, RUN_SCRIPTS, cspHash, expectedWebCsp, ARTIFACT_SHA, LANGS_FILE, webI18nText } from './helpers.mjs';

const BUILD = join(root, 'scripts/build_app_page.sh');
const WEB_SHA = '237fc6bf6235161f95b930ac3af7039e0d0840895dbf7957e126719f4bdea5c8';   // /app/ od kroku Org P1 (Pre X); predtým be3c681d…332b (08–S1)
const SITE = 'https://steganosaurus.org', REPO = 'https://github.com/Zahorone/Steganosaurus';
const VERIFY_LINE = `  <div id="offline-verify"><span data-i18n="ui.footer.offlineVerify"></span> <a href="${SITE}" target="_blank" rel="noopener noreferrer">steganosaurus.org</a> · <a href="${REPO}" target="_blank" rel="noopener noreferrer">GitHub</a></div>`;
const DL_LINE = '        download(X, p.filename, bytes);';
const B_LINE = "        try { fetch('/api/count', { method: 'POST', body: 'op=extract', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', keepalive: true }).catch(() => {}); } catch (_) {}";
const SELF_WEB = "<!-- CSP = testovacia stránka G1 (script-src bez 'self'): webový variant nepoužíva runtime artefaktu a rovnakú CSP posiela aj server; connect-src 'self' iba pre počítadlo B (POST /api/count, krok Org 07). -->";
const SELF_OFF = "<!-- CSP = testovacia stránka G1 (script-src bez 'self'), offline súbor (krok Org G1): bez connect-src, default-src 'none' zakáže všetky spojenia; nič sa neodosiela ani nepočíta. -->";
const LANGS = JSON.parse(readFileSync(LANGS_FILE, 'utf8'));
const LIVE = LANGS.filter((l) => l.live).map((l) => l.code);
// Znenie z reportu G1 (SK/EN schvaľuje vlastník).
const VERIFY = {
  sk: 'Overte pravosť súboru: SHA-256 na',
  en: 'Verify this file: SHA-256 on',
  de: 'Echtheit der Datei prüfen: SHA-256 auf',
  ru: 'Проверьте подлинность файла: SHA-256 на',
  zh: '核对文件真伪：SHA-256 见',
  ja: 'ファイルが本物か SHA-256 で確認：',
  fa: 'اصالت فایل را با SHA-256 بررسی کنید:',
};

let work, off, offBytes, web;
const build = (env, script = BUILD) => spawnSync('bash', [script], { env: { ...process.env, ...env }, encoding: 'utf8' });
const count = (hay, needle) => hay.split(needle).length - 1;
const cspOf = (h) => [...h.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)].map((m) => m[1]);

before(() => {
  work = mkdtempSync(join(tmpdir(), 'sg-g1-'));
  const r = build({ TARGET: 'offline', OUT: join(work, 'off.html') });
  assert.equal(r.status, 0, 'build offline: ' + r.stderr);
  offBytes = readFileSync(join(work, 'off.html'));
  off = offBytes.toString('utf8');
  const w = build({ TARGET: 'web', OUT: join(work, 'web.html') });
  assert.equal(w.status, 0, 'build web: ' + w.stderr);
  web = readFileSync(join(work, 'web.html'), 'utf8');
});
after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

test('G1 offline: čerstvý build = dist/steganosaurus-offline.html; .csp.txt sa nezapisuje; < 16 MiB', () => {
  assert.equal(sha256hex(readFileSync(join(root, 'dist/steganosaurus-offline.html'))), sha256hex(offBytes), 'dist offline ≠ čerstvý build');
  assert.ok(!existsSync(join(work, 'off.csp.txt')) && !existsSync(join(root, 'dist/steganosaurus-offline.csp.txt')), 'bez .csp.txt');
  assert.ok(['off.html', 'web.csp.txt', 'web.html'].every((f) => readdirSync(work).includes(f)) && !readdirSync(work).some((f) => /^off\./.test(f) && f !== 'off.html'));
  assert.ok(offBytes.length < 16 * 1024 * 1024);
});

test('G1 web bajtovo = P1 (237fc6bf…a5c8); web bez kľúčov ui.footer.offline*', () => {
  assert.equal(sha256hex(Buffer.from(web)), WEB_SHA, 'čerstvý web');
  assert.equal(sha256hex(readFileSync(join(root, 'dist/steganosaurus-web.html'))), WEB_SHA, 'dist web');
  assert.equal(count(web, 'offline'), 0);
});

test('G1 artefakt bajtovo bez zmeny (450c704c…854d)', { skip: 'zmrazený artefakt claude.ai (artifact/) nie je vo verejnom repozitári' }, () => {
  const a = build({ TARGET: 'artifact', OUT: join(work, 'art', 'art.html') });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(sha256hex(readFileSync(join(work, 'art', 'art.html'))), ARTIFACT_SHA, 'čerstvý artefakt');
  assert.equal(sha256hex(readFileSync(join(root, 'dist/steganosaurus.html'))), ARTIFACT_SHA, 'dist artefakt');
});

test('G1 offline = web až na očakávané riadky (CSP bez connect-src, komentár, riadok overenia v päte, kľúče offline, bez počítadla B)', async () => {
  const offCsp = (await expectedWebCsp(off)).replace(" connect-src 'self';", '');
  assert.notEqual(offCsp, cspOf(web)[0].replace(" connect-src 'self';", ''), 'hash app-ui sa zmenil (bez riadku počítadla B)');
  const expected = web
    // CSP: bez connect-src a s hashmi prepočítanými z offline súboru (skript app-ui nemá riadok počítadla B → iný hash).
    .replace(`<meta http-equiv="Content-Security-Policy" content="${cspOf(web)[0]}">`, () => `<meta http-equiv="Content-Security-Policy" content="${offCsp}">`)
    .replace(SELF_WEB, SELF_OFF)
    .replace(/(  <div id="build-mark"[^\n]*\n)(<\/footer>)/, (m, a, b) => a + VERIFY_LINE + '\n' + b)
    .replace(DL_LINE + '\n' + B_LINE + '\n', DL_LINE + '\n');
  // Kľúče: za ui.footer.buildMark v každom jazyku presne riadok súboru i18n.
  let exp = expected;
  for (const c of LIVE) {
    const file = readFileSync(join(root, `i18n/${c}.json`), 'utf8');
    const line = file.split('\n').find((l) => l.startsWith('  "ui.footer.offlineVerify": '));
    assert.ok(line, c);
    const blockStart = exp.indexOf(`<script id="i18n-${c}" type="application/json">\n`);
    const at = exp.indexOf('  "ui.footer.buildMark": ', blockStart);
    const eol = exp.indexOf('\n', at) + 1;
    exp = exp.slice(0, eol) + line + '\n' + exp.slice(eol);
  }
  assert.equal(off, exp);
  // Hashe CSP sú prepočítané z offline súboru (rovnaké skripty ako web).
  assert.equal(cspOf(off)[0], (await expectedWebCsp(off)).replace(" connect-src 'self';", ''));
});

test('G1 offline CSP: default-src none, bez connect-src, worker-src blob:, wasm-unsafe-eval, script-src iba hashe; práve jedna', () => {
  const csp = cspOf(off);
  assert.equal(csp.length, 1);
  const hashes = RUN_SCRIPTS.map((id) => cspHash(scriptText(off, id)));
  assert.match(csp[0], /^default-src 'none'; script-src ('sha256-[A-Za-z0-9+/]+=*' ){7}'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'$/);
  for (const h of hashes) assert.ok(csp[0].includes(h), 'hash ' + h);
  assert.doesNotMatch(csp[0], /connect-src|'self'|'unsafe-inline' 'wasm|'unsafe-eval'/);
});

test('G1 offline: žiadne sieťové API ani iné adresy; odkazy iba steganosaurus.org a GitHub, každý raz, iba v päte', () => {
  for (const api of ['fetch', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource', '/api/count']) assert.equal(count(off, api), 0, api);
  assert.deepEqual([...off.matchAll(/https?:\/\/[^"<> ]*/gi)].map((m) => m[0]).sort(), [SITE, REPO].sort());
  assert.equal(off.split('\n').filter((l) => /https?:\/\//i.test(l)).join('\n'), VERIFY_LINE);
  assert.match(off, new RegExp('<footer>\\n(?:  <div[^>]*></div>\\n)+  <div id="build-mark" data-i18n="ui.footer.buildMark" data-version="0\\.10"></div>\\n' +
    VERIFY_LINE.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\n</footer>'));
  assert.equal(count(off, DL_LINE), 1);
  assert.match(off, /^target: "web",$/m, 'SG_PAGE.target = web (stránka sa správa ako web)');
  assert.equal(count(off, '<meta name="description" '), 1);
  assert.equal(count(off, '<title>Steganosaurus</title>'), 1);
});

test('G1 texty ui.footer.offlineVerify: 7 jazykov, znenie z reportu, bez adries; offline vkladá súbory i18n bez zmeny, web bez nich', () => {
  assert.deepEqual(Object.keys(VERIFY).sort(), LANGS.map((l) => l.code).sort());
  const blockOf = (h, id) => h.match(new RegExp(`<script id="${id}" type="application/json">\\n([\\s\\S]*?)</script>`))[1];
  for (const { code } of LANGS) {
    const text = readFileSync(join(root, `i18n/${code}.json`), 'utf8');
    const j = JSON.parse(text);
    assert.equal(j['ui.footer.offlineVerify'], VERIFY[code], code);
    assert.deepEqual(Object.keys(j).filter((k) => k.startsWith('ui.footer.offline')), ['ui.footer.offlineVerify'], code);
    assert.doesNotMatch(VERIFY[code], /https?:|\.org|github/i, code);
    if (LIVE.includes(code)) {
      assert.equal(blockOf(off, 'i18n-' + code), text, 'offline ' + code);
      assert.equal(blockOf(web, 'i18n-' + code), webI18nText(text), 'web ' + code);
      assert.equal(count(blockOf(web, 'i18n-' + code), 'offline'), 0);
    }
  }
});

/** Kópia potrebná pre build web/offline (scripts, src, i18n, build/argon2.wasm; langs.json cez LANGS_FILE) – mutácie iba v kópii. */
function copyTree() {
  const t = mkdtempSync(join(work, 'tree-'));
  for (const d of ['scripts', 'src', 'i18n']) cpSync(join(root, d), join(t, d), { recursive: true });
  mkdirSync(join(t, 'build'));
  cpSync(join(root, 'build/argon2.wasm'), join(t, 'build/argon2.wasm'));
  return t;
}

test('G1 STOP: kľúč offline ako posledný (web by mal neplatný JSON), adresa v šablóne, fetch v šablóne, TARGET mimo zoznamu → nič sa nezapíše', () => {
  const cases = [
    ['kľúč offline na poslednom riadku (web)', 'web', (t) => {
      for (const { code } of LANGS) {
        const p = join(t, `i18n/${code}.json`), s = readFileSync(p, 'utf8');
        const line = s.split('\n').find((l) => l.startsWith('  "ui.footer.offlineVerify": '));
        const rest = s.replace(line + '\n', '').replace(/\n}\n$/, ',\n' + line.replace(/,$/, '') + '\n}\n');
        writeFileSync(p, rest);
      }
    }, /ui\.footer\.offline/],
    ['dva kľúče na jednom riadku (web)', 'web', (t) => {
      for (const { code } of LANGS) {
        const p = join(t, `i18n/${code}.json`), s = readFileSync(p, 'utf8');
        writeFileSync(p, s.replace(/\n  "ui\.footer\.offlineVerify": /, ' "ui.footer.offlineVerify": '));
      }
    }, /STOP/],
    ['iná adresa v šablóne (offline)', 'offline', (t) => {
      const p = join(t, 'src/app.template.html');
      writeFileSync(p, readFileSync(p, 'utf8').replace('<footer>\n', '<footer>\n  <div>https://example.org</div>\n'));
    }, /inú adresu|http/],
    ['adresa GitHub druhýkrát (offline)', 'offline', (t) => {
      const p = join(t, 'src/app.template.html');
      writeFileSync(p, readFileSync(p, 'utf8').replace('<footer>\n', `<footer>\n  <div>${REPO}</div>\n`));
    }, /inú adresu|http/],
    ['XMLHttpRequest v module (offline)', 'offline', (t) => {
      const p = join(t, 'src/app-util.js');
      writeFileSync(p, readFileSync(p, 'utf8') + '\n// XMLHttpRequest\n');
    }, /sieťové API/],
    ['chýba text offline v jednom jazyku', 'offline', (t) => {
      const p = join(t, 'i18n/de.json'), s = readFileSync(p, 'utf8');
      writeFileSync(p, s.replace(/  "ui\.footer\.offlineVerify": [^\n]*\n/, ''));
    }, /chýba kľúč ui\.footer\.offlineVerify/],
  ];
  for (const [what, target, mut, re] of cases) {
    const t = copyTree();
    mut(t);
    const out = join(t, 'out', 'x.html');
    const r = build({ TARGET: target, OUT: out, LANGS_FILE }, join(t, 'scripts/build_app_page.sh'));
    assert.notEqual(r.status, 0, what + ': build mal zlyhať');
    assert.match(r.stderr, re, what + ': ' + r.stderr);
    assert.ok(!existsSync(out) && !existsSync(out + '.tmp') && !existsSync(join(t, 'out', 'x.csp.txt')), what + ': nič nezapísané');
  }
  const r = build({ TARGET: 'Offline', OUT: join(work, 'never.html') });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /povolené: artifact, web, offline/);
  assert.ok(!existsSync(join(work, 'never.html')));
});
