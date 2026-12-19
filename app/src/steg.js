/* Steganosaurus web – celý tok ako verejné API SteganosaurusCore.swift (krok 09d). ES modul: prehliadač aj Node.
 * Zdroj pravdy: ../SteganosaurusCore/Sources/SteganosaurusCore/SteganosaurusCore.swift. Pri rozpore platí jadro.
 * Nad src/image.js (PNG/BMP bez canvasu) a src/sg1.js (SG1 nad RGBA8). Argon2id = globalThis.SteganosaurusKDF
 * (src/kdf.js; init volá aplikácia).
 *
 * Verejné rozhranie (Argon2id iba s pomenovaným profilom 'full' | 'mobile' zo sg1.js, náhoda vždy crypto.getRandomValues):
 *   await inspect(bytes, nameLength = 0)
 *        → {width, height, slotCount, wasReduced, capacity, capacityFor(nameLength)}  (ako ImageInfo)
 *        nameLength = celé číslo ≥ 0 (dĺžka mena v B UTF-8); iné (text, záporné, NaN, necelé) = StegError param.
 *        Odmietnutia ako Swift inspect: jpegNotSupported, unsupportedImageFormat, unreadableImage, imageTooLarge,
 *        unsupportedGrayOrPalette, unsupportedLowBitDepth.
 *   sanitizedFileName(name)          → meno, ako sa uloží a vráti pri výbere
 *   await embed({data, name, image, password, profile?}) → {png: Uint8Array, name}  (image = bajty PNG/BMP)
 *        profile: 'full' (predvolený, 2 GiB) | 'mobile' (256 MiB), krok Org M2; iná hodnota = SG1Error param.
 *        Iná voľba (aj testovací háčik, kdf, random) = StegError param (fail closed).
 *        Povinné overenie (fail closed): výstupné bajty PNG sa znova dekódujú, pixely = vložené, soľ = vložená
 *        a výber s odvodenými kľúčmi (bez druhého Argon2id) vráti presne meno a dáta. Inak verificationFailed
 *        a žiadny výstup.
 *   await extract(bytes, password, options?) → {name, data}; options = {profile} (chýba = 'full'), iná voľba = param;
 *        zlé heslo, iný profil, nič, poškodený obsah = nothingFound. Skúšanie viacerých profilov robí aplikácia.
 * Chyby: každá má .code = názov prípadu SteganosaurusError.swift (ImageError z image.js, SG1Error zo sg1.js,
 *   StegError: verificationFailed, param). Texty pre používateľa prekladá UI (09e).
 * Iba pre testy: _test.embed / _test.extract (kdf, random, tamperPNG – ako interné API jadra); neznámy háčik = param.
 * Produkčná cesta nepoužíva SG1._test (soľ pri overení cez verejné SG1.readSalt).
 */

import * as SG1 from './sg1.js';
import { loadImage, encodePNG, requireEmbeddable } from './image.js';

export { SG1Error } from './sg1.js';
export { ImageError } from './image.js';

