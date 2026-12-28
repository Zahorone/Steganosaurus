// Krok Org P1: voľba „Pre X (900 × 900)“ pri vkladaní a hláška pri výbere z JPEG (TARGET=web / offline).
//   A. image.js: fitSize (rozmery zo zadania), downscaleRGBA (priemerovanie plôch, determinizmus, priehľadnosť bez
//      tmavých okrajov, pevný odtlačok výstupu).
//   B. Worker (zdroj presne ako ho skladá stránka, node:worker_threads): fitX → kapacita = výpočet SG2, vloženie
//      zmenšeného → výber OK, výstup PNG; odmietnutia (≤ 900 × 900, šedý, JPEG); výber z JPEG = jpegNotSupported.
//      Argon2id je v teste malý (zástupný KDF) – produkčný 2 GiB ani 256 MiB sa nespúšťa.
//   C. UI na falošnom DOM (kópia zjednodušeného harnessu z mobil-web.test.mjs): políčko iba pri obrázku > 900 px,
//      predvolene vypnuté, nápoveda iba pri zapnutí, vkladá sa zmenšený obrázok, vypnutie vráti pôvodný; JPEG pri
//      výbere = msg.jpegNoData, pri vkladaní ostáva msg.jpegNotSupported.
//   Krok N1 (doplnené pokrytie dnešného správania, src/ bez zmeny): B5 a C10 = farebný šum ±1 okolo šedej, ktorý po zmenšení
//      vyjde šedý (P1 MINOR 2); C6 – C9 = súbehy pri čakajúcom fitX (P1 MINOR 3).
//   D. Texty: nové kľúče v 7 jazykoch, „X“ sa neprekladá, msg.deviceMobile preč, nič sa neukladá.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import vm from 'node:vm';
import { root, makeRaster, randomData, scriptText, sha256hex } from './helpers.mjs';
import { encodePNG, loadImage, fitSize, downscaleRGBA, allSlotPixelsGray } from '../src/image.js';
import * as SG1 from '../src/sg1.js';
import * as SG2 from '../src/sg2.js';

const BUILD = join(root, 'scripts/build_app_page.sh');
const LANGS = ['sk', 'en', 'de', 'ru', 'zh', 'ja', 'fa'];
const DICT = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(join(root, 'i18n', l + '.json'), 'utf8'))]));
const SK = DICT.sk, EN = DICT.en;
const blockOf = (html, id) => scriptText(html, id).replace(/^\n/, '');
const build = (env) => spawnSync('bash', [BUILD], { env: { ...process.env, ...env }, encoding: 'utf8' });
const ab = (u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
const u8 = (v) => new Uint8Array(v);

let work, web, off;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'sg-p1-'));
  const w = build({ TARGET: 'web', OUT: join(work, 'web.html') });
  assert.equal(w.status, 0, 'build web: ' + w.stderr);
  web = readFileSync(join(work, 'web.html'), 'utf8');
  const o = build({ TARGET: 'offline', OUT: join(work, 'off.html') });
  assert.equal(o.status, 0, 'build offline: ' + o.stderr);
  off = readFileSync(join(work, 'off.html'), 'utf8');
});
after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

/* ==================================================================== A. image.js */
test('A1 fitSize: rozmery zo zadania, pomer strán, nikdy nezväčšuje', () => {
  const cases = [[4032, 3024, 900, 675], [1000, 400, 900, 360], [400, 2000, 180, 900], [900, 900, 900, 900], [899, 1200, 674, 900],
    [1200, 899, 900, 674], [901, 900, 900, 899], [3000, 3000, 900, 900], [100, 50, 100, 50], [5000, 1, 900, 1], [1, 5000, 1, 900]];
  for (const [w, h, tw, th] of cases) assert.deepEqual(fitSize(w, h, 900), { width: tw, height: th }, `${w}×${h}`);
  for (const bad of [[0, 5, 900], [5, -1, 900], [1.5, 5, 900], [5, 5, 0], ['5', 5, 900]]) {
    assert.throws(() => fitSize(...bad), (e) => e.code === 'param', JSON.stringify(bad));
  }
});

