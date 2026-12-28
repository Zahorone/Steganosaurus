/* Steganosaurus web – formát SG1 nad RGBA8 bufferom (krok 09b). ES modul: prehliadač aj Node.
 * Od kroku Org SG2b stránka SG1 iba číta (staré obrázky); zapisuje sa SG2 (src/sg2.js). Vkladanie SG1 tu ostáva
 * na kontrolu formátu voči vektorom jadra, steg.js ho nevolá.
 * Zdroj pravdy: ../SteganosaurusCore/Sources/SteganosaurusCore/SG1.swift, FileName.swift, KDF.swift
 * a Tests/Reference/sg1_ref.py. Pri rozpore platí jadro. Obrázky (PNG/BMP) a UI sem nepatria.
 *
 * Kryptografia: Argon2id = globalThis.SteganosaurusKDF (src/kdf.js, init volá aplikácia); HMAC-SHA256, HKDF,
 * SHA-256, AES-256-GCM = Web Crypto (crypto.subtle); náhoda crypto.getRandomValues.
 *
 * Verejné rozhranie (Argon2id iba s pomenovaným profilom KDF, náhoda vždy systémová – ako Swift):
 *   PROFILE_NAMES = ['full', 'mobile']; profileParams(name) → zmrazené {m, t, p} (krok Org M2; jediné miesto parametrov:
 *        full = SteganosaurusKDF.PRODUCTION (2 GiB, t 1, p 4 – dnešné SG1), mobile = 262144 KiB, t 1, p 4 – spec 1a)
 *   slots(rgba)                         → počet slotov (R, G, B pixelov s alfou 255)
 *   capacity(slotCount, nameBytes)      → najväčšia veľkosť dát v B (záporná = nezmestí sa nič)
 *   sanitizeFileName(name)              → meno podľa FileName.swift
 *   await embed({rgba, width, height, data, name, password, profile?})
 *        → {rgba (nový buffer), keys, salt}; meno sa očistí; keys/salt slúžia na overenie bez druhého Argon2id
 *   await extract({rgba, width, height, password, profile?}) → {name, data}
 *        profile = reťazec 'full' | 'mobile' (Object.hasOwn); chýba = 'full'; iná hodnota, kdf, random, objekt {m,t,p}
 *        = SG1Error param (fail closed). Profil sa do obrázka nezapisuje; iný profil pri výbere = nothingFound.
 *   await extractWithKeys({rgba, width, height, keys}) → {name, data} (overenie výstupu po vložení)
 *   await readSalt({rgba, width, height}) → soľ 16 B (verejná časť permutácie, bez kľúčov); null = málo slotov
 *   wipeKeys(keys)                      → prepíše tajné bajty kľúčov (permSeed)
 * Chyby: SG1Error s .code (nothingFound, emptyPassword, invalidPasswordText, capacityExceeded (.capacity),
 *   unsupportedGrayOrPalette, keyDerivationFailed, keyDerivationOutOfMemory, randomGeneratorFailed, param).
 * shared = vnútorné funkcie pre sg2.js a steg.js (spoločné so SG2: Argon2id, sloty, náhoda, kontrola vstupov, čítanie SG1).
 * Iba pre testy: _test.embed / _test.extract (parametre kdf, random), _test.* pomocné funkcie.
 */

const ctx = new TextEncoder().encode('Steganosaurus SG1');
const SALT_SIZE = 16;
const SALT_SLOTS = SALT_SIZE * 8;
const LENGTH_SLOTS = 32;
const NONCE_SIZE = 12;
const TAG_SIZE = 16;
const VERSION = 1;
const PLAINTEXT_OVERHEAD = 3;          // verzia (1) + dĺžka mena (2)
const MAX_NAME_BYTES = 255;
const FALLBACK_NAME = 'vybrany-subor';
const MAX_PIXELS = 100_000_000;        // RasterImage.maxPixels
const RANDOM_BITS_CHUNK = 4096;        // RandomBits: po 4096 B

export const constants = Object.freeze({
  SALT_SIZE, SALT_SLOTS, LENGTH_SLOTS, NONCE_SIZE, TAG_SIZE, VERSION, PLAINTEXT_OVERHEAD, MAX_NAME_BYTES,
  FALLBACK_NAME, MAX_PIXELS,
});

