/* Steganosaurus web – čítanie PNG/BMP a zápis PNG bez canvasu (krok 09c). ES modul: prehliadač aj Node.
 * Zdroj pravdy: ../SteganosaurusCore/Sources/SteganosaurusCore/RasterImage.swift (ImageIO). Pri rozpore platí jadro;
 * správanie ImageIO v nejasných prípadoch zistilo orákulum (review/09c-oracle.swift → tests/swift-images.json).
 *
 * Canvas sa nepoužíva: robí správu farieb, gamu a premultiplikovanú alfu, čím zmení najnižšie bity. Hodnoty pixelov
 * sa čítajú a zapisujú surovo; gAMA, iCCP, sRGB, cHRM sa neaplikujú.
 *
 * Verejné rozhranie:
 *   await loadImage(bytes)            → {width, height, rgba (RGBA8, nepremultiplikované), flags}
 *        flags = {wasReduced (16 → 8 bitov), grayOrPalette (hlavička), lowBitDepth (< 8 bitov podľa hlavičky)}
 *   allSlotPixelsGray(rgba)           → všetky pixely s alfou 255 majú R = G = B (a aspoň jeden taký je)
 *   requireEmbeddable(image)          → vyhodí unsupportedGrayOrPalette / unsupportedLowBitDepth (iba pri vkladaní;
 *                                       výber číta všetko, čo loadImage načíta – ako Mac)
 *   await encodePNG(rgba, width, height) → bajty PNG (RGB8, ak sú všetky pixely nepriehľadné, inak RGBA8)
 *   fitSize(width, height, max)       → {width, height} zmenšené do štvorca max × max so zachovaným pomerom strán
 *                                       (nikdy nezväčšuje; krok Org P1 „Pre X“)
 *   downscaleRGBA(rgba, w, h, tw, th) → RGBA8 tw × th priemerovaním plôch (area-average), premultiplikovane, celé čísla
 *                                       (deterministické; bez canvasu; krok Org P1)
 * Chyby: ImageError s .code = názov prípadu SteganosaurusError.swift: jpegNotSupported, unsupportedImageFormat,
 *   unreadableImage, imageTooLarge, unsupportedGrayOrPalette, unsupportedLowBitDepth, writeFailed; navyše param
 *   (chybné volanie). Texty pre používateľa prekladá UI (09e).
 * Inflate/deflate: DecompressionStream / CompressionStream ('deflate' = zlib).
 */

export const MAX_PIXELS = 100_000_000;   // RasterImage.maxPixels

export class ImageError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ImageError';
    this.code = code;
  }
}

const unreadable = (why) => new ImageError('unreadableImage', why);

/** V `catch`: nedostatok pamäte (RangeError, QuotaExceededError) prejde ďalej ako RangeError (krok Org SG2b-1). */
function passOutOfMemory(e) {
  if (e instanceof RangeError) throw e;
  if (e && e.name === 'QuotaExceededError') throw new RangeError(e.message);
}

// ------------------------------------------------------------------ CRC-32 (PNG)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes, start, end) {
  let c = 0xFFFFFFFF;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

const rd32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le16 = (b, i) => b[i] | (b[i + 1] << 8);
const le32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const le32s = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);

// ------------------------------------------------------------------ rozpoznanie formátu

const PNG_SIG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
const startsWith = (b, sig, at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

/** Iné obrazové formáty, ktoré ImageIO pozná (Mac: unsupportedImageFormat); zvyšok = unreadableImage. */
const OTHER_FORMATS = [
  [ascii('GIF87a')], [ascii('GIF89a')],
  [[0x49, 0x49, 0x2A, 0x00]], [[0x4D, 0x4D, 0x00, 0x2A]], [[0x49, 0x49, 0x2B, 0x00]], [[0x4D, 0x4D, 0x00, 0x2B]], // TIFF
  [ascii('ftyp'), 4],                                         // HEIC, AVIF, … (ISO BMFF)
  [[0x00, 0x00, 0x00, 0x0C, 0x6A, 0x50, 0x20, 0x20]],         // JPEG 2000 (JP2)
  [[0xFF, 0x4F, 0xFF, 0x51]],                                 // JPEG 2000 kódový prúd
  [ascii('WEBP'), 8],                                         // RIFF….WEBP
  [ascii('8BPS')], [ascii('icns')], [[0x76, 0x2F, 0x31, 0x01]], // PSD, ICNS, OpenEXR
  [ascii('%PDF')], [ascii('DDS ')], [[0xAB, 0x4B, 0x54, 0x58]], [ascii('#?RADIANCE')], [ascii('#?RGBE')],
  [[0x00, 0x00, 0x01, 0x00]], [[0x00, 0x00, 0x02, 0x00]],     // ICO, CUR
];

/** 'png' | 'bmp' | 'jpeg' | 'other' | null (nerozpoznané). Rozhoduje obsah, nie prípona. */
export function detectFormat(b) {
  if (startsWith(b, PNG_SIG)) return 'png';
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4D) return 'bmp';
  if (startsWith(b, [0xFF, 0xD8, 0xFF])) return 'jpeg';
  if (OTHER_FORMATS.some(([sig, at = 0]) => startsWith(b, sig, at))) return 'other';
  return null;
}