test('A2 downscaleRGBA: presný priemer plôch (aj necelý pomer), jednofarebný obrázok ostane presne rovnaký', () => {
  // 4 × 1 → 2 × 1: priemer dvojíc.
  const r = new Uint8Array([10, 20, 30, 255, 30, 40, 50, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  assert.deepEqual([...downscaleRGBA(r, 4, 1, 2, 1)], [20, 30, 40, 255, 128, 128, 128, 255]);
  // 3 × 1 → 2 × 1: cieľ 0 = (p0·2 + p1·1) / 3, cieľ 1 = (p1·1 + p2·2) / 3.
  const r3 = new Uint8Array([0, 0, 0, 255, 90, 90, 90, 255, 180, 180, 180, 255]);
  assert.deepEqual([...downscaleRGBA(r3, 3, 1, 2, 1)], [30, 30, 30, 255, 150, 150, 150, 255]);
  // Jednofarebný 1001 × 777 → 900 × 698: každá zložka presne rovnaká.
  const { width, height } = fitSize(1001, 777, 900);
  const one = new Uint8Array(1001 * 777 * 4);
  for (let i = 0; i < one.length; i += 4) one.set([201, 7, 99, 255], i);
  const out = downscaleRGBA(one, 1001, 777, width, height);
  assert.equal(out.length, width * height * 4);
  for (let i = 0; i < out.length; i += 4) assert.deepEqual([out[i], out[i + 1], out[i + 2], out[i + 3]], [201, 7, 99, 255]);
  assert.throws(() => downscaleRGBA(one, 1001, 777, 1002, 777), (e) => e.code === 'param', 'nezväčšuje');
  assert.throws(() => downscaleRGBA(one, 1001, 776, 900, 600), (e) => e.code === 'param', 'dĺžka rgba');
});

test('A3 downscaleRGBA: determinizmus – rovnaký vstup = rovnaké bajty, pevný odtlačok (aj PNG)', async () => {
  const src = makeRaster(1237, 911, 41, (x, y) => ((x * 7 + y * 13) % 5 === 0 ? 0 : (x + y) % 256));
  const d = fitSize(1237, 911, 900);
  const a = downscaleRGBA(src.rgba, 1237, 911, d.width, d.height);
  const b = downscaleRGBA(src.rgba.slice(), 1237, 911, d.width, d.height);
  assert.deepEqual(d, { width: 900, height: 663 });
  assert.equal(sha256hex(a), sha256hex(b));
  // Odtlačok výpočtu (celé čísla, jedno zaokrúhlenie): zmena algoritmu musí zmeniť tento test.
  assert.equal(sha256hex(a), '2e3edebea91fc4f5f9e1a7b718bed6e70b622b20d16b38fe93445a705807b908');
  const p1 = await encodePNG(a, d.width, d.height), p2 = await encodePNG(b, d.width, d.height);
  assert.equal(sha256hex(p1), sha256hex(p2), 'PNG z rovnakých pixelov = rovnaké bajty');
  const back = await loadImage(p1);
  assert.equal(sha256hex(back.rgba), sha256hex(a), 'PNG je bezstratové');
});

test('A4 priehľadnosť: premultiplikovane – priehľadné čierne body nestmavia okraj, úplne priehľadné = 0', () => {
  // 1200 × 1200: ľavých 601 stĺpcov nepriehľadná červená (hranica mimo mriežky cieľa), pravá polovica úplne priehľadná ČIERNA (rgb 0) → 900 × 900.
  const w = 1200, h = 1200, s = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) s.set(x < 601 ? [255, 0, 0, 255] : [0, 0, 0, 0], (y * w + x) * 4);
  const o = downscaleRGBA(s, w, h, 900, 900);
  let partial = 0;
  for (let i = 0; i < o.length; i += 4) {
    const a = o[i + 3];
    if (a === 0) { assert.deepEqual([o[i], o[i + 1], o[i + 2]], [0, 0, 0]); continue; }
    if (a < 255) partial++;
    assert.deepEqual([o[i], o[i + 1], o[i + 2]], [255, 0, 0], 'okrajový bod ostane červený (nie tmavší) pri alfe ' + a);
  }
  assert.ok(partial > 0, 'okraj má čiastočnú alfu');
  // Biela s alfou 255 a priehľadná čierna 1:1 → biela s alfou 128 (nie šedá 128, 128, 128).
  assert.deepEqual([...downscaleRGBA(new Uint8Array([255, 255, 255, 255, 0, 0, 0, 0]), 2, 1, 1, 1)], [255, 255, 255, 128]);
});

/* ==================================================================== B. Worker */
const SMALL = { full: { m: 256, t: 1, p: 4 }, mobile: { m: 128, t: 1, p: 4 } };
/** Zástupný KDF: 2 GiB aj 256 MiB sa nahradia malými rôznymi parametrami (nič veľké sa nepočíta). */
function kdfStub() {
  return `(function () {
  const K = globalThis.SteganosaurusKDF;
  globalThis.SteganosaurusKDF = Object.freeze(Object.assign({}, K, { master: function (pw, salt, p) {
    if (p.m === 2097152) p = ${JSON.stringify(SMALL.full)};
    else if (p.m === 262144) p = ${JSON.stringify(SMALL.mobile)};
    else throw new Error('test: neočakávané parametre');
    return K.master(pw, salt, p);
  } }));
})();`;
}
function workerSource(html) {
  const ctx = vm.createContext({});
  vm.runInContext(blockOf(html, 'loader-src'), ctx);
  const bundle = ctx.SGLoader.bundle({ image: blockOf(html, 'mod-image'), sg1: blockOf(html, 'mod-sg1'), sg2: blockOf(html, 'mod-sg2'), steg: blockOf(html, 'mod-steg') });
  return [blockOf(html, 'kdf-src'), kdfStub(), bundle, blockOf(html, 'page-data'), blockOf(html, 'app-worker'), blockOf(html, 'worker-glue')].join('\n');
}
function startWorker(src) {
  const shim = "const { parentPort } = require('node:worker_threads');\n" +
    'globalThis.self = globalThis;\nglobalThis.postMessage = (m, t) => parentPort.postMessage(m, t);\n' +
    "parentPort.on('message', (d) => self.onmessage({ data: d }));\n";
  const w = new Worker(shim + src, { eval: true });
  let seq = 0;
  const pending = new Map();
  w.on('message', (m) => {
    if (Object.hasOwn(m, 'progress')) return;
    const p = pending.get(m.id);
    pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(m.error);
  });
  w.on('error', (e) => { for (const [, p] of pending) p.reject(e); });
  return {
    call: (cmd, payload = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); w.postMessage({ id, cmd, ...payload }); }),
    stop: () => w.terminate(),
  };
}
async function rejects(p) { try { await p; } catch (e) { return e; } assert.fail('prešlo bez chyby'); }

test('B1 worker fitX: 1200 × 1000 → 900 × 750, pixely = downscaleRGBA, kapacita = SG2.capacity z bodov zmenšeného', async () => {
  for (const html of [web, off]) {
    const W = startWorker(workerSource(html));
    try {
      await W.call('init', { device: 'desktop' });
      const src = makeRaster(1200, 1000, 5);
      const png = await encodePNG(src.rgba, 1200, 1000);
      const r = await W.call('fitX', { image: ab(png) });
      assert.deepEqual([r.width, r.height, r.wasReduced], [900, 750, false]);
      const back = await loadImage(u8(r.png));
      assert.deepEqual([back.width, back.height], [900, 750]);
      const want = downscaleRGBA(src.rgba, 1200, 1000, 900, 750);
      assert.equal(sha256hex(back.rgba), sha256hex(want), 'Worker = image.downscaleRGBA (rovnaká cesta)');
      assert.equal(r.pointCount, SG1.slots(want) / 3);
      const c = await W.call('capacity', { pointCount: r.pointCount, name: '' });
      assert.equal(c.capacity, SG2.capacity(SG1.slots(want) / 3, 0));
      // Determinizmus cez Worker: druhé volanie = rovnaké bajty PNG.
      const r2 = await W.call('fitX', { image: ab(png) });
      assert.equal(sha256hex(u8(r2.png)), sha256hex(u8(r.png)));
    } finally { await W.stop(); }
  }
});

test('B2 kapacita pri 900 × 900 (nepriehľadný) = výpočet SG2 ≈ 295 KiB', async () => {
  const W = startWorker(workerSource(web));
  try {
    await W.call('init', { device: 'desktop' });
    const src = makeRaster(1800, 1800, 9);
    const r = await W.call('fitX', { image: ab(await encodePNG(src.rgba, 1800, 1800)) });
    assert.deepEqual([r.width, r.height, r.pointCount], [900, 900, 900 * 900]);
    const c = await W.call('capacity', { pointCount: r.pointCount, name: '' });
    assert.equal(c.capacity, SG2.capacity(900 * 900, 0));
    assert.ok(c.capacity > 295 * 1024 && c.capacity < 298 * 1024, String(c.capacity));
  } finally { await W.stop(); }
});

test('B3 okruh: Pre X (4032 × 3024 → 900 × 675) → vloženie → výber OK; výstup PNG 900 × 675', async () => {
  const W = startWorker(workerSource(web));
  try {
    await W.call('init', { device: 'desktop' });
    const src = makeRaster(4032, 3024, 3);
    const fit = await W.call('fitX', { image: ab(await encodePNG(src.rgba, 4032, 3024)) });
    assert.deepEqual([fit.width, fit.height], [900, 675]);
    const data = randomData(150000, 'P1');
    for (const profile of ['full', 'mobile']) {
      const e = await W.call('embed', { data: ab(data), name: 'tajne.pdf', image: fit.png.slice(0), password: 'heslo', profile });
      const png = u8(e.png);
      assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 'výstup PNG');
      const img = await loadImage(png);
      assert.deepEqual([img.width, img.height], [900, 675]);
      const x = await W.call('extract', { image: ab(png), password: 'heslo', profiles: ['mobile', 'full'] });
      assert.equal(x.name, 'tajne.pdf'); assert.equal(x.profile, profile);
      assert.equal(sha256hex(u8(x.data)), sha256hex(data));
    }
  } finally { await W.stop(); }
});

