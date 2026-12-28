// Krok Org SG2b-2: nedostatok pamäte priamo v Argon2id nezastaví ďalšie pokusy (M1); pri zlyhaní ktoréhokoľvek deriveBits
// alebo importKey sa už odvodené bajty kľúčov vynulujú (M2). Navyše okruh SG2 cez verejné API so skutočným režimom mobile
// a pevný obrázok SG1 z nezávislej implementácie. Beží bez súkromných častí projektu (aj vo verejnom repozitári).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadModules, TestRNG, makeRaster, randomData, sha256hex, unhex } from './helpers.mjs';
import { loadImage, encodePNG } from '../src/image.js';
import * as SG1 from '../src/sg1.js';
import * as SG2 from '../src/sg2.js';
import * as Steg from '../src/steg.js';

const FAST = Object.freeze({ m: 64, t: 1, p: 1 });
const PW = 'heslo';
const W = 120, H = 90;
const raster = () => ({ rgba: makeRaster(W, H, 5).rgba, width: W, height: H });

let KDF, image, data, pngs;
before(async () => {
  KDF = await loadModules();
  image = await encodePNG(raster().rgba, W, H);
  data = randomData(300, 'sg2b2');
  const input = () => ({ ...raster(), data, name: 'a.bin', password: PW, kdf: FAST, random: new TestRNG('sg2b2') });
  pngs = {
    SG1: await encodePNG((await SG1._test.embed(input())).rgba, W, H),
    SG2: await encodePNG((await SG2._test.embed(input())).rgba, W, H),
  };
});

const MEMORY = {
  RangeError: () => new RangeError('memory'),
  QuotaExceededError: () => new DOMException('memory', 'QuotaExceededError'),
};
const OTHER = { OperationError: () => new DOMException('zlyhalo', 'OperationError') };

/* ---------------------------------------------------------------- M1: KDF.master */

/** Spustí `run` s náhradou KDF.master; `master(poradie od 1, skutočný výpočet)`. Ostatné členy KDF ostávajú. */
async function withMaster(master, run) {
  const kdf = globalThis.SteganosaurusKDF;
  let calls = 0;
  globalThis.SteganosaurusKDF = Object.freeze({ ...kdf, master: async (pw, salt) => master(++calls, () => kdf.master(pw, salt, FAST)) });
  try { await run(() => calls); } finally { globalThis.SteganosaurusKDF = kdf; }
}
const ALL = { profiles: ['mobile', 'full'] };

for (const [kind, make] of Object.entries(MEMORY)) {
  test(`M1: ${kind} z KDF.master pri výbere = nedostatok pamäte, zvyšné pokusy pokračujú`, async () => {
    // Obsah nájde neskorší pokus, nech pamäť dôjde v ktoromkoľvek pred ním.
    for (const [format, first] of [['SG2', 1], ['SG1', 3]]) {
      for (let k = 1; k <= first; k++) {
        await withMaster((n, real) => { if (n === k) throw make(); return real(); }, async (calls) => {
          const r = await Steg.extract(pngs[format], PW, ALL);
          assert.equal(r.format, format);
          assert.deepEqual(r.data, data);
          assert.equal(calls(), k === first ? first + 1 : first, `${format}, chyba v pokuse ${k}`);
        });
      }
    }
    // Nič sa nenašlo: skúsia sa všetky štyri a výsledok je hláška o pamäti, nie „nič sa nenašlo“ ani „odvodenie zlyhalo“.
    for (let k = 1; k <= 4; k++) {
      await withMaster((n, real) => { if (n === k) throw make(); return real(); }, async (calls) => {
        await assert.rejects(Steg.extract(image, PW, ALL), RangeError, `chyba v pokuse ${k}`);
        assert.equal(calls(), 4);
      });
    }
  });

  test(`M1: ${kind} z KDF.master pri vkladaní = nedostatok pamäte, žiadny obrázok`, async () => {
    await withMaster(() => { throw make(); }, async () => {
      await assert.rejects(Steg.embed({ data, name: 'a', image, password: PW, profile: 'mobile' }), RangeError);
    });
  });
}

