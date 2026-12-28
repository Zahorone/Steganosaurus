/* Steganosaurus web – formát SG2 nad RGBA8 bufferom (krok Org SG2b). ES modul: prehliadač aj Node.
 * Jediný záväzný popis: ../SteganosaurusSwift/docs/sg2/SG2-FORMAT.md (zmrazený 26. 12. 2026); čísla častí v komentároch sú
 * z neho. Správanie podľa jadra (SG2*.swift). Obrázky (PNG/BMP) a UI sem nepatria.
 *
 * Kód (časť 9) a ceny (časť 11) počíta build/sg2.wasm (wasm/sg2core.c). Argon2id, náhoda a kontrola vstupov sú spoločné so
 * SG1 (sg1.js, shared); AES-CTR, AES-GCM, HKDF a SHA-256 = Web Crypto.
 *
 *   await init(wasmBytes)                 → raz pred použitím (SHA-256 bajtov overuje app-worker.js)
 *   capacity(points, nameBytes)           → najväčší obsah v B; záporná = nezmestí sa nič (points = body s alfou 255)
 *   maxPackageLength(points)              → najväčšia dĺžka balíka L v B; 0 = menej ako 137 bodov
 *   isVerySmooth({rgba, width, height})   → upozornenie jadra (medián ceny ≥ 5400)
 *   await embed({rgba, width, height, data, name, password, profile?, onProgress?})
 *        → {rgba, keys, salt, masked}; ZAPISUJE PRIAMO do `rgba` (šetrí pamäť). onProgress(podiel 0…1) po odvodení kľúča;
 *        ak vráti Promise, čaká sa naň.
 *   await readHeader({rgba, width, height, slots?}) → {points, salt, masked} | null (menej ako 137 bodov)
 *   await deriveKeys(master)              → {encKey, body, lenMask}; wipeKeys(keys) prepíše kľúč tela
 *   await open({rgba, width, height, header, keys, onProgress?}) → {name, rawName, data}; name je očistené meno,
 *        rawName presne z obrázka (nedôveryhodné)
 * Chyby: SG1Error s .code ako v sg1.js, navyše newerVersion (heslo je správne, obsah zapísala novšia verzia).
 */

import { SG1Error, constants, shared, systemRandom, sanitizeFileName } from './sg1.js';

const { subtle, sha256, concat, be32, wipe, Slots, passOutOfMemory } = shared;
const enc = new TextEncoder();
const ctx = enc.encode('Steganosaurus SG2');
const CHANNELS = Object.freeze([1, 0, 2]);   // poradie G, R, B ako posun v RGBA (3.2)
const MIN_POINTS = 137;
const MAX_HEADER_POINTS = 4096;
const HEADER_BITS = 160;
const SEGMENT_POINTS = 1048576;
const VERSION = 1;
const { SALT_SIZE, NONCE_SIZE, TAG_SIZE, PLAINTEXT_OVERHEAD, MAX_NAME_BYTES } = constants;
const PACKAGE_OVERHEAD = NONCE_SIZE + PLAINTEXT_OVERHEAD + TAG_SIZE;   // 31
const TWO32 = 4294967296;
/** Prah jadra (SG2Smoothness.swift) a najvyššia možná cena bodu. */
const SMOOTH_MEDIAN_COST = 5400;
const FLAT_COST = 43201;

// ---------------------------------------------------------------- WASM (kód a ceny)

let wasmModule = null;

export async function init(wasmBytes) {
  const mod = await WebAssembly.compile(wasmBytes);
  if (WebAssembly.Module.imports(mod).length) throw new SG1Error('param', 'sg2.wasm: neočakávaný import');
  const names = WebAssembly.Module.exports(mod).map((e) => e.name);
  for (const n of ['memory', 'heap', 'stc_embed', 'stc_extract', 'costs']) {
    if (!names.includes(n)) throw new SG1Error('param', 'sg2.wasm nemá export ' + n);
  }
  wasmModule = mod;
}

/** Nová inštancia na jednu operáciu: jej pamäť sa po nej prepíše a uvoľní. */
class Core {
  static async create() {
    if (!wasmModule) throw new SG1Error('param', 'SG2 nie je inicializované (init)');
    const c = new Core();
    c.ex = (await WebAssembly.instantiate(wasmModule, {})).exports;
    c.base = (c.ex.heap() + 15) & ~15;
    return c;
  }

