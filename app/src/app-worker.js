/* Steganosaurus web – operácie stránky (krok 09e). Klasický skript bez DOM: beží vo Web Workeri z blob:,
 * v hlavnom vlákne (záloha) aj v Node (vm). Používa iba verejné API modulov (globalThis.SGModules z loadera:
 * steg.inspect / embed / extract / capacity / sanitizedFileName, sg2.init, image.loadImage / requireEmbeddable / fitSize /
 * downscaleRGBA / encodePNG pre „Pre X“) a SteganosaurusKDF; nikdy testovacie háčiky.
 * Rozhranie: globalThis.SGAppOps.handle({cmd, ...}, onProgress?) → {result, transfer} alebo vyhodí {code, capacity?}.
 *   init {device}                – overí SHA-256 oboch vložených WASM (fail closed), inicializuje KDF a SG2; device = 'desktop' |
 *                                  'mobile' (krok Org M2) sa nastaví pri prvom init a ďalej sa nedá zmeniť (iná hodnota
 *                                  = param). Bez nastaveného zariadenia embed/extract odmietne (param).
 *   inspect {image}              – {width, height, pointCount, fewPixels, verySmooth, wasReduced} (odmietnutia ako Mac inspect)
 *   capacity {pointCount, name}  – {capacity, cleanName, nameBytes} (meno ako ho uloží jadro)
 *   fitX {image}                 – krok Org P1 „Pre X“: obrázok (rovnaké odmietnutia ako inspect) zmenšený do 900 × 900
 *                                  so zachovaným pomerom strán (image.fitSize, image.downscaleRGBA – priemerovanie plôch nad
 *                                  dekódovanými pixelmi, bez canvasu) → {png} a údaje ako inspect zmenšeného; png
 *                                  = bezstratové PNG zmenšeného obrázka, ktoré sa potom vkladá ako každý iný obrázok.
 *                                  Obrázok, ktorý sa už zmestí (≤ 900 × 900), = param (nič sa nezmenšuje ani nezväčšuje).
 *   embed {data, name, image, password, profile}  – {png, name, profile} (povinné overenie po vložení v steg.embed); zapisuje vždy SG2.
 *        onProgress({phase: 'writing' | 'verifying', percent}) po odvodení kľúča.
 *        profile: desktop 'full' | 'mobile', mobil iba 'mobile' (inak param – na mobile sa 2 GiB nespustí).
 *   extract {image, password, profiles}  – {name, data, profile}; profiles = presne desktop ['mobile', 'full'],
 *        mobil ['mobile'] (iné = param). Skúša sa SG2 so všetkými profilmi, potom SG1 (steg.extract): 4 pokusy, na mobile 2.
 *        onProgress({attempt, total, profile}) pred každým pokusom.
 * Heslo sa nikam neukladá ani nevypisuje; chyby nesú iba kód (a kapacitu).
 */
