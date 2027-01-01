// Paddletracker accounts Worker. Its own database, photo bucket and sign-in emails; nothing is shared
// with Tuna Tracker accounts.
//
// Route (paddle-accounts-wrangler.toml): thetunatracker.com/sd/paddle/api/*
//
//   GET    health                 {ok:true}; the site shows "Sign in" only when this answers
//   POST   auth/start   {email}   emails a 6-digit code (10 minutes, 5 tries)
//   POST   auth/verify  {email, code} → session cookie pt_sess (HttpOnly, 180 days)
//   POST   auth/signout
//   GET    me                     the signed-in account, or {user:null}
//   DELETE me                     deletes the account, its sessions and its photo
//   PUT    me/profile   {bio, home, boards, ig, strava}
//   PUT    me/season    {list:[{race, dist}]}
//   POST   me/claim     {paddler_id}   instant; one account per paddler page; the owner is emailed and can undo
//   DELETE me/claim
//   POST   me/photo     raw JPEG/PNG/WebP body (the site resizes to 640 px first), max 2 MB
//   DELETE me/photo
//   GET    paddler/<id>           public extras for a claimed page (photo, bio, home, boards, ig, strava)
//   GET    paddlers               all claimed pages' public extras, keyed by paddler id
//   GET    photo/<key>            the image, from R2
//   GET    admin/log              owner only: recent claims, photos and edits
//   POST   admin/remove {user_id, what: claim|photo|profile}   owner only: undo
//
// Privacy: stores the email address, what the person puts on their page, and their season list. Sign-in
// codes and session cookies are stored only as salted SHA-256 hashes. IP addresses are used only as a
// salted, day-scoped hash for rate limits and deleted after a day.

const PREFIX = '/sd/paddle/api/';
const DAY = 864e5;
const SESSION_DAYS = 180;
const CODE_MIN = 10;
const MAX_TRIES = 5;
const MAX_JSON = 16 * 1024;
const MAX_PHOTO = 2 * 1024 * 1024;
const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

// ─── Small helpers ───────────────────────────────────────────────────────────

const enc = new TextEncoder();
async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function randHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map(x => x.toString(16).padStart(2, '0')).join('');
}
function randCode() {
  // 6 digits without modulo bias
  const a = new Uint32Array(1);
  do { crypto.getRandomValues(a); } while (a[0] >= 4294000000);
  return String(a[0] % 1000000).padStart(6, '0');
}
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}
const err = (code, status, extra) => json({ ok: false, error: code, ...(extra || {}) }, status);
const secret = env => env.SECRET;

export function cleanText(v, max, multiline) {
  if (v == null) return '';
  let s = String(v).normalize('NFC');
  s = multiline ? s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').replace(/\n{3,}/g, '\n\n')
    : s.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ');
  s = s.trim();
  return s.length > max ? s.slice(0, max).trim() : s;
}
export function cleanIg(v) {
  let s = cleanText(v, 200, false);
  if (!s) return '';
  const m = /instagram\.com\/([A-Za-z0-9._]{1,30})/i.exec(s);
  if (m) s = m[1];
  s = s.replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(s) ? s : null;
}
export function cleanStrava(v) {
  const s = cleanText(v, 200, false);
  if (!s) return '';
  const m = /strava\.com\/athletes\/(\d{1,12})/i.exec(s) || /^(\d{1,12})$/.exec(s);
  return m ? m[1] : null;
}
export function photoType(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return ['image/jpeg', 'jpg'];
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return ['image/png', 'png'];
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return ['image/webp', 'webp'];
  return null;
}
function cookieOf(req, name) {
  const c = req.headers.get('Cookie') || '';
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}
function sessionCookie(env, token, maxAge) {
  return `pt_sess=${token}; Path=/sd/paddle; HttpOnly; SameSite=Lax; Max-Age=${maxAge}` + (env.DEV_INSECURE ? '' : '; Secure');
}
function sameOrigin(req, env) {
  const o = req.headers.get('Origin');
  if (!o) return false;
  try {
    const h = new URL(o).host;
    return String(env.ALLOWED_HOSTS || 'thetunatracker.com,www.thetunatracker.com').split(',').map(s => s.trim()).includes(h);
  } catch (e) { return false; }
}
async function readJson(req) {
  const t = await req.text();
  if (t.length > MAX_JSON) return null;
  try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}