  /** Zabezpečí `size` bajtov od c.base; pri nedostatku pamäte RangeError (memory.grow). */
  reserve(size) {
    const missing = this.base + size - this.ex.memory.buffer.byteLength;
    if (missing > 0) this.ex.memory.grow(Math.ceil(missing / 65536));
    return this.ex.memory.buffer;
  }

  wipe() { new Uint8Array(this.ex.memory.buffer, this.base).fill(0); }

  /** Časť 9: z n hodnôt value(k) prečíta m bitov; každý odovzdá emit(i, bit). */
  read(n, m, value, emit) {
    const buf = this.reserve(n + m), y = new Uint8Array(buf, this.base, n), out = new Uint8Array(buf, this.base + n, m);
    for (let k = 0; k < n; k++) y[k] = value(k);
    this.ex.stc_extract(this.base, n, m, this.base + n);
    for (let i = 0; i < m; i++) emit(i, out[i]);
  }

  /** Zápis: hodnoty x(k), ceny rho(k) a bity bit(i) → pre každú zmenenú hodnotu changed(k). */
  write(n, m, x, rho, bit, changed) {
    const oRho = this.base, oX = oRho + 2 * n, oMsg = oX + n, oY = oMsg + m, oPath = oY + n;
    const buf = this.reserve(5 * n + m + 16 * n);
    const X = new Uint8Array(buf, oX, n), R = new Uint16Array(buf, oRho, n), M = new Uint8Array(buf, oMsg, m), Y = new Uint8Array(buf, oY, n);
    for (let k = 0; k < n; k++) { X[k] = x(k); R[k] = rho(k); }
    for (let i = 0; i < m; i++) M[i] = bit(i);
    if (this.ex.stc_embed(oX, oRho, n, oMsg, m, oY, oPath) !== 0) throw new SG1Error('writeFailed', 'Kód SG2 nenašiel riešenie.');
    for (let k = 0; k < n; k++) if (X[k] !== Y[k]) changed(k);
  }
}

// ---------------------------------------------------------------- ceny (časť 11, bod 5)

const TILE = 1024;
const MARGIN = 9;   // cena bodu závisí od bodov do vzdialenosti 7 + 1 + 1

/** Ceny po dlaždiciach s okrajom MARGIN (malá pamäť pri každom tvare obrázka); výsledok je rovnaký ako naraz.
 *  Pre každý riadok dlaždice zavolá row(index prvého bodu, ceny); po dlaždici čaká na done(podiel). */
async function eachCostRow(core, rgba, width, height, row, done) {
  const count = Math.ceil(width / TILE) * Math.ceil(height / TILE);
  let finished = 0;
  for (let ty = 0; ty < height; ty += TILE) {
    for (let tx = 0; tx < width; tx += TILE) {
      const x0 = Math.max(0, tx - MARGIN), x1 = Math.min(width, tx + TILE + MARGIN), w = x1 - x0;
      const y0 = Math.max(0, ty - MARGIN), y1 = Math.min(height, ty + TILE + MARGIN), h = y1 - y0;
      const oTmp = core.base, oPx = oTmp + 26 * w * 4, oOut = oPx + w * h * 4;
      const buf = core.reserve(oOut + w * h * 2 - core.base);
      const px = new Uint8Array(buf, oPx, w * h * 4);
      for (let y = 0; y < h; y++) px.set(rgba.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x1) * 4), y * w * 4);
      core.ex.costs(oPx, w, h, oOut, oTmp);
      const tw = Math.min(TILE, width - tx), th = Math.min(TILE, height - ty);
      for (let y = 0; y < th; y++) {
        row((ty + y) * width + tx, new Uint16Array(buf, oOut + ((ty - y0 + y) * w + tx - x0) * 2, tw));
      }
      finished++;
      if (done) await done(finished / count);
    }
  }
}

async function computeCosts(core, rgba, width, height, done) {
  const out = new Uint16Array(width * height);
  await eachCostRow(core, rgba, width, height, (at, costs) => out.set(costs, at), done);
  return out;
}

