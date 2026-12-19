// Testy počítadla (krok 07) bez Dockera: logika counter/counter.mjs a server counter/server.mjs spustený lokálne v Node
// (dočasné priečinky namiesto volume). Kontajner (práva, sieť, nginx pred ním) testuje docker.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, cpSync, statSync, rmdirSync, appendFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { ROOT, tmp, rm } from './helpers.mjs';
import * as C from '../counter/counter.mjs';

const TEXTS = join(ROOT, 'web/texts');
const SK = JSON.parse(readFileSync(join(TEXTS, 'sk.json'), 'utf8'))['home.stats'];
const EN = JSON.parse(readFileSync(join(TEXTS, 'en.json'), 'utf8'))['home.stats'];
const DE = JSON.parse(readFileSync(join(TEXTS, 'de.json'), 'utf8'))['home.stats'];
const NB = '\u00a0';
/** Presný tvar súboru dát (zoznam povolených): nič iné než tri polia, žiadny čas ani IP. */
export const DATA_RE = /^\{"visits":(0|[1-9]\d*),"extracts":(0|[1-9]\d*),"updated":"\d{4}-\d\d-\d\d"\}\n$/;

// ---------- logika ----------
test('home.stats: texty SK/EN presne podľa zadania', () => {
  assert.equal(SK, 'Návštevy: {visits} · Stiahnuté súbory: {extracts}');
  assert.equal(EN, 'Visits: {visits} · Files extracted: {extracts}');
});
test('formatNumber: oddeľovač tisícov z home.stats.group (sk U+00A0, en čiarka, de bodka), západné číslice; neplatné číslo/oddeľovač → chyba', () => {
  for (const [n, sk, en, de] of [[0, '0', '0', '0'], [999, '999', '999', '999'], [1000, `1${NB}000`, '1,000', '1.000'], [1234567, `1${NB}234${NB}567`, '1,234,567', '1.234.567'], [100000, `100${NB}000`, '100,000', '100.000']]) {
    assert.equal(C.formatNumber(n, NB), sk); assert.equal(C.formatNumber(n, ','), en); assert.equal(C.formatNumber(n, '.'), de);
  }
  for (const bad of [-1, 1.5, NaN, '5', 2 ** 60]) assert.throws(() => C.formatNumber(bad, NB));
  for (const g of ['sk', 'de', ' ', '', '<', '٬', undefined]) assert.throws(() => C.formatNumber(1000, g), JSON.stringify(g));
  // L1: oddeľovače v textoch jazykov sú povolené
  for (const l of ['sk', 'en', 'de']) assert.ok(C.GROUP_SEPARATORS.includes(JSON.parse(readFileSync(join(TEXTS, `${l}.json`), 'utf8'))['home.stats.group']), l);
});
test('statsLine: hotový riadok HTML, text escapovaný, čísla s oddeľovačom', () => {
  assert.equal(C.statsLine(SK, NB, 1234, 5), `<p class="muted" id="stats">Návštevy: 1${NB}234 · Stiahnuté súbory: 5</p>`);
  assert.equal(C.statsLine(EN, ',', 1234567, 0), '<p class="muted" id="stats">Visits: 1,234,567 · Files extracted: 0</p>');
  assert.equal(C.statsLine(DE, '.', 1234567, 12), '<p class="muted" id="stats">Besuche: 1.234.567 · Extrahierte Dateien: 12</p>');
  assert.equal(C.statsLine('<b>&"\'{visits}/{extracts}', ',', 1, 2), '<p class="muted" id="stats">&lt;b&gt;&amp;&quot;&#39;1/2</p>');
});
test('L1 loadTemplates: všetky texts/<kód>.json (iné mená sa ignorujú), sk a en povinné, oddeľovač zo zoznamu povolených', () => {
  const t = C.loadTemplates(TEXTS);
  assert.deepEqual(Object.keys(t).sort(), readdirSync(TEXTS).filter((f) => /^[a-z]{2}\.json$/.test(f)).map((f) => f.slice(0, 2)).sort());
  assert.deepEqual(t.de, { template: DE, group: '.' });
  const ok = (g = ',') => JSON.stringify({ 'home.stats': 'V {visits} E {extracts}', 'home.stats.group': g });
  const mk = (files) => { const d = tmp('sgorg-tpl-'); for (const [n, v] of Object.entries(files)) writeFileSync(join(d, n), v); return d; };
  const d0 = mk({ 'sk.json': ok(NB), 'en.json': ok(), 'langs.json': '[]', 'xyz.json': 'x', 'DE.json': 'x' });
  assert.deepEqual(Object.keys(C.loadTemplates(d0)).sort(), ['en', 'sk']); rm(d0);
  for (const [what, files] of [['bez en', { 'sk.json': ok(NB) }], ['bez sk', { 'en.json': ok() }], ['zlý oddeľovač', { 'sk.json': ok(' '), 'en.json': ok() }],
    ['chýba oddeľovač', { 'sk.json': JSON.stringify({ 'home.stats': '{visits} {extracts}' }), 'en.json': ok() }],
    ['zlá šablóna de', { 'sk.json': ok(NB), 'en.json': ok(), 'de.json': JSON.stringify({ 'home.stats': '{visits}', 'home.stats.group': '.' }) }]]) {
    const d = mk(files); assert.throws(() => C.loadTemplates(d), undefined, what); rm(d);
  }
});
test('checkTemplate: chýbajúca, zdvojená alebo iná premenná → chyba', () => {
  for (const bad of ['', '   ', 'A {visits}', '{extracts}', '{visits} {visits} {extracts}', '{visits} {extracts} {x}', '{visits} {extracts} }', undefined, 5]) assert.throws(() => C.checkTemplate(bad), String(bad));
  assert.equal(C.checkTemplate(SK), SK);
});
test('countVisits: iba /index.html, /<kód>/index.html (en, de … – L1), /app/index.html so stavom 200/304 a dátumom súboru', () => {
  const text = ['2026-12-01 /index.html 200', '2026-12-01 /en/index.html 304', '2026-12-01 /app/index.html 200', '2026-12-01 /404.html 404',
    '2026-12-01 /sukromie/index.html 200', '2026-12-01 /index.html 403', '2026-12-01 / 403', '2026-12-02 /index.html 200', '2026-12-01 /index.html 200 x',
    ' 2026-12-01 /index.html 200', '2026-12-01 /app/index.html 304', '2026-12-01 /de/index.html 200', '2026-12-01 /de/privacy/index.html 200',
    '2026-12-01 /_404/de.html 404', '2026-12-01 /deu/index.html 200', '2026-12-01 /DE/index.html 200', '2026-12-01 /de/index.html 302', ''].join('\n');
  assert.equal(C.countVisits(text, '2026-12-01'), 5);
});
test('parseData: presný tvar; ďalšie pole (čas, IP), desatinné, záporné, zlý dátum → chyba', () => {
  assert.deepEqual(C.parseData('{"visits":1,"extracts":2,"updated":"2026-12-01"}'), { visits: 1, extracts: 2, updated: '2026-12-01' });
  for (const bad of ['{"visits":1,"extracts":2,"updated":"2026-12-01","ip":"1.2.3.4"}', '{"visits":1,"extracts":2,"updated":"2026-12-01T10:00:00Z"}',
    '{"visits":1.5,"extracts":2,"updated":"2026-12-01"}', '{"visits":-1,"extracts":2,"updated":"2026-12-01"}', '{"extracts":2,"visits":1,"updated":"2026-12-01"}',
    '{"visits":1,"extracts":2}', '[]', 'null', '{"visits":1,"extracts":2,"updated":"2026-12-01","time":1}']) assert.throws(() => C.parseData(bad), bad);
  assert.match(C.serializeData({ visits: 3, extracts: 4, updated: '2026-12-01', ip: 'x', time: 1 }), DATA_RE);
  assert.equal(C.serializeData({ visits: 3, extracts: 4, updated: '2026-12-01', ip: 'x' }), '{"visits":3,"extracts":4,"updated":"2026-12-01"}\n');
});
test('recompute: uzavreté dni sa pripočítajú (od najstaršieho) a ich súbor zmizne; dnešok sa počíta priebežne a neukladá; už započítaný deň sa iba zmaže', () => {
  const d = tmp('sgorg-cnt-'); const data = join(d, 'data'), logs = join(d, 'logs'); mkdirSync(data); mkdirSync(logs);
  const now = Date.parse('2026-12-15T10:00:00Z');
  writeFileSync(join(logs, 'access-2026-12-01.log'), '2026-12-01 /index.html 200\n2026-12-01 /app/index.html 304\n2026-12-01 /404.html 404\n');
  writeFileSync(join(logs, 'access-2026-12-03.log'), '2026-12-03 /en/index.html 200\n');
  writeFileSync(join(logs, 'access-2026-12-15.log'), '2026-12-15 /index.html 200\n2026-12-15 /app/index.html 200\n');
  writeFileSync(join(logs, 'access.log'), '2026-11-30 /index.html 200\n');   // starý log z kroku 05 sa ignoruje
  writeFileSync(join(logs, 'nieco-2026-12-02.log'), '2026-12-02 /index.html 200\n');
  let r = C.recompute(data, logs, C.loadData(data), now);
  assert.deepEqual(r.data, { visits: 3, extracts: 0, updated: '2026-12-03' }); assert.equal(r.live, 2);
  assert.deepEqual(readdirSync(logs).sort(), ['access-2026-12-15.log', 'access.log', 'nieco-2026-12-02.log']);
  assert.match(readFileSync(join(data, C.DATA_FILE), 'utf8'), DATA_RE);
  assert.deepEqual(C.loadData(data), r.data);
  // Pád medzi zápisom dát a zmazaním: súbor dňa ≤ updated sa už nepripočíta, iba zmaže.
  writeFileSync(join(logs, 'access-2026-12-03.log'), '2026-12-03 /en/index.html 200\n');
  r = C.recompute(data, logs, r.data, now);
  assert.equal(r.data.visits, 3); assert.ok(!existsSync(join(logs, 'access-2026-12-03.log')));
  // Prvá minúta po polnoci UTC: včerajšok je ešte otvorený (nginx môže dopisovať), potom sa uzavrie.
  writeFileSync(join(logs, 'access-2026-12-14.log'), '2026-12-14 /index.html 200\n');
  r = C.recompute(data, logs, r.data, Date.parse('2026-12-15T00:00:30Z'));
  assert.equal(r.data.visits, 3); assert.ok(existsSync(join(logs, 'access-2026-12-14.log')));
  r = C.recompute(data, logs, r.data, Date.parse('2026-12-15T00:01:30Z'));
  assert.equal(r.data.visits, 4); assert.equal(r.data.updated, '2026-12-14'); assert.ok(!existsSync(join(logs, 'access-2026-12-14.log')));
  // Chýbajúci priečinok logov = nula, bez chyby.
  assert.equal(C.recompute(data, join(d, 'nie-je'), r.data, now).live, 0);
  rm(d);
});

