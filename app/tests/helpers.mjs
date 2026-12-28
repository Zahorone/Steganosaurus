// Krok 09b: spoločné pomôcky testov SG1 v Node.
import { readFileSync, writeFileSync, cpSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const coreFixtures = join(root, '../SteganosaurusCore/Tests/SteganosaurusCoreTests/Fixtures');
/* Krok Org L1: webový variant číta zoznam jazykov z JEDNÉHO zdroja – web/langs.json projektu SteganosaurusOrg. Kópie stromu
   v /tmp ho vedľa seba nemajú → testy dajú skutočnú cestu. BUILD_LANGS z prostredia sa nededí (dist = predvolený build, iba live). */
export const LANGS_FILE = join(root, '../web/langs.json');
process.env.LANGS_FILE ||= LANGS_FILE;
delete process.env.BUILD_LANGS;

export const hex = (u8) => Buffer.from(u8).toString('hex');
export const unhex = (s) => new Uint8Array(Buffer.from(s, 'hex'));
export const sha256hex = (u8) => createHash('sha256').update(u8).digest('hex');

/* Krok Org M2: zmrazené vstupy artefaktu (artifact/src, artifact/i18n, artifact/SHA256SUMS). */
/** Krok Org G1: text i18n/<kód>.json tak, ako ho vloží variant web – bez riadkov kľúčov ui.footer.offline* (iba offline súbor). */
export const OFFLINE_KEY_LINE = /^  "ui\.footer\.offline[A-Za-z0-9]*": .*\n/gm;
export const webI18nText = (text) => text.replace(OFFLINE_KEY_LINE, '');
export const ARTIFACT_SHA = '450c704c96bb4ac608ee0ffee9b4ea41cec7e02eafad144aeb63a468b903854d';
/** Skopíruje artifact/ do stromu `t` (kópia stromu na build v testoch; originál sa nemutuje). */
export function copyArtifact(t) {
  cpSync(join(root, 'artifact'), join(t, 'artifact'), { recursive: true });
}
/** Súbory v artifact/ stromu `t` (relatívne, zoradené ako sort v LC_ALL=C). */
function artifactFiles(t) {
  const out = [];
  const walk = (rel) => {
    for (const f of readdirSync(join(t, 'artifact', rel))) {
      const r = rel ? rel + '/' + f : f;
      if (statSync(join(t, 'artifact', r)).isDirectory()) walk(r); else if (r !== 'SHA256SUMS') out.push(r);
    }
  };
  walk('');
  return out.sort((a, b) => (Buffer.from(a) < Buffer.from(b) ? -1 : Buffer.from(a) > Buffer.from(b) ? 1 : 0));
}
/** Prepočíta artifact/SHA256SUMS v strome `t` (iba v dočasnej kópii: test druhej vrstvy kontrol buildu). */
export function resumArtifact(t) {
  const lines = artifactFiles(t).map((f) => sha256hex(readFileSync(join(t, 'artifact', f))) + '  ' + f);
  writeFileSync(join(t, 'artifact/SHA256SUMS'), lines.join('\n') + '\n');
}

/** Načíta src/kdf.js (alebo KDF_JS) a inicializuje build/argon2.wasm. */
export async function loadKDF() {
  const kdfPath = process.env.KDF_JS || join(root, 'src/kdf.js');
  await import(pathToFileURL(kdfPath).href);
  const KDF = globalThis.SteganosaurusKDF;
  await KDF.init(readFileSync(join(root, 'build/argon2.wasm')));
  return KDF;
}

/** KDF aj SG2 (krok Org SG2b): moduly src/ pripravené na embed a extract. */
export async function loadModules() {
  const KDF = await loadKDF();
  const SG2 = await import('../src/sg2.js');
  await SG2.init(readFileSync(join(root, 'build/sg2.wasm')));
  return KDF;
}

/** TestRNG z Tests/Reference/sg1_ref.py: prúd SHA-256("Steganosaurus SG1 test rng" ‖ seed ‖ UInt64 BE(c)). */
export class TestRNG {
  constructor(seed) { this.seed = Buffer.from(seed); this.c = 0n; this.buf = Buffer.alloc(0); this.log = []; }
  bytes(n) {
    while (this.buf.length < n) {
      const c = Buffer.alloc(8); c.writeBigUInt64BE(this.c);
      this.buf = Buffer.concat([this.buf, createHash('sha256').update('Steganosaurus SG1 test rng').update(this.seed).update(c).digest()]);
      this.c++;
    }
    const out = new Uint8Array(this.buf.subarray(0, n));
    this.buf = this.buf.subarray(n);
    this.log.push(out.slice());
    return out;
  }
}

/** makeRaster z TestSupport.swift: šum zo SHA-256 reťazca, voliteľná alfa (x, y) → 0…255. */
export function makeRaster(width, height, seed = 1, alpha = null) {
  const px = new Uint8Array(width * height * 4);
  let state = createHash('sha256').update(Buffer.from([seed])).digest();
  let k = 0;
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) {
      if (k === state.length) { state = createHash('sha256').update(state).digest(); k = 0; }
      px[i * 4 + c] = state[k++];
    }
    px[i * 4 + 3] = alpha ? alpha(i % width, Math.floor(i / width)) : 255;
  }
  return { width, height, rgba: px };
}

export function randomData(n, seed = 7) {
  const out = new Uint8Array(n);
  let state = createHash('sha256').update(`data${seed}`).digest();
  for (let i = 0, k = 0; i < n; i++) {
    if (k === 32) { state = createHash('sha256').update(state).digest(); k = 0; }
    out[i] = state[k++];
  }
  return out;
}

export const FAST = Object.freeze({ m: 64, t: 1, p: 1 });

/* Krok Org 03 (bod 22): očakávaná CSP webového variantu, vypočítaná nezávisle od build skriptu.
 * Spúšťané inline skripty = <script id="…"> bez atribútu type; + záložný zväzok modulov (SGLoader.bundle z textov
 * mod-image/sg1/sg2/steg), ktorý stránka vloží ako inline skript pri páde Workera. Hash = SHA-256 (base64) textu medzi
 * <script…> a </script>. */
// Krok Org 07: + connect-src 'self' (iba počítadlo B, POST /api/count).
export const CSP_WEB_TEMPLATE = "default-src 'none'; script-src {hashes} 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";
export const RUN_SCRIPTS = Object.freeze(['kdf-src', 'loader-src', 'page-data', 'app-util', 'app-worker', 'app-ui']);
export function scriptText(html, id) {
  const all = [...html.matchAll(new RegExp('<script id="' + id + '"[^>]*>([\\s\\S]*?)</script>', 'g'))];
  if (all.length !== 1) throw new Error('blok ' + id + ': ' + all.length + '×');
  return all[0][1];
}
export const cspHash = (text) => "'sha256-" + createHash('sha256').update(text, 'utf8').digest('base64') + "'";
export async function expectedWebCsp(html) {
  const vm = await import('node:vm');
  const ctx = vm.createContext({});
  vm.runInContext(scriptText(html, 'loader-src'), ctx);
  const bundle = ctx.SGLoader.bundle({ image: scriptText(html, 'mod-image'), sg1: scriptText(html, 'mod-sg1'), sg2: scriptText(html, 'mod-sg2'), steg: scriptText(html, 'mod-steg') });
  const hashes = RUN_SCRIPTS.map((id) => cspHash(scriptText(html, id))).concat([cspHash(bundle)]);
  return CSP_WEB_TEMPLATE.replace('{hashes}', hashes.join(' '));
}
