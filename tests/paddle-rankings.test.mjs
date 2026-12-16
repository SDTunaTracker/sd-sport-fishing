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

test('race points: 100 × (field − place + 1) ÷ field, winner 100, higher is better', () => {
  assert.equal(ppRankPts({ place: 1, field: 5 }), 100);
  assert.equal(ppRankPts({ place: 1, field: 93 }), 100);
  assert.equal(ppRankPts({ place: 5, field: 5 }), 20);
  assert.equal(ppRankPts({ place: 2, field: 4 }), 75);
  assert.equal(ppRankPts({ place: null, field: 5 }), null);
});

test('Catalina counts 1.25× (a big-qualifier win is 100), or not at all when left out; non-qualifiers never count', () => {
  const r = (place, field, series) => ({ place, field, dist: { miles: 10 }, raceObj: { series } });
  assert.equal(ppRankScore(r(1, 10, 'the-loop')), 100);
  assert.equal(ppRankScore(r(1, 10, 'catalina-classic')), 125);
  assert.equal(ppRankScore(r(1, 10, 'catalina-classic'), false), null);
  assert.equal(ppRankScore(r(1, 10, 'hanohano')), null);
  assert.equal(ppRankScore(r(1, 1, 'r10')), 80);                    // fewer than 5 finishers: 80%
  assert.equal(ppRankScore(r(2, 4, 'r10')), 60);
  assert.equal(ppRankScore(r(1, 5, 'r10')), 100);
  assert.equal(ppRankScore(r(1, 10, 'r10'), true, 0.5), 50);          // a race half the size of the biggest
  assert.equal(ppRankScore(r(1, 10, 'catalina-classic'), true, 0.9), 112.5);
});

test('average of best 3; a missing race counts 0; class, season and short races kept apart', () => {
  const rows = [
    R('a', 'r1', 1, 10), R('a', 'r2', 2, 10), R('a', 'r3', 3, 10), R('a', 'r4', 9, 10),   // best 3: (100 + 90 + 80) / 3
    R('b', 'r1', 2, 10), R('b', 'r2', 1, 10), R('b', 'r3', 1, 10),                        // (90 + 100 + 100) / 3
    R('c', 'r1', 1, 10), R('c', 'r2', 1, 10),                                             // (100 + 100 + 0) / 3
    R('d', 'r1', 1, 10, 'Prone stock'), R('d', 'r2', 1, 10, 'Prone stock'), R('d', 'r3', 1, 10, 'Prone stock'),
    R('e', 'r1', 1, 10, 'Prone unlimited', 2), R('e', 'r2', 1, 10, 'Prone unlimited', 2), R('e', 'r3', 1, 10, 'Prone unlimited', 2),
    R('f', 'r1', 1, 10, 'Prone unlimited', 10, 2025), R('f', 'r2', 1, 10, 'Prone unlimited', 10, 2025), R('f', 'r3', 1, 10, 'Prone unlimited', 10, 2025),
  ];
  const { ranked, full } = ppRankings(rows, 2026, 'unlimited');
  assert.deepEqual([...ranked.map(x => x.pid)], ['b', 'a', 'c']);
  // tiny test races (under 10 prone finishers) carry the ×0.5 turnout tier
  assert.equal(ranked[0].score, 48.3);
  assert.equal(ranked[1].score, 45);
  assert.equal(ranked[2].score, 33.3);
  assert.deepEqual([...full.map(x => x.pid)], ['b', 'a']);          // champions need 3+ races
  assert.deepEqual([...ppRankings(rows, 2026, 'stock').ranked.map(x => x.pid)], ['d']);
});

test('women table takes every board', () => {
  const rows = [R('w', 'r1', 1, 4, 'Prone stock', 10, 2026, 'women'), R('w', 'r2', 1, 4, "Prone 14'", 10, 2026, 'women'),
                R('w', 'r3', 2, 4, 'Prone unlimited', 10, 2026, 'women'), R('m', 'r1', 1, 4)];
  assert.deepEqual([...ppRankings(rows, 2026, 'women').ranked.map(x => x.pid)], ['w']);
  assert.deepEqual([...ppRankings(rows, 2026, 'stock').ranked.map(x => x.pid)], []);   // women stay out of the board tables
});

test('power rankings: last 12 months, movement since the latest race, rookies', () => {
  const { ppPower } = ctx.window.PaddlePaddlers;
  const X = (paddler, race, date, place, field) => ({ paddler, race, distance: 'main', place, field, craft: 'Prone unlimited', division: '',
    dist: { miles: 10 }, raceObj: { year: +date.slice(0, 4), name: race, series: race }, date, div: { gender: 'men' } });
  const rows = [
    X('a', 'r1', '2026-03-01', 1, 4), X('b', 'r1', '2026-03-01', 2, 4), X('c', 'r1', '2026-03-01', 3, 4), X('d', 'r1', '2026-03-01', 4, 4),
    X('d', 'r2', '2026-06-01', 1, 4), X('c', 'r2', '2026-06-01', 2, 4), X('a', 'r2', '2026-06-01', 3, 4), X('b', 'r2', '2026-06-01', 4, 4),
    X('a', 'old', '2024-06-01', 1, 4),                                  // outside the window; makes 'a' not a rookie
  ];
  const P = ppPower(rows, 'unlimited', '2026-12-15');
  assert.equal(P.last, '2026-06-01');
  const by = Object.fromEntries(P.list.map(x => [x.pid, x]));
  assert.equal(by.d.move > 0, true);                                    // d won the latest race and climbed
  assert.equal(by.a.rookie, false);
  assert.equal(by.d.rookie, true);
});

