// Pomocné funkcie testov webu: spustenie buildu, SHA, kontrola výstupu site/.
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DIST_APP = resolve(ROOT, 'app/dist/steganosaurus-web.html');
// Krok P1: priečinok verejných kľúčov minisign (minisign2.pub, minisign.pub) – testy, ktoré stavajú kópiu projektu, ho
// odovzdajú buildu cez MINISIGN_DIR (kópia nemá docs/).
export const KEY_DIR = ROOT;
/** P1: verejné kľúče minisign do kópie projektu (na to isté relatívne miesto ako v projekte). */
export function copyKeys(proj) {
  const rel = KEY_DIR.slice(ROOT.length + 1);
  mkdirSync(join(proj, rel), { recursive: true });
  for (const f of ['minisign2.pub', 'minisign.pub']) cpSync(join(KEY_DIR, f), join(proj, rel, f));
}
export const CSP = "default-src 'none'; img-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'";

export const sha = (buf) => createHash('sha256').update(buf).digest('hex');
export const tmp = (prefix = 'sgorg-') => mkdtempSync(join(tmpdir(), prefix));
export const rm = (p) => rmSync(p, { recursive: true, force: true });

export function walk(dir, base = dir, acc = []) {
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, base, acc); else acc.push(p.slice(base.length + 1));
  }
  return acc;
}

/** SHA-256 všetkých súborov adresára: {relatívna cesta: sha}. */
export function treeShas(dir) {
  const o = {};
  for (const f of walk(dir)) o[f] = sha(readFileSync(join(dir, f)));
  return o;
}

/** Spustí build s premennými prostredia; vráti {status, stderr}. */
export function runBuild(env = {}) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/build_site.mjs')], {
    env: { ...process.env, ...env }, encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Kópia web/ do dočasného priečinka (na mutácie). */
export function copyWeb() {
  const d = tmp('sgorg-web-');
  cpSync(join(ROOT, 'web'), d, { recursive: true });
  return d;
}

/** Očakávaný zoznam súborov site/ (presne; súbor navyše alebo chýbajúci = chyba). */
export const LIVE_LANGS = JSON.parse(readFileSync(join(ROOT, 'web/langs.json'), 'utf8')).filter((l) => l.live);
const EXTRA = LIVE_LANGS.slice(2).map((l) => l.code);   // L4: ďalšie live jazyky (okrem sk, en)
export const EXPECTED_FILES = [
  ...EXTRA.flatMap((c) => [`${c}/index.html`, `${c}/privacy/index.html`, `${c}/contact/index.html`, `_404/${c}.html`]),
  '.well-known/security.txt', '404.html', 'app/index.html', 'assets/apple-touch-icon.png', 'assets/icon-192.png',
  'assets/og-image.jpg', 'assets/site.css', 'en/contact/index.html', 'en/index.html', 'en/privacy/index.html', 'favicon.ico', 'index.html',
  'kontakt/index.html', 'robots.txt', 'sukromie/index.html',
];

const PAGES = [
  { sk: '/?lang=sk', en: '/en/', xDefault: '/', ...Object.fromEntries(EXTRA.map((c) => [c, `/${c}/`])) },   // M3b: `/` rozhoduje jazyk prehliadača
  { sk: '/sukromie/', en: '/en/privacy/', ...Object.fromEntries(EXTRA.map((c) => [c, `/${c}/privacy/`])) },
  { sk: '/kontakt/', en: '/en/contact/', ...Object.fromEntries(EXTRA.map((c) => [c, `/${c}/contact/`])) },
];
const ORIGIN = 'https://steganosaurus.org';
const pageFile = (p) => `${p.split('?')[0].slice(1)}index.html`;