export class SG1Error extends Error {
  constructor(code, message, extra) {
    super(message || code);
    this.name = 'SG1Error';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

const subtle = () => {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if (!s) throw new SG1Error('param', 'Web Crypto (crypto.subtle) nie je dostupné');
  return s;
};

const enc = new TextEncoder();

function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function be32(v) {
  return new Uint8Array([(v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF]);
}

/** Best-effort vynulovanie (JS nezaručí, že engine nemá inú kópiu). */
function wipe(u8) {
  if (u8 && u8.fill) u8.fill(0);
}

// ---------------------------------------------------------------- vstupy

function checkImage(rgba, width, height) {
  if (!(rgba instanceof Uint8Array)) throw new SG1Error('param', 'rgba: očakávaný Uint8Array');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
      || width > MAX_PIXELS || height > MAX_PIXELS || width * height > MAX_PIXELS) {
    throw new SG1Error('param', 'Neplatné rozmery obrázka');
  }
  if (rgba.length !== width * height * 4) throw new SG1Error('param', 'Dĺžka rgba nezodpovedá rozmerom');
}

/** Heslo: prázdne → emptyPassword; osamotené surogáty (M6) → invalidPasswordText (nie potichu U+FFFD). */
function checkPassword(password) {
  if (typeof password !== 'string') throw new SG1Error('param', 'Heslo musí byť reťazec');
  if (password.length === 0) throw new SG1Error('emptyPassword', 'Zadajte heslo.');
  if (!isWellFormed(password)) {
    throw new SG1Error('invalidPasswordText', 'Heslo obsahuje neplatný znak (osamotený surogát UTF-16).');
  }
}

function isWellFormed(s) {
  if (typeof s.isWellFormed === 'function') return s.isWellFormed();
  return !/\p{Cs}/u.test(s); // v režime u sa párované surogáty berú ako jeden kódový bod
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new SG1Error('param', 'data: očakávaný Uint8Array');
}

// ---------------------------------------------------------------- kapacita a sloty

/** Najväčšia veľkosť dát (B) pre meno s daným počtom bajtov UTF-8; záporná = nezmestí sa nič. */
export function capacity(slotCount, nameBytes) {
  return Math.trunc((slotCount - SALT_SLOTS - LENGTH_SLOTS) / 8) - NONCE_SIZE - TAG_SIZE - PLAINTEXT_OVERHEAD - nameBytes;
}

/** Mapovanie slotov (SG1.Slots): kanály R, G, B pixelov s alfou 255, riadok po riadku. */
class Slots {
  constructor(rgba) {
    const total = rgba.length >>> 2;
    let allOpaque = true;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { allOpaque = false; break; }
    if (allOpaque) {
      this.opaque = null;
      this.count = total * 3;
    } else {
      let k = 0;
      for (let p = 0; p < total; p++) if (rgba[p * 4 + 3] === 255) k++;
      const list = new Uint32Array(k);
      k = 0;
      for (let p = 0; p < total; p++) if (rgba[p * 4 + 3] === 255) list[k++] = p;
      this.opaque = list;
      this.count = k * 3;
    }
  }

  /** Index bodu obrázka pre poradie `rank` medzi bodmi s alfou 255. */
  pixel(rank) { return this.opaque ? this.opaque[rank] : rank; }

  offset(slot) {
    const q = (slot / 3) | 0;
    const pixel = this.opaque ? this.opaque[q] : q;
    return pixel * 4 + (slot - q * 3);
  }
}

/** Počet slotov (R, G, B pixelov s alfou 255). */
export function slots(rgba) {
  if (!(rgba instanceof Uint8Array) || rgba.length % 4 !== 0) throw new SG1Error('param', 'rgba: očakávaný Uint8Array RGBA');
  return new Slots(rgba).count;
}

/** RasterImage.allSlotPixelsGray: všetky pixely so slotmi majú R = G = B (a aspoň jeden taký je). */
function allSlotPixelsGray(rgba) {
  let any = false;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] === 255) {
      if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) return false;
      any = true;
    }
  }
  return any;
}

// ---------------------------------------------------------------- PRNG (HMAC-SHA256 prúd) a permutácia

/** uniform(n) nad 64-bitovým x = hi·2^32 + lo bez BigInt. Platí pre 1 ≤ n < 2^37 (sloty ≤ 3·10^8). */
function pow64ModN(n) {          // 2^64 mod n  (= (0 &- n) % n v SG1.swift)
  let acc = 1;
  for (let k = 0; k < 4; k++) acc = (acc * 65536) % n;
  return acc;
}

function u64ModN(hi, lo, n) {     // Horner po 16 bitoch, acc·65536 < 2^53
  let acc = (hi >>> 16) % n;
  acc = (acc * 65536 + (hi & 0xFFFF)) % n;
  acc = (acc * 65536 + (lo >>> 16)) % n;
  return (acc * 65536 + (lo & 0xFFFF)) % n;
}