/** Načíta PNG alebo BMP do RGBA8. */
export async function loadImage(bytes) {
  if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
  if (!(bytes instanceof Uint8Array)) throw new ImageError('param', 'bytes: očakávaný Uint8Array');
  switch (detectFormat(bytes)) {
    case 'png': return loadPNG(bytes);
    case 'bmp': return loadBMP(bytes);
    case 'jpeg': throw new ImageError('jpegNotSupported');
    case 'other': throw new ImageError('unsupportedImageFormat');
    default: throw unreadable('neznámy formát');
  }
}

/** Kontrola rozmerov (po overení, že dáta existujú) – limit 100 MP ako RasterImage.decode. */
function checkSize(w, h) {
  if (!(w > 0 && h > 0)) throw unreadable('nulové rozmery');
  if (w > MAX_PIXELS || h > MAX_PIXELS || w * h > MAX_PIXELS) throw new ImageError('imageTooLarge');
}

// ------------------------------------------------------------------ PNG

const PNG_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
/** Najväčší pomer zlib deflate je ~1032 : 1; s rezervou. Menej dát = nemôžu byť úplné (bez alokácie). */
const MAX_INFLATE_RATIO = 1100;

/** Rozmery prechodov (Adam7 alebo jeden prechod) a dĺžka surových (filtrovaných) dát. */
function pngPasses(w, h, interlace, bitsPerPixel) {
  const list = interlace ? ADAM7 : [[0, 0, 1, 1]];
  const passes = [];
  let total = 0;
  for (const [x0, y0, dx, dy] of list) {
    const pw = x0 >= w ? 0 : Math.ceil((w - x0) / dx);
    const ph = y0 >= h ? 0 : Math.ceil((h - y0) / dy);
    if (pw === 0 || ph === 0) continue;
    const rowBytes = Math.ceil((pw * bitsPerPixel) / 8);
    passes.push({ x0, y0, dx, dy, pw, ph, rowBytes, offset: total });
    total += ph * (rowBytes + 1);
  }
  return { passes, total };
}

