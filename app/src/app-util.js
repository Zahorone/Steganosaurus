/* Steganosaurus web – pomocné funkcie stránky bez DOM (krok 09e). Klasický skript: stránka aj Node (vm).
 * Rozhranie v globalThis.SGApp:
 *   splitExtension, trailingNumber, numberedName  – port SaveNaming.swift (Mac 0.3.5)
 *   embedOutputName(imageName), extractOutputName(name) – predvolené meno výstupu ako Mac (bez kontroly disku)
 *   TARGETS, pageTarget(pageData) → 'artifact'|'web'|null – variant stránky z SG_PAGE.target (krok Org 01)
 *   downloadPlan(name, target) → {filename, zip}  – web: vždy pôvodné meno; artefakt: prípona mimo povolených →
 *                                                   `<meno>.zip` s pôvodným menom vo vnútri; iný cieľ = chyba pageInvalid
 *   zipName(name) → `<meno>.zip` ≤ 255 B UTF-8 (skracuje sa základ po grafémach, prípona aj .zip ostanú; krok Org 03 M6)
 *   deviceWarning(info) → 'msg.deviceLowMemory' (málo pamäte, nie mobil) alebo null (krok Org 03; mobil od T1 null –
 *                         web na mobile ukazuje pruh msg.mobileMode)
 *   isMobileDevice(info) → true/false – detekcia mobilu (krok Org M2)
 *   deviceClass(info) → 'mobile' | 'tablet' | 'desktop' – tablet = (pointer: coarse) a nie mobil (krok Org M6)
 *   profilePlan(target, device) → {device, choice, embedDefault, extractOrder, banner} – profily KDF podľa zariadenia
 *   PROFILE_MEMORY, profileMemory(profile) → '2 GiB' | '256 MiB' (text pamäte do priebehu; iný profil = chyba)
 *   memoryHint(code) → true, ak k chybe pri plnom režime patrí rada msg.tryMobileMode („Skúste režim iPhone / iPad.“)
 *   wasmAvailable(WA) → true/false – povolí prehliadač WebAssembly (synchrónne, najmenší modul; krok Org T1)
 *   isWasmError(e, WA) → true, ak chyba štartu výpočtu patrí WebAssembly (nedostupné, CompileError, LinkError; T1)
 *   imagePoints(bytes), computeTimeout(image, dataBytes), inspectTimeout(image) – časový limit z počtu bodov (SG2b)
 *   zipStore(name, bytes, date) → Uint8Array      – ZIP, jedna položka, metóda store, CRC-32, UTF-8 meno
 *   crc32(bytes), formatSize(bytes), capacityNote(fileSize, capacity)
 *   BASE_LANGS, parseLangs(list)                  – zoznam jazykov stránky (krok Org L1: z web/langs.json, blok i18n-langs)
 *   setStrings(dict, dir), t(key, params)         – texty z i18n/<jazyk>.json (krok Org 02); bez setStrings žiadny text;
 *                                                   dir 'rtl' → premenné v texte obalené izolátormi smeru U+2068 … U+2069 (L1)
 *   pickLang(search, languages, langs), withLang(href, lang) – výber jazyka (L1: ?lang=, inak iba PRVÝ jazyk prehliadača,
 *                                                   nepostavený alebo neznámy → en; rovnako ako nginx na úvode), adresa s ?lang=
 *   message(err, params) → text pre používateľa (SK texty z Mac aplikácie: SteganosaurusError.swift + Support.swift);
 *                  params = premenné textu (web, krok Org M2a: {memory} pamäť profilu pri hláškach o pamäti);
 *                  RangeError (alokácia v hlavnom vlákne) = outOfMemory; mapy kód → kľúč iba cez Object.hasOwn
 *   downloadMessage(code) → text pre chybu schopnosti `downloads`
 * Nič tu nepracuje s heslom.
 */