/** Veľmi hladký obrázok ako SG2Smoothness.isVerySmooth: medián ceny použiteľných bodov ≥ 5400. */
export async function isVerySmooth({ rgba, width, height }) {
  shared.checkImage(rgba, width, height);
  const core = await Core.create();
  const histogram = new Uint32Array(FLAT_COST + 1);
  let total = 0;
  await eachCostRow(core, rgba, width, height, (at, costs) => {
    for (let i = 0, a = at * 4 + 3; i < costs.length; i++, a += 4) if (rgba[a] === 255) { histogram[costs[i]]++; total++; }
  });
  if (total === 0) return false;
  let seen = 0, median = 0;
  for (; median <= FLAT_COST; median++) { seen += histogram[median]; if (2 * seen >= total) break; }
  return median >= SMOOTH_MEDIAN_COST;
}

// ---------------------------------------------------------------- prúd čísel (časť 4)

const streamKey = (bytes) => subtle().importKey('raw', bytes, 'AES-CTR', false, ['encrypt']);

/** Prvých `count` čísel prúdu C(kľúč, pole). */
async function stream(key, field, count) {
  const counter = new Uint8Array(16);
  counter.set(be32(field));
  const bytes = await subtle().encrypt({ name: 'AES-CTR', counter, length: 32 }, key, new Uint8Array(count * 4));
  const words = new Uint32Array(bytes);
  if (!LITTLE_ENDIAN) { const v = new DataView(bytes); for (let i = 0; i < count; i++) words[i] = v.getUint32(i * 4, true); }
  return words;
}
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Spustí use(čísla) so zásobou `need` čísel a rezervou na zamietnuté; false = zásoba nestačila, skúsi sa dlhší prúd. */
async function withStream(key, field, need, use) {
  for (let spare = 1024; ; spare *= 4) if (use(await stream(key, field, need + spare))) return;
}

// ---------------------------------------------------------------- body a hlavička (časti 3.2, 5)

const headerCount = (points) => Math.min(MAX_HEADER_POINTS, Math.max(54, Math.floor(points / 8)));

export function maxPackageLength(points) {
  return points < MIN_POINTS ? 0 : Math.floor((3 * (points - headerCount(points))) / 8);
}

export function capacity(points, nameBytes) {
  return maxPackageLength(points) - PACKAGE_OVERHEAD - nameBytes;
}

const publicKey = (width, height) => sha256(concat(ctx, enc.encode('salt'), be32(width), be32(height)));

/** Body hlavičky T_t: header = indexy bodov obrázka v poradí, ranks = ich poradia v U vzostupne. null = menej ako 137 bodov. */
async function findPoints(width, height, slots) {
  const count = slots.count / 3;
  if (count < MIN_POINTS) return null;
  const n = headerCount(count), header = new Uint32Array(n), ranks = new Uint32Array(n);
  await withStream(await streamKey(await publicKey(width, height)), 0, n, (words) => {
    const moved = new Map();   // iba zmenené položky poľa a[i] = i
    let u = 0;
    for (let t = 0; t < n; t++) {
      const left = count - t, reject = TWO32 % left;
      let x;
      do { if (u === words.length) return false; x = words[u++]; } while (x < reject);
      const j = t + (x % left), rank = moved.has(j) ? moved.get(j) : j;
      moved.set(j, moved.has(t) ? moved.get(t) : t);
      moved.set(t, rank);
      ranks[t] = rank;
      header[t] = slots.pixel(rank);
    }
    return true;
  });
  ranks.sort();
  return { count, header, ranks, slots };
}

const bitOf = (bytes, i) => (bytes[i >>> 3] >>> (7 - (i & 7))) & 1;

export async function readHeader({ rgba, width, height, slots }) {
  shared.checkImage(rgba, width, height);
  const points = await findPoints(width, height, slots || new Slots(rgba));
  if (!points) return null;
  const { header } = points, n = header.length, bytes = new Uint8Array(HEADER_BITS / 8);
  const core = await Core.create();
  core.read(3 * n, HEADER_BITS, (k) => rgba[header[k % n] * 4 + CHANNELS[(k / n) | 0]] & 1,
    (i, bit) => { bytes[i >>> 3] |= bit << (7 - (i & 7)); });
  return { points, salt: bytes.slice(0, SALT_SIZE), masked: new DataView(bytes.buffer).getUint32(SALT_SIZE) };
}