test('M1: ostatné chyby z KDF.master bez zmeny – iná chyba aj málo pamäte WASM v režime mobile skončia hneď (doplnené pokrytie)', async () => {
  const other = [[() => new TypeError('x'), 'keyDerivationFailed'], [() => new KDF.KdfError('x', 'trap'), 'keyDerivationFailed'],
    [OTHER.OperationError, 'keyDerivationFailed'], [() => new KDF.KdfOutOfMemoryError('x', 'alloc'), 'keyDerivationOutOfMemory']];
  for (const [make, code] of other) {
    await withMaster(() => { throw make(); }, async (calls) => {
      await assert.rejects(Steg.extract(pngs.SG2, PW, ALL), (e) => e.code === code, code);
      assert.equal(calls(), 1);
    });
  }
});

/* ---------------------------------------------------------------- M2: vynulovanie kľúčov */

/** k-te volanie deriveBits alebo importKey (od 1; 0 = žiadne) zlyhá. Vráti zoznam volaní a či sú tajné bajty vynulované. */
async function failing(k, make, run) {
  const names = [], secrets = [], undo = [], kdf = globalThis.SteganosaurusKDF;
  for (const name of ['deriveBits', 'importKey']) {
    const real = crypto.subtle[name];
    crypto.subtle[name] = async function (...a) {
      names.push(name);
      if (names.length === k) throw make();
      const r = await real.apply(this, a);
      if (name === 'deriveBits') secrets.push(new Uint8Array(r));
      return r;
    };
    undo.push(() => { delete crypto.subtle[name]; });
  }
  globalThis.SteganosaurusKDF = Object.freeze({ ...kdf, master: async (...a) => { const m = await kdf.master(...a); secrets.push(m); return m; } });
  let result, error;
  try { result = await run(); } catch (e) { error = e; } finally {
    for (const u of undo) u();
    globalThis.SteganosaurusKDF = kdf;
  }
  return { names, result, error, secrets, left: secrets.filter((s) => s.some((b) => b !== 0)).length };
}

const RUNS = {
  'deriveKeys SG1': (master) => SG1.shared.deriveKeys(master),
  'deriveKeys SG2': (master) => SG2.deriveKeys(master),
  'deriveKeyBytes SG1': (master) => SG1._test.deriveKeyBytes(master),
};
for (const [kind, make] of Object.entries({ ...MEMORY, ...OTHER })) {
  test(`M2: ${kind} v každom deriveBits a importKey odvodenia kľúčov = pôvodná chyba a vynulované bajty`, async () => {
    for (const [what, run] of Object.entries(RUNS)) {
      const total = (await failing(0, make, () => run(randomData(32)))).names.length;
      assert.ok(total >= 4, what);
      for (let k = 1; k <= total; k++) {
        const thrown = make();
        const r = await failing(k, () => thrown, () => run(randomData(32)));
        assert.equal(r.error, thrown, `${what}, volanie ${k}`);
        assert.equal(r.left, 0, `${what}: po zlyhaní volania ${k} (${r.names[k - 1]}) ostali bajty kľúča`);
      }
    }
  });

  test(`M2: ${kind} v každom deriveBits a importKey celého čítania a zápisu = žiadne tajné bajty v pamäti`, async () => {
    const extract = (png) => () => Steg._test.extract({ bytes: png, password: PW, kdf: FAST });
    const embed = (M) => () => M._test.embed({ ...raster(), data, name: 'a', password: PW, kdf: FAST, random: new TestRNG('m2') });
    const flows = { 'čítanie SG1': extract(pngs.SG1), 'čítanie SG2': extract(pngs.SG2), 'zápis SG1': embed(SG1), 'zápis SG2': embed(SG2) };
    for (const [what, run] of Object.entries(flows)) {
      const { names, error, secrets } = await failing(0, make, run);
      assert.equal(error, undefined, what);
      assert.ok(secrets.length >= 4 && names.includes('importKey'), what);
      for (let k = 1; k <= names.length; k++) {
        const r = await failing(k, make, run);
        assert.ok(r.error || what === 'čítanie SG1', `${what}, volanie ${k}: chyba sa stratila`);
        if (r.result) assert.deepEqual(r.result.data, data, `${what}, volanie ${k}`);
        assert.equal(r.left, 0, `${what}: po zlyhaní volania ${k} (${r.names[k - 1]}) ostali tajné bajty`);
      }
    }
  });
}

