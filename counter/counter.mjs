// Počítadlo steganosaurus.org (krok 07) – logika bez I/O siete. Node bez knižníc.
// A (návštevy): z denných logov kontajnera web (access-RRRR-MM-DD.log, riadok „RRRR-MM-DD <cesta> <stav>“) sa počítajú
//   iba úvodné stránky /index.html (sk), /<kód>/index.html (en a ďalšie jazyky, krok L1) a /app/index.html so stavom 200
//   alebo 304 (roboty odfiltruje už nginx; presmerovanie 302 z / sa nezapisuje, takže návšteva sa ráta raz).
// Krok L1: jazyky = súbory texts/<kód>.json (deploy.sh kopíruje iba live jazyky); riadok počítadla podľa home.stats
//   a oddeľovača tisícov home.stats.group z textov jazyka (čísla vždy západnými číslicami 0–9).
// B (stiahnuté súbory): POST /api/count s telom presne „op=extract“.
// Dáta: iba {"visits":N,"extracts":N,"updated":"RRRR-MM-DD"} (updated = posledný uzavretý deň započítaný vo visits).
import { readFileSync, readdirSync, unlinkSync, openSync, readSync, writeSync, fsyncSync, futimesSync, utimesSync, closeSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const OP_EXTRACT = Buffer.from('op=extract', 'utf8');
export const MAX_BODY = 16;
export const DATA_FILE = 'counter.json';
export const INITIAL_UPDATED = '1970-01-01';
export const LOG_FILE_RE = /^access-(\d{4}-\d\d-\d\d)\.log$/;
const LINE_RE = /^(\d{4}-\d\d-\d\d) (\/index\.html|\/[a-z]{2}\/index\.html|\/app\/index\.html) (200|304)$/;
const DATE_RE = /^\d{4}-\d\d-\d\d$/;
/** Súbor textov jazyka (L1): presne dve malé písmená + .json. sk a en musia byť vždy. */
export const TEXTS_FILE_RE = /^([a-z]{2})\.json$/;
export const REQUIRED_LANGS = ['sk', 'en'];
/** Povolené oddeľovače tisícov (home.stats.group): čiarka, bodka, nezalomiteľná medzera U+00A0, úzka U+202F, apostrof. */
export const GROUP_SEPARATORS = [',', '.', '\u00a0', '\u202f', "'", '\u2019'];

/** Dátum UTC (RRRR-MM-DD) – rovnaký ako $time_iso8601 v kontajneri nginx (bez TZ = UTC). */
export const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Počet návštev v texte denného logu `date` (riadky iného dňa alebo inej cesty/stavu sa nepočítajú). */
export function countVisits(text, date) {
  let n = 0;
  for (const line of text.split('\n')) {
    const m = LINE_RE.exec(line);
    if (m && m[1] === date) n++;
  }
  return n;
}

const CHUNK = 64 * 1024;
const MAX_LINE = 4096;   // riadok logu má desiatky bajtov; dlhší nemôže vyhovieť LINE_RE a zahodí sa

/** To isté ako countVisits, ale súbor sa číta po blokoch a po riadkoch (m-2): pamäť nezávisí od veľkosti logu. */
export function countVisitsFile(path, date) {
  const fd = openSync(path, 'r');
  const buf = Buffer.allocUnsafe(CHUNK);
  const dec = new StringDecoder('utf8');
  let n = 0, carry = '', skip = false;
  const count = (line) => { const m = LINE_RE.exec(line); if (m && m[1] === date) n++; };
  try {
    for (;;) {
      const got = readSync(fd, buf, 0, CHUNK, null);
      if (got === 0) break;
      const text = dec.write(buf.subarray(0, got));
      let start = 0;
      for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
        if (!skip) count(carry + text.slice(start, nl));
        carry = ''; skip = false; start = nl + 1;
      }
      if (!skip) { carry += text.slice(start); if (carry.length > MAX_LINE) { carry = ''; skip = true; } }   // príliš dlhý riadok sa zahodí až po koniec
    }
    carry += dec.end();
    if (!skip && carry) count(carry);   // posledný riadok bez \n
  } finally { closeSync(fd); }
  return n;
}

/** Celé nezáporné číslo (západné číslice) s oddeľovačom tisícov `group` z GROUP_SEPARATORS (sk U+00A0, en čiarka, de bodka). */
export function formatNumber(n, group) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('neplatné číslo');
  if (!GROUP_SEPARATORS.includes(group)) throw new Error('neplatný oddeľovač');
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, group);
}

export const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Šablóna riadku (kľúč home.stats): práve raz {visits} a {extracts}, žiadne iné { }, neprázdna. Inak chyba. */
export function checkTemplate(t) {
  if (typeof t !== 'string' || !t.trim()) throw new Error('home.stats chýba alebo je prázdny');
  for (const v of ['{visits}', '{extracts}']) if (t.split(v).length !== 2) throw new Error(`home.stats: ${v} nie je práve raz`);
  if (/[{}]/.test(t.replace('{visits}', '').replace('{extracts}', ''))) throw new Error('home.stats: iná premenná');
  return t;
}

/** Hotový riadok HTML (text escapovaný, čísla s oddeľovačom `group`). */
export function statsLine(template, group, visits, extracts) {
  const body = escapeHtml(checkTemplate(template))
    .replace('{visits}', formatNumber(visits, group))
    .replace('{extracts}', formatNumber(extracts, group));
  return `<p class="muted" id="stats">${body}</p>`;
}