/** Prijať x? (r = 0 → vždy; inak x < 2^64 − r ⇔ (2^64 − 1 − x) ≥ r). */
function accept(hi, lo, r) {
  if (r === 0) return true;
  const chi = (~hi) >>> 0, clo = (~lo) >>> 0;   // 2^64 − 1 − x
  if (chi >= 32) return true;                     // ≥ 2^37 > r
  return chi * 4294967296 + clo >= r;
}

const MAX_N = 2 ** 37;

class PRNG {
  /** key: Uint8Array (verejné semienko alebo permSeed). */
  static async create(keyBytes) {
    const p = new PRNG();
    p.key = await subtle().importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return p;
  }

  constructor() {
    this.key = null;
    this.counter = 0;            // ďalší blok HMAC(kľúč, UInt64 BE(counter))
    this.buf = new Uint32Array(0); // dvojice (hi, lo) big-endian
    this.pos = 0;                // index v buf (po 2)
    this.batch = 16;             // počet blokov na jedno doplnenie (rastie)
  }

  available() { return (this.buf.length - this.pos) >>> 1; }

  /** Doplní prúd o ďalšiu dávku blokov (výsledok nezávisí od veľkosti dávky). */
  async refill() {
    const n = this.batch;
    this.batch = Math.min(this.batch * 2, 4096);
    const s = subtle();
    const jobs = new Array(n);
    for (let k = 0; k < n; k++) {
      const c = this.counter + k;
      const msg = new Uint8Array(8);
      const dv = new DataView(msg.buffer);
      dv.setUint32(0, Math.floor(c / 4294967296));
      dv.setUint32(4, c >>> 0);
      jobs[k] = s.sign('HMAC', this.key, msg);
    }
    const blocks = await Promise.all(jobs);
    this.counter += n;
    const rest = this.buf.length - this.pos;
    const out = new Uint32Array(rest + n * 8);
    out.set(this.buf.subarray(this.pos));
    let o = rest;
    for (const b of blocks) {
      const dv = new DataView(b);
      for (let k = 0; k < 8; k++) out[o++] = dv.getUint32(k * 4);
    }
    this.buf = out;
    this.pos = 0;
  }

  /** Zabezpečí aspoň `count` 64-bitových hodnôt v zásobe. */
  async ensure(count) {
    while (this.available() < count) await this.refill();
  }

  /** uniform(n) – synchrónne zo zásoby; prázdna zásoba = chyba programu (volajúci volá ensure). */
  uniform(n) {
    const r = pow64ModN(n);
    for (;;) {
      if (this.pos + 2 > this.buf.length) throw new SG1Error('param', 'PRNG: prázdna zásoba (interná chyba)');
      const hi = this.buf[this.pos], lo = this.buf[this.pos + 1];
      this.pos += 2;
      if (accept(hi, lo, r)) return u64ModN(hi, lo, n);
    }
  }
}

/** Čiastočný Fisher–Yates nad 0..<n (SG1.Permutation): riedko (Map), pri veľkom počte krokov husté pole. */
class Permutation {
  constructor(n) {
    if (n > MAX_N) throw new SG1Error('param', 'Príliš veľa slotov');
    this.n = n;
    this.step = 0;
    this.sparse = new Map();
    this.dense = null;
  }

  clone() {
    const p = new Permutation(this.n);
    p.step = this.step;
    p.sparse = new Map(this.sparse);
    p.dense = this.dense ? this.dense.slice() : null;
    return p;
  }

  /** Pripraví úložisko na celkový počet krokov (výsledok permutácie sa tým nemení). */
  reserve(totalSteps) {
    if (this.dense !== null || !(totalSteps > Math.trunc(this.n / 8))) return;
    const d = new Uint32Array(this.n);
    for (let k = 0; k < this.n; k++) d[k] = k;
    for (const [k, v] of this.sparse) d[k] = v;
    this.dense = d;
    this.sparse = new Map();
  }

  next(prng) {
    if (this.step >= this.n) throw new SG1Error('param', 'Permutácia vyčerpaná (interná chyba)');
    const j = this.step + prng.uniform(this.n - this.step);
    let out;
    if (this.dense !== null) {
      out = this.dense[j];
      this.dense[j] = this.dense[this.step];
    } else {
      const sj = this.sparse.get(j);
      out = sj === undefined ? j : sj;
      const si = this.sparse.get(this.step);
      this.sparse.set(j, si === undefined ? this.step : si);
      this.sparse.delete(this.step);
    }
    this.step++;
    return out;
  }
}