/* ---------------------------------------------------------------- okruh SG2 a starý obrázok SG1 */

test('okruh SG2: verejné API, režim mobile (Argon2id 256 MiB): vložiť → vybrať vráti to isté meno a dáta; zlé heslo nič (doplnené pokrytie)', async () => {
  const name = 'správa č. 1.txt';
  const out = await Steg.embed({ data, name, image, password: PW, profile: 'mobile' });
  const r = await Steg.extract(out.png, PW, { profiles: ['mobile'] });
  assert.deepEqual([r.format, r.profile, r.name], ['SG2', 'mobile', name]);
  assert.deepEqual(r.data, data);
  const before = raster().rgba, after = (await loadImage(out.png)).rgba;
  assert.ok(after.every((v, i) => Math.abs(v - before[i]) <= 1), 'zmena najviac o 1');
  await assert.rejects(Steg.extract(out.png, 'iné heslo', { profiles: ['mobile'] }), (e) => e.code === 'nothingFound');
});

/** sg1-vector-1: vyrobil nezávislý program v Pythone (vlastný Argon2id a AES-GCM), nie tento kód. */
const OLD = {
  width: 24, height: 20, password: 'testovacie heslo SG1 – žltý kôň', kdf: { m: 256, t: 2, p: 2 }, name: 'správa.txt',
  data: '41686f6a2c2053746567616e6f7361757275732120c4bdc3ba626f7a7675c48d6ec3a920736c6f76c3a12e0a',
  sha256: '3436a157d9fb9eb29b66258caaa02c1a8ba24665c300014bd14ade498c80aed7',
  rgba:
    'AAAAAAAAAf8AAAD/DzN7/1JdMv8K9p8Azqc7/zGcXf8Ec6L/OrXF/3HGcACXov7/v6gu/++XXv9d96T/kTIjAAEjRf/0y1r/N1Ln/yjfUv/wb00A////////' +
    '/v//////AAAAyAABAf8AAAH/j4c2/y54df9KFxz/zKd9/wgNbciHi6b/KBVT/5CBff+Pk5T/2TTF/5VJ2/89f1fIqSwm/3NmD/8Tv+n/dnNK/702TP/R+4r/' +
    '////yP7+/v//////AAEA/wAAAP8BAQD/boX5/46OZ/85iB7/J4nj/32Mrv+0okr/rWEQ/301Nv/p0+b/jL8b/xCeHv+IWKn/Psn5/47KFf9AyPL/37yl/yJg' +
    'Mv+o3fb///////7/////////AAAA/wAAAP8AAAD/TgHb/ynBcP/zP4H/CZgn/2/3Ef/jbEj/bdyQ/4V7F/9Q2bP//4CM/86dg/9wDcL/91Qf/2wsLP+ErBT/' +
    '84qQ/7wnDv/mEAX////+/////v////7/AAAA/wAAAf8BAAD/MWiK/xcI+P8Rmrv/VkRu/6YUpP+et1n/+xwG/xpTTf9KCb7/qo98/yKhHP9pd6D/g722/wWf' +
    '5f8a4Kz/3Grs/6o5Kf/siIX///7////+///+//7/AQAA/wAAAP8AAAD/8CWD/3J56P+Ry1z/wtjP/2ZXCf9ssIH/5hKP//GTXP8nwBb/CF4X//3FBv/WevL/' +
    'Gwig//+TzP8aZ4//EW7V/5nBOv8oPWP////+////////////AAAA/wAAAP8AAQH/zqx5/19QDP/Xxxb/1Eiw/4kUDv8h3gH/B3Z3/zD0yP86Tk7/RH+7/1Ak' +
    'w/9FdN//za///wO80/+e88X/IpKG/ySHH/9CIfD///////7+///+//7/AAEA/wAAAP8AAQD/mLwq/9nRwP8lMxn/M5xU/4BGLf/eQ/T/sAcl/5rVv//U05b/' +
    '3ry8/06cjv/nwf//D+u2/ySHM/9f0ur/Dltd/xXMV/9xRa7//v/+//7+////////AAAA/wAAAf8AAAD/m5Dm/xYKW//G5Nn/cF32/zf5nP+94J3/p8pw/3oN' +
    'u/8gELT/zcBO/0XCHf+bD0L/TjV//8LEPf+R1RP/G2hW/zltqP82U/H///7///////////7/AAAA/wABAP8AAAD/931E/zQiDf/M2fr/v+wz/3eaDv+KRKv/' +
    'Ad4f/7lVXP+dBzb/0HwP/6AH9//HmvX/W2IC/8thB/9I5jn/UmN4/6OhvP9mwbr//v////7+////////AAAB/wAAAf8BAAH/+pSy/8KCoP9TZxr/e772/3Oy' +
    'af+kMXH/0WWM/1g8ZP/trGv/y1Fp/6GmBv881n3/5g9l/630dv8uR3v/WUCQ/7S2D//ZxmL//v7+///+///+////AQEB/wEBAf8AAAD/xYDu/3PqAv8CecP/' +
    'NV5+/8VK+P/3V47//EHI/xjgof+qsPL/TBXh/7iL2/8DxvD/RHeT/2xOGv/7fsT/BM/1/9+xff8gbzL//v7///7/////////AAAB/wEAAP8AAAH/+zvv/0b/' +
    'Kv/U9EP/BDX3/5IuuP9HECn/7fzg/3/Khv9Cqx//BRm5/wIiIP/oDl3/JAGY/yeQ/P8d8UX/RB3y/yRfkv/CQRD///////7+////////AAAB/wABAf8AAAD/' +
    'Glv2/6UJiP/dVaP/W9rz/+/t5//7OXX/Bo/o/2/vKP/0WjX/dGbB/wH0Zv+JTkT/wqVq/44m/v8vcg//YmBK/yR9tP+Bcen////+//7+////////AAAA/wAB' +
    'AP8AAAH/XBUA/6WdFP/YQDj/2Li9/zX+Pv9hETT/6JAU/0tpIv9y0jX/5y2K/1H8Hv8LvvD/SY+4/6b+0P8bMCn/BC59/ybEt//b2UT///7/////////////' +
    'AAEB/wAAAP8BAAD/XkIK/yJo7/80WxD/jnPH/7qThv8q+QL/ksG9//3ME/+gEML/zpf4/9IpmP/c9uv/MQQ1/58oMP8I8G7/CfNJ/xrE8//+nbj/////////' +
    '///+////AAEA/wEAAf8AAAD/BkJQ/xG4Mf+GUC7/+jr9/8+Z3/8QGXP/1BMw/8kNDv9Do0//Q29O/7O0bP9oQTr/kwI//9CfGf8D1h7/IbHA/zKZZv/8kGf/' +
    '//////7////+////AQAA/wAAAP8BAQD/ST/r/zpZBP8hFNj/QGXC/8TATv8ZGnf/dKKy/yk9G/+xy3z/3UgS/012U//3A0//IGKi/8xrC/+eD6D/+iVG/0EE' +
    '//8ROX/////////+/v///v//AAAB/wEAAf8AAQD/Vlf7/1Mmrv/xZ0b/qBs5/zhHtv8Subb/qHtO/5vIHP/lFXD/SZM2/3vNgP+8yM7/6Lqk/8xvfv9gKmD/' +
    'rCXl/8X9U/9FqzX///7////////+//7/AAAB/wEAAf8BAAD/Nw7t/0jVnP+N/Zz/USaF/xAtVf/tNxj/WhUr/xLGRf/1qj3/Yaqj//fCP/+TB8z/wryj//th' +
    'Pv8OkXn/sYdE/0uPDP/5VkL///////7//////v7/',
};
test('starý obrázok SG1 (pevný vektor z nezávislej implementácie) sa prečíta po neúspešnom pokuse SG2 (doplnené pokrytie)', async () => {
  const rgba = new Uint8Array(Buffer.from(OLD.rgba, 'base64'));
  assert.equal(sha256hex(rgba), OLD.sha256);
  const attempts = [];
  const r = await Steg._test.extract({ bytes: await encodePNG(rgba, OLD.width, OLD.height), password: OLD.password, kdf: OLD.kdf,
    onAttempt: (a) => attempts.push(a.format) });
  assert.deepEqual(attempts, ['SG2', 'SG1']);
  assert.deepEqual([r.format, r.name], ['SG1', OLD.name]);
  assert.deepEqual(r.data, unhex(OLD.data));
});
