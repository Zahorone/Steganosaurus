/* Steganosaurus web – celý tok ako verejné API SteganosaurusCore.swift (krok 09d, formát SG2 od kroku Org SG2b).
 * ES modul: prehliadač aj Node. Zdroj pravdy: ../SteganosaurusCore/Sources/SteganosaurusCore/SteganosaurusCore.swift.
 * Nad src/image.js (PNG/BMP bez canvasu), src/sg2.js (zápis a čítanie) a src/sg1.js (iba čítanie starých obrázkov).
 * Argon2id = globalThis.SteganosaurusKDF (src/kdf.js); init KDF a sg2 volá aplikácia.
 *
 * Verejné rozhranie (Argon2id iba s pomenovaným profilom 'full' | 'mobile' zo sg1.js, náhoda vždy crypto.getRandomValues):
 *   await inspect(bytes, nameLength = 0)
 *        → {width, height, pointCount, fewPixels, verySmooth, wasReduced, capacity, capacityFor(nameLength)} (ako ImageInfo)
 *        pointCount = body s alfou 255; fewPixels a verySmooth = upozornenia podľa pravidiel jadra (nič neblokujú).
 *        nameLength = celé číslo ≥ 0 (dĺžka mena v B UTF-8); iné (text, záporné, NaN, necelé) = StegError param.
 *        Odmietnutia ako Swift inspect: jpegNotSupported, unsupportedImageFormat, unreadableImage, imageTooLarge,
 *        unsupportedGrayOrPalette, unsupportedLowBitDepth.
 *   capacity(pointCount, nameLength) → najväčší súbor v B, najmenej 0
 *   sanitizedFileName(name)          → meno, ako sa uloží a vráti pri výbere
 *   await embed({data, name, image, password, profile?, onProgress?}) → {png: Uint8Array, name}  (image = bajty PNG/BMP)
 *        Zapisuje vždy SG2. profile: 'full' (predvolený, 2 GiB) | 'mobile' (256 MiB); iná hodnota = SG1Error param.
 *        onProgress({phase: 'writing' | 'verifying', share: 0…1}) po odvodení kľúča; vrátený Promise sa dočká.
 *        Iná voľba (aj testovací háčik, kdf, random) = StegError param (fail closed).
 *        Povinné overenie (fail closed): výstupné bajty PNG sa znova dekódujú, pixely = vložené, hlavička = vložená
 *        a výber s odvodenými kľúčmi (bez druhého Argon2id) vráti presne meno a dáta. Inak verificationFailed
 *        a žiadny výstup.
 *   attemptsFor(profiles)            → [{format, profile}] v poradí pokusov: SG2 so všetkými profilmi, potom SG1
 *   await extract(bytes, password, {profiles?, onAttempt?}) → {name, data, format, profile}; profiles chýba = ['full'].
 *        onAttempt({attempt, total, format, profile}) pred každým pokusom.
 *        Zlé heslo, iný profil, nič, poškodený obsah = nothingFound (nerozlíšiteľné, až po všetkých pokusoch).
 *        Nedostatok pamäte (RangeError, QuotaExceededError) v jednom pokuse ostatné nezastaví; ak sa nič nenájde,
 *        vyhodí sa RangeError (hláška o pamäti). embed pri nedostatku pamäte vyhodí RangeError a nič nevydá.
 *        newerVersion = heslo je správne, obsah zapísala novšia verzia. Málo pamäte pri 'full' ostatné pokusy nezastaví;
 *        ak sa nič nenájde, vyhodí sa keyDerivationOutOfMemory. Iná chyba skončí hneď.
 * Chyby: každá má .code = názov prípadu SteganosaurusError.swift (ImageError z image.js, SG1Error zo sg1.js a sg2.js,
 *   StegError: verificationFailed, param). Texty pre používateľa prekladá UI (09e).
 * Iba pre testy: _test.embed / _test.extract (kdf, random, tamperPNG – ako interné API jadra); neznámy háčik = param.
 * Produkčná cesta nepoužíva SG1._test ani SG2._test a SG1 nikdy nezapisuje.
 */