(function (global) {
  'use strict';

  const M = () => {
    if (!global.SGModules) throw { code: 'startFailed' };
    return global.SGModules;
  };

  function b64dec(s) {
    const bin = atob(s), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');

  /* Krok Org M2: profily KDF podľa zariadenia (spec 1a). Vloženie: povolené profily; výber: presné poradie pokusov. */
  const EMBED_PROFILES = Object.freeze({ desktop: Object.freeze(['full', 'mobile']), mobile: Object.freeze(['mobile']) });
  const EXTRACT_ORDER = Object.freeze({ desktop: Object.freeze(['mobile', 'full']), mobile: Object.freeze(['mobile']) });
  let device = null;
  /** Krok Org P1: X ponechá PNG bajt po bajte iba do 900 × 900 (rozhodnutie vlastníka 2026-12-19). */
  const FOR_X = 900;

  /** Zariadenie sa nastaví raz (prvý init s device); zmena za behu = param (stránka nemôže prepnúť mobil na 2 GiB). */
  function setDevice(d) {
    if (d !== 'desktop' && d !== 'mobile') throw { code: 'param' };
    if (device !== null && device !== d) throw { code: 'param' };
    device = d;
  }
  function needDevice() {
    if (device !== 'desktop' && device !== 'mobile') throw { code: 'param' };
    return device;
  }
  function embedProfile(p) {
    const allowed = EMBED_PROFILES[needDevice()];
    if (typeof p !== 'string' || !allowed.includes(p)) throw { code: 'param' };
    return p;
  }
  function extractProfiles(list) {
    const order = EXTRACT_ORDER[needDevice()];
    if (!Array.isArray(list) || list.length !== order.length || list.some((p, i) => p !== order[i])) throw { code: 'param' };
    return order;
  }

  /** Vložený WASM; iná SHA-256, než zapísal build = chyba štartu. */
  async function checkedWasm(base64, sha256) {
    const wasm = b64dec(base64);
    const sha = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', wasm)));
    if (sha !== sha256) throw { code: 'startFailed', detail: 'wasmSha256' };
    return wasm;
  }

  /** Údaje o obrázku pre stránku (bez funkcií, dajú sa poslať z Workera). */
  const imageInfo = ({ width, height, pointCount, fewPixels, verySmooth, wasReduced }) =>
    ({ width, height, pointCount, fewPixels, verySmooth, wasReduced });

  let initDone = null;
  function init() {
    if (!initDone) {
      initDone = (async () => {
        const P = global.SG_PAGE, KDF = global.SteganosaurusKDF;
        if (!P || !KDF) throw { code: 'startFailed' };
        const kdfWasm = await checkedWasm(P.wasmBase64, P.wasmSha256);
        const sg2Wasm = await checkedWasm(P.sg2WasmBase64, P.sg2WasmSha256);
        await KDF.init(kdfWasm);
        await M().sg2.init(sg2Wasm);
      })();
      initDone.catch(() => { initDone = null; });
    }
    return initDone;
  }

  /** Chyba → prenosný objekt {code, capacity?}. RangeError mimo Argon2id = nedostatok pamäte (09b m1, 09c m2). */
  function errorInfo(e) {
    if (e instanceof RangeError) return { code: 'outOfMemory' };
    const KDF = global.SteganosaurusKDF;
    if (KDF && e instanceof KDF.KdfOutOfMemoryError) return { code: 'keyDerivationOutOfMemory' };
    if (KDF && e instanceof KDF.KdfError) return { code: 'keyDerivationFailed' };
    if (e && typeof e.code === 'string') {
      const out = { code: e.code };
      if (Number.isFinite(e.capacity)) out.capacity = e.capacity;
      return out;
    }
    return { code: 'unknown' };
  }

  /** Vlastný buffer presne na dĺžku (prenesie sa iba výsledok, nie väčší podkladový buffer). */
  const own = (u) => (u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u : u.slice());
  const u8 = (v) => (v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : null);

  async function handle(msg, onProgress) {
    try {
      await init();
      if (msg.cmd === 'init') { setDevice(msg.device); return { result: true }; }
      const { steg: Steg } = M();
      const report = (p) => { if (typeof onProgress === 'function') return onProgress(p); };
      switch (msg.cmd) {
        case 'inspect':
          return { result: imageInfo(await Steg.inspect(u8(msg.image))) };
        case 'capacity': {
          // Bez súboru (meno '') kapacita pre meno 0 B ako Mac (EmbedView.nameLength); inak meno, ako ho uloží jadro.
          const cleanName = msg.name === '' ? '' : Steg.sanitizedFileName(String(msg.name));
          const nameBytes = new TextEncoder().encode(cleanName).length;
          return { result: { capacity: Steg.capacity(msg.pointCount, nameBytes), cleanName, nameBytes } };
        }
        case 'fitX': {
          const I = M().image;
          const img = await I.loadImage(u8(msg.image));
          I.requireEmbeddable(img);   // šedý / paleta / nízka hĺbka sa odmietne ešte z hlavičky originálu
          const d = I.fitSize(img.width, img.height, FOR_X);
          if (d.width === img.width && d.height === img.height) throw { code: 'param' };
          let rgba = I.downscaleRGBA(img.rgba, img.width, img.height, d.width, d.height);
          img.rgba = null;
          const png = own(await I.encodePNG(rgba, d.width, d.height));
          rgba = null;
          const i = await Steg.inspect(png);
          return { result: { ...imageInfo(i), png, wasReduced: img.flags.wasReduced }, transfer: [png.buffer] };
        }
        case 'embed': {
          const profile = embedProfile(msg.profile);
          const r = await Steg.embed({ data: u8(msg.data), name: msg.name, image: u8(msg.image), password: msg.password, profile,
            onProgress: ({ phase, share }) => report({ phase, percent: Math.floor(share * 100) }) });
          const png = own(r.png);
          return { result: { png, name: r.name, profile }, transfer: [png.buffer] };
        }
        case 'extract': {
          const profiles = extractProfiles(msg.profiles);
          const r = await Steg.extract(u8(msg.image), msg.password, { profiles,
            onAttempt: ({ attempt, total, profile }) => { report({ attempt, total, profile }); } });
          const data = own(r.data);
          if (data !== r.data) r.data.fill(0);   // kópia odchádza; pôvodný pohľad na otvorený text vynulovať
          return { result: { name: r.name, data, profile: r.profile }, transfer: [data.buffer] };
        }
        default:
          throw { code: 'param' };
      }
    } catch (e) {
      throw errorInfo(e);
    }
  }

  global.SGAppOps = Object.freeze({ handle, init, errorInfo });
})(typeof globalThis !== 'undefined' ? globalThis : self);