async function sha256(bytes) {
  return new Uint8Array(await subtle().digest('SHA-256', bytes));
}

function publicSeed(width, height) {
  return sha256(concat(ctx, enc.encode('salt'), be32(width), be32(height)));
}

function aad(width, height) {
  return concat(ctx, be32(width), be32(height));
}

// ---------------------------------------------------------------- kľúče (HKDF-SHA256, soľ prázdna)

async function hkdf(ikmKey, label, count) {
  const bits = await subtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: concat(ctx, enc.encode(label)) }, ikmKey, count * 8);
  return new Uint8Array(bits);
}

/** Surové bajty kľúčov z master (iba vnútorne a pre testy). Volajúci ich vynuluje. */
async function deriveKeyBytes(master) {
  const ikm = await subtle().importKey('raw', master, 'HKDF', false, ['deriveBits']);
  let encKey = null, permSeed = null;
  try {
    encKey = await hkdf(ikm, 'enc', 32);
    permSeed = await hkdf(ikm, 'perm', 32);
    const len = await hkdf(ikm, 'len', 4);
    const lenMask = ((len[0] << 24) | (len[1] << 16) | (len[2] << 8) | len[3]) >>> 0;
    wipe(len);
    return { encKey, permSeed, lenMask };
  } catch (e) {
    wipe(encKey);
    wipe(permSeed);
    throw e;
  }
}

/** Kľúče SG1: encKey ako nevyexportovateľný CryptoKey, permSeed bajty (vynuluje wipeKeys), lenMask. */
async function deriveKeys(master) {
  const raw = await deriveKeyBytes(master);
  try {
    const encKey = await subtle().importKey('raw', raw.encKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    return { encKey, permSeed: raw.permSeed, lenMask: raw.lenMask };
  } catch (e) {
    wipe(raw.permSeed);
    throw e;
  } finally {
    wipe(raw.encKey);
  }
}

/** Prepíše tajné bajty kľúčov (permSeed). CryptoKey sa vynulovať nedá; uvoľní ho GC. */
export function wipeKeys(keys) {
  if (keys && keys.permSeed) wipe(keys.permSeed);
}

async function masterKey(password, salt, kdf) {
  const KDF = globalThis.SteganosaurusKDF;
  if (!KDF) throw new SG1Error('keyDerivationFailed', 'Argon2id (SteganosaurusKDF) nie je načítaný');
  try {
    return await KDF.master(password, salt, kdf);
  } catch (e) {
    if (KDF.KdfOutOfMemoryError && e instanceof KDF.KdfOutOfMemoryError) {
      throw new SG1Error('keyDerivationOutOfMemory', 'Prehliadač nemá dosť pamäte na odvodenie kľúča.', { cause: e });
    }
    passOutOfMemory(e);   // malá alokácia mimo WASM: hláška o pamäti, zvyšné pokusy pokračujú
    throw new SG1Error('keyDerivationFailed', 'Odvodenie kľúča zlyhalo.', { cause: e });
  }
}

// ---------------------------------------------------------------- náhoda

/** Systémový CSPRNG (crypto.getRandomValues) – jediný zdroj náhody v produkcii. */
export const systemRandom = Object.freeze({
  bytes(count) {
    const out = new Uint8Array(count);
    try {
      for (let o = 0; o < count; o += 65536) globalThis.crypto.getRandomValues(out.subarray(o, Math.min(count, o + 65536)));
    } catch (e) {
      throw new SG1Error('randomGeneratorFailed', 'Generátor náhodných čísel zlyhal.', { cause: e });
    }
    return out;
  },
});

function randomBytes(random, count) {
  let b;
  try {
    b = random.bytes(count);
  } catch (e) {
    if (e instanceof SG1Error) throw e;
    passOutOfMemory(e);
    throw new SG1Error('randomGeneratorFailed', 'Generátor náhodných čísel zlyhal.', { cause: e });
  }
  if (!(b instanceof Uint8Array) || b.length !== count) throw new SG1Error('randomGeneratorFailed', 'Zdroj náhody vrátil zlú dĺžku.');
  return b;
}

/** Náhodné bity pre LSB matching (MSB-first z prúdu bajtov, po 4096 B) – RandomBits v KDF.swift. */
class RandomBits {
  constructor(random) { this.random = random; this.buf = new Uint8Array(0); this.bit = 0; }
  next() {
    if (this.bit === this.buf.length * 8) {
      this.buf = randomBytes(this.random, RANDOM_BITS_CHUNK);
      this.bit = 0;
    }
    const b = (this.buf[this.bit >>> 3] >>> (7 - (this.bit & 7))) & 1;
    this.bit++;
    return b === 1;
  }
}

// ---------------------------------------------------------------- čítanie a zápis bitov

const ENSURE = 64; // zásoba PRNG pred každým bajtom (8 krokov; zamietnutie v uniform je ~n/2^64)

async function readBytes(count, pixels, slots, perm, prng) {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (prng.available() < ENSURE) await prng.ensure(ENSURE);
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | (pixels[slots.offset(perm.next(prng))] & 1);
    out[i] = b;
  }
  return out;
}