async function loadPNG(b) {
  // 1. Štruktúra blokov (CRC každého bloku, IHDR prvý, IDAT súvislé, IEND).
  let p = 8;
  let ihdr = null, plte = null, trns = null, sbit = null;
  const idat = [];
  let idatState = 0;   // 0 = pred IDAT, 1 = v IDAT, 2 = za IDAT
  let ended = false;
  while (!ended) {
    if (p + 12 > b.length) throw unreadable('chýba IEND');
    const len = rd32(b, p);
    if (len > 0x7FFFFFFF || len > b.length - p - 12) throw unreadable('dĺžka bloku');
    const t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (!/^[A-Za-z]{4}$/.test(t)) throw unreadable('typ bloku');
    const d = p + 8;
    if (crc32(b, p + 4, d + len) !== rd32(b, d + len)) throw unreadable(`CRC ${t}`);
    if (ihdr === null && t !== 'IHDR') throw unreadable('IHDR nie je prvý');
    if (idatState === 1 && t !== 'IDAT') idatState = 2;
    switch (t) {
      case 'IHDR': {
        if (ihdr !== null || len !== 13) throw unreadable('IHDR');
        ihdr = { w: rd32(b, d), h: rd32(b, d + 4), bd: b[d + 8], ct: b[d + 9], cm: b[d + 10], fm: b[d + 11], im: b[d + 12] };
        const { w, h, bd, ct, cm, fm, im } = ihdr;
        if (w === 0 || h === 0 || w > 0x7FFFFFFF || h > 0x7FFFFFFF) throw unreadable('rozmery IHDR');
        if (!PNG_DEPTHS[ct] || !PNG_DEPTHS[ct].includes(bd) || cm !== 0 || fm !== 0 || im > 1) throw unreadable('IHDR');
        break;
      }
      case 'PLTE':
        if (plte !== null || idatState !== 0 || trns !== null || len === 0 || len % 3 !== 0) throw unreadable('PLTE');
        if (ihdr.ct === 0 || ihdr.ct === 4) throw unreadable('PLTE v šedom obrázku');
        if (ihdr.ct === 3 && len / 3 > (1 << ihdr.bd)) throw unreadable('PLTE dlhší ako hĺbka');
        plte = b.subarray(d, d + len);
        break;
      case 'tRNS':
        if (trns !== null || idatState !== 0) throw unreadable('tRNS');
        if (ihdr.ct === 3) { if (plte === null || len > plte.length / 3) throw unreadable('tRNS palety'); }
        else if (ihdr.ct === 0) { if (len !== 2) throw unreadable('tRNS'); }
        else if (ihdr.ct === 2) { if (len !== 6) throw unreadable('tRNS'); }
        else throw unreadable('tRNS pri alfe');
        trns = b.subarray(d, d + len);
        break;
      case 'sBIT':
        if (idatState === 0 && sbit === null) sbit = b.subarray(d, d + len);   // ako RasterImage.pngSignificantBits
        break;
      case 'IDAT':
        if (idatState === 2) throw unreadable('IDAT nie sú súvislé');
        if (ihdr.ct === 3 && plte === null) throw unreadable('chýba PLTE');
        idatState = 1;
        idat.push(b.subarray(d, d + len));
        break;
      case 'IEND':
        if (len !== 0 || idatState === 0) throw unreadable('IEND');
        ended = true;   // bajty za IEND sa ignorujú (ako libpng/ImageIO)
        break;
      default:
        if (t.charCodeAt(0) < 0x61) throw unreadable(`neznámy kritický blok ${t}`);   // veľké písmeno = kritický
    }
    p = d + len + 4;
  }

  const { w, h, bd, ct, im } = ihdr;
  const channels = PNG_CHANNELS[ct];
  const { passes, total } = pngPasses(w, h, im, channels * bd);
  let compressed = 0;
  for (const c of idat) compressed += c.length;
  // 2. Hodnovernosť pred alokáciou: obrovské rozmery bez dát → nečitateľný (ako ImageIO), potom limit 100 MP.
  if (compressed * MAX_INFLATE_RATIO + 4096 < total) throw unreadable('málo dát pre rozmery');
  checkSize(w, h);

  // 3. Inflate presne `total` bajtov (viac aj menej = chyba).
  const raw = await inflateExact(idat, total);

  // 4. Odfiltrovanie a prevod na RGBA8.
  const rgba = new Uint8Array(w * h * 4);
  const bpp = Math.max(1, (channels * bd) >> 3);
  const maxV = (1 << bd) - 1;
  const palette = plte ? buildPalette(plte, trns) : null;
  let key = null;
  if (trns && (ct === 0 || ct === 2)) key = Array.from({ length: trns.length / 2 }, (_, i) => (trns[2 * i] << 8) | trns[2 * i + 1]);
  const scale8 = bd < 8 ? 255 / maxV : 1;   // 1 → ×255, 2 → ×85, 4 → ×17 (celé čísla)
  const sample = new Array(channels).fill(0);
  const conv = bd === 16 ? (v) => Math.floor((v * 255 + 32767) / 65535) : bd === 8 ? (v) => v : (v) => v * scale8;

  for (const ps of passes) {
    let prev = -1;
    for (let j = 0; j < ps.ph; j++) {
      const rowStart = ps.offset + j * (ps.rowBytes + 1);
      unfilter(raw, rowStart, prev, ps.rowBytes, bpp);
      prev = rowStart + 1;
      const row = rowStart + 1;
      const y = ps.y0 + j * ps.dy;
      for (let i = 0; i < ps.pw; i++) {
        const x = ps.x0 + i * ps.dx;
        // Vzorky pixelu (surové hodnoty v hĺbke bd).
        if (bd === 8) for (let c = 0; c < channels; c++) sample[c] = raw[row + i * channels + c];
        else if (bd === 16) for (let c = 0; c < channels; c++) { const o = row + (i * channels + c) * 2; sample[c] = (raw[o] << 8) | raw[o + 1]; }
        else { const bit = i * bd; sample[0] = (raw[row + (bit >> 3)] >> (8 - bd - (bit & 7))) & maxV; }
        const o = (y * w + x) * 4;
        if (ct === 3) {
          const idx = sample[0];
          if (idx >= palette.count) throw unreadable('index mimo palety');
          rgba[o] = palette.rgba[idx * 4]; rgba[o + 1] = palette.rgba[idx * 4 + 1];
          rgba[o + 2] = palette.rgba[idx * 4 + 2]; rgba[o + 3] = palette.rgba[idx * 4 + 3];
          continue;
        }
        let a = 255;
        if (key && sample[0] === key[0] && (ct === 0 || (sample[1] === key[1] && sample[2] === key[2]))) a = 0;
        if (ct === 0 || ct === 4) {
          const v = conv(sample[0]);
          rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v;
          if (ct === 4) a = conv(sample[1]);
        } else {
          rgba[o] = conv(sample[0]); rgba[o + 1] = conv(sample[1]); rgba[o + 2] = conv(sample[2]);
          if (ct === 6) a = conv(sample[3]);
        }
        rgba[o + 3] = a;
      }
    }
  }
  raw.fill(0);

  // 5. Príznaky ako RasterImage.load: hlavička (typ farby, sBIT) + hĺbka < 8 (ImageIO Depth).
  const colorCount = ct === 0 || ct === 4 ? 1 : 3;
  let low = bd < 8;
  if (sbit) low = low || sbit.length < colorCount || Array.from(sbit.subarray(0, colorCount)).some((v) => v < 8);
  return {
    width: w, height: h, rgba,
    flags: { wasReduced: bd === 16, grayOrPalette: ct === 0 || ct === 3 || ct === 4, lowBitDepth: low },
  };
}