// ---------------------------------------------------------------- kľúče (5.3)

export async function deriveKeys(master) {
  const ikm = await subtle().importKey('raw', master, 'HKDF', false, ['deriveBits']);
  const hkdf = async (label, count) => new Uint8Array(await subtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: concat(ctx, enc.encode(label)) }, ikm, count * 8));
  const raw = await hkdf('enc', 32);
  try {
    const encKey = await subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const len = await hkdf('len', 4);
    const lenMask = new DataView(len.buffer).getUint32(0);
    wipe(len);
    return { encKey, body: await hkdf('body', 32), lenMask };
  } finally {
    wipe(raw);
  }
}

/** Prepíše tajné bajty kľúčov (kľúč tela). CryptoKey sa vynulovať nedá; uvoľní ho GC. */
export function wipeKeys(keys) {
  if (keys && keys.body) wipe(keys.body);
}

const aad = (width, height) => concat(ctx, be32(width), be32(height));

// ---------------------------------------------------------------- rozloženie tela (časti 7, 8)

/** Naraz sa počíta iba jeden úsek (najviac 1 048 576 bodov), zoznam V sa v pamäti nedrží. */
class Layout {
  static async create(points, bodyKey) {
    const l = new Layout();
    l.points = points;
    l.bodyCount = points.count - points.header.length;                       // P
    l.segments = Math.max(1, Math.ceil(l.bodyCount / SEGMENT_POINTS));       // S (≤ 96)
    l.groups = Math.floor(l.bodyCount / l.segments);                         // F
    l.rest = l.bodyCount - l.groups * l.segments;                            // Z
    l.key = await streamKey(bodyKey);
    l.shifts = new Uint8Array(l.segments > 1 ? l.groups : 0);
    if (l.segments > 1) {
      const S = l.segments, reject = TWO32 % S;
      await withStream(l.key, 0, l.groups, (words) => {
        let g = 0;
        for (let u = 0; u < words.length && g < l.groups; u++) if (words[u] >= reject) l.shifts[g++] = words[u] % S;
        return g === l.groups;
      });
    }
    return l;
  }

  start(s) { return this.groups * s + Math.min(s, this.rest); }              // E_s

  /** Indexy bodov obrázka pre úsek s v poradí podľa 7.2 (zamieša sa priamo zoznam bodov, to isté ako p[i]). */
  async pixels(s) {
    const { segments, groups, shifts } = this, { ranks, slots } = this.points;
    const n = this.start(s + 1) - this.start(s), out = new Uint32Array(n);
    await withStream(this.key, s + 1, n, (words) => {
      let skipped = 0;   // body hlavičky pred hľadaným bodom; v rastie spolu s k
      for (let k = 0; k < n; k++) {
        const v = k === groups ? groups * segments + s : segments === 1 ? k : k * segments + ((s + shifts[k]) % segments);
        while (skipped < ranks.length && ranks[skipped] <= v + skipped) skipped++;
        out[k] = slots.pixel(v + skipped);
      }
      let u = 0;
      for (let i = n; i >= 2; i--) {
        let x;
        // Zamietnutie x < 2^32 mod i môže nastať iba pri x < i, preto sa zvyšok počíta zriedka.
        do { if (u === words.length) return false; x = words[u++]; } while (x < i && x < TWO32 % i);
        const j = x % i, t = out[i - 1];
        out[i - 1] = out[j]; out[j] = t;
      }
      return true;
    });
    return out;
  }

  /** Bity balíka [od, po) pre kanál c a úsek s; súčiny môžu presiahnuť 2^53, preto BigInt. */
  bits(total, c, s) {
    const a = Math.floor((total * c) / 3), m = Math.floor((total * (c + 1)) / 3) - a;
    const at = (e) => a + Number((BigInt(m) * BigInt(e)) / BigInt(this.bodyCount));
    return [at(this.start(s)), at(this.start(s + 1))];
  }
}

// ---------------------------------------------------------------- čítanie (časti 5.4, 6, 10)