import * as SG1 from './sg1.js';
import * as SG2 from './sg2.js';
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
const EMBED_OPTIONS = Object.freeze(['data', 'name', 'image', 'password', 'profile', 'onProgress']);
const EXTRACT_OPTIONS = Object.freeze(['profiles', 'onAttempt']);
const TEST_EMBED_OPTIONS = Object.freeze(['data', 'name', 'image', 'password', 'kdf', 'random', 'onProgress', 'tamperPNG', 'tamperInput', 'tamperEmbedded']);
const TEST_EXTRACT_OPTIONS = Object.freeze(['bytes', 'password', 'kdf', 'onAttempt']);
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
/** Kapacita SG2 pre obrázok s `pointCount` bodmi s alfou 255. */
export function capacity(pointCount, nameLength) {
  return Math.max(0, SG2.capacity(pointCount, checkNameLength(nameLength)));
}

/** Prah jadra (SG2Smoothness.swift): pod ním sa ukáže upozornenie na malý obrázok. */
const FEW_PIXELS = 10000;

/** Upozornenie nesmie zabrániť vloženiu: keď sa hladkosť nedá spočítať (málo pamäte), neukáže sa. */
async function verySmooth(img) {
  try { return await SG2.isVerySmooth(img); } catch (e) { if (SG1.shared.isOutOfMemory(e)) return false; throw e; }
}

/** Ako SteganosaurusCore.inspect: načíta obrázok raz, odmietne nevhodný na vkladanie. */
export async function inspect(bytes, nameLength = 0) {
  checkNameLength(nameLength);
  const img = await loadImage(toBytes(bytes, 'bytes'));
  requireEmbeddable(img);
  const pointCount = SG1.slots(img.rgba) / 3;
  return Object.freeze({
    width: img.width,
    height: img.height,
    pointCount,
    fewPixels: pointCount < FEW_PIXELS,
    verySmooth: await verySmooth(img),
    wasReduced: img.flags.wasReduced,
    capacity: capacity(pointCount, nameLength),
    capacityFor: (n) => capacity(pointCount, n),
  });
}

/** Ako SteganosaurusCore.sanitizedFileName. */
export function sanitizedFileName(name) {
  return SG1.sanitizeFileName(name);
}

/**
 * Povinné overenie výstupu (SteganosaurusCore.embed, blok `SafeOutput.write … verify`): true iba ak sa `png`
 * dekóduje na presne vložené pixely, hlavička (soľ a dĺžka) sa zhoduje a výber s kľúčmi vráti presne meno a dáta.
 */
async function verifyOutput(png, embedded, width, height, cleanName, data, report) {
  await report(0);
  const { rgba, ...image } = await loadImage(png);
  if (image.width !== width || image.height !== height || !sameBytes(rgba, embedded.rgba)) return false;
  embedded.rgba = null;   // zhodné pixely už netreba držať dvakrát
  await report(0.5);
  const header = await SG2.readHeader({ rgba, width, height });
  if (!header || !sameBytes(header.salt, embedded.salt) || header.masked !== embedded.masked) return false;
  const back = await SG2.open({ rgba, width, height, header, keys: embedded.keys, onProgress: (f) => report(0.5 + f / 2) });
  // Porovnáva sa uložené meno (rawName). back.name sa nedá: druhé čistenie môže meno zložiť (NFC) inak.
  return back.rawName === cleanName && sameBytes(back.data, data);
}

/** Podiel zápisu do bodov; zvyšok je zápis PNG. */
const WRITE_SHARE = 0.8;

/** Nedostatok pamäte z ktoréhokoľvek kroku (aj QuotaExceededError) = RangeError. */
const asOutOfMemory = (promise) => promise.catch((e) => { SG1.shared.passOutOfMemory(e); throw e; });