test('B4 worker fitX: ≤ 900 × 900 = param; šedý a paleta odmietnuté ako pri vkladaní; JPEG = jpegNotSupported', async () => {
  const W = startWorker(workerSource(web));
  try {
    await W.call('init', { device: 'desktop' });
    for (const [w, h] of [[900, 900], [64, 48], [900, 10]]) {
      const r = makeRaster(w, h, 2);
      assert.deepEqual(await rejects(W.call('fitX', { image: ab(await encodePNG(r.rgba, w, h)) })), { code: 'param' }, `${w}×${h}`);
    }
    const gray = new Uint8Array(1000 * 950 * 4);
    for (let i = 0; i < gray.length; i += 4) { const v = (i >> 4) & 255; gray.set([v, v, v, 255], i); }
    assert.deepEqual(await rejects(W.call('fitX', { image: ab(await encodePNG(gray, 1000, 950)) })), { code: 'unsupportedGrayOrPalette' });
    const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    assert.deepEqual(await rejects(W.call('fitX', { image: ab(jpeg) })), { code: 'jpegNotSupported' });
    // Výber z JPEG: chyba z čítania obrázka, ešte pred Argon2id → UI ukáže msg.jpegNoData.
    assert.deepEqual(await rejects(W.call('extract', { image: ab(jpeg), password: 'x', profiles: ['mobile', 'full'] })), { code: 'jpegNotSupported' });
  } finally { await W.stop(); }
});

/** Krok N1: farebný obrázok so šumom ±1 okolo šedej. V každom bloku 2 × 2 je jediná zložka jedného bodu posunutá o ±1, takže
 *  priemer bloku (posun ±0,25) sa zaokrúhli späť na šedú. Rozmery párne, zmenšenie presne na polovicu. */
function nearGrayRaster(w, h) {
  const px = new Uint8Array(w * h * 4).fill(255);
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const n = (y / 2) * (w / 2) + x / 2, v = 20 + (n * 31) % 200;
    for (let k = 0; k < 4; k++) px.fill(v, ((y + (k >> 1)) * w + x + (k & 1)) * 4, ((y + (k >> 1)) * w + x + (k & 1)) * 4 + 3);
    const k = n % 4;
    px[((y + (k >> 1)) * w + x + (k & 1)) * 4 + n % 3] += (n >> 2) % 2 ? 1 : -1;
  }
  return px;
}

test('B5 (N1, doplnené pokrytie) worker fitX: farebný šum ±1 okolo šedej → zmenšený je celý šedý = unsupportedGrayOrPalette; pôvodný sa vloží a vyberie', async () => {
  const W = startWorker(workerSource(web));
  try {
    await W.call('init', { device: 'desktop' });
    const w = 1800, h = 1200, rgba = nearGrayRaster(w, h);
    assert.equal(allSlotPixelsGray(rgba), false, 'pôvodný je farebný');
    assert.equal(allSlotPixelsGray(downscaleRGBA(rgba, w, h, 900, 600)), true, 'zmenšený je celý šedý');
    const png = await encodePNG(rgba, w, h);
    const i = await W.call('inspect', { image: ab(png) });
    assert.deepEqual([i.width, i.height, i.pointCount], [w, h, w * h], 'pôvodný prejde kontrolou pri výbere obrázka');
    assert.deepEqual(await rejects(W.call('fitX', { image: ab(png) })), { code: 'unsupportedGrayOrPalette' });
    const data = randomData(5000, 'N1');
    const e = await W.call('embed', { data: ab(data), name: 'n1.bin', image: ab(png), password: 'heslo', profile: 'mobile' });
    const x = await W.call('extract', { image: ab(u8(e.png)), password: 'heslo', profiles: ['mobile', 'full'] });
    assert.equal(x.name, 'n1.bin');
    assert.equal(sha256hex(u8(x.data)), sha256hex(data));
  } finally { await W.stop(); }
});