async function writeBytes(bytes, pixels, slots, perm, prng, bits) {
  for (let i = 0; i < bytes.length; i++) {
    if (prng.available() < ENSURE) await prng.ensure(ENSURE);
    const byte = bytes[i];
    for (let k = 7; k >= 0; k--) {
      const bit = (byte >>> k) & 1;
      const o = slots.offset(perm.next(prng));
      const v = pixels[o];
      if ((v & 1) === bit) continue;
      if (v === 0) pixels[o] = 1;
      else if (v === 255) pixels[o] = 254;
      else pixels[o] = bits.next() ? v + 1 : v - 1;
    }
  }
}

// ---------------------------------------------------------------- vloženie

/** SG1.embed: `name` už očistené (≤ 255 B UTF-8). random: soľ (16), nonce (12), potom bity LSB matching. */
async function embedCore({ rgba, width, height, data, name, password, kdf, random }) {
  checkPassword(password);
  checkImage(rgba, width, height);
  const fileData = toBytes(data);
  if (typeof name !== 'string' || !isWellFormed(name)) throw new SG1Error('param', 'Neplatné meno súboru');
  if (!kdf || !random || typeof random.bytes !== 'function') throw new SG1Error('param', 'Chýba kdf alebo random');
  if (allSlotPixelsGray(rgba)) {
    throw new SG1Error('unsupportedGrayOrPalette', 'Obrázok je šedý; vloženie by bolo zistiteľné bez hesla.');
  }
  const sl = new Slots(rgba);
  const nameBytes = enc.encode(name);
  if (nameBytes.length > MAX_NAME_BYTES) throw new SG1Error('param', 'Meno súboru je dlhšie ako 255 B');
  const cap = capacity(sl.count, nameBytes.length);
  if (fileData.length > cap) {
    throw new SG1Error('capacityExceeded', 'Súbor sa do obrázka nezmestí.', { capacity: Math.max(0, cap) });
  }

  const plaintext = new Uint8Array(PLAINTEXT_OVERHEAD + nameBytes.length + fileData.length);
  let master = null, keys = null, ok = false;
  try {
    plaintext[0] = VERSION;
    plaintext[1] = nameBytes.length >>> 8;
    plaintext[2] = nameBytes.length & 0xFF;
    plaintext.set(nameBytes, PLAINTEXT_OVERHEAD);
    plaintext.set(fileData, PLAINTEXT_OVERHEAD + nameBytes.length);
    const packageLength = NONCE_SIZE + plaintext.length + TAG_SIZE;

    const salt = randomBytes(random, SALT_SIZE).slice();
    master = await masterKey(password, salt, kdf);
    keys = await deriveKeys(master);

    const nonce = randomBytes(random, NONCE_SIZE).slice();
    let sealed;
    try {
      sealed = new Uint8Array(await subtle().encrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: aad(width, height), tagLength: 128 }, keys.encKey, plaintext));
    } catch (e) {
      throw new SG1Error('writeFailed', 'Šifrovanie zlyhalo.', { cause: e });
    }
    const pkg = concat(nonce, sealed);
    if (pkg.length !== packageLength) throw new SG1Error('writeFailed', 'Neočakávaná dĺžka balíka');

    const out = rgba.slice();
    const bits = new RandomBits(random);
    const perm = new Permutation(sl.count);
    perm.reserve(SALT_SLOTS + LENGTH_SLOTS + 8 * packageLength);
    const publicPRNG = await PRNG.create(await publicSeed(width, height));
    await writeBytes(salt, out, sl, perm, publicPRNG, bits);
    const secretPRNG = await PRNG.create(keys.permSeed);
    const masked = (packageLength ^ keys.lenMask) >>> 0;
    await writeBytes(be32(masked), out, sl, perm, secretPRNG, bits);
    await writeBytes(pkg, out, sl, perm, secretPRNG, bits);
    ok = true;
    return { rgba: out, keys, salt };
  } finally {
    wipe(plaintext);
    wipe(master);
    if (!ok) wipeKeys(keys);
  }
}