/** Spoločné jadro embed (verejné aj testovacie). sg2Embed = SG2.embed alebo SG2._test.embed s parametrami. */
async function embedFlow({ data, name, image, password, onProgress }, sg2Embed, tamperPNG, tamperEmbedded) {
  // Poradie kontrol ako Swift: heslo, potom obrázok, potom formát (šedý, kapacita).
  if (typeof password !== 'string') throw new SG1.SG1Error('param', 'Heslo musí byť reťazec');
  if (password.length === 0) throw new SG1.SG1Error('emptyPassword', 'Zadajte heslo.');
  if (typeof name !== 'string') throw new StegError('param', 'Meno musí byť reťazec');
  const file = toBytes(data, 'data');
  const img = await loadImage(toBytes(image, 'image'));
  requireEmbeddable(img);
  const cleanName = SG1.sanitizeFileName(name);
  if (utf8Length(cleanName) > SG1.constants.MAX_NAME_BYTES) throw new StegError('param', 'Meno súboru je dlhšie ako 255 B');

  const report = (phase) => (share) => (onProgress ? onProgress({ phase, share }) : undefined);
  const writing = report('writing');
  const { width, height, rgba } = img;
  img.rgba = null;
  const embedded = await sg2Embed({ rgba, width, height, data: file, name: cleanName, password,
    onProgress: (f) => writing(WRITE_SHARE * f) });
  try {
    if (tamperEmbedded) tamperEmbedded(embedded);
    let png = await encodePNG(embedded.rgba, width, height);
    if (tamperPNG) png = await tamperPNG(png);
    await writing(1);
    let ok = false;
    try {
      ok = await verifyOutput(png, embedded, width, height, cleanName, file, report('verifying'));
    } catch (e) {
      // Málo pamäte má vlastnú hlášku; výstup sa aj tak nevydá. imageTooLarge pri čítaní vlastného PNG = tiež pamäť.
      SG1.shared.passOutOfMemory(e);
      if (e && e.code === 'imageTooLarge') throw new RangeError(e.message);
      ok = false;   // každé iné zlyhanie overenia (nečitateľné PNG, nothingFound, …) = verificationFailed
    }
    if (!ok) throw new StegError('verificationFailed', 'Overenie výstupného obrázka zlyhalo; nič sa neuložilo.');
    return { png, name: cleanName };
  } finally {
    SG2.wipeKeys(embedded.keys);
  }
}

/** Ako SteganosaurusCore.embed: vloží `data` s menom `name` (očistí sa) do obrázka `image` → bajty nového PNG. */
export async function embed(opts) {
  onlyOptions(opts, EMBED_OPTIONS);
  if ('kdf' in opts || 'random' in opts || 'tamperPNG' in opts) {
    throw new StegError('param', 'Verejné API neprijíma kdf, random ani tamperPNG');
  }
  const { data, name, image, password, onProgress } = opts;
  // Profil sa overí ešte pred čítaním obrázka (SG1.profileParams: iba 'full' | 'mobile'); do SG2 ide iba ak bol zadaný.
  const prof = Object.hasOwn(opts, 'profile') ? { profile: opts.profile } : {};
  if (Object.hasOwn(prof, 'profile')) SG1.profileParams(prof.profile);
  // SG2.embed meno čistí sám, preto dostane pôvodné: do obrázka sa očistí iba raz, ako v jadre.
  return asOutOfMemory(embedFlow({ data, name, image, password, onProgress }, (o) => SG2.embed({ ...o, ...prof, name }), null, null));
}

/** Poradie pokusov: SG2 so všetkými profilmi (v danom poradí), potom SG1. */
export function attemptsFor(profiles) {
  if (!Array.isArray(profiles) || !profiles.length) throw new StegError('param', 'Chýbajú profily');
  return ['SG2', 'SG1'].flatMap((format) => profiles.map((profile) => ({ format, profile })));
}