/* ==================================================================== C. UI (falošný DOM) */
class El {
  constructor(doc, tag, id) {
    this.doc = doc; this.tagName = tag; this.id = id || ''; this.children = []; this._text = ''; this.value = ''; this.hidden = false;
    this.disabled = false; this.attrs = {}; this.listeners = {}; this.className = ''; this.tabIndex = 0; this.files = null;
    this.parentElement = null;
    this.classList = { set: new Set(), toggle(c, on) { (on === undefined ? !this.set.has(c) : on) ? this.set.add(c) : this.set.delete(c); },
      add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, contains(c) { return this.set.has(c); } };
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
  append(...cs) { for (const c of cs) this.appendChild(c); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); }
  insertBefore(c, ref) { if (c.parentElement) c.remove(); const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentElement = this; return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  focus() { this.doc.activeElement = this; }
  click() { if (this.onclick) return this.onclick({}); }
  dispatch(t, ev = {}) { ev.preventDefault = () => {}; ev.stopPropagation = () => {}; for (const f of this.listeners[t] || []) f(ev); }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}
const SCRIPTS = ['kdf-src', 'mod-image', 'mod-sg1', 'mod-sg2', 'mod-steg', 'loader-src', 'page-data', 'app-util', 'app-worker', 'worker-glue',
  ...LANGS.map((l) => 'i18n-' + l), 'i18n-langs'];
function makeDoc(html) {
  const d = { els: new Map(), list: [], anchors: [], activeElement: null };
  const body = html.slice(html.indexOf('<body>'), html.indexOf('<script id=')).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  for (const m of body.matchAll(/<(\w+)(\s[^>]*)?>([^<]*)/g)) {
    if (m[1] === 'body') continue;
    const attrs = m[2] || '';
    const id = (attrs.match(/\sid="([\w-]+)"/) || [])[1];
    const e = new El(d, m[1].toUpperCase(), id);
    e._text = m[3].trim();
    if (/\shidden[\s>]|\shidden$/.test(attrs)) e.hidden = true;
    if (/\sdisabled(\s|$)/.test(attrs)) e.disabled = true;
    if (/\schecked(\s|$)/.test(attrs)) e.checked = true;
    else if (/\stype="(radio|checkbox)"/.test(attrs)) e.checked = false;
    for (const a of attrs.matchAll(/\s([\w-]+)="([^"]*)"/g)) if (a[1] !== 'id' && a[1] !== 'class') e.attrs[a[1]] = a[2];
    e.className = (attrs.match(/\sclass="([^"]*)"/) || [])[1] || '';
    d.list.push(e);
    if (id) d.els.set(id, e);
  }
  for (const id of SCRIPTS) if (html.includes(`<script id="${id}"`)) { const e = new El(d, 'SCRIPT', id); e._text = scriptText(html, id); d.els.set(id, e); }
  d.els.get('tab-embed').parentElement = new El(d, 'DIV', 'tablist');
  d.documentElement = new El(d, 'HTML');
  Object.assign(d, {
    getElementById: (id) => d.els.get(id) || null,
    createElement: (t) => { const e = new El(d, t.toUpperCase()); if (t === 'a') d.anchors.push(e); return e; },
    querySelectorAll: (sel) => {
      const m = /^\[(data-i18n(?:-aria-label)?)\]$/.exec(sel);
      if (m) return d.list.filter((e) => m[1] in e.attrs);
      if (sel === 'input, .slot .btn, .tabs button') return d.list.filter((e) => e.tagName === 'INPUT' || /-btn$|^tab-/.test(e.id));
      throw new Error('selektor ' + sel);
    },
    head: { appendChild: () => { throw new Error('záložný režim sa v tomto teste nečaká'); } },
    body: new El(d, 'BODY'),
  });
  return d;
}
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
class FakeFile {
  constructor(name, bytes) { this.name = name; this.size = bytes.length; this.bytes = bytes; }
  async arrayBuffer() { return this.bytes.buffer.slice(this.bytes.byteOffset, this.bytes.byteOffset + this.bytes.byteLength); }
}
/** Falošný Worker: inspect odpovie rozmermi z `dims` (podľa prvého bajtu obrázka), capacity = pointCount / 8 − meno;
 *  ostatné príkazy (fitX, embed, extract) čakajú na test. Krok N1: príkazy v poli dims.hold tiež čakajú na test. */
function fakeWorkerClass(workers, dims) {
  return class FakeWorker {
    constructor() { this.msgs = []; workers.push(this); }
    postMessage(m) {
      this.msgs.push(m);
      if (dims.hold && dims.hold.includes(m.cmd)) return;
      if (m.cmd === 'inspect') {
        const k = new Uint8Array(m.image)[0];
        if (dims[k] && dims[k].error) this.reply(m.id, dims[k].error, false);
        else this.reply(m.id, Object.assign({ fewPixels: false, verySmooth: false, wasReduced: false }, dims[k]));
      } else if (m.cmd === 'capacity') this.reply(m.id, { capacity: Math.floor(m.pointCount * 3 / 8) - (m.name ? 20 : 0) });
    }
    terminate() {}
    pending(cmd) { return this.msgs.filter((m) => m.cmd === cmd && !m.done); }
    reply(id, result, ok = true) {
      const m = this.msgs.find((x) => x.id === id); if (m) m.done = true;
      Promise.resolve().then(() => { if (this.onmessage) this.onmessage({ data: ok ? { id, ok, result } : { id, ok, error: result } }); });
    }
    answer(cmd, result, ok = true) { const [m] = this.pending(cmd); assert.ok(m, 'čaká ' + cmd); this.reply(m.id, result, ok); }
  };
}
async function loadPage(html, { lang = 'sk', dims } = {}) {
  const workers = [];
  const ctx = {
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; }, clearTimeout,
    setInterval: (f, ms) => { const t = setInterval(f, ms); t.unref(); return t; }, clearInterval,
    Blob, TextEncoder, Intl, Date, DOMException: globalThis.DOMException,
    URL: { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} },
    Worker: fakeWorkerClass(workers, dims), addEventListener: () => {},
    navigator: { languages: [lang], userAgentData: { mobile: false }, deviceMemory: 8 },
  };
  vm.createContext(ctx);
  ctx.window = ctx;
  ctx.document = makeDoc(html);
  for (const id of ['loader-src', 'page-data', 'app-util', 'app-ui']) vm.runInContext(blockOf(html, id), ctx, { filename: 'page:' + id });
  await flush();
  const d = ctx.document;
  const P = {
    ctx, workers, $: (id) => d.getElementById(id),
    pick: (inputId, file) => { const i = d.getElementById(inputId); i.files = [file]; i.onchange(); },
    type: (id, v) => { const i = d.getElementById(id); i.value = v; i.dispatch('input'); },
    forX: (on) => { const c = d.getElementById('e-forx'); c.checked = on; c.dispatch('change'); },
    get worker() { return workers[workers.length - 1]; },
  };
  P.worker.answer('init', { ok: true }); await flush();
  return P;
}
// Prvý bajt falošného obrázka vyberie rozmery, ktoré „Worker“ vráti pri inspect.
const DIMS = {
  1: { width: 80, height: 60, pointCount: 4800 },
  2: { width: 4032, height: 3024, pointCount: 4032 * 3024 },
  3: { width: 900, height: 900, pointCount: 900 * 900 },
  4: { width: 899, height: 1200, pointCount: 899 * 1200 },
  5: { width: 901, height: 100, pointCount: 901 * 100 },
  9: { error: { code: 'jpegNotSupported' } },
};
const imageFile = (k, name = 'foto.png') => new FakeFile(name, new Uint8Array([k, 7, 7, 7]));
const FIT = { png: new Uint8Array([0x89, 0x50, 0x4E, 0x47, 42]), width: 900, height: 675, pointCount: 900 * 675, wasReduced: false };

test('C1 UI: „Pre X“ iba pri obrázku > 900 px na šírku alebo výšku; predvolene vypnuté, nápoveda skrytá', async () => {
  const P = await loadPage(web, { dims: DIMS });
  assert.equal(P.$('e-forx-l').hidden, true, 'bez obrázka');
  assert.equal(P.$('e-forx').attrs.type, 'checkbox');
  for (const [k, show] of [[1, false], [3, false], [2, true], [4, true], [5, true]]) {
    P.pick('e-img-input', imageFile(k)); await flush();
    assert.equal(P.$('e-forx-l').hidden, !show, 'obrázok ' + JSON.stringify(DIMS[k]));
    assert.equal(P.$('e-forx').checked, false, 'predvolene vypnuté');
    assert.equal(P.$('e-forx-hint').hidden, true, 'nápoveda iba pri zapnutí');
  }
  assert.equal(P.worker.msgs.filter((m) => m.cmd === 'fitX').length, 0, 'bez zapnutia sa nič nezmenšuje');
});

