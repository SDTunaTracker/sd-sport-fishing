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

test('finish points: 100 × (field + 1 − place) ÷ (field + 1), higher is better', () => {
  assert.equal(ppRankPts({ place: 1, field: 49 }), 98);
  assert.equal(ppRankPts({ place: 1, field: 1 }), 50);
  assert.equal(ppRankPts({ place: 9, field: 9 }), 10);
  assert.equal(ppRankPts({ place: null, field: 5 }), null);
});

test('season total adds every race; fewer than 3 races not ranked; class, season and short races kept apart', () => {
  // 'the-loop' series, 10 miles: race points = finish points
  const rows = [
    R('a', 'r1', 1, 9), R('a', 'r2', 2, 9), R('a', 'r3', 3, 9), R('a', 'r4', 9, 9),   // 90 + 80 + 70 + 10 = 250
    R('b', 'r1', 2, 9), R('b', 'r2', 1, 9), R('b', 'r3', 1, 9),                       // 80 + 90 + 90 = 260
    R('c', 'r1', 1, 9), R('c', 'r2', 1, 9),                                            // only 2: not ranked
    R('d', 'r1', 1, 9, 'Prone stock'), R('d', 'r2', 1, 9, 'Prone stock'), R('d', 'r3', 1, 9, 'Prone stock'),
    R('e', 'r1', 1, 9, 'Prone unlimited', 2), R('e', 'r2', 1, 9, 'Prone unlimited', 2), R('e', 'r3', 1, 9, 'Prone unlimited', 2),
    R('f', 'r1', 1, 9, 'Prone unlimited', 10, 2025), R('f', 'r2', 1, 9, 'Prone unlimited', 10, 2025), R('f', 'r3', 1, 9, 'Prone unlimited', 10, 2025),
  ];
  const { ranked, one } = ppRankings(rows, 2026, 'unlimited');
  assert.deepEqual([...ranked.map(x => x.pid)], ['b', 'a']);
  assert.equal(ranked[1].score, 250);                      // every race counts, worst one too
  assert.deepEqual([...one.map(x => x.pid)], ['c']);
  assert.deepEqual([...ppRankings(rows, 2026, 'stock').ranked.map(x => x.pid)], ['d']);
});

test('women table takes every board', () => {
  const rows = [R('w', 'r1', 1, 4, 'Prone stock', 10, 2026, 'women'), R('w', 'r2', 1, 4, "Prone 14'", 10, 2026, 'women'),
                R('w', 'r3', 2, 4, 'Prone unlimited', 10, 2026, 'women'), R('m', 'r1', 1, 4)];
  assert.deepEqual([...ppRankings(rows, 2026, 'women').ranked.map(x => x.pid)], ['w']);
});

test('race points: × miles ÷ 10, non-qualifiers × 0.75', () => {
  const r = (miles, series) => ({ place: 1, field: 9, dist: { miles }, raceObj: { series } });   // finish 90
  assert.equal(ppRankScore(r(10, 'the-loop')), 90);
  assert.equal(ppRankScore(r(10, 'hanohano')), 68);
  assert.equal(ppRankScore(r(32, 'catalina-classic')), 288);
  assert.equal(ppRankScore(r(4, 'hanohano')), 27);
});
