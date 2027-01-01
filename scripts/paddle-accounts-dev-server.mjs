// Local preview of Paddletracker accounts, with no Cloudflare account.
//
//   node scripts/paddle-accounts-dev-server.mjs [--port 8790] [--upstream http://127.0.0.1:8765] [--owner you@example.com]
//
// /sd/paddle/api/* runs the real cloudflare-worker/paddle-accounts.js on an in-memory SQLite D1 and an
// in-memory R2. Sign-in codes are printed here (and listed at /__dev/mail) instead of emailed. Every other
// path is proxied to the local site server (scripts/serve.ps1, or any static server of web/). Dev only.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createD1 } from '../tests/analytics/d1-shim.mjs';
import { createR2 } from '../tests/paddle-accounts/r2-shim.mjs';
import worker from '../cloudflare-worker/paddle-accounts.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const port = Number(arg('--port', 8790));
const upstream = arg('--upstream', 'http://127.0.0.1:8765');
const env = {
  DB: createD1(path.join(root, 'cloudflare-worker', 'paddle-accounts-schema.sql')),
  PHOTOS: args.includes('--no-photos') ? undefined : createR2(),
  DEV_MAIL: '1', DEV_INSECURE: '1', SECRET: 'dev', OWNER_EMAILS: arg('--owner', 'owner@example.com'),
  ALLOWED_HOSTS: `localhost:${port},127.0.0.1:${port}`,
};
globalThis.__ptMail = [];
const origPush = globalThis.__ptMail.push.bind(globalThis.__ptMail);
globalThis.__ptMail.push = m => { console.log(`[mail to ${m.to}] ${m.subject}`); return origPush(m); };

// A browser that navigates away mid-request can trip Node's HTTP internals; keep the dev server up.
process.on('uncaughtException', e => console.error('[dev server]', e && e.message));

http.createServer(async (req, res) => {
  req.on('error', () => {}); res.on('error', () => {});
  const url = new URL(req.url, `http://${req.headers.host}`);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  if (url.pathname === '/__dev/mail') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(globalThis.__ptMail)); return; }
  if (url.pathname.startsWith('/sd/paddle/api/')) {
    const r = await worker.fetch(new Request(url.href, { method: req.method, headers: req.headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body }), env, { waitUntil() {} });
    const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
    res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer())); return;
  }
  let r;
  try { r = await fetch(upstream + url.pathname + url.search, { method: req.method, headers: { accept: req.headers.accept || '*/*' }, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body, redirect: 'manual' }); }
  catch (e) { res.writeHead(502); res.end('Site server not reachable at ' + upstream); return; }
  const h = {}; r.headers.forEach((v, k) => { if (!/^(content-encoding|content-length|transfer-encoding|connection)$/i.test(k)) h[k] = v; });
  res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`Paddletracker accounts dev server: http://localhost:${port}/sd/paddle  (site from ${upstream})`));