function buildPalette(plte, trns) {
  const count = plte.length / 3;
  const rgba = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    rgba[i * 4] = plte[i * 3]; rgba[i * 4 + 1] = plte[i * 3 + 1]; rgba[i * 4 + 2] = plte[i * 3 + 2];
    rgba[i * 4 + 3] = trns && i < trns.length ? trns[i] : 255;
  }
  return { count, rgba };
}

/** Odfiltrovanie riadku na mieste: raw[start] = typ filtra, dáta od start+1; prev = začiatok predošlého riadku (-1). */
function unfilter(raw, start, prev, n, bpp) {
  const f = raw[start];
  const s = start + 1;
  switch (f) {
    case 0: return;
    case 1: for (let i = bpp; i < n; i++) raw[s + i] = (raw[s + i] + raw[s + i - bpp]) & 255; return;
    case 2: if (prev >= 0) for (let i = 0; i < n; i++) raw[s + i] = (raw[s + i] + raw[prev + i]) & 255; return;
    case 3:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? raw[s + i - bpp] : 0, up = prev >= 0 ? raw[prev + i] : 0;
        raw[s + i] = (raw[s + i] + ((a + up) >> 1)) & 255;
      }
      return;
    case 4:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? raw[s + i - bpp] : 0;
        const up = prev >= 0 ? raw[prev + i] : 0;
        const c = prev >= 0 && i >= bpp ? raw[prev + i - bpp] : 0;
        const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
        raw[s + i] = (raw[s + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
      }
      return;
    default: throw unreadable('typ filtra');
  }
}

/** Rozbalí zlib prúd z častí `parts` do bufferu presne `size` bajtov; inak unreadableImage. */
async function inflateExact(parts, size) {
  let out;
  try { out = new Uint8Array(size); } catch { throw new ImageError('imageTooLarge', 'nedostatok pamäte'); }
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  let n = 0;
  let overflow = false;
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (n + value.length > size) { overflow = true; await reader.cancel(); return; }
      out.set(value, n);
      n += value.length;
    }
  })();
  const writing = (async () => {
    for (const part of parts) {
      if (overflow) break;
      if (part.length) await writer.write(part);
    }
    if (!overflow) await writer.close();
  })();
  try {
    await Promise.all([reading, writing]);
  } catch (e) {
    if (!overflow) { out.fill(0); passOutOfMemory(e); throw unreadable('poškodený zlib prúd'); }
  }
  if (overflow || n !== size) {
    out.fill(0);
    throw unreadable(overflow ? 'viac dát ako rozmery' : 'neúplné dáta');
  }
  return out;
}

// ------------------------------------------------------------------ BMP

/** Bity masky: posun, šírka; súvislá nenulová maska, inak null. */
function maskInfo(m) {
  if (m === 0) return null;
  let shift = 0;
  while (((m >>> shift) & 1) === 0) shift++;
  let bits = 0;
  while (shift + bits < 32 && ((m >>> (shift + bits)) & 1) === 1) bits++;
  if (shift + bits < 32 && (m >>> (shift + bits)) !== 0) return null;   // nesúvislá
  return { shift, bits, max: bits >= 32 ? 0xFFFFFFFF : (2 ** bits) - 1 };
}

/**
 * Hodnota masky → 8 bitov ako ImageIO (orákulum 09c): 16 bpp – zaokrúhlene v·255/max (565: 4 → 33);
 * 32 bpp – posun na 8 bitov (5 bitov: v << 3, 10 bitov: v >> 2).
 */
function maskScale(info, bpp) {
  const { bits, max } = info;
  if (bits === 8) return (v) => v;
  if (bits > 8) return (v) => Math.floor(v / 2 ** (bits - 8));
  if (bpp === 32) return (v) => v << (8 - bits);
  return (v) => Math.floor((v * 510 + max) / (2 * max));
}