async function readPackage(core, rgba, points, bodyKey, length, onProgress) {
  const layout = await Layout.create(points, bodyKey), out = new Uint8Array(length);
  for (let s = 0; s < layout.segments; s++) {
    const px = await layout.pixels(s);
    for (let c = 0; c < 3; c++) {
      const [from, to] = layout.bits(8 * length, c, s), channel = CHANNELS[c];
      if (to === from) continue;
      core.read(px.length, to - from, (k) => rgba[px[k] * 4 + channel] & 1,
        (i, bit) => { out[(from + i) >>> 3] |= bit << (7 - ((from + i) & 7)); });
    }
    if (onProgress) await onProgress((s + 1) / layout.segments);
  }
  return out;
}

export async function open({ rgba, width, height, header, keys, onProgress }) {
  const { points, masked } = header, length = (masked ^ keys.lenMask) >>> 0;
  if (length < PACKAGE_OVERHEAD || length > maxPackageLength(points.count)) throw shared.nothingFound();
  const core = await Core.create();
  let pkg = null, plain = null;
  try {
    pkg = await readPackage(core, rgba, points, keys.body, length, onProgress);
    try {
      plain = new Uint8Array(await subtle().decrypt(
        { name: 'AES-GCM', iv: pkg.subarray(0, NONCE_SIZE), additionalData: aad(width, height), tagLength: 128 },
        keys.encKey, pkg.subarray(NONCE_SIZE)));
    } catch (e) {
      passOutOfMemory(e);
      throw shared.nothingFound();
    }
    // Poradie kontrol podľa časti 6: najprv verzia, až potom dĺžky a meno.
    if (plain[0] !== VERSION) throw new SG1Error('newerVersion', 'Heslo je správne, obsah zapísala novšia verzia.');
    const nameLength = plain.length < PLAINTEXT_OVERHEAD ? Infinity : (plain[1] << 8) | plain[2];
    if (nameLength > MAX_NAME_BYTES || PLAINTEXT_OVERHEAD + nameLength > plain.length) throw shared.nothingFound();
    let rawName;
    try {
      rawName = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(plain.subarray(PLAINTEXT_OVERHEAD, PLAINTEXT_OVERHEAD + nameLength));
    } catch (e) {
      passOutOfMemory(e);
      throw shared.nothingFound();
    }
    return { name: sanitizeFileName(rawName), rawName, data: plain.slice(PLAINTEXT_OVERHEAD + nameLength) };
  } finally {
    wipe(plain);
    wipe(pkg);
    core.wipe();
  }
}

// ---------------------------------------------------------------- zápis (časť 11)

/** Zmena o 1; 0 ide vždy na 1 a 255 vždy na 254 (bod 7). */
const changed = (v, up) => (v === 0 ? 1 : v === 255 ? 254 : up ? v + 1 : v - 1);

/** Smery zmien pre body úseku (1 = nahor), jeden bit na bod. */
function randomDirections(random) {
  return (pixels) => {
    const bytes = shared.randomBytes(random, Math.ceil(pixels.length / 8)), out = new Uint8Array(pixels.length);
    for (let i = 0; i < out.length; i++) out[i] = (bytes[i >>> 3] >>> (i & 7)) & 1;
    return out;
  };
}

/** Podiely z merania v Node (12 Mpx): ceny asi desatina, zvyšok kód. */
const COST_SHARE = 0.1;

async function writeAll(core, rgba, width, height, points, headerBytes, bodyKey, pkg, directions, onProgress) {
  const costs = await computeCosts(core, rgba, width, height, (f) => onProgress(COST_SHARE * f));
  {
    const { header } = points, n = header.length, up = directions(header);
    core.write(3 * n, HEADER_BITS, (k) => rgba[header[k % n] * 4 + CHANNELS[(k / n) | 0]] & 1, (k) => costs[header[k % n]],
      (i) => bitOf(headerBytes, i),
      (k) => { const o = header[k % n] * 4 + CHANNELS[(k / n) | 0]; rgba[o] = changed(rgba[o], up[k % n]); });
  }
  const layout = await Layout.create(points, bodyKey);
  for (let s = 0; s < layout.segments; s++) {
    const px = await layout.pixels(s), n = px.length, up = directions(px);
    const cost = new Uint16Array(n), hit = new Uint8Array(n);
    for (let k = 0; k < n; k++) cost[k] = costs[px[k]];
    for (let c = 0; c < 3; c++) {
      const [from, to] = layout.bits(8 * pkg.length, c, s), channel = CHANNELS[c];
      if (to === from) continue;
      core.write(n, to - from, (k) => rgba[px[k] * 4 + channel] & 1, (k) => cost[k], (i) => bitOf(pkg, from + i), (k) => {
        const o = px[k] * 4 + channel;
        rgba[o] = changed(rgba[o], up[k]);
        // Zľava pre už zmenený bod sa počíta z pôvodnej ceny, teda iba raz (bod 6).
        if (!hit[k]) { hit[k] = 1; cost[k] = Math.floor((cost[k] + 9) / 10); }
      });
    }
    await onProgress(COST_SHARE + ((1 - COST_SHARE) * (s + 1)) / layout.segments);
  }
}