test('C2 UI: zapnuté → fitX z pôvodných bajtov, nové rozmery a kapacita, vkladá sa zmenšený PNG; vypnuté → pôvodný', async () => {
  const P = await loadPage(web, { dims: DIMS });
  P.pick('e-img-input', imageFile(2, 'foto.bmp')); await flush();
  assert.match(P.$('e-img-detail').textContent, /^4032 × 3024 px · /);
  P.pick('e-file-input', new FakeFile('tajne.txt', new Uint8Array([4, 5]))); await flush();
  P.type('e-pw1', 'heslo'); P.type('e-pw2', 'heslo');
  assert.equal(P.$('e-go').disabled, false);

  P.forX(true); await flush();
  const [fx] = P.worker.pending('fitX');
  assert.ok(fx, 'fitX odoslaný');
  assert.deepEqual([...new Uint8Array(fx.image)], [2, 7, 7, 7], 'zmenšuje sa pôvodný obrázok');
  assert.equal(P.$('e-img-detail').textContent, SK['ui.slot.loading']);
  assert.equal(P.$('e-go').disabled, true, 'počas zmenšovania sa nevkladá');
  assert.equal(P.$('e-forx').disabled, true);
  P.worker.answer('fitX', FIT); await flush();
  assert.match(P.$('e-img-detail').textContent, /^900 × 675 px · /);
  const capMsgs = P.worker.msgs.filter((m) => m.cmd === 'capacity' && m.pointCount === FIT.pointCount);
  assert.deepEqual(capMsgs.map((m) => m.name).sort(), ['', 'tajne.txt'], 'kapacita z nových rozmerov (bez mena aj s menom)');
  assert.ok(P.$('e-img-detail').textContent.endsWith(P.ctx.SGApp.formatSize(Math.floor(FIT.pointCount * 3 / 8) - 20)), 'kapacita = výpočet pre zmenšený');
  assert.equal(P.$('e-forx').checked, true);
  assert.equal(P.$('e-forx-hint').hidden, false);
  assert.equal(P.$('e-forx-hint').textContent, SK['ui.forXHint']);
  assert.equal(P.$('e-go').disabled, false);

  P.$('e-go').click(); await flush();
  const [em] = P.worker.pending('embed');
  assert.deepEqual([...new Uint8Array(em.image)], [...FIT.png], 'vkladá sa zmenšený PNG');
  P.worker.answer('embed', { png: new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1]), name: 'tajne.txt', profile: 'full' }); await flush();
  assert.match(P.$('e-result').textContent, /foto(-[0-9]+)?\.png/, 'názov výstupu ako doteraz (.png)');

  // Vypnutie: pôvodný obrázok (bez nového fitX), výsledok sa zahodí; opätovné zapnutie použije zmenšený bez nového výpočtu.
  P.forX(false); await flush();
  assert.match(P.$('e-img-detail').textContent, /^4032 × 3024 px · /);
  assert.equal(P.$('e-forx-hint').hidden, true);
  assert.doesNotMatch(P.$('e-result').textContent, /foto(-[0-9]+)?\.png/, 'zmena voľby zahodí výsledok');
  P.type('e-pw1', 'heslo'); P.type('e-pw2', 'heslo');
  P.$('e-go').click(); await flush();
  assert.deepEqual([...new Uint8Array(P.worker.pending('embed')[0].image)], [2, 7, 7, 7], 'vypnuté = pôvodný obrázok');
  P.worker.answer('embed', { code: 'cancelled' }, false); await flush();
  P.forX(true); await flush();
  assert.equal(P.worker.msgs.filter((m) => m.cmd === 'fitX').length, 1, 'zmenšený sa pamätá iba pre tento obrázok');
  assert.match(P.$('e-img-detail').textContent, /^900 × 675 px · /);
  // Nový obrázok: voľba späť vypnutá.
  P.pick('e-img-input', imageFile(4)); await flush();
  assert.equal(P.$('e-forx').checked, false);
  assert.equal(P.$('e-forx-hint').hidden, true);
});

test('C3 UI: chyba zmenšenia = hláška pri obrázku, voľba ostane vypnutá, vkladá sa pôvodný', async () => {
  const P = await loadPage(web, { dims: DIMS });
  P.pick('e-img-input', imageFile(2)); await flush();
  P.forX(true); await flush();
  P.worker.answer('fitX', { code: 'outOfMemory' }, false); await flush();
  assert.equal(P.$('e-forx').checked, false);
  assert.equal(P.$('e-img-notes').textContent, SK['msg.outOfMemory']);
  assert.match(P.$('e-img-detail').textContent, /^4032 × 3024 px · /);
});

test('C4 UI: texty políčka a nápovedy v 7 jazykoch (web aj offline)', async () => {
  for (const html of [web, off]) {
    for (const l of LANGS) {
      const P = await loadPage(html, { lang: l, dims: DIMS });
      P.pick('e-img-input', imageFile(2)); await flush();
      const span = P.ctx.document.list.find((e) => e.attrs['data-i18n'] === 'ui.forX');
      assert.equal(span.textContent, DICT[l]['ui.forX'], l);
      P.forX(true); await flush(); P.worker.answer('fitX', FIT); await flush();
      assert.equal(P.$('e-forx-hint').textContent, DICT[l]['ui.forXHint'], l);
    }
  }
});

test('C5 UI: JPEG pri výbere = msg.jpegNoData (7 jazykov); pri vkladaní ostáva msg.jpegNotSupported', async () => {
  for (const l of LANGS) {
    const P = await loadPage(web, { lang: l, dims: DIMS });
    P.pick('e-img-input', imageFile(9, 'x.jpg')); await flush();
    assert.equal(P.$('e-img-notes').textContent, DICT[l]['msg.jpegNotSupported'], l + ' vkladanie');
    P.$('tab-extract').click();
    P.pick('x-img-input', new FakeFile('x.jpg', new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])));
    P.type('x-pw', 'heslo'); P.$('x-go').click(); await flush();
    P.worker.answer('extract', { code: 'jpegNotSupported' }, false); await flush();
    assert.equal(P.$('x-result').textContent, DICT[l]['msg.jpegNoData'], l + ' výber');
  }
  // Iná chyba výberu sa nemení.
  const P = await loadPage(web, { dims: DIMS });
  P.$('tab-extract').click();
  P.pick('x-img-input', new FakeFile('x.png', new Uint8Array([1])));
  P.type('x-pw', 'heslo'); P.$('x-go').click(); await flush();
  P.worker.answer('extract', { code: 'unreadableImage' }, false); await flush();
  assert.equal(P.$('x-result').textContent, SK['msg.unreadableImage']);
});

/* ---------- Krok N1: doplnené pokrytie súbehov (dnešné správanie; prejdú aj pred N1, src/ sa nemenil) ---------- */
const ORIG2 = [2, 7, 7, 7];
/** Stránka s obrázkom 4032 × 3024, súborom a heslami; „Pre X“ zapnuté a fitX čaká na odpoveď. */
async function pendingFit(dims = { ...DIMS }) {
  const P = await loadPage(web, { dims });
  P.dims = dims;
  P.detail = () => P.$('e-img-detail').textContent;
  P.pws = () => { P.type('e-pw1', 'heslo'); P.type('e-pw2', 'heslo'); };
  P.embedMsg = async () => { P.$('e-go').click(); await flush(); const [m] = P.worker.pending('embed'); assert.ok(m, 'embed odoslaný'); return m; };
  P.pick('e-img-input', imageFile(2)); await flush();
  P.pick('e-file-input', new FakeFile('a.txt', new Uint8Array([1]))); await flush();
  P.pws();
  P.forX(true); await flush();
  assert.equal(P.worker.pending('fitX').length, 1, 'fitX čaká');
  assert.equal(P.detail(), SK['ui.slot.loading']);
  return P;
}
const imgBytes = (m) => [...new Uint8Array(m.image)];

