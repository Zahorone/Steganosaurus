// Krok L2: jazyková vlna 1 – ru, zh (zjednodušená), ja, fa (RTL), všetky live: false.
// Kontrola textov programom (bod 4) pre texty stránok (web/texts) aj aplikácie (../SteganosaurusWeb/i18n), stránky BUILD_LANGS=all
// (kontakt, súkromie, počítadlo, dir), zhoda oddeľovačov tisícov build = počítadlo (L1 N-2) a odmietnutie nasadenia (bod 8).
// Kontajner (parita nginx = pickLang, 404, /_stats/<kód>) testuje docker.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, DIST_APP, sha, tmp, rm } from './helpers.mjs';
import { bash, fakeBin } from './deploy_helpers.mjs';
import { skEnProject } from './l4_helpers.mjs';
import * as C from '../counter/counter.mjs';

const NEW = ['ru', 'zh', 'ja', 'fa'];
const LANGS = JSON.parse(readFileSync(join(ROOT, 'web/langs.json'), 'utf8'));
const WEB_T = join(ROOT, 'web/texts'), APP_T = join(ROOT, 'app/i18n');
const load = (dir, c) => JSON.parse(readFileSync(join(dir, `${c}.json`), 'utf8'));
const TRANSLATION_ONLY = ['contact.replyLanguages', 'privacy.translationNote_html', 'foot.translationNote_html'];
// Texty zhodné s EN, ktoré sa neprekladajú (názvy, technické reťazce, oddeľovače čísel) – bod 4, zoznam výnimiek.
const SAME_AS_EN = {
  // Krok T2: foot.onionBrowser = „Tor Browser“ (názov programu; zh má „Tor 浏览器“).
  // Krok G1: nav.source = „GitHub“ (názov služby, vo všetkých jazykoch rovnaký).
  web: ['home.h1', 'home.stats.group', 'foot.onionBrowser', 'nav.source'],
  // Krok M6: ui.embed.profileMobile = „iPhone / iPad“ (názvy zariadení, vo všetkých jazykoch rovnaké).
  app: ['app.name', 'ui.progress.step', 'ui.embed.resultDetail', 'ui.footer.buildMark', 'fmt.decimal', 'fmt.group', 'ui.embed.profileMobile'],
};
const vars = (v) => [...v.matchAll(/\{\{[^}]*\}\}|\{[^{}]*\}|href="[^"]*"/g)].map((m) => m[0]).sort().join(' ');
const SETS = [['web', WEB_T], ['app', APP_T]];

let ALLDIR; const allSite = () => {
  if (!ALLDIR) {
    ALLDIR = tmp('sgorg-l2all-');
    const r = spawnSync('bash', ['scripts/build_site.sh'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BUILD_LANGS: 'all', SITE_OUT: join(ALLDIR, 'site') } });
    assert.equal(r.status, 0, r.stderr);
  }
  return join(ALLDIR, 'site');
};
test.after(() => { if (ALLDIR) rm(ALLDIR); });

test('L2 bod 1: langs.json – sk, en, de, ru, zh, ja, fa v tomto poradí; nové jazyky presne podľa zadania, všetky live (L4), reviewed: false okrem ja (L5-JA-b)', () => {
  assert.deepEqual(LANGS.map((l) => l.code), ['sk', 'en', 'de', 'ru', 'zh', 'ja', 'fa']);
  assert.deepEqual(LANGS.slice(3), [
    { code: 'ru', name: 'Русский', locale: 'ru_RU', dir: 'ltr', live: true, reviewed: false, match: ['ru'] },
    { code: 'zh', name: '中文（简体）', locale: 'zh_CN', dir: 'ltr', live: true, reviewed: false, match: ['zh'] },
    { code: 'ja', name: '日本語', locale: 'ja_JP', dir: 'ltr', live: true, reviewed: true, match: ['ja'] },
    { code: 'fa', name: 'فارسی', locale: 'fa_IR', dir: 'rtl', live: true, reviewed: false, match: ['fa'] },
  ]);
  assert.deepEqual(LANGS.filter((l) => l.live).map((l) => l.code), ['sk', 'en', 'de', 'ru', 'zh', 'ja', 'fa'], 'L4: všetky live');
  for (const m of ['uk', 'be', 'ko']) assert.ok(!LANGS.some((l) => l.match.includes(m)), `${m} ide na en`);
});

