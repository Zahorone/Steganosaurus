/* Steganosaurus web – Argon2id (CArgon2 preložený do WebAssembly), krok 09.
 * Zdroj pravdy je ../SteganosaurusCore (KDF.swift, CArgon2). Klasický skript bez importov:
 * funguje v stránke, vo Web Workeri (Blob) aj v Node (import). Rozhranie v globalThis.SteganosaurusKDF.
 *
 *   await SteganosaurusKDF.init(wasmBytes)            // raz; Uint8Array/ArrayBuffer s argon2.wasm
 *   await SteganosaurusKDF.argon2id(password, salt, {m, t, p}, outLen, secret?, ad?) → Uint8Array
 *   await SteganosaurusKDF.master(password, salt, {m, t, p})                        → Uint8Array(32)
 *
 * password: string → NFC + UTF-8 (ako KDF.master v jadre); Uint8Array → bajty bez zmeny (testovacie vektory).
 * m v KiB, t iterácie, p = lanes (počítané v jednom vlákne, výsledok je rovnaký ako p vlákien).
 * Krok 09b: najviac jedno odvodenie naraz (fronta, ako NSLock v KDF.swift – M2); KdfOutOfMemoryError iba
 * z RangeError (zlyhanie alokácie), pád WASM (trap) je KdfError – M1.
 */
