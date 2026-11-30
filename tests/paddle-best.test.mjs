// Best race of the year (web/paddle-paddlers.jsx ppBestByYear, via the built bundle).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../web/dist/paddle-paddlers.js', import.meta.url), 'utf8');
const ctx = { window: {}, React: { useState() {}, useEffect() {}, useMemo() {}, useRef() {}, Fragment: 'f' }, Intl, Date, Math, Map, Set, document: {} };
vm.runInNewContext(src, ctx);
const best = ctx.window.PaddlePaddlers.ppBestByYear;
const r = (race, year, place, field, div = { gender: 'men', board: 'stock', age: 'none' }) => ({ race, place, field, div, raceObj: { year, name: race } });

test('smallest place/field wins; ties go to the bigger field; fields under 3 ignored', () => {
  const b = best([r('a', 2026, 3, 15), r('b', 2026, 1, 2), r('c', 2026, 2, 12), r('d', 2026, 1, 6), r('e', 2025, 5, 10)]);
  assert.equal(b[2026].r.race, 'c');            // 2/12 = 1/6 → bigger field (12) wins; 1/2 has < 3 finishers
  assert.equal(b[2025].r.race, 'e');
  assert.equal(best([r('x', 2026, 1, 2)])[2026], undefined);
});

test('a result whose gender or board is unknown is not a best race', () => {
  const b = best([r('known', 2026, 5, 10), r('unknown', 2026, 1, 20, { gender: null, board: 'stock', age: 'none' })]);
  assert.equal(b[2026].r.race, 'known');
});