test('L2 bod 4: rovnaké kľúče (aj poradie ako de) a premenné ako sk, žiadny kľúč prázdny (web aj aplikácia)', () => {
  for (const [set, dir] of SETS) {
    const sk = load(dir, 'sk'), de = load(dir, 'de');
    for (const c of NEW) {
      const o = load(dir, c);
      const want = set === 'web' ? [...Object.keys(sk), ...TRANSLATION_ONLY].sort() : Object.keys(sk).sort();
      assert.deepEqual(Object.keys(o).sort(), want, `${set}/${c}: kľúče`);
      assert.deepEqual(Object.keys(o), Object.keys(de), `${set}/${c}: poradie kľúčov ako de`);
      for (const [k, v] of Object.entries(o)) {
        assert.equal(typeof v, 'string', `${set}/${c}: ${k}`);
        if (!['home.stats.group', 'fmt.group'].includes(k)) assert.ok(v.trim().length > 0, `${set}/${c}: prázdny ${k}`); else assert.ok(v.length === 1, `${set}/${c}: ${k}`);
        if (k in sk) assert.equal(vars(v), vars(sk[k]), `${set}/${c}: premenné ${k}`);
        else assert.equal(vars(v), vars(de[k]), `${set}/${c}: premenné ${k}`);
      }
    }
  }
});

test('L2 bod 4: žiadny text nie je zhodný s EN okrem zoznamu výnimiek (názvy, technické reťazce)', () => {
  const found = new Set();
  for (const [set, dir] of SETS) {
    const en = load(dir, 'en');
    for (const c of NEW) for (const [k, v] of Object.entries(load(dir, c))) {
      if (!(k in en) || v !== en[k]) continue;
      found.add(`${set}:${k}`);
      assert.ok(SAME_AS_EN[set].includes(k), `${set}/${c}: ${k} = EN „${v}“ (nie je vo výnimkách)`);
    }
  }
  console.log(`L2 výnimky zhodné s EN: ${[...found].sort().join(', ')}`);
});

