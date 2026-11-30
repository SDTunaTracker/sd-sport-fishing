// Wind blending of web/paddle-map.jsx (via the built web/dist/paddle-map.js): HRRR's 0.1°
// coastal grid inside met_grid's 0.5° box, faded at HRRR's edges and over its last hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../web/dist/paddle-map.js', import.meta.url), 'utf8');
const ctx = { window: {}, React: { useState() {}, useEffect() {}, useMemo() {}, useRef() {} }, Intl, Date, Math, Map, Promise };
vm.runInNewContext(src, ctx);
const H = ctx.window.PaddleMap.helpers;
const T0 = Date.parse('2026-11-30T16:00:00Z'), hr = 3600e3;

// uniform grids: met 5 m/s from the west (toward east, u = +5), HRRR 10 m/s from the north (v = -10)
function grid(G, n, s, d) {
  const N = G.nx * G.ny;
  return { start: new Date(T0).toISOString(), grid: G, wind: { speed: Array.from({ length: n }, () => Array(N).fill(s)), dir: Array.from({ length: n }, () => Array(N).fill(d)) } };
}
const met = grid({ nx: 9, ny: 9, lo1: -121, la1: 35, dx: 0.5, dy: 0.5 }, 72, 5, 270);
const hrrr = grid({ nx: 18, ny: 12, lo1: -118.7, la1: 33.6, dx: 0.1, dy: 0.1 }, 45, 10, 0);
function at(f, la, lo) {
  const h = f.data[0].header, j = Math.round((h.la1 - la) / h.dy), i = Math.round((lo - h.lo1) / h.dx), k = j * h.nx + i;
  return [f.data[0].data[k], f.data[1].data[k]];
}
const close = (a, b) => Math.abs(a - b) < 1e-6;

test('HRRR inside its box, the 0.5° wind outside, one 0.1° grid over the whole box', () => {
  const f = H.pmWindField(met, hrrr, T0 + 2 * hr);
  assert.equal(f.model, 'HRRR');
  assert.equal(f.data[0].header.nx, 41);
  assert.equal(f.data[0].header.ny, 41);
  const [u, v] = at(f, 32.9, -117.3);                 // La Jolla: deep inside
  assert.ok(close(u, 0) && close(v, -10));
  const [u2, v2] = at(f, 34.5, -120);                 // Point Conception side: outside
  assert.ok(close(u2, 5) && close(v2, 0));
});

test('fades in over HRRR’s outer 0.2°', () => {
  const f = H.pmWindField(met, hrrr, T0);
  const [u, v] = at(f, 33.5, -118.0);                 // 0.1° inside the north edge: half and half
  assert.ok(close(u, 2.5) && close(v, -5));
});

test('fades out over HRRR’s last 3 h, then the 0.5° wind alone, then nothing', () => {
  const last = T0 + 44 * hr;
  const mid = at(H.pmWindField(met, hrrr, last - 1.5 * hr), 32.9, -117.3);   // halfway through the fade
  assert.ok(close(mid[0], 2.5) && close(mid[1], -5));
  const end = H.pmWindField(met, hrrr, last);
  assert.equal(end.model, 'Global');
  assert.equal(H.pmWindField(met, hrrr, T0 + 50 * hr).model, 'Global');
  assert.equal(H.pmWindField(met, hrrr, T0 + 80 * hr), null);
});

test('HRRR alone when the 0.5° file is missing, and the 0.5° grid alone without HRRR', () => {
  const f = H.pmWindField(null, hrrr, T0);
  assert.equal(f.model, 'HRRR');
  assert.equal(f.data[0].header.nx, 18);
  const g = H.pmWindField(met, { error: true }, T0);
  assert.equal(g.model, 'Global');
  assert.equal(g.data[0].header.nx, 9);
});

test('pin card read: HRRR wind where it runs, else the 0.5° wind, plus the nearest swell cell', () => {
  const N = 81, sw = (v) => Array.from({ length: 72 }, () => Array(N).fill(v));
  const m = Object.assign({}, met, { swell: { height: sw(0.61), period: sw(13), dir: sw(270) } });
  const a = H.pmPointWx(m, hrrr, T0 + 2 * hr, 32.9, -117.3);          // inside HRRR: 10 m/s from the north
  assert.equal(Math.round(a.windKt), 19);
  assert.equal(Math.round(a.windFrom) % 360, 0);
  assert.equal(a.swellFt.toFixed(1), '2.0');
  const b = H.pmPointWx(m, hrrr, T0 + 2 * hr, 34.5, -120);            // outside HRRR: 5 m/s from the west
  assert.equal(Math.round(b.windKt), 10);
  assert.equal(Math.round(b.windFrom), 270);
  assert.equal(H.pmWxLine(a), '19 kt N · swell 2.0 ft 13 s');
  assert.equal(H.pmWxLine(H.pmPointWx(null, null, T0, 32.9, -117.3)), '');
});