const owners = env => String(env.OWNER_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
const photoURL = key => key ? PREFIX + 'photo/' + key : null;

export function publicOf(u) {
  if (!u || !u.paddler_id) return null;
  return {
    id: u.paddler_id, photo: photoURL(u.photo), bio: u.bio || '', home: u.home || '', boards: u.boards || '',
    ig: u.ig || '', strava: u.strava || '',
  };
}
function meOf(u, env) {
  let season = [];
  try { season = u.season ? JSON.parse(u.season) : []; } catch (e) { season = []; }
  return {
    email: u.email, paddler_id: u.paddler_id || null, photo: photoURL(u.photo),
    bio: u.bio || '', home: u.home || '', boards: u.boards || '', ig: u.ig || '', strava: u.strava || '',
    season, owner: owners(env).includes(u.email),
  };
}

// ─── Email ───────────────────────────────────────────────────────────────────

export async function sendMail(env, to, subject, text, html) {
  const from = env.MAIL_FROM || 'signin@thetunatracker.com';
  const name = 'Paddletracker';
  if (env.DEV_MAIL) { (globalThis.__ptMail = globalThis.__ptMail || []).push({ to, subject, text }); return; }
  if (env.EMAIL) { await env.EMAIL.send({ from: { email: from, name }, to, subject, text, html }); return; }
  if (env.RESEND_KEY) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${name} <${from}>`, to: [to], subject, text, html }),
    });
    if (!r.ok) throw new Error('mail ' + r.status);
    return;
  }
  throw new Error('no mail sender configured');
}
function codeMail(code) {
  const text = `Your Paddletracker sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't ask for it, ignore this email.`;
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:420px;margin:0 auto;padding:24px;color:#0F3550">
<p style="margin:0 0 8px;font-size:15px">Your Paddletracker sign-in code</p>
<p style="margin:0 0 16px;font-size:34px;font-weight:700;letter-spacing:6px">${code}</p>
<p style="margin:0;font-size:13px;color:#56697a">It works for 10 minutes. If you didn't ask for it, ignore this email.</p></div>`;
  return { text, html };
}

// ─── Sessions ────────────────────────────────────────────────────────────────

async function userOf(req, env) {
  const tok = cookieOf(req, 'pt_sess');
  if (!tok || !/^[0-9a-f]{64}$/.test(tok)) return null;
  const h = await sha256(secret(env) + ':s:' + tok);
  const row = await env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires > ?')
    .bind(h, Date.now()).first();
  return row || null;
}
async function logIt(env, uid, action, detail) {
  await env.DB.prepare('INSERT INTO log (ts, user_id, action, detail) VALUES (?, ?, ?, ?)').bind(Date.now(), uid, action, detail || null).run();
}

// ─── Paddler ids (claims must name a real paddler page) ─────────────────────

let _ids = null, _idsAt = 0;
export function _resetIds() { _ids = null; _idsAt = 0; }
async function paddlerExists(env, id) {
  if (!ID_RE.test(id)) return false;
  if (!env.PEOPLE_URL) return true;
  if (!_ids || Date.now() - _idsAt > 36e5) {
    try {
      const r = await fetch(env.PEOPLE_URL, { cf: { cacheTtl: 600 } });
      const j = await r.json();
      const list = Array.isArray(j) ? j : (j.paddlers || j.people || []);
      _ids = new Set(list.map(p => String(p.id)));
      _idsAt = Date.now();
    } catch (e) {
      return true; // the list is unreachable: fall back to the id pattern rather than block claims
    }
  }
  return _ids.has(id);
}

// ─── Handlers ────────────────────────────────────────────────────────────────

async function authStart(req, env) {
  const b = await readJson(req);
  const email = b && typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email)) return err('bad_email', 400);
  const now = Date.now();
  const ip = req.headers.get('CF-Connecting-IP') || '0';
  const ipk = 'i:' + (await sha256(secret(env) + ':ip:' + ip + ':' + Math.floor(now / DAY))).slice(0, 32);
  const ek = 'e:' + email;
  const cnt = async (k, ms) => (await env.DB.prepare('SELECT COUNT(*) n FROM sends WHERE k = ? AND ts > ?').bind(k, now - ms).first('n')) || 0;
  if (await cnt(ek, 60e3) >= 1) return err('wait', 429, { retry: 60 });
  if (await cnt(ek, 36e5) >= 5 || await cnt(ipk, 36e5) >= 20) return err('too_many', 429, { retry: 3600 });
  const code = randCode();
  const hash = await sha256(secret(env) + ':c:' + email + ':' + code);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO codes (email, hash, expires, tries) VALUES (?, ?, ?, 0) ON CONFLICT(email) DO UPDATE SET hash = excluded.hash, expires = excluded.expires, tries = 0')
      .bind(email, hash, now + CODE_MIN * 6e4),
    env.DB.prepare('INSERT INTO sends (k, ts) VALUES (?, ?)').bind(ek, now),
    env.DB.prepare('INSERT INTO sends (k, ts) VALUES (?, ?)').bind(ipk, now),
  ]);
  const m = codeMail(code);
  try { await sendMail(env, email, 'Your Paddletracker code: ' + code, m.text, m.html); }
  catch (e) { console.error('mail failed', e && e.message); return err('mail_failed', 502); }
  return json({ ok: true });
}

