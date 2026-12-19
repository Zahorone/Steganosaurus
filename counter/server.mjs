// Kontajner steganosaurus-counter (krok 07): HTTP server iba v internej sieti compose (port 8080), Node bez knižníc.
//   POST /api/count   – telo presne „op=extract“ → 204 (extracts + 1, uložené); iné telo → 400; iná metóda → 405.
//   GET  /stats.json  – {"visits":N,"extracts":N,"updated":"RRRR-MM-DD"} (visits vrátane dneška, updated = dnes UTC).
//   GET  /_stats/<kód> – hotový riadok HTML pre SSI úvodnej stránky (text home.stats z texts/<kód>.json, escapovaný; L1: každý jazyk
//                      so súborom textov, oddeľovač tisícov home.stats.group). Iný kód → 404.
// Výpočet A pri štarte, každých 10 min a na SIGHUP. Pri bežnej prevádzke nič nepíše na stdout ani stderr.
// Neukladá a nečíta IP, User-Agent, hlavičky ani čas (okrem dátumu uzavretého dňa); hlavičky požiadavky sa neprezerajú.
// Premenné (testy): PORT (8080), DATA_DIR (/data), LOG_DIR (/logs), TEXTS_DIR (/texts).
import { createServer } from 'node:http';
import { OP_EXTRACT, MAX_BODY, utcDate, statsLine, loadTemplates, loadData, saveData, recompute } from './counter.mjs';

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || '/data';
const LOG_DIR = process.env.LOG_DIR || '/logs';
const TEXTS_DIR = process.env.TEXTS_DIR || '/texts';
const INTERVAL_MS = 10 * 60 * 1000;

// Chyba pri štarte (poškodené dáta, zlé texty) = koniec s kódom 1 bez výpisu; Docker reštartuje, SSI ostane prázdne.
let templates, data, live = 0;
try {
  templates = loadTemplates(TEXTS_DIR);
  data = loadData(DATA_DIR);
} catch { process.exit(1); }

function runA() {
  try { ({ data, live } = recompute(DATA_DIR, LOG_DIR, data, Date.now())); } catch { /* ďalší beh */ }
}
runA();
setInterval(runA, INTERVAL_MS).unref();
process.on('SIGHUP', runA);

const stats = () => ({ visits: data.visits + live, extracts: data.extracts, updated: utcDate(Date.now()) });

function send(res, status, body = '', type = null, extra = {}) {
  const b = Buffer.from(body, 'utf8');
  const h = { 'Content-Length': b.length, ...extra };   // bezpečnostné hlavičky pridáva nginx (headers.conf)
  if (type) h['Content-Type'] = type;
  res.writeHead(status, h);
  res.end(b);
}

function countExtract(req, res) {
  const chunks = []; let size = 0, over = false;
  req.on('data', (c) => {
    if (over) return;
    size += c.length;
    if (size > MAX_BODY) { over = true; send(res, 400, '', null, { Connection: 'close' }); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    if (over) return;
    if (!Buffer.concat(chunks).equals(OP_EXTRACT)) return send(res, 400);
    const next = { ...data, extracts: data.extracts + 1 };
    try { saveData(DATA_DIR, next); } catch { return send(res, 503); }
    data = next;
    send(res, 204);
  });
  req.on('error', () => {});
}

const server = createServer({ requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 8192 }, (req, res) => {
  try {
    const url = req.url;
    if (url === '/api/count') {
      if (req.method !== 'POST') return send(res, 405, '', null, { Allow: 'POST' });
      return countExtract(req, res);
    }
    const get = req.method === 'GET' || req.method === 'HEAD';
    if (url === '/stats.json') {
      if (!get) return send(res, 405, '', null, { Allow: 'GET, HEAD' });
      return send(res, 200, JSON.stringify(stats()), 'application/json');
    }
    const m = /^\/_stats\/([a-z]{2})$/.exec(url || '');
    if (m && Object.hasOwn(templates, m[1])) {
      if (!get) return send(res, 405, '', null, { Allow: 'GET, HEAD' });
      const s = stats(), tl = templates[m[1]];
      return send(res, 200, statsLine(tl.template, tl.group, s.visits, s.extracts), 'text/html; charset=utf-8');
    }
    send(res, 404);
  } catch { try { send(res, 500); } catch { /* spojenie už nie je */ } }
});
server.on('clientError', (e, socket) => { try { socket.destroy(); } catch { /* nič */ } });
server.listen(PORT, '0.0.0.0');

const stop = () => { server.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('uncaughtException', () => process.exit(1));
