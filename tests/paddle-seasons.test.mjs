// Several seasons picked at once (web/paddle-paddlers.jsx, via the built bundle).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../web/dist/paddle-paddlers.js', import.meta.url), 'utf8');
const ctx = { window: {}, React: { useState() {}, useEffect() {}, useMemo() {}, useRef() {}, Fragment: 'f' }, Intl, Date, Math, Map, Set, document: {} };
vm.runInNewContext(src, ctx);
const { ppRivals, ppSelLabel, ppBestOf, ppSeasonChange } = ctx.window.PaddlePaddlers;
const div = { gender: 'men', board: 'stock', age: 'none' };
const R = (paddler, race, secs, year, extra = {}) => Object.assign({ paddler, race, distance: 'main', secs, craft: 'Prone stock', div, raceObj: { year, name: race } }, extra);

test('labels: consecutive years as a range, others listed', () => {
  assert.equal(ppSelLabel([2026]), '2026');
  assert.equal(ppSelLabel([2026, 2025]), '2025–2026');
  assert.equal(ppSelLabel([2026, 2024]), '2024, 2026');
  assert.equal(ppSelLabel([2026, 2025, 2023, 2021, 2020]), '2020–2021, 2023, 2025–2026');
});

test('rivals use the union of the picked seasons', () => {
  const rows = [R('me', 'a25', 3600, 2025), R('x', 'a25', 3610, 2025),
                R('me', 'a26', 3600, 2026), R('x', 'a26', 3590, 2026), R('y', 'a26', 3620, 2026),
                R('me', 'a24', 3600, 2024), R('z', 'a24', 3600, 2024)];
  const both = ppRivals('me', rows, 2026, [2026, 2025]);
  const x = both.find(r => r.id === 'x');
  assert.equal(x.n, 2); assert.equal(x.w + '–' + x.l, '1–1');               // a 2025 and a 2026 race
  assert.ok(!both.some(r => r.id === 'z'));                                   // 2024 not picked
  assert.deepEqual(Array.from(ppRivals('me', rows, 2026, [2026]), r => r.id).sort(), ['x', 'y']);
});

test('best race across picked seasons: smallest place/field, ties to the bigger field, year kept', () => {
  const rows = [R('me', 'h25', 3600, 2025, { place: 2, field: 10 }), R('me', 'h26', 3600, 2026, { place: 3, field: 12 }),
                R('me', 'l26', 3600, 2026, { place: 1, field: 5 })];
  const b = ppBestOf(rows, [2026, 2025]);
  assert.equal(b.r.race, 'h25'); assert.equal(b.year, 2025); assert.equal(b.multi, true);
  assert.equal(ppBestOf(rows, [2026]).r.race, 'l26');                          // 2026 only: 1/5 beats 3/12
});

test('most improved compares the latest picked season with the one before it', () => {
  const rows = [{ adj: 600, raceObj: { year: 2024 } }, { adj: 660, raceObj: { year: 2025 } }, { adj: 594, raceObj: { year: 2026 } }];
  assert.equal(Math.round(100 * ppSeasonChange(rows, 2026)), -10);           // 2026 vs 2025: 10% faster
  assert.equal(Math.round(100 * ppSeasonChange(rows, 2025)), 10);            // 2025 vs 2024: 10% slower
  assert.equal(ppSeasonChange(rows, 2024), null);                              // nothing before 2024
});
