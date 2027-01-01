// Tests for cloudflare-worker/paddle-accounts.js against real SQLite (node:sqlite) and an in-memory R2.
// Run: node --test tests/paddle-accounts/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createD1 } from '../analytics/d1-shim.mjs';
import { createR2 } from './r2-shim.mjs';
import worker, { cleanIg, cleanStrava, cleanText, cleanSeason, photoType, maintain, _resetIds } from '../../cloudflare-worker/paddle-accounts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = path.join(here, '..', '..', 'cloudflare-worker', 'paddle-accounts-schema.sql');
const O = 'https://thetunatracker.com';
let env, ipN = 0;

beforeEach(() => {
  env = { DB: createD1(SCHEMA), PHOTOS: createR2(), DEV_MAIL: '1', SECRET: 's3cret', OWNER_EMAILS: 'owner@example.com', ALLOWED_HOSTS: 'thetunatracker.com' };
  globalThis.__ptMail = [];
  _resetIds();
  ipN++;
});

function call(method, p, { body, cookie, origin = O, raw, headers = {} } = {}) {
  const h = { 'CF-Connecting-IP': '203.0.113.' + (ipN % 250), ...headers };
  if (origin) h.Origin = origin;
  if (cookie) h.Cookie = cookie;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return worker.fetch(new Request(O + '/sd/paddle/api/' + p, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
}
const lastCode = to => [...globalThis.__ptMail].reverse().find(m => m.to === to && /code/.test(m.subject)).text.match(/\b(\d{6})\b/)[1];
async function signIn(email = 'pat@example.com') {
  env.DB._raw.prepare('DELETE FROM sends').run(); // tests sign in repeatedly; the 1-a-minute limit has its own test
  assert.equal((await call('POST', 'auth/start', { body: { email } })).status, 200);
  const r = await call('POST', 'auth/verify', { body: { email, code: lastCode(email.toLowerCase()) } });
  assert.equal(r.status, 200);
  const sc = r.headers.get('Set-Cookie');
  assert.match(sc, /pt_sess=[0-9a-f]{64}; Path=\/sd\/paddle; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
  return sc.split(';')[0];
}
const jpeg = () => new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1, 2, 3]).buffer;

test('health answers so the site can show Sign in', async () => {
  const j = await (await call('GET', 'health')).json();
  assert.deepEqual(j, { ok: true, v: 1, photos: true });
});

test('email code sign-in creates one account and a session', async () => {
  const c = await signIn('Pat@Example.com');
  const me = await (await call('GET', 'me', { cookie: c })).json();
  assert.equal(me.user.email, 'pat@example.com');
  assert.equal(me.user.paddler_id, null);
  const c2 = await signIn('pat@example.com');
  assert.notEqual(c, c2);
  assert.equal(env.DB._raw.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  // codes and sessions are stored hashed
  const s = env.DB._raw.prepare('SELECT hash FROM sessions').all();
  assert.ok(s.every(x => !c.includes(x.hash)));
});

test('wrong code counts down, then locks; codes expire', async () => {
  await call('POST', 'auth/start', { body: { email: 'a@b.co' } });
  const good = lastCode('a@b.co');
  const bad = good === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    const r = await call('POST', 'auth/verify', { body: { email: 'a@b.co', code: bad } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).left, 4 - i);
  }
  assert.equal((await call('POST', 'auth/verify', { body: { email: 'a@b.co', code: good } })).status, 429);
  env.DB._raw.prepare('UPDATE codes SET tries = 0, expires = 1').run();
  assert.equal((await (await call('POST', 'auth/verify', { body: { email: 'a@b.co', code: good } })).json()).error, 'expired');
});

test('a used code cannot be reused', async () => {
  await call('POST', 'auth/start', { body: { email: 'a@b.co' } });
  const code = lastCode('a@b.co');
  assert.equal((await call('POST', 'auth/verify', { body: { email: 'a@b.co', code } })).status, 200);
  assert.equal((await call('POST', 'auth/verify', { body: { email: 'a@b.co', code } })).status, 400);
});

test('rate limits: one code a minute per email', async () => {
  assert.equal((await call('POST', 'auth/start', { body: { email: 'a@b.co' } })).status, 200);
  assert.equal((await call('POST', 'auth/start', { body: { email: 'a@b.co' } })).status, 429);
  assert.equal((await call('POST', 'auth/start', { body: { email: 'not-an-email' } })).status, 400);
});

test('changes need a same-site Origin', async () => {
  assert.equal((await call('POST', 'auth/start', { body: { email: 'a@b.co' }, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', 'auth/start', { body: { email: 'a@b.co' }, origin: null })).status, 403);
  assert.equal((await call('PUT', 'me/profile', { body: {} })).status, 401);
});

test('profile: cleaned, validated, public once claimed', async () => {
  const c = await signIn();
  let r = await call('PUT', 'me/profile', { cookie: c, body: { bio: '  Catalina x3.\r\n\r\n\r\nLoves  downwinders ', home: 'Swamis', boards: '18\' Bark unlimited', ig: 'https://instagram.com/pat.paddles/', strava: 'https://www.strava.com/athletes/123456' } });
  assert.equal(r.status, 200);
  const u = (await r.json()).user;
  assert.equal(u.bio, 'Catalina x3.\n\nLoves  downwinders');
  assert.equal(u.ig, 'pat.paddles');
  assert.equal(u.strava, '123456');
  assert.equal((await (await call('GET', 'paddler/scott-clausen')).json()).paddler, null);
  assert.equal((await call('PUT', 'me/profile', { cookie: c, body: { ig: 'no spaces allowed' } })).status, 400);
  assert.equal((await call('PUT', 'me/profile', { cookie: c, body: { strava: 'x' } })).status, 400);
});

test('claim is instant, one account per page, owner emailed, undo works', async () => {
  const a = await signIn('a@b.co');
  let r = await call('POST', 'me/claim', { cookie: a, body: { paddler_id: 'scott-clausen' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user.paddler_id, 'scott-clausen');
  assert.ok(globalThis.__ptMail.some(m => m.to === 'owner@example.com' && /scott-clausen/.test(m.subject)));
  const b = await signIn('b@b.co');
  assert.equal((await call('POST', 'me/claim', { cookie: b, body: { paddler_id: 'scott-clausen' } })).status, 409);
  assert.equal((await call('POST', 'me/claim', { cookie: b, body: { paddler_id: 'Bad Id!' } })).status, 400);
  await call('PUT', 'me/profile', { cookie: a, body: { bio: 'Hi', home: 'OB' } });
  const pub = (await (await call('GET', 'paddler/scott-clausen')).json()).paddler;
  assert.deepEqual(pub, { id: 'scott-clausen', photo: null, bio: 'Hi', home: 'OB', boards: '', ig: '', strava: '' });
  assert.equal(Object.keys((await (await call('GET', 'paddlers')).json()).paddlers).length, 1);
  // a non-owner can't see the log; the owner can undo the claim
  assert.equal((await call('GET', 'admin/log', { cookie: a })).status, 403);
  const o = await signIn('owner@example.com');
  const log = (await (await call('GET', 'admin/log', { cookie: o })).json()).items;
  const cl = log.find(x => x.action === 'claim');
  assert.equal(cl.email, 'a@b.co');
  assert.equal((await call('POST', 'admin/remove', { cookie: o, body: { user_id: cl.user_id, what: 'claim' } })).status, 200);
  assert.equal((await (await call('GET', 'paddler/scott-clausen')).json()).paddler, null);
  assert.equal((await call('POST', 'me/claim', { cookie: b, body: { paddler_id: 'scott-clausen' } })).status, 200);
});

test('claims must name a real paddler when the list is reachable', async () => {
  env.PEOPLE_URL = 'https://x.test/people.json';
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ paddlers: [{ id: 'scott-clausen' }] }));
  try {
    const c = await signIn();
    assert.equal((await call('POST', 'me/claim', { cookie: c, body: { paddler_id: 'nobody-here' } })).status, 400);
    assert.equal((await call('POST', 'me/claim', { cookie: c, body: { paddler_id: 'scott-clausen' } })).status, 200);
  } finally { globalThis.fetch = real; }
});

test('photo: type sniffed, replaces the old one, served from R2, removable', async () => {
  const c = await signIn();
  assert.equal((await call('POST', 'me/photo', { cookie: c, raw: new TextEncoder().encode('<svg onload=alert(1)>').buffer, headers: { 'Content-Type': 'image/jpeg' } })).status, 400);
  let u = (await (await call('POST', 'me/photo', { cookie: c, raw: jpeg(), headers: { 'Content-Type': 'image/jpeg' } })).json()).user;
  const first = u.photo;
  assert.match(first, /^\/sd\/paddle\/api\/photo\/u\/[0-9a-f]{24}\/[0-9a-f]{16}\.jpg$/);
  u = (await (await call('POST', 'me/photo', { cookie: c, raw: jpeg(), headers: { 'Content-Type': 'image/jpeg' } })).json()).user;
  assert.notEqual(u.photo, first);
  assert.equal(env.PHOTOS._map.size, 1);
  const img = await call('GET', u.photo.replace('/sd/paddle/api/', ''));
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('Content-Type'), 'image/jpeg');
  assert.notEqual((await call('GET', 'photo/u/../../etc')).status, 200);
  assert.equal((await call('GET', 'photo/u%2F..%2Fx.jpg')).status, 404);
  const big = new Uint8Array(2 * 1024 * 1024 + 10); big.set([0xFF, 0xD8, 0xFF]);
  assert.equal((await call('POST', 'me/photo', { cookie: c, raw: big.buffer })).status, 413);
  await call('DELETE', 'me/photo', { cookie: c });
  assert.equal(env.PHOTOS._map.size, 0);
});

test('season list syncs and is cleaned', async () => {
  const c = await signIn();
  const r = await call('PUT', 'me/season', { cookie: c, body: { list: [{ race: 'the-loop-2027', dist: 'long' }, { race: 'the-loop-2027', dist: 'short' }, { race: '<x>' }, { race: 'r10-2027' }] } });
  assert.deepEqual((await r.json()).season, [{ race: 'the-loop-2027', dist: 'long' }, { race: 'r10-2027', dist: 'main' }]);
  assert.equal((await (await call('GET', 'me', { cookie: c })).json()).user.season.length, 2);
});

test('sign out ends the session; delete removes everything', async () => {
  const c = await signIn();
  await call('POST', 'me/photo', { cookie: c, raw: jpeg() });
  await call('POST', 'auth/signout', { cookie: c });
  assert.equal((await (await call('GET', 'me', { cookie: c })).json()).user, null);
  const c2 = await signIn();
  assert.equal((await call('DELETE', 'me', { cookie: c2 })).status, 200);
  assert.equal(env.DB._raw.prepare('SELECT COUNT(*) n FROM users').get().n, 0);
  assert.equal(env.PHOTOS._map.size, 0);
});

test('maintain prunes expired rows', async () => {
  await signIn();
  env.DB._raw.prepare('UPDATE sessions SET expires = 1').run();
  env.DB._raw.prepare('UPDATE sends SET ts = 1').run();
  await maintain(env);
  assert.equal(env.DB._raw.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  assert.equal(env.DB._raw.prepare('SELECT COUNT(*) n FROM sends').get().n, 0);
});

test('fails closed without its secret', async () => {
  delete env.SECRET;
  assert.equal((await call('GET', 'me')).status, 503);
  assert.equal((await call('GET', 'health')).status, 503);
});

test('helpers', () => {
  assert.equal(cleanIg('@pat_p'), 'pat_p');
  assert.equal(cleanIg(''), '');
  assert.equal(cleanStrava('987'), '987');
  assert.equal(cleanText('a\u0000b  c', 10), 'a b c');
  assert.equal(cleanSeason('x'), null);
  assert.deepEqual(photoType(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]).buffer), ['image/png', 'png']);
});