/** `name` už očistené. Náhoda: soľ (16), nonce (12), smery zmien. plaintext a directions podávajú iba testy. */
async function embedCore({ rgba, width, height, data, name, password, kdf, random, onProgress, directions, plaintext }) {
  shared.checkPassword(password);
  shared.checkImage(rgba, width, height);
  const file = shared.toBytes(data);
  if (typeof name !== 'string' || !shared.isWellFormed(name)) throw new SG1Error('param', 'Neplatné meno súboru');
  if (!kdf || !random || typeof random.bytes !== 'function') throw new SG1Error('param', 'Chýba kdf alebo random');
  if (shared.allSlotPixelsGray(rgba)) {
    throw new SG1Error('unsupportedGrayOrPalette', 'Obrázok je šedý; vloženie by bolo zistiteľné bez hesla.');
  }
  const nameBytes = enc.encode(name);
  if (nameBytes.length > MAX_NAME_BYTES) throw new SG1Error('param', 'Meno súboru je dlhšie ako 255 B');
  const slots = new Slots(rgba), cap = capacity(slots.count / 3, nameBytes.length);
  if (file.length > cap) throw new SG1Error('capacityExceeded', 'Súbor sa do obrázka nezmestí.', { capacity: Math.max(0, cap) });
  const points = await findPoints(width, height, slots);

  const plain = plaintext ? plaintext.slice()
    : concat(new Uint8Array([VERSION, nameBytes.length >>> 8, nameBytes.length & 0xFF]), nameBytes, file);
  const report = onProgress || (() => {});
  let master = null, keys = null, core = null, ok = false;
  try {
    const salt = shared.randomBytes(random, SALT_SIZE).slice();
    master = await shared.masterKey(password, salt, kdf);
    keys = await deriveKeys(master);
    await report(0);
    const nonce = shared.randomBytes(random, NONCE_SIZE).slice();
    let sealed;
    try {
      sealed = new Uint8Array(await subtle().encrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: aad(width, height), tagLength: 128 }, keys.encKey, plain));
    } catch (e) {
      passOutOfMemory(e);
      throw new SG1Error('writeFailed', 'Šifrovanie zlyhalo.', { cause: e });
    }
    const pkg = concat(nonce, sealed), masked = (pkg.length ^ keys.lenMask) >>> 0;
    core = await Core.create();
    await writeAll(core, rgba, width, height, points, concat(salt, be32(masked)), keys.body, pkg,
      directions || randomDirections(random), report);
    ok = true;
    return { rgba, keys, salt, masked };
  } finally {
    wipe(plain);
    wipe(master);
    if (core) core.wipe();
    if (!ok) wipeKeys(keys);
  }
}

const EMBED_OPTIONS = Object.freeze(['rgba', 'width', 'height', 'data', 'name', 'password', 'profile', 'onProgress']);

export async function embed(opts) {
  shared.onlyOptions(opts, EMBED_OPTIONS);
  const kdf = shared.profileOf(opts);
  const { rgba, width, height, data, name, password, onProgress } = opts;
  return embedCore({ rgba, width, height, data, name: sanitizeFileName(name), password, kdf, random: systemRandom, onProgress });
}

/** Iba pre testy: rýchle Argon2id, pevná náhoda a smery, ľubovoľný otvorený text, medzivýsledky. */
export const _test = Object.freeze({
  embed: embedCore,
  Core, Layout, findPoints, stream, streamKey, publicKey, computeCosts, headerCount, SEGMENT_POINTS,
});