function loadBMP(b) {
  if (b.length < 18) throw unreadable('krátka hlavička');
  const off = le32(b, 10);
  const dib = le32(b, 14);
  if (![12, 40, 52, 56, 108, 124].includes(dib) || b.length < 14 + dib) throw unreadable('hlavička DIB');
  let w, h, planes, bits, compression = 0, clrUsed = 0, topDown = false;
  if (dib === 12) {
    w = le16(b, 18); h = le16(b, 20); planes = le16(b, 22); bits = le16(b, 24);
    if (![1, 4, 8, 24].includes(bits)) throw unreadable('bity na pixel');
  } else {
    w = le32s(b, 18); h = le32s(b, 22); planes = le16(b, 26); bits = le16(b, 28);
    compression = le32(b, 30); clrUsed = le32(b, 46);
    if (h < 0) { topDown = true; h = -h; }
    if (![1, 4, 8, 16, 24, 32].includes(bits)) throw unreadable('bity na pixel');
  }
  if (planes !== 1 || w <= 0 || h <= 0) throw unreadable('rozmery alebo roviny');

  // Masky (BI_BITFIELDS): za BITMAPINFOHEADER (40) alebo v hlavičke V2+; alfa iba v hlavičke V3+ (56).
  let masks = null, alphaMask = 0, afterHeader = 14 + dib;
  if (dib >= 56) alphaMask = le32(b, 66);
  const ok = (compression === 0)
    || (compression === 1 && bits === 8 && !topDown) || (compression === 2 && bits === 4 && !topDown)
    || (compression === 3 && (bits === 16 || bits === 32));
  if (!ok) throw unreadable('kompresia');   // BI_JPEG, BI_PNG, BI_ALPHABITFIELDS (ImageIO: nečitateľné) a iné
  if (compression === 3) {
    if (dib === 40) {
      if (b.length < 66) throw unreadable('chýbajú masky');
      afterHeader = 66;
    }
    masks = [le32(b, 54), le32(b, 58), le32(b, 62)];
  }

  // Paleta (1, 4, 8 bitov).
  let palette = null;
  if (bits <= 8) {
    const entry = dib === 12 ? 3 : 4;
    const max = 1 << bits;
    const count = dib === 12 || clrUsed === 0 ? max : clrUsed;
    if (count > max) throw unreadable('paleta');
    if (afterHeader + count * entry > b.length) throw unreadable('paleta za koncom');
    palette = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const q = afterHeader + i * entry;
      palette[i * 4] = b[q + 2]; palette[i * 4 + 1] = b[q + 1]; palette[i * 4 + 2] = b[q]; palette[i * 4 + 3] = 255;
    }
  }

  // Príznaky z hlavičky ako RasterImage.headerFlags.
  let low = bits === 16;
  if (masks && masks.some((m) => popcount(m) < 8)) low = true;
  const flags = { wasReduced: false, grayOrPalette: bits <= 8, lowBitDepth: low };

  if (off < afterHeader || off > b.length) throw unreadable('posun dát');
  if (compression === 1 || compression === 2) {
    // RLE: dáta nemajú pevnú dĺžku; hodnovernosť = aspoň 1 bajt na 128 pixelov, inak by sa alokovalo bez dát.
    if ((b.length - off) * 128 < w * h) throw unreadable('málo dát RLE');
    checkSize(w, h);
    return { width: w, height: h, rgba: decodeRLE(b, off, w, h, bits, palette), flags };
  }
  const stride = Math.floor((w * bits + 31) / 32) * 4;
  if (off + stride * h > b.length) throw unreadable('skrátené dáta');
  checkSize(w, h);

  const rgba = new Uint8Array(w * h * 4);
  let conv = null;
  if (bits === 16 || bits === 32) {
    let rgbMasks = masks;
    if (!rgbMasks) rgbMasks = bits === 16 ? [0x7C00, 0x3E0, 0x1F] : [0xFF0000, 0xFF00, 0xFF];
    const infos = rgbMasks.map(maskInfo);
    if (infos.some((i) => i === null)) throw unreadable('maska');
    if ((rgbMasks[0] & rgbMasks[1]) || (rgbMasks[0] & rgbMasks[2]) || (rgbMasks[1] & rgbMasks[2])) throw unreadable('masky sa prekrývajú');
    // 16 bpp BI_RGB: ImageIO posunie 5 bitov doľava (v << 3), nie zaokrúhlenie ako pri maskách.
    const scales = bits === 16 && !masks ? infos.map(() => (v) => v << 3) : infos.map((i) => maskScale(i, bits));
    // Alfa: iba 32 bpp a hlavička V3+ s nenulovou maskou alfy (orákulum: 40 B / V4 s nulovou maskou / 16 bpp → 255).
    const aInfo = bits === 32 && alphaMask ? maskInfo(alphaMask) : null;
    if (bits === 32 && alphaMask && !aInfo) throw unreadable('maska alfy');
    const aScale = aInfo ? maskScale(aInfo, 32) : null;
    conv = { infos, scales, aInfo, aScale };
  }
  for (let k = 0; k < h; k++) {
    const y = topDown ? k : h - 1 - k;
    const row = off + k * stride;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (bits <= 8) {
        const bit = x * bits;
        const idx = (b[row + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
        if (idx * 4 >= palette.length) throw unreadable('index mimo palety');
        rgba[o] = palette[idx * 4]; rgba[o + 1] = palette[idx * 4 + 1]; rgba[o + 2] = palette[idx * 4 + 2]; rgba[o + 3] = 255;
      } else if (bits === 24) {
        const q = row + x * 3;
        rgba[o] = b[q + 2]; rgba[o + 1] = b[q + 1]; rgba[o + 2] = b[q]; rgba[o + 3] = 255;
      } else {
        const v = bits === 16 ? le16(b, row + x * 2) : le32(b, row + x * 4);
        const { infos, scales, aInfo, aScale } = conv;
        for (let c = 0; c < 3; c++) rgba[o + c] = scales[c](Math.floor(v / 2 ** infos[c].shift) % (2 ** infos[c].bits));
        rgba[o + 3] = aInfo ? aScale(Math.floor(v / 2 ** aInfo.shift) % (2 ** aInfo.bits)) : 255;
      }
    }
  }
  return { width: w, height: h, rgba, flags };
}