(function (global) {
  'use strict';

  const ARGON2_OK = 0;
  const ARGON2_MEMORY_ALLOCATION_ERROR = -22;
  const ARGON2_VERSION_13 = 0x13;
  const OUTPUT_SIZE = 32;

  /** Všeobecná chyba odvodenia kľúča (zlé parametre, chyba CArgon2, neočakávaný stav WASM). */
  class KdfError extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'KdfError';
      this.code = code;
    }
  }

  /** Prehliadač nedal dosť pamäte WebAssembly (pre hlášku „prehliadač nemá dosť pamäte“). */
  class KdfOutOfMemoryError extends KdfError {
    constructor(message, code) {
      super(message, code);
      this.name = 'KdfOutOfMemoryError';
    }
  }

  let wasmModule = null;

  /* Importy WASI, ktoré do modulu vťahuje stdio z wasi-libc (sprintf v encoding.c, upratovanie stdio pri exit).
     Cesta argon2_ctx ich nevolá; ak by sa predsa volali, výpočet sa preruší chybou (nepokračuje potichu). */
  function wasiTrap(name) {
    return function () { throw new KdfError('Neočakávané volanie WASI ' + name, 'wasi'); };
  }

  function importsFor(module) {
    const imports = {};
    for (const imp of WebAssembly.Module.imports(module)) {
      if (imp.kind !== 'function') throw new KdfError('Neočakávaný import WASM ' + imp.module + '.' + imp.name, 'import');
      (imports[imp.module] = imports[imp.module] || {})[imp.name] = wasiTrap(imp.module + '.' + imp.name);
    }
    return imports;
  }

  async function init(wasmBytes) {
    const mod = wasmBytes instanceof WebAssembly.Module ? wasmBytes : await WebAssembly.compile(wasmBytes);
    const names = WebAssembly.Module.exports(mod).map(e => e.name);
    for (const n of ['memory', 'sg_argon2id', 'sg_malloc', 'sg_free']) {
      if (!names.includes(n)) throw new KdfError('Modul WASM nemá export ' + n, 'export');
    }
    importsFor(mod); // overí, že importy sú iba funkcie
    wasmModule = mod;
  }

  function toBytes(value, what) {
    if (value === undefined || value === null) return new Uint8Array(0);
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    throw new KdfError(what + ': očakávaný Uint8Array', 'param');
  }

  function checkU32(v, what, min) {
    if (!Number.isInteger(v) || v < min || v > 0xFFFFFFFF) throw new KdfError(what + ': neplatná hodnota', 'param');
  }

  // M2: najviac jedno odvodenie naraz (produkčný profil alokuje 2 GiB). Ďalšie volanie začne až po skončení
  // (aj neúspešnom) predchádzajúceho; chyba jedného volania frontu nezablokuje.
  let queue = Promise.resolve();

  function argon2id(password, salt, params, outLen, secret, ad) {
    const run = queue.then(() => argon2idNow(password, salt, params, outLen, secret, ad));
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function argon2idNow(password, salt, params, outLen, secret, ad) {
    if (!wasmModule) throw new KdfError('KDF nie je inicializované (init)', 'init');
    const { m, t, p } = params || {};
    checkU32(m, 'm', 1); checkU32(t, 't', 1); checkU32(p, 'p', 1); checkU32(outLen, 'outLen', 1);
    if (p > 0xFFFFFF) throw new KdfError('p: neplatná hodnota', 'param');

    let ownPwd = false;
    let pwd;
    if (typeof password === 'string') {
      pwd = new TextEncoder().encode(password.normalize('NFC'));
      ownPwd = true;
    } else {
      pwd = toBytes(password, 'heslo');
    }
    const saltB = toBytes(salt, 'soľ');
    const secB = toBytes(secret, 'secret');
    const adB = toBytes(ad, 'ad');

    // Nová inštancia pre každé volanie (povinné: bloky Argon2 sa alokujú rastom pamäte a nevracajú sa);
    // pamäť sa po výpočte vynuluje a zahodí s inštanciou.
    let instance = null;
    try {
      try {
        instance = await WebAssembly.instantiate(wasmModule, importsFor(wasmModule));
      } catch (e) {
        if (e instanceof RangeError) throw new KdfOutOfMemoryError('Nedá sa vytvoriť pamäť WebAssembly: ' + e.message, 'instantiate');
        throw e;
      }
      const ex = instance.exports;
      const heap = () => new Uint8Array(ex.memory.buffer); // buffer sa po raste pamäte mení
      const put = (bytes) => {
        if (bytes.length === 0) return 0;
        const ptr = ex.sg_malloc(bytes.length) >>> 0;
        if (ptr === 0) throw new KdfOutOfMemoryError('Nedostatok pamäte WebAssembly (vstupy)', ARGON2_MEMORY_ALLOCATION_ERROR);
        heap().set(bytes, ptr);
        return ptr;
      };
      const pPwd = put(pwd), pSalt = put(saltB), pSec = put(secB), pAd = put(adB);
      const pOut = ex.sg_malloc(outLen) >>> 0;
      if (pOut === 0) throw new KdfOutOfMemoryError('Nedostatok pamäte WebAssembly (výstup)', ARGON2_MEMORY_ALLOCATION_ERROR);

      let rc;
      try {
        rc = ex.sg_argon2id(pOut, outLen, pPwd, pwd.length, pSalt, saltB.length, pSec, secB.length,
                            pAd, adB.length, t, m >>> 0, p);
      } catch (e) {
        // M1: nedostatok pamäte je iba zlyhanie alokácie (RangeError). Trap WASM (WebAssembly.RuntimeError,
        // napr. „memory access out of bounds“) je chyba programu, nie nedostatok pamäte.
        if (e instanceof RangeError) {
          throw new KdfOutOfMemoryError('Nedostatok pamäte WebAssembly: ' + e.message, 'alloc');
        }
        if (e instanceof WebAssembly.RuntimeError) throw new KdfError('Výpočet WebAssembly zlyhal: ' + e.message, 'trap');
        throw e;
      }
      if (rc === ARGON2_MEMORY_ALLOCATION_ERROR) {
        throw new KdfOutOfMemoryError('Prehliadač nedal ' + Math.round(m / 1024) + ' MiB pamäte pre Argon2id', rc);
      }
      if (rc !== ARGON2_OK) throw new KdfError('Argon2id zlyhal (kód ' + rc + ')', rc);
      return heap().slice(pOut, pOut + outLen);
    } finally {
      if (ownPwd) pwd.fill(0);
      if (instance) {
        try { new Uint8Array(instance.exports.memory.buffer).fill(0); } catch (_) { /* best effort */ }
      }
      instance = null;
    }
  }

  function master(password, salt, params) {
    return argon2id(password, salt, params, OUTPUT_SIZE);
  }

  const api = Object.freeze({
    init, argon2id, master, KdfError, KdfOutOfMemoryError,
    PRODUCTION: Object.freeze({ m: 2097152, t: 1, p: 4 }),
    ARGON2_VERSION_13, OUTPUT_SIZE,
  });
  global.SteganosaurusKDF = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
