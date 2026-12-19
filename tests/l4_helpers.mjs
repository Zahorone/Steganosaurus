// Krok L4: všetky jazyky sú live, preto poistku „neschválený jazyk sa nenasadí“ testujeme na KÓPII projektu,
// v ktorej sú live iba sk a en (web/langs.json, aplikácia v dist/ aj site/ sa postavia nanovo). Originál sa nemutuje.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, tmp, rm, copyKeys } from './helpers.mjs';

let MASTER;
function master() {
  if (MASTER) return MASTER;
  MASTER = tmp('sgorg-sken-');
  const org = join(MASTER, 'SteganosaurusOrg'), web = join(MASTER, 'SteganosaurusWeb');
  mkdirSync(org); mkdirSync(web);
  for (const n of ['web', 'scripts', 'deploy', 'counter']) cpSync(join(ROOT, n), join(org, n), { recursive: true });
  copyKeys(org);   // P1: verejné kľúče minisign (Kontakt)
  for (const n of ['src', 'i18n', 'scripts', 'dist', 'build']) cpSync(join(ROOT, 'app', n), join(web, n), { recursive: true });
  const p = join(org, 'web/langs.json');
  writeFileSync(p, readFileSync(p, 'utf8').split('\n').map((l) => (/"code": "(sk|en)"/.test(l) ? l : l.replace('"live": true', '"live": false'))).join('\n'));
  const env = { ...process.env, TARGET: 'web', LANGS_FILE: p };
  for (const k of ['APP_DIR', 'BUILD_LANGS', 'OUT', 'SITE_OUT', 'SITE_WEB', 'SITE_APP', 'SITE_NGINX', 'CSP_OUT', 'CSP_TXT']) delete env[k];
  for (const [args, cwd] of [[[join(web, 'scripts/build_app_page.sh')], web], [['scripts/build_site.sh'], org], [['deploy/gen_csp.sh'], org]]) {
    const r = spawnSync('bash', args, { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`skEnProject: ${args.join(' ')}: ${r.stderr}`);
  }
  process.on('exit', () => rm(MASTER));
  return MASTER;
}

/** Nová kópia projektu s live iba sk a en: {d, org, web, site, app}. Volajúci ju po teste zmaže (rm(d)). */
export function skEnProject() {
  const m = master(), d = tmp('sgorg-skenc-');
  cpSync(m, d, { recursive: true });
  const org = join(d, 'SteganosaurusOrg'), web = join(d, 'SteganosaurusWeb');
  return { d, org, web, site: join(org, 'site'), app: join(web, 'dist/steganosaurus-web.html') };
}