function popcount(m) {
  let n = 0;
  for (let v = m >>> 0; v; v >>>= 1) n += v & 1;
  return n;
}

/** RLE8 / RLE4 (zdola nahor). Nezadané pixely (delta, koniec riadku/obrázka) = index 0 palety (ako ImageIO). */
function decodeRLE(b, off, w, h, bits, palette) {
  const idx = new Uint8Array(w * h);   // poradie súboru: riadok 0 = spodný
  let x = 0, y = 0, p = off;
  const put = (v) => {
    if (x >= w || y >= h) throw unreadable('RLE mimo obrázka');
    idx[y * w + x] = v; x++;
  };
  for (;;) {
    if (p + 2 > b.length) throw unreadable('RLE bez konca');
    const n = b[p], v = b[p + 1];
    p += 2;
    if (n > 0) {
      for (let i = 0; i < n; i++) put(bits === 8 ? v : (i & 1 ? v & 15 : v >> 4));
    } else if (v === 0) { x = 0; y++; }
    else if (v === 1) break;
    else if (v === 2) {
      if (p + 2 > b.length) throw unreadable('RLE delta');
      // ImageIO posunie iba x; dy ignoruje (orákulum 09c: delta (0,2), (3,1), (1,1) ostáva v tom istom riadku).
      x += b[p]; p += 2;
      if (x > w) throw unreadable('RLE delta mimo obrázka');
    } else {
      const bytes = bits === 8 ? v : (v + 1) >> 1;
      if (p + bytes > b.length) throw unreadable('RLE skrátené');
      for (let i = 0; i < v; i++) put(bits === 8 ? b[p + i] : (i & 1 ? b[p + (i >> 1)] & 15 : b[p + (i >> 1)] >> 4));
      p += bytes + (bytes & 1);
    }
  }
  const rgba = new Uint8Array(w * h * 4);
  for (let fy = 0; fy < h; fy++) {
    const y2 = h - 1 - fy;
    for (let fx = 0; fx < w; fx++) {
      const i = idx[fy * w + fx];
      if (i * 4 >= palette.length) throw unreadable('index mimo palety');
      const o = (y2 * w + fx) * 4;
      rgba[o] = palette[i * 4]; rgba[o + 1] = palette[i * 4 + 1]; rgba[o + 2] = palette[i * 4 + 2]; rgba[o + 3] = 255;
    }
  }
  return rgba;
}

// ------------------------------------------------------------------ príznaky pre vkladanie

/** Ako RasterImage.allSlotPixelsGray. */
export function allSlotPixelsGray(rgba) {
  let any = false;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] === 255) {
      if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) return false;
      any = true;
    }
  }
  return any;
}

/** Ako RasterImage.requireEmbeddable: šedý/paleta (hlavička alebo pixely), potom < 8 bitov. */
export function requireEmbeddable(image) {
  const f = image.flags || {};
  if (f.grayOrPalette || allSlotPixelsGray(image.rgba)) throw new ImageError('unsupportedGrayOrPalette');
  if (f.lowBitDepth) throw new ImageError('unsupportedLowBitDepth');
}

// ------------------------------------------------------------------ zápis PNG

function chunkBytes(type, data) {
  const out = new Uint8Array(12 + data.length);
  const len = data.length;
  out[0] = len >>> 24; out[1] = (len >>> 16) & 255; out[2] = (len >>> 8) & 255; out[3] = len & 255;
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const c = crc32(out, 4, 8 + len);
  out[8 + len] = c >>> 24; out[9 + len] = (c >>> 16) & 255; out[10 + len] = (c >>> 8) & 255; out[11 + len] = c & 255;
  return out;
}