async function authVerify(req, env) {
  const b = await readJson(req);
  const email = b && typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const code = b && typeof b.code === 'string' ? b.code.replace(/\D/g, '') : '';
  if (!EMAIL_RE.test(email) || code.length !== 6) return err('bad_code', 400);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT * FROM codes WHERE email = ?').bind(email).first();
  if (!row || row.expires < now) return err('expired', 400);
  if (row.tries >= MAX_TRIES) return err('too_many_tries', 429);
  const hash = await sha256(secret(env) + ':c:' + email + ':' + code);
  if (hash !== row.hash) {
    await env.DB.prepare('UPDATE codes SET tries = tries + 1 WHERE email = ?').bind(email).run();
    return err('wrong_code', 400, { left: Math.max(0, MAX_TRIES - row.tries - 1) });
  }
  await env.DB.prepare('DELETE FROM codes WHERE email = ?').bind(email).run();
  let u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!u) {
    const id = randHex(12);
    await env.DB.prepare('INSERT INTO users (id, email, created, updated) VALUES (?, ?, ?, ?)').bind(id, email, now, now).run();
    u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  }
  const tok = randHex(32);
  await env.DB.prepare('INSERT INTO sessions (hash, user_id, created, expires) VALUES (?, ?, ?, ?)')
    .bind(await sha256(secret(env) + ':s:' + tok), u.id, now, now + SESSION_DAYS * DAY).run();
  return json({ ok: true, user: meOf(u, env) }, 200, { 'Set-Cookie': sessionCookie(env, tok, SESSION_DAYS * 86400) });
}

async function signOut(req, env) {
  const tok = cookieOf(req, 'pt_sess');
  if (tok && /^[0-9a-f]{64}$/.test(tok)) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha256(secret(env) + ':s:' + tok)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(env, '', 0) });
}

async function deleteAccount(u, env) {
  if (u.photo && env.PHOTOS) await env.PHOTOS.delete(u.photo);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM log WHERE user_id = ?').bind(u.id),
  ]);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(env, '', 0) });
}

async function putProfile(req, u, env) {
  const b = await readJson(req);
  if (!b) return err('bad_body', 400);
  const ig = cleanIg(b.ig), strava = cleanStrava(b.strava);
  if (ig === null) return err('bad_ig', 400);
  if (strava === null) return err('bad_strava', 400);
  const p = { bio: cleanText(b.bio, 280, true), home: cleanText(b.home, 60), boards: cleanText(b.boards, 120), ig, strava };
  await env.DB.prepare('UPDATE users SET bio = ?, home = ?, boards = ?, ig = ?, strava = ?, updated = ? WHERE id = ?')
    .bind(p.bio, p.home, p.boards, p.ig, p.strava, Date.now(), u.id).run();
  if (u.paddler_id) await logIt(env, u.id, 'profile', JSON.stringify(p).slice(0, 700));
  return json({ ok: true, user: meOf({ ...u, ...p }, env) });
}

export function cleanSeason(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set(), out = [];
  for (const x of list.slice(0, 80)) {
    if (!x || typeof x.race !== 'string' || !ID_RE.test(x.race) || seen.has(x.race)) continue;
    seen.add(x.race);
    out.push({ race: x.race, dist: typeof x.dist === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(x.dist) ? x.dist : 'main' });
  }
  return out;
}
async function putSeason(req, u, env) {
  const b = await readJson(req);
  const list = b ? cleanSeason(b.list) : null;
  if (!list) return err('bad_body', 400);
  await env.DB.prepare('UPDATE users SET season = ?, updated = ? WHERE id = ?').bind(JSON.stringify(list), Date.now(), u.id).run();
  return json({ ok: true, season: list });
}