test('season runs January to the Catalina Classic: later results in that year do not count', () => {
  const S = (paddler, series, date, place) => ({ paddler, race: series + date, distance: 'main', place, field: 10, craft: 'Prone unlimited', division: '',
    dist: { miles: 10 }, raceObj: { year: 2026, name: series, series }, date, div: { gender: 'men' } });
  const rows = [S('a', 'the-loop', '2026-06-01', 1), S('a', 'catalina-classic', '2026-08-30', 1), S('a', 'r10', '2026-10-01', 1),
                S('b', 'the-loop', '2026-06-01', 2)];
  const { ranked, end } = ppRankings(rows, 2026, 'unlimited', true);
  assert.equal(end, '2026-08-30');
  assert.equal(ranked.find(x => x.pid === 'a').n, 2);                 // the October race is off-season
});

test('classes: age divisions merge into the board class by time; age tables take only known ages', () => {
  const { ppRankings, ppTabLabel, ppAgeBracket, ppInfo } = ctx.window.PaddlePaddlers;
  const T = (paddler, race, secs, place, field, division, age, year = 2026) => ({ paddler, race, distance: 'main', place, field, secs, time: String(secs),
    craft: 'Prone unlimited', division, dist: { miles: 10 }, raceObj: { year, name: race, series: 'the-loop' }, date: `${year}-05-01`,
    div: { gender: 'men', board: 'unlimited', age } });
  const rows = [
    T('open1', 'r1', 3600, 1, 2, 'Unlimited Men', 'none'), T('open2', 'r1', 3900, 2, 2, 'Unlimited Men', 'none'),
    T('m50', 'r1', 3700, 1, 1, 'Unlimited Men 50+', '50+'),                     // won the 50+ division, 2nd in the class
    T('m60', 'r0', 4000, 1, 1, 'Unlimited Men 50+', '50+', 2015),               // 50+ in 2015 → at least 61 in 2026
  ];
  const open = ppRankings(rows, 2026, 'men-unlimited-0', true).ranked;
  assert.deepEqual([...open.map(x => x.pid)], ['open1', 'm50', 'open2']);
  const won = open.find(x => x.pid === 'm50').rs[0];
  assert.equal(won.place, 2); assert.equal(won.field, 3); assert.equal(won.divPlace, 1);
  assert.deepEqual([...ppRankings(rows, 2026, 'men-unlimited-50', true).ranked.map(x => x.pid)], ['m50']);
  const info = ppInfo(rows);
  assert.equal(ppAgeBracket(info, 'm60', 2026), 60);
  assert.equal(ppAgeBracket(info, 'm50', 2026), 50);
  assert.equal(ppAgeBracket(info, 'open1', 2026), 0);
  assert.equal(ppTabLabel('women-14-50'), 'Women’s 14\' 50+');
  assert.equal(ppTabLabel('unlimited'), 'Men’s Unlimited');
});

test('turnout tiers: bigger races count more, in season standings and power', () => {
  const { ppRankTier, ppPowerTier, ppTurnX } = ctx.window.PaddlePaddlers;
  const r = series => ({ raceObj: { series } });
  assert.deepEqual([156, 100, 99, 50, 42, 25, 22, 10, 3].map(n => Math.round(100 * ppTurnX(n)) / 100), [1, 1, 0.92, 0.92, 0.83, 0.83, 0.67, 0.67, 0.5]);
  assert.equal(ppRankTier(r('the-loop'), 156), 1);
  assert.equal(ppRankTier(r('paddle-laguna'), 22), 0.8 / 1.2);
  assert.equal(ppRankTier(r('catalina-classic'), 154), 1);   // the final keeps its own ×1.25
  assert.equal(ppRankScore({ place: 1, field: 10, dist: { miles: 10 }, raceObj: { series: 'the-loop' } }, true, ppRankTier(r('the-loop'), 140)), 100);   // a win at a 100+ race is 100
  assert.equal(ppPowerTier(r('catalina-classic'), 154), 1);
  assert.equal(ppPowerTier(r('tahoe-downwind'), 5), 0.5);
});

test('fewer than 3 races: missing races count as zero', () => {
  const rows = [R('a', 'r1', 1, 10), R('a', 'r22', 1, 10), R('b', 'r1', 2, 10), R('b', 'r22', 2, 10), R('b', 'r333', 2, 10)];
  rows.forEach(x => { x.raceObj.series = 'the-loop'; });
  const t = ppRankings(rows, 2026, 'men-unlimited-0', true).ranked;
  const a = t.find(x => x.pid === 'a'), b = t.find(x => x.pid === 'b');
  assert.equal(a.score, 33.3);  // two wins (×0.5 tiny-race tier = 50 each), third race counts 0
  assert.equal(b.score, 45);    // three 2nds of 10, ×0.5
  assert.ok(b.score > a.score);
});

test('distance edge: 15+ mi ×1.1, under 8 mi ×0.9, Catalina takes none on top of its ×1.25', () => {
  const { ppLenX } = ctx.window.PaddlePaddlers;
  const r = (miles, series = 'the-loop') => ({ place: 1, field: 10, dist: { miles }, raceObj: { series } });
  assert.equal(ppLenX(r(22.2, 'rock-2-rock')), 1.1);
  assert.equal(ppLenX(r(11)), 1);
  assert.equal(ppLenX(r(4, 'lifeguard-lap')), 0.9);
  assert.equal(ppLenX(r(32, 'catalina-classic')), 1);
  assert.equal(ppRankScore(r(15, 'nac-el-morro')), 110);
  assert.equal(ppRankScore(r(32, 'catalina-classic')), 125);
});
