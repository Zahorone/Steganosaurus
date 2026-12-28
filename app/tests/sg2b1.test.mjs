// Krok Org SG2b-1: nedostatok pamäte má vždy hlášku o pamäti; meno, ktoré druhé čistenie zloží inak, sa dá vložiť.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadModules, TestRNG, makeRaster, randomData } from './helpers.mjs';
import { loadImage, encodePNG } from '../src/image.js';
import * as SG1 from '../src/sg1.js';
import * as SG2 from '../src/sg2.js';
import * as Steg from '../src/steg.js';

const FAST = Object.freeze({ m: 64, t: 1, p: 1 });
const PW = 'heslo';
const W = 200, H = 150;
const LARGE = 2048;   // alokácie od tejto dĺžky (prvky alebo bajty) sa počítajú ako „veľké“

let KDF, image, data, sg2png, sg1png;
const embed = (o = {}) => Steg._test.embed({ data, name: 'a.bin', image, password: PW, kdf: FAST, random: new TestRNG('sg2b1'), ...o });
const extract = (bytes, password = PW) => Steg._test.extract({ bytes, password, kdf: FAST });

before(async () => {
  KDF = await loadModules();
  image = await encodePNG(makeRaster(W, H, 7).rgba, W, H);
  data = randomData(6000, 'sg2b1');
  sg2png = (await embed()).png;
  const r = makeRaster(W, H, 8);
  const old = await SG1._test.embed({ rgba: r.rgba, width: W, height: H, data: randomData(2100, 'sg1'), name: 'b.bin', password: PW, kdf: FAST,
    random: new TestRNG('sg1') });
  sg1png = await encodePNG(old.rgba, W, H);
});

/* ---------------------------------------------------------------- vyvolanie nedostatku pamäte */

/** Spustí `run`; `hit(druh)` sa volá pri každej veľkej alokácii a k-ta (od 1) vyhodí chybu z `make`. */
async function injected(k, make, run) {
  const points = [], restore = [];
  const hit = (what) => { points.push(what); if (points.length === k) throw make(); };
  const patch = (obj, key, value) => {
    const own = Object.getOwnPropertyDescriptor(obj, key);
    obj[key] = value;
    restore.push(() => { if (own) Object.defineProperty(obj, key, own); else delete obj[key]; });
  };
  for (const name of ['Uint8Array', 'Uint16Array', 'Uint32Array', 'Float64Array']) {
    patch(globalThis, name, new Proxy(globalThis[name], { construct(T, args, target) {
      if (typeof args[0] === 'number' && args[0] >= LARGE) hit(name);
      return Reflect.construct(T, args, target);
    } }));
  }
  const typed = Object.getPrototypeOf(Object.getPrototypeOf(new Int8Array(0))), slice = typed.slice;
  patch(typed, 'slice', function (a = 0, b = this.length) { if (b - a >= LARGE) hit('slice'); return slice.call(this, a, b); });
  const grow = WebAssembly.Memory.prototype.grow;
  patch(WebAssembly.Memory.prototype, 'grow', function (n) { hit('memory.grow'); return grow.call(this, n); });
  for (const [name, at] of [['encrypt', 2], ['decrypt', 2]]) {
    const real = crypto.subtle[name];
    patch(crypto.subtle, name, async function (...a) { if (a[at].byteLength >= LARGE) hit(name); return real.apply(this, a); });
  }
  const reader = Object.getPrototypeOf(new ReadableStream().getReader()), read = reader.read;
  patch(reader, 'read', async function () { hit('stream.read'); return read.call(this); });
  // Tajné bajty: Argon2id a HKDF musia byť po operácii vynulované.
  const secrets = [], bits = crypto.subtle.deriveBits, kdf = globalThis.SteganosaurusKDF;
  patch(crypto.subtle, 'deriveBits', async function (...a) { const r = await bits.apply(this, a); secrets.push(r); return r; });
  globalThis.SteganosaurusKDF = Object.freeze({ ...kdf, master: async (...a) => { const m = await kdf.master(...a); secrets.push(m); return m; } });
  let result, error;
  try { result = await run(); } catch (e) { error = e; } finally {
    for (const undo of restore.reverse()) undo();
    globalThis.SteganosaurusKDF = kdf;
  }
  const wiped = secrets.every((s) => new Uint8Array(s.buffer || s).every((b) => b === 0));
  return { points, result, error, wiped };
}

const KINDS = {
  RangeError: () => new RangeError('memory'),
  QuotaExceededError: () => new DOMException('memory', 'QuotaExceededError'),
};
/** Hláška o pamäti: RangeError (stránka: msg.outOfMemory), pri čítaní vstupu aj dnešné imageTooLarge. */
const isMemory = (e) => e instanceof RangeError || (!!e && e.code === 'imageTooLarge');
const describe = (e) => (e ? `${e.name} ${e.code || ''} ${e.message}` : 'bez chyby');

