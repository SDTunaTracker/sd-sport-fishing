// Season rankings (web/paddle-paddlers.jsx ppRankings, via the built bundle).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../web/dist/paddle-paddlers.js', import.meta.url), 'utf8');
const ctx = { window: {}, React: { useState() {}, useEffect() {}, useMemo() {}, useRef() {}, Fragment: 'f' }, Intl, Date, Math, Map, Set, document: {} };
vm.runInNewContext(src, ctx);
const { ppRankings, ppRankPts, ppRankScore } = ctx.window.PaddlePaddlers;
const R = (paddler, race, place, field, craft = 'Prone unlimited', miles = 10, year = 2026, gender = 'men') =>
  ({ paddler, race, distance: 'main', place, field, craft, division: '', dist: { miles }, raceObj: { year, name: race, series: 'the-loop' }, date: `${year}-0${race.length}-01`,
     div: { gender } });

test('El Morro points: 100 × place ÷ field, lower is better', () => {
  assert.equal(ppRankPts({ place: 1, field: 50 }), 2);
  assert.equal(ppRankPts({ place: 5, field: 5 }), 100);
  assert.equal(ppRankPts({ place: null, field: 5 }), null);
});

test('race score × 10 ÷ miles, qualifiers only (matches El Morro’s 2024 sheet: Loop 1st of 54 = 1.9)', () => {
  const r = (place, field, miles, series) => ({ place, field, dist: { miles }, raceObj: { series } });
  assert.equal(ppRankScore(r(1, 54, 10, 'the-loop')), 1.9);
  assert.equal(ppRankScore(r(1, 10, 20, 'rock-2-rock')), 5);
  assert.equal(ppRankScore(r(1, 10, 10, 'hanohano')), null);       // not a qualifier: doesn't count
});

test('best 3 added up; fewer than 3 not ranked; class, season and short races kept apart', () => {
  const rows = [
    R('a', 'r1', 1, 10), R('a', 'r2', 2, 10), R('a', 'r3', 3, 10), R('a', 'r4', 9, 10),   // 10 + 20 + 30, 90 dropped
    R('b', 'r1', 2, 10), R('b', 'r2', 1, 10), R('b', 'r3', 1, 10),                        // 40
    R('c', 'r1', 1, 10), R('c', 'r2', 1, 10),                                             // only 2: not ranked
    R('d', 'r1', 1, 10, 'Prone stock'), R('d', 'r2', 1, 10, 'Prone stock'), R('d', 'r3', 1, 10, 'Prone stock'),
    R('e', 'r1', 1, 10, 'Prone unlimited', 2), R('e', 'r2', 1, 10, 'Prone unlimited', 2), R('e', 'r3', 1, 10, 'Prone unlimited', 2),
    R('f', 'r1', 1, 10, 'Prone unlimited', 10, 2025), R('f', 'r2', 1, 10, 'Prone unlimited', 10, 2025), R('f', 'r3', 1, 10, 'Prone unlimited', 10, 2025),
  ];
  const { ranked, one } = ppRankings(rows, 2026, 'unlimited');
  assert.deepEqual([...ranked.map(x => x.pid)], ['b', 'a']);
  assert.equal(ranked[1].score, 60);
  assert.deepEqual([...one.map(x => x.pid)], ['c']);
  assert.deepEqual([...ppRankings(rows, 2026, 'stock').ranked.map(x => x.pid)], ['d']);
});

test('women table takes every board', () => {
  const rows = [R('w', 'r1', 1, 4, 'Prone stock', 10, 2026, 'women'), R('w', 'r2', 1, 4, "Prone 14'", 10, 2026, 'women'),
                R('w', 'r3', 2, 4, 'Prone unlimited', 10, 2026, 'women'), R('m', 'r1', 1, 4)];
  assert.deepEqual([...ppRankings(rows, 2026, 'women').ranked.map(x => x.pid)], ['w']);
});