test('C6 (N1, doplnené pokrytie) súbeh: nový obrázok počas fitX → neskorý výsledok ani chyba sa pri novom obrázku neprejavia', async () => {
  for (const [result, ok] of [[FIT, true], [{ code: 'outOfMemory' }, false]]) {
    // Nový obrázok je už načítaný, keď príde starý fitX.
    let P = await pendingFit();
    P.pick('e-img-input', imageFile(4, 'nova.png')); await flush();
    P.worker.answer('fitX', result, ok); await flush();
    assert.match(P.detail(), /^899 × 1200 px · /);
    assert.equal(P.$('e-img-name').textContent, 'nova.png');
    assert.equal(P.$('e-forx').checked, false);
    assert.equal(P.$('e-forx').disabled, false);
    assert.equal(P.$('e-forx-hint').hidden, true);
    assert.equal(P.$('e-img-notes').textContent, '', 'bez hlášky starej operácie');
    assert.deepEqual(imgBytes(await P.embedMsg()), [4, 7, 7, 7], 'vkladá sa nový obrázok');
    P.worker.answer('embed', { code: 'cancelled' }, false); await flush();
    // Zapnutie pri novom obrázku zmenšuje nový obrázok, starý zmenšený sa nepoužije.
    P.forX(true); await flush();
    assert.deepEqual(P.worker.pending('fitX').map(imgBytes), [[4, 7, 7, 7]]);

    // Starý fitX príde, kým sa nový obrázok ešte načítava.
    P = await pendingFit();
    P.dims.hold = ['inspect'];
    P.pick('e-img-input', imageFile(4)); await flush();
    P.worker.answer('fitX', result, ok); await flush();
    assert.equal(P.detail(), SK['ui.slot.loading'], 'stále sa načítava nový');
    assert.equal(P.$('e-go').disabled, true);
    assert.equal(P.$('e-img-notes').textContent, '');
    P.worker.answer('inspect', DIMS[4]); await flush();
    assert.match(P.detail(), /^899 × 1200 px · /);
    assert.equal(P.$('e-forx').checked, false);

    // Nový obrázok je malý: voľba ostane skrytá.
    P = await pendingFit();
    P.pick('e-img-input', imageFile(1)); await flush();
    P.worker.answer('fitX', result, ok); await flush();
    assert.match(P.detail(), /^80 × 60 px · /);
    assert.equal(P.$('e-forx-l').hidden, true);
    assert.equal(P.$('e-forx-hint').hidden, true);
  }
});

test('C7 (N1, doplnené pokrytie) súbeh: zmena súboru počas fitX → zmenšený obrázok s novým súborom, kapacita zo zmenšeného (nie z pôvodného ani zo starého súboru)', async () => {
  // Súbor sa zmestí do pôvodného obrázka, do zmenšeného nie.
  const big = new Uint8Array(300000), capFit = Math.floor(FIT.pointCount * 3 / 8) - 20;
  assert.ok(big.length > capFit && big.length < Math.floor(DIMS[2].pointCount * 3 / 8) - 20);
  let P = await pendingFit();
  P.pick('e-file-input', new FakeFile('velky.bin', big)); await flush();
  assert.equal(P.detail(), SK['ui.slot.loading'], 'zmena súboru nezruší zmenšovanie');
  assert.equal(P.$('e-go').disabled, true, 'počas zmenšovania sa nevkladá');
  P.worker.answer('fitX', FIT); await flush();
  assert.match(P.detail(), /^900 × 675 px · /);
  assert.ok(P.detail().endsWith(P.ctx.SGApp.formatSize(capFit)), 'kapacita zo zmenšeného');
  assert.equal(P.$('e-file-name').textContent, 'velky.bin');
  assert.equal(P.$('e-go').disabled, true, 'do zmenšeného sa nezmestí');
  assert.notEqual(P.$('e-file-notes').textContent, '', 'hláška o kapacite');
  P.pick('e-file-input', new FakeFile('b.txt', new Uint8Array([9, 9]))); await flush();
  const m = await P.embedMsg();
  assert.deepEqual([imgBytes(m), m.name, [...new Uint8Array(m.data)]], [[...FIT.png], 'b.txt', [9, 9]]);

  // Zmena súboru, keď sa po fitX čaká na kapacitu pre starý súbor: neskorá odpoveď sa k novému súboru nepriradí.
  P = await pendingFit();
  P.dims.hold = ['capacity'];
  P.worker.answer('fitX', FIT); await flush();
  P.worker.answer('capacity', { capacity: capFit + 20 }); await flush();   // bez mena
  assert.deepEqual(P.worker.pending('capacity').map((c) => c.name), ['a.txt']);
  P.pick('e-file-input', new FakeFile('velky.bin', big)); await flush();
  assert.deepEqual(P.worker.pending('capacity').map((c) => [c.name, c.pointCount]), [['a.txt', FIT.pointCount], ['velky.bin', FIT.pointCount]]);
  P.worker.answer('capacity', { capacity: 10 ** 9 }); await flush();       // starý súbor
  assert.equal(P.$('e-go').disabled, true, 'kapacita starého súboru nepovolí vloženie nového');
  P.worker.answer('capacity', { capacity: capFit }); await flush();
  assert.ok(P.detail().endsWith(P.ctx.SGApp.formatSize(capFit)));
  assert.equal(P.$('e-go').disabled, true);
});

test('C8 (N1, doplnené pokrytie) súbeh: záložka sa počas fitX neprepne (klik ani klávesy); po prepnutí a návrate je Vložiť prázdne a neskorá kapacita sa neprejaví', async () => {
  const key = (P, k) => P.$('tab-embed').parentElement.dispatch('keydown', { key: k });
  let P = await pendingFit();
  assert.deepEqual([P.$('tab-embed').disabled, P.$('tab-extract').disabled], [true, true]);
  P.$('tab-extract').click(); key(P, 'ArrowRight'); key(P, 'End'); await flush();
  assert.equal(P.$('tab-embed').getAttribute('aria-selected'), 'true');
  assert.equal(P.$('panel-embed').hidden, false);
  P.worker.answer('fitX', FIT); await flush();
  assert.match(P.detail(), /^900 × 675 px · /, 'zmenšenie dobehne');
  assert.equal(P.$('tab-extract').disabled, false);

  // Po fitX sa ešte čaká na kapacitu s menom; klávesou sa už prepnúť dá.
  P = await pendingFit();
  P.dims.hold = ['capacity'];
  P.worker.answer('fitX', FIT); await flush();
  P.worker.answer('capacity', { capacity: 227812 }); await flush();
  key(P, 'ArrowRight'); await flush();
  assert.equal(P.$('tab-extract').getAttribute('aria-selected'), 'true');
  P.worker.answer('capacity', { capacity: 227792 }); await flush();
  P.dims.hold = [];
  P.$('tab-embed').click(); await flush();
  assert.equal(P.$('tab-embed').getAttribute('aria-selected'), 'true');
  assert.equal(P.detail(), '');
  assert.equal(P.$('e-img-name').textContent, SK['ui.slot.imagePlaceholder']);
  assert.equal(P.$('e-forx-l').hidden, true);
  assert.equal(P.$('e-go').disabled, true);
  P.pick('e-img-input', imageFile(4)); await flush();
  assert.match(P.detail(), /^899 × 1200 px · /);
  assert.equal(P.$('e-forx').checked, false, 'nový obrázok po návrate: voľba vypnutá');
});