// ---------- krok 07a: m-2 (stream), m-3 (zlyhaný zápis), m-4 (mtime) ----------
test('m-2 countVisitsFile = countVisits na hraniciach blokov, bez posledného \\n, s dlhým riadkom a viacbajtovými znakmi', () => {
  const d = tmp('sgorg-cvf-'); const f = join(d, 'access-2026-12-01.log');
  const ok = '2026-12-01 /index.html 200\n';
  const variants = [
    '', '\n', ok, ok.trim(), ok.repeat(3) + '2026-12-01 /en/index.html 304',
    ok.repeat(5000), ok.repeat(5000) + 'x'.repeat(70_000) + '\n' + ok,                 // riadok dlhší než blok (64 KiB) sa zahodí, ďalší sa spočíta
    'x'.repeat(70_000) + ok, 'ž'.repeat(40_000) + '\n' + ok + 'ľščťžýáíé'.repeat(9000) + '\n' + ok,   // viacbajtové znaky cez hranicu bloku
    ('2026-12-02 /index.html 200\n' + ok + '2026-12-01 /app/index.html 200 x\n' + '2026-12-01 /404.html 404\n').repeat(4000),
  ];
  for (let i = 0; i < variants.length; i++) {
    writeFileSync(f, variants[i]);
    assert.equal(C.countVisitsFile(f, '2026-12-01'), C.countVisits(variants[i], '2026-12-01'), `variant ${i}`);
  }
  // Hranica bloku presne uprostred riadku (riadky po 27 B, blok 65 536 B): všetky posuny.
  for (let pad = 0; pad < 27; pad++) {
    const t = 'a'.repeat(pad) + '\n' + ok.repeat(4000); writeFileSync(f, t);
    assert.equal(C.countVisitsFile(f, '2026-12-01'), 4000, `posun ${pad}`);
  }
  rm(d);
});
test('m-2 log ≥ 100 MB sa počíta po riadkoch: proces s limitom haldy 32 MB prejde a počet sedí (celý súbor v pamäti by spadol)', () => {
  const d = tmp('sgorg-big-'); const f = join(d, 'access-2026-12-01.log');
  const block = ('2026-12-01 /index.html 200\n2026-12-01 /app/index.html 304\n2026-12-01 /404.html 404\n2026-12-02 /index.html 200\n').repeat(10_000);   // ~1 MB, 20 000 návštev
  const fd = openSync(f, 'w'); for (let i = 0; i < 100; i++) writeSync(fd, block); closeSync(fd);
  assert.ok(statSync(f).size >= 100 * 1024 * 1024 - 1, `veľkosť ${statSync(f).size}`);
  const r = spawnSync(process.execPath, ['--max-old-space-size=32', '--input-type=module', '-e',
    `import { countVisitsFile } from ${JSON.stringify(join(ROOT, 'counter/counter.mjs'))}; process.stdout.write(String(countVisitsFile(${JSON.stringify(f)}, '2026-12-01')) + ' ' + Math.round(process.memoryUsage().rss / 1048576));`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr.slice(0, 300));
  const [n, rss] = r.stdout.split(' ').map(Number);
  assert.equal(n, 2_000_000); console.log(`# 100 MB log: ${n} návštev, RSS ${rss} MB`);
  assert.ok(rss < 120, `RSS ${rss} MB`);
  // Cez recompute: uzavretý deň sa pripočíta a súbor zmizne.
  const data = join(d, 'data'); mkdirSync(data);
  const r2 = C.recompute(data, d, C.loadData(data), Date.parse('2026-12-15T10:00:00Z'));
  assert.equal(r2.data.visits, 2_000_000); assert.ok(!existsSync(f));
  rm(d);
});
test('m-3 recompute: zlyhaný zápis counter.json nepripočíta nič, nezmaže žiadny súbor a nič nestratí; po oprave sa každý deň započíta práve raz', () => {
  const d = tmp('sgorg-fail-'); const data = join(d, 'data'), logs = join(d, 'logs'); mkdirSync(data); mkdirSync(logs);
  const now = Date.parse('2026-12-15T10:00:00Z');
  writeFileSync(join(logs, 'access-2026-12-01.log'), '2026-12-01 /index.html 200\n2026-12-01 /app/index.html 200\n');
  writeFileSync(join(logs, 'access-2026-12-02.log'), '2026-12-02 /en/index.html 304\n');
  writeFileSync(join(logs, 'access-2026-12-15.log'), '2026-12-15 /index.html 200\n');
  mkdirSync(join(data, C.DATA_FILE));                    // zápis (rename na adresár) zlyhá
  const start = { visits: 7, extracts: 3, updated: '2026-11-30' };
  let r = C.recompute(data, logs, start, now);
  assert.deepEqual(r.data, start, 'stav sa nesmie zmeniť'); assert.equal(r.live, 4, 'nezapísané dni sa ukážu ako priebežné');
  assert.deepEqual(readdirSync(logs).sort(), ['access-2026-12-01.log', 'access-2026-12-02.log', 'access-2026-12-15.log']);
  r = C.recompute(data, logs, r.data, now);              // opakovaný pokus nič nepripočíta
  assert.deepEqual(r.data, start); assert.equal(r.live, 4);
  rmdirSync(join(data, C.DATA_FILE));                    // oprava
  r = C.recompute(data, logs, r.data, now);
  assert.deepEqual(r.data, { visits: 10, extracts: 3, updated: '2026-12-02' }); assert.equal(r.live, 1);
  assert.deepEqual(readdirSync(logs), ['access-2026-12-15.log']);
  assert.deepEqual(C.loadData(data), r.data);
  r = C.recompute(data, logs, r.data, now);              // znovu: nič navyše
  assert.equal(r.data.visits, 10);
  rm(d);
});
test('m-3 recompute: nečitateľný deň v strede zastaví ukladanie ďalších dní (poradie), predošlé sa uložia, ďalšie sa ukážu priebežne a po oprave sa započítajú raz', () => {
  const d = tmp('sgorg-blk-'); const data = join(d, 'data'), logs = join(d, 'logs'); mkdirSync(data); mkdirSync(logs);
  const now = Date.parse('2026-12-15T10:00:00Z');
  writeFileSync(join(logs, 'access-2026-12-01.log'), '2026-12-01 /index.html 200\n');
  mkdirSync(join(logs, 'access-2026-12-02.log'));        // nečitateľný (adresár)
  writeFileSync(join(logs, 'access-2026-12-03.log'), '2026-12-03 /index.html 200\n2026-12-03 /index.html 200\n');
  let r = C.recompute(data, logs, C.loadData(data), now);
  assert.deepEqual(r.data, { visits: 1, extracts: 0, updated: '2026-12-01' }); assert.equal(r.live, 2);
  assert.deepEqual(readdirSync(logs).sort(), ['access-2026-12-02.log', 'access-2026-12-03.log']);
  rmdirSync(join(logs, 'access-2026-12-02.log')); writeFileSync(join(logs, 'access-2026-12-02.log'), '2026-12-02 /index.html 200\n');
  r = C.recompute(data, logs, r.data, now);
  assert.deepEqual(r.data, { visits: 4, extracts: 0, updated: '2026-12-03' }); assert.deepEqual(readdirSync(logs), []);
  rm(d);
});
test('m-3 server: zlyhaný zápis pri POST → 503 a extracts sa nezmení; po oprave 204 a počíta sa práve raz; to isté pre výpočet A (HUP)', async () => {
  const d = tmp('sgorg-srv3-'); mkdirSync(join(d, 'logs'), { recursive: true });
  writeFileSync(join(d, 'logs', 'access-2026-12-01.log'), '2026-12-01 /index.html 200\n2026-12-01 /en/index.html 200\n');
  const S = await startServer(d);                        // pri štarte sa deň uloží (counter.json existuje)
  assert.equal((await stats(S)).visits, 2);
  await post(S, 'op=extract'); assert.equal((await stats(S)).extracts, 1);
  const file = join(d, 'data', C.DATA_FILE), saved = readFileSync(file, 'utf8');
  // zápis zlyhá: na mieste dočasného súboru je adresár (open na zápis zlyhá)
  mkdirSync(join(d, 'data', `${C.DATA_FILE}.tmp`));
  let r = await post(S, 'op=extract'); assert.equal(r.status, 503); assert.equal(await r.text(), '');
  assert.equal((await stats(S)).extracts, 1, 'pamäť sa nesmie zmeniť'); assert.equal(readFileSync(file, 'utf8'), saved);
  writeFileSync(join(d, 'logs', 'access-2026-12-05.log'), '2026-12-05 /index.html 200\n');
  S.p.kill('SIGHUP'); await new Promise((ok) => setTimeout(ok, 200));
  assert.ok(existsSync(join(d, 'logs', 'access-2026-12-05.log')), 'deň sa nesmie zmazať pri zlyhanom zápise');
  assert.equal((await stats(S)).visits, 3, 'zatiaľ ako priebežný'); assert.equal(readFileSync(file, 'utf8'), saved);
  rmdirSync(join(d, 'data', `${C.DATA_FILE}.tmp`));
  r = await post(S, 'op=extract'); assert.equal(r.status, 204); assert.equal((await stats(S)).extracts, 2);
  S.p.kill('SIGHUP'); await new Promise((ok) => setTimeout(ok, 200));
  assert.ok(!existsSync(join(d, 'logs', 'access-2026-12-05.log')));
  assert.deepEqual(C.loadData(join(d, 'data')), { visits: 3, extracts: 2, updated: '2026-12-05' });
  assert.equal((await stats(S)).visits, 3, 'práve raz');
  await stop(S); assert.equal(S.out, ''); rm(d);
});
test('m-4 saveData: mtime a atime counter.json (aj priečinka) = 00:00 UTC dňa `updated`, nie čas zápisu; platí aj po POST', async () => {
  const d = tmp('sgorg-mt-'); mkdirSync(join(d, 'data'));
  C.saveData(join(d, 'data'), { visits: 5, extracts: 1, updated: '2026-12-01' });
  const want = Date.parse('2026-12-01T00:00:00Z');
  for (const p of [join(d, 'data', C.DATA_FILE), join(d, 'data')]) { const st = statSync(p); assert.equal(st.mtimeMs, want, p); assert.equal(st.atimeMs, want, p); }
  assert.deepEqual(readdirSync(join(d, 'data')), [C.DATA_FILE]);
  rm(d);
  const e = tmp('sgorg-mt2-'); const S = await startServer(e);   // nový stav: updated 1970-01-01
  await post(S, 'op=extract'); await stop(S);
  const st = statSync(join(e, 'data', C.DATA_FILE)); assert.equal(st.mtimeMs, 0); assert.equal(st.atimeMs, 0);
  rm(e);
});

// ---------- server ----------
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
async function startServer(dir, { code = join(ROOT, 'counter') } = {}) {
  const port = await freePort();
  for (const n of ['data', 'logs']) mkdirSync(join(dir, n), { recursive: true });
  const p = spawn(process.execPath, [join(code, 'server.mjs')], { env: { PORT: String(port), DATA_DIR: join(dir, 'data'), LOG_DIR: join(dir, 'logs'), TEXTS_DIR: TEXTS }, stdio: ['ignore', 'pipe', 'pipe'] });
  const S = { p, port, url: `http://127.0.0.1:${port}`, out: '', exit: null };
  p.stdout.on('data', (d) => (S.out += d)); p.stderr.on('data', (d) => (S.out += d));
  S.exited = new Promise((ok) => p.on('exit', (c) => { S.exit = c; ok(c); }));
  for (let i = 0; i < 100 && S.exit === null; i++) { try { await fetch(S.url + '/stats.json'); return S; } catch { await new Promise((r) => setTimeout(r, 30)); } }
  return S;
}
const stop = async (S) => { if (S.exit === null) { S.p.kill('SIGTERM'); await S.exited; } };
const post = (S, body, extra = {}) => fetch(S.url + '/api/count', { method: 'POST', body, ...extra });
const stats = async (S) => (await fetch(S.url + '/stats.json')).json();

test('server: POST op=extract ×3 → 204 a extracts +3 (uložené); zlé telo, veľké telo, iná metóda → 4xx a počet sa nemení; /stats.json, /_stats/sk|en; ticho na stdout/stderr', async () => {
  const d = tmp('sgorg-srv-'); const S = await startServer(d);
  assert.equal(S.exit, null, 'server nenaštartoval: ' + S.out);
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(await stats(S), { visits: 0, extracts: 0, updated: today });
  for (let i = 0; i < 3; i++) { const r = await post(S, 'op=extract'); assert.equal(r.status, 204); assert.equal((await r.text()), ''); }
  assert.equal((await stats(S)).extracts, 3);
  for (const bad of ['', 'op=extrac', 'op=extract\n', 'op=Extract', ' op=extract', 'op=extract&x=1', 'op=extract&name=tajne.txt', 'op=extractop=extract', 'x'.repeat(17), 'x'.repeat(5000)]) {
    const r = await post(S, bad); assert.equal(r.status, 400, JSON.stringify(bad)); await r.arrayBuffer();
  }
  const bytes = await post(S, new Uint8Array([0x6f, 0x70, 0x3d, 0x65, 0x78, 0x74, 0x72, 0x61, 0x63, 0x74])); assert.equal(bytes.status, 204, 'telo ako bajty = rovnaké');
  for (const m of ['GET', 'PUT', 'DELETE']) { const r = await fetch(S.url + '/api/count', { method: m }); assert.equal(r.status, 405, m); }
  assert.equal((await fetch(S.url + '/api/count?x=1', { method: 'POST', body: 'op=extract' })).status, 404, 'iná adresa');
  assert.equal((await fetch(S.url + '/stats.json', { method: 'POST', body: 'x' })).status, 405);
  assert.equal((await fetch(S.url + '/_stats/xx')).status, 404); assert.equal((await fetch(S.url + '/')).status, 404);
  assert.equal((await fetch(S.url + '/_stats/DE')).status, 404); assert.equal((await fetch(S.url + '/_stats/constructor')).status, 404);
  const js = await fetch(S.url + '/stats.json');
  assert.equal(js.headers.get('content-type'), 'application/json');
  assert.equal(await js.text(), `{"visits":0,"extracts":4,"updated":"${today}"}`);
  assert.equal(await (await fetch(S.url + '/_stats/sk')).text(), '<p class="muted" id="stats">Návštevy: 0 · Stiahnuté súbory: 4</p>');
  assert.equal(await (await fetch(S.url + '/_stats/en')).text(), '<p class="muted" id="stats">Visits: 0 · Files extracted: 4</p>');
  assert.equal(await (await fetch(S.url + '/_stats/de')).text(), '<p class="muted" id="stats">Besuche: 0 · Extrahierte Dateien: 4</p>');
  assert.match(readFileSync(join(d, 'data', C.DATA_FILE), 'utf8'), DATA_RE);
  assert.deepEqual(readdirSync(join(d, 'data')), [C.DATA_FILE], 'žiadny ďalší súbor (ani dočasný)');
  // Reštart: počty ostanú.
  await stop(S); const S2 = await startServer(d);
  assert.equal((await stats(S2)).extracts, 4);
  await stop(S2);
  assert.equal(S.out + S2.out, '', 'server nesmie nič vypisovať');
  rm(d);
});
test('server: výpočet A pri štarte a na SIGHUP (uzavretý deň sa pripočíta a súbor zmizne, dnešok priebežne)', async () => {
  const d = tmp('sgorg-srv-'); mkdirSync(join(d, 'logs'), { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(join(d, 'logs', 'access-2026-12-01.log'), '2026-12-01 /index.html 200\n2026-12-01 /en/index.html 200\n');
  const S = await startServer(d);
  assert.deepEqual(await stats(S), { visits: 2, extracts: 0, updated: today });
  assert.ok(!existsSync(join(d, 'logs', 'access-2026-12-01.log')));
  writeFileSync(join(d, 'logs', `access-${today}.log`), `${today} /app/index.html 200\n${today} /index.html 304\n${today} /404.html 404\n`);
  S.p.kill('SIGHUP'); await new Promise((r) => setTimeout(r, 200));
  assert.equal((await stats(S)).visits, 4);
  assert.ok(existsSync(join(d, 'logs', `access-${today}.log`)), 'dnešný log ostáva');
  assert.deepEqual(C.loadData(join(d, 'data')), { visits: 2, extracts: 0, updated: '2026-12-01' }, 'dnešok sa neukladá');
  await stop(S); assert.equal(S.out, ''); rm(d);
});
test('server: poškodené dáta alebo zlé texty → koniec s kódom 1 bez výpisu, dáta sa neprepíšu (počty sa nestratia)', async () => {
  const d = tmp('sgorg-srv-'); mkdirSync(join(d, 'data'), { recursive: true });
  const bad = '{"visits":5,"extracts":2,"updated":"2026-12-01","ip":"1.2.3.4"}\n';
  writeFileSync(join(d, 'data', C.DATA_FILE), bad);
  const S = await startServer(d); await S.exited;
  assert.equal(S.exit, 1); assert.equal(S.out, ''); assert.equal(readFileSync(join(d, 'data', C.DATA_FILE), 'utf8'), bad);
  rm(d);
  // zlé texty (home.stats bez {extracts})
  const d2 = tmp('sgorg-srv-'); const t = join(d2, 'texts'); mkdirSync(t);
  for (const l of ['sk', 'en']) writeFileSync(join(t, `${l}.json`), JSON.stringify({ 'home.stats': 'Návštevy: {visits}', 'home.stats.group': ',' }));
  const port = await freePort();
  const p = spawn(process.execPath, [join(ROOT, 'counter/server.mjs')], { env: { PORT: String(port), DATA_DIR: d2, LOG_DIR: d2, TEXTS_DIR: t }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (x) => (out += x)); p.stderr.on('data', (x) => (out += x));
  assert.equal(await new Promise((ok) => p.on('exit', ok)), 1); assert.equal(out, '');
  rm(d2);
});
test('counter/*.mjs: bez knižníc (iba node:*), bez console/process.stdout, bez čítania hlavičiek, IP ani času do dát', () => {
  for (const f of ['counter.mjs', 'server.mjs']) {
    // kód bez komentárov (komentáre popisujú, čo sa NEčíta)
    const src = readFileSync(join(ROOT, 'counter', f), 'utf8').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '').replace(/\/\*.*?\*\//g, '')).join('\n');
    for (const m of src.matchAll(/from '([^']+)'/g)) assert.ok(m[1].startsWith('node:') || m[1] === './counter.mjs', `${f}: import ${m[1]}`);
    assert.ok(!/console\.|process\.stdout|process\.stderr/.test(src), `${f}: výpis`);
    assert.ok(!/req\.headers|remoteAddress|socket\.remote|x-forwarded|x-real-ip|user-agent/i.test(src), `${f}: hlavičky alebo IP klienta`);
    assert.ok(!/require\(|eval\(|child_process|fetch\(/.test(src), `${f}: nepovolené API`);
  }
});

// ---------- mutácie: počítadlo uloží čas alebo IP → zachytené ----------
async function runMutant(editCounter, editServer) {
  const d = tmp('sgorg-mut-'); const code = join(d, 'code'); cpSync(join(ROOT, 'counter'), code, { recursive: true });
  for (const [f, fn] of [['counter.mjs', editCounter], ['server.mjs', editServer]]) {
    if (!fn) continue; const p = join(code, f); const o = readFileSync(p, 'utf8'); const m = fn(o); assert.notEqual(m, o, `mutácia ${f} nič nezmenila`); writeFileSync(p, m);
  }
  const S = await startServer(d, { code }); await post(S, 'op=extract'); await stop(S);
  const text = readFileSync(join(d, 'data', C.DATA_FILE), 'utf8'); rm(d);
  return text;
}
test('mutácia: počítadlo uloží čas → kontrola tvaru dát zlyhá', async () => {
  const text = await runMutant((s) => s.replace('const text = serializeData(d);\n  parseData(text);', "const text = JSON.stringify({ ...d, time: new Date().toISOString() }) + '\\n';"));
  assert.doesNotMatch(text, DATA_RE); assert.throws(() => C.parseData(text));
});
test('mutácia: počítadlo uloží IP klienta → kontrola tvaru dát zlyhá', async () => {
  const text = await runMutant(
    (s) => s.replace('const text = serializeData(d);\n  parseData(text);', "const text = JSON.stringify(d) + '\\n';"),
    (s) => s.replace('const next = { ...data, extracts: data.extracts + 1 };', 'const next = { ...data, extracts: data.extracts + 1, ip: req.socket.remoteAddress };'));
  assert.match(text, /"ip":"[^"]+"/); assert.doesNotMatch(text, DATA_RE);
});
test('kontrola: nezmenené počítadlo uloží presný tvar (základ mutácií)', async () => {
  const text = await runMutant(null, null);
  assert.match(text, DATA_RE);
});