// ---------------------------------------------------------------- výber

/** SG1.readSalt: soľ z verejnej časti permutácie (+ stav permutácie na pokračovanie); null = málo slotov. */
async function readSaltState(rgba, width, height, sl = new Slots(rgba)) {
  if (sl.count < SALT_SLOTS + LENGTH_SLOTS) return null;
  const perm = new Permutation(sl.count);
  const prng = await PRNG.create(await publicSeed(width, height));
  const salt = await readBytes(SALT_SIZE, rgba, sl, perm, prng);
  return { salt, perm, slots: sl };
}

/** Nedostatok pamäte (krok Org SG2b-1): RangeError alebo QuotaExceededError. */
const isOutOfMemory = (e) => e instanceof RangeError || (!!e && e.name === 'QuotaExceededError');

/** V `catch`: nedostatok pamäte prejde ďalej vždy ako RangeError (stránka z neho urobí hlášku o pamäti). */
function passOutOfMemory(e) {
  if (e instanceof RangeError) throw e;
  if (isOutOfMemory(e)) throw new RangeError(e.message);
}

const nothingFound = () => new SG1Error('nothingFound', 'V obrázku sa nenašiel obsah pre toto heslo.');

/** SG1.extract(image:keys:perm:slots): každé zlyhanie = nothingFound. */
async function extractAfterSalt(rgba, width, height, keys, perm0, sl) {
  const perm = perm0.clone();
  const prng = await PRNG.create(keys.permSeed);
  const lenBytes = await readBytes(4, rgba, sl, perm, prng);
  const length = (((lenBytes[0] << 24) | (lenBytes[1] << 16) | (lenBytes[2] << 8) | lenBytes[3]) ^ keys.lenMask) >>> 0;
  const maxLength = Math.trunc((sl.count - SALT_SLOTS - LENGTH_SLOTS) / 8);
  if (!(length >= NONCE_SIZE + PLAINTEXT_OVERHEAD + TAG_SIZE && length <= maxLength)) throw nothingFound();
  perm.reserve(SALT_SLOTS + LENGTH_SLOTS + 8 * length);
  const pkg = await readBytes(length, rgba, sl, perm, prng);
  let plaintext;
  try {
    plaintext = new Uint8Array(await subtle().decrypt(
      { name: 'AES-GCM', iv: pkg.subarray(0, NONCE_SIZE), additionalData: aad(width, height), tagLength: 128 },
      keys.encKey, pkg.subarray(NONCE_SIZE)));
  } catch (e) {
    passOutOfMemory(e);
    throw nothingFound();
  }
  try {
    if (plaintext.length < PLAINTEXT_OVERHEAD || plaintext[0] !== VERSION) throw nothingFound();
    const nameLength = (plaintext[1] << 8) | plaintext[2];
    if (PLAINTEXT_OVERHEAD + nameLength > plaintext.length) throw nothingFound();
    let rawName;
    try {
      rawName = new TextDecoder('utf-8', { fatal: true }).decode(plaintext.subarray(PLAINTEXT_OVERHEAD, PLAINTEXT_OVERHEAD + nameLength));
    } catch (e) {
      passOutOfMemory(e);
      throw nothingFound();
    }
    return { name: sanitizeFileName(rawName), data: plaintext.slice(PLAINTEXT_OVERHEAD + nameLength) };
  } finally {
    wipe(plaintext);
  }
}

async function extractCore({ rgba, width, height, password, kdf }) {
  checkPassword(password);
  checkImage(rgba, width, height);
  if (!kdf) throw new SG1Error('param', 'Chýba kdf');
  const read = await readSaltState(rgba, width, height);
  if (!read) throw nothingFound();
  let master = null, keys = null;
  try {
    master = await masterKey(password, read.salt, kdf);
    keys = await deriveKeys(master);
    return await extractAfterSalt(rgba, width, height, keys, read.perm, read.slots);
  } finally {
    wipe(master);
    wipeKeys(keys);
  }
}