test('C9 (N1, doplnené pokrytie) chyba capacity po fitX: bez mena → voľba sa vypne a vkladá sa pôvodný; pre meno súboru → hláška pri súbore, vložiť sa nedá', async () => {
  let P = await pendingFit();
  P.dims.hold = ['capacity'];
  P.worker.answer('fitX', FIT); await flush();
  assert.deepEqual(P.worker.pending('capacity').map((c) => [c.name, c.pointCount]), [['', FIT.pointCount]]);
  P.dims.hold = [];
  P.worker.answer('capacity', { code: 'outOfMemory' }, false); await flush();
  assert.equal(P.$('e-forx').checked, false);
  assert.equal(P.$('e-forx').disabled, false);
  assert.equal(P.$('e-forx-hint').hidden, true);
  assert.equal(P.$('e-img-notes').textContent, SK['msg.outOfMemory']);
  assert.match(P.detail(), /^4032 × 3024 px · /);
  assert.deepEqual(imgBytes(await P.embedMsg()), ORIG2, 'vkladá sa pôvodný');
  P.worker.answer('embed', { code: 'cancelled' }, false); await flush();
  P.forX(true); await flush();
  assert.deepEqual(P.worker.pending('fitX').map(imgBytes), [ORIG2], 'nedokončené zmenšenie sa nepamätá, počíta sa znova');

  // Chyba capacity starého obrázka po výbere nového sa neprejaví.
  P = await pendingFit();
  P.dims.hold = ['capacity'];
  P.worker.answer('fitX', FIT); await flush();
  P.dims.hold = [];
  P.pick('e-img-input', imageFile(4)); await flush();
  P.worker.answer('capacity', { code: 'outOfMemory' }, false); await flush();
  assert.match(P.detail(), /^899 × 1200 px · /);
  assert.equal(P.$('e-img-notes').textContent, '');
  assert.equal(P.$('e-go').disabled, false);

  // Chyba druhej capacity (s menom súboru): zmenšený ostáva, chyba je pri súbore; nový súbor ju odstráni.
  P = await pendingFit();
  P.dims.hold = ['capacity'];
  P.worker.answer('fitX', FIT); await flush();
  P.worker.answer('capacity', { capacity: 227812 }); await flush();
  P.dims.hold = [];
  P.worker.answer('capacity', { code: 'outOfMemory' }, false); await flush();
  assert.match(P.detail(), /^900 × 675 px · /);
  assert.equal(P.$('e-forx').checked, true);
  assert.equal(P.$('e-file-notes').textContent, SK['msg.outOfMemory']);
  assert.equal(P.$('e-go').disabled, true);
  P.pick('e-file-input', new FakeFile('b.txt', new Uint8Array([9]))); await flush();
  assert.deepEqual(imgBytes(await P.embedMsg()), [...FIT.png]);
});

test('C10 (N1, doplnené pokrytie) UI: zmenšený vyjde šedý → voľba sa vypne s hláškou o šedom obrázku a vkladá sa pôvodný', async () => {
  const P = await pendingFit();
  P.worker.answer('fitX', { code: 'unsupportedGrayOrPalette' }, false); await flush();
  assert.equal(P.$('e-forx').checked, false);
  assert.equal(P.$('e-forx-hint').hidden, true);
  assert.equal(P.$('e-img-notes').textContent, SK['msg.unsupportedGrayOrPalette']);
  assert.match(P.detail(), /^4032 × 3024 px · /);
  assert.equal(P.$('e-go').disabled, false);
  assert.deepEqual(imgBytes(await P.embedMsg()), ORIG2);
});

/* ==================================================================== D. texty a zásady */
test('C11 (krok Org SG2b) súbeh: kapacita pôvodného obrázka, ktorá príde až po zmenšení, sa nepoužije (na pôvodnom kóde zlyhá)', async () => {
  const big = new Uint8Array(300000), capFit = Math.floor(FIT.pointCount * 3 / 8) - 20;
  for (const lateLast of [false, true]) {
    const P = await pendingFit();
    P.dims.hold = ['capacity'];
    P.pick('e-file-input', new FakeFile('velky.bin', big)); await flush();
    const [late] = P.worker.pending('capacity');
    assert.deepEqual([late.name, late.pointCount], ['velky.bin', DIMS[2].pointCount], 'pýta sa ešte na pôvodný obrázok');
    P.worker.answer('fitX', FIT); await flush();
    P.worker.reply(P.worker.pending('capacity').find((c) => c.name === '').id, { capacity: capFit + 20 }); await flush();
    const fit = P.worker.pending('capacity').find((c) => c.pointCount === FIT.pointCount);
    assert.equal(fit.name, 'velky.bin');
    const answers = [[late.id, 10 ** 9], [fit.id, capFit]];
    if (lateLast) answers.reverse();
    for (const [id, capacity] of answers) {
      P.worker.reply(id, { capacity }); await flush();
      assert.equal(P.$('e-go').disabled, true, 'súbor sa do zmenšeného nezmestí');
    }
    assert.ok(P.detail().endsWith(P.ctx.SGApp.formatSize(capFit)), P.detail());
  }
});

test('C12 (krok Org SG2b) aria-describedby voľby „Pre X“ iba pri viditeľnej nápovede (na pôvodnom kóde zlyhá)', async () => {
  const P = await loadPage(web, { dims: DIMS });
  assert.equal(P.$('e-forx').getAttribute('aria-describedby'), null);
  P.pick('e-img-input', imageFile(2)); await flush();
  assert.equal(P.$('e-forx').getAttribute('aria-describedby'), null);
  P.forX(true); await flush(); P.worker.answer('fitX', FIT); await flush();
  assert.deepEqual([P.$('e-forx-hint').hidden, P.$('e-forx').getAttribute('aria-describedby')], [false, 'e-forx-hint']);
  P.forX(false); await flush();
  assert.deepEqual([P.$('e-forx-hint').hidden, P.$('e-forx').getAttribute('aria-describedby')], [true, null]);
});

const say = (P, w, id, progress) => { w.onmessage({ data: { id, progress } }); return P; };
test('C13 (krok Org SG2b) vloženie: percentá zápisu a kontroly, Zrušiť počas zápisu ukončí Worker; neskoré správy sa ignorujú', async () => {
  const P = await loadPage(web, { dims: DIMS }), text = () => P.$('e-progress-text').textContent;
  P.pick('e-img-input', imageFile(2)); P.pick('e-file-input', new FakeFile('a.txt', new Uint8Array([1]))); await flush();
  P.type('e-pw1', 'heslo'); P.type('e-pw2', 'heslo'); P.$('e-go').click(); await flush();
  const w = P.worker, [m] = w.pending('embed');
  let ended = 0; w.terminate = () => { ended++; };
  assert.ok(text().startsWith(SK['ui.embed.progress'].replace('{memory}', '2 GiB')), text());
  say(P, w, m.id, { phase: 'writing', percent: 42 });
  assert.ok(text().startsWith(SK['ui.embed.writing'].replace('{percent}', '42')), text());
  for (const bad of [{ phase: 'x', percent: 1 }, { phase: 'constructor', percent: 1 }, { phase: 'writing', percent: 101 }, { phase: 'writing', percent: '9' }, null]) {
    say(P, w, m.id, bad); assert.ok(text().includes('42'), JSON.stringify(bad));
  }
  say(P, w, m.id, { phase: 'verifying', percent: 7 });
  assert.ok(text().startsWith(SK['ui.embed.verifying'].replace('{percent}', '7')), text());
  P.$('e-cancel').click(); await flush();
  assert.equal(ended, 1, 'výpočet sa naozaj zastaví');
  assert.ok(P.$('e-result').textContent.includes(SK['msg.cancelled']));
  if (w.onmessage) say(P, w, m.id, { phase: 'verifying', percent: 99 });
  assert.ok(!text().includes('99'));
  assert.equal(P.$('e-pw1').value, '');
});

