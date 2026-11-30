// Closest rivals (web/paddle-paddlers.jsx ppRivals, via the built bundle).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../web/dist/paddle-paddlers.js', import.meta.url), 'utf8');
const ctx = { window: {}, React: { useState() {}, useEffect() {}, useMemo() {}, useRef() {}, Fragment: 'f' }, Intl, Date, Math, Map, Set, document: {} };
vm.runInNewContext(src, ctx);
const { ppRivals, ppWithin } = ctx.window.PaddlePaddlers;
let n = 0;
const R = (paddler, race, secs, craft = 'Prone stock', year = 2026, division = 'Stock Men') =>
  ({ paddler, race, distance: 'main', secs, craft, division, raceObj: { year }, place: null, _: n++ });

test('only same board class counts', () => {
  const rows = [R('me', 'a', 3600), R('x', 'a', 3500, 'Prone unlimited'), R('me', 'b', 3600), R('x', 'b', 3500, 'Prone unlimited')];
  assert.equal(ppRivals('me', rows, 2026).length, 0);                 // unlimited vs stock: not a fair race
  const same = [R('me', 'a', 3600), R('x', 'a', 3500), R('me', 'b', 3600), R('x', 'b', 3700)];
  const r = ppRivals('me', same, 2026);
  assert.equal(r.length, 1); assert.equal(r[0].w, 1); assert.equal(r[0].l, 1);
});

test('class missing: falls back to the same division', () => {
  const rows = [R('me', 'a', 3600, 'Prone', 2026, 'Men 18-49'), R('x', 'a', 3650, 'Prone', 2026, 'Men 18-49'),
                R('y', 'a', 3610, 'Prone', 2026, 'Women')];
  const r = ppRivals('me', rows, 2026);
  assert.deepEqual(Array.from(r, x => x.id), ['x']);
});

test('even records and close finishes rank above lopsided ones', () => {
  const rows = [];
  // even: 3–3, ~30 s apart on an hour; lopsided: 5–1, ~5 min apart
  for (let i = 0; i < 6; i++) {
    rows.push(R('me', 'r' + i, 3600), R('even', 'r' + i, i % 2 ? 3630 : 3570), R('lop', 'r' + i, i === 0 ? 3580 : 3900));
  }
  const r = ppRivals('me', rows, 2026);
  assert.deepEqual(Array.from(r, x => x.id), ['even', 'lop']);
  assert.equal(r[0].w + '–' + r[0].l, '3–3');
  assert.equal(ppWithin(r[0].gap), 'usually within 1 min');
});

test('2+ shared races rank first; 1-race rivals fill in after them up to 10', () => {
  const rows = [R('me', 'a', 3600), R('me', 'b', 3600), R('two', 'a', 3700), R('two', 'b', 3700), R('one', 'a', 3601)];
  // "one" is closer and dead even, but has a single shared race: it still ranks after "two"
  assert.deepEqual(Array.from(ppRivals('me', rows, 2026), x => x.id), ['two', 'one']);
  const many = [R('me', 'a', 3600), R('me', 'b', 3600), R('one', 'a', 3601)];
  for (let i = 0; i < 10; i++) many.push(R('t' + i, 'a', 3600 + 10 * (i + 1)), R('t' + i, 'b', 3600 - 10 * (i + 1)));
  const r = ppRivals('me', many, 2026);
  assert.equal(r.length, 10);                                          // 10 with 2+ races: no 1-race fill
  assert.ok(!r.some(x => x.id === 'one'));
});

test('a matchup keeps each shared race with both rows, the winner and the gap (positive = you ahead)', () => {
  const rows = [R('me', 'a', 3600), R('x', 'a', 3642), R('me', 'b', 3700), R('x', 'b', 3630), R('x', 'c', 3000)];
  const [x] = ppRivals('me', rows, 2026);
  assert.equal(x.races.length, 2);                                    // race c: only they raced it
  const a = x.races.find(r => r.me.race === 'a'), b = x.races.find(r => r.me.race === 'b');
  assert.equal(a.res, 1); assert.equal(a.gap, 42);                    // you won by 0:42 → "them +0:42"
  assert.equal(b.res, -1); assert.equal(b.gap, -70);                  // they won by 1:10 → "you +1:10"
  assert.equal(a.them.secs, 3642);
});