async function claim(req, u, env, ctx) {
  const b = await readJson(req);
  const pid = b && typeof b.paddler_id === 'string' ? b.paddler_id.trim() : '';
  if (!(await paddlerExists(env, pid))) return err('no_such_paddler', 400);
  if (u.paddler_id === pid) return json({ ok: true, user: meOf(u, env) });
  const other = await env.DB.prepare('SELECT id FROM users WHERE paddler_id = ?').bind(pid).first();
  if (other) return err('taken', 409);
  const now = Date.now();
  await env.DB.prepare('UPDATE users SET paddler_id = ?, claimed_at = ?, updated = ? WHERE id = ?').bind(pid, now, now, u.id).run();
  await logIt(env, u.id, 'claim', pid + (u.paddler_id ? ' (was ' + u.paddler_id + ')' : ''));
  const to = owners(env)[0];
  if (to && !env.DEV_MAIL_SKIP_OWNER) {
    const p = sendMail(env, to, 'Paddletracker: ' + pid + ' was claimed',
      `${u.email} claimed the paddler page ${pid}.\n\nhttps://thetunatracker.com/sd/paddle/paddlers/${pid}\n\nTo undo it, sign in on Paddletracker with this email and open Account → Recent changes.`)
      .catch(e => console.error('owner mail failed', e && e.message));
    if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
  }
  return json({ ok: true, user: meOf({ ...u, paddler_id: pid, claimed_at: now }, env) });
}
async function unclaim(u, env) {
  if (!u.paddler_id) return json({ ok: true, user: meOf(u, env) });
  await env.DB.prepare('UPDATE users SET paddler_id = NULL, claimed_at = NULL, updated = ? WHERE id = ?').bind(Date.now(), u.id).run();
  await logIt(env, u.id, 'unclaim', u.paddler_id);
  return json({ ok: true, user: meOf({ ...u, paddler_id: null }, env) });
}

async function putPhoto(req, u, env) {
  if (!env.PHOTOS) return err('photos_off', 503);
  const len = Number(req.headers.get('Content-Length') || 0);
  if (len > MAX_PHOTO) return err('too_big', 413);
  const buf = await req.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > MAX_PHOTO) return err(buf.byteLength ? 'too_big' : 'bad_photo', buf.byteLength ? 413 : 400);
  const t = photoType(buf);
  if (!t) return err('bad_photo', 400);
  const key = `u/${u.id}/${randHex(8)}.${t[1]}`;
  await env.PHOTOS.put(key, buf, { httpMetadata: { contentType: t[0] } });
  await env.DB.prepare('UPDATE users SET photo = ?, updated = ? WHERE id = ?').bind(key, Date.now(), u.id).run();
  if (u.photo) await env.PHOTOS.delete(u.photo);
  await logIt(env, u.id, 'photo', key);
  return json({ ok: true, user: meOf({ ...u, photo: key }, env) });
}
async function deletePhoto(u, env) {
  if (u.photo && env.PHOTOS) await env.PHOTOS.delete(u.photo);
  await env.DB.prepare('UPDATE users SET photo = NULL, updated = ? WHERE id = ?').bind(Date.now(), u.id).run();
  return json({ ok: true, user: meOf({ ...u, photo: null }, env) });
}

async function getPhoto(key, env) {
  if (!env.PHOTOS || !/^u\/[0-9a-f]{24}\/[0-9a-f]{16}\.(jpg|png|webp)$/.test(key)) return new Response('Not found', { status: 404 });
  const o = await env.PHOTOS.get(key);
  if (!o) return new Response('Not found', { status: 404 });
  const type = key.endsWith('.png') ? 'image/png' : key.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  return new Response(o.body, {
    headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" },
  });
}