(function (global) {
  'use strict';

  const MAX_NAME_BYTES = 255;
  const MAX_NUMBER = 999;
  /** Prípony, ktoré sa v artefakte sťahujú priamo (docs/krok-09e-ui.md, bod 4). Ostatné → .zip. */
  const ALLOWED_EXT = Object.freeze(['png', 'txt', 'json', 'md', 'csv', 'html', 'svg', 'pdf', 'zip']);
  /** Varianty stránky (scripts/build_app_page.sh, TARGET=…). Iná hodnota = chybne zostavená stránka. */
  const TARGETS = Object.freeze(['artifact', 'web']);

  const utf8Len = (s) => new TextEncoder().encode(s).length;
  const WS = /\p{White_Space}/u;

  /** Grafémy (Swift Character). Bez Intl.Segmenter po kódových bodoch (iba skracovanie extrémne dlhých mien). */
  function graphemes(s) {
    if (global.Intl && Intl.Segmenter) return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
    return Array.from(s);
  }

  /** SaveNaming.splitExtension: prípona = text za poslednou bodkou, ak bodka nie je na začiatku a prípona nie je
   *  prázdna ani s medzerou; inak celé meno je základ. */
  function splitExtension(name) {
    const dot = name.lastIndexOf('.');
    if (dot > 0) {
      const e = name.slice(dot + 1);
      if (e.length && !WS.test(e)) return { stem: name.slice(0, dot), ext: '.' + e };
    }
    return { stem: name, ext: '' };
  }

  /** SaveNaming.numberedName: `meno.ext` → `meno-n.ext`, ≤ 255 B UTF-8 (skracuje sa základ po grafémach). */
  function numberedName(name, n) {
    let { stem, ext } = splitExtension(name);
    const number = '-' + n;
    if (utf8Len(ext) + utf8Len(number) + 1 > MAX_NAME_BYTES) { stem = name; ext = ''; }
    const g = graphemes(stem);
    let bytes = utf8Len(stem);
    const tail = utf8Len(number) + utf8Len(ext);
    while (bytes + tail > MAX_NAME_BYTES && g.length) bytes -= utf8Len(g.pop());
    return g.join('') + number + ext;
  }

  /** SaveNaming.trailingNumber: `tajne-2.txt` → {base: 'tajne.txt', number: 2}; inak null. */
  function trailingNumber(name) {
    const { stem, ext } = splitExtension(name);
    const dash = stem.lastIndexOf('-');
    if (dash < 0) return null;
    const digits = stem.slice(dash + 1), prefix = stem.slice(0, dash);
    if (!/^[1-9][0-9]{0,2}$/.test(digits)) return null;
    const n = Number(digits);
    if (n < 1 || n > MAX_NUMBER || !prefix.length || prefix.endsWith('-')) return null;
    return { base: prefix + ext, number: n };
  }

  /** SaveNaming.freeURL bez disku (prehliadač nevidí priečinok; všetky mená sú voľné). */
  function freeName(name, includeOriginal) {
    if (includeOriginal) return name;
    const t = trailingNumber(name);
    if (t && t.number < MAX_NUMBER) return numberedName(t.base, t.number + 1);
    return numberedName(name, 1);
  }

  /** Vložiť: ako EmbedView.embed – `<základ obrázka>.png`, predvolené ďalšie číslo (`foto.bmp` → `foto-1.png`). */
  function embedOutputName(imageName) {
    const stem = splitExtension(String(imageName || '')).stem || 'obrazok';
    return freeName(stem + '.png', false);
  }

  /** Overiť a vybrať: ako ExtractView.save – meno z obrázka (už očistené jadrom). */
  function extractOutputName(name) {
    return freeName(String(name || ''), true) || 'subor';
  }

  /** `<meno>.zip` najviac 255 B UTF-8 (M6): ak sa nezmestí, skracuje sa základ mena po grafémach (znak sa nerozsekne),
   *  pôvodná prípona aj `.zip` ostanú; pri extrémne dlhej prípone sa skracuje celé meno. */
  function zipName(name) {
    const suffix = '.zip';
    const full = String(name);
    if (utf8Len(full) + suffix.length <= MAX_NAME_BYTES) return full + suffix;
    let { stem, ext } = splitExtension(full);
    if (utf8Len(ext) + suffix.length + 1 > MAX_NAME_BYTES) { stem = full; ext = ''; }
    const g = graphemes(stem);
    let bytes = utf8Len(stem);
    const tail = utf8Len(ext) + suffix.length;
    while (bytes + tail > MAX_NAME_BYTES && g.length) bytes -= utf8Len(g.pop());
    return g.join('') + ext + suffix;
  }

  /** Prípona v malých písmenách bez bodky alebo ''. */
  function extensionOf(name) {
    const { ext } = splitExtension(name);
    return ext ? ext.slice(1).toLowerCase() : '';
  }

  /** Cieľ stránky iba z dát zostavy (SG_PAGE.target); chýbajúci alebo neznámy → null (stránka nesmie pokračovať). */
  function pageTarget(pageData) {
    const t = pageData && typeof pageData === 'object' ? pageData.target : undefined;
    return typeof t === 'string' && TARGETS.includes(t) ? t : null;
  }

  /** Ako sa súbor stiahne. Web: vždy priamo pod pôvodným menom. Artefakt: priamo, ak je prípona povolená;
   *  inak `<meno>.zip` s pôvodným menom vo vnútri. Iný cieľ = chyba (fail closed, nie správanie artefaktu). */
  function downloadPlan(name, target) {
    if (target === 'web') return Object.freeze({ filename: name, zip: false });
    if (target !== 'artifact') throw { code: 'pageInvalid' };
    const ext = extensionOf(name);
    if (ALLOWED_EXT.includes(ext)) return Object.freeze({ filename: name, zip: false });
    return Object.freeze({ filename: zipName(name), zip: true });
  }

  /* ---------------------------------------------------------------- ZIP (store) */
  let CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /** Dátum a čas DOS (miestny čas; rok 1980–2107). */
  function dosDateTime(date) {
    const d = date instanceof Date && !isNaN(date) ? date : new Date(1980, 0, 1);
    const y = Math.min(2107, Math.max(1980, d.getFullYear()));
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
  }

  /** ZIP s jednou položkou `name` (UTF-8, príznak bit 11), metóda 0 (store), CRC-32. Bez ZIP64 (< 4 GiB). */
  function zipStore(name, data, date) {
    if (!(data instanceof Uint8Array)) throw new TypeError('zipStore: očakávaný Uint8Array');
    if (data.length >= 0xFFFFFFFF) throw new RangeError('zipStore: súbor ≥ 4 GiB');
    const nm = new TextEncoder().encode(name);
    if (!nm.length || nm.length > 0xFFFF) throw new RangeError('zipStore: meno');
    const crc = crc32(data), { time, date: dd } = dosDateTime(date);
    const LOCAL = 30, CENTRAL = 46, END = 22;
    const out = new Uint8Array(LOCAL + nm.length + data.length + CENTRAL + nm.length + END);
    const dv = new DataView(out.buffer);
    let p = 0;
    const u16 = (v) => { dv.setUint16(p, v, true); p += 2; };
    const u32 = (v) => { dv.setUint32(p, v >>> 0, true); p += 4; };
    // Lokálna hlavička
    u32(0x04034b50); u16(20); u16(0x0800); u16(0); u16(time); u16(dd); u32(crc); u32(data.length); u32(data.length);
    u16(nm.length); u16(0); out.set(nm, p); p += nm.length;
    out.set(data, p); p += data.length;
    const cdOffset = p;
    // Centrálny adresár (verzia „vytvorené“ 3.0 Unix, atribúty 0644 bežného súboru)
    u32(0x02014b50); u16(0x031E); u16(20); u16(0x0800); u16(0); u16(time); u16(dd); u32(crc); u32(data.length); u32(data.length);
    u16(nm.length); u16(0); u16(0); u16(0); u16(0); u32((0o100644 << 16) >>> 0); u32(0);
    out.set(nm, p); p += nm.length;
    const cdSize = p - cdOffset;
    // Koniec centrálneho adresára
    u32(0x06054b50); u16(0); u16(0); u16(1); u16(1); u32(cdSize); u32(cdOffset); u16(0);
    if (p !== out.length) throw new Error('zipStore: interná chyba dĺžky');
    return out;
  }

  /* ---------------------------------------------------------------- texty (krok Org 02: i18n/<jazyk>.json) */
  /** Jazyky stránky (krok Org L1): jeden zdroj pravdy je web/langs.json projektu SteganosaurusOrg; build vloží postavené
   *  jazyky ako blok i18n-langs: [{code, name, dir, match}]. BASE_LANGS = sk a en bez názvu (bez bloku: artefakt, staré volanie pickLang). */
  const BASE_LANGS = Object.freeze([
    Object.freeze({ code: 'sk', dir: 'ltr', match: Object.freeze(['sk', 'cs']) }),
    Object.freeze({ code: 'en', dir: 'ltr', match: Object.freeze(['en']) }),
  ]);

  /** Overí zoznam jazykov (fail closed): neprázdne pole, prvý sk, druhý en; code ^[a-z]{2}$ jedinečný, name neprázdny text,
   *  dir 'ltr'|'rtl', match neprázdne pole ^[a-z]{2,3}$ jedinečných naprieč jazykmi; iné polia sa zahodia. Vráti zmrazenú kópiu. */
  function parseLangs(list) {
    if (!Array.isArray(list) || list.length < 2) throw new TypeError('jazyky: nie je pole aspoň dvoch jazykov');
    const codes = new Set(), prefixes = new Set();
    const out = list.map((l) => {
      if (!l || typeof l !== 'object' || Array.isArray(l)) throw new TypeError('jazyky: položka nie je objekt');
      const { code, name, dir, match } = l;
      if (typeof code !== 'string' || !/^[a-z]{2}$/.test(code) || codes.has(code)) throw new TypeError('jazyky: neplatný kód');
      if (typeof name !== 'string' || !name.trim()) throw new TypeError('jazyky: neplatný názov ' + code);
      if (dir !== 'ltr' && dir !== 'rtl') throw new TypeError('jazyky: neplatný smer ' + code);
      if (!Array.isArray(match) || !match.length) throw new TypeError('jazyky: chýba match ' + code);
      for (const m of match) {
        if (typeof m !== 'string' || !/^[a-z]{2,3}$/.test(m) || prefixes.has(m)) throw new TypeError('jazyky: neplatný match ' + code);
        prefixes.add(m);
      }
      codes.add(code);
      return Object.freeze({ code, name, dir, match: Object.freeze(match.slice()) });
    });
    if (out[0].code !== 'sk' || out[1].code !== 'en') throw new TypeError('jazyky: prvý musí byť sk, druhý en');
    return Object.freeze(out);
  }

  let STR = null, ISOLATE = false;

  /** Nastaví texty aktuálneho jazyka. Iba plochý objekt neprázdnych reťazcov; inak chyba (fail closed).
   *  dir (L1): 'rtl' → t() obalí dosadené premenné izolátormi smeru; 'ltr' alebo bez dir → bez izolátorov. */
  function setStrings(dict, dir) {
    if (!dict || typeof dict !== 'object' || Array.isArray(dict)) throw new TypeError('i18n: texty nie sú objekt');
    if (dir !== undefined && dir !== 'ltr' && dir !== 'rtl') throw new TypeError('i18n: neplatný smer textu');
    const copy = Object.create(null);
    for (const k of Object.keys(dict)) {
      if (typeof dict[k] !== 'string' || !dict[k].length) throw new TypeError('i18n: neplatný text kľúča ' + k);
      copy[k] = dict[k];
    }
    STR = Object.freeze(copy);
    ISOLATE = dir === 'rtl';
  }

  /** Text kľúča s dosadenými premennými {meno} (jeden prechod; dosadená hodnota sa ďalej nerozbaľuje).
   *  Chýbajúci kľúč alebo premenná = chyba (statický test kontroluje, že sa nestane).
   *  V jazyku sprava doľava (L1) je každá dosadená hodnota (meno súboru, číslo, jednotka) obalená U+2068 (FSI) … U+2069 (PDI),
   *  aby ju okolitý text neprevrátil. */
  function t(key, params) {
    if (!STR) throw new Error('i18n: texty nie sú načítané');
    if (!Object.hasOwn(STR, key)) throw new Error('i18n: chýba kľúč ' + key);
    return STR[key].replace(/\{(\w+)\}/g, (_, name) => {
      if (!params || !Object.hasOwn(params, name)) throw new Error('i18n: chýba premenná ' + name + ' v ' + key);
      return ISOLATE ? '\u2068' + String(params[name]) + '\u2069' : String(params[name]);
    });
  }

  /** Jazyk stránky (krok Org L1 – rovnaké pravidlo ako nginx na úvode, deploy/nginx.conf):
   *  (a) PRVÝ parameter lang v adrese (názov aj hodnota bez ohľadu na veľkosť písmen, ako nginx $arg_lang), ak je to
   *      postavený jazyk; inak sa ignoruje (ďalšie parametre lang sa nečítajú),
   *  (b) inak IBA prvý jazyk prehliadača (navigator.languages[0]): jazyk, ktorého predpona z match sedí na začiatku
   *      (za ňou nesmie byť písmeno), napr. sk, cs-CZ → sk; de-AT → de,
   *  (c) inak (neznámy, nepostavený, žiadny) en. Nič sa nepamätá (žiadne úložisko). */
  function pickLang(search, languages, langs) {
    const L = langs === undefined ? BASE_LANGS : langs;
    const codes = L.map((l) => l.code);
    const q = typeof search === 'string' ? search.replace(/^\?/, '') : '';
    for (const part of q.split('&')) {
      const eq = part.indexOf('=');
      if (eq < 0 || part.slice(0, eq).toLowerCase() !== 'lang') continue;
      const v = part.slice(eq + 1).toLowerCase();
      if (codes.includes(v)) return v;
      break;
    }
    const first = Array.isArray(languages) ? languages[0] : undefined;
    if (typeof first === 'string') {
      for (const l of L) {
        if (new RegExp('^\\s*(?:' + l.match.join('|') + ')(?![a-z])', 'i').test(first)) return l.code;
      }
    }
    return 'en';
  }

  /** Adresa s parametrom lang=<jazyk> (ostatné parametre a #časť ostanú; predchádzajúce lang sa odstránia). */
  function withLang(href, lang) {
    let s = String(href || ''), hash = '';
    const h = s.indexOf('#');
    if (h >= 0) { hash = s.slice(h); s = s.slice(0, h); }
    const qi = s.indexOf('?');
    const base = qi >= 0 ? s.slice(0, qi) : s;
    const params = (qi >= 0 ? s.slice(qi + 1) : '').split('&').filter((p) => p && !/^lang(=|$)/.test(p));
    params.push('lang=' + lang);
    return base + '?' + params.join('&') + hash;
  }

  /** Ako Support.swift formatSize: „12 kB (12 345 B)“ (desiatkové jednotky ako ByteCountFormatter .file);
   *  oddeľovač tisícov a desatinná čiarka podľa jazyka (fmt.group, fmt.decimal). */
  function formatSize(bytes) {
    const exact = String(bytes).replace(/\B(?=(\d{3})+(?!\d))/g, t('fmt.group'));
    if (bytes < 1000) return exact + ' B';
    const units = [['GB', 1e9, 2], ['MB', 1e6, 1], ['kB', 1e3, 0]];
    const [u, div, dec] = units.find(([, d]) => bytes >= d);
    const short = (bytes / div).toFixed(dec).replace('.', t('fmt.decimal'));
    return short + ' ' + u + ' (' + exact + ' B)';
  }

  /** Odporúčané najväčšie zaplnenie kapacity: 1 % (krok Org SG2b-3, predtým 5 %). */
  const RECOMMENDED_SHARE = 0.01;

  /** Ako EmbedView.capacityNote: {kind: 'error'|'warning'|'info', text} v aktuálnom jazyku. */
  function capacityNote(fileSize, capacity) {
    if (fileSize > capacity) {
      return { kind: 'error', text: t('msg.capacityTooSmall', { capacity: formatSize(capacity) }) };
    }
    const share = capacity > 0 ? fileSize / capacity : 0;
    const percent = Math.ceil(share * 100 - 1e-9);
    if (share > RECOMMENDED_SHARE) {
      return { kind: 'warning', text: t('msg.capacityHigh', { percent }) };
    }
    return { kind: 'info', text: t('msg.capacityShare', { percent }) };
  }

  /** Kód chyby → kľúč textu. Texty: SteganosaurusError.swift (jadro), userMessage/AppError (Support.swift),
   *  web-špecifické kódy (pozri i18n/sk.json). */
  const MESSAGES = Object.freeze({
    jpegNotSupported: 'msg.jpegNotSupported',
    unsupportedImageFormat: 'msg.unsupportedImageFormat',
    unreadableImage: 'msg.unreadableImage',
    unsupportedPixelFormat: 'msg.unsupportedPixelFormat',
    unsupportedGrayOrPalette: 'msg.unsupportedGrayOrPalette',
    unsupportedLowBitDepth: 'msg.unsupportedLowBitDepth',
    imageTooLarge: 'msg.imageTooLarge',
    emptyPassword: 'msg.emptyPassword',
    // Web nič nezapisuje na disk: pravdivá verzia Mac hlášky („výstup bol zmazaný“).
    verificationFailed: 'msg.verificationFailed',
    writeFailed: 'msg.writeFailed',
    nothingFound: 'msg.nothingFound',          // userMessage v Support.swift (špecifikácia 1.4)
    // Heslo je správne, obsah zapísala novšia verzia (SG2).
    newerVersion: 'msg.newerVersion',
    keyDerivationFailed: 'msg.keyDerivationFailed',
    keyDerivationOutOfMemory: 'msg.keyDerivationOutOfMemory',
    randomGeneratorFailed: 'msg.randomGeneratorFailed',
    // Web: heslo s osamoteným surogátom UTF-16 (Mac taký text nevytvorí).
    invalidPasswordText: 'msg.invalidPasswordText',
    // Web: RangeError mimo Argon2id (alokácia obrázka alebo dát) – 09b m1, 09c m2.
    outOfMemory: 'msg.outOfMemory',
    // Web: pád alebo časový limit Workera (09 M3) – príčinu nevieme isto.
    workerCrashed: 'msg.workerCrashed',
    timeout: 'msg.timeout',
    cancelled: 'msg.cancelled',
    fileUnreadable: 'msg.fileUnreadable',      // AppError.unreadableFile
    notAFile: 'msg.notAFile',                  // AppError.notAFile
    startFailed: 'msg.startFailed',
    // Web: stránka bez platného variantu (SG_PAGE.target) – chyba zostavy, nie prehliadača.
    pageInvalid: 'msg.pageInvalid',
    // Web: ZIP sa nepodarilo pripraviť (artefakt, M6) – nič sa nestiahlo.
    zipFailed: 'msg.zipFailed',
    // Web (krok Org T1): prehliadač nepovolil WebAssembly (napr. Tor Browser „Bezpečnejšia“) – rada, čo urobiť.
    noWasm: 'msg.noWasm',
  });

  /** Chyba (objekt s .code, prípadne .capacity) → text. Neznáme a `param` → všeobecná hláška (bez detailov).
   *  RangeError bez kódu (alokácia v hlavnom vlákne: čítanie súboru, kópia, Blob) → hláška o pamäti (M7). */
  function message(err, params) {
    if (err instanceof RangeError || (err && err.name === 'RangeError' && typeof err.code !== 'string')) return t(MESSAGES.outOfMemory, params);
    const code = err && typeof err.code === 'string' ? err.code : '';
    if (code === 'capacityExceeded') {
      const cap = Number.isFinite(err.capacity) ? err.capacity : 0;
      return t('msg.capacityExceeded', { capacity: cap });
    }
    if (Object.hasOwn(MESSAGES, code)) return t(MESSAGES[code], params);
    return t('msg.failed');
  }

  /** Chyby schopnosti `downloads` (claude.use("downloads").save) → kľúč textu. Neznámy kód = ako `unavailable`. */
  const DOWNLOAD_MESSAGES = Object.freeze({
    declined: 'download.error.declined',
    rate_limited: 'download.error.rateLimited',
    rejected_extension: 'download.error.rejectedExtension',
    extension_not_enabled: 'download.error.extensionNotEnabled',
    too_large: 'download.error.tooLarge',
    host_unavailable: 'download.error.hostUnavailable',
    bad_request: 'download.error.badRequest',
    transform_error: 'download.error.badRequest',
    unavailable: 'download.error.unavailable',
  });
  function downloadMessage(code) {
    return t(typeof code === 'string' && Object.hasOwn(DOWNLOAD_MESSAGES, code) ? DOWNLOAD_MESSAGES[code] : DOWNLOAD_MESSAGES.unavailable);
  }

  /** Text príčiny pre upozornenie „Web Worker sa nedal spustiť ({reason})“ (M10): iba známy kód → text z i18n (bez
   *  koncovej bodky), inak msg.unknownReason. Surový text chyby prehliadača (e.message) sa nikdy nezobrazí. */
  function reasonText(code, params) {
    if (typeof code !== 'string' || !Object.hasOwn(MESSAGES, code)) return t('msg.unknownReason');
    return t(MESSAGES[code], params).replace(/[.\u2026]+$/, '');
  }

  /* ---------------------------------------------------------------- mobil a slabý prehliadač (krok Org 03, bod 13) */
  /** Kratšia strana obrazovky (CSS px), pod ktorou je zariadenie s hrubým ukazovateľom (dotyk) „malé“ = pravdepodobne mobil. */
  const SMALL_SCREEN = 820;
  /** Pamäť (navigator.deviceMemory, GB), pod ktorou výpočet s 2 GiB pravdepodobne zlyhá. */
  const LOW_MEMORY_GB = 4;
  /** Upozornenie podľa údajov prehliadača (nič neblokuje, nič sa neukladá, reťazec User-Agent sa nečíta):
   *  info = {mobile: navigator.userAgentData?.mobile, coarse: (pointer: coarse), screenMin: kratšia strana obrazovky,
   *  deviceMemory: navigator.deviceMemory}. Mobil: userAgentData.mobile (ak je boolean), inak hrubý ukazovateľ + malá
   *  obrazovka. Vráti 'msg.deviceLowMemory' alebo null; mobil null (krok Org T1: web na mobile ukazuje pruh msg.mobileMode,
   *  kľúč msg.deviceMobile sa nikde nezobrazoval a bol odstránený). */
  function isMobileDevice(info) {
    const i = info && typeof info === 'object' ? info : {};
    return typeof i.mobile === 'boolean' ? i.mobile
      : i.coarse === true && Number.isFinite(i.screenMin) && i.screenMin > 0 && i.screenMin < SMALL_SCREEN;
  }
  /** Trieda zariadenia (krok Org M6): mobil podľa isMobileDevice; inak hrubý ukazovateľ (dotyk) = tablet (iPad sa hlási
   *  ako Macintosh, kratšia strana ≥ 820 px; aj dotykový notebook s userAgentData.mobile === false – vedome); inak počítač.
   *  Reťazec User-Agent sa nečíta. Text funkcie je zhodný so stránkou kdf-mobil-test (kontroluje Node test). */
  function deviceClass(info) {
    const i = info && typeof info === 'object' ? info : {};
    if (isMobileDevice(i)) return 'mobile';
    return i.coarse === true ? 'tablet' : 'desktop';
  }
  function deviceWarning(info) {
    const i = info && typeof info === 'object' ? info : {};
    if (isMobileDevice(i)) return null;
    if (typeof i.deviceMemory === 'number' && Number.isFinite(i.deviceMemory) && i.deviceMemory > 0 && i.deviceMemory < LOW_MEMORY_GB) {
      return 'msg.deviceLowMemory';
    }
    return null;
  }

  /* ---------------------------------------------------------------- profily KDF v UI (krok Org M2, spec 1a) */
  /** Pamäť profilov pre texty priebehu; parametre sú iba v src/sg1.js (test porovná s PROFILES). */
  const PROFILE_MEMORY = Object.freeze({ full: '2 GiB', mobile: '256 MiB' });
  function profileMemory(profile) {
    if (typeof profile !== 'string' || !Object.hasOwn(PROFILE_MEMORY, profile)) throw new TypeError('profileMemory: neznámy profil');
    return PROFILE_MEMORY[profile];
  }

  /** Profily podľa variantu a zariadenia (device = deviceClass). Web + mobil: iba mobil (Vložiť bez voľby, Vybrať iba
   *  mobil, pruh režimu). Web + tablet (krok Org M6): Vložiť s voľbou, predvolený mobil; Vybrať najprv mobil, potom plný.
   *  Web + desktop: Vložiť s voľbou (predvolený plný), Vybrať najprv mobil, potom plný. Iné zariadenie = desktop.
   *  Iný variant (šablóna src/ sa ako artefakt nestavia – artefakt je zmrazený v artifact/): plný bez voľby, výber ako desktop.
   *  Nič sa neukladá; zariadenie sa zistí pri každom načítaní stránky. */
  function profilePlan(target, device) {
    if (target === 'web' && device === 'mobile') {
      return Object.freeze({ device: 'mobile', choice: false, embedDefault: 'mobile', extractOrder: Object.freeze(['mobile']), banner: true });
    }
    if (target === 'web' && device === 'tablet') {
      return Object.freeze({ device: 'tablet', choice: true, embedDefault: 'mobile', extractOrder: Object.freeze(['mobile', 'full']), banner: false });
    }
    return Object.freeze({ device: 'desktop', choice: target === 'web', embedDefault: 'full',
      extractOrder: Object.freeze(['mobile', 'full']), banner: false });
  }

  /** Chyby, pri ktorých plný režim (2 GiB) pravdepodobne narazil na pamäť → rada skúsiť mobilný režim. */
  const MEMORY_CODES = Object.freeze(['keyDerivationOutOfMemory', 'workerCrashed', 'timeout']);
  function memoryHint(code) { return typeof code === 'string' && MEMORY_CODES.includes(code); }

  /* ---------------------------------------------------------------- časový limit výpočtu (krok Org SG2b) */
  const MB = 1024 * 1024;
  /** Najviac bodov, ktoré načíta image.js; väčší údaj v hlavičke je chybný súbor a limit nepredĺži. */
  const MAX_POINTS = 100e6;
  /** Počet bodov z hlavičky PNG alebo BMP (bez dekódovania); iný alebo skrátený súbor = 0. */
  function imagePoints(bytes) {
    const b = new Uint8Array(bytes);
    if (b.length < 26) return 0;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let points = 0;
    if (v.getUint32(0) === 0x89504E47) points = v.getUint32(16) * v.getUint32(20);
    else if (v.getUint16(0) === 0x424D) points = Math.abs(v.getInt32(18, true) * v.getInt32(22, true));
    return Math.min(points, MAX_POINTS);
  }
  /** Čas (ms), po ktorom sa Worker považuje za zaseknutý. Čas výpočtu SG2 rastie s počtom bodov, nie s veľkosťou súboru:
   *  na Macu asi 1 s na milión bodov; 10 s necháva rezervu pre pomalý telefón. Základ je čas na odvodenie kľúča. */
  function computeTimeout(image, dataBytes) {
    return 120000 + 4000 * Math.ceil(image.byteLength / MB) + 2000 * Math.ceil((dataBytes || 0) / MB)
      + 10000 * Math.ceil(imagePoints(image) / 1e6);
  }
  /** Načítanie obrázka (rozmery, upozornenia, „Pre X“) bez odvodenia kľúča. */
  function inspectTimeout(image) {
    return 60000 + 2000 * Math.ceil(image.byteLength / MB) + 2000 * Math.ceil(imagePoints(image) / 1e6);
  }

  /* ---------------------------------------------------------------- WebAssembly (krok Org T1) */
  /** Najmenší platný modul WASM (hlavička „\0asm“, verzia 1, bez sekcií). */
  const MIN_WASM = Object.freeze([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  /** Povolí prehliadač WebAssembly? Tor Browser „Bezpečnejšia“ ho vypína (globálny objekt chýba); CSP bez
   *  'wasm-unsafe-eval' by zakázala preklad. Synchrónne a bez siete: objekt a funkcie, ktoré používa kdf.js, validate,
   *  preklad a inštancia najmenšieho modulu. Akákoľvek výnimka = false. */
  function wasmAvailable(WA) {
    try {
      if (!WA || (typeof WA !== 'object' && typeof WA !== 'function')) return false;
      for (const f of ['validate', 'compile', 'instantiate', 'Module', 'Instance']) if (typeof WA[f] !== 'function') return false;
      const bytes = new Uint8Array(MIN_WASM);
      if (WA.validate(bytes) !== true) return false;
      return new WA.Instance(new WA.Module(bytes), {}) instanceof WA.Instance;
    } catch (_) {
      return false;
    }
  }
  /** Patrí chyba štartu výpočtu WebAssembly? Áno, ak WebAssembly teraz nie je dostupné, alebo je chyba CompileError /
   *  LinkError (prehliadač odmietol preklad modulu). Inak nie – iná príčina ostáva pri svojej hláške. */
  function isWasmError(e, WA) {
    if (!wasmAvailable(WA)) return true;
    try {
      return (typeof WA.CompileError === 'function' && e instanceof WA.CompileError)
        || (typeof WA.LinkError === 'function' && e instanceof WA.LinkError);
    } catch (_) {
      return false;
    }
  }

  global.SGApp = Object.freeze({
    MAX_NAME_BYTES, MAX_NUMBER, ALLOWED_EXT, TARGETS, BASE_LANGS, parseLangs, MESSAGES, DOWNLOAD_MESSAGES,
    splitExtension, numberedName, trailingNumber, freeName, embedOutputName, extractOutputName,
    extensionOf, pageTarget, downloadPlan, zipName, crc32, zipStore, setStrings, t, pickLang, withLang,
    formatSize, capacityNote, message, downloadMessage, reasonText, SMALL_SCREEN, LOW_MEMORY_GB, deviceWarning,
    isMobileDevice, deviceClass, PROFILE_MEMORY, profileMemory, profilePlan, MEMORY_CODES, memoryHint,
    wasmAvailable, isWasmError, imagePoints, computeTimeout, inspectTimeout,
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