/** Načíta šablóny zo všetkých texts/<kód>.json: {kód: {template (home.stats), group (home.stats.group)}}.
 *  sk a en musia byť; zlá šablóna alebo oddeľovač mimo GROUP_SEPARATORS = chyba (server neštartuje, SSI ostane prázdne). */
export function loadTemplates(dir) {
  const out = {};
  for (const name of readdirSync(dir).sort()) {
    const m = TEXTS_FILE_RE.exec(name);
    if (!m) continue;
    const j = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    const group = j['home.stats.group'];
    if (!GROUP_SEPARATORS.includes(group)) throw new Error(`${name}: home.stats.group`);
    out[m[1]] = { template: checkTemplate(j['home.stats']), group };
  }
  for (const l of REQUIRED_LANGS) if (!out[l]) throw new Error(`chýba texts/${l}.json`);
  return out;
}

/** Presný tvar dát; čokoľvek iné (iné pole, čas, IP, desatinné číslo) = chyba. */
export function parseData(text) {
  const o = JSON.parse(text);
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('dáta nie sú objekt');
  if (Object.keys(o).join() !== 'visits,extracts,updated') throw new Error('dáta majú iné polia');
  for (const k of ['visits', 'extracts']) if (!Number.isSafeInteger(o[k]) || o[k] < 0) throw new Error(`dáta: ${k}`);
  if (typeof o.updated !== 'string' || !DATE_RE.test(o.updated)) throw new Error('dáta: updated');
  return { visits: o.visits, extracts: o.extracts, updated: o.updated };
}
export const serializeData = (d) => JSON.stringify({ visits: d.visits, extracts: d.extracts, updated: d.updated }) + '\n';

/** 00:00 UTC dňa `date` – čas, na ktorý sa nastaví mtime/atime súboru dát (m-4), aby neprezrádzal čas posledného stiahnutia. */
export const dayStart = (date) => new Date(`${date}T00:00:00Z`);

/** Atomický zápis: dočasný súbor (fsync) + rename. mtime/atime súboru (aj priečinka) sa nastaví na 00:00 UTC dňa `updated`. */
export function saveData(dir, d) {
  const text = serializeData(d);
  parseData(text);   // nikdy nezapíše iný tvar
  const tmp = join(dir, `${DATA_FILE}.tmp`);
  const t = dayStart(d.updated);
  const fd = openSync(tmp, 'w', 0o600);
  try { writeSync(fd, text); futimesSync(fd, t, t); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, join(dir, DATA_FILE));
  try { utimesSync(dir, t, t); } catch { /* čas priečinka je iba doplnok; dáta sú zapísané */ }
}

/** Dáta zo súboru; chýbajúci súbor = nula. Poškodený súbor = chyba (neprepíše sa, počty sa nestratia). */
export function loadData(dir) {
  const p = join(dir, DATA_FILE);
  if (!existsSync(p)) return { visits: 0, extracts: 0, updated: INITIAL_UPDATED };
  return parseData(readFileSync(p, 'utf8'));
}

/**
 * Výpočet A. Uzavreté dni (dátum < dnes; deň sa uzavrie minútu po polnoci UTC) sa pripočítajú k celku v poradí
 * od najstaršieho a ich súbor sa zmaže; deň ≤ data.updated je už započítaný (napr. pád medzi zápisom a zmazaním)
 * – súbor sa iba zmaže. Otvorené dni sa počítajú priebežne a neukladajú sa. Vráti {data, live}.
 * m-3: stav sa zmení až po úspešnom zápise `counter.json`, súbor dňa sa zmaže až po ňom. Zlyhaný zápis (alebo nečitateľný deň)
 * zastaví ukladanie ďalších dní (poradie sa zachová, nič sa nepripočíta dvakrát ani nestratí); dni, ktoré sa nepodarilo
 * uložiť, ostanú v logu a do `live` sa započítajú, takže /stats.json ostáva presný. Nikdy nevyhodí výnimku z I/O.
 */
export function recompute(dataDir, logDir, data, nowMs) {
  const today = utcDate(nowMs - 60_000);
  let names = [];
  try { names = readdirSync(logDir); } catch { names = []; }
  const days = names.map((n) => LOG_FILE_RE.exec(n)).filter(Boolean).map((m) => ({ name: m[0], date: m[1] }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let live = 0, blocked = false;
  for (const { name, date } of days) {
    const p = join(logDir, name);
    if (date < today && date <= data.updated) { try { unlinkSync(p); } catch { /* zmaže sa pri ďalšom behu; už je započítaný */ } continue; }
    let n;
    try { n = countVisitsFile(p, date); } catch { blocked = true; continue; }   // nečitateľný deň: neskôr
    if (date >= today || blocked) { live += n; continue; }   // otvorený deň, alebo uzavretý, ktorý ešte nesmie predbehnúť starší
    const next = { ...data, visits: data.visits + n, updated: date };
    try { saveData(dataDir, next); } catch { blocked = true; live += n; continue; }
    data = next;                                              // až po úspešnom zápise
    try { unlinkSync(p); } catch { /* zmaže sa pri ďalšom behu; už je započítaný */ }
  }
  return { data, live };
}