async function adminLog(env) {
  const r = await env.DB.prepare(
    `SELECT l.id, l.ts, l.action, l.detail, l.user_id, u.email, u.paddler_id, u.photo FROM log l
     LEFT JOIN users u ON u.id = l.user_id ORDER BY l.ts DESC LIMIT 100`).all();
  return json({ ok: true, items: (r.results || []).map(x => ({ ...x, photo: photoURL(x.photo) })) });
}
async function adminRemove(req, env) {
  const b = await readJson(req);
  const uid = b && typeof b.user_id === 'string' ? b.user_id : '';
  const what = b && b.what;
  const u = uid && await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(uid).first();
  if (!u) return err('no_such_user', 404);
  const now = Date.now();
  if (what === 'claim') await env.DB.prepare('UPDATE users SET paddler_id = NULL, claimed_at = NULL, updated = ? WHERE id = ?').bind(now, uid).run();
  else if (what === 'photo') {
    if (u.photo && env.PHOTOS) await env.PHOTOS.delete(u.photo);
    await env.DB.prepare('UPDATE users SET photo = NULL, updated = ? WHERE id = ?').bind(now, uid).run();
  } else if (what === 'profile') await env.DB.prepare("UPDATE users SET bio = '', home = '', boards = '', ig = '', strava = '', updated = ? WHERE id = ?").bind(now, uid).run();
  else return err('bad_body', 400);
  await logIt(env, uid, 'removed', what + (what === 'claim' && u.paddler_id ? ' ' + u.paddler_id : ''));
  return json({ ok: true });
}

// Daily: drop expired sessions/codes and day-old rate-limit rows.
export async function maintain(env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now),
    env.DB.prepare('DELETE FROM codes WHERE expires < ?').bind(now - DAY),
    env.DB.prepare('DELETE FROM sends WHERE ts < ?').bind(now - DAY),
    env.DB.prepare('DELETE FROM log WHERE ts < ?').bind(now - 365 * DAY),
  ]);
}

export async function handle(req, env, ctx) {
  const url = new URL(req.url);
  if (!url.pathname.startsWith(PREFIX)) return new Response('Not found', { status: 404 });
  const path = url.pathname.slice(PREFIX.length).replace(/\/+$/, '');
  const m = req.method;
  if (!env.SECRET) return err('not_ready', 503);   // fail closed until the secret is set; the site keeps Sign in hidden
  if (m !== 'GET' && m !== 'HEAD' && !sameOrigin(req, env)) return err('bad_origin', 403);

  if (path === 'health') return json({ ok: true, v: 1, photos: !!env.PHOTOS });
  if (path.startsWith('photo/') && m === 'GET') return getPhoto(path.slice(6), env);
  if (path === 'paddlers' && m === 'GET') {
    const r = await env.DB.prepare('SELECT * FROM users WHERE paddler_id IS NOT NULL').all();
    const out = {};
    for (const u of r.results || []) out[u.paddler_id] = publicOf(u);
    return json({ ok: true, paddlers: out }, 200, { 'Cache-Control': 'public, max-age=60' });
  }
  if (path.startsWith('paddler/') && m === 'GET') {
    const id = decodeURIComponent(path.slice(8));
    if (!ID_RE.test(id)) return err('not_found', 404);
    const u = await env.DB.prepare('SELECT * FROM users WHERE paddler_id = ?').bind(id).first();
    return json({ ok: true, paddler: publicOf(u) }, 200, { 'Cache-Control': 'public, max-age=60' });
  }
  if (path === 'auth/start' && m === 'POST') return authStart(req, env);
  if (path === 'auth/verify' && m === 'POST') return authVerify(req, env);
  if (path === 'auth/signout' && m === 'POST') return signOut(req, env);

  const u = await userOf(req, env);
  if (path === 'me' && m === 'GET') return json({ ok: true, user: u ? meOf(u, env) : null });
  if (!u) return err('signed_out', 401);
  if (path === 'me' && m === 'DELETE') return deleteAccount(u, env);
  if (path === 'me/profile' && m === 'PUT') return putProfile(req, u, env);
  if (path === 'me/season' && m === 'PUT') return putSeason(req, u, env);
  if (path === 'me/claim' && m === 'POST') return claim(req, u, env, ctx);
  if (path === 'me/claim' && m === 'DELETE') return unclaim(u, env);
  if (path === 'me/photo' && m === 'POST') return putPhoto(req, u, env);
  if (path === 'me/photo' && m === 'DELETE') return deletePhoto(u, env);
  if (path.startsWith('admin/')) {
    if (!owners(env).includes(u.email)) return err('not_owner', 403);
    if (path === 'admin/log' && m === 'GET') return adminLog(env);
    if (path === 'admin/remove' && m === 'POST') return adminRemove(req, env);
  }
  return err('not_found', 404);
}

export default {
  async fetch(req, env, ctx) {
    try { return await handle(req, env, ctx); }
    catch (e) { console.error(e && e.stack || e); return err('server', 500); }
  },
  async scheduled(_ev, env, ctx) { ctx.waitUntil(maintain(env)); },
};