test('L2 bod 4: fa – perzské ی ک (nie arabské U+064A/U+0643), západné číslice, ZWNJ v می‌…; zh/ja – žiadna ASCII bodka/čiarka hneď za CJK', () => {
  for (const [set, dir] of SETS) {
    for (const [k, v] of Object.entries(load(dir, 'fa'))) {
      assert.ok(!/[\u064A\u0643]/.test(v), `${set}/fa: arabské ي/ك v ${k}`);
      assert.ok(!/[\u06F0-\u06F9\u0660-\u0669]/.test(v), `${set}/fa: perzské/arabské číslice v ${k}`);
      assert.ok(!/(^|[\s«(])(نمی|می) [\u0600-\u06FF]/.test(v), `${set}/fa: می/نمی bez ZWNJ v ${k}`);
      assert.ok(!/"/.test(v.replace(/<[^>]*>/g, '')), `${set}/fa: ASCII úvodzovky v ${k} (patria «»)`);
    }
    const all = Object.values(load(dir, 'fa')).join(' ');
    assert.ok(all.includes('\u200C'), `${set}/fa: chýba ZWNJ`);
    for (const c of ['zh', 'ja']) for (const [k, v] of Object.entries(load(dir, c))) {
      assert.ok(!/[\u3040-\u30ff\u4e00-\u9fff][.,]/.test(v), `${set}/${c}: ASCII . alebo , za CJK znakom v ${k}: ${v}`);
    }
  }
});

// L3 (L2 M4): veľké „Вы“ uprostred vety = celé slovo a jeho tvary, nie predpona („Выберите“, „Вам“ áno, „Вамп“ nie).
const RU_CAPITAL_YOU = /[^.!?…»\s]\s+(Вы|Вас|Вам|Вами|Ваш(а|е|и|у|его|ему|ей|ею|им|ими|их|ем)?)(?![А-Яа-яЁё])/;
test('L3 bod 4: ru – „Выберите“ a iné slová na „Вы…“ nie sú vykanie; samostatné Вы/Вас/Вам/Ваш… áno', () => {
  for (const ok of ['Нажмите и Выберите файл', 'потом Вывод данных', 'это Вашингтон', 'Вы выбрали файл.', 'Готово. Вам нужен пароль.']) assert.ok(!RU_CAPITAL_YOU.test(ok), ok);
  for (const bad of ['Это Вы выбрали', 'для Вас.', 'сообщим Вам', 'с Вами', 'в Вашем браузере', 'и Ваш пароль', 'без Ваших файлов']) assert.ok(RU_CAPITAL_YOU.test(bad), bad);
});

test('L2 bod 3: ru vykanie (вы malým, bez ты) a úvodzovky «»; zh zjednodušené znaky a 您 v súkromí a kontakte; ja です・ます', () => {
  const TRAD = /[們檔碼請載隱圖這為與時裝發從個處機腦體記錄備務據儲關開數計線頁網覽點擊確認誤問題聯繫傳輸驗證選擇壓縮標籤應設內夠試護據絕過]/;
  for (const [set, dir] of SETS) {
    for (const [k, v] of Object.entries(load(dir, 'ru'))) {
      const t = v.replace(/<[^>]*>/g, '');
      assert.ok(!/(^|[^А-Яа-яЁё])(ты|тебя|тебе|твой|твоя|твои|твоё)([^А-Яа-яЁё]|$)/i.test(t), `${set}/ru: tykanie v ${k}`);
      assert.ok(!RU_CAPITAL_YOU.test(t), `${set}/ru: „Вы“ veľkým uprostred vety v ${k}`);
      assert.ok(!/["„“]/.test(t), `${set}/ru: iné úvodzovky ako «» v ${k}`);
    }
    for (const [k, v] of Object.entries(load(dir, 'zh'))) assert.ok(!TRAD.test(v), `${set}/zh: tradičný znak v ${k}: ${v}`);
    for (const [k, v] of Object.entries(load(dir, 'ja'))) assert.ok(!/(である|だ)。/.test(v), `${set}/ja: nie です・ます v ${k}`);
  }
  const zh = load(WEB_T, 'zh');
  assert.ok(['privacy.lead', 'privacy.not.send', 'contact.security.p_html'].every((k) => zh[k].includes('您')), 'zh: 您 v súkromí a kontakte');
  const ja = Object.values(load(APP_T, 'ja')).filter((v) => v.endsWith('。'));
  assert.ok(ja.length > 40 && ja.every((v) => /(です|ます|でした|ました|ません|ください)/.test(v)), 'ja: vety končia です・ます');
});

test('L2 bod 3: home.stats.group ru U+00A0, zh/ja/fa „,“; počítadlo ich prijme a jeho zoznam = zoznam buildu (L1 N-2)', () => {
  const want = { ru: '\u00a0', zh: ',', ja: ',', fa: ',' };
  for (const c of NEW) {
    const g = load(WEB_T, c)['home.stats.group'];
    assert.equal(g, want[c], c);
    assert.equal(C.formatNumber(1234567, g), `1${g}234${g}567`, c);
  }
  const src = readFileSync(join(ROOT, 'scripts/build_site.mjs'), 'utf8').match(/^const GROUP_SEPARATORS = (\[[^\n]*\]);/m);
  assert.ok(src, 'build_site.mjs: GROUP_SEPARATORS');
  assert.deepEqual(new Function(`return ${src[1]}`)(), [...C.GROUP_SEPARATORS], 'build = counter/counter.mjs');
  // aplikácia: fmt.group / fmt.decimal (ru čiarka a U+00A0, ostatné bodka a čiarka)
  for (const c of NEW) { const a = load(APP_T, c); assert.deepEqual([a['fmt.decimal'], a['fmt.group']], c === 'ru' ? [',', '\u00a0'] : ['.', ','], c); }
  // počítadlo načíta šablóny všetkých jazykov
  const t = C.loadTemplates(WEB_T);
  assert.deepEqual(Object.keys(t).sort(), LANGS.map((l) => l.code).sort());
});

test('L2 bod 3 + 8: BUILD_LANGS=all – kontakt (odpovedáme po anglicky/slovensky), súkromie končí odkazom na /en/privacy/, /_stats/<kód>, dir="rtl" iba fa', () => {
  const a = allSite();
  for (const c of NEW) {
    const t = load(WEB_T, c);
    const contact = readFileSync(join(a, `${c}/contact/index.html`), 'utf8');
    assert.ok(contact.includes(`<p>${t['contact.replyLanguages']}</p>`), `${c}: kontakt`);
    const priv = readFileSync(join(a, `${c}/privacy/index.html`), 'utf8');
    assert.match(priv, /<p class="muted">[^\n]*<a href="\/en\/privacy\/" hreflang="en" lang="en">[^<]+<\/a>[^\n]*<\/p>\s*<\/main>/, `${c}: poznámka na konci súkromia`);
    const home = readFileSync(join(a, `${c}/index.html`), 'utf8');
    assert.equal(home.match(/<!--#[^>]*-->/g).join(), `<!--# include virtual="/_stats/${c}" -->`, c);
    assert.ok(home.includes(`href="/app/?lang=${c}"`), c);
    for (const f of [`${c}/index.html`, `${c}/privacy/index.html`, `${c}/contact/index.html`, `_404/${c}.html`]) {
      const h = readFileSync(join(a, f), 'utf8');
      assert.match(h, new RegExp(`^<!doctype html>\\n<html lang="${c}"${c === 'fa' ? ' dir="rtl"' : ''}>\\n`), f);
    }
  }
  for (const f of ['index.html', 'en/index.html', 'de/index.html', '404.html', 'ru/privacy/index.html']) assert.ok(!/<html[^>]*dir=/.test(readFileSync(join(a, f), 'utf8')), `${f}: bez dir`);
  // aplikácia (all): blok i18n-langs so všetkými 7 jazykmi, fa s dir rtl, a bloky textov
  const app = readFileSync(join(a, 'app/index.html'), 'utf8');
  const L = JSON.parse(app.match(/<script id="i18n-langs" type="application\/json">\n([^\n]*)\n/)[1]);
  assert.deepEqual(L.map((l) => [l.code, l.dir]), LANGS.map((l) => [l.code, l.dir]));
  for (const c of NEW) assert.equal(app.split(`id="i18n-${c}"`).length, 2, c);
});

test('L2 bod 8: deploy.sh odmietne site/ s ktorýmkoľvek z nových jazykov (priečinok, _404) – pred ssh/rsync', { skip: 'potrebuje deploy/target.npm.env (súkromný cieľ nasadenia, nie je vo verejnom repozitári)' }, () => {
  for (const c of NEW) for (const [what, mutate] of [
    [`priečinok ${c}/`, (proj) => mkdirSync(join(proj, `site/${c}`))],
    [`_404/${c}.html`, (proj) => { mkdirSync(join(proj, 'site/_404')); writeFileSync(join(proj, `site/_404/${c}.html`), 'x'); }],
  ]) {
    const { d, org: proj, app } = skEnProject();
    mutate(proj);
    const f = fakeBin();
    const r = bash(['deploy/deploy.sh', '--yes'], { cwd: proj, input: '', env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, FAKE_LOG: f.log, FAKE_SHA: sha(readFileSync(app)), TARGET_ENV: join(proj, 'deploy/target.npm.env'), RSYNC: `${f.bin}/rsync` } });
    assert.notEqual(r.status, 0, what); assert.match(r.stderr, new RegExp(`nie je live \\(${c}\\)`), `${what}: ${r.stderr}`);
    assert.equal(readFileSync(f.log, 'utf8'), '', `${what}: ssh/rsync sa nesmie zavolať`);
    rm(d); rm(f.dir);
  }
});