/** Riadok s filtrom s najmenším súčtom |bajt| (heuristika libpng); prev = predošlý riadok alebo null. */
function filterRowBest(row, prev, bpp, scratch) {
  const n = row.length;
  let best = 0, bestSum = Infinity;
  for (let f = 0; f < 5; f++) {
    const out = scratch[f];
    out[0] = f;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, up = prev ? prev[i] : 0, c = prev && i >= bpp ? prev[i - bpp] : 0;
      let pred;
      switch (f) {
        case 0: pred = 0; break;
        case 1: pred = a; break;
        case 2: pred = up; break;
        case 3: pred = (a + up) >> 1; break;
        default: {
          const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
        }
      }
      const v = (row[i] - pred) & 255;
      out[i + 1] = v;
      sum += v < 128 ? v : 256 - v;
      if (sum >= bestSum) break;
    }
    if (sum < bestSum) { bestSum = sum; best = f; }
  }
  // Víťaz prebehol celý (prerušené sú iba horšie filtre), jeho buffer je úplný.
  return scratch[best];
}

/**
 * PNG z RGBA8 (nepremultiplikované): RGB8, ak sú všetky pixely nepriehľadné, inak RGBA8 – ako RasterImage.pngData.
 * Bez gAMA/iCCP/sRGB/cHRM: hodnoty pixelov sa zapisujú surovo a nijaký blok farebného priestoru ich nemá prepočítať.
 */
export async function encodePNG(rgba, width, height) {
  if (!(rgba instanceof Uint8Array)) throw new ImageError('param', 'rgba: očakávaný Uint8Array');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
      || width > MAX_PIXELS || height > MAX_PIXELS || width * height > MAX_PIXELS
      || rgba.length !== width * height * 4) {
    throw new ImageError('param', 'rozmery');
  }
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  const comps = opaque ? 3 : 4;
  const rowBytes = width * comps;

  const ihdr = new Uint8Array(13);
  ihdr[0] = width >>> 24; ihdr[1] = (width >>> 16) & 255; ihdr[2] = (width >>> 8) & 255; ihdr[3] = width & 255;
  ihdr[4] = height >>> 24; ihdr[5] = (height >>> 16) & 255; ihdr[6] = (height >>> 8) & 255; ihdr[7] = height & 255;
  ihdr[8] = 8; ihdr[9] = opaque ? 2 : 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  let compressed;
  try {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    const outParts = [];
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        outParts.push(value);
      }
    })();
    const writing = (async () => {
      const scratch = Array.from({ length: 5 }, () => new Uint8Array(rowBytes + 1));
      let row = new Uint8Array(rowBytes), prev = null, spare = new Uint8Array(rowBytes);
      const batchRows = Math.max(1, Math.floor((1 << 20) / (rowBytes + 1)));
      let batch = new Uint8Array(Math.min(batchRows, height) * (rowBytes + 1)), used = 0;
      for (let y = 0; y < height; y++) {
        const src = y * width * 4;
        if (opaque) {
          for (let x = 0, s = src, d = 0; x < width; x++, s += 4, d += 3) { row[d] = rgba[s]; row[d + 1] = rgba[s + 1]; row[d + 2] = rgba[s + 2]; }
        } else {
          row.set(rgba.subarray(src, src + rowBytes));
        }
        batch.set(filterRowBest(row, prev, comps, scratch), used);
        used += rowBytes + 1;
        const t = prev || spare; prev = row; row = t;
        if (used === batch.length || y === height - 1) {
          await writer.write(batch.subarray(0, used));
          batch = new Uint8Array(Math.min(batchRows, height - y - 1) * (rowBytes + 1) || 1);
          used = 0;
        }
      }
      await writer.close();
    })();
    await Promise.all([reading, writing]);
    let n = 0;
    for (const part of outParts) n += part.length;
    compressed = new Uint8Array(n);
    n = 0;
    for (const part of outParts) { compressed.set(part, n); n += part.length; }
  } catch (e) {
    if (e instanceof ImageError) throw e;
    passOutOfMemory(e);
    throw new ImageError('writeFailed', String(e && e.message));
  }

  const IDAT_MAX = 1 << 20;
  const parts = [new Uint8Array(PNG_SIG), chunkBytes('IHDR', ihdr)];
  for (let i = 0; i < compressed.length; i += IDAT_MAX) parts.push(chunkBytes('IDAT', compressed.subarray(i, i + IDAT_MAX)));
  parts.push(chunkBytes('IEND', new Uint8Array(0)));
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  total = 0;
  for (const part of parts) { out.set(part, total); total += part.length; }
  return out;
}

/* ---------------------------------------------------------------- zmenšenie „Pre X“ (krok Org P1) */
/**
 * Rozmery zmenšené tak, aby sa zmestili do štvorca max × max so zachovaným pomerom strán; nikdy nezväčšuje.
 * Dlhšia strana = max, kratšia = zaokrúhlenie (polovica nahor) v celých číslach, najmenej 1.
 * 4032 × 3024 → 900 × 675, 1000 × 400 → 900 × 360, 400 × 2000 → 180 × 900, 899 × 1200 → 674 × 900.
 */
