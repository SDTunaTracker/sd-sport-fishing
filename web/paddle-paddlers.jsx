// Paddle Tracker: paddler index and profiles (/sd/surf/races/paddlers, /sd/surf/races/paddler-<id>).
//
// Data: /api/v1/paddle_people.json, built by `python -m src.paddle.results build` from
// hand-entered files (PaddleGuru forbids scraping). Only paddlers the owner listed;
// hidden paddlers are removed before the file is written. Pages are noindex.
// Uses helpers from paddle-races.jsx (window.PaddleRacesKit). CSS prefix pr-.
const { useState: usePpState, useEffect: usePpEffect, useMemo: usePpMemo } = React;

function ppNoindex() {
  usePpEffect(() => {
    const m = document.createElement('meta');
    m.name = 'robots'; m.content = 'noindex, nofollow'; m.setAttribute('data-pp', '1');
    document.head.appendChild(m);
    return () => m.remove();
  }, []);
}

function ppSecs(t) {
  if (!t) return null;
  const p = t.split(':').map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}
function ppFmt(s, signed) {
  if (s == null) return '';
  const neg = s < 0; s = Math.round(Math.abs(s));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  const body = (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(x).padStart(2, '0');
  return (signed ? (neg ? '−' : '+') : '') + body;
}
// Plain numbers (owner, 2026-11-30: easy to read, not too many numbers): pace to the nearest 5 s,
// predicted finishes without seconds, one trend word.
function ppPace5(s) { return s ? ppFmt(Math.round(s / 5) * 5) : '—'; }
function ppClock(s) { const m = Math.round(s / 60); return m < 60 ? m + ' min' : Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); }
function ppRange(lo, hi) {
  const a = Math.round(lo / 60), b = Math.round(hi / 60);
  return b < 60 ? a + '–' + b + ' min' : (a < 60 ? a + ' min' : ppClock(lo)) + '–' + ppClock(hi);
}
function ppAvg(xs) { return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null; }
function PpTrendTag({ yoy }) {
  if (yoy == null) return <span className="pr-muted">—</span>;
  const t = yoy < -0.02 ? ['up', '↑', 'faster'] : yoy > 0.02 ? ['down', '↓', 'slower'] : ['flat', '→', 'steady'];
  return <span className={`pp-tt pp-tt-${t[0]}`} title={`${Math.abs(Math.round(100 * yoy))}% ${yoy < 0 ? 'faster' : 'slower'} than the season before`}>{t[1]} {t[2]}</span>;
}
function ppPct(r) {
  if (!r.place || !r.field) return null;
  return r.field === 1 ? 100 : Math.round(100 * (r.field - r.place) / (r.field - 1));
}
// Seasons = the race's calendar year (the SoCal season runs Jan–Aug).
function ppSeasons(rows) { return [...new Set(rows.map(r => r.raceObj.year).filter(Boolean))].sort((a, b) => b - a); }
function ppSeasonChange(rs, season) {            // adjusted pace this season vs the one before (null if either is missing)
  const a = ppAvg(rs.filter(r => r.adj && r.raceObj.year === season).map(r => r.adj));
  const b = ppAvg(rs.filter(r => r.adj && r.raceObj.year === season - 1).map(r => r.adj));
  return a && b ? a / b - 1 : null;
}
// Several seasons can be picked; stats use the union of the picked years.
function ppSelLabel(sel) {                       // [2026, 2025, 2023] → "2023, 2025–2026"
  const ys = sel.slice().sort((x, y) => x - y), out = [];
  for (let i = 0; i < ys.length; i++) {
    let j = i;
    while (j + 1 < ys.length && ys[j + 1] === ys[j] + 1) j++;
    out.push(j > i ? ys[i] + '–' + ys[j] : String(ys[i]));
    i = j;
  }
  return out.join(', ');
}
function ppInSel(sel, y) { return sel.includes(y); }
// best race across the picked seasons: smallest place/field, ties to the bigger field
function ppBestOf(rows, sel) {
  const by = ppBestByYear(rows);
  return sel.map(y => by[y] && Object.assign({ year: y, multi: sel.length > 1 }, by[y])).filter(Boolean)
    .sort((p, q) => p.f - q.f || q.r.field - p.r.field)[0] || null;
}
// the picked seasons live in the URL (?seasons=2025,2026) and carry over between paddler and group pages
let _ppSel = null;
function ppSelFromUrl() {
  try {
    const v = new URLSearchParams(window.location.search).get('seasons');
    return v ? v.split(',').map(Number).filter(n => n > 1900 && n < 2100) : null;
  } catch (e) { return null; }
}
function ppWriteSel(picked, seasons) {   // ?seasons=2025,2026 on the visible page; none for the default (latest only)
  try {
    const q = new URLSearchParams(window.location.search);
    q.delete('seasons');
    const def = picked.length === 1 && picked[0] === seasons[0];
    const search = [q.toString(), def ? '' : 'seasons=' + picked.slice().sort().join(',')].filter(Boolean).join('&');
    const next = window.location.pathname + (search ? '?' + search : '') + window.location.hash;
    if (next !== window.location.pathname + window.location.search + window.location.hash) window.history.replaceState(window.history.state, '', next);
  } catch (e) { /* no URL API: selection still works on the page */ }
}
function usePpSeasons(seasons) {
  const [raw, setRaw] = usePpState(() => _ppSel || ppSelFromUrl());   // latest pick this visit wins; the URL on a fresh load
  const [home] = usePpState(() => window.location.pathname);   // kept-alive pages stay mounted while hidden
  const [back, setBack] = usePpState(0);
  const sel = (raw || []).filter(y => seasons.includes(y));
  // one season or all of them (a mixed pick from an older link keeps its latest season)
  const picked = !sel.length ? seasons.slice(0, 1) : sel.length === 1 || sel.length >= seasons.length ? sel : [Math.max(...sel)];
  const mine = () => window.location.pathname === home;
  usePpEffect(() => {
    if (seasons.length && mine()) { _ppSel = picked; ppWriteSel(picked, seasons); }
  }, [picked.join(','), seasons.length, back]);
  usePpEffect(() => {
    const onSel = e => { if (!mine()) setRaw(e.detail); };      // picked on another page: follow it
    const onPop = () => { if (mine() && _ppSel) { setRaw(_ppSel.slice()); setBack(n => n + 1); } };   // back here: latest pick wins over the old URL
    window.addEventListener('pp-seasons', onSel);
    window.addEventListener('popstate', onPop);
    return () => { window.removeEventListener('pp-seasons', onSel); window.removeEventListener('popstate', onPop); };
  }, []);
  const set = cur => {
    _ppSel = cur;
    setRaw(cur);
    try { window.dispatchEvent(new CustomEvent('pp-seasons', { detail: cur })); } catch (e) { /* old browser */ }
  };
  const toggle = y => set([y]);                                  // single select: a year, or All
  return [picked.slice().sort((x, y) => y - x), toggle, () => set(seasons.slice())];
}
function PpSeasonPicker({ seasons, sel, toggle, all }) {
  if (seasons.length < 2) return null;
  const every = seasons.every(y => sel.includes(y));
  return (
    <div className="pr-tabs pp-season" role="radiogroup" aria-label="Season">
      <button type="button" role="radio" aria-checked={every} className={`pr-tab${every ? ' on' : ''}`} onClick={all}>All</button>
      {seasons.map(y => { const on = !every && sel.includes(y); return <button key={y} type="button" role="radio" aria-checked={on}
        className={`pr-tab${on ? ' on' : ''}`} onClick={() => toggle(y)}>{y}</button>; })}
    </div>
  );
}

// Prone only (owner): the filter offers the three board classes; "Prone" = class not given.
const PP_PRONE = ['Prone stock', "Prone 14'", 'Prone unlimited', 'Prone'];
const PP_CLASSES = [['Prone stock', 'Stock'], ["Prone 14'", "14'"], ['Prone unlimited', 'Unlimited']];