/** Jeden pokus: soľ z hlavičky, odvodenie kľúča, výber. Verejná časť (`head`) sa číta raz pre formát. */
async function openAttempt(format, image, head, password, kdf) {
  if (!head) throw SG1.shared.nothingFound();
  let master = null, keys = null;
  const { wipe } = SG1.shared, sg2 = format === 'SG2', { rgba, width, height } = image;
  try {
    master = await SG1.shared.masterKey(password, head.salt, kdf);
    keys = await (sg2 ? SG2 : SG1.shared).deriveKeys(master);
    if (!sg2) return await SG1.shared.extractAfterSalt(rgba, width, height, keys, head.perm, head.slots);
    const { name, data } = await SG2.open({ rgba, width, height, header: head, keys });
    return { name, data };
  } finally {
    wipe(master);
    if (keys) (sg2 ? SG2 : SG1).wipeKeys(keys);
  }
}

async function extractFlow(bytes, password, attempts, onAttempt) {
  SG1.shared.checkPassword(password);
  const { rgba, width, height } = await loadImage(toBytes(bytes, 'bytes'));
  const image = { rgba, width, height }, slots = new SG1.shared.Slots(rgba);
  let format = null, head = null, kdfOutOfMemory = null, outOfMemory = null;
  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i];
    if (onAttempt) onAttempt({ attempt: i + 1, total: attempts.length, format: a.format, profile: a.profile });
    try {
      if (format !== a.format) {
        head = null;
        head = a.format === 'SG2' ? await SG2.readHeader({ ...image, slots }) : await SG1.shared.readSaltState(rgba, width, height, slots);
        format = a.format;
      }
      return { ...await openAttempt(a.format, image, head, password, a.kdf), format: a.format, profile: a.profile };
    } catch (e) {
      const code = e && e.code;
      if (code === 'keyDerivationOutOfMemory' && a.profile === 'full') kdfOutOfMemory = e;
      else if (SG1.shared.isOutOfMemory(e)) outOfMemory = e instanceof RangeError ? e : new RangeError(e.message);
      else if (code !== 'nothingFound') throw e;
    }
  }
  throw kdfOutOfMemory || outOfMemory || SG1.shared.nothingFound();
}

/** Ako SteganosaurusCore.extract: overí heslo a vyberie súbor; skúša SG2 aj SG1 so zadanými profilmi. */
export async function extract(bytes, password, options = {}) {
  if (Array.isArray(options)) throw new StegError('param', 'Voľby musia byť objekt');
  onlyOptions(options, EXTRACT_OPTIONS);
  const profiles = Object.hasOwn(options, 'profiles') ? options.profiles : ['full'];
  const attempts = attemptsFor(profiles).map((a) => ({ ...a, kdf: SG1.profileParams(a.profile) }));
  return asOutOfMemory(extractFlow(bytes, password, attempts, options.onAttempt));
}

/**
 * Iba pre testy (ako interné API jadra): rýchle parametre Argon2id, deterministická náhoda a podvrhy na overenie
 * zápornej vetvy overenia: tamperPNG(png) → iné bajty PNG; tamperInput(o) → iný vstup formátu (simulovaná chyba
 * vkladania: iné meno/dáta, než sa overujú); tamperEmbedded(embedded) → zmena výsledku (napr. soľ).
 */
export const _test = Object.freeze({
  async embed(opts) {
    onlyOptions(opts, TEST_EMBED_OPTIONS);
    const { data, name, image, password, kdf, random, onProgress, tamperPNG, tamperInput, tamperEmbedded } = opts;
    return asOutOfMemory(embedFlow({ data, name, image, password, onProgress },
      (o) => SG2._test.embed({ ...(tamperInput ? tamperInput(o) : o), kdf, random }),
      tamperPNG || null, tamperEmbedded || null));
  },
  async extract(opts) {
    onlyOptions(opts, TEST_EXTRACT_OPTIONS);
    const { bytes, password, kdf, onAttempt } = opts;
    return asOutOfMemory(extractFlow(bytes, password, attemptsFor(['test']).map((a) => ({ ...a, kdf })), onAttempt));
  },
});