export function fitSize(width, height, max) {
  for (const v of [width, height, max]) if (!Number.isSafeInteger(v) || v <= 0) throw new ImageError('param', 'rozmery');
  if (width <= max && height <= max) return { width, height };
  if (width >= height) return { width: max, height: Math.max(1, Math.floor((2 * height * max + width) / (2 * width))) };
  return { width: Math.max(1, Math.floor((2 * width * max + height) / (2 * height))), height: max };
}

/** Váhy priemerovania plôch pre jednu os: cieľ i pokrýva [i·src, (i+1)·src) v jednotkách, kde zdrojový bod = dst
 *  jednotiek. Celočíselné váhy, súčet pre každý cieľ = src. */
function areaWeights(src, dst) {
  const start = new Int32Array(dst + 1), idx = [], wt = [];
  for (let i = 0; i < dst; i++) {
    start[i] = idx.length;
    const lo = i * src, hi = (i + 1) * src;
    for (let j = Math.floor(lo / dst); j * dst < hi; j++) {
      const w = Math.min((j + 1) * dst, hi) - Math.max(j * dst, lo);
      if (w > 0) { idx.push(j); wt.push(w); }
    }
  }
  start[dst] = idx.length;
  return { start, idx: Int32Array.from(idx), wt: Int32Array.from(wt) };
}

/**
 * Zmenšenie RGBA8 (nepremultiplikované) na tw × th priemerovaním plôch. Farby sa sčítajú premultiplikované alfou
 * (priehľadné body neprispejú tmavou farbou – bez tmavých okrajov). Všetky súčty sú presné celé čísla (< 2^53),
 * výsledok sa zaokrúhli raz na konci: rovnaký vstup = rovnaké bajty v každom prehliadači. Iba zmenšenie (tw ≤ w, th ≤ h).
 * Pamäť: dva riadky cieľa + jeden riadok medzisúčtu (zdroj sa číta po riadkoch).
 */
export function downscaleRGBA(rgba, w, h, tw, th) {
  if (!(rgba instanceof Uint8Array)) throw new ImageError('param', 'rgba: očakávaný Uint8Array');
  for (const v of [w, h, tw, th]) if (!Number.isSafeInteger(v) || v <= 0) throw new ImageError('param', 'rozmery');
  if (w * h > MAX_PIXELS || rgba.length !== w * h * 4 || tw > w || th > h) throw new ImageError('param', 'rozmery');
  const out = new Uint8Array(tw * th * 4);
  const X = areaWeights(w, tw), Y = areaWeights(h, th);
  const total = w * h;                                  // súčet váh jedného cieľového bodu
  const row = new Float64Array(tw * 4);                 // vodorovný medzisúčet zdrojového riadka: [Σa·wx, Σr·a·wx, Σg·a·wx, Σb·a·wx]
  let acc = new Float64Array(tw * 4), next = new Float64Array(tw * 4);
  let ty = 0, edge = h;                                 // cieľový riadok ty pokrýva zvisle [ty·h, (ty+1)·h)
  const emit = (y, a) => {
    for (let x = 0, o = y * tw * 4; x < tw; x++, o += 4) {
      const sa = a[x * 4];
      if (sa > 0) {
        out[o] = Math.min(255, Math.round(a[x * 4 + 1] / sa));
        out[o + 1] = Math.min(255, Math.round(a[x * 4 + 2] / sa));
        out[o + 2] = Math.min(255, Math.round(a[x * 4 + 3] / sa));
        out[o + 3] = Math.min(255, Math.round(sa / total));
      }                                                  // úplne priehľadný bod = 0, 0, 0, 0
    }
  };
  for (let y = 0; y < h; y++) {
    row.fill(0);
    const base = y * w * 4;
    for (let x = 0; x < tw; x++) {
      let sa = 0, sr = 0, sg = 0, sb = 0;
      for (let k = X.start[x]; k < X.start[x + 1]; k++) {
        const s = base + X.idx[k] * 4, a = rgba[s + 3] * X.wt[k];
        sa += a; sr += rgba[s] * a; sg += rgba[s + 1] * a; sb += rgba[s + 2] * a;
      }
      row[x * 4] = sa; row[x * 4 + 1] = sr; row[x * 4 + 2] = sg; row[x * 4 + 3] = sb;
    }
    // Zdrojový riadok y pokrýva zvisle [y·th, (y+1)·th): časť do cieľového riadka ty, zvyšok do ty + 1.
    const lo = y * th, hi = (y + 1) * th;
    const inCur = Math.min(hi, edge) - lo;
    for (let i = 0; i < row.length; i++) acc[i] += row[i] * inCur;
    if (hi >= edge) {
      const rest = hi - edge;
      if (rest > 0) for (let i = 0; i < row.length; i++) next[i] = row[i] * rest;
      emit(ty, acc);
      const t = acc; acc = next; next = t; next.fill(0);
      ty++; edge += h;
    }
  }
  return out;
}