// One row per result with race, distance, seconds, percentile, pace and conditions joined in.
function ppRows(people, races, cond) {
  const byRace = {};
  (races.races || []).forEach(r => { byRace[r.id] = r; });
  return (people.results || []).filter(r => PP_PRONE.includes(r.craft)).map(r => {
    const race = byRace[r.race] || { name: r.race, distances: [] };
    const dist = (race.distances || []).find(d => d.id === r.distance) || null;
    const secs = ppSecs(r.time);
    const c = cond && cond.races && cond.races[r.race] && cond.races[r.race][r.distance];
    return Object.assign({}, r, {
      raceObj: race, dist, secs, pct: ppPct(r),
      pace: secs && dist && dist.miles ? secs / dist.miles : null,
      cond: c || null, key: race.series + '|' + (r.distance || ''), date: race.date || String(race.year || ''),
    });
  }).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

function PpIndex({ people, races, cond, groups, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  ppNoindex();
  const [q, setQ] = usePpState('');
  const [craft, setCraft] = usePpState('');
  const [series, setSeries] = usePpState('');
  const [all, setAll] = usePpState(false);
  const [tab, setTab] = usePpClass();
  const today = new Date().toISOString().slice(0, 10);
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  usePpEffect(() => {
    if (window.__setPageMeta) window.__setPageMeta({ title: 'Prone Paddleboard Racers: Results & Rankings', desc: 'Every prone paddleboard racer in Southern California: results, power rankings, pace and rivals.' });
  }, []);
  const seriesOpts = usePpMemo(() => {
    const m = {};
    rows.forEach(r => { m[r.raceObj.series] = r.raceObj.name; });
    return Object.entries(m).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  // power rank in every class, for the leaderboard and the badges on each row
  const power = usePpMemo(() => {
    const by = {};
    PP_OPEN_TABS.forEach(k => {
      const t = ppTab(k), l = (t.g === 'women' ? 'W ' : '') + PP_BOARDS.find(x => x[0] === t.b)[1];
      ppPowerTable(rows, k, today).forEach((x, i) => { if (!by[x.pid] || i + 1 < by[x.pid].rank) by[x.pid] = { rank: i + 1, label: l }; });
    });
    return { by };
  }, [rows, today]);
  const byPid = usePpMemo(() => {
    const m = {};
    rows.forEach(r => { (m[r.paddler] = m[r.paddler] || []).push(r); });
    Object.values(m).forEach(rs => rs.sort((a, b) => (b.date || '').localeCompare(a.date || '')));
    return m;
  }, [rows]);
  const list = (people.paddlers || []).filter(p => !p.crew).map(p => {
    const mine = byPid[p.id] || [];
    return { p, mine, crafts: [...new Set(mine.map(r => r.craft))] };
  }).filter(x => (!q || x.p.name.toLowerCase().includes(q.toLowerCase()))
    && (!craft || x.crafts.includes(craft))
    && (!series || x.mine.some(r => r.raceObj.series === series)))
    .sort((a, b) => a.p.name.localeCompare(b.p.name));
  const PP_RECENT = 10;
  const filtered = !!(q || craft || series);
  const pl = x => (x.mine[0] && x.mine[0].place) || 999;
  const shown = filtered || all ? list : list.slice().sort((a, b) => ((b.mine[0] && b.mine[0].date) || '').localeCompare((a.mine[0] && a.mine[0].date) || '') || pl(a) - pl(b)).slice(0, PP_RECENT);
  const nRes = rows.length;
  const cls = r => (ppRankWomen(r) ? 'Women' : (PP_CLASSES.find(c => c[0] === r.craft) || [0, r.craft])[1]);
  const sub = mine => {
    if (!mine.length) return 'No results yet';
    const last = mine[0], n = new Set(mine.map(r => r.race)).size;
    return (last.place ? ppOrd(last.place) + ' at ' : '') + ppShortRace(last.raceObj.name) + ' ’' + String(last.raceObj.year || '').slice(2)
      + (n > 1 ? ', ' + n + ' races' : '');
  };
  const top = usePpMemo(() => ppPowerTable(rows, tab, today).slice(0, 10), [rows, tab, today]);
  const names = usePpMemo(() => Object.fromEntries((people.paddlers || []).map(p => [p.id, p.name])), [people]);
  return (
    <div className="pr-wrap">
      <h1 className="pr-title">Paddlers</h1>
      <p className="pr-muted pr-small">{list.length.toLocaleString()} prone racers and {nRes.toLocaleString()} results, back to 1955</p>
      <label className="pp-find">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
        <input type="search" placeholder="Find a paddler" value={q} onChange={e => setQ(e.target.value)} aria-label="Search paddlers"/>
      </label>
      <div className="pr-filters pp-filters">
        <select className="pr-input" value={craft} onChange={e => setCraft(e.target.value)} aria-label="Division">
          <option value="">All boards</option>
          {PP_CLASSES.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
        </select>
        <select className="pr-input" value={series} onChange={e => setSeries(e.target.value)} aria-label="Race">
          <option value="">All races</option>
          {seriesOpts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      {groups && (groups.groups || []).length > 0 && (
        <p className="pp-groups"><span className="pp-groups-k">Crews</span>{groups.groups.map(g => <K.PrLink key={g.id} className="pr-chip pp-gchip" hrefFor={hrefFor} go={go} id={'group-' + g.id}>{g.name.replace(/^The /, '')}</K.PrLink>)}</p>
      )}

      {!filtered && !all && (
        <section className="hx-card pp-top" aria-labelledby="pp-top-h">
          <div className="hx-sec-h"><h2 id="pp-top-h">Top paddlers</h2><K.PrLink className="hx-more" hrefFor={hrefFor} go={go} id="power">Top 100 →</K.PrLink></div>
          <PpClassPicker value={tab} onChange={setTab} compact/>
          {!top.length && <p className="pr-muted pr-small">No ranked {ppTabLabel(tab)} paddlers in the last 12 months.</p>}
          <ol className="hx-board">
            {top.map((x, i) => (
              <li key={x.pid}>
                <span className="hx-rk">{i + 1}</span>
                <K.PrLink className="hx-who" hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}>{K.PrAvatar && <K.PrAvatar id={x.pid} name={names[x.pid]} size={28}/>}<span>{names[x.pid]}</span></K.PrLink>
                <span className="pp-top-n">{x.n} {x.n === 1 ? 'race' : 'races'}</span>
                <b className="hx-pts">{x.score.toFixed(1)}</b>
              </li>
            ))}
          </ol>
        </section>
      )}

      <h2 className="pr-h2 pp-list-h">{filtered ? `${list.length.toLocaleString()} ${list.length === 1 ? 'match' : 'matches'}` : all ? 'All paddlers' : 'Recent finishers'}</h2>
      <ul className="pr-list">
        {shown.map(({ p, mine }) => {
          const pw = power.by[p.id];
          return (
            <li key={p.id}>
              <K.PrLink className="pr-row pr-row-pp pr-row-av pp-idx-row" hrefFor={hrefFor} go={go} id={'paddler-' + p.id}>
                {K.PrAvatar && <K.PrAvatar id={p.id} name={p.name} size={40}/>}
                <span className="pr-row-main">
                  <span className="pr-row-name">{p.name}</span>
                  <span className="pr-row-sub">{sub(mine)}</span>
                </span>
                {pw && pw.rank <= 50 ? <span className="pp-badge" title={`Power ranking, ${pw.label}`}><b>#{pw.rank}</b><i>{pw.label}</i></span> : <span/>}
              </K.PrLink>
            </li>
          );
        })}
      </ul>
      {!filtered && !all && list.length > shown.length && (
        <button type="button" className="pr-btn-more" onClick={() => setAll(true)}>Show all {list.length.toLocaleString()} paddlers</button>
      )}
      {!list.length && <p className="pr-muted">{(people.paddlers || []).length ? 'No paddlers match.' : 'No paddlers listed yet.'}</p>}
      <p className="pr-foot"><a href={people.remove}>Remove my profile</a></p>
    </div>
  );
}

// Organisers' division names, tidied for display: `12' Prone "stock" Men` → `12' Stock Men`.
function ppDivName(k) {
  const t = String(k || '').replace(/"([^"]*)"/g, (m, x) => x.charAt(0).toUpperCase() + x.slice(1))
    .replace(/\s*\bProne\b\s*/gi, ' ').replace(/\s+/g, ' ').trim();
  return t || k;
}

// Simple SVG: percentile by race date (0–100, higher is better).
function PpPctChart({ rows }) {
  const pts = rows.filter(r => r.pct != null && r.raceObj.date).slice().reverse();
  if (pts.length < 2) return null;
  const W = 600, H = 150, L = 34, R = 10, T = 10, B = 24;
  const t0 = Date.parse(pts[0].raceObj.date), t1 = Date.parse(pts[pts.length - 1].raceObj.date) || t0 + 1;
  const x = d => L + (W - L - R) * (t1 === t0 ? 0.5 : (Date.parse(d) - t0) / (t1 - t0));
  const y = p => T + (H - T - B) * (1 - p / 100);
  return (
    <svg className="pr-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Placing percentile by race">
      {[0, 50, 100].map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="pr-grid"/><text x={L - 6} y={y(v) + 4} className="pr-ax" textAnchor="end">{v}%</text></g>)}
      <polyline className="pr-line" points={pts.map(r => x(r.raceObj.date) + ',' + y(r.pct)).join(' ')}/>
      {pts.map((r, i) => <circle key={i} className="pr-pt" cx={x(r.raceObj.date)} cy={y(r.pct)} r="4"><title>{r.raceObj.name} {r.raceObj.year}: {r.pct}%</title></circle>)}
      <text x={L} y={H - 6} className="pr-ax">{pts[0].raceObj.year}</text>
      <text x={W - R} y={H - 6} className="pr-ax" textAnchor="end">{pts[pts.length - 1].raceObj.year}</text>
    </svg>
  );
}

function PpYoY({ rows, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const groups = {};
  rows.filter(r => r.secs).forEach(r => { (groups[r.key] = groups[r.key] || []).push(r); });
  const multi = Object.values(groups).filter(g => g.length > 1);
  if (!multi.length) return <p className="pr-muted pr-small">Shows once the same race has times from two or more years.</p>;
  return multi.map(g => {
    const yrs = g.slice().sort((a, b) => (a.raceObj.year || 0) - (b.raceObj.year || 0));
    const max = Math.max(...yrs.map(r => r.secs));
    return (
      <div key={yrs[0].key} className="pr-yoy">
        <div className="pr-yoy-h">{yrs[0].raceObj.name}{yrs[0].dist && yrs[0].dist.label !== yrs[0].raceObj.name ? ', ' + yrs[0].dist.label : ''}</div>
        {yrs.map((r, i) => {
          const prev = yrs[i - 1];
          const d = prev ? r.secs - prev.secs : null;
          return (
            <div key={r.race} className="pr-yoy-row">
              <K.PrLink className="pr-yoy-yr" hrefFor={hrefFor} go={go} id={r.race}>{r.raceObj.year}</K.PrLink>
              <span className="pr-yoy-bar"><i style={{ width: (100 * r.secs / max) + '%' }}/></span>
              <span className="pr-yoy-t">{ppFmt(r.secs)}{d != null && <small className={d < 0 ? 'pr-faster' : 'pr-slower'}> {ppFmt(d, true)}</small>}</span>
              <span className="pr-yoy-c">{r.cond ? r.cond.reason.split(';')[0] : ''}</span>
            </div>
          );
        })}
      </div>
    );
  });
}

// Closest rivals (top 10, "More" to 20). A shared race counts only when both raced the same board class (stock, 14',
// unlimited) at the same race and distance; with no class given, the same division. Ranked by how
// even the record is, how close the finishes usually are (gap as a share of finish time), and a
// little by recent (last two seasons) and more shared races.
// Comparable = same gender, board (stock / 14' / unlimited) AND the race's age group, all known
// (src/paddle/divisions.py fills r.div). An age-group entry never meets an open one; results whose
// gender or board can't be told are left out.
function ppClassKey(r) {
  const d = r.div;
  return d && d.gender && d.board && d.age ? d.gender + '|' + d.board + '|' + d.age : null;
}
const PP_BOARD = { stock: 'Stock', '14': "14'", unlimited: 'Unlimited' };
// "Unlimited Men 19–49" from the parsed division (age shown only when the race had age groups)
function ppDivLabel(r) {
  const d = r.div;
  if (!d || !d.board || !d.gender) return r.division || r.craft || '';
  const age = d.age && !['none', 'open'].includes(d.age) ? ' ' + d.age.replace('-', '–') : d.age === 'open' ? ' Open' : '';
  return PP_BOARD[d.board] + ' ' + (d.gender === 'men' ? 'Men' : 'Women') + age;
}
// any: head-to-head mode. Every race both finished counts, whatever class each raced (by finish
// time; places only when they were in the same division).
function ppRivals(meId, rows, thisYear, season, any) {
  const byRace = {};
  rows.forEach(r => { (byRace[r.race + '|' + r.distance] = byRace[r.race + '|' + r.distance] || []).push(r); });
  const acc = {};
  rows.filter(r => r.paddler === meId && (season == null || (Array.isArray(season) ? season.includes(r.raceObj.year) : r.raceObj.year === season))).forEach(a => {
    const ka = ppClassKey(a);
    if (!ka && !any) return;
    (byRace[a.race + '|' + a.distance] || []).forEach(b => {
      const same = !!ka && ppClassKey(b) === ka;
      if (b.paddler === meId || (!same && !any)) return;
      let res = 0, gap = null, share = null;
      if (a.secs && b.secs) {
        res = Math.sign(b.secs - a.secs); gap = Math.abs(a.secs - b.secs); share = gap / Math.min(a.secs, b.secs);
      } else if (a.place && b.place && a.division && a.division === b.division) {
        res = Math.sign(b.place - a.place);
      } else return;
      const x = acc[b.paddler] = acc[b.paddler] || { id: b.paddler, w: 0, l: 0, n: 0, nSame: 0, gaps: [], shares: [], recent: 0, races: [] };
      x.n++; if (same) x.nSame++; if (res > 0) x.w++; else if (res < 0) x.l++;
      x.races.push({ me: a, them: b, res, same, gap: a.secs && b.secs ? b.secs - a.secs : null });   // gap > 0: you were ahead
      if (gap != null) { x.gaps.push(gap); x.shares.push(share); }
      if ((a.raceObj.year || 0) >= thisYear - 1) x.recent++;
    });
  });
  const med = xs => { const s = xs.slice().sort((p, q) => p - q); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
  const scoreOf = x => {
    const even = 1 - Math.abs(x.w - x.l) / x.n;
    const ms = med(x.shares);
    const close = ms == null ? 0.5 : Math.exp(-ms / 0.03);           // 3% apart → 0.37
    const score = 0.45 * even + 0.35 * close + 0.1 * (x.recent / x.n) + 0.1 * Math.min(x.n, 6) / 6;
    return Object.assign(x, { gap: med(x.gaps), score });
  };
  const rank = xs => xs.map(scoreOf).sort((p, q) => q.score - p.score || q.n - p.n || p.id.localeCompare(q.id));
  // 2+ shared races first; if that's fewer than PP_RIVALS_TOP, 1-race rivals fill in after them
  const all = Object.values(acc);
  if (season != null) return rank(all);                 // picked seasons: 1-race rivals count; ranked by evenness and gap
  const two = rank(all.filter(x => x.n >= 2));
  return two.length >= PP_RIVALS_TOP ? two : two.concat(rank(all.filter(x => x.n < 2)));
}
const PP_RIVALS_TOP = 10, PP_RIVALS_MAX = 20, PP_RIVALS_SHOW = 5;   // 5 on the page, the rest under More
function ppWithin(secs) {
  if (secs == null) return '';
  if (secs < 30) return 'usually within 30 sec';
  if (secs < 60) return 'usually within 1 min';
  return 'usually within ' + Math.ceil(secs / 60) + ' min';
}
function PpRivalRaces({ x, name, meName, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const races = x.races.slice().sort((p, q) => (q.me.raceObj.date || '').localeCompare(p.me.raceObj.date || ''));
  const pl = r => r.place ? ppOrd(r.place) + (r.field ? ' of ' + r.field : '') : '';
  const cls = r => r.div && PP_BOARD[r.div.board] ? PP_BOARD[r.div.board] + (r.div.gender === 'women' ? ' W' : '') : (r.division || '');
  return (
    <div className="pp-riv" id={'pp-riv-' + x.id}>
      <ul className="pp-riv-list">
        {races.map(({ me, them, res, gap, same }) => (
          <li key={me.race + me.distance}>
            <div className="pp-riv-race">
              <K.PrLink hrefFor={hrefFor} go={go} id={me.race}>{me.raceObj.name} {me.raceObj.year}</K.PrLink>
              {me.dist && me.dist.label && me.dist.label !== me.raceObj.name && <small>{me.dist.label}</small>}
            </div>
            <div className={`pp-riv-side${res > 0 ? ' pp-win' : ''}`}><i>{meName ? meName.split(' ')[0] : 'You'}</i><b>{me.time || '—'}</b><small>{pl(me)}{same === false ? ', ' + cls(me) : ''}</small></div>
            <div className={`pp-riv-side${res < 0 ? ' pp-win' : ''}`}><i>{name.split(' ')[0]}</i><b>{them.time || '—'}</b><small>{pl(them)}{same === false ? ', ' + cls(them) : ''}</small></div>
            <div className="pp-riv-gap">{gap == null ? (res > 0 ? (meName ? meName.split(' ')[0] : 'You') + ' placed ahead' : res < 0 ? name.split(' ')[0] + ' placed ahead' : 'tied')
              : gap === 0 ? 'Dead even' : gap > 0 ? (meName ? meName.split(' ')[0] : 'You') + ' by ' + ppFmt(gap) : name.split(' ')[0] + ' by ' + ppFmt(-gap)}</div>
          </li>
        ))}
      </ul>
      <p className="pp-riv-foot">
        <b>{x.w}–{x.l}</b>{x.w + x.l < x.n ? ' (' + (x.n - x.w - x.l) + ' tied)' : ''}{x.gap != null ? ', ' + ppWithin(x.gap) : ''}.
        {' '}<K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + x.id}>See {name.split(' ')[0]}'s profile</K.PrLink>
      </p>
    </div>
  );
}
// One line on the profile: record against the closest rivals, how many you're ahead of, the
// closest, and a trend only when the latest season and the seasons before each have 3+ shared races.
// One line for the season: record against the closest rivals, how many you're ahead of, the closest.
function ppRivalSummary(all) {
  const top = all.slice(0, PP_RIVALS_TOP);
  if (top.length < 3) return null;
  const w = top.reduce((t, x) => t + x.w, 0), l = top.reduce((t, x) => t + x.l, 0);
  return { w, l, ahead: top.filter(x => x.w > x.l).length, of: top.length, closest: top[0] };
}
// Head-to-head against anyone (all time): pick a paddler, get the record and every shared race.
function PpVs({ me, rows, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const [q, setQ] = usePpState('');
  const [vs, setVs] = usePpState(null);
  const names = usePpMemo(() => { const n = {}; (people.paddlers || []).forEach(p => { if (!p.crew) n[p.id] = p.name; }); return n; }, [people]);
  const year = Number((K.prToday ? K.prToday() : new Date().toISOString()).slice(0, 4));
  const all = usePpMemo(() => ppRivals(me.id, rows.filter(r => names[r.paddler]), year, null, true), [me.id, rows, names]);
  const met = usePpMemo(() => { const m = {}; all.forEach(x => { m[x.id] = x; }); return m; }, [all]);
  const ql = q.trim().toLowerCase();
  const matches = ql.length >= 2 ? Object.keys(names).filter(id => id !== me.id && names[id].toLowerCase().includes(ql))
    .sort((a, b) => (met[b] ? met[b].n : 0) - (met[a] ? met[a].n : 0) || names[a].localeCompare(names[b])).slice(0, 6) : [];
  const x = vs ? met[vs] : null;
  return (
    <section className="pr-group pp-vs" aria-labelledby="pp-vs-h">
      <h2 className="pr-h2" id="pp-vs-h">Head-to-head</h2>
      {!vs ? <>
        <label className="pp-find pp-find-sm">
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
          <input type="search" placeholder={'Compare ' + me.name.split(' ')[0] + ' with…'} value={q} onChange={e => setQ(e.target.value)} aria-label="Find a paddler to compare with" autoComplete="off"/>
        </label>
        {matches.length > 0 && <ul className="ps-matches">{matches.map(id => (
          <li key={id}><button type="button" onClick={() => { setVs(id); setQ(''); }}>{names[id]}<small className="pr-muted">{met[id] ? ', ' + met[id].n + (met[id].n === 1 ? ' race' : ' races') + ' together' : ', never in the same race'}</small></button></li>
        ))}</ul>}
      </> : (
        <div className="pp-vs-card">
          <div className="pp-vs-score">
            <K.PrLink className="pp-vs-side" hrefFor={hrefFor} go={go} id={'paddler-' + me.id}>{K.PrAvatar && <K.PrAvatar id={me.id} name={me.name} size={48}/>}<span>{me.name}</span></K.PrLink>
            <span className="pp-vs-num"><b className={x && x.w > x.l ? 'lead' : ''}>{x ? x.w : 0}</b><i>–</i><b className={x && x.l > x.w ? 'lead' : ''}>{x ? x.l : 0}</b></span>
            <K.PrLink className="pp-vs-side" hrefFor={hrefFor} go={go} id={'paddler-' + vs}>{K.PrAvatar && <K.PrAvatar id={vs} name={names[vs]} size={48}/>}<span>{names[vs]}</span></K.PrLink>
          </div>
          <p className="pp-vs-sub">{x ? `${x.n} ${x.n === 1 ? 'race' : 'races'} together${x.nSame < x.n ? (x.nSame ? `, ${x.nSame} in the same class` : ', always in different classes') : ', all in the same class'}. Compared by finish time.` : 'They haven’t been in the same race yet.'}
            {' '}<button type="button" className="ps-link" onClick={() => setVs(null)}>Change</button></p>
          {x && <PpRivalRaces x={x} name={names[vs]} meName={me.name} hrefFor={hrefFor} go={go}/>}
        </div>
      )}
    </section>
  );
}
function PpH2H({ me, rows, people, sel, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const [open, setOpen] = usePpState(null);
  usePpEffect(() => {                                   // Esc closes the open matchup
    if (!open) return undefined;
    const k = e => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open]);
  const names = {};
  (people.paddlers || []).forEach(p => { if (!p.crew) names[p.id] = p.name; });
  const year = Number((K.prToday ? K.prToday() : new Date().toISOString()).slice(0, 4));
  const all = ppRivals(me.id, rows.filter(r => names[r.paddler]), year, sel);
  if (!all.length) return <p className="pr-muted pr-small">No rivals in {ppSelLabel(sel)} yet.</p>;
  const item = x => {
    const on = open === x.id;
    return (
      <li key={x.id} className={`pp-riv-row${on ? ' on' : ''}`}>
        <div className="pp-riv-head">
          <K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + x.id}>{names[x.id]}</K.PrLink>
          <button type="button" className="pp-riv-btn" aria-expanded={on} aria-controls={'pp-riv-' + x.id}
                  aria-label={(on ? 'Hide' : 'Show') + ' races with ' + names[x.id]} onClick={() => setOpen(on ? null : x.id)}>
            <b className={x.w > x.l ? 'pp-up' : x.l > x.w ? 'pp-dn' : ''}>{x.w}–{x.l}</b>
            {x.gap != null && <span className="pr-muted" title={ppWithin(x.gap)}>{x.gap < 60 ? 'under 1 min' : '~' + Math.ceil(x.gap / 60) + ' min'}<span className="pp-apart"> apart</span></span>}
            <svg className="pp-chev" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
        </div>
        {on && <PpRivalRaces x={x} name={names[x.id]} meName={me.name} hrefFor={hrefFor} go={go}/>}
      </li>
    );
  };
  return (
    <>
      <ul className="pr-h2h pp-rivals">{all.slice(0, PP_RIVALS_SHOW).map(item)}</ul>
      {all.length > PP_RIVALS_SHOW && <details className="pr-more pp-more-rivals"><summary>{Math.min(all.length, PP_RIVALS_MAX) - PP_RIVALS_SHOW} more</summary><ul className="pr-h2h pp-rivals">{all.slice(PP_RIVALS_SHOW, PP_RIVALS_MAX).map(item)}</ul></details>}
    </>
  );
}


// ── performance over time + race predictions (data: /api/v1/paddle_perf.json, src/paddle/perf.py) ──
function ppMph(secPerMi) { return secPerMi ? (3600 / secPerMi).toFixed(1) : ''; }
function ppPaceS(secPerMi) { return secPerMi ? ppFmt(secPerMi) : '—'; }
function ppMed(xs) { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; }
// prone-field percentile by time (all prone finishers of that race and distance), 100 = fastest
function ppFieldIndex(people) {
  const by = {};
  (people.results || []).forEach(r => {
    if (!PP_PRONE.includes(r.craft)) return;
    const s = ppSecs(r.time);
    if (s) (by[r.race + '|' + r.distance] = by[r.race + '|' + r.distance] || []).push(s);
  });
  Object.values(by).forEach(a => a.sort((x, y) => x - y));
  return by;
}
function ppFieldPct(idx, r) {
  const a = idx[r.race + '|' + r.distance];
  if (!a || !r.secs || a.length < 2) return null;
  const rank = a.findIndex(s => s >= r.secs);
  return Math.round(100 * (a.length - 1 - rank) / (a.length - 1));
}
// Best race of a year: the best place/field in their division (smaller is better; division
// missing → the board class). Divisions under 3 finishers don't count; ties go to the bigger field.
const PP_MIN_FIELD = 3;
function ppBestByYear(rows) {
  const out = {};
  rows.forEach(r => {
    if (!r.place || !r.field || r.field < PP_MIN_FIELD || r.place > r.field || !ppClassKey(r)) return;   // division must be known
    const y = r.raceObj.year, f = r.place / r.field, b = out[y];
    if (!b || f < b.f || (f === b.f && r.field > b.r.field)) out[y] = { r, f };
  });
  return out;
}
function ppShortRace(name) { return name.replace(/^(NAC|The) /, '').replace(/ (Ocean )?(Challenge|Classic|Championships?|Paddleboard Race|Race)$/, ''); }
// The plain place leads ("7th of 9"); "top X%" is added only for the front half of a field,
// where it reads as it should (owner, 2026-11-30: "top 83%" for a back-of-field finish confuses).
function ppSteady(v) { return v <= 0.03 ? 'Very steady' : v <= 0.07 ? 'Steady' : 'Up and down'; }
function ppTop(b) { const top = Math.max(1, Math.round(100 * b.f)); return top <= 50 ? 'top ' + top + '%' : ''; }
function PpBest({ b, short }) {
  if (!b) return null;
  const r = b.r;
  return short
    ? <span title={`${r.raceObj.name} · ${ppOrd(r.place)} of ${r.field} · ${ppDivLabel(r)}`}>{ppOrd(r.place)} of {r.field}<small>{ppShortRace(r.raceObj.name)}{b.multi ? ' ’' + String(b.year).slice(2) : ''}{''}</small></span>
    : <><b>{ppOrd(r.place)} of {r.field}</b> at {ppShortRace(r.raceObj.name)}{b.multi ? ' ’' + String(b.year).slice(2) : ''} <small className="pr-muted">{ppDivLabel(r)}</small></>;
}

const PP_BANDS = [[0, 5, '< 5 mi'], [5, 10, '5–10 mi'], [10, 16, '10–16 mi'], [16, 99, '16+ mi']];

// rows with raw pace, adjusted pace (race-day effect taken out) and field percentile
function ppPerfRows(mine, perf, fieldIdx) {
  return mine.filter(r => r.pace).map(r => {
    const f = perf && perf.adj && perf.adj[r.race + '|' + r.distance];
    return Object.assign({}, r, { adj: f ? r.pace / f : null, fpct: ppFieldPct(fieldIdx, r) });
  });
}

function PpTrend({ rows }) {
  const pts = rows.filter(r => r.raceObj.date).slice().sort((a, b) => a.raceObj.date.localeCompare(b.raceObj.date));
  if (pts.length < 2) return null;
  const W = 380, H = 150, L = 40, R = 8, T = 10, B = 22;   // small viewBox: labels stay readable on a phone
  const vals = pts.map(r => r.adj).filter(Boolean);
  if (vals.length < 2) return null;
  const lo = Math.min(...vals) * 0.97, hi = Math.max(...vals) * 1.03;
  const t0 = Date.parse(pts[0].raceObj.date), t1 = Date.parse(pts[pts.length - 1].raceObj.date);
  const x = d => L + (W - L - R) * (t1 === t0 ? 0.5 : (Date.parse(d) - t0) / (t1 - t0));
  const y = v => T + (H - T - B) * ((v - lo) / (hi - lo));          // faster (lower) pace at the top
  const ticks = [lo, (lo + hi) / 2, hi].map(v => Math.round(v / 15) * 15);
  const adj = pts.filter(r => r.adj);
  return (
    <figure className="pp-fig">
      <svg className="pr-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Pace by race, minutes per mile, faster is higher">
        {ticks.map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="pr-grid"/><text x={L - 6} y={y(v) + 4} className="pr-ax" textAnchor="end">{ppPace5(v)}</text></g>)}
        {adj.length > 1 && <polyline className="pr-line" points={adj.map(r => x(r.raceObj.date) + ',' + y(r.adj)).join(' ')}/>}
        {adj.map((r, i) => <circle key={'a' + i} className="pr-pt" cx={x(r.raceObj.date)} cy={y(r.adj)} r="3.5"><title>{r.raceObj.name} {r.raceObj.year}: {ppPace5(r.adj)}/mi</title></circle>)}
        <text x={L} y={H - 6} className="pr-ax">{pts[0].raceObj.year}</text>
        <text x={W - R} y={H - 6} className="pr-ax" textAnchor="end">{pts[pts.length - 1].raceObj.year}</text>
      </svg>
      <figcaption className="pp-key">Pace by race, min/mi · faster is higher</figcaption>
    </figure>
  );
}

function PpPerf({ mine, perf, people, sel, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const idx = usePpMemo(() => ppFieldIndex(people), [people]);
  const rows = usePpMemo(() => ppPerfRows(mine, perf, idx), [mine, perf, idx]);
  if (!rows.length) return null;
  const avg = ppAvg;
  const sr = rows.filter(r => ppInSel(sel, r.raceObj.year));         // picked seasons
  const raw = avg(sr.map(r => r.pace)), adjs = sr.filter(r => r.adj).map(r => r.adj), adj = avg(adjs);
  const lg = adjs.map(v => Math.log(v)), mu = avg(lg);
  const sd = lg.length > 2 ? Math.sqrt(lg.reduce((s, v) => s + (v - mu) ** 2, 0) / (lg.length - 1)) : null;
  const fp = ppMed(sr.map(r => r.fpct).filter(v => v != null));
  const years = [...new Set(rows.map(r => r.raceObj.year))].sort((a, b) => b - a);
  const bestY = ppBestByYear(mine);
  const best = {};
  rows.forEach(r => { const k = r.key; if (!best[k] || r.secs < best[k].secs) best[k] = r; });
  const bands = PP_BANDS.map(([a, b, l]) => {
    const inb = rows.filter(r => r.adj && r.dist.miles >= a && r.dist.miles < b);
    const top = inb.sort((p, q) => p.adj - q.adj)[0];
    return top ? { l, top } : null;
  }).filter(Boolean);
  return (
    <section className="pr-group" aria-labelledby="pp-perf-h">
      <h2 className="pr-h2" id="pp-perf-h">Pace {ppSelLabel(sel)}</h2>
      {sr.length ? (
        <dl className="pp-tiles">
          <div><dt>Average pace</dt><dd>{ppPace5(raw)}<small>/mi ({ppMph(raw)} mph)</small></dd></div>
          {adj != null && <div><dt title="Pace adjusted for each course's difficulty">Adjusted pace</dt><dd>{ppPace5(adj)}<small>/mi</small></dd></div>}
          {sd != null && <div><dt title={`Adjusted pace varies about ${Math.round(100 * (Math.exp(sd) - 1))}% from race to race`}>Consistency</dt><dd>{ppSteady(Math.exp(sd) - 1)}</dd></div>}
          {fp != null && <div><dt title="Share of the field typically finished ahead of">Finishes ahead of</dt><dd>{fp >= 99 ? 'Everyone' : fp + '%'}<small>{fp >= 99 ? '' : ' of the field'}</small></dd></div>}
        </dl>
      ) : <p className="pr-muted pr-small">No timed races in {ppSelLabel(sel)}.</p>}
      {sr.some(r => r.fpct != null) && (
        <details className="pr-more">
          <summary>% of field beaten, by race</summary>
          <ul>{sr.filter(r => r.fpct != null).map(r => <li key={r.race + r.distance}><b>{r.raceObj.name}{sel.length > 1 ? ' ' + r.raceObj.year : ''}</b> {r.fpct}%</li>)}</ul>
        </details>
      )}
      <details className="pr-more pp-alltime">
        <summary>Year by year & personal bests</summary>
        <PpTrend rows={rows}/>
        <h3 className="pp-h3">By year</h3>
        <div className="pp-tbl" role="table">
          <div className="pp-tr pp-th" role="row"><span>Year</span><span>Races</span><span>Pace</span><span>Adjusted</span><span>Beaten</span></div>
          {years.map(y => {
            const ry = rows.filter(r => r.raceObj.year === y), a2 = ry.filter(r => r.adj).map(r => r.adj);
            const f2 = ppMed(ry.map(r => r.fpct).filter(v => v != null));
            return <React.Fragment key={y}><div className="pp-tr" role="row"><span>{y}</span><span>{ry.length}</span><span>{ppPace5(avg(ry.map(r => r.pace)))}</span>
              <span>{a2.length ? ppPace5(avg(a2)) : '—'}</span><span>{f2 != null ? f2 + '%' : '—'}</span></div>
              {bestY[y] && <div className="pp-tr-best" role="row"><span>Best</span><span><PpBest b={bestY[y]}/></span></div>}</React.Fragment>;
          })}
        </div>
        <h3 className="pp-h3">Personal bests</h3>
        <ul className="pp-pbs">
          {Object.values(best).sort((a, b) => a.raceObj.name.localeCompare(b.raceObj.name)).map(r => (
            <li key={r.key}><b>{r.raceObj.name}{r.dist.label && r.dist.label !== r.raceObj.name ? ', ' + r.dist.label : ''}</b> {r.time}
              {' '}<K.PrLink hrefFor={hrefFor} go={go} id={r.race}>{r.raceObj.year}</K.PrLink></li>
          ))}
          {bands.map(({ l, top }) => <li key={l}><b>{l}, adjusted</b> {ppPace5(top.adj)}/mi at {top.raceObj.name} {top.raceObj.year}</li>)}
        </ul>
      </details>
    </section>
  );
}

// predicted finish for one paddler at one upcoming race-distance: time and place ranges
function ppPredict(perf, pid, key) {
  const me = perf && perf.a && perf.a[pid], u = perf && perf.upcoming && perf.upcoming[key];
  if (!me || !u) return null;
  const qs = (u.tail != null ? perf.backtest.qWind : perf.backtest.q) || perf.backtest.q;
  // raced this race-distance before: their own times here count (hist = [log adjustment, races here]),
  // and the range is tighter; otherwise it is where they usually finish against the same paddlers.
  const hist = u.hist || {}, h = hist[pid];
  const q = qs[h && qs.course ? 'course' : me[1] <= 2 ? 'few' : 'more'];
  const bias = u.bias || 0;
  const t = y => Math.exp(y) * u.miles;
  const at = p => perf.a[p][0] + (perf.c[perf.a[p][2]] || 0) + u.base + u.wind + bias + (hist[p] ? hist[p][0] : 0);
  const mine = t(at(pid));
  const others = u.field.filter(p => p !== pid && perf.a[p]).map(p => t(at(p)));
  const newT = t(perf.aNew + u.base + u.wind + bias);
  // range: their spread within the field plus how much this race swings year to year
  const z = h && qs.zCourse != null ? qs.zCourse : qs.z;
  const rs = u.sd != null && z != null ? z * u.sd : 0;
  const lo = -Math.sqrt(q.lo * q.lo + rs * rs), hi = Math.sqrt(q.hi * q.hi + rs * rs);
  for (let i = 0; i < (u.newcomers || 0); i++) others.push(newT);
  const size = u.size + (u.field.includes(pid) || u.fieldFrom === 'recent' ? 0 : 1);   // a typical field, not the union of past fields
  const share = others.length ? others.filter(s => s < mine).length / others.length : 0;
  const p0 = 1 + share * (size - 1);
  const pq = h && qs.placeCourse && qs.placeCourse.length ? qs.placeCourse : qs.place;
  const bands = Array.isArray(pq) ? pq : [Object.assign({ from: 0 }, pq)];
  const qp = bands.filter(b => share >= b.from).pop() || bands[0];      // error band for that position
  return {
    lo: mine * Math.exp(lo), hi: mine * Math.exp(hi), mid: mine, here: h ? h[1] : 0,
    // the same paddler on the latest edition as it actually ran (its conditions and course): only
    // their own spread against the field, none of the year-to-year swing
    like: u.last ? (m => ({ year: u.last.year, mid: m, lo: m * Math.exp(q.lo), hi: m * Math.exp(q.hi) }))(
      t(me[0] + (perf.c[me[2]] || 0) + (h ? h[0] : 0) + u.last.e)) : null,
    pLo: Math.max(1, Math.floor(p0 + qp.lo * size)), pHi: Math.min(size, Math.ceil(p0 + qp.hi * size)),
    size, from: u.fieldFrom, wind: u.tail != null, few: me[1] <= 2 && !h,
  };
}
function ppWhen(K, r) {
  return r.date ? K.prDate(r.date, { month: 'short', day: 'numeric' }) : r.dateEst ? '~' + K.prDate(r.dateEst, { month: 'short' }) : '';
}
function ppOrd(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function PpPredLine({ p }) {
  const place = p.pLo === p.pHi ? ppOrd(p.pLo) : ppOrd(p.pLo) + '–' + ppOrd(p.pHi);
  const mid = p.mid < 3600 ? Math.round(p.mid / 60) + ' min' : ppClock(p.mid);
  // a wide place range ("10th–44th") says little; past ~6 places give the middle and the field size instead
  const where = p.pLo <= 1 && p.pHi <= 1 ? 'win' : p.pLo <= 1 ? 'top ' + p.pHi
    : p.pHi - p.pLo > 6 && p.size ? 'around ' + ppOrd(Math.round((p.pLo + p.pHi) / 2)) + ' of ' + p.size + ' prone' : place;
  return <>About <b>{mid}</b><span className="pr-muted" title={`${ppRange(p.lo, p.hi)}, ${place} of about ${p.size} prone`}>{where === 'win' ? ', in the running to win' : ', likely ' + where}</span>{p.few && <small className="pp-sure"> (rough guess)</small>}</>;
}
function PpAccuracy({ perf }) {
  return <details className="pr-more pp-acc"><summary>How good are these guesses?</summary><p className="pr-muted pr-small">{ppTypical(perf)}</p></details>;
}
function ppTypical(perf) {
  const b = perf.backtest;
  const ch = b.courseHistory;
  return `Checked against ${b.n.toLocaleString()} past results, the guess is usually within about ${Math.round(b.timeErrPct.model)}% of the real time`
    + `${ch ? ` (${Math.round(ch.timeErrPct)}% if you've raced the course before)` : ''} and ${Math.round(b.placeErr.model)} places. `
    + `Ocean races swing a lot with the conditions, so treat it as a ballpark.`;
}

// paddler page: their upcoming races (raced the course before, or registered)
function PpPredictions({ me, mine, perf, races, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const items = ppNextList(me, mine, perf, races);   // all of them, the next one included
  if (!items.length) return null;
  return (
    <section className="pr-group" aria-labelledby="pp-pred-h">
      <h2 className="pr-h2" id="pp-pred-h">Upcoming races <small className="pr-h2-sub">predicted</small></h2>
      {(() => {
        const Item = ({ x }) => (
          <li>
            <K.PrLink hrefFor={hrefFor} go={go} id={x.r.id}>{ppShortRace(x.r.name)}</K.PrLink>
            <small>{[ppWhen(K, x.r), x.d.label && x.d.label !== x.r.name ? x.d.label : '', x.reg ? 'registered' : ''].filter(Boolean).join(', ')}</small>
            <span><PpPredLine p={x.p}/></span>
          </li>
        );
        return <>
          <ul className="pp-pred">{items.slice(0, 3).map(x => <Item key={x.k} x={x}/>)}</ul>
          {items.length > 3 && <details className="pr-more"><summary>{items.length - 3} more</summary>
            <ul className="pp-pred">{items.slice(3).map(x => <Item key={x.k} x={x}/>)}</ul></details>}
        </>;
      })()}
      <PpAccuracy perf={perf}/>
    </section>
  );
}

// race page: "Predict my race"
function PpPredictBox({ race, perf, people }) {
  const [q, setQ] = usePpState('');
  const keys = perf && perf.ship ? (race.distances || []).map(d => race.id + '|' + d.id).filter(k => perf.upcoming[k]) : [];
  const names = usePpMemo(() => (people && people.paddlers || []).filter(p => perf && perf.a[p.id]), [people, perf]);
  if (!keys.length || !names.length) return null;
  // any part of a name works ("mathison"); one match is picked, a few are offered as buttons
  const t = q.trim().toLowerCase();
  const exact = names.find(p => p.name.toLowerCase() === t);
  const near = !exact && t.length >= 2 ? names.filter(p => p.name.toLowerCase().includes(t)) : [];
  const hit = exact || (near.length === 1 ? near[0] : null);
  return (
    <section className="pr-group pp-predict" aria-labelledby="pp-pb-h">
      <h2 className="pr-h2" id="pp-pb-h">Predict my race</h2>
      <input className="pr-input" type="search" placeholder="Your name" value={q} onChange={e => setQ(e.target.value)} aria-label="Paddler name" autoComplete="off"/>
      {!hit && near.length > 1 && (
        <ul className="ps-matches pp-pred-pick">{near.slice(0, 6).map(p => <li key={p.id}><button type="button" onClick={() => setQ(p.name)}>{p.name}</button></li>)}</ul>
      )}
      {hit && (
        <ul className="pp-pred">
          {keys.map(k => {
            const p = ppPredict(perf, hit.id, k), d = (race.distances || []).find(x => race.id + '|' + x.id === k);
            const re = new RegExp('^' + race.series + '-(\\d{4})$');
            const past = (people.results || []).filter(r => r.paddler === hit.id && r.distance === d.id && re.test(r.race) && r.race !== race.id)
              .map(r => ({ y: r.race.match(re)[1], time: r.time, place: r.place, field: r.field })).sort((a, b) => a.y.localeCompare(b.y));
            return p && (
              <li key={k}><span>{d.label}</span>
                <span><PpPredLine p={p}/>
                  {p.like && <small className="pp-basis pp-like">If it runs like {p.like.year}: <b>~{ppClock(p.like.mid)}</b> ({ppRange(p.like.lo, p.like.hi)})</small>}
                  <small className="pp-basis">{past.length
                    ? 'Your times here: ' + past.map(x => `${x.time} (${x.y}${x.place ? ', ' + ppOrd(x.place) + (x.field ? ' of ' + x.field : '') + ' in division' : ''})`).join('; ')
                    : 'First time here: based on how you usually finish against the paddlers who race it.'}</small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {t.length >= 2 && !hit && !near.length && <p className="pr-muted pr-small">No paddler with past results matches “{q.trim()}”.</p>}
      <PpAccuracy perf={perf}/>
    </section>
  );
}

// The few things a paddler looks for: best race this year, the next race and how it may go,
// typical pace and which way it is heading.
function PpHeadline({ me, mine, rows: allRows, perf, people, races, sel }) {
  const K = window.PaddleRacesKit;
  const idx = usePpMemo(() => ppFieldIndex(people), [people]);
  const rows = usePpMemo(() => ppPerfRows(mine, perf, idx), [mine, perf, idx]);
  const y = Number((K.prToday ? K.prToday() : new Date().toISOString()).slice(0, 4));
  const label = ppSelLabel(sel), latest = sel[0];
  const b = ppBestOf(mine, sel);
  const pace = ppMed(rows.filter(r => ppInSel(sel, r.raceObj.year)).map(r => r.pace));
  const yoy = ppSeasonChange(rows, latest);                     // latest picked season vs the one before
  const next = ppNextPred(me, mine, perf, races);
  // form guide (Sofascore / FotMob style): the last five finishes, newest first
  const form = mine.filter(r => r.place && r.dist && r.dist.miles >= 3).slice(0, 5);
  const names = {};
  (people.paddlers || []).forEach(p => { if (!p.crew) names[p.id] = p.name; });
  const riv = allRows ? ppRivalSummary(ppRivals(me.id, allRows.filter(r => names[r.paddler]), y, sel)) : null;
  const toRivals = e => {
    const el = document.getElementById('pp-riv-h');
    if (el) { e.preventDefault(); el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }
  };
  if (!b && !pace && !next && !riv) return null;
  return (
    <dl className="pp-hl" aria-label={label}>
      {b && <div><dt>Best race</dt><dd>{b.r.place === 1 ? <><b>Won</b> {ppShortRace(b.r.raceObj.name)}{sel.length > 1 ? ' ' + b.year : ''} ({b.r.field} in the division)</>
        : <><b>{ppOrd(b.r.place)} of {b.r.field}</b> at {ppShortRace(b.r.raceObj.name)}{sel.length > 1 ? ' ' + b.year : ''}</>}</dd></div>}
      {form.length >= 3 && <div><dt>Last {form.length} races <span className="pp-fm-k">newest first</span></dt><dd className="pp-form" aria-label={'Last ' + form.length + ' finishes, newest first: ' + form.map(r => ppOrd(r.place) + ' at ' + ppShortRace(r.raceObj.name)).join(', ')}>
        {form.map((r, i) => <span key={i} className={'pp-fm' + (r.place === 1 ? ' g' : r.place <= 3 ? ' p' : '')} aria-hidden="true" title={ppShortRace(r.raceObj.name) + ' ' + (r.raceObj.year || '')}>{ppOrd(r.place)}</span>)}</dd></div>}
      {next && <div><dt>Next race</dt><dd>{ppShortRace(next.r.name)}{ppWhen(K, next.r) ? ', ' + ppWhen(K, next.r).replace(/^~/, '') : ''}. <span className="pp-hl-p"><PpPredLine p={next.p}/></span></dd></div>}
      {pace && <div><dt>Typical pace</dt><dd>{ppPace5(pace)} a mile{sel.length === 1 && yoy != null && Math.abs(yoy) > 0.02 ? (yoy < 0 ? ', faster than the year before' : ', slower than the year before') : ''}</dd></div>}
      {riv && <div><dt>Against closest rivals</dt><dd><a className="pp-hl-link" href="#pp-riv-h" onClick={toRivals}>
        <b>{riv.w}–{riv.l}</b> <span className="pr-muted">({riv.closest.w}–{riv.closest.l} with {names[riv.closest.id]})</span></a></dd></div>}
    </dl>
  );
}
// a paddler's upcoming races with a prediction (raced the course before, or registered), soonest first
function ppNextList(me, mine, perf, races) {
  if (!perf || !perf.ship || !perf.a[me.id]) return [];
  const byId = {};
  (races.races || []).forEach(r => { byId[r.id] = r; });
  const raced = new Set(mine.map(r => r.raceObj.series + '|' + r.distance));
  return Object.keys(perf.upcoming).map(k => {
    const [rid, did] = k.split('|'), r = byId[rid];
    if (!r) return null;
    const u = perf.upcoming[k];
    if (!raced.has(r.series + '|' + did) && !u.field.includes(me.id)) return null;
    const d = (r.distances || []).find(x => x.id === did) || {};
    return { k, r, d, p: ppPredict(perf, me.id, k), reg: u.fieldFrom === 'registered' && u.field.includes(me.id) };
  }).filter(x => x && x.p).sort((a, b) => (a.r.date || a.r.dateEst || '').localeCompare(b.r.date || b.r.dateEst || ''));
}
function ppNextPred(me, mine, perf, races) { return ppNextList(me, mine, perf, races)[0] || null; }

// Athlete header numbers: power rank and season rank in their usual class, wins, podiums, races.
// Numbers for the strip under a paddler's name, for the seasons picked on the profile. One past
// season: power and age power as they stood at the end of that year, that season's rank, and that
// year's wins and podiums. Every season ("All"): power today, the latest season, career totals.
function ppAthleteStats(rows, pid, today, sel, seasons) {
  const mine = rows.filter(r => r.paddler === pid);
  if (!mine.length) return null;
  const info = ppInfo(rows), nowY = Number(today.slice(0, 4));
  const all = !sel || !sel.length || (seasons && sel.length >= seasons.length);
  const y = all ? nowY : Math.max(...sel);
  const asof = y >= nowY ? today : y + '-12-31';
  const inSel = all ? mine : mine.filter(r => sel.includes(r.raceObj.year));
  const start = new Date(Date.parse(asof + 'T12:00:00Z') - 365 * 864e5).toISOString().slice(0, 10);
  const pool = all ? mine.filter(r => r.date > start) : inSel;
  const recent = pool.length ? pool : (inSel.length ? inSel : mine);
  const g = recent.some(r => ppGenderOf(r, info) === 'women') ? 'women' : 'men';
  const n = {}; recent.forEach(r => { const b = ppRankBoard(r); if (b) n[b] = (n[b] || 0) + 1; });
  const b = (Object.entries(n).sort((x, z) => z[1] - x[1])[0] || ['unlimited'])[0];
  const age = ppAgeBracket(info, pid, y);
  const tab = g + '-' + b + '-0', ageTab = age ? g + '-' + b + '-' + age : null;
  const rankIn = k => { const l = ppPowerTable(rows, k, asof); const i = l.findIndex(x => x.pid === pid); return i < 0 ? null : { rank: i + 1, of: l.length }; };
  const pw = rankIn(tab);
  const ap = ageTab ? rankIn(ageTab) : null;
  const ys = [...new Set(rows.filter(r => r.place && ppRankQual(r) && r.date <= today && r.raceObj.year <= y).map(r => r.raceObj.year))].sort((x, z) => z - x);
  const sy = all ? ys[0] : (ys.includes(y) ? y : null);
  let season = null;
  if (sy) { const t = ppRankings(rows, sy, tab, true); const i = t.ranked.findIndex(x => x.pid === pid); if (i >= 0) season = { y: sy, rank: i + 1, of: t.ranked.length }; }
  const placed = inSel.filter(r => r.place);
  return { tab, label: (g === 'women' ? 'Women ' : '') + PP_BOARDS.find(x => x[0] === b)[1], age, ageTab, agePower: ap, power: pw, season,
           when: all || y >= nowY ? '' : String(y), seasonY: all ? null : ppSelLabel(sel), all,
           races: new Set(inSel.map(r => r.race)).size,
           wins: placed.filter(r => r.place === 1).length, podiums: placed.filter(r => r.place <= 3).length };
}
function PpStatStrip({ st, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  if (!st) return null;
  const Cell = ({ k, v, sub, id, cls, year }) => {
    const body = <><span className="pp-st-k">{k}</span><b className="pp-st-v">{v}</b>{sub ? <span className="pp-st-s">{sub}</span> : null}</>;
    const keep = () => {
      try { if (cls) localStorage.setItem('pt_class', cls); if (year) { sessionStorage.setItem('pt_rank_season', String(year)); window.dispatchEvent(new Event('pt-rank-season')); } } catch (e) { /* private mode */ }
    };
    return id ? <span className="pp-st-w" onClickCapture={keep}><K.PrLink className="pp-st" hrefFor={hrefFor} go={go} id={id}>{body}</K.PrLink></span> : <div className="pp-st">{body}</div>;
  };
  return (
    <div className="pp-stats" aria-label={st.all ? 'Career numbers' : 'Numbers for ' + st.seasonY}>
      <Cell k="Power" v={st.power ? '#' + st.power.rank : '—'} sub={st.label} id={st.power && !st.when ? 'power' : null} cls={st.tab}/>
      {st.age > 0 && <Cell k={st.age + '+ power'} v={st.agePower ? '#' + st.agePower.rank : '—'} sub={st.agePower ? 'of ' + st.agePower.of : 'not ranked'} id={st.agePower && !st.when ? 'power' : null} cls={st.ageTab}/>}
      <Cell k={st.all && st.season ? String(st.season.y) : 'Season'} v={st.season ? '#' + st.season.rank : '—'} sub={st.season ? 'of ' + st.season.of : 'no qualifiers'} id={st.season ? 'rankings' : null} cls={st.tab} year={st.season ? st.season.y : null}/>
      {st.age > 0
        ? <Cell k="Podiums" v={st.podiums} sub={st.wins + (st.wins === 1 ? ' win' : ' wins')}/>
        : <><Cell k="Wins" v={st.wins} sub={st.all ? 'career' : st.races + (st.races === 1 ? ' race' : ' races')}/><Cell k="Podiums" v={st.podiums} sub={st.all ? st.races + ' races' : 'top 3'}/></>}
    </div>
  );
}

// Honours for a profile header, as on an athlete page: season titles in their class, Catalina
// Classic finishes, and course records they hold.
function ppBadges(rows, pid, people, races) {
  const mine = rows.filter(r => r.paddler === pid);
  const out = [];
  let withCat = true; try { withCat = localStorage.getItem('pt_rank_cat') !== '0'; } catch (e) { /* default */ }
  const info = ppInfo(rows);
  const g = mine.some(r => ppGenderOf(r, info) === 'women') ? 'women' : 'men';
  const ys = [...new Set(mine.filter(r => ppRankQual(r)).map(r => r.raceObj.year))].sort((a, b) => b - a);
  const titles = [];
  ys.forEach(y => {
    if (!ppSeasonEnd(rows, y)) return;                                // season not finished
    PP_BOARDS.forEach(([b, l]) => {
      const t = ppRankings(rows, y, g + '-' + b + '-0', withCat).full;
      if (t[0] && t[0].pid === pid) titles.push({ y, l, tab: g + '-' + b + '-0' });
    });
  });
  titles.forEach(t => out.push({ k: 'champ', icon: '🏆', text: `${t.y} ${t.l} champion`, id: 'rankings', year: t.y, tab: t.tab }));
  const cat = new Set(mine.filter(r => r.raceObj.series === 'catalina-classic' && (r.time || r.place)).map(r => r.raceObj.year));
  if (cat.size) out.push({ k: 'cat', icon: '🏝', text: `Catalina finisher${cat.size > 1 ? ' ×' + cat.size : ''}` });
  const series = {};
  (races.races || []).forEach(r => { if (mine.some(x => x.raceObj.series === r.series) && (!series[r.series] || r.year > series[r.series].year)) series[r.series] = r; });
  Object.values(series).forEach(r => {
    const ks = []; let at = null;
    ppCourseRecords(r, races, people).forEach(c => c.rows.forEach(x => { if (x.pid === pid && !ks.includes(x.k)) { ks.push(x.k); at = at || x.race; } }));
    if (ks.length) out.push({ k: 'rec', icon: '⏱', text: `${ppShortRace(r.name)} record`, title: 'Course record: ' + ks.join(', '), id: at });
  });
  return out;
}

function PpProfile({ id, people, races, cond, perf, groups, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  ppNoindex();
  usePpEffect(() => { window.scrollTo(0, 0); }, [id]);
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const me = (people.paddlers || []).find(p => p.id === id);
  const seasons = ppSeasons(rows.filter(r => me && r.paddler === me.id));
  const [sel, toggle, pickAll] = usePpSeasons(seasons);
  const ss = K.usePrSeason ? K.usePrSeason() : null;        // "this is me": My season and the home page use it
  const stats = usePpMemo(() => (me ? ppAthleteStats(rows, me.id, new Date().toISOString().slice(0, 10), sel, seasons) : null), [rows, me && me.id, sel.join(','), seasons.length]);
  const career = usePpMemo(() => (me ? ppAthleteStats(rows, me.id, new Date().toISOString().slice(0, 10), null, seasons) : null), [rows, me && me.id]);
  const badges = usePpMemo(() => (me ? ppBadges(rows, me.id, people, races) : []), [rows, me && me.id, people, races]);
  const crews = (groups && groups.groups || []).filter(g => me && (g.members || []).includes(me.id));
  const [meNote, setMeNote] = usePpState(false);   // phones show no tooltips, so say what "This is me" did
  const PA = window.PaddleAccount;                 // Paddletracker accounts: the paddler's own photo and words
  const acct = PA ? PA.usePta() : null;
  const acctUser = acct && acct.user;
  usePpEffect(() => {
    if (me && window.__setPageMeta) window.__setPageMeta({ title: `${me.name}: Prone Paddleboard Results & Rankings`, desc: `${me.name}'s prone paddleboard race results, rankings, pace and rivals.` });
  }, [me && me.id]);
  if (!me) {
    return <div className="pr-wrap"><h1 className="pr-title">Paddler not found</h1><K.PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="paddlers">← Paddlers</K.PrLink></div>;
  }
  const mine = rows.filter(r => r.paddler === me.id);
  const years = [...new Set(mine.map(r => r.raceObj.year).filter(Boolean))].sort();
  const season = sel[0], label = ppSelLabel(sel);
  const ms = mine.filter(r => ppInSel(sel, r.raceObj.year));        // results in the picked seasons
  const PP_LATEST = 5;
  const ResRow = ({ r }) => (
    <div className="pr-res-row" role="row">
      <span role="cell" className="pr-res-race">
        <K.PrLink hrefFor={hrefFor} go={go} id={r.race}>{ppShortRace(r.raceObj.name)} {r.raceObj.year}</K.PrLink>
        <small title={[r.dist && r.dist.label, r.division, r.cond && r.cond.label].filter(Boolean).join(' · ')}>{(() => {
          const bd = r.div && { unlimited: 'Unlim', '14': "14'", stock: 'Stock' }[r.div.board], w = r.div && r.div.gender === 'women';
          const lab = bd ? (w ? 'Women ' + bd : bd) : (r.division || r.craft || '');
          const cls = bd ? (w ? 'dv-wom' : (K.prDvClass ? K.prDvClass(bd) : '')) : (K.prDvClass ? K.prDvClass(lab) : '');
          return <>{lab && <i className={'pr-dv ' + cls}>{lab}</i>}{r.pace ? ppPace5(r.pace) + '/mi' : ''}</>;
        })()}</small>
      </span>
      <span role="cell">{r.time || '—'}</span>
      <span role="cell">{r.place ? ppOrd(r.place) + (r.field ? ' of ' + r.field : '') : '—'}</span>
    </div>
  );
  return (
    <div className="pr-wrap">
      <K.PrBack hrefFor={hrefFor} go={go} id="paddlers" label="Paddlers"/>
      <header className="pr-hero pp-hero">
        <div className="pr-hero-top">
          <span className="pr-hero-k">{career ? ppTabLabel(career.tab) + (career.age ? ' ' + career.age + '+' : '') : 'Prone paddler'}</span>
          {ss && (ss.me && ss.me.id === me.id
            ? <button type="button" className="pp-me on" onClick={() => ss.setMe(null)} title="Predicted times in My season use this profile">✓ This is you</button>
            : <button type="button" className="pp-me" onClick={() => { ss.setMe({ id: me.id, name: me.name }); setMeNote(true); }} title="Use this profile for predicted times in My season">This is me</button>)}
        </div>
        <div className="pp-hero-id">
          {K.PrAvatar && <K.PrAvatar id={me.id} name={me.name} size={64}/>}
          <div>
            <h1 className="pp-hero-name">{me.name}</h1>
            <p className="pp-hero-sub">{years.length ? 'Racing since ' + years[0] : 'No results yet'}
              {crews.map(c => <K.PrLink key={c.id} className="pp-hero-crew" hrefFor={hrefFor} go={go} id={'group-' + c.id}>{c.name.replace(/^The /, '')}</K.PrLink>)}</p>
          </div>
        </div>
        {badges.length > 0 && <div className="pp-badges">{badges.slice(0, 4).map((b, i) => {
          const body = <span title={b.title}>{b.text}</span>;
          const keep = () => { try { if (b.tab) localStorage.setItem('pt_class', b.tab); if (b.year) { sessionStorage.setItem('pt_rank_season', String(b.year)); window.dispatchEvent(new Event('pt-rank-season')); } } catch (e) { /* ignore */ } };
          return b.id ? <span key={i} className="pp-hb-w" onClickCapture={keep}><K.PrLink className={'pp-hb pp-hb-' + b.k} hrefFor={hrefFor} go={go} id={b.id}>{body}</K.PrLink></span>
                      : <span key={i} className={'pp-hb pp-hb-' + b.k}>{body}</span>;
        })}{badges.length > 4 && <span className="pp-hb pp-hb-more" title={badges.slice(4).map(b => b.text).join(' · ')}>+{badges.length - 4} more</span>}</div>}
      </header>
      {meNote && ss && ss.me && ss.me.id === me.id && (
        <p className="pp-me-note" role="status">{acctUser ? 'Saved to your account.' : 'Saved on this phone.'} Rankings and race pages now point you out, and races you add to <K.PrLink hrefFor={hrefFor} go={go} id="my-season">My season</K.PrLink> show your predicted time.</p>
      )}
      {PA && meNote && <PA.PtaMeNote id={me.id}/>}
      {PA && <PA.PtaAbout id={me.id}/>}
      <PpSeasonPicker seasons={seasons} sel={sel} toggle={toggle} all={pickAll}/>
      <PpStatStrip st={stats} hrefFor={hrefFor} go={go}/>
      {perf && season && <PpHeadline me={me} mine={mine} rows={rows} perf={perf} people={people} races={races} sel={sel}/>}

      {K.PrJump && <K.PrJump dep={me.id + label} items={[['results', 'Results'], ['rivals', 'Rivals'], ['next', 'Upcoming'], ['pace', 'Pace']]}/>}
      {ms.length > 0 && (
        <section data-ptsec="results" className="pr-group">
          <h2 className="pr-h2">Results {label}</h2>
          <div className="pr-res pp-res" role="table" aria-label={'Race results ' + label}>
            {ms.slice(0, PP_LATEST).map(r => <ResRow key={r.race + r.distance} r={r}/>)}
          </div>
          {ms.length > PP_LATEST && (
            <details className="pr-more"><summary>All {ms.length} in {label}</summary>
              <div className="pr-res pp-res" role="table" aria-label={'More race results ' + label}>
                {ms.slice(PP_LATEST).map(r => <ResRow key={r.race + r.distance} r={r}/>)}
              </div>
            </details>
          )}
          {ms.some(r => r.place) && <div className="pt-share-row"><PpShare label="Share results" spec={() => {
        const best = ms.filter(r => r.place).slice().sort((a, b) => (a.place / (a.field || a.place)) - (b.place / (b.field || b.place)) || (b.date || '').localeCompare(a.date || '')).slice(0, 8)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        return { kicker: label ? 'Season ' + label : 'Race résumé', title: me.name, plain: true,
          sub: (years.length ? 'Racing since ' + years[0] + ', ' : '') + ms.length + ' result' + (ms.length === 1 ? '' : 's'),
          file: ppSlug(me.name + ' ' + (label || '') + ' paddletracker'), foot: 'Best finishes',
          rows: best.map(r => ({ n: ppOrd(r.place), name: ppShortRace(r.raceObj.name) + ' ' + r.raceObj.year, val: r.time || (r.field ? 'of ' + r.field : ''), hl: r.place === 1 })) };
      }}/></div>}
        </section>
      )}

      {season && (
        <section data-ptsec="rivals" className="pr-group" aria-labelledby="pp-riv-h">
          <h2 className="pr-h2" id="pp-riv-h">Closest rivals {label}</h2>
          <PpH2H key={label} me={me} rows={rows} people={people} sel={sel} hrefFor={hrefFor} go={go}/>
        </section>
      )}
      <PpVs me={me} rows={rows} people={people} hrefFor={hrefFor} go={go}/>
      <div data-ptsec="next" className="pr-sec">{perf && <PpPredictions me={me} mine={mine} perf={perf} races={races} hrefFor={hrefFor} go={go}/>}</div>
      <div data-ptsec="pace" className="pr-sec">{perf && <PpPerf mine={mine} perf={perf} people={people} sel={sel} hrefFor={hrefFor} go={go}/>}</div>
      <div className="pr-mores">
        <details className="pr-more"><summary>Same races, year over year</summary><PpYoY rows={mine} hrefFor={hrefFor} go={go}/></details>
        {mine.some(r => r.pct != null) && <details className="pr-more"><summary>Placing chart</summary><PpPctChart rows={mine}/></details>}
      </div>
      <p className="pr-foot">{/* UltraSignup-style: the fixes people ask for most, one tap away */}
        <a href={String(people.remove || 'mailto:thetunatracker@gmail.com').split('?')[0] + '?subject=' + encodeURIComponent('Paddletracker: fix ' + me.name) + '&body=' + encodeURIComponent('Missing race, wrong result, or a second profile that is also me:\n\n' + window.location.origin + window.location.pathname)}>Missing a race or two profiles for you?</a>
        {' '}<a href={people.remove}>Remove my profile</a></p>
    </div>
  );
}


// ── groups (/sd/paddle/group/<id>; data: /api/v1/paddle_groups.json, src/paddle/groups.py) ──
function PpSpark({ vals }) {
  if (vals.length < 2) return null;
  const W = 64, H = 18, lo = Math.min(...vals), hi = Math.max(...vals) || lo + 1;
  const x = i => 1 + (W - 2) * i / (vals.length - 1), y = v => 2 + (H - 4) * (hi === lo ? 0.5 : (v - lo) / (hi - lo));
  return <svg className="pp-spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
    <polyline points={vals.map((v, i) => x(i) + ',' + y(v)).join(' ')}/></svg>;   // faster (lower pace) is up
}

function PpGroup({ id, people, races, cond, perf, groups, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  ppNoindex();
  usePpEffect(() => { window.scrollTo(0, 0); }, [id]);
  const g = groups && (groups.groups || []).find(x => x.id === id);
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const gSeasons = ppSeasons(rows.filter(r => g && g.members.includes(r.paddler)));
  const [sel, toggle, pickAll] = usePpSeasons(gSeasons);
  const idx = usePpMemo(() => ppFieldIndex(people), [people]);
  const [stAll, setStAll] = usePpState(false);   // crew standings: top 5, then All
  usePpEffect(() => {
    if (g && window.__setPageMeta) window.__setPageMeta({ title: `${g.name}: Paddle Crew Results & Standings`, desc: `${g.name}, a prone paddleboard crew: standings, results and who's racing next.` });
  }, [g && g.id]);
  if (!groups) return <div className="pr-wrap"><p className="pr-muted">Loading…</p></div>;
  if (!g) return <div className="pr-wrap"><h1 className="pr-title">Group not found</h1><K.PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="paddlers">← Paddlers</K.PrLink></div>;
  const names = {};
  (people.paddlers || []).forEach(p => { names[p.id] = p.name; });
  const set = new Set(g.members);
  const mine = ppPerfRows(rows.filter(r => set.has(r.paddler)), perf, idx);
  const by = {};
  mine.forEach(r => { (by[r.paddler] = by[r.paddler] || []).push(r); });
  const avg = xs => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
  const today = K.prToday ? K.prToday() : new Date().toISOString().slice(0, 10);
  // picked seasons (union); "most improved" needs two periods: the latest picked season vs the one before
  const season = sel[0], label = ppSelLabel(sel), prev = season - 1;
  const stat = g.members.map(m => {
    const all = (by[m] || []).slice().sort((a, b) => (b.raceObj.date || '').localeCompare(a.raceObj.date || ''));
    const rs = all.filter(r => ppInSel(sel, r.raceObj.year));
    return { m, name: names[m] || m, rs, last: rs[0], adj: avg(rs.filter(r => r.adj).map(r => r.adj)),
             yoy: ppSeasonChange(all, season), best: ppBestOf(rows.filter(r => r.paddler === m), sel) };
  });
  const board = [
    ['Fastest', stat.filter(s => s.adj).sort((a, b) => a.adj - b.adj).slice(0, 5).map(s => [s, ppPace5(s.adj) + '/mi'])],
    ['Most races', stat.filter(s => s.rs.length).sort((a, b) => b.rs.length - a.rs.length).slice(0, 5).map(s => [s, s.rs.length])],
    ['Most improved, ' + season + ' vs ' + prev, stat.filter(s => s.yoy != null && s.yoy < 0).sort((a, b) => a.yoy - b.yoy).slice(0, 5).map(s => [s, Math.round(-100 * s.yoy) + '% faster'])],
  ];
  // results: group-only, newest first, by race edition
  const shown = mine.filter(r => ppInSel(sel, r.raceObj.year));
  const eds = {};
  shown.forEach(r => { const k = r.race + '|' + r.distance; (eds[k] = eds[k] || []).push(r); });
  const edList = Object.values(eds).sort((a, b) => (b[0].raceObj.date || '').localeCompare(a[0].raceObj.date || ''));
  // upcoming: registered members (public start lists), and likely ones (raced the course recently)
  const byId = {};
  (races.races || []).forEach(r => { byId[r.id] = r; });
  const up = perf && perf.ship ? Object.keys(perf.upcoming).map(k => {
    const [rid, did] = k.split('|'), r = byId[rid], u = perf.upcoming[k];
    if (!r) return null;
    const who = g.members.filter(m => u.field.includes(m));
    if (!who.length) return null;
    const d = (r.distances || []).find(x => x.id === did) || {};
    return { k, r, d, reg: u.fieldFrom === 'registered', who: who.map(m => ({ m, p: window.PaddlePaddlers.ppPredict(perf, m, k) })) };
  }).filter(Boolean).sort((a, b) => (a.r.date || a.r.dateEst || '').localeCompare(b.r.date || b.r.dateEst || '')) : [];
  const reg = up.filter(x => x.reg), likely = up.filter(x => !x.reg);
  // crew totals for the picked seasons, and each member's power ranking in their own class
  const picked = rows.filter(r => set.has(r.paddler) && ppInSel(sel, r.raceObj.year) && r.place);
  const crew = { races: picked.length, wins: picked.filter(r => r.place === 1).length, pods: picked.filter(r => r.place <= 3).length };
  const standings = [];
  PP_OPEN_TABS.forEach(k => {
    const t = ppTab(k), l = (t.g === 'women' ? 'W ' : '') + PP_BOARDS.find(x => x[0] === t.b)[1];
    ppPowerTable(rows, k, today).forEach((x, i) => {
      if (!set.has(x.pid)) return;
      const have = standings.find(y => y.pid === x.pid);
      if (!have) standings.push(Object.assign({}, x, { rank: i + 1, label: l }));
      else if (x.score > have.score) Object.assign(have, x, { rank: i + 1, label: l });
    });
  });
  standings.sort((a, b) => b.score - a.score);
  const UpList = ({ list }) => list.map(x => (
    <div key={x.k} className="pp-up">
      <div className="pp-up-h"><K.PrLink hrefFor={hrefFor} go={go} id={x.r.id}>{x.r.name} {x.r.year}</K.PrLink>
        <small>{[x.r.date ? K.prDate(x.r.date, { month: 'short', day: 'numeric' }) : x.r.dateEst ? '~' + K.prDate(x.r.dateEst, { month: 'short', day: 'numeric' }) : '', x.d.label].filter(Boolean).join(', ')}</small></div>
      <ul className="pp-pred">{x.who.map(w => <li key={w.m}><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + w.m}>{names[w.m]}</K.PrLink>
        {w.p && <span><PpPredLine p={w.p}/></span>}</li>)}</ul>
    </div>
  ));
  return (
    <div className="pr-wrap">
      <K.PrBack hrefFor={hrefFor} go={go} id="paddlers" label="Paddlers"/>
      <header className="pr-hero pg-hero">
        <div className="pr-hero-top"><span className="pr-hero-k">Crew</span><span className="ps-saved">{g.members.length + (g.noProfile || []).length} paddlers</span></div>
        <h1 className="pr-title">{g.name}</h1>
        <div className="pg-faces" aria-hidden="true">{g.members.slice(0, 9).map(m => K.PrAvatar ? <K.PrAvatar key={m} id={m} name={names[m]} size={30}/> : null)}{g.members.length > 9 && <span className="pg-more">+{g.members.length - 9}</span>}</div>
        <div className="ps-hero-stats pg-stats">
          <div><b>{crew.races}</b><span>{label ? label + ' starts' : 'starts'}</span></div>
          <div><b>{crew.wins}</b><span>wins</span></div>
          <div><b>{crew.pods}</b><span>podiums</span></div>
        </div>
      </header>
      <PpSeasonPicker seasons={gSeasons} sel={sel} toggle={toggle} all={pickAll}/>

      {standings.length > 0 && (
        <section className="hx-card pg-stand" aria-labelledby="pg-st-h">
          <div className="hx-sec-h"><h2 id="pg-st-h">Crew standings</h2><K.PrLink className="hx-more" hrefFor={hrefFor} go={go} id="power">Power rankings →</K.PrLink></div>
          <p className="pr-muted pr-small">Each paddler's power ranking in their own class, last 12 months.</p>
          <ol className="hx-board pg-board">
            {standings.slice(0, stAll ? standings.length : 5).map((x, i) => (
              <li key={x.pid}>
                <span className="hx-rk">{i + 1}</span>
                <K.PrLink className="hx-who" hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}>{K.PrAvatar && <K.PrAvatar id={x.pid} name={names[x.pid]} size={28}/>}<span>{names[x.pid]}</span></K.PrLink>
                <span className="pp-badge"><b>#{x.rank}</b><i>{x.label}</i></span>
                <b className="hx-pts">{x.score.toFixed(1)}</b>
              </li>
            ))}
          </ol>
          {standings.length > 5 && !stAll && <button type="button" className="pr-btn-more" onClick={() => setStAll(true)}>All {standings.length}</button>}
        </section>
      )}

      <section className="pr-group" aria-labelledby="pg-roster">
        <h2 className="pr-h2" id="pg-roster">Roster {label}</h2>
        <div className="pp-tbl" role="table">
          <div className="pp-tr pp-th pp-tr-ros" role="row"><span>Paddler</span><span>Best race</span><span>{season} vs {prev}</span></div>
          {stat.slice().sort((a, b) => (b.rs.length ? 1 : 0) - (a.rs.length ? 1 : 0) || (a.adj || 1e9) - (b.adj || 1e9)).map(s => (
            <div key={s.m} className="pp-tr pp-tr-ros" role="row">
              <span><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + s.m}>{s.name}</K.PrLink></span>
              <span className="pp-best-cell">{s.best ? <PpBest b={s.best} short/> : '—'}</span>
              <span><PpTrendTag yoy={s.yoy}/></span>
            </div>
          ))}
          {(g.noProfile || []).map(n => (
            <div key={n.name} className="pp-tr pp-tr-ros" role="row"><span>{n.name}</span><span className="pr-muted" title={n.note}>No results yet</span><span/></div>
          ))}
        </div>
      </section>

      {perf && perf.ship && (
        <section className="pr-group" aria-labelledby="pg-up">
          <h2 className="pr-h2" id="pg-up">Racing next</h2>
          {reg.length ? <UpList list={reg}/> : <p className="pr-muted pr-small">No one registered yet.</p>}
          {likely.length > 0 && <details className="pr-more"><summary>Likely (raced it lately)</summary><UpList list={likely}/></details>}
          <PpAccuracy perf={perf}/>
        </section>
      )}

      <div className="pr-mores">
      <details className="pr-more">
        <summary>Leaderboard {label}</summary>
        <div className="pp-board">
          {board.map(([t, list]) => (
            <div key={t}><h3>{t}</h3><ol>{list.map(([s, v]) => <li key={s.m}><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + s.m}>{s.name}</K.PrLink><b>{v}</b></li>)}</ol></div>
          ))}
        </div>
      </details>

      <details className="pr-more" aria-labelledby="pg-res">
        <summary id="pg-res">Results {label} ({shown.length})</summary>
        {edList.map(list => {
          const r0 = list[0];
          return (
            <div key={r0.race + r0.distance} className="pp-ed">
              <div className="pp-up-h"><K.PrLink hrefFor={hrefFor} go={go} id={r0.race}>{r0.raceObj.name} {r0.raceObj.year}</K.PrLink>
                <small>{[r0.raceObj.date ? K.prDate(r0.raceObj.date, { month: 'short', day: 'numeric' }) : '', r0.dist && r0.dist.label].filter(Boolean).join(', ')}</small></div>
              <div className="pp-tbl" role="table">
                {list.slice().sort((a, b) => a.secs - b.secs).map(r => (
                  <div key={r.paddler} className="pp-tr pp-tr-res" role="row">
                    <span><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + r.paddler}>{names[r.paddler]}</K.PrLink></span>
                    <span>{r.time}</span>
                    <span>{(r.div && PP_BOARD[r.div.board]) || '—'}</span>
                    <span>{r.place ? ppOrd(r.place) + (r.field ? ' of ' + r.field : '') : '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </details>
      </div>
      <p className="pr-foot"><a href={people.remove}>Remove my profile</a></p>
    </div>
  );
}

// Crew results on a race page (used by paddle-races.jsx).
// ── Season rankings ─────────────────────────────────────────────────────────────
// Season rankings on Catalina Classic qualifier races:
//   race points  = 100 × (field − place + 1) ÷ field in your own division   (win = 100)
//                  × the race's size: its prone finishers ÷ the biggest qualifier's that season
//                    (a win at the biggest race is worth 100; at a race half that size, 50)
//                  × 0.8 if your division had fewer than 5 finishers
//                  × 1.5 at the Catalina Classic (the toggle can leave Catalina out)
//   season       = total of your best 3 (owner, 2026-12-15: totals, as F1, WSL, UCI and most series do). Higher wins.
//   Champions need 3+ races ("full season").
// Only the Catalina Classic and the qualifiers on its "Race Qualifying" page count.
const PP_RANK_BEST = 3, PP_RANK_MIN = 3, PP_RANK_MI = 3, PP_RANK_CAT = 1.25;
// Score = total of the best 3. Fewer than 3 races simply have fewer results to add.
// Turnout tiers (owner, 2026-12-15): big races draw the elite paddlers, so a result there is worth
// more. By that edition's prone finishers (every division): 100+ ×1.2, 50-99 ×1.1, 25-49 ×1,
// 10-24 ×0.8, under 10 ×0.6. Scaled (owner, 2026-12-15) so a win at a 100+ race is 100: every band
// and Catalina's 1.5 are divided by 1.2, which keeps the order exactly as it was. Bands, not a linear weight: a linear turnout weight made a Paddle Laguna
// win worth 11 points and a Rock 2 Rock crossing win 27 (owner review, 2026-12-15). This replaces the
// hand-picked ×0.8 for Paddle Laguna and South Bay. Season standings: Catalina keeps its ×1.25 alone (the old 1.5 ÷ 1.2).
// Power rankings use the same bands for every race, Catalina included.
const PP_TURN = [[100, 1], [50, 1.1 / 1.2], [25, 1 / 1.2], [10, 0.8 / 1.2], [0, 0.6 / 1.2]];
function ppTurnX(n) { return PP_TURN.find(([m]) => (n || 0) >= m)[1]; }
const ppX2 = x => Math.round(x * 100) / 100;
function ppRankTier(r, n) { return ppRankCat(r) ? 1 : ppTurnX(n); }
function ppPowerTier(r, n) { return ppTurnX(n); }
// A slight edge for distance (owner, 2026-12-15), smaller than the turnout edge: under 8 mi ×0.9,
// 8-15 mi ×1, 15 mi and longer (El Morro, Rock 2 Rock, South Bay) ×1.1. Catalina takes none.
const PP_LEN = [[15, 1.1], [8, 1], [0, 0.9]];
function ppLenX(r) { const mi = (r.dist && r.dist.miles) || 0; return ppRankCat(r) ? 1 : PP_LEN.find(([m]) => mi >= m)[1]; }
const PP_RANK_TABS = [['unlimited', 'Unlimited'], ['14', "14'"], ['stock', 'Stock'], ['women', 'Women']];
const PP_RANK_QUAL = new Set(['catalina-classic', 'lifeguard-lap', 'malibu-downwinder', 'the-loop', 'nac-el-morro',
  'r10', 'south-bay-paddle', 'waterman-challenge', 'rock-2-rock', 'paddle-laguna',
  'around-the-cape', 'molokai-2-oahu', 'ocean-state-crossing']);   // last three: on the list, no results here yet
function ppRankPts(r) { return r.place && r.field && r.place <= r.field ? 100 * (r.field - r.place + 1) / r.field : null; }
function ppRankQual(r) { return PP_RANK_QUAL.has(r.raceObj && r.raceObj.series); }
function ppRankCat(r) { return (r.raceObj && r.raceObj.series) === 'catalina-classic'; }
// Divisions with fewer than 5 finishers count 80% (World Triathlon trims small-field points too).
const PP_RANK_SMALL = 5, PP_RANK_SMALL_X = 0.8;
function ppRankScore(r, withCat, size) {
  const base0 = ppRankPts(r);
  if (base0 == null || !ppRankQual(r)) return null;
  if (ppRankCat(r) && withCat === false) return null;
  const base = (r.field < PP_RANK_SMALL ? base0 * PP_RANK_SMALL_X : base0) * (size == null ? 1 : size) * ppLenX(r);
  return Math.round(10 * base * (ppRankCat(r) ? PP_RANK_CAT : 1)) / 10;
}
// prone finishers per qualifier in a season (every division), and each race's share of the biggest
// The season runs January to the Catalina Classic: results after that year's Catalina don't count.
function ppSeasonEnd(rows, season) {
  let end = null;
  rows.forEach(r => { if ((r.raceObj.year || 0) === season && ppRankCat(r) && r.date && (!end || r.date > end)) end = r.date; });
  return end;
}
function ppInSeason(r, season, end) { return (r.raceObj.year || 0) === season && !(end && r.date && r.date > end); }
function ppRankSizes(rows, season, withCat) {
  const end = ppSeasonEnd(rows, season);
  const n = {};
  rows.forEach(r => {
    if (!ppInSeason(r, season, end) || !r.place || !ppRankQual(r) || (ppRankCat(r) && withCat === false)) return;
    n[r.race] = (n[r.race] || 0) + 1;
  });
  const max = Math.max(1, ...Object.values(n));
  const w = {};
  Object.keys(n).forEach(k => { w[k] = n[k] / max; });
  return { n, w };
}
function ppRankBoard(r) { return { 'Prone unlimited': 'unlimited', "Prone 14'": '14', 'Prone stock': 'stock' }[r.craft] || null; }
function ppRankWomen(r) { return (r.div && r.div.gender) === 'women' || /women/i.test(r.division || ''); }

// ── Classes: gender × board × age bracket ───────────────────────────────────────
// Every table is one class, e.g. men's Unlimited open, women's 14' 50+. Places are re-counted
// inside the class by finish time, race by race, so age divisions (50+, Kapuna) merge into
// their board's class instead of counting as wins of their own. Age comes from the age
// divisions a paddler has raced: "50+" in 2020 means at least 52 in 2022.
const PP_GENDERS = [['men', 'Men'], ['women', 'Women']];
const PP_BOARDS = [['unlimited', 'Unlimited'], ['14', "14'"], ['stock', 'Stock']];
const PP_AGES = [[0, 'Open'], [40, '40+'], [50, '50+'], [60, '60+']];
const PP_OPEN_TABS = ['men', 'women'].flatMap(g => PP_BOARDS.map(([b]) => g + '-' + b + '-0'));
function ppTab(tab) {
  if (tab && typeof tab === 'object') return tab;
  const legacy = { unlimited: 'men-unlimited-0', 14: 'men-14-0', stock: 'men-stock-0', women: 'women-all-0' }[tab];
  const [g0, b0, a0] = String(legacy || tab || 'men-unlimited-0').split('-');
  const g = g0 === 'women' ? 'women' : 'men', b = b0 || 'unlimited', a = Number(a0) || 0;
  return { g, b, a, key: g + '-' + b + '-' + a };
}
function ppTabLabel(tab) {
  const t = ppTab(tab), b = t.b === 'all' ? '' : (PP_BOARDS.find(x => x[0] === t.b) || [])[1];
  return [t.g === 'women' ? 'Women’s' : 'Men’s', b, t.a ? t.a + '+' : ''].filter(Boolean).join(' ');
}
function ppAgeLow(age) {
  const a = String(age || '').toLowerCase();
  if (a === 'kapuna') return 50;
  const m = a.match(/^(\d+)(\+|-\d+)$/);
  const lo = m ? Number(m[1]) : 0;
  return lo >= 40 ? lo : 0;              // 18-49, 10+, open… say nothing about age
}
const _ppInfo = new WeakMap();
function ppInfo(rows) {
  let x = _ppInfo.get(rows);
  if (x) return x;
  const g = {}, ages = {};
  rows.forEach(r => {
    const rg = r.div && r.div.gender;
    if (rg === 'women' || /women/i.test(r.division || '')) g[r.paddler] = 'women';
    else if (rg === 'men' && !g[r.paddler]) g[r.paddler] = 'men';
    const lo = ppAgeLow(r.div && r.div.age), y = r.raceObj && r.raceObj.year;
    if (lo && y) (ages[r.paddler] = ages[r.paddler] || []).push([y, lo]);
  });
  x = { g, ages };
  _ppInfo.set(rows, x);
  return x;
}
// lowest age the paddler can be in a given year, from the age divisions they have raced
function ppAgeIn(info, pid, year) {
  const es = info.ages[pid];
  return es ? Math.max(...es.map(([y, lo]) => lo + (year - y))) : 0;
}
function ppAgeBracket(info, pid, year) { const a = ppAgeIn(info, pid, year); return a >= 60 ? 60 : a >= 50 ? 50 : a >= 40 ? 40 : 0; }
function ppGenderOf(r, info) {
  const rg = r.div && r.div.gender;
  if (rg === 'women' || /women/i.test(r.division || '')) return 'women';
  if (rg === 'men') return 'men';
  return info.g[r.paddler] || 'men';
}
function ppInTab(r, t, info, year) {
  if (ppGenderOf(r, info) !== t.g) return false;
  if (t.b === 'all' ? !PP_PRONE.includes(r.craft) : ppRankBoard(r) !== t.b) return false;
  return !t.a || ppAgeIn(info, r.paddler, year) >= t.a;
}
// The table's rows with place/field re-counted inside the class (by time; by division place
// when a race has no times). One row per paddler per race and distance.
function ppTabPlace(rows, tab, year) {
  const t = ppTab(tab), info = ppInfo(rows.__all || rows);
  const groups = {};
  rows.forEach(r => {
    const y = typeof year === 'function' ? year(r) : year;
    if (ppInTab(r, t, info, y)) (groups[r.race + '|' + r.distance] = groups[r.race + '|' + r.distance] || []).push(r);
  });
  const out = [];
  Object.values(groups).forEach(g => {
    const timed = g.filter(r => r.secs);
    const byTime = timed.length && timed.length >= g.length / 2;
    const ordered = byTime
      ? timed.slice().sort((a, b) => a.secs - b.secs)
      : g.filter(r => r.place && r.field).slice().sort((a, b) => (a.place - 1) / a.field - (b.place - 1) / b.field || a.place - b.place);
    const seen = new Set();
    const list = ordered.filter(r => !seen.has(r.paddler) && seen.add(r.paddler));
    // open tables keep the divisions' own finisher counts (results files can miss a DNF or a
    // hidden profile); age tables count only the paddlers known to be in the bracket
    const divs = {};
    g.forEach(r => { const k = r.division || r.craft; divs[k] = Math.max(divs[k] || 0, r.field || 0); });
    const oneDiv = Object.keys(divs).length === 1;
    const field = t.a ? list.length : Math.max(list.length, Object.values(divs).reduce((x, y) => x + y, 0));
    list.forEach((r, i) => out.push(Object.assign({}, r, {
      place: !byTime && oneDiv && !t.a ? r.place : i + 1, field, divPlace: r.place, divField: r.field })));
  });
  return out;
}
// Season stat leaders for a class: wins, podiums, races and miles raced in one year, with places
// counted across the class by finish time (as on the rankings). Top three per stat.
function ppLeaders(rows, tab, year) {
  const pool = rows.filter(r => r.raceObj && r.raceObj.year === year && r.dist && r.dist.miles >= PP_RANK_MI);
  pool.__all = rows.__all || rows;
  const by = {};
  ppTabPlace(pool, tab, year).forEach(r => {
    const x = by[r.paddler] = by[r.paddler] || { pid: r.paddler, wins: 0, podiums: 0, races: 0, miles: 0 };
    x.races++; x.miles += r.dist.miles || 0;
    if (r.place === 1) x.wins++;
    if (r.place && r.place <= 3) x.podiums++;
  });
  const all = Object.values(by);
  const top = (k, k2) => all.filter(x => x[k] > 0).sort((a, b) => b[k] - a[k] || b[k2] - a[k2]).slice(0, 3);
  return { wins: top('wins', 'podiums'), podiums: top('podiums', 'wins'), races: top('races', 'miles'), miles: top('miles', 'races') };
}

// The class picked on one rankings view is the one shown on the next (kept on this device).
function usePpClass() {
  const [k, setK] = usePpState(() => { try { return ppTab(localStorage.getItem('pt_class') || 'men-unlimited-0').key; } catch (e) { return 'men-unlimited-0'; } });
  const set = v => { setK(v); try { localStorage.setItem('pt_class', v); } catch (e) { /* private mode */ } };
  return [k, set];
}
function PpClassPicker({ value, onChange, compact }) {
  const t = ppTab(value), b = t.b === 'all' ? 'unlimited' : t.b;
  if (compact) {                       // one short row of dropdowns, like a sports site's standings filters
    const Sel = ({ label, items, cur, mk }) => (
      <label className="pp-cls-sel"><span className="pr-sr">{label}</span>
        <select value={String(cur)} onChange={e => onChange(mk(items.find(([v]) => String(v) === e.target.value)[0]))}>
          {items.map(([v, l]) => <option key={v} value={String(v)}>{l}</option>)}
        </select>
      </label>
    );
    return (
      <div className="pp-cls pp-cls-compact">
        <Sel label="Gender" items={PP_GENDERS} cur={t.g} mk={g => g + '-' + b + '-' + t.a}/>
        <Sel label="Board" items={PP_BOARDS} cur={b} mk={v => t.g + '-' + v + '-' + t.a}/>
        <Sel label="Age" items={PP_AGES} cur={t.a} mk={a => t.g + '-' + b + '-' + a}/>
      </div>
    );
  }
  const Seg = ({ label, items, cur, mk, cls }) => (
    <div className={'hx-seg ' + (cls || '')} role="tablist" aria-label={label}>
      {items.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={v === cur} className={v === cur ? 'on' : ''} onClick={() => onChange(mk(v))}>{l}</button>)}
    </div>
  );
  return (
    <div className="pp-cls">
      <div className="pp-cls-row">
        <Seg label="Gender" cls="pp-cls-g" items={PP_GENDERS} cur={t.g} mk={g => g + '-' + b + '-' + t.a}/>
        <Seg label="Age" cls="pp-cls-a" items={PP_AGES} cur={t.a} mk={a => t.g + '-' + b + '-' + a}/>
      </div>
      <Seg label="Board" items={PP_BOARDS} cur={b} mk={v => t.g + '-' + v + '-' + t.a}/>
    </div>
  );
}

// Places gained or lost since the season's previous counted race, as on a sports site's standings.
function ppRankMoves(rows, season, tab, withCat, ranked) {
  let last = '';
  ranked.forEach(x => x.rs.forEach(r => { if (r.date > last) last = r.date; }));
  if (!last) return {};
  const prev = ppRankings(rows.filter(r => !r.date || r.date < last), season, tab, withCat).ranked;
  if (!prev.length) return {};
  const was = {}; prev.forEach((x, i) => { was[x.pid] = i + 1; });
  const mv = {}; ranked.forEach((x, i) => { mv[x.pid] = was[x.pid] ? was[x.pid] - (i + 1) : null; });
  mv.__race = (ranked.find(x => x.rs.some(r => r.date === last)) || { rs: [] }).rs.find(r => r.date === last);
  return mv;
}
// Why a paddler ranks where they do (owner, 2026-12-15): the races that count, place in class,
// each adjustment that changed the points, and the sum. Season standings pass `season` (Catalina
// takes its final's ×1.25 there and no turnout tier); power rankings give every race the turnout tier.
function ppWhyDate(d) { return d && d.length === 10 ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : ''; }
function ppWhyBits(r, season) {
  const out = [`${ppOrd(r.place)} of ${r.field}`];
  if (r.field < PP_RANK_SMALL) out.push(`small class ×${PP_RANK_SMALL_X}`);
  if (season && ppRankCat(r)) out.push(`Catalina ×${PP_RANK_CAT}`);
  else if (r.raceN && ppTurnX(r.raceN) !== 1) out.push(`${r.raceN} paddlers ×${ppX2(ppTurnX(r.raceN))}`);
  if (ppLenX(r) !== 1) out.push(`${r.dist.miles} mi ×${ppLenX(r)}`);
  return out;
}
function PpWhy({ x, season }) {
  const fmt = v => String(Math.round(v * 10) / 10);
  const best = x.rs.filter(r => x.best.has(r)).sort((a, b) => b.pts - a.pts);
  const rest = x.rs.filter(r => !x.best.has(r));
  const parts = best.map(r => fmt(r.pts));
  const row = r => (
    <li key={r.race + r.distance} className={x.best.has(r) ? 'on' : 'off'}>
      <span className="pp-why-r"><b>{ppShortRace(r.raceObj.name)}</b>{r.date && <span className="pp-why-dt">{ppWhyDate(r.date)}</span>}</span>
      <span className="pp-why-pts">{fmt(r.pts)}</span>
      <span className="pp-why-d">{ppWhyBits(r, season).join(', ')}</span>
    </li>
  );
  return (
    <div className="pp-why">
      <p className="pp-why-h">Best {PP_RANK_BEST} count</p>
      <ol className="pp-why-l">{best.map(row)}</ol>
      {rest.length > 0 && <><p className="pp-why-h">Not counted</p><ol className="pp-why-l">{rest.map(row)}</ol></>}
      <p className="pp-why-sum">{best.length > 1 ? <>{parts.join(' + ')} = </> : 'Total '}<b>{x.score.toFixed(1)}</b>
        {best.length < PP_RANK_BEST && <span>. {PP_RANK_BEST - best.length} more {PP_RANK_BEST - best.length === 1 ? 'race' : 'races'} would add to this</span>}</p>
    </div>
  );
}
function ppRankings(rows, season, tab, withCat) {
  const sz = ppRankSizes(rows, season, withCat);
  const end = ppSeasonEnd(rows, season);
  const pool = rows.filter(r => ppInSeason(r, season, end) && r.dist && r.dist.miles >= PP_RANK_MI && ppRankQual(r));
  pool.__all = rows;
  const by = {};
  ppTabPlace(pool, tab, season).forEach(r => {
    const pts = ppRankScore(r, withCat, ppRankTier(r, sz.n[r.race]));
    if (pts == null) return;
    (by[r.paddler] = by[r.paddler] || []).push(Object.assign({}, r, { pts, raceN: sz.n[r.race] }));
  });
  const ranked = Object.entries(by).map(([pid, rs]) => {
    // one result per race (a paddler in two divisions of the same race keeps the better one)
    const per = {};
    rs.forEach(r => { if (!per[r.race] || r.pts > per[r.race].pts) per[r.race] = r; });
    const kept = Object.values(per).sort((a, b) => b.pts - a.pts);
    const best = kept.slice(0, PP_RANK_BEST);
    const tot = best.reduce((s, r) => s + r.pts, 0);
    return { pid, rs: kept.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')), best: new Set(best),
             score: Math.round(10 * tot) / 10, n: kept.length, top: kept[0] ? kept[0].pts : 0 };
  }).sort((a, b) => b.score - a.score || b.n - a.n || b.top - a.top);
  const full = ranked.filter(x => x.n >= PP_RANK_MIN);
  return { ranked, full, one: [], sizes: sz, end };
}

// Leaderboard rows stay one line (name, race count, score); the per-race breakdown opens on tap.
function usePpOpen() {
  const [open, setOpen] = React.useState(null);
  return [open, pid => setOpen(o => (o === pid ? null : pid))];
}
function PpRacesBtn({ open, onClick, children, warn }) {
  return (
    <button type="button" className={'pp-rank-more' + (open ? ' on' : '') + (warn ? ' warn' : '')} aria-expanded={open} onClick={onClick}
            title={warn ? 'Fewer than 3 races: score reduced. Tap for the breakdown.' : 'Tap for the breakdown'}>
      {children}<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
    </button>
  );
}

// ▲2 / ▼1 / NEW under a standings place: the move since the season's previous counted race.
function PpMv({ m }) {
  if (m === undefined || m === 0) return null;
  if (m === null) return <span className="pp-mv pp-mv-new" title="New since the last race">NEW</span>;
  return m > 0 ? <span className="pp-mv pp-mv-up" title={'Up ' + m + ' since the last race'}>▲{m}</span>
               : <span className="pp-mv pp-mv-dn" title={'Down ' + -m + ' since the last race'}>▼{-m}</span>;
}

// Season and power rankings are two views of one section: a switch at the top of both.
function PpRankTabs({ on, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  return (
    <nav className="pr-view pr-view-nav" aria-label="Rankings">
      {[['rankings', 'Season standings'], ['power', 'Power rankings']].map(([id, l]) => (
        <K.PrLink key={id} className={on === id ? 'on' : ''} hrefFor={hrefFor} go={go} id={id}>
          <span aria-current={on === id ? 'page' : undefined}>{l}</span></K.PrLink>
      ))}
    </nav>
  );
}

// "This is me" set: where you stand, one tap from your row (Strava and FotMob pin the viewer like this)
function PpYou({ list, rankOf, shownN, onMore }) {
  const K = window.PaddleRacesKit;
  const ss = K.usePrSeason ? K.usePrSeason() : null;
  const me = ss && ss.me;
  const i = me ? list.findIndex(x => x.pid === me.id) : -1;
  if (i < 0) return null;
  const jump = () => {
    if (i >= shownN) onMore();
    setTimeout(() => { const el = document.getElementById('pp-rk-' + me.id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 60);
  };
  return <button type="button" className="pp-you" onClick={jump}>You're <b>#{rankOf(list[i], i)}</b><span>Show my row</span></button>;
}

// Race page, "This is me" set: your history on this course (Strava's "your PR" on a segment)
function PpYouHere({ race, people, others, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const ss = K.usePrSeason ? K.usePrSeason() : null;
  const me = ss && ss.me;
  if (!me || !people) return null;
  const byId = {}; [race].concat(others || []).forEach(r => { byId[r.id] = r; });
  const mine = (people.results || []).filter(r => r.paddler === me.id && byId[r.race] && r.place && PP_PRONE.includes(r.craft));
  if (!mine.length) return null;
  const n = {}; mine.forEach(r => { n[r.distance] = (n[r.distance] || 0) + 1; });
  const main = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
  const timed = mine.filter(r => r.distance === main && ppSecs(r.time));
  const best = timed.sort((a, b) => ppSecs(a.time) - ppSecs(b.time))[0];
  const here = mine.find(r => r.race === race.id);
  const yr = r => byId[r.race].year;
  const line = r => `${ppOrd(r.place)}${r.field ? ' of ' + r.field : ''}${r.time ? ', ' + r.time : ''}`;
  return (
    <aside className="pp-youhere" aria-label="You at this race">
      <b>You at {race.name}</b>
      <span>{mine.length} race{mine.length === 1 ? '' : 's'} here.{' '}
        {here && mine.length === 1 ? <>You were {line(here)}.</>
          : here && here === best ? <>{yr(here)} was your best: {line(here)}.</>
          : <>{best ? <>Best time {best.time} in {yr(best)} ({ppOrd(best.place)}{best.field ? ' of ' + best.field : ''}).</> : ''}{here ? <> In {yr(here)}: {line(here)}.</> : ''}</>}</span>
      <K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + me.id}>Your profile</K.PrLink>
    </aside>
  );
}

function PpRankings({ people, races, cond, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const seasons = usePpMemo(() => ppSeasons(rows.filter(r => r.dist && r.dist.miles >= PP_RANK_MI && r.place && ppRankQual(r))), [rows]);
  // a profile's "Season rank" opens the rankings at that season
  const seasonAsked = () => { try { const v = Number(sessionStorage.getItem('pt_rank_season')); sessionStorage.removeItem('pt_rank_season'); return v || null; } catch (e) { return null; } };
  const [season, setSeason] = usePpState(seasonAsked);
  usePpEffect(() => {
    const f = () => { const v = seasonAsked(); if (v) setSeason(v); };
    window.addEventListener('pt-rank-season', f);
    return () => window.removeEventListener('pt-rank-season', f);
  }, []);
  const [tab, setTab0] = usePpClass();
  const [more, setMore] = usePpState(false);
  const setTab = v => { setTab0(v); setMore(false); };
  const [openRow, flipRow] = usePpOpen();
  const ssMe = K.usePrSeason ? K.usePrSeason() : null;
  const me = ssMe && ssMe.me;
  const [withCat, setWithCat] = usePpState(() => { try { return localStorage.getItem('pt_rank_cat') !== '0'; } catch (e) { return true; } });
  const flipCat = () => { const v = !withCat; setWithCat(v); setMore(false); try { localStorage.setItem('pt_rank_cat', v ? '1' : '0'); } catch (e) { /* ignore */ } };
  const y = season || seasons[0];
  const { ranked, sizes } = usePpMemo(() => ppRankings(rows, y, tab, withCat), [rows, y, tab, withCat]);
  const moves = usePpMemo(() => ppRankMoves(rows, y, tab, withCat, ranked), [rows, y, tab, withCat, ranked]);
  const names = usePpMemo(() => Object.fromEntries((people.paddlers || []).map(p => [p.id, p.name])), [people]);
  // finished seasons only: a season ends at its Catalina Classic (or, with none listed, once none of its races is still to come)
  const today = new Date().toISOString().slice(0, 10);
  const left = usePpMemo(() => {
    const cat = {}; (races.races || []).forEach(r => { if (r.series === 'catalina-classic' && r.date) cat[r.year] = r.date; });
    return new Set((races.races || []).filter(r => r.date && r.date >= today && (!cat[r.year] || r.date <= cat[r.year])).map(r => r.year));
  }, [races, today]);
  const champs = usePpMemo(() => seasons.filter(s => !left.has(s) && s <= Number(today.slice(0, 4))).map(s => ({
    y: s, w: ppRankings(rows, s, tab, withCat).full.slice(0, 3),
  })).filter(c => c.w.length), [rows, seasons, left, today, withCat, tab]);
  usePpEffect(() => {
    if (window.__setPageMeta) window.__setPageMeta({
      title: `Prone Paddleboard Rankings ${y || ''}: Season Leaderboard`.trim(),
      desc: `${y || ''} California prone paddleboard season rankings for men and women by board (Unlimited, 14', Stock) and age (open, 40+, 50+, 60+), from the Catalina Classic and its qualifier races.`.trim(),
    });
  }, [y]);
  const TOP = 50;
  const shown = more ? ranked : ranked.slice(0, TOP);
  return (
    <div className="pr-wrap">
      <h1 className="pr-title">Rankings {y ? (seasons.length > 1
        ? <label className="pp-yr-sel"><span className="pr-sr">Season</span>
            <select value={String(y)} onChange={e => { setSeason(Number(e.target.value)); setMore(false); }}>
              {seasons.map(s2 => <option key={s2} value={String(s2)}>{s2}</option>)}
            </select></label>
        : <span className="pr-year">{y}</span>) : null}</h1>
      <PpRankTabs on="rankings" hrefFor={hrefFor} go={go}/>
      {/* one row of filters; the fine print and options sit under the list */}
      <div className="pp-rk-filters">
        <PpClassPicker value={tab} onChange={setTab} compact/>
      </div>
      <p className="pr-muted pr-small pp-rank-sub">Best {PP_RANK_BEST} results from Catalina and its qualifiers{withCat ? '' : ' (Catalina left out)'}. <span className="pp-warn-key">Gold race counts</span> mean fewer than {PP_RANK_MIN} races, so a lower score.</p>
      <PpYou list={ranked} rankOf={(x, i) => i + 1} shownN={shown.length} onMore={() => setMore(true)}/>
      {ranked.length > 0 && moves.__race && <p className="pp-mv-note">▲▼ since {ppShortRace(moves.__race.raceObj.name)}</p>}
      {ranked.length ? (
        <ol className="pp-rank">
          {shown.map((x, i) => (
            <li key={x.pid} id={'pp-rk-' + x.pid} className={'pp-rank-row' + (me && me.id === x.pid ? ' pp-rank-me' : '')}>
              <span className="pp-rank-n">{i + 1}{moves.__race && <PpMv m={moves[x.pid]}/>}</span>
              <span className="pp-rank-main">
                <K.PrLink className="pp-rank-name" hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}>{K.PrAvatar && <K.PrAvatar id={x.pid} name={names[x.pid]} size={26}/>}<span className="pp-rank-nm">{names[x.pid] || x.pid}</span></K.PrLink>
                <PpRacesBtn open={openRow === x.pid} onClick={() => flipRow(x.pid)} warn={x.n < PP_RANK_MIN}>
                  {x.rs.length} race{x.rs.length === 1 ? '' : 's'}</PpRacesBtn>
                {openRow === x.pid && <PpWhy x={x} season/>}
              </span>
              <b className="pp-rank-pts">{x.score.toFixed(1)}</b>
            </li>
          ))}
        </ol>
      ) : <p className="pr-muted">No {ppTabLabel(tab)} qualifier results in {y} yet.</p>}
      {ranked.length > shown.length && <button type="button" className="pr-btn-more" onClick={() => setMore(true)}>Show all {ranked.length}</button>}
      <div className="pp-rank-opts">
        <button type="button" role="switch" aria-checked={withCat} className={'pp-cat' + (withCat ? ' on' : '')} onClick={flipCat}>
        <span className="pp-cat-k" aria-hidden="true"><i/></span>Include Catalina
        </button>
        <details className="pp-how"><summary>How scoring works</summary>
        <ul className="pp-how-l">
          <li><b>Races:</b> Catalina and its qualifiers, January to Catalina</li>
          <li><b>Each race:</b> the share of your class you beat, so a win is 100 and midfield about 50</li>
          <li><b>Big races count more:</b> 100+ paddlers count in full (a win = 100); 50–99 ×0.92, 25–49 ×0.83, 10–24 ×0.67, under 10 ×0.5{withCat ? `. Catalina ×${PP_RANK_CAT}` : ''}. Classes under 5 finishers ×0.8</li>
          <li><b>Distance:</b> 15+ miles ×1.1, under 8 miles ×0.9</li>
          <li><b>Score:</b> your best {PP_RANK_BEST} results added up</li>
          <li><b>Classes:</b> gender, board and age, placed by finish time. Age comes from the age divisions you've raced</li>
        </ul></details>
        {ranked.length > 0 && <div className="pt-share-row"><PpShare label="Share top 10" spec={() => {
        const tl = ppTabLabel(tab);
        return { kicker: 'Season rankings', title: `${y} rankings`, sub: tl + (withCat ? ' · Catalina + qualifiers' : ' · qualifiers, no Catalina'),
          file: ppSlug(`paddletracker rankings ${y} ${tl}`), foot: 'Total of best ' + PP_RANK_BEST + ' races',
          rows: ranked.slice(0, 10).map((x, i) => ({ n: i + 1, name: names[x.pid] || x.pid, val: x.score.toFixed(1) })) };
      }}/></div>}
      </div>
      {champs.length > 0 && (
        <section className="pr-group" aria-labelledby="pp-champ-h">
          <h2 className="pr-h2" id="pp-champ-h">{ppTabLabel(tab)} season champions</h2>
          <ul className="pp-champ">
            {champs.map(c => (
              <li key={c.y}>
                <button type="button" className="pp-champ-y" onClick={() => { setSeason(c.y); setMore(false); window.scrollTo(0, 0); }}>{c.y}</button>
                <span className="pp-champ-w">
                  <span className="pp-champ-1"><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + c.w[0].pid}>{names[c.w[0].pid] || c.w[0].pid}</K.PrLink></span>
                  {c.w.length > 1 && <span className="pp-champ-rest">{c.w.slice(1).map((x, i) => (
                    <span key={x.pid}>{i ? ', ' : ''}<i>{['2nd', '3rd'][i]}</i> <K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}>{names[x.pid] || x.pid}</K.PrLink></span>))}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="pr-foot">Unofficial. Worked out from the results posted by each race.</p>
    </div>
  );
}

// ── Share images: 1080×1350 cards (Instagram portrait) drawn on a canvas ──────────
// spec = { kicker, title, sub, rows: [{ n, name, val, hl }], foot, file }
async function ppShareDraw(spec) {
  const W = 1080, H = 1350, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  try { await Promise.all(['900 80px Fraunces', '600 40px Inter', '500 40px "DM Mono"', '700 30px Inter'].map(f => document.fonts.load(f))); } catch (e) { /* system fonts */ }
  const SANS = 'Inter, system-ui, sans-serif', SERIF = SANS, MONO = SANS;   // one family, like the site
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0E3550'); g.addColorStop(1, '#071F30');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  // swell lines along the bottom
  x.strokeStyle = 'rgba(255,255,255,0.06)'; x.lineWidth = 3;
  for (let k = 0; k < 7; k++) {
    x.beginPath();
    for (let i = 0; i <= W; i += 12) { const yy = H - 70 - k * 34 + Math.sin(i / 90 + k * 0.9) * 10; i ? x.lineTo(i, yy) : x.moveTo(i, yy); }
    x.stroke();
  }
  const L = 84;
  const fit = (t, font, max) => { x.font = font; if (x.measureText(t).width <= max) return t; while (t.length > 1 && x.measureText(t + '…').width > max) t = t.slice(0, -1); return t + '…'; };
  const wrap = (t, max) => { const out = []; let line = ''; t.split(' ').forEach(w => { const tt = line ? line + ' ' + w : w; if (x.measureText(tt).width > max && line) { out.push(line); line = w; } else line = tt; }); if (line) out.push(line); return out; };
  // brand
  x.fillStyle = '#E8C26A'; x.font = '700 28px ' + SANS; x.textBaseline = 'alphabetic';
  x.fillText('Paddletracker', L, 118);
  const bw = x.measureText('Paddletracker').width;
  x.fillStyle = 'rgba(255,255,255,0.55)'; x.font = '600 28px ' + SANS;
  x.fillText(spec.kicker || '', L + bw + 28, 118);
  // title
  let y = 232;
  x.fillStyle = '#FFFFFF'; let ts = 92; x.font = `900 ${ts}px ${SERIF}`;
  let lines = wrap(spec.title || '', W - 2 * L);
  if (lines.length > 2) { ts = 72; x.font = `900 ${ts}px ${SERIF}`; lines = wrap(spec.title || '', W - 2 * L).slice(0, 3); }
  lines.forEach(l => { x.fillText(l, L, y); y += ts * 1.08; });
  if (spec.sub) { x.fillStyle = 'rgba(255,255,255,0.7)'; x.font = '500 36px ' + SANS; x.fillText(fit(spec.sub, '500 36px ' + SANS, W - 2 * L), L, y + 6); y += 56; }
  // rows
  const rows = (spec.rows || []).slice(0, 10);
  const top = y + 30, bottom = H - 170, rh = Math.min(104, (bottom - top) / Math.max(rows.length, 1));
  const fs = Math.round(Math.min(46, rh * 0.5));
  rows.forEach((r, i) => {
    const yy = top + i * rh;
    if (r.hl) { x.fillStyle = 'rgba(232,194,106,0.16)'; x.beginPath(); x.roundRect ? x.roundRect(L - 24, yy, W - 2 * L + 48, rh - 10, 18) : x.rect(L - 24, yy, W - 2 * L + 48, rh - 10); x.fill(); }
    else if (i) { x.fillStyle = 'rgba(255,255,255,0.10)'; x.fillRect(L, yy - 5, W - 2 * L, 2); }
    const mid = yy + (rh - 10) / 2 + fs * 0.36;
    x.fillStyle = i < 3 && !spec.plain ? '#E8C26A' : 'rgba(255,255,255,0.55)'; x.font = `500 ${fs}px ${MONO}`;
    x.fillText(String(r.n == null ? '' : r.n), L, mid);
    x.font = `500 ${fs}px ${MONO}`; const vw = r.val ? x.measureText(r.val).width : 0;
    x.fillStyle = '#FFFFFF'; x.font = `600 ${fs}px ${SANS}`; const nx = spec.plain ? 150 : 110;
    x.fillText(fit(r.name || '', `600 ${fs}px ${SANS}`, W - 2 * L - nx - vw - 30), L + nx, mid);
    if (r.val) { x.fillStyle = 'rgba(255,255,255,0.9)'; x.font = `500 ${fs}px ${MONO}`; x.textAlign = 'right'; x.fillText(r.val, W - L, mid); x.textAlign = 'left'; }
  });
  // footer
  x.fillStyle = 'rgba(255,255,255,0.85)'; x.font = '600 32px ' + SANS; x.fillText('thetunatracker.com/sd/paddle', L, H - 92);
  if (spec.foot) { x.fillStyle = 'rgba(255,255,255,0.5)'; x.font = '500 26px ' + SANS; x.textAlign = 'right'; x.fillText(fit(spec.foot, '500 26px ' + SANS, 420), W - L, H - 92); x.textAlign = 'left'; }
  return c;
}
function ppSlug(t) { return String(t || 'paddletracker').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60); }
function PpShareSheet({ spec, onClose }) {
  const [url, setUrl] = usePpState(null);
  const [file, setFile] = usePpState(null);
  usePpEffect(() => {
    let dead = false, u = null;
    ppShareDraw(spec).then(c => c.toBlob(b => {
      if (dead || !b) return;
      u = URL.createObjectURL(b); setUrl(u);
      try { setFile(new File([b], (spec.file || ppSlug(spec.title)) + '.png', { type: 'image/png' })); } catch (e) { /* old Safari */ }
    }, 'image/png'));
    const esc = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => { dead = true; if (u) URL.revokeObjectURL(u); document.removeEventListener('keydown', esc); };
  }, []);
  const canShare = file && navigator.canShare && navigator.canShare({ files: [file] });
  const share = () => navigator.share({ files: [file], title: spec.title }).catch(() => {});
  const name = (spec.file || ppSlug(spec.title)) + '.png';
  return ReactDOM.createPortal(
    <div className="pt-share-bg" onClick={onClose}>
      <div className="pt-share" role="dialog" aria-modal="true" aria-label="Share image" onClick={e => e.stopPropagation()}>
        <div className="pt-share-img">{url ? <img src={url} alt={spec.title}/> : <span className="pr-muted">Drawing…</span>}</div>
        <div className="pt-share-btns">
          {canShare && <button type="button" className="pt-share-go" onClick={share}>Share</button>}
          {url && <a className={canShare ? 'pt-share-dl' : 'pt-share-go'} href={url} download={name}>Save image</a>}
          <button type="button" className="pt-share-x" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>, document.body);
}
function PpShare({ spec, label, className }) {
  const [open, setOpen] = usePpState(false);
  return <>
    <button type="button" className={'pt-share-btn' + (className ? ' ' + className : '')} onClick={() => setOpen(true)} aria-label={label || 'Share image'}>
      <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path d="M10 2.5v10M6 6.5l4-4 4 4M4 11v5.5h12V11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
      <span>{label || 'Share'}</span></button>
    {open && <PpShareSheet spec={typeof spec === 'function' ? spec() : spec} onClose={() => setOpen(false)}/>}
  </>;
}

function PpRaceResults({ race, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const [dv, setDv] = usePpState(null);   // one division at a time once there are more than two
  if (!people) return null;
  const names = {};
  (people.paddlers || []).forEach(p => { names[p.id] = p.name; });
  const rows = (people.results || []).filter(r => r.race === race.id && names[r.paddler])
    .sort((a, b) => (a.distance || '').localeCompare(b.distance || '') || (a.craft || '').localeCompare(b.craft || '') || (a.place || 99) - (b.place || 99));
  if (!rows.length) return null;
  // one block per distance and division: the top 5 shown, everyone else behind a tap
  const multiDist = new Set(rows.map(r => r.distance)).size > 1;
  const blocks = [];
  rows.forEach(r => {
    const d = (race.distances || []).find(x => x.id === r.distance);
    const k = (multiDist && d ? d.label + ', ' : '') + (r.division || r.craft || '');
    let b = blocks.find(x => x.k === k);
    if (!b) { b = { k, rows: [] }; blocks.push(b); }
    b.rows.push(r);
  });
  // headline divisions first: Unlimited, 14', Stock men, then the women's divisions
  const prio = r => (ppRankWomen(r) ? 4 : 0) + ({ 'Prone unlimited': 0, "Prone 14'": 1, 'Prone stock': 2 }[r.craft] ?? 3);
  const dOrder = id => Math.max(0, (race.distances || []).findIndex(d => d.id === id));
  blocks.sort((a, b) => dOrder(a.rows[0].distance) - dOrder(b.rows[0].distance) || prio(a.rows[0]) - prio(b.rows[0]) || (b.rows[0].field || 0) - (a.rows[0].field || 0));
  // Results rows read like a pro results table (owner, 2026-12-16): place first, then the paddler,
  // then the time with the gap to the class winner under it.
  const Row = ({ r, win }) => {
    const gap = r.place > 1 && win != null && ppSecs(r.time) != null ? ppSecs(r.time) - win : null;
    return (
      <li className="pr-rr pp-rr pp-res">
        <span className="pp-res-pl">{r.place || '–'}</span>
        <K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + r.paddler}>{names[r.paddler]}</K.PrLink>
        <b>{r.time || '—'}{win != null && <small>{gap != null && gap >= 0 ? ppFmt(gap, true) : '\u00a0'}</small>}</b>
      </li>
    );
  };
  const TOP = 5;
  // podium for the headline division: the biggest Unlimited men's field, else the biggest field
  const head = blocks.slice().sort((a, b) => {
    const u = x => (x.rows[0].craft === 'Prone unlimited' && !ppRankWomen(x.rows[0]) ? 1 : 0);
    return u(b) - u(a) || (b.rows[0].field || b.rows.length) - (a.rows[0].field || a.rows.length);
  })[0];
  const pick = dv === 'all' || blocks.some(b => b.k === dv) ? dv : head && head.k;
  const shown = blocks.length > 2 && pick !== 'all' ? blocks.filter(b => b.k === pick) : blocks;
  const solo = blocks.length > 2 && pick !== 'all' && shown.length === 1;
  const shareSpec = b => ({ kicker: 'Results', title: race.name + (race.year ? ' ' + race.year : ''),
    sub: ppDivName(b.k) + (b.rows[0].field ? ', ' + b.rows[0].field + (b.rows[0].field === 1 ? ' finisher' : ' finishers') : ''), file: ppSlug(race.name + ' ' + (race.year || '') + ' ' + b.k),
    foot: race.date ? K.prDate(race.date, { month: 'short', day: 'numeric', year: 'numeric' }) : '',
    rows: b.rows.filter(r => r.place).slice(0, 8).map(r => ({ n: r.place, name: names[r.paddler], val: r.time || '' })) });
  const pod = head ? [1, 2, 3].map(n => head.rows.find(r => r.place === n)).filter(Boolean) : [];
  const gap = r => { const a = ppSecs(pod[0].time), b = ppSecs(r.time); if (!a || !b || b <= a) return ''; const d = b - a; return '+' + (d >= 3600 ? Math.floor(d / 3600) + ':' + String(Math.floor(d / 60) % 60).padStart(2, '0') + ':' : Math.floor(d / 60) + ':') + String(Math.round(d % 60)).padStart(2, '0'); };
  return (
    <section className="pr-group" aria-labelledby="pr-rr-h">
      <h2 className="pr-h2" id="pr-rr-h">Results</h2>
      {pod.length === 3 && (
        <div className="pp-pod" aria-label={'Podium, ' + ppDivName(head.k)}>
          <span className="pp-pod-k">{ppDivName(head.k)}</span>
          <ol className="pp-pod-row">
            {[pod[1], pod[0], pod[2]].map(r => (
              <li key={r.paddler} className={'pp-pod-' + r.place}>
                <K.PrLink className="pp-pod-a" hrefFor={hrefFor} go={go} id={'paddler-' + r.paddler}>
                  {K.PrAvatar && <K.PrAvatar id={r.paddler} name={names[r.paddler]} size={r.place === 1 ? 64 : 50}/>}
                  <b>{names[r.paddler]}</b>
                </K.PrLink>
                <span className="pp-pod-t">{r.time || ''}</span>
                {r.place > 1 && <span className="pp-pod-g">{gap(r)}</span>}
                <span className="pp-pod-step"><i>{r.place}</i></span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {blocks.length > 2 && (
        <div className="pp-rk-filters pp-rr-pick">
          <label className="pp-cls-sel"><span className="pr-sr">Division</span>
            <select value={pick} onChange={e => setDv(e.target.value)}>
              {blocks.map(b => <option key={b.k} value={b.k}>{ppDivName(b.k)}{b.rows[0].field ? ' (' + b.rows[0].field + ')' : ''}</option>)}
              <option value="all">All {blocks.length} divisions</option>
            </select></label>
          {solo && <PpShare className="pt-share-sm" label="Share" spec={() => shareSpec(shown[0])}/>}
        </div>
      )}
      {shown.map(b => (
        <div key={b.k} className="pp-rr-block">
          {solo ? <h3 className="pr-sr">{ppDivName(b.k)}</h3>   /* the dropdown above names it; Share sits beside the dropdown */
            : <h3 className="pp-rr-h"><i className={'pr-dvdot ' + (K.prDvClass ? K.prDvClass(ppDivName(b.k)) : '')} aria-hidden="true"/>{ppDivName(b.k)}<small>{b.rows[0].field ? ' ' + b.rows[0].field + (b.rows[0].field === 1 ? ' finisher' : ' finishers') : ''}</small>
              <PpShare className="pt-share-sm" label="Share" spec={() => shareSpec(b)}/></h3>}
          <ul className="pr-list">{b.rows.slice(0, TOP).map(r => <Row key={r.paddler + r.distance} r={r} win={ppSecs(b.rows[0].time)}/>)}</ul>
          {b.rows.length > TOP && <details className="pr-more"><summary>Full results</summary>
            <ul className="pr-list">{b.rows.slice(TOP).map(r => <Row key={r.paddler + r.distance} r={r} win={ppSecs(b.rows[0].time)}/>)}</ul></details>}
        </div>
      ))}
    </section>
  );
}


// ── Contenders (upcoming race pages): power-ranked paddlers who have raced this event ──
function ppContenders(rows, race, tab, today) {
  const here = {};
  const pool = rows.filter(r => r.raceObj.series === race.series && r.place && r.date && r.date < today);
  pool.__all = rows;
  ppTabPlace(pool, tab, Number(today.slice(0, 4))).forEach(r => {
    const h = here[r.paddler];
    if (!h || r.place < h.place || (r.place === h.place && r.date > h.date)) here[r.paddler] = r;
  });
  const P = ppPower(rows, tab, today);
  const list = P.list.filter(x => here[x.pid]).slice(0, 6).map(x => Object.assign({}, x, { here: here[x.pid] }));
  return { list, total: P.list.length };
}
function PpContenders({ race, people, races, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const rows = usePpMemo(() => ppRows(people, races, null), [people, races]);
  const names = usePpMemo(() => Object.fromEntries((people.paddlers || []).map(p => [p.id, p.name])), [people]);
  const [tab, setTab] = usePpClass();
  const today = new Date().toISOString().slice(0, 10);
  const C = usePpMemo(() => ppContenders(rows, race, tab, today), [rows, race.id, tab, today]);
  const anyHere = usePpMemo(() => rows.some(r => r.raceObj.series === race.series && r.place && r.date < today), [rows, race.id]);
  if (!anyHere) return null;
  return (
    <section className="pr-group pp-cont" aria-labelledby="pp-cont-h">
      <h2 className="pr-h2" id="pp-cont-h">Who to watch</h2>
      <PpClassPicker value={tab} onChange={setTab} compact/>
      {C.list.length ? <ol className="pp-cont-list">
        {C.list.map(x => (
          <li key={x.pid}>
            <span className="pp-cont-rk" title="Power ranking">#{x.rank}</span>
            <K.PrLink className="hx-who" hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}>{K.PrAvatar && <K.PrAvatar id={x.pid} name={names[x.pid]} size={34}/>}<span>{names[x.pid]}</span></K.PrLink>
            <span className="pp-cont-here">Best here <b>{ppOrd(x.here.place)}</b> '{String(x.here.raceObj.year).slice(2)}</span>
          </li>
        ))}
      </ol> : <p className="pr-muted pr-small">No power-ranked {ppTabLabel(tab)} paddlers have raced it yet.</p>}
    </section>
  );
}

// ── Power rankings: current form over the last 12 months ────────────────────────
// Every prone race of 3+ miles (not only qualifiers), scored like the season rankings:
// place in division × race size (vs the biggest race in the window) × 0.8 for tiny
// divisions, no Catalina bonus (Catalina counts as the size of the biggest other race); total of the best 3.
// Movement compares with the table as it stood the day before the latest race.
function ppPowerTable(rows, tab, end) {
  const start = new Date(Date.parse(end + 'T12:00:00Z') - 365 * 864e5).toISOString().slice(0, 10);
  const inWin = r => r.date && r.date.length === 10 && r.date > start && r.date <= end;
  const n = {};
  rows.forEach(r => { if (inWin(r) && r.place && r.dist && r.dist.miles >= PP_RANK_MI) n[r.race] = (n[r.race] || 0) + 1; });
  // Catalina gets no final's bonus here (power is current form, not the season), only the turnout tier
  const by = {};
  const pool = rows.filter(r => inWin(r) && r.dist && r.dist.miles >= PP_RANK_MI);
  pool.__all = rows;
  ppTabPlace(pool, tab, Number(end.slice(0, 4))).forEach(r => {
    const b0 = ppRankPts(r); if (b0 == null) return;
    const pts = Math.round(10 * b0 * (r.field < PP_RANK_SMALL ? PP_RANK_SMALL_X : 1) * ppPowerTier(r, n[r.race] || 0) * ppLenX(r)) / 10;
    (by[r.paddler] = by[r.paddler] || []).push(Object.assign({}, r, { pts, raceN: n[r.race] || 0 }));
  });
  return Object.entries(by).map(([pid, rs]) => {
    const per = {};
    rs.forEach(r => { if (!per[r.race] || r.pts > per[r.race].pts) per[r.race] = r; });
    const kept = Object.values(per).sort((a, b) => b.pts - a.pts);
    const best = kept.slice(0, PP_RANK_BEST);
    const tot = best.reduce((t, r) => t + r.pts, 0);
    return { pid, rs: kept.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')), best: new Set(best),
             score: Math.round(10 * tot) / 10, n: kept.length };
  }).sort((a, b) => b.score - a.score || b.n - a.n);
}
function ppPower(rows, tab, today) {
  const dates = [...new Set(rows.filter(r => r.date && r.date.length === 10 && r.date <= today && r.place).map(r => r.date))].sort();
  const last = dates[dates.length - 1] || today;
  const before = new Date(Date.parse(last + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);
  const now = ppPowerTable(rows, tab, today);
  const prev = ppPowerTable(rows, tab, before);
  const prevRank = {}; prev.forEach((x, i) => { prevRank[x.pid] = i + 1; });
  const first = {};
  rows.forEach(r => { if (r.date && (!first[r.paddler] || r.date < first[r.paddler])) first[r.paddler] = r.date; });
  const start = new Date(Date.parse(today + 'T12:00:00Z') - 365 * 864e5).toISOString().slice(0, 10);
  now.forEach((x, i) => { x.rank = i + 1; x.prev = prevRank[x.pid] || null; x.move = x.prev ? x.prev - x.rank : null; x.rookie = first[x.pid] > start; });
  const lastRace = rows.find(r => r.date === last);
  return { list: now, last, lastRace: lastRace ? lastRace.raceObj : null,
           movers: now.slice(0, 40).filter(x => x.move > 0).sort((a, b) => b.move - a.move).slice(0, 5),
           rookies: now.filter(x => x.rookie).slice(0, 5) };
}
function PpPower({ people, races, cond, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const [tab, setTab0] = usePpClass();
  const [more, setMore] = usePpState(false);
  const setTab = v => { setTab0(v); setMore(false); };
  const [openRow, flipRow] = usePpOpen();
  const ssMe = K.usePrSeason ? K.usePrSeason() : null;
  const me = ssMe && ssMe.me;
  const today = new Date().toISOString().slice(0, 10);
  const P = usePpMemo(() => ppPower(rows, tab, today), [rows, tab, today]);
  const names = usePpMemo(() => Object.fromEntries((people.paddlers || []).map(p => [p.id, p.name])), [people]);
  usePpEffect(() => {
    if (window.__setPageMeta) window.__setPageMeta({
      title: 'Prone Paddleboard Power Rankings: Current Form',
      desc: 'Who is paddling best right now: California prone paddleboard power rankings over the last 12 months, with biggest movers and rookies to watch.',
    });
  }, []);
  const Name = ({ pid, size }) => <K.PrLink className="pp-rank-name" hrefFor={hrefFor} go={go} id={'paddler-' + pid}>{K.PrAvatar && <K.PrAvatar id={pid} name={names[pid]} size={size || 26}/>}<span className="pp-rank-nm">{names[pid] || pid}</span></K.PrLink>;
  const Move = ({ x }) => x.move == null ? <span className="pw-mv pw-new">New</span>
    : x.move > 0 ? <span className="pw-mv pw-up" aria-label={'up ' + x.move}>▲{x.move}</span>
    : x.move < 0 ? <span className="pw-mv pw-dn" aria-label={'down ' + -x.move}>▼{-x.move}</span>
    : <span className="pw-mv" aria-label="no change">–</span>;
  const shown = more ? P.list.slice(0, 100) : P.list.slice(0, 25);
  return (
    <div className="pr-wrap">
      <h1 className="pr-title">Power rankings</h1>
      <PpRankTabs on="power" hrefFor={hrefFor} go={go}/>
      <p className="pr-muted pr-small">Every prone race of 3 miles or more in the last 12 months. <span className="pp-warn-key">Gold race counts</span> mean fewer than {PP_RANK_MIN} races, so a lower score.</p>
      <div className="pp-rk-filters"><PpClassPicker value={tab} onChange={setTab} compact/></div>
      <PpYou list={P.list.slice(0, 100)} rankOf={x => x.rank} shownN={shown.length} onMore={() => setMore(true)}/>
      {P.list.length ? (
        <ol className="pp-rank">
          {shown.map(x => (
            <li key={x.pid} id={'pp-rk-' + x.pid} className={'pp-rank-row' + (me && me.id === x.pid ? ' pp-rank-me' : '')}>
              <span className="pp-rank-n">{x.rank}</span>
              <span className="pp-rank-main">
                <span className="pw-name-row"><Name pid={x.pid}/><Move x={x}/>{x.rookie && <span className="pw-rookie">Rookie</span>}</span>
                <PpRacesBtn open={openRow === x.pid} onClick={() => flipRow(x.pid)} warn={x.n < PP_RANK_MIN}>
                  {x.rs.length} race{x.rs.length === 1 ? '' : 's'}</PpRacesBtn>
                {openRow === x.pid && <PpWhy x={x}/>}
              </span>
              <b className="pp-rank-pts">{x.score.toFixed(1)}</b>
            </li>
          ))}
        </ol>
      ) : <p className="pr-muted">No races in the last 12 months.</p>}
      {!more && P.list.length > shown.length && <button type="button" className="pr-btn-more" onClick={() => setMore(true)}>Show top 100</button>}
      <div className="pp-rank-opts">
        <details className="pp-how"><summary>How it works</summary>
          <ul className="pp-how-l">
            <li><b>Races:</b> every prone race 3+ mi in the last 12 months</li>
            <li><b>Scoring:</b> like the <K.PrLink className="pr-inline" hrefFor={hrefFor} go={go} id="rankings">season standings</K.PrLink>, with no Catalina bonus, and every prone race counts with the same big-race and distance edges</li>
            <li><b>Arrows:</b> the move since {P.lastRace ? ppShortRace(P.lastRace.name) : 'the latest race'}</li>
          </ul></details>
        {P.list.length > 0 && <div className="pt-share-row"><PpShare label="Share top 10" spec={() => {
        const tl = ppTabLabel(tab);
        return { kicker: 'Power rankings', title: 'Power rankings', sub: tl + ' · current form, last 12 months',
          file: ppSlug(`paddletracker power rankings ${tl} ${today}`), foot: 'As of ' + K.prDate(today, { month: 'short', day: 'numeric', year: 'numeric' }),
          rows: P.list.slice(0, 10).map(x => ({ n: x.rank, name: (names[x.pid] || x.pid) + (x.move > 0 ? '  ▲' + x.move : x.move < 0 ? '  ▼' + -x.move : ''), val: x.score.toFixed(1) })) };
      }}/></div>}
      </div>
      {/* movers and rookies after the list (owner, 2026-12-16: the rankings come first on a phone) */}
      {(P.movers.length > 0 || P.rookies.length > 0) && (
        <div className="pw-cards">
          {P.movers.length > 0 && <div className="pw-card"><span className="ph-card-k">Biggest movers</span>
            <ol>{P.movers.map(x => <li key={x.pid}><Name pid={x.pid} size={22}/><span className="pw-up">▲{x.move} to #{x.rank}</span></li>)}</ol></div>}
          {P.rookies.length > 0 && <div className="pw-card"><span className="ph-card-k">Top rookies</span>
            <ol>{P.rookies.map(x => <li key={x.pid}><Name pid={x.pid} size={22}/><span>#{x.rank}</span></li>)}</ol></div>}
        </div>
      )}
      <p className="pr-foot">Unofficial. Worked out from the results posted by each race.</p>
    </div>
  );
}

// ── Course records: fastest time on this course across every year we have ──────
// Same series and the same distance (within 0.3 mi, so a changed course starts fresh),
// fastest per board class, men and women apart.
const PP_REC_CLS = [["Prone unlimited", 'Unlimited'], ["Prone 14'", "14'"], ['Prone stock', 'Stock'], ['Prone', 'Prone']];
function ppCourseRecords(race, races, people) {
  const ds = (race.distances || []).filter(d => d.miles);
  if (!ds.length || !people || !races) return [];
  const same = (races.races || []).filter(r => r.series === race.series);
  const byId = {}; same.forEach(r => { byId[r.id] = r; });
  const names = {}; (people.paddlers || []).forEach(p => { names[p.id] = p.name; });
  return ds.map(d => {
    const best = {}; let first = null;
    (people.results || []).forEach(x => {
      const r = byId[x.race]; if (!r || !names[x.paddler]) return;
      const xd = (r.distances || []).find(z => z.id === x.distance);
      if (!xd || !xd.miles || Math.abs(xd.miles - d.miles) > 0.3) return;
      const secs = ppSecs(x.time); if (!secs) return;
      const cls = PP_REC_CLS.find(c => c[0] === x.craft); if (!cls) return;
      const women = (x.div && x.div.gender) === 'women' || /women/i.test(x.division || '');
      const k = (women ? 'Women ' : '') + cls[1];
      if (!best[k] || secs < best[k].secs) best[k] = { k, secs, time: x.time, pid: x.paddler, name: names[x.paddler], year: r.year, race: r.id };
      if (!first || r.year < first) first = r.year;
    });
    const order = ['Unlimited', "14'", 'Stock', 'Prone', 'Women Unlimited', "Women 14'", 'Women Stock', 'Women Prone'];
    return { d, first, rows: order.filter(k => best[k]).map(k => best[k]) };
  }).filter(x => x.rows.length);
}
// ── Past winners (race pages): Unlimited men and the fastest woman, per edition ──
function ppPastWinners(race, others, people) {
  const names = {}; (people.paddlers || []).forEach(p => { names[p.id] = p.name; });
  const ids = new Set(others.map(r => r.id));
  const byRace = {};
  (people.results || []).forEach(r => {
    if (!ids.has(r.race) || r.place !== 1 || !names[r.paddler] || !PP_PRONE.includes(r.craft)) return;
    const w = (r.div && r.div.gender) === 'women' || /women/i.test(r.division || '');
    const k = w ? 'w' : r.craft === 'Prone unlimited' ? 'u' : null;
    if (!k) return;
    const o = (byRace[r.race] = byRace[r.race] || {});
    // longest distance first, then the fastest time among the division winners
    const ed = others.find(x => x.id === r.race);
    const mi = ((ed.distances || []).find(d => d.id === r.distance) || {}).miles || 0;
    const sec = ppSecs(r.time) || 1e9;
    const cur = o[k];
    if (!cur || mi > cur.mi || (mi === cur.mi && sec < cur.sec)) o[k] = { pid: r.paddler, name: names[r.paddler], time: r.time, mi, sec };
  });
  return others.filter(r => byRace[r.id] && r.id !== race.id && (!r.date || r.date < new Date().toISOString().slice(0, 10)))
    .sort((a, b) => (b.year || 0) - (a.year || 0)).map(r => ({ r, u: byRace[r.id].u, w: byRace[r.id].w }));
}
function PpPastWinners({ race, races, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const rows = usePpMemo(() => ppPastWinners(race, races.races || [], people), [race.id, races, people]);
  const [all, setAll] = usePpState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, 6);
  const W = ({ x }) => x ? <K.PrLink className="pp-pw-who" hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}><span>{x.name}</span><em>{x.time || ''}</em></K.PrLink> : <span className="pr-muted">—</span>;
  return (
    <section className="pr-group pp-pw" aria-labelledby="pp-pw-h">
      <h2 className="pr-h2" id="pp-pw-h">Past winners</h2>
      <div className="pp-pw-tbl" role="table">
        <div className="pp-pw-row pp-pw-th" role="row"><span>Year</span><span>Unlimited</span><span>Women</span></div>
        {shown.map(({ r, u, w }) => (
          <div key={r.id} className="pp-pw-row" role="row">
            <K.PrLink className="pp-pw-yr" hrefFor={hrefFor} go={go} id={r.id}>{r.year}</K.PrLink>
            <W x={u}/><W x={w}/>
          </div>
        ))}
      </div>
      {!all && rows.length > shown.length && <button type="button" className="pr-btn-more" onClick={() => setAll(true)}>All {rows.length} years</button>}
    </section>
  );
}

function PpCourseRecords({ race, races, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const recs = ppCourseRecords(race, races, people);
  if (!recs.length) return null;
  const multi = recs.length > 1;
  return (
    <section className="pr-group" aria-labelledby="pp-rec-h">
      <h2 className="pr-h2" id="pp-rec-h">Course records</h2>
      {recs.map(({ d, first, rows }) => (
        <div key={d.id} className="pp-rr-block">
          <h3 className="pp-rr-h">{multi ? (d.label || '') + ', ' : ''}{K.prMiles ? K.prMiles(d.miles) : d.miles + ' mi'}<small>{first ? ' since ' + first : ''}</small></h3>
          <ul className="pr-list">{rows.map(x => (
            <li key={x.k} className="pr-rr pp-rr pp-rec">
              <span className="pp-rec-k">{x.k}</span>
              <span className="pp-rec-who"><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + x.pid}>{x.name}</K.PrLink> <K.PrLink className="pp-rec-y" hrefFor={hrefFor} go={go} id={x.race}>{x.year}</K.PrLink></span>
              <b>{x.time}</b>
            </li>
          ))}</ul>
        </div>
      ))}
    </section>
  );
}

window.PaddlePaddlers = { ppTurnX, ppLenX, ppRankTier, ppPowerTier, ppLeaders, PpClassPicker, usePpClass, ppTab, ppTabLabel, ppTabPlace, ppInfo, ppAgeIn, ppAgeBracket, ppPowerTable, PP_BOARDS, PP_AGES, PP_GENDERS, PpPastWinners, ppPastWinners, PpContenders, ppContenders, ppAthleteStats, ppRows, ppOrd, ppShortRace, ppSeasonEnd, PP_RANK_TABS, ppRankCat, ppRankQual, PpShare, ppShareDraw, PpPower, ppPower, PpCourseRecords, ppCourseRecords, PpRankings, ppRankings, ppRankPts, ppRankScore, PpIndex, PpProfile, PpRaceResults, PpPredictBox, ppPredict, PpYouHere, PpGroup, ppBestByYear, ppRivals, ppWithin, ppRivalSummary, ppSelLabel, ppBestOf, ppSeasonChange };
