// Pure helpers of web/spotview.jsx (via the built web/dist/spotview.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../web/dist/spotview.js', import.meta.url), 'utf8');
const ctx = { window: {}, React: { useState() {}, useEffect() {}, useMemo() {}, useRef() {} }, Intl, Date, Math, Map };
vm.runInNewContext(src, ctx);
const H = ctx.window.SpotView.helpers;
const hr = 3600e3;

test('interpolates between 3-hour rows, directions on the circle', () => {
  const rows = [{ ms: 0, hsM: 1, dpDeg: 350 }, { ms: 3 * hr, hsM: 2, dpDeg: 20 }];
  assert.equal(H.svInterp(rows, 0, 'hsM'), 1);
  assert.ok(Math.abs(H.svInterp(rows, hr, 'hsM') - 4 / 3) < 1e-9);
  assert.ok(Math.abs(H.svInterp(rows, 1.5 * hr, 'dpDeg', true) - 5) < 1e-9);   // through north, not via 185
  assert.equal(H.svInterp(rows, 4 * hr, 'hsM'), null);                          // past the end
});

test('no interpolation across a gap longer than 6 h', () => {
  const rows = [{ ms: 0, hsM: 1 }, { ms: 9 * hr, hsM: 2 }];
  assert.equal(H.svInterp(rows, 3 * hr, 'hsM'), null);
});

test('current: cosine easing from slack to max flood, ebb direction when negative', () => {
  const ev = [{ ms: 0, v: 0, flood: 355, ebb: 173 }, { ms: 2 * hr, v: 1.2, flood: 355, ebb: 173 }, { ms: 4 * hr, v: -0.8, flood: 355, ebb: 173 }];
  const mid = H.svCurrentAt(ev, hr);
  assert.ok(Math.abs(mid.kt - 0.6) < 1e-9);
  assert.equal(mid.toward, 355);
  const late = H.svCurrentAt(ev, 3.9 * hr);
  assert.equal(late.toward, 173);
  assert.equal(H.svCurrentAt(ev, 5 * hr), null);
});

test('observations average into hourly points, gusts keep the max', () => {
  const pts = H.svHourly([{ ms: hr - 60e3, kt: 4, gust: 6 }, { ms: hr + 60e3, kt: 6, gust: 9 }, { ms: 2 * hr, kt: 2, gust: null }]);
  assert.equal(pts.length, 2);
  assert.equal(pts[0].kt, 5);
  assert.equal(pts[0].gust, 9);
});

test('wind colour runs from green (calm) to red (strong)', () => {
  const [r0, g0] = H.svWindRgb(0), [r1, g1] = H.svWindRgb(22);
  assert.ok(g0 > r0 && r1 > g1);
});

test('current stations are bay-only: none within 2 km of Swamis, one near Ralph’s', () => {
  assert.ok(H.svNearest(H.SV_CUR, { lat: 33.0345, lon: -117.2925 }).km > 2);
  assert.ok(H.svNearest(H.SV_CUR, { lat: 32.6705, lon: -117.2333 }).km <= 2);
});