/** Výber s už odvodenými kľúčmi (overenie výstupu po vložení bez druhého Argon2id). Každé zlyhanie = nothingFound. */
export async function extractWithKeys({ rgba, width, height, keys }) {
  checkImage(rgba, width, height);
  if (!keys || !keys.encKey || !(keys.permSeed instanceof Uint8Array)) throw new SG1Error('param', 'Chýbajú kľúče');
  const read = await readSaltState(rgba, width, height);
  if (!read) throw nothingFound();
  return extractAfterSalt(rgba, width, height, keys, read.perm, read.slots);
}

/** Verejná soľ z pixelov (overenie výstupu po vložení; krok Org 03, 09d m1/m2). Soľ leží vo verejnej časti permutácie,
 *  preto netreba kľúče ani permSeed. Vráti nový buffer 16 B alebo null (málo slotov). */
export async function readSalt(opts) {
  if (!opts || typeof opts !== 'object') throw new SG1Error('param', 'Chýbajú parametre');
  const { rgba, width, height } = opts;
  checkImage(rgba, width, height);
  const read = await readSaltState(rgba, width, height);
  return read ? read.salt : null;
}

// ---------------------------------------------------------------- meno súboru (FileName.swift)

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function graphemes(s) {
  if (!segmenter) throw new SG1Error('param', 'Intl.Segmenter nie je dostupný');
  return Array.from(segmenter.segment(s), (x) => x.segment);
}

// Kategórie, ktoré FileName.sanitize vynecháva: control, format, line/paragraph separator, surrogate, unassigned, private use.
const DROP = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Cn}\p{Co}]$/u;
const WHITE = /^\p{White_Space}/u;   // Character.isWhitespace = vlastnosť prvého skalára

const trimChar = (g) => g === '.' || WHITE.test(g);
const utf8Length = (s) => enc.encode(s).length;

const SEPARATORS = /[/\\:]/;
const firstGrapheme = (s) => segmenter.segment(s)[Symbol.iterator]().next().value.segment;

/** Očistenie mena súboru presne ako FileName.sanitize (NFC, posledná zložka, bez riadiacich znakov, ≤ 255 B).
 *  Oddeľovače a úvodné bodky sa hľadajú po kódových bodoch (krok Org SG2b): „/“ s pripojeným znakom (U+200D, U+0301) je pre
 *  Intl.Segmenter jeden iný znak, ale súborový systém v ňom lomku vidí; rovnako „.“ s pripojeným znakom na začiatku mena. */
export function sanitizeFileName(name) {
  if (typeof name !== 'string') throw new SG1Error('param', 'Meno musí byť reťazec');
  if (!segmenter) throw new SG1Error('param', 'Intl.Segmenter nie je dostupný');
  const last = name.normalize('NFC').split(SEPARATORS).filter((p) => p.length).pop() || '';
  let kept = '';
  for (const cp of last) if (!DROP.test(cp)) kept += cp;
  while (kept.length) {
    if (kept[0] === '.') { kept = kept.slice(1); continue; }
    const g = firstGrapheme(kept);
    if (!WHITE.test(g)) break;
    kept = kept.slice(g.length);
  }
  const arr = graphemes(kept);
  while (arr.length && trimChar(arr[arr.length - 1])) arr.pop();
  let bytes = utf8Length(arr.join(''));
  while (bytes > MAX_NAME_BYTES) bytes -= utf8Length(arr.pop());
  while (arr.length && trimChar(arr[arr.length - 1])) arr.pop();
  const result = arr.join('');
  // Posledná poistka nad hotovým menom, nezávislá od krokov vyššie.
  return result === '' || result === '.' || result === '..' || SEPARATORS.test(result) ? FALLBACK_NAME : result;
}

// ---------------------------------------------------------------- profily KDF (krok Org M2, špecifikácia 1a)

/** Mená profilov v poradí pokusov na desktope sa určujú v aplikácii (app-worker.js), nie tu. */
export const PROFILE_NAMES = Object.freeze(['full', 'mobile']);
/** Profil mobil: Argon2id 262144 KiB (256 MiB), t = 1, p = 4 (rozhodnutie vlastníka 2026-12-16 13:24; vektory
 *  tests/expected-mobil.json). Profil plný = SteganosaurusKDF.PRODUCTION (src/kdf.js, bez zmeny). */
const MOBILE_KDF = Object.freeze({ m: 262144, t: 1, p: 4 });

/** PROFILES = { full: KDF.PRODUCTION, mobile: {m:262144, t:1, p:4} } – zmrazené, bez prototypu (jediné miesto).
 *  KDF sa načítava ako klasický skript (globalThis), preto sa objekt skladá pri volaní. */