for (const [kind, make] of Object.entries(KINDS)) {
  test(`vkladanie: ${kind} v ktorejkoľvek veľkej alokácii = hláška o pamäti, žiadny obrázok, kľúče vynulované`, async () => {
    const all = await injected(0, make, () => embed());
    assert.equal(all.error, undefined, describe(all.error));
    assert.ok(all.wiped);
    for (const what of ['memory.grow', 'encrypt', 'decrypt', 'stream.read', 'Uint8Array']) assert.ok(all.points.includes(what), what);
    const bad = [];
    for (let k = 1; k <= all.points.length; k++) {
      const r = await injected(k, make, () => embed());
      if (r.result || !isMemory(r.error) || !r.wiped) bad.push(`${k} ${all.points[k - 1]}: ${describe(r.error)}${r.wiped ? '' : ', kľúče ostali'}`);
    }
    assert.deepEqual(bad, []);
  });

  for (const format of ['SG2', 'SG1']) {
    test(`čítanie ${format}: ${kind} v ktorejkoľvek veľkej alokácii = hláška o pamäti alebo správny obsah, nikdy nothingFound`, async () => {
      const png = () => (format === 'SG2' ? sg2png : sg1png);
      const all = await injected(0, make, () => extract(png()));
      assert.equal(all.result.format, format, describe(all.error));
      assert.ok(all.points.includes('decrypt'));
      const bad = [];
      let memory = 0;
      for (let k = 1; k <= all.points.length; k++) {
        const r = await injected(k, make, () => extract(png()));
        const found = r.result && Buffer.from(r.result.data).equals(Buffer.from(all.result.data));
        if (isMemory(r.error)) memory++;
        if (!(found || isMemory(r.error)) || !r.wiped) bad.push(`${k} ${all.points[k - 1]}: ${describe(r.error)}${r.wiped ? '' : ', kľúče ostali'}`);
      }
      assert.deepEqual(bad, []);
      assert.ok(memory > 0);
    });
  }
}

test('málo pamäte v jednom pokuse nezastaví ďalšie; bez nálezu sa skúsia všetky a výsledok je hláška o pamäti', async () => {
  const kdf = globalThis.SteganosaurusKDF, real = crypto.subtle.deriveBits, attempts = [];
  globalThis.SteganosaurusKDF = Object.freeze({ ...kdf, master: (pw, salt, p) => kdf.master(pw, salt, { m: p.m === kdf.PRODUCTION.m ? 128 : 64, t: 1, p: 1 }) });
  const options = { profiles: ['mobile', 'full'], onAttempt: (a) => attempts.push(a.format + ' ' + a.profile) };
  let calls = 1;   // vloženie skúšobného obrázka ešte nezlyháva
  crypto.subtle.deriveBits = async function (...a) { if (calls++ === 0) throw new RangeError('memory'); return real.apply(this, a); };
  try {
    const r = await SG2._test.embed({ rgba: makeRaster(W, H, 7).rgba, width: W, height: H, data: Uint8Array.of(1), name: 'a', password: PW,
      kdf: kdf.PRODUCTION, random: new TestRNG('full') });   // náhrada KDF vyššie z neho spraví malé „full“
    const full = await encodePNG(r.rgba, W, H);
    calls = 0;
    // 1. pokus (SG2 mobile) zlyhá na pamäť pri odvodení kľúčov; 2. pokus obsah nájde.
    assert.equal((await Steg.extract(full, PW, options)).profile, 'full');
    assert.deepEqual(attempts, ['SG2 mobile', 'SG2 full']);
    attempts.length = 0; calls = 0;
    await assert.rejects(Steg.extract(image, PW, options), RangeError);
    assert.equal(attempts.length, 4);
    attempts.length = 0; calls = 0;
    await assert.rejects(Steg.extract(full, 'zlé heslo', options), RangeError);
    assert.equal(attempts.length, 4);
  } finally { crypto.subtle.deriveBits = real; globalThis.SteganosaurusKDF = kdf; }
});

test('zlé heslo a poškodený obsah v SG2 aj SG1 = presne nothingFound (doplnené pokrytie)', async () => {
  for (const png of [sg2png, sg1png]) {
    await assert.rejects(extract(png, 'iné'), (e) => e.code === 'nothingFound');
    const { rgba } = await loadImage(png);
    for (let i = 0; i < rgba.length; i += 4) { rgba[i] ^= (i >> 2) % 7 === 0 ? 1 : 0; }
    await assert.rejects(extract(await encodePNG(rgba, W, H)), (e) => e.code === 'nothingFound');
  }
});

test('meno e<U+200D><U+0301>.txt sa vloží (verejné API) a v obrázku sú tie isté bajty ako z jadra (jedno čistenie)', async () => {
  const name = 'e\u200D\u0301.txt', stored = 'e\u0301.txt';
  assert.equal(Steg.sanitizedFileName(name), stored);
  assert.notEqual(Steg.sanitizedFileName(stored), stored, 'druhé čistenie meno zloží');
  const kdf = globalThis.SteganosaurusKDF;
  globalThis.SteganosaurusKDF = Object.freeze({ ...kdf, master: (pw, salt) => kdf.master(pw, salt, FAST) });
  try {
    const out = await Steg.embed({ data: randomData(30), name, image, password: PW, profile: 'mobile' });
    assert.equal(out.name, stored);
    const img = await loadImage(out.png), header = await SG2.readHeader(img);
    const keys = await SG2.deriveKeys(await kdf.master(PW, header.salt, FAST));
    const back = await SG2.open({ ...img, header, keys });
    assert.equal(back.rawName, stored);
    const r = await Steg.extract(out.png, PW, { profiles: ['mobile'] });
    assert.equal(r.name, '\u00E9.txt');
    assert.deepEqual(r.data, randomData(30));
  } finally { globalThis.SteganosaurusKDF = kdf; }
  // Testovacia cesta (meno čistené iba v steg.js) prejde tiež.
  assert.equal((await embed({ name })).name, stored);
});