test('C14 (krok Org SG2b) výber: 1/4 … 4/4, Zrušiť počas čítania; novšia verzia má vlastnú hlášku v 7 jazykoch', async () => {
  const start = async (lang) => {
    const P = await loadPage(web, { lang, dims: DIMS });
    P.pick('x-img-input', imageFile(2)); P.type('x-pw', 'heslo'); P.$('x-go').click(); await flush();
    return P;
  };
  let P = await start('sk');
  const w = P.worker, [m] = w.pending('extract');
  let ended = 0; w.terminate = () => { ended++; };
  for (const [attempt, profile] of [[1, 'mobile'], [2, 'full'], [3, 'mobile'], [4, 'full']]) {
    say(P, w, m.id, { attempt, total: 4, profile });
    assert.ok(P.$('x-progress-text').textContent.startsWith(attempt + '/4 · ') && P.$('x-progress-text').textContent.includes(profile === 'full' ? '2 GiB' : '256 MiB'));
  }
  P.$('x-cancel').click(); await flush();
  assert.deepEqual([ended, P.$('x-result').textContent.includes(SK['msg.cancelled'])], [1, true]);
  for (const l of LANGS) {
    P = await start(l);
    P.worker.answer('extract', { code: 'newerVersion' }, false); await flush();
    assert.ok(P.$('x-result').textContent.includes(DICT[l]['msg.newerVersion']), l);
    assert.notEqual(DICT[l]['msg.newerVersion'], DICT[l]['msg.nothingFound']);
  }
});

test('C15 (krok Org SG2b) upozornenia na malý a veľmi hladký obrázok sa ukážu a vloženie neblokujú', async () => {
  const dims = { 1: { ...DIMS[1], fewPixels: true }, 2: { ...DIMS[2], verySmooth: true } };
  for (const [k, key] of [[1, 'msg.fewPixels'], [2, 'msg.verySmooth']]) for (const lang of LANGS) {
    const P = await loadPage(web, { lang, dims });
    P.pick('e-img-input', imageFile(k)); P.pick('e-file-input', new FakeFile('a.txt', new Uint8Array([1]))); await flush();
    assert.ok(P.$('e-img-notes').textContent.includes(DICT[lang][key]), lang + ' ' + key);
    P.type('e-pw1', 'h'); P.type('e-pw2', 'h');
    assert.equal(P.$('e-go').disabled, false);
  }
});

test('C16 (krok Org SG2b) časový limit rastie s počtom bodov; nezmyselné rozmery v hlavičke ho nepredĺžia bez hraníc', async () => {
  const { computeTimeout, imagePoints } = (await loadPage(web, { dims: DIMS })).ctx.SGApp;
  const png = (w, h) => { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4E, 0x47]); new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h); return b.buffer; };
  assert.equal(imagePoints(png(4000, 3000)), 12e6);
  assert.equal(imagePoints(png(0xFFFFFFFF, 0xFFFFFFFF)), 100e6);
  assert.equal(imagePoints(new ArrayBuffer(3)), 0);
  assert.equal(computeTimeout(png(4000, 3000), 0) - computeTimeout(png(1, 1), 0), 110000);
  assert.ok(computeTimeout(png(10000, 10000), 0) >= 1000000);
});

test('D1 texty: ui.forX, ui.forXHint, msg.jpegNoData v 7 jazykoch, „X“ sa neprekladá, „900 × 900“; msg.deviceMobile preč', () => {
  for (const l of LANGS) {
    const D = DICT[l];
    for (const k of ['ui.forX', 'ui.forXHint', 'msg.jpegNoData']) {
      assert.equal(typeof D[k], 'string', l + ' ' + k);
      assert.ok(D[k].length > 3 && !/[{}]/.test(D[k]), l + ' ' + k);
      assert.match(D[k], /(^|[^A-Za-z])X([^A-Za-z]|$)/, l + ' ' + k + ': X');
    }
    assert.match(D['ui.forX'], /900 × 900/, l);
    assert.match(D['ui.forXHint'], /900 × 900/, l);
    assert.match(D['ui.forXHint'], /JPEG/, l);
    assert.match(D['msg.jpegNoData'], /JPEG/, l); assert.match(D['msg.jpegNoData'], /PNG/, l);
    assert.equal(Object.hasOwn(D, 'msg.deviceMobile'), false, l);
    assert.equal(Object.hasOwn(D, 'ui.forXCapacity'), false, l + ': kapacitu ukazuje už ui.embed.imageDetail');
  }
  assert.equal(SK['ui.forX'], 'Pre X (900 × 900)');
  assert.equal(EN['ui.forX'], 'For X (900 × 900)');
  assert.equal(SK['ui.forXHint'], 'X ponechá PNG iba do 900 × 900. Obrázok nahrajte aj uložte cez webový prehliadač, aplikácia X ho zmení na JPEG.');
  assert.equal(EN['ui.forXHint'], 'X keeps PNG only up to 900 × 900. Upload and save the picture in a web browser; the X app turns it into JPEG.');
  assert.equal(SK['msg.jpegNoData'], 'Obrázok je JPEG, skrytý súbor v ňom už nie je. Uložte pôvodný PNG cez webový prehliadač, nie cez aplikáciu X.');
  assert.equal(EN['msg.jpegNoData'], 'This picture is a JPEG, so the hidden file is gone. Save the original PNG in a web browser, not in the X app.');
});

test('D2 zásady: bez canvasu a úložiska, zmenšenie iba v image.js; Worker volá iba verejné funkcie', () => {
  const tpl = readFileSync(join(root, 'src/app.template.html'), 'utf8');
  const img = readFileSync(join(root, 'src/image.js'), 'utf8');
  const wk = readFileSync(join(root, 'src/app-worker.js'), 'utf8');
  for (const [n, s] of [['šablóna', tpl], ['image.js', img], ['app-worker.js', wk]]) {
    assert.doesNotMatch(s, /getImageData|drawImage|OffscreenCanvas|createElement\(['"]canvas/, n + ': bez canvasu');
    assert.doesNotMatch(s, /localStorage|sessionStorage|indexedDB|document\.cookie/, n + ': nič sa neukladá');
  }
  assert.match(wk, /I\.fitSize\(img\.width, img\.height, FOR_X\)/);
  assert.match(wk, /const FOR_X = 900;/);
  assert.match(tpl, /const FOR_X = 900;/);
  // Webová stránka obsahuje nezmenené moduly (zmenšenie ide s modulom image.js).
  assert.equal(blockOf(web, 'mod-image'), readFileSync(join(root, 'src/image.js'), 'utf8'));
});