export class StegError extends Error {
  constructor(code, message, extra) {
    super(message || code);
    this.name = 'StegError';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

/** Iba vymenované voľby (09d m3, fail closed): neznámy kľúč alebo háčik = chyba, nie ticho ignorovaný. */
function onlyOptions(opts, allowed) {
  if (!opts || typeof opts !== 'object') throw new StegError('param', 'Chýbajú parametre');
  for (const k of Object.keys(opts)) {
    if (!allowed.includes(k)) throw new StegError('param', 'Neznáma voľba ' + JSON.stringify(k));
  }
}
const EMBED_OPTIONS = Object.freeze(['data', 'name', 'image', 'password', 'profile']);
const EXTRACT_OPTIONS = Object.freeze(['profile']);
const TEST_EMBED_OPTIONS = Object.freeze(['data', 'name', 'image', 'password', 'kdf', 'random', 'tamperPNG', 'tamperSG1Input', 'tamperEmbedded']);
const TEST_EXTRACT_OPTIONS = Object.freeze(['bytes', 'password', 'kdf']);
const utf8Length = (s) => new TextEncoder().encode(s).length;

function toBytes(bytes, what) {
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes instanceof Uint8Array) return bytes;
  throw new StegError('param', `${what}: očakávaný Uint8Array`);
}

const sameBytes = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Dĺžka mena v B: iba celé číslo ≥ 0 (09d m4: žiadne `| 0` – text, záporné či NaN sú chyba, nie ticho 0). */
function checkNameLength(nameLength) {
  if (!Number.isSafeInteger(nameLength) || nameLength < 0) throw new StegError('param', 'nameLength: očakávané celé číslo ≥ 0');
  return nameLength;
}
const capacityFor = (slotCount, nameLength) => Math.max(0, SG1.capacity(slotCount, checkNameLength(nameLength)));

/** Ako SteganosaurusCore.inspect: načíta obrázok raz, odmietne nevhodný na vkladanie. */
export async function inspect(bytes, nameLength = 0) {
  checkNameLength(nameLength);
  const img = await loadImage(toBytes(bytes, 'bytes'));
  requireEmbeddable(img);
  const slotCount = SG1.slots(img.rgba);
  return Object.freeze({
    width: img.width,
    height: img.height,
    slotCount,
    wasReduced: img.flags.wasReduced,
    capacity: capacityFor(slotCount, nameLength),
    capacityFor: (n) => capacityFor(slotCount, n),
  });
}

/** Ako SteganosaurusCore.sanitizedFileName. */
export function sanitizedFileName(name) {
  return SG1.sanitizeFileName(name);
}

/** Soľ prečítaná z pixelov (verejná časť permutácie) cez verejné SG1.readSalt – bez kľúčov a bez kópie permSeed
 *  (09d m1, m2). null = málo slotov. */
function readSalt(rgba, width, height) {
  return SG1.readSalt({ rgba, width, height });
}

/**
 * Povinné overenie výstupu (SteganosaurusCore.embed, blok `SafeOutput.write … verify`): true iba ak sa `png`
 * dekóduje na presne vložené pixely, soľ sa zhoduje a výber s kľúčmi vráti presne meno a dáta.
 */
async function verifyOutput(png, embedded, width, height, cleanName, data) {
  const reloaded = await loadImage(png);
  if (reloaded.width !== width || reloaded.height !== height || !sameBytes(reloaded.rgba, embedded.rgba)) return false;
  const salt = await readSalt(reloaded.rgba, width, height);
  if (!salt || !sameBytes(salt, embedded.salt)) return false;
  const back = await SG1.extractWithKeys({ rgba: reloaded.rgba, width, height, keys: embedded.keys });
  return back.name === cleanName && sameBytes(back.data, data);
}

/** Spoločné jadro embed (verejné aj testovacie). sg1Embed = SG1.embed alebo SG1._test.embed s parametrami. */
async function embedFlow({ data, name, image, password }, sg1Embed, tamperPNG, tamperEmbedded) {
  // Poradie kontrol ako Swift: heslo, potom obrázok, potom SG1 (šedý, kapacita).
  if (typeof password !== 'string') throw new SG1.SG1Error('param', 'Heslo musí byť reťazec');
  if (password.length === 0) throw new SG1.SG1Error('emptyPassword', 'Zadajte heslo.');
  if (typeof name !== 'string') throw new StegError('param', 'Meno musí byť reťazec');
  const file = toBytes(data, 'data');
  const img = await loadImage(toBytes(image, 'image'));
  requireEmbeddable(img);
  const cleanName = SG1.sanitizeFileName(name);
  if (utf8Length(cleanName) > SG1.constants.MAX_NAME_BYTES) throw new StegError('param', 'Meno súboru je dlhšie ako 255 B');

  const embedded = await sg1Embed({ rgba: img.rgba, width: img.width, height: img.height, data: file, name: cleanName, password });
  try {
    if (tamperEmbedded) tamperEmbedded(embedded);
    let png = await encodePNG(embedded.rgba, img.width, img.height);
    if (tamperPNG) png = await tamperPNG(png);
    let ok = false;
    try {
      ok = await verifyOutput(png, embedded, img.width, img.height, cleanName, file);
    } catch (_) {
      ok = false;   // každé zlyhanie overenia (nečitateľné PNG, nothingFound, …) = verificationFailed
    }
    if (!ok) throw new StegError('verificationFailed', 'Overenie výstupného obrázka zlyhalo; nič sa neuložilo.');
    return { png, name: cleanName };
  } finally {
    SG1.wipeKeys(embedded.keys);
  }
}

/** Ako SteganosaurusCore.embed: vloží `data` s menom `name` (očistí sa) do obrázka `image` → bajty nového PNG. */
export async function embed(opts) {
  onlyOptions(opts, EMBED_OPTIONS);
  if ('kdf' in opts || 'random' in opts || 'tamperPNG' in opts) {
    throw new StegError('param', 'Verejné API neprijíma kdf, random ani tamperPNG');
  }
  const { data, name, image, password } = opts;
  // Profil sa overí ešte pred čítaním obrázka (SG1.profileParams: iba 'full' | 'mobile'); do SG1 ide iba ak bol zadaný.
  const prof = Object.hasOwn(opts, 'profile') ? { profile: opts.profile } : {};
  if (Object.hasOwn(prof, 'profile')) SG1.profileParams(prof.profile);
  return embedFlow({ data, name, image, password }, (o) => SG1.embed({ ...o, ...prof }), null, null);
}

/** Ako SteganosaurusCore.extract: overí heslo a vyberie súbor (jeden profil; chýba = 'full'). */
export async function extract(bytes, password, options) {
  const prof = {};
  if (options !== undefined) {
    if (Array.isArray(options)) throw new StegError('param', 'Voľby musia byť objekt');
    onlyOptions(options, EXTRACT_OPTIONS);
    if (Object.hasOwn(options, 'profile')) { SG1.profileParams(options.profile); prof.profile = options.profile; }
  }
  const img = await loadImage(toBytes(bytes, 'bytes'));
  return SG1.extract({ rgba: img.rgba, width: img.width, height: img.height, password, ...prof });
}

/**
 * Iba pre testy (ako interné API jadra): rýchle parametre Argon2id, deterministická náhoda a podvrhy na overenie
 * zápornej vetvy overenia: tamperPNG(png) → iné bajty PNG; tamperSG1Input(o) → iný vstup SG1 (simulovaná chyba
 * vkladania: iné meno/dáta, než sa overujú); tamperEmbedded(embedded) → zmena výsledku SG1 (napr. soľ).
 */
export const _test = Object.freeze({
  async embed(opts) {
    onlyOptions(opts, TEST_EMBED_OPTIONS);
    const { data, name, image, password, kdf, random, tamperPNG, tamperSG1Input, tamperEmbedded } = opts;
    return embedFlow({ data, name, image, password },
      (o) => SG1._test.embed({ ...(tamperSG1Input ? tamperSG1Input(o) : o), kdf, random }),
      tamperPNG || null, tamperEmbedded || null);
  },
  async extract(opts) {
    onlyOptions(opts, TEST_EXTRACT_OPTIONS);
    const { bytes, password, kdf } = opts;
    const img = await loadImage(toBytes(bytes, 'bytes'));
    return SG1._test.extract({ rgba: img.rgba, width: img.width, height: img.height, password, kdf });
  },
  readSalt,
});