function profiles() {
  const KDF = globalThis.SteganosaurusKDF;
  if (!KDF) throw new SG1Error('keyDerivationFailed', 'Argon2id (SteganosaurusKDF) nie je načítaný');
  return Object.freeze(Object.assign(Object.create(null), { full: KDF.PRODUCTION, mobile: MOBILE_KDF }));
}

/** Parametre pomenovaného profilu. Iba reťazec, ktorý je vlastným kľúčom PROFILES (Object.hasOwn: 'toString',
 *  '__proto__' ani objekt neprejdú); inak param. */
export function profileParams(name) {
  const all = profiles();
  if (typeof name !== 'string' || !Object.hasOwn(all, name)) throw new SG1Error('param', 'Neznámy profil KDF');
  return all[name];
}

/** Profil z volieb verejného API: chýbajúci kľúč = 'full' (dnešné správanie); prítomný musí byť platný reťazec. */
function profileOf(opts) {
  return profileParams(Object.hasOwn(opts, 'profile') ? opts.profile : 'full');
}

// ---------------------------------------------------------------- verejné API (pomenované profily)

/** Verejné API prijíma iba vymenované voľby (fail closed, 09d m3): kdf, random ani neznámy kľúč neprejdú. */
function onlyOptions(opts, allowed) {
  if (!opts || typeof opts !== 'object') throw new SG1Error('param', 'Chýbajú parametre');
  for (const k of Object.keys(opts)) {
    if (!allowed.includes(k)) throw new SG1Error('param', 'Verejné API neprijíma voľbu ' + JSON.stringify(k) + ' (iba pomenovaný profil a systémová náhoda)');
  }
  if ('kdf' in opts || 'random' in opts) {
    throw new SG1Error('param', 'Verejné API nepríjma kdf ani random (iba pomenovaný profil a systémová náhoda)');
  }
}
const EMBED_OPTIONS = Object.freeze(['rgba', 'width', 'height', 'data', 'name', 'password', 'profile']);
const EXTRACT_OPTIONS = Object.freeze(['rgba', 'width', 'height', 'password', 'profile']);

/** Vloží `data` s menom `name` (očistí sa). Vráti nový RGBA buffer, kľúče a soľ na overenie; vstup nemení. */
export async function embed(opts) {
  onlyOptions(opts, EMBED_OPTIONS);
  const kdf = profileOf(opts);
  const { rgba, width, height, data, name, password } = opts;
  if (typeof name !== 'string') throw new SG1Error('param', 'Meno musí byť reťazec');
  return embedCore({ rgba, width, height, data, name: sanitizeFileName(name), password, kdf, random: systemRandom });
}

/** Overí heslo a vyberie súbor. Zlé heslo, iný profil, prázdny aj poškodený obrázok = nothingFound. */
export async function extract(opts) {
  onlyOptions(opts, EXTRACT_OPTIONS);
  const kdf = profileOf(opts);
  const { rgba, width, height, password } = opts;
  return extractCore({ rgba, width, height, password, kdf });
}

/** Vnútorné funkcie pre sg2.js a steg.js (jedno miesto pre obe verzie formátu). Nie je to rozhranie pre aplikáciu. */
export const shared = Object.freeze({
  subtle, sha256, concat, be32, wipe, checkImage, checkPassword, isWellFormed, toBytes, onlyOptions, profileOf, Slots,
  allSlotPixelsGray, randomBytes, masterKey, nothingFound, readSaltState, deriveKeys, extractAfterSalt,
  isOutOfMemory, passOutOfMemory,
});

/** Iba pre testy (ako @testable v Swifte): rýchle parametre Argon2id, deterministická náhoda, medzivýsledky. */
export const _test = Object.freeze({
  embed: embedCore,
  extract: extractCore,
  deriveKeyBytes,
  publicSeed,
  allSlotPixelsGray,
  pow64ModN, u64ModN, accept,
  /** Poradie bajtov RGBA (offsety) v takom poradí, v akom ich SG1 číta: soľ 128, dĺžka 32, balík 8·L. */
  async slotOffsets({ rgba, width, height, permSeed, total }) {
    const sl = new Slots(rgba);
    const perm = new Permutation(sl.count);
    perm.reserve(total);
    const pub = await PRNG.create(await publicSeed(width, height));
    const sec = await PRNG.create(permSeed);
    const out = [];
    for (let i = 0; i < total; i++) {
      const prng = i < SALT_SLOTS ? pub : sec;
      if (prng.available() < ENSURE) await prng.ensure(ENSURE);
      out.push(sl.offset(perm.next(prng)));
    }
    return out;
  },
});