/** Skontroluje výstup buildu. Vráti zoznam problémov (prázdny = v poriadku). */
export function checkSite(dir, appSha = sha(readFileSync(DIST_APP))) {
  const bad = [];
  const rd = (f) => readFileSync(join(dir, f), 'utf8');
  const files = walk(dir);
  const has = (f) => existsSync(join(dir, f));

  // povinné súbory
  for (const f of EXPECTED_FILES) if (!has(f)) bad.push(`chýba ${f}`);
  if (bad.length) return bad;
  for (const f of files) if (!EXPECTED_FILES.includes(f)) bad.push(`súbor navyše ${f}`);

  // aplikácia = dist
  if (sha(readFileSync(join(dir, 'app/index.html'))) !== appSha) bad.push('app/index.html SHA != dist');

  const htmlPages = files.filter((f) => f.endsWith('.html') && f !== 'app/index.html');
  const langOf = (f) => LIVE_LANGS.find((l) => f.startsWith(`${l.code}/`) || f === `_404/${l.code}.html`)?.code ?? 'sk';
  const dirOf = (c) => (LIVE_LANGS.find((l) => l.code === c)?.dir === 'rtl' ? ' dir="rtl"' : '');

  for (const f of htmlPages) {
    const h = rd(f);
    if (/<script/i.test(h)) bad.push(`${f}: <script`);
    for (const [re, name] of [[/<style/i, '<style'], [/<iframe/i, '<iframe'], [/<form/i, '<form'], [/<object/i, '<object'],
      [/<embed/i, '<embed'], [/srcset/i, 'srcset'], [/javascript:/i, 'javascript:']]) if (re.test(h)) bad.push(`${f}: ${name}`);
    if (/\sstyle\s*=/i.test(h)) bad.push(`${f}: style=`);
    if (/<[^>]*\son[a-z]+\s*=/i.test(h)) bad.push(`${f}: on…=`);
    if (h.includes('http://')) bad.push(`${f}: http://`);
    if (h.includes('{{')) bad.push(`${f}: {{`);
    const csp = [...h.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/gi)];
    if (csp.length !== 1) bad.push(`${f}: počet meta CSP = ${csp.length}`);
    else if (csp[0][1] !== CSP) bad.push(`${f}: CSP sa líši`);
    if (!new RegExp(`^<!doctype html>\\n<html lang="${langOf(f)}"${dirOf(langOf(f))}>`).test(h)) bad.push(`${f}: lang != ${langOf(f)}`);
    if (!/<title>[^<]+<\/title>/.test(h)) bad.push(`${f}: chýba title`);
    if (!/<meta name="description" content="[^"]+">/.test(h)) bad.push(`${f}: chýba description`);
    for (const p of ['og:title', 'og:description', 'og:type', 'og:locale']) {
      if (!new RegExp(`<meta property="${p}" content="[^"]+">`).test(h)) bad.push(`${f}: chýba ${p}`);
    }
    if (!/<meta name="viewport"/.test(h)) bad.push(`${f}: chýba viewport`);
    if (!/<link rel="icon" href="\/favicon\.ico"/.test(h)) bad.push(`${f}: chýba favicon`);

    // odkazy
    for (const m of h.matchAll(/<(link|a|img)\b[^>]*?\s(href|src)="([^"]*)"/g)) {
      const [whole, tag, , url] = m;
      if (url.startsWith('mailto:')) { if (url !== 'mailto:zahor@tuta.io') bad.push(`${f}: cudzí mailto ${url}`); continue; }
      if (url.startsWith('https://')) {
        // T2: jediný iný povolený externý odkaz = stiahnutie Tor Browsera v riadku onion pätičky (presná adresa).
        if (tag === 'a' && url === 'https://www.torproject.org/download/') continue;
        // G1: odkaz „GitHub“ v pätičke (repozitár) a na Kontakte stiahnutie offline súboru (Releases) – presné adresy.
        if (tag === 'a' && url === 'https://github.com/Zahorone/Steganosaurus') continue;
        if (tag === 'a' && url === 'https://github.com/Zahorone/Steganosaurus/releases' && /(^|\/)(kontakt|contact)\/index\.html$/.test(f)) continue;
        // S1: odkaz „X“ v pätičke (účet @SteganosaurusX) – presná adresa.
        if (tag === 'a' && url === 'https://x.com/SteganosaurusX') continue;
        // N1: odkaz „Mastodon“ v pätičke (účet @Steganosaurus) – presná adresa, nie celá doména.
        if (tag === 'a' && url === 'https://mastodon.social/@Steganosaurus') continue;
        // C1: odkaz na podporu (Buy Me a Coffee) iba na stránke Kontakt – presná adresa.
        if (tag === 'a' && url === 'https://buymeacoffee.com/peterdelac' && /(^|\/)(kontakt|contact)\/index\.html$/.test(f)) continue;
        const ok = tag === 'link' && /rel="(canonical|alternate)"/.test(whole) && url.startsWith(`${ORIGIN}/`);
        if (!ok) bad.push(`${f}: nepovolený externý odkaz ${url}`);
        else {
          const rel = url.slice(ORIGIN.length).split('?')[0];
          if (!has(rel.endsWith('/') ? `${rel.slice(1)}index.html` : rel.slice(1))) bad.push(`${f}: odkaz ${url} nevedie na súbor`);
        }
        continue;
      }
      if (!url.startsWith('/')) { bad.push(`${f}: neabsolútny/neznámy odkaz ${url}`); continue; }
      const path = url.split('#')[0].split('?')[0];
      const target = path.endsWith('/') ? `${path.slice(1)}index.html` : path.slice(1);
      if (!has(target)) bad.push(`${f}: odkaz ${url} nevedie na súbor`);
    }
  }

  // hreflang a canonical (404 ich nemá)
  for (const page of PAGES) {
    for (const { code: lang } of LIVE_LANGS) {
      const f = pageFile(page[lang]);
      const h = rd(f);
      const canon = h.match(/<link rel="canonical" href="([^"]*)">/g) || [];
      if (canon.length !== 1 || !canon[0].includes(`href="${ORIGIN}${page[lang]}"`)) bad.push(`${f}: canonical != vlastná cesta`);
      const alts = Object.fromEntries([...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => [m[1], m[2]]));
      if (LIVE_LANGS.some((l) => alts[l.code] !== `${ORIGIN}${page[l.code]}`) || alts['x-default'] !== `${ORIGIN}${page.xDefault ?? page.sk}`
        || Object.keys(alts).length !== LIVE_LANGS.length + 1) bad.push(`${f}: hreflang nesedí`);
    }
  }
  const h404 = rd('404.html');
  if (/rel="canonical"|hreflang/.test(h404)) bad.push('404.html: nemá mať canonical/hreflang');
  if (!/<section lang="en">/.test(h404) || !/<a class="btn" href="\/en\/">/.test(h404) || !/<a class="btn" href="\/\?lang=sk">/.test(h404)) bad.push('404.html: chýba EN časť alebo odkazy');

  // úvod: počítadlo (krok 07: riadok vloží nginx SSI z /_stats/<jazyk>, žiadny skript) a tlačidlo
  const HOMES = LIVE_LANGS.map((l) => [l.code === 'sk' ? 'index.html' : `${l.code}/index.html`, l.code]);
  for (const [f, lang] of HOMES) {
    const h = rd(f);
    const ssi = h.match(/<!--#[^>]*-->/g) ?? [];
    if (ssi.length !== 1 || ssi[0] !== `<!--# include virtual="/_stats/${lang}" -->`) bad.push(`${f}: direktíva SSI počítadla ≠ /_stats/${lang} (práve raz)`);
    if (!h.includes(`  <!--# include virtual="/_stats/${lang}" -->\n</section>`)) bad.push(`${f}: riadok počítadla nie je za textom o súkromí`);
    if (!h.includes(`href="/app/?lang=${lang}"`)) bad.push(`${f}: chýba odkaz na aplikáciu`);
  }
  for (const f of htmlPages.filter((x) => !HOMES.some(([h]) => h === x))) if (rd(f).includes('<!--#')) bad.push(`${f}: SSI mimo úvodnej stránky`);
  if (readFileSync(join(dir, 'app/index.html'), 'utf8').includes('<!--#')) bad.push('app/index.html: direktíva SSI');

  // robots, security
  if (rd('robots.txt') !== 'User-agent: *\nAllow: /\n') bad.push('robots.txt');
  const sec = rd('.well-known/security.txt');
  const fields = Object.fromEntries(sec.trim().split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  if (fields.Contact !== 'mailto:zahor@tuta.io') bad.push('security.txt Contact');
  if (fields.Expires !== '2027-12-01T00:00:00Z') bad.push('security.txt Expires');
  else if (!(Date.parse(fields.Expires) > Date.now())) bad.push('security.txt Expires nie je v budúcnosti');
  if (fields['Preferred-Languages'] !== 'sk, en') bad.push('security.txt Preferred-Languages');
  if (fields.Canonical !== `${ORIGIN}/.well-known/security.txt`) bad.push('security.txt Canonical');

  // ikony
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = (b) => (b.subarray(0, 8).equals(SIG) && b.subarray(12, 16).toString() === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);
  for (const [f, w] of [['assets/icon-192.png', 192], ['assets/apple-touch-icon.png', 180]]) {
    const d = ihdr(readFileSync(join(dir, f)));
    if (!d || d[0] !== w || d[1] !== w) bad.push(`${f}: rozmer != ${w}`);
  }
  const ico = readFileSync(join(dir, 'favicon.ico'));
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1 || ico.readUInt16LE(4) !== 1) bad.push('favicon.ico: hlavička');
  else {
    const w = ico[6] || 256, h = ico[7] || 256, size = ico.readUInt32LE(14), off = ico.readUInt32LE(18);
    if (w !== 32 || h !== 32) bad.push('favicon.ico: záznam nie je 32×32');
    if (off + size !== ico.length) bad.push('favicon.ico: veľkosť/offset');
    const d = ihdr(ico.subarray(off));
    if (!d || d[0] !== 32 || d[1] !== 32) bad.push('favicon.ico: vložené PNG nie je 32×32');
  }

  // CSS bez externých zdrojov
  const css = rd('assets/site.css');
  if (/url\(|@import|https?:/.test(css)) bad.push('site.css: externý zdroj');
  return bad;
}
