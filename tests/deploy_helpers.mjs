// Pomocné funkcie testov nasadenia (krok 05): statické kontroly nginx.conf a compose súborov (použité aj pri mutáciách).
import { readFileSync, writeFileSync, mkdirSync, cpSync, chmodSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, tmp } from './helpers.mjs';

export const DEPLOY = join(ROOT, 'deploy');
export const CSP_TXT = join(ROOT, 'app/dist/steganosaurus-web.csp.txt');
export const read = (p) => readFileSync(p, 'utf8');
export const bash = (args, opts = {}) => spawnSync('bash', args, { encoding: 'utf8', cwd: ROOT, ...opts });

export const SEC_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** Odstráni komentáre (# …) mimo úvodzoviek (v konfigurácii sa # v úvodzovkách nepoužíva). */
const strip = (s) => s.split('\n').map((l) => l.replace(/^\s*#.*$/, '').replace(/\s#\s.*$/, '')).join('\n');

/** Bloky `location …{ … }` v nginx.conf (aj s vnorenými `{}` – `if`, `limit_except`): [{head, body}]; body obsahuje vnorený text. */
export function locations(conf) {
  const out = []; const s = strip(conf); const re = /\blocation\s+((?:"[^"\n]*"|[^{;"])+?)\s*\{/g; let m;   // L1: regex v úvodzovkách môže obsahovať {2}
  while ((m = re.exec(s))) {
    let depth = 1; let i = re.lastIndex;
    while (i < s.length && depth > 0) { const c = s[i++]; if (c === '{') depth++; else if (c === '}') depth--; }
    out.push({ head: m[1].trim(), body: s.slice(re.lastIndex, i - 1) });
  }
  return out;
}

/** Problémy v nginx.conf (prázdne pole = OK). */
export function checkNginxConf(conf) {
  const p = []; const s = strip(conf);
  // log_format: povolené iba $log_date, $uri, $status (zoznam povolených).
  const lf = [...s.matchAll(/log_format\s+\S+\s+([^;]+);/g)];
  if (lf.length === 0) p.push('chýba log_format');
  for (const m of lf) for (const v of m[1].match(/\$\w+/g) ?? []) if (!['$log_date', '$uri', '$status'].includes(v)) p.push(`log_format obsahuje ${v}`);
  // premenná času v mape: iba dátum
  const md = s.match(/map\s+\$time_iso8601\s+\$log_date\s*\{([\s\S]*?)\n\s*\}/);
  if (!md || !/\\d\{4\}-\\d\\d-\\d\\d/.test(md[1])) p.push('log_date nie je iba dátum');
  // access_log: iba jeden súborový s if= a nie stdout; /api/ s access_log off
  const al = [...s.matchAll(/access_log\s+([^;]+);/g)].map((m) => m[1].trim());
  for (const a of al) {
    if (a === 'off') continue;
    if (/\/dev\/std(out|err)/.test(a)) p.push(`access_log na stdout/stderr: ${a}`);
    // Krok 07: súbor po dňoch (access-<dátum>.log), formát a podmienka bez zmeny.
    if (!/^\/var\/log\/steganosaurus\/access-\$log_date\.log stegano if=\$log_page$/.test(a)) p.push(`neočakávaný access_log: ${a}`);
  }
  // /api/ sa nelogguje účinne vďaka mape $is_api (rozhoduje pôvodná požiadavka); `access_log off` v location by po error_page neúčinkovalo.
  if (!locations(conf).some((l) => /^\/api\/$/.test(l.head))) p.push('chýba location /api/');
  const api = s.match(/map\s+\$request_uri\s+\$is_api\s*\{([\s\S]*?)\n\s*\}/);
  if (!api || !/default\s+0\s*;/.test(api[1]) || !/~\^\/api\/\s+1\s*;/.test(api[1])) p.push('mapa $is_api nezachytáva /api/');
  else if (!/~\^\/stats\\\.json\s+1\s*;/.test(api[1])) p.push('mapa $is_api nezachytáva /stats.json (chyba 502/504 je text/html)');
  const lp = s.match(/map\s+"\$is_html\$is_bot\$is_api"\s+\$log_page\s*\{([\s\S]*?)\n\s*\}/);
  const on = lp ? [...lp[1].matchAll(/"(\d+)"\s+1\s*;/g)].map((m) => m[1]) : null;
  if (!lp || !/default\s+0\s*;/.test(lp[1]) || on.join() !== '100') p.push('mapa $log_page loguje iné ako HTML bez robota a mimo /api/ (iba kľúč "100")');
  if (!/error_log\s+\/dev\/stderr\s+crit\s*;/.test(s)) p.push('error_log nie je /dev/stderr crit');
  if (!/server_tokens\s+off\s*;/.test(s)) p.push('chýba server_tokens off');
  if (!/log_not_found\s+off\s*;/.test(s)) p.push('chýba log_not_found off');
  if (!/error_page\s+404\s+\/404\.html\s*;/.test(s)) p.push('chýba error_page 404');
  if (/connect-src/.test(conf)) p.push('connect-src v nginx.conf (krok 07)');
  // UA sa smie použiť iba v mape $is_bot (nikdy v log_format)
  for (const m of s.matchAll(/\$(remote_addr|http_user_agent|http_referer|http_x_forwarded_for|time_local)\b/g)) {
    const line = s.split('\n').find((l) => l.includes(m[0])) ?? '';
    if (!(m[1] === 'http_user_agent' && /^\s*map\s+\$http_user_agent\s+\$is_bot\b/.test(line))) p.push(`použitie ${m[0]}: ${line.trim()}`);
  }
  // každé location s add_header musí vložiť headers.conf
  for (const l of locations(conf)) if (/add_header/.test(l.body) && !/include\s+\/etc\/nginx\/steganosaurus\/headers\.conf;/.test(l.body)) p.push(`location ${l.head} má add_header bez headers.conf`);
  if (!/include\s+\/etc\/nginx\/steganosaurus\/headers\.conf;/.test(s.split(/\blocation\b/)[0])) p.push('server nevkladá headers.conf');
  // ikony v koreni
  for (const f of ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png']) if (!locations(conf).some((l) => l.head === `= ${f}` && /assets\/apple-touch-icon\.png/.test(l.body))) p.push(`chýba ${f}`);
  p.push(...checkCounterNginx(conf));
  return p;
}

// L1: úvodné stránky jazykov (/<kód>/index.html) a riadok počítadla (/_stats/<kód>) sú regex location s presne dvoma písmenami.
export const HOME_LANG_LOC = '~ "^/[a-z]{2}/index\\.html$"';
export const STATS_LOC = '~ "^/_stats/[a-z]{2}$"';
/** Krok 07 (+ L1): SSI iba pre úvodné stránky, /_stats iba internal, /api/count (POST, ≤ 16 B, limit_req), /stats.json, real_ip, žiadny log. */
export function checkCounterNginx(conf) {
  const p = []; const s = strip(conf); const L = locations(conf); const loc = (h) => L.filter((l) => l.head === h);
  // SSI: presne v `= /index.html` a v úvodných stránkach jazykov (L1), nikde inde (ani na úrovni server/http)
  const ssiIn = L.filter((l) => /\bssi\s+on\s*;/.test(l.body)).map((l) => l.head).sort();
  const want = ['= /index.html', HOME_LANG_LOC].sort();
  if (ssiIn.join('|') !== want.join('|')) p.push(`ssi on v location: ${ssiIn.join(', ') || 'žiadne'} (iba ${want.join(' a ')})`);
  const outside = L.reduce((t, l) => t.replace(l.body, ''), s);
  if (/\bssi\s+on\s*;/.test(outside)) p.push('ssi on mimo location (platilo by aj pre /app/)');
  for (const h of ['= /index.html', HOME_LANG_LOC]) {
    const b = loc(h)[0]?.body ?? '';
    if (!/ssi_silent_errors\s+on;/.test(b) || !/limit_except GET \{ deny all; \}/.test(b) || !/Cache-Control "no-cache"/.test(b)) p.push(`${h}: chýba ssi_silent_errors/limit_except/no-cache`);
  }
  if (L.some((l) => /_stats/.test(l.head) && l.head !== STATS_LOC)) p.push('/_stats: iná location ako ' + STATS_LOC);
  for (const h of [STATS_LOC]) {
    const b = loc(h)[0]?.body;
    if (!b || !/^\s*internal;/m.test(b) || !/include \/etc\/nginx\/steganosaurus\/counter-proxy\.conf;/.test(b)) p.push(`${h}: chýba alebo nie je internal s proxy na počítadlo`);
    else if (!/error_page 500 502 503 504 =204 @sg_empty;/.test(b)) p.push(`${h}: chyba počítadla nevedie na prázdny riadok`);
  }
  const api = loc('= /api/count')[0]?.body;
  if (!api) p.push('chýba location = /api/count');
  else {
    if (!/if \(\$request_method != POST\) \{ return 405; \}/.test(api)) p.push('/api/count: iná metóda než POST nie je 405');
    if (!/client_max_body_size 16;/.test(api)) p.push('/api/count: telo nie je obmedzené na 16 B');
    if (!/limit_req zone=sg_count burst=\d+ nodelay;/.test(api)) p.push('/api/count: chýba limit_req');
    if (/access_log/.test(api)) p.push('/api/count: vlastný access_log');
    if (!/include \/etc\/nginx\/steganosaurus\/counter-proxy\.conf;/.test(api)) p.push('/api/count: chýba proxy na počítadlo');
    if (!/^\s*proxy_intercept_errors on;/m.test(api) || !/^\s*error_page 500 502 503 504 =204 @sg_down;/m.test(api)) p.push('/api/count: výpadok počítadla (500/502/503/504) nevedie na 204 (B-1 kroku 07a)');
    if (/error_page[^;]*\b(400|405|413|429)\b/.test(api)) p.push('/api/count: 400/405/413/429 sa nesmú meniť na 204');
  }
  const down = loc('@sg_down')[0]?.body;
  if (!down || !/^\s*return 204;/m.test(down) || /proxy_pass|access_log/.test(down)) p.push('chýba location @sg_down s `return 204;` (bez proxy a vlastného logu)');
  const st = loc('= /stats.json')[0]?.body;
  if (!st || !/add_header Cache-Control "max-age=60" always;/.test(st) || !/counter-proxy\.conf/.test(st) || !/limit_except GET/.test(st)) p.push('/stats.json: chýba GET-only proxy s Cache-Control max-age=60');
  else if (!/^\s*proxy_intercept_errors on;/m.test(st) || !/^\s*error_page 500 502 503 504 =204 @sg_down;/m.test(st)) p.push('/stats.json: výpadok počítadla (500/502/503/504) nevedie na 204 (B-1 kroku 07a)');
  if (!/limit_req_zone \$binary_remote_addr zone=sg_count:\d+[km] rate=\d+r\/m;/.test(s)) p.push('chýba limit_req_zone podľa IP (iba v pamäti)');
  if (!/limit_req_status 429;/.test(s)) p.push('limit_req_status nie je 429');
  if (!/real_ip_header X-Real-IP;/.test(s)) p.push('chýba real_ip_header X-Real-IP');
  for (const m of s.matchAll(/set_real_ip_from\s+([^;]+);/g)) if (!['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].includes(m[1].trim())) p.push(`set_real_ip_from ${m[1]} (iba súkromné siete Dockera)`);
  if (/\breal_ip_recursive\s+on/.test(s)) p.push('real_ip_recursive on');
  return p;
}

/** Krok 07: counter-proxy.conf – nič z požiadavky klienta (hlavičky) sa nepošle počítadlu. */
export function checkCounterProxy(c) {
  const p = []; const l = confLines(c);
  for (const want of ['set $sg_counter http://steganosaurus-counter:8080;', 'proxy_pass $sg_counter;', 'proxy_pass_request_headers off;', 'proxy_hide_header Set-Cookie;']) if (!l.includes(want)) p.push(`chýba ${want}`);
  if (l.some((x) => /^proxy_set_header\b/.test(x))) p.push('proxy_set_header (počítadlu sa nič z požiadavky neposiela)');
  if (/\$(remote_addr|binary_remote_addr|http_|realip_remote_addr|cookie_)/.test(l.join('\n'))) p.push('premenná klienta v proxy na počítadlo');
  return p;
}

export function checkHeadersConf(h) {
  const p = [];
  if (!/add_header Content-Security-Policy \$csp always;/.test(h)) p.push('chýba CSP');
  for (const [k, v] of Object.entries(SEC_HEADERS)) if (!h.includes(`add_header ${k} "${v}" always;`)) p.push(`chýba ${k}`);
  if (/includeSubDomains|preload/.test(h)) p.push('HSTS s includeSubDomains/preload');
  return p;
}

/** Služby compose: {meno: text bloku} (2 medzery odsadenie pod `services:`). */
export function services(y) {
  const out = {}; const lines = y.split('\n'); let cur = null, inS = false;
  for (const l of lines) {
    if (/^services:\s*$/.test(l)) { inS = true; continue; }
    if (inS && /^\S/.test(l)) { inS = false; cur = null; }
    if (!inS) continue;
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { cur = m[1]; out[cur] = ''; continue; }
    if (cur) out[cur] += l + '\n';
  }
  return out;
}
export const NODE_IMAGE = 'node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e';

/** Problémy v compose (production=true → základ compose.yaml servera: bez ports, iba interná sieť; inak lokálny). Krok 07: tri služby (init, web, počítadlo).
 *  Krok 06: sieť NPM a port 127.0.0.1:8081 pridávajú súbory režimu (checkComposeNpm, checkComposeEdge). */
export function checkCompose(y, production) {
  const p = []; const S = services(y);
  if (Object.keys(S).sort().join() !== 'steganosaurus-counter,steganosaurus-init,steganosaurus-web') return [`služby: ${Object.keys(S).join(', ')}`];
  if (/privileged|network_mode:\s*host|docker\.sock|pid:\s*host|ipc:\s*host/.test(y)) p.push('nebezpečná voľba');
  p.push(...checkWebService(S['steganosaurus-web'], production).map((x) => `web: ${x}`));
  p.push(...checkCounterService(S['steganosaurus-counter'], production).map((x) => `counter: ${x}`));
  p.push(...checkInitService(S['steganosaurus-init'], production).map((x) => `init: ${x}`));
  if (!/^networks:\n(?:.*\n)*? {2}internal:\n {4}internal: true\n/m.test(y)) p.push('sieť internal nie je internal: true');
  if (production && /NPM_NETWORK|external:\s*true/.test(y)) p.push('základ compose.yaml nesmie obsahovať sieť NPM (patrí do compose.npm.yaml)');
  return p;
}
const capAdd = (y) => { const m = y.match(/cap_add:\s*\[([^\]]*)\]/); return m ? m[1].split(',').map((x) => x.trim()).filter(Boolean).sort().join() : ''; };
const netsOf = (y) => { const m = y.match(/(?:^|\n) {4}networks:\n((?: {6}- .*\n)+)/); return m ? m[1].trim().split('\n').map((x) => x.replace(/^\s*- /, '').trim()).sort().join() : ''; };
const common = (y, p, { logging = 'none', mem: maxMem = 64 } = {}) => {
  if (!/^\s*read_only:\s*true/m.test(y)) p.push('chýba read_only');
  if (!/cap_drop:\s*\[ALL\]/.test(y)) p.push('chýba cap_drop ALL');
  if (!/no-new-privileges:true/.test(y)) p.push('chýba no-new-privileges');
  const mem = y.match(/mem_limit:\s*(\d+)m/);
  if (!mem || Number(mem[1]) > maxMem) p.push(`mem_limit chýba alebo > ${maxMem}m`);
  if (!new RegExp(`logging:\\s*\\n\\s*driver:\\s*${logging}\\b`).test(y)) p.push(`logging driver nie je ${logging}`);
};

function checkWebService(y, production) {
  const p = [];
  if (!/image:\s*nginx:[0-9.]+-alpine@sha256:[0-9a-f]{64}\s*$/m.test(y)) p.push('obraz nie je pripnutý digestom');
  const ver = y.match(/image:\s*nginx:1\.(\d+)\.\d+-alpine@/);
  if (!ver || Number(ver[1]) % 2 !== 0) p.push('obraz nginx nie je stabilná vetva (párne druhé číslo, 1.30.x)');
  common(y, p);
  if (capAdd(y) !== 'CHOWN,NET_BIND_SERVICE,SETGID,SETUID') p.push('cap_add nie je presne CHOWN, SETUID, SETGID, NET_BIND_SERVICE');
  if (/:\/usr\/share\/steganosaurus\/site(?!:ro)/.test(y.replace(/site:ro/g, 'ok'))) p.push('site/ nie je :ro');
  for (const f of ['nginx.conf', 'headers.conf', 'csp-app.conf', 'counter-proxy.conf']) if (!new RegExp(`${f.replace('.', '\\.')}:/etc/nginx/[a-z/]*${f.replace('.', '\\.')}:ro`).test(y)) p.push(`${f} nie je :ro`);
  if (!/- logs:\/var\/log\/steganosaurus\n/.test(y)) p.push('volume logov');
  if (/\/data\b/.test(y)) p.push('web vidí dáta počítadla');
  if (!/depends_on:\n\s+steganosaurus-init:\n\s+condition: service_completed_successfully/.test(y)) p.push('chýba depends_on init');
  if (netsOf(y) !== (production ? 'internal' : 'internal,local')) p.push(`siete: ${netsOf(y)}`);
  if (production) {
    if (/^\s*ports:/m.test(y)) p.push('ports: v produkčnom compose');
    if (!/restart:\s*unless-stopped/.test(y)) p.push('chýba restart unless-stopped');
  } else {
    const ports = [...y.matchAll(/^\s*-\s*"([^"\s]+:\d+)"\s*$/gm)].map((m) => m[1]);
    if (ports.join() !== '127.0.0.1:${SG_PORT:-8045}:80') p.push(`lokálny port: ${ports.join() || 'žiadny'}`);
  }
  return p;
}

/** Počítadlo: obraz Node LTS digestom, používateľ 10001:10001 (krok 06), read_only, cap_drop ALL bez cap_add, bez portu, iba interná sieť. */
function checkCounterService(y, production) {
  const p = [];
  if (!y.includes(`image: ${NODE_IMAGE}\n`)) p.push('obraz nie je node LTS pripnutý digestom');
  if (!/^\s*user:\s*"10001:10001"\s*$/m.test(y)) p.push('používateľ nie je 10001:10001 (krok 06: nie UID 1000 bežného používateľa hostiteľa)');
  if (/cap_add/.test(y)) p.push('cap_add (nesmie byť)');
  common(y, p);
  if (/ports:|expose:/.test(y)) p.push('port mimo siete compose');
  if (netsOf(y) !== 'internal') p.push(`siete: ${netsOf(y)} (iba internal)`);
  if (!y.includes('entrypoint: ["node", "--max-old-space-size=32", "/app/server.mjs"]')) p.push('entrypoint');
  if (!/group_add: \["101"\]/.test(y)) p.push('group_add 101 (čítanie logov)');
  if (!/counter:\/app:ro\n/.test(y) || !/texts:\/texts:ro\n/.test(y)) p.push('kód alebo texty nie sú :ro');
  if (!/- logs:\/logs\n/.test(y)) p.push('volume logov');
  const data = (y.match(/- (.+):\/data\n/) || [])[1];
  if (production ? data !== '${REMOTE_DIR:?nastav REMOTE_DIR v target.env}/data' : data !== 'counter-data') p.push(`dáta: ${data} (server: \${REMOTE_DIR}/data mimo releases/)`);
  if (production && !/restart:\s*unless-stopped/.test(y)) p.push('chýba restart unless-stopped');
  return p;
}

/** Init: iba chown/chmod dvoch priečinkov, bez siete, root iba s CHOWN a FOWNER, raz. */
function checkInitService(y, production) {
  const p = [];
  if (!y.includes(`image: ${NODE_IMAGE}\n`)) p.push('obraz');
  if (!y.includes('entrypoint: ["sh", "-c", "chown 101:101 /logs && chmod 0770 /logs && chown -R 10001:10001 /data && chmod 0700 /data"]')) p.push('entrypoint');
  if (!/network_mode:\s*none/.test(y)) p.push('má sieť');
  if (capAdd(y) !== 'CHOWN,DAC_READ_SEARCH,FOWNER') p.push('cap_add nie je presne CHOWN, FOWNER, DAC_READ_SEARCH');
  common(y, p);
  if (!/restart:\s*"no"/.test(y)) p.push('restart');
  if (/ports:/.test(y)) p.push('ports');
  const data = (y.match(/- (.+):\/data\n/) || [])[1];
  if (production ? data !== '${REMOTE_DIR:?nastav REMOTE_DIR v target.env}/data' : data !== 'counter-data') p.push(`dáta: ${data}`);
  return p;
}

// ---------- krok 06: súbory režimov compose.npm.yaml a compose.edge.yaml ----------
export const NGINX_IMAGE = 'nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce';

/** compose.npm.yaml: iba web v externej sieti NPM z NPM_NETWORK, nič iné. */
export function checkComposeNpm(y) {
  const p = []; const S = services(y);
  if (Object.keys(S).join() !== 'steganosaurus-web') return [`služby: ${Object.keys(S).join(', ')}`];
  if (netsOf(S['steganosaurus-web']) !== 'npm') p.push(`web: siete ${netsOf(S['steganosaurus-web'])}`);
  if (/ports:|network_mode|privileged/.test(y)) p.push('ports/network_mode/privileged v compose.npm.yaml');
  if (!/^networks:\n {2}npm:\n {4}name: \$\{NPM_NETWORK:\?[^}]*\}\n {4}external: true\n/m.test(y)) p.push('sieť npm nie je externá z NPM_NETWORK');
  return p;
}

/** compose.edge.yaml: web iba 127.0.0.1:8081 a 127.0.0.1:8082 (onion, krok O1) v sieti front (bez maškarády); edge na sieti hostiteľa; certbot pripnutý digestom. */
export function checkComposeEdge(y) {
  const p = []; const S = services(y);
  if (Object.keys(S).sort().join() !== 'steganosaurus-certbot,steganosaurus-edge,steganosaurus-web') return [`služby: ${Object.keys(S).join(', ')}`];
  const web = S['steganosaurus-web'], edge = S['steganosaurus-edge'], cb = S['steganosaurus-certbot'];
  // jediné publikované porty v celom súbore: web na 127.0.0.1:8081 (edge) a 127.0.0.1:8082 (server onion, krok O1)
  const ports = [...y.matchAll(/^\s*-\s*"?([0-9.:]+:\d+)"?\s*$/gm)].map((m) => m[1]);
  if (ports.join() !== '127.0.0.1:8081:80,127.0.0.1:8082:8082') p.push(`publikované porty: ${ports.join() || 'žiadne'} (iba 127.0.0.1:8081:80 a 127.0.0.1:8082:8082)`);
  if ((y.match(/ports:/g) ?? []).length !== 1 || !/ports:/.test(web)) p.push('ports: smie mať iba web');
  if (netsOf(web) !== 'front') p.push(`web: siete ${netsOf(web)}`);
  if (/privileged|docker\.sock|pid:\s*host|ipc:\s*host/.test(y)) p.push('nebezpečná voľba');
  // edge
  if (!edge.includes(`image: ${NGINX_IMAGE}\n`)) p.push('edge: obraz nie je ten istý pripnutý nginx 1.30.x ako web');
  if (!/^\s*network_mode:\s*host\s*$/m.test(edge)) p.push('edge: chýba network_mode host');
  if ((y.match(/network_mode:\s*host/g) ?? []).length !== 1) p.push('network_mode host smie mať iba edge');
  if (/ports:|networks:/.test(edge)) p.push('edge: ports/networks pri sieti hostiteľa');
  common(edge, p);
  if (capAdd(edge) !== 'CHOWN,NET_BIND_SERVICE,SETGID,SETUID') p.push('edge: cap_add nie je presne CHOWN, SETUID, SETGID, NET_BIND_SERVICE');
  if (!/restart:\s*unless-stopped/.test(edge)) p.push('edge: chýba restart unless-stopped');
  if (!/^\s*init:\s*true\s*$/m.test(edge)) p.push('edge: chýba init: true');
  if (!edge.includes('entrypoint: ["/bin/sh", "/etc/nginx/edge/entry.sh", "run"]')) p.push('edge: entrypoint');
  if (!/DOMAINS: \$\{DOMAINS:\?[^}]*\}/.test(edge)) p.push('edge: DOMAINS z target.env');
  if (!/^\s*ONION_HOST: \$\{ONION_HOST:-\}\s*$/m.test(edge)) p.push('edge: ONION_HOST z target.env (prázdne povolené, krok O1)');
  for (const v of ['./edge/nginx.conf:/etc/nginx/nginx.conf:ro', './edge:/etc/nginx/edge:ro', '/letsencrypt:/etc/letsencrypt:ro', '/secrets:/secrets:ro', '/edge-logs:/var/log/edge\n', 'acme-webroot:/var/www/acme:ro'])
    if (!edge.includes(v.replace('\\n', '\n'))) p.push(`edge: chýba volume ${v}`);
  if (/\/data\b|logs:\/var\/log\/steganosaurus/.test(edge)) p.push('edge vidí dáta alebo logy webu');
  // certbot
  if (!/image:\s*certbot\/certbot:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\s*$/m.test(cb)) p.push('certbot: obraz nie je pripnutý verziou a digestom');
  common(cb, p, { logging: 'local', mem: 192 });
  if (/cap_add/.test(cb)) p.push('certbot: cap_add (06 m-5: netreba žiadne)');
  if (/ports:|network_mode/.test(cb)) p.push('certbot: ports/network_mode');
  if (netsOf(cb) !== 'certbot') p.push(`certbot: siete ${netsOf(cb)}`);
  if (!/max-size: "1m"/.test(cb)) p.push('certbot: log bez malého limitu');
  if (!cb.includes('/letsencrypt:/etc/letsencrypt\n') || !cb.includes('- acme-webroot:/var/www/acme\n')) p.push('certbot: volumes');
  if (!/certbot renew --quiet/.test(cb) || !/sleep 12h/.test(cb)) p.push('certbot: obnova 2× denne');
  if (!/^ {2}front:\n {4}driver_opts:\n {6}com\.docker\.network\.bridge\.enable_ip_masquerade: "false"\n/m.test(y)) p.push('sieť front nemá vypnutú maškarádu (web by mal cestu von)');
  return p;
}

/** Falošné ssh a rsync v PATH: zaznamenajú argumenty (a stdin) do $FAKE_LOG; ssh odpovedá na sha256sum a plán rollbacku. */
export function fakeBin() {
  const dir = tmp('sgorg-fake-'); const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  const body = (name) => `#!/bin/bash
[ "\${1:-}" != --version ] || { echo "rsync  version 3.4.1  protocol version 32"; exit 0; }
{ printf '${name}'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> "$FAKE_LOG"
if [ "${name}" = rsync ]; then
  [ -z "\${FAKE_RSYNC_FAIL:-}" ] || exit 23
fi
if [ "${name}" = ssh ]; then
  if [ ! -t 0 ]; then in="$(cat)"; [ -n "$in" ] && { printf 'STDIN<<%s>>\\n' "$in" >> "$FAKE_LOG"; }; fi
  case "$*" in
    *sha256sum*) echo "$FAKE_SHA  /fake";;
    *"bash -s"*) printf 'CURRENT 20261215-120000\\nTARGET 20261214-090000\\n';;
  esac
fi
exit 0
`;
  mkdirSync(join(dir, 'bin'));
  for (const n of ['ssh', 'rsync']) { writeFileSync(join(dir, 'bin', n), body(n)); chmodSync(join(dir, 'bin', n), 0o755); }
  return { dir, log, bin: join(dir, 'bin') };
}

/** Riadky konfigurácie bez komentárov a prázdnych riadkov (na porovnanie advanced.conf a advanced-test.conf). */
export const confLines = (c) => strip(c).split('\n').map((l) => l.trim()).filter(Boolean);
export const ACCESS_LINES = ['auth_basic "Authorization required";', 'auth_basic_user_file /data/access/M;', 'proxy_set_header Authorization "";'];

/** Problémy v texte pre NPM Advanced (withAuth = advanced-test.conf s Access Listom). */
export function checkAdvanced(conf, withAuth) {
  const p = []; const loc = locations(conf).filter((l) => l.head === '/');
  if (loc.length !== 1) return ['musí byť práve jeden location /'];
  const body = loc[0].body; const first = confLines(body)[0];
  if (first !== 'if ($scheme = "http") { return 301 https://$host$request_uri; }') p.push(`location / nezačína presmerovaním http → https: ${first}`);
  if (!/access_log \/data\/logs\/proxy-host-N_access\.log proxy if=\$stegano_log;/.test(body)) p.push('chýba podmienený access_log');
  if (!/proxy_pass \$stegano_upstream;/.test(body)) p.push('chýba proxy_pass');
  // 05b (B-1): bez dočasného súboru a s chybovým logom iba od úrovne error – úspešné načítanie nesmie zapísať ani upozornenie s IP
  if (!confLines(body).includes('proxy_max_temp_file_size 0;')) p.push('chýba proxy_max_temp_file_size 0');
  if (!confLines(body).includes('error_log /data/logs/proxy-host-N_error.log error;')) p.push('chýba error_log … error v location /');
  const has = (l) => confLines(body).includes(l);
  for (const l of ACCESS_LINES.slice(0, 2)) if (has(l) !== withAuth) p.push(withAuth ? `chýba ${l}` : `nečakané ${l}`);
  // Force SSL a Cache Assets patria do NPM (vypnuté), nie do textu
  if (/force-ssl|include conf\.d\/include\/assets/.test(confLines(conf).join('\n'))) p.push('text obsahuje include NPM šablón');
  return p;
}
