// Krok 09b: opravy M1 a M2 v src/kdf.js. Na pôvodnom kdf.js (KDF_JS=/tmp/… kópia z kroku 09) musia zlyhať.
//   M1: trap WASM („memory access out of bounds“) nie je nedostatok pamäte; RangeError áno.
//   M2: najviac jedno odvodenie naraz (fronta); chyba jedného volania frontu nezablokuje.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadKDF, root, hex, unhex } from './helpers.mjs';

const KDF = await loadKDF();
const E = JSON.parse(readFileSync(join(root, 'tests/expected.json'), 'utf8'));
const realInstantiate = WebAssembly.instantiate;

/** Dočasne nahradí WebAssembly.instantiate; `wrap(instance)` vráti objekt s upravenými exportmi. */
async function withInstantiate(wrap, fn) {
  WebAssembly.instantiate = async (...args) => wrap(await realInstantiate.apply(WebAssembly, args));
  try { return await fn(); } finally { WebAssembly.instantiate = realInstantiate; }
}

const withExports = (inst, patch) => ({ exports: { ...inst.exports, ...patch } });

test('M1: trap WASM „memory access out of bounds“ → KdfError, nie KdfOutOfMemoryError', async () => {
  await withInstantiate(
    (inst) => withExports(inst, { sg_argon2id: () => { throw new WebAssembly.RuntimeError('memory access out of bounds'); } }),
    async () => {
      await assert.rejects(KDF.argon2id('x', new Uint8Array(16), { m: 64, t: 1, p: 1 }, 32), (e) => {
        assert.ok(e instanceof KDF.KdfError, `${e && e.name}`);
        assert.ok(!(e instanceof KDF.KdfOutOfMemoryError), `trap nesmie byť nedostatok pamäte: ${e.name}: ${e.message}`);
        return true;
      });
    });
});

test('M1: RangeError z výpočtu aj z vytvorenia inštancie → KdfOutOfMemoryError', async () => {
  await withInstantiate(
    (inst) => withExports(inst, { sg_argon2id: () => { throw new RangeError('WebAssembly.Memory.grow(): Maximum memory size exceeded'); } }),
    async () => {
      await assert.rejects(KDF.argon2id('x', new Uint8Array(16), { m: 64, t: 1, p: 1 }, 32), (e) => e instanceof KDF.KdfOutOfMemoryError);
    });
  WebAssembly.instantiate = async () => { throw new RangeError('WebAssembly.Memory(): could not allocate memory'); };
  try {
    await assert.rejects(KDF.argon2id('x', new Uint8Array(16), { m: 64, t: 1, p: 1 }, 32), (e) => e instanceof KDF.KdfOutOfMemoryError);
  } finally {
    WebAssembly.instantiate = realInstantiate;
  }
});

test('M2: súbežné volania bežia po jednom (žiadna druhá inštancia WASM počas iného odvodenia)', async () => {
  let active = 0, maxActive = 0, created = 0;
  const order = [];
  await withInstantiate((inst) => {
    created++;
    active++;
    maxActive = Math.max(maxActive, active);
    const id = created;
    order.push(`start${id}`);
    return withExports(inst, {
      sg_argon2id: (...a) => {
        try { return inst.exports.sg_argon2id(...a); } finally { order.push(`end${id}`); active--; }
      },
    });
  }, async () => {
    const v = E.b_sg1_vector_1;
    const calls = [1, 2, 3, 4].map(() => KDF.master(v.password, unhex(v.salt_hex), v));
    const res = await Promise.all(calls);
    for (const r of res) assert.equal(hex(r), v.expected);
  });
  assert.equal(created, 4);
  assert.equal(maxActive, 1, `súbežne aktívnych inštancií: ${maxActive}; poradie ${order.join(' ')}`);
  assert.deepEqual(order, ['start1', 'end1', 'start2', 'end2', 'start3', 'end3', 'start4', 'end4']);
});

test('M2: chyba jedného volania nezablokuje frontu', async () => {
  const v = E.b_sg1_vector_1;
  const bad = KDF.argon2id('x', new Uint8Array(4), { m: 8, t: 1, p: 1 }, 32); // soľ < 8 B → KdfError
  const good = KDF.master(v.password, unhex(v.salt_hex), v);
  await assert.rejects(bad, (e) => e instanceof KDF.KdfError);
  assert.equal(hex(await good), v.expected);
  assert.equal(hex(await KDF.master(v.password, unhex(v.salt_hex), v)), v.expected);
});
