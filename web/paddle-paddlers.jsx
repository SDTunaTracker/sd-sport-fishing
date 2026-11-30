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
function ppPct(r) {
  if (!r.place || !r.field) return null;
  return r.field === 1 ? 100 : Math.round(100 * (r.field - r.place) / (r.field - 1));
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
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const seriesOpts = usePpMemo(() => {
    const m = {};
    rows.forEach(r => { m[r.raceObj.series] = r.raceObj.name; });
    return Object.entries(m).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const list = (people.paddlers || []).filter(p => !p.crew).map(p => {
    const mine = rows.filter(r => r.paddler === p.id);
    return { p, mine, crafts: [...new Set(mine.map(r => r.craft))] };
  }).filter(x => (!q || x.p.name.toLowerCase().includes(q.toLowerCase()))
    && (!craft || x.crafts.includes(craft))
    && (!series || x.mine.some(r => r.raceObj.series === series)))
    .sort((a, b) => a.p.name.localeCompare(b.p.name));
  return (
    <div className="pr-wrap">
      <K.PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="">← Races</K.PrLink>
      <h1 className="pr-title">Paddlers</h1>
      {groups && (groups.groups || []).length > 0 && (
        <p className="pp-groups">{groups.groups.map(g => <K.PrLink key={g.id} className="pr-chip pp-gchip" hrefFor={hrefFor} go={go} id={'group-' + g.id}>{g.name.replace(/^The /, '')}</K.PrLink>)}</p>
      )}
      <div className="pr-filters">
        <input className="pr-input" type="search" placeholder="Search name" value={q} onChange={e => setQ(e.target.value)} aria-label="Search paddlers"/>
        <select className="pr-input" value={craft} onChange={e => setCraft(e.target.value)} aria-label="Division">
          <option value="">All divisions</option>
          {PP_CLASSES.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
        </select>
        <select className="pr-input" value={series} onChange={e => setSeries(e.target.value)} aria-label="Race">
          <option value="">All races</option>
          {seriesOpts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <ul className="pr-list">
        {list.map(({ p, mine, crafts }) => (
          <li key={p.id}>
            <K.PrLink className="pr-row pr-row-pp" hrefFor={hrefFor} go={go} id={'paddler-' + p.id}>
              <span className="pr-row-main">
                <span className="pr-row-name">{p.name}</span>
                <span className="pr-row-sub">{mine.length} result{mine.length === 1 ? '' : 's'}{mine[0] ? ' · last: ' + mine[0].raceObj.name + ' ' + (mine[0].raceObj.year || '') : ''}</span>
                <span className="pr-chips">{crafts.map(c => <span key={c} className="pr-chip">{c}</span>)}</span>
              </span>
            </K.PrLink>
          </li>
        ))}
      </ul>
      {!list.length && <p className="pr-muted">{(people.paddlers || []).length ? 'No paddlers match.' : 'No paddlers listed yet.'}</p>}
      <p className="pr-foot">Paddlers listed by the site owner. Results typed in from public race results. <a href={people.remove}>Remove my profile</a></p>
    </div>
  );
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
        <div className="pr-yoy-h">{yrs[0].raceObj.name}{yrs[0].dist && yrs[0].dist.label !== yrs[0].raceObj.name ? ' · ' + yrs[0].dist.label : ''}</div>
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

function PpH2H({ me, rows, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const mine = rows.filter(r => r.paddler === me.id && (r.secs || r.place));
  const out = (people.paddlers || []).filter(p => p.id !== me.id && !p.crew).map(p => {
    let w = 0, l = 0;
    const gaps = [];
    mine.forEach(a => {
      // same race and distance; faster time wins (places only count within one division)
      const b = rows.find(r => r.paddler === p.id && r.key === a.key && r.race === a.race);
      if (!b) return;
      if (a.secs && b.secs) {
        if (a.secs < b.secs) w++; else if (a.secs > b.secs) l++;
        gaps.push(a.secs - b.secs);
      } else if (a.place && b.place && a.division && a.division === b.division) {
        if (a.place < b.place) w++; else if (a.place > b.place) l++;
      }
    });
    gaps.sort((x, y) => x - y);
    const med = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
    return { p, w, l, med, n: w + l };
  }).filter(x => x.n > 0).sort((a, b) => b.n - a.n || a.p.name.localeCompare(b.p.name)).slice(0, 10);
  if (!out.length) return <p className="pr-muted pr-small">No shared races with other listed paddlers yet.</p>;
  return (
    <ul className="pr-h2h">
      {out.map(x => (
        <li key={x.p.id}>
          <K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + x.p.id}>{x.p.name}</K.PrLink>
          <b>{x.w}–{x.l}</b>
          {x.med != null && <span className="pr-muted">median {x.med <= 0 ? ppFmt(-x.med) + ' ahead' : ppFmt(x.med) + ' behind'}</span>}
        </li>
      ))}
    </ul>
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
    if (!r.place || !r.field || r.field < PP_MIN_FIELD || r.place > r.field) return;
    const y = r.raceObj.year, f = r.place / r.field, b = out[y];
    if (!b || f < b.f || (f === b.f && r.field > b.r.field)) out[y] = { r, f };
  });
  return out;
}
function ppShortRace(name) { return name.replace(/^(NAC|The) /, '').replace(/ (Ocean )?(Challenge|Classic|Championships?|Paddleboard Race|Race)$/, ''); }
function PpBest({ b, short }) {
  if (!b) return null;
  const r = b.r, top = Math.max(1, Math.round(100 * b.f));
  return short
    ? <span title={`${r.raceObj.name} · ${ppOrd(r.place)} of ${r.field} · ${r.division || r.craft}`}>top {top}%<small>{ppShortRace(r.raceObj.name)}</small></span>
    : <>{ppShortRace(r.raceObj.name)} · {ppOrd(r.place)} of {r.field} · <b>top {top}%</b> <small className="pr-muted">{r.division || r.craft}</small></>;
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
  const W = 600, H = 170, L = 44, R = 10, T = 10, B = 24;
  const vals = pts.flatMap(r => [r.pace, r.adj].filter(Boolean));
  const lo = Math.min(...vals) * 0.97, hi = Math.max(...vals) * 1.03;
  const t0 = Date.parse(pts[0].raceObj.date), t1 = Date.parse(pts[pts.length - 1].raceObj.date);
  const x = d => L + (W - L - R) * (t1 === t0 ? 0.5 : (Date.parse(d) - t0) / (t1 - t0));
  const y = v => T + (H - T - B) * ((v - lo) / (hi - lo));          // faster (lower) pace at the top
  const ticks = [lo, (lo + hi) / 2, hi].map(v => Math.round(v / 15) * 15);
  const adj = pts.filter(r => r.adj);
  return (
    <figure className="pp-fig">
      <svg className="pr-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Pace by race, minutes per mile; adjusted pace as a line">
        {ticks.map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="pr-grid"/><text x={L - 6} y={y(v) + 4} className="pr-ax" textAnchor="end">{ppFmt(v)}</text></g>)}
        {pts.map((r, i) => <circle key={'r' + i} className="pp-raw" cx={x(r.raceObj.date)} cy={y(r.pace)} r="3"><title>{r.raceObj.name} {r.raceObj.year}: {ppFmt(r.pace)}/mi raw</title></circle>)}
        {adj.length > 1 && <polyline className="pr-line" points={adj.map(r => x(r.raceObj.date) + ',' + y(r.adj)).join(' ')}/>}
        {adj.map((r, i) => <circle key={'a' + i} className="pr-pt" cx={x(r.raceObj.date)} cy={y(r.adj)} r="3.5"><title>{r.raceObj.name} {r.raceObj.year}: {ppFmt(r.adj)}/mi adj</title></circle>)}
        <text x={L} y={H - 6} className="pr-ax">{pts[0].raceObj.year}</text>
        <text x={W - R} y={H - 6} className="pr-ax" textAnchor="end">{pts[pts.length - 1].raceObj.year}</text>
      </svg>
      <figcaption className="pp-key"><i className="pp-key-adj"/>Adj <i className="pp-key-raw"/>Raw · min/mi, faster up</figcaption>
    </figure>
  );
}

function PpPerf({ mine, perf, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  const idx = usePpMemo(() => ppFieldIndex(people), [people]);
  const rows = usePpMemo(() => ppPerfRows(mine, perf, idx), [mine, perf, idx]);
  if (!rows.length) return null;
  const avg = xs => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
  const raw = avg(rows.map(r => r.pace)), adjs = rows.filter(r => r.adj).map(r => r.adj), adj = avg(adjs);
  const lg = adjs.map(v => Math.log(v)), mu = avg(lg);
  const sd = lg.length > 2 ? Math.sqrt(lg.reduce((s, v) => s + (v - mu) ** 2, 0) / (lg.length - 1)) : null;
  const fp = ppMed(rows.map(r => r.fpct).filter(v => v != null));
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
      <h2 className="pr-h2" id="pp-perf-h">Pace</h2>
      <dl className="pp-tiles">
        <div><dt>Avg</dt><dd>{ppPaceS(raw)}<small>/mi · {ppMph(raw)} mph</small></dd></div>
        {adj != null && <div><dt>Adj</dt><dd>{ppPaceS(adj)}<small>/mi · {ppMph(adj)} mph</small></dd></div>}
        {sd != null && <div><dt>Consistency</dt><dd>±{Math.round(100 * (Math.exp(sd) - 1))}%</dd></div>}
        {fp != null && <div><dt>Field</dt><dd>{fp}%<small> median</small></dd></div>}
      </dl>
      <PpTrend rows={rows}/>
      <details className="pr-more">
        <summary>By year</summary>
        <div className="pp-tbl" role="table">
          <div className="pp-tr pp-th" role="row"><span>Year</span><span>Races</span><span>Pace</span><span>Adj</span><span>Field</span></div>
          {years.map(y => {
            const ry = rows.filter(r => r.raceObj.year === y), a2 = ry.filter(r => r.adj).map(r => r.adj);
            const f2 = ppMed(ry.map(r => r.fpct).filter(v => v != null));
            return <React.Fragment key={y}><div className="pp-tr" role="row"><span>{y}</span><span>{ry.length}</span><span>{ppPaceS(avg(ry.map(r => r.pace)))}</span>
              <span>{a2.length ? ppPaceS(avg(a2)) : '—'}</span><span>{f2 != null ? f2 + '%' : '—'}</span></div>
              {bestY[y] && <div className="pp-tr-best" role="row"><span>Best</span><span><PpBest b={bestY[y]}/></span></div>}</React.Fragment>;
          })}
        </div>
      </details>
      <details className="pr-more">
        <summary>Personal bests</summary>
        <ul>
          {Object.values(best).sort((a, b) => a.raceObj.name.localeCompare(b.raceObj.name)).map(r => (
            <li key={r.key}><b>{r.raceObj.name}{r.dist.label && r.dist.label !== r.raceObj.name ? ' · ' + r.dist.label : ''}</b> {r.time}
              {' '}<K.PrLink hrefFor={hrefFor} go={go} id={r.race}>{r.raceObj.year}</K.PrLink></li>
          ))}
          {bands.map(({ l, top }) => <li key={l}><b>{l}, adj</b> {ppFmt(top.adj)}/mi · {top.raceObj.name} {top.raceObj.year}</li>)}
        </ul>
      </details>
      <details className="pr-more">
        <summary>Field % by race</summary>
        <ul>{rows.filter(r => r.fpct != null).map(r => <li key={r.race + r.distance}><b>{r.raceObj.name} {r.raceObj.year}</b> {r.fpct}%</li>)}</ul>
      </details>
      <p className="pr-muted pr-small">Adj: race-day effect taken out (course, distance, wind), scaled to an average race. Field: share of the prone field you beat.</p>
    </section>
  );
}

// predicted finish for one paddler at one upcoming race-distance: time and place ranges
function ppPredict(perf, pid, key) {
  const me = perf && perf.a && perf.a[pid], u = perf && perf.upcoming && perf.upcoming[key];
  if (!me || !u) return null;
  const qs = (u.tail != null ? perf.backtest.qWind : perf.backtest.q) || perf.backtest.q;
  const q = qs[me[1] <= 2 ? 'few' : 'more'];
  const t = y => Math.exp(y) * u.miles;
  const mine = t(me[0] + (perf.c[me[2]] || 0) + u.base + u.wind);
  const others = u.field.filter(p => p !== pid && perf.a[p]).map(p => t(perf.a[p][0] + (perf.c[perf.a[p][2]] || 0) + u.base + u.wind));
  const newT = t(perf.aNew + u.base + u.wind);
  for (let i = 0; i < (u.newcomers || 0); i++) others.push(newT);
  const size = u.size + (u.field.includes(pid) || u.fieldFrom === 'recent' ? 0 : 1);   // a typical field, not the union of past fields
  const share = others.length ? others.filter(s => s < mine).length / others.length : 0;
  const p0 = 1 + share * (size - 1);
  const bands = Array.isArray(qs.place) ? qs.place : [Object.assign({ from: 0 }, qs.place)];
  const qp = bands.filter(b => share >= b.from).pop() || bands[0];      // error band for that position
  return {
    lo: mine * Math.exp(q.lo), hi: mine * Math.exp(q.hi), mid: mine,
    pLo: Math.max(1, Math.floor(p0 + qp.lo * size)), pHi: Math.min(size, Math.ceil(p0 + qp.hi * size)),
    size, from: u.fieldFrom, wind: u.tail != null,
  };
}
function ppOrd(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function PpPredLine({ p }) {
  return <><b>{ppFmt(p.lo)}–{ppFmt(p.hi)}</b> · <b>{ppOrd(p.pLo)}–{ppOrd(p.pHi)}</b> <span className="pr-muted">of ~{p.size}{p.from === 'registered' ? ' registered' : ''}{p.wind ? ' · wind in' : ''}</span></>;
}
function ppTypical(perf) {
  const b = perf.backtest;
  return `Typical miss ±${Math.round(b.timeErrPct.model)}% time, ±${Math.round(b.placeErr.model)} places (${b.n.toLocaleString()} past results; last pace alone: ±${Math.round(b.timeErrPct.baseline)}%).`;
}

// paddler page: their upcoming races (raced the course before, or registered)
function PpPredictions({ me, mine, perf, races, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  if (!perf || !perf.ship || !perf.a[me.id]) return null;
  const byId = {};
  (races.races || []).forEach(r => { byId[r.id] = r; });
  const raced = new Set(mine.map(r => r.raceObj.series + '|' + r.distance));
  const items = Object.keys(perf.upcoming).map(k => {
    const [rid, did] = k.split('|'), r = byId[rid];
    if (!r) return null;
    const u = perf.upcoming[k];
    if (!raced.has(r.series + '|' + did) && !u.field.includes(me.id)) return null;
    const d = (r.distances || []).find(x => x.id === did) || {};
    return { k, r, d, p: ppPredict(perf, me.id, k), reg: u.fieldFrom === 'registered' && u.field.includes(me.id) };
  }).filter(x => x && x.p).sort((a, b) => (a.r.date || a.r.dateEst || '').localeCompare(b.r.date || b.r.dateEst || ''));
  if (!items.length) return null;
  return (
    <section className="pr-group" aria-labelledby="pp-pred-h">
      <h2 className="pr-h2" id="pp-pred-h">Predicted</h2>
      <ul className="pp-pred">
        {items.map(x => (
          <li key={x.k}>
            <K.PrLink hrefFor={hrefFor} go={go} id={x.r.id}>{x.r.name} {x.r.year}</K.PrLink>
            <small>{[x.d.label, x.reg ? 'registered' : ''].filter(Boolean).join(' · ')}</small>
            <span><PpPredLine p={x.p}/></span>
          </li>
        ))}
      </ul>
      <p className="pr-muted pr-small">{ppTypical(perf)}</p>
    </section>
  );
}

// race page: "Predict my race"
function PpPredictBox({ race, perf, people }) {
  const [q, setQ] = usePpState('');
  const keys = perf && perf.ship ? (race.distances || []).map(d => race.id + '|' + d.id).filter(k => perf.upcoming[k]) : [];
  const names = usePpMemo(() => (people && people.paddlers || []).filter(p => perf && perf.a[p.id]), [people, perf]);
  if (!keys.length || !names.length) return null;
  const hit = names.find(p => p.name.toLowerCase() === q.trim().toLowerCase());
  const listId = 'pp-names-' + race.id;
  return (
    <section className="pr-group pp-predict" aria-labelledby="pp-pb-h">
      <h2 className="pr-h2" id="pp-pb-h">Predict my race</h2>
      <input className="pr-input" list={listId} placeholder="Your name" value={q} onChange={e => setQ(e.target.value)} aria-label="Paddler name"/>
      <datalist id={listId}>{names.map(p => <option key={p.id} value={p.name}/>)}</datalist>
      {hit && (
        <ul className="pp-pred">
          {keys.map(k => {
            const p = ppPredict(perf, hit.id, k), d = (race.distances || []).find(x => race.id + '|' + x.id === k);
            return p && <li key={k}><span>{d.label}</span><span><PpPredLine p={p}/></span></li>;
          })}
        </ul>
      )}
      {q && !hit && <p className="pr-muted pr-small">Pick a name with past results.</p>}
      <p className="pr-muted pr-small">{ppTypical(perf)}</p>
    </section>
  );
}

function PpProfile({ id, people, races, cond, perf, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  ppNoindex();
  usePpEffect(() => { window.scrollTo(0, 0); }, [id]);
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const me = (people.paddlers || []).find(p => p.id === id);
  if (!me) {
    return <div className="pr-wrap"><h1 className="pr-title">Paddler not found</h1><K.PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="paddlers">← Paddlers</K.PrLink></div>;
  }
  const mine = rows.filter(r => r.paddler === me.id);
  const crafts = [...new Set(mine.map(r => r.craft))];
  const years = [...new Set(mine.map(r => r.raceObj.year).filter(Boolean))].sort();
  return (
    <div className="pr-wrap">
      <K.PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="paddlers">← Paddlers</K.PrLink>
      <h1 className="pr-title">{me.name}</h1>
      {(() => {
        const y = Number((K.prToday ? K.prToday() : new Date().toISOString()).slice(0, 4)), b = ppBestByYear(mine)[y];
        return b ? <p className="pp-best-top"><span>Best race {y}</span> <PpBest b={b}/></p> : null;
      })()}
      <p className="pr-meta">{crafts.join(', ') || 'No results yet'}{mine.length ? ` · ${mine.length} race${mine.length === 1 ? '' : 's'}` : ''}{years.length ? ' · ' + years[0] + (years.length > 1 ? '–' + years[years.length - 1] : '') : ''}</p>

      {perf && <PpPredictions me={me} mine={mine} perf={perf} races={races} hrefFor={hrefFor} go={go}/>}
      {perf && <PpPerf mine={mine} perf={perf} people={people} hrefFor={hrefFor} go={go}/>}
      {mine.length > 0 && (
        <section className="pr-group">
          <h2 className="pr-h2">Results</h2>
          <div className="pr-res" role="table" aria-label="Race results">
            <div className="pr-res-row pr-leg-head" role="row">
              <span role="columnheader">Race</span><span role="columnheader">Time</span><span role="columnheader">Place</span>
              <span role="columnheader">Pace</span><span role="columnheader">Conditions</span>
            </div>
            {mine.map(r => (
              <div key={r.race + r.distance} className="pr-res-row" role="row">
                <span role="cell" className="pr-res-race">
                  <K.PrLink hrefFor={hrefFor} go={go} id={r.race}>{r.raceObj.name} {r.raceObj.year}</K.PrLink>
                  <small>{[r.dist && r.dist.label, r.division || r.craft].filter(Boolean).join(' · ')}</small>
                </span>
                <span role="cell">{r.time || '—'}</span>
                <span role="cell">{r.place ? r.place + (r.field ? '/' + r.field : '') : '—'}{r.pct != null && <small>{r.pct}%</small>}</span>
                <span role="cell">{r.pace ? ppFmt(r.pace) + '/mi' : '—'}</span>
                <span role="cell">{r.cond ? <><K.PrPill label={r.cond.label}/><small>{r.cond.reason.split(';')[0]}</small></> : '—'}
                  {r.source && <a className="pr-src-link" href={r.source} target="_blank" rel="noopener nofollow">results ↗</a>}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="pr-group"><h2 className="pr-h2">Year over year</h2><PpYoY rows={mine} hrefFor={hrefFor} go={go}/></section>
      {mine.some(r => r.pct != null) && <section className="pr-group"><h2 className="pr-h2">Division placing</h2><PpPctChart rows={mine}/><p className="pr-muted pr-small">100% = won the division.</p></section>}
      <section className="pr-group"><h2 className="pr-h2">Head to head</h2><PpH2H me={me} rows={rows} people={people} hrefFor={hrefFor} go={go}/></section>
      <p className="pr-foot">Results typed in from public race results; each links to its source. <a href={people.remove}>Remove my profile</a></p>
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
  const [year, setYear] = usePpState('');
  const g = groups && (groups.groups || []).find(x => x.id === id);
  const rows = usePpMemo(() => ppRows(people, races, cond), [people, races, cond]);
  const idx = usePpMemo(() => ppFieldIndex(people), [people]);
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
  // per member: latest race, adjusted pace (last 2 seasons), year-over-year change
  const thisYear = Number(today.slice(0, 4));
  const stat = g.members.map(m => {
    const rs = (by[m] || []).slice().sort((a, b) => (b.raceObj.date || '').localeCompare(a.raceObj.date || ''));
    const yrs = [...new Set(rs.map(r => r.raceObj.year))].sort((a, b) => b - a);
    const adjOf = ys => avg(rs.filter(r => r.adj && ys.includes(r.raceObj.year)).map(r => r.adj));
    const cur = adjOf(yrs.slice(0, 2));
    const yoy = yrs.length > 1 && adjOf([yrs[0]]) && adjOf([yrs[1]]) ? adjOf([yrs[0]]) / adjOf([yrs[1]]) - 1 : null;
    return { m, name: names[m] || m, rs, last: rs[0], adj: cur, yoy, spark: rs.filter(r => r.adj).slice().reverse().map(r => r.adj),
             best: ppBestByYear(rows.filter(r => r.paddler === m))[thisYear] };
  });
  const board = [
    ['Fastest (adj)', stat.filter(s => s.adj).sort((a, b) => a.adj - b.adj).slice(0, 5).map(s => [s, ppFmt(s.adj) + '/mi'])],
    ['Most races', stat.filter(s => s.rs.length).sort((a, b) => b.rs.length - a.rs.length).slice(0, 5).map(s => [s, s.rs.length])],
    ['Most improved', stat.filter(s => s.yoy != null && s.yoy < 0).sort((a, b) => a.yoy - b.yoy).slice(0, 5).map(s => [s, Math.round(-100 * s.yoy) + '% faster'])],
  ];
  // results: group-only, newest first, by race edition
  const years = [...new Set(mine.map(r => r.raceObj.year))].sort((a, b) => b - a);
  const shown = mine.filter(r => !year || String(r.raceObj.year) === year);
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
  const UpList = ({ list }) => list.map(x => (
    <div key={x.k} className="pp-up">
      <div className="pp-up-h"><K.PrLink hrefFor={hrefFor} go={go} id={x.r.id}>{x.r.name} {x.r.year}</K.PrLink>
        <small>{[x.r.date ? K.prDate(x.r.date, { month: 'short', day: 'numeric' }) : x.r.dateEst ? '~' + K.prDate(x.r.dateEst, { month: 'short', day: 'numeric' }) : '', x.d.label].filter(Boolean).join(' · ')}</small></div>
      <ul className="pp-pred">{x.who.map(w => <li key={w.m}><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + w.m}>{names[w.m]}</K.PrLink>
        {w.p && <span><PpPredLine p={w.p}/></span>}</li>)}</ul>
    </div>
  ));
  return (
    <div className="pr-wrap">
      <K.PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="paddlers">← Paddlers</K.PrLink>
      <h1 className="pr-title">{g.name}</h1>
      <p className="pr-meta">{g.members.length + (g.noProfile || []).length} paddlers · {mine.length} results</p>

      <section className="pr-group" aria-labelledby="pg-roster">
        <h2 className="pr-h2" id="pg-roster">Roster</h2>
        <div className="pp-tbl" role="table">
          <div className="pp-tr pp-th pp-tr-ros" role="row"><span>Paddler</span><span>Latest</span><span>Best ’{String(thisYear).slice(2)}</span><span>Adj</span><span>Trend</span></div>
          {stat.slice().sort((a, b) => (a.adj || 1e9) - (b.adj || 1e9)).map(s => (
            <div key={s.m} className="pp-tr pp-tr-ros" role="row">
              <span><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + s.m}>{s.name}</K.PrLink></span>
              <span>{s.last ? <K.PrLink hrefFor={hrefFor} go={go} id={s.last.race}>{s.last.raceObj.name.replace(/ (Ocean )?(Challenge|Classic|Paddleboard Race|Race)$/, '')} ’{String(s.last.raceObj.year).slice(2)}</K.PrLink> : '—'}</span>
              <span className="pp-best-cell">{s.best ? <PpBest b={s.best} short/> : '—'}</span>
              <span>{s.adj ? ppFmt(s.adj) : '—'}</span>
              <span className="pp-trend"><PpSpark vals={s.spark}/>{s.yoy != null && <small className={s.yoy < 0 ? 'pr-faster' : 'pr-slower'}>{s.yoy < 0 ? '−' : '+'}{Math.abs(Math.round(100 * s.yoy))}%</small>}</span>
            </div>
          ))}
          {(g.noProfile || []).map(n => (
            <div key={n.name} className="pp-tr pp-tr-ros" role="row"><span>{n.name} <small className="pr-muted" title={n.note}>no results</small></span><span>—</span><span>—</span><span>—</span><span/></div>
          ))}
        </div>
        <p className="pr-muted pr-small">Adj: last two seasons, race-day effect taken out. Trend: adj pace by race (up = faster); % = latest season vs the one before.</p>
      </section>

      <section className="pr-group" aria-labelledby="pg-board">
        <h2 className="pr-h2" id="pg-board">Leaderboard</h2>
        <div className="pp-board">
          {board.map(([t, list]) => (
            <div key={t}><h3>{t}</h3><ol>{list.map(([s, v]) => <li key={s.m}><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + s.m}>{s.name}</K.PrLink><b>{v}</b></li>)}</ol></div>
          ))}
        </div>
      </section>

      {perf && perf.ship && (
        <section className="pr-group" aria-labelledby="pg-up">
          <h2 className="pr-h2" id="pg-up">Upcoming</h2>
          {reg.length ? <UpList list={reg}/> : <p className="pr-muted pr-small">No one registered yet (PaddleGuru start lists).</p>}
          {likely.length > 0 && <details className="pr-more"><summary>Likely (raced it lately)</summary><UpList list={likely}/></details>}
          <p className="pr-muted pr-small">{ppTypical(perf)}</p>
        </section>
      )}

      <section className="pr-group" aria-labelledby="pg-res">
        <h2 className="pr-h2" id="pg-res">Results</h2>
        <div className="pr-tabs" role="tablist" aria-label="Year">
          {[''].concat(years.map(String)).map(y => (
            <button key={y || 'all'} type="button" role="tab" aria-selected={year === y} className={`pr-tab${year === y ? ' on' : ''}`} onClick={() => setYear(y)}>{y || 'All'}</button>
          ))}
        </div>
        {edList.map(list => {
          const r0 = list[0];
          return (
            <div key={r0.race + r0.distance} className="pp-ed">
              <div className="pp-up-h"><K.PrLink hrefFor={hrefFor} go={go} id={r0.race}>{r0.raceObj.name} {r0.raceObj.year}</K.PrLink>
                <small>{[r0.raceObj.date ? K.prDate(r0.raceObj.date, { month: 'short', day: 'numeric' }) : '', r0.dist && r0.dist.label].filter(Boolean).join(' · ')}</small></div>
              <div className="pp-tbl" role="table">
                {list.slice().sort((a, b) => a.secs - b.secs).map(r => (
                  <div key={r.paddler} className="pp-tr pp-tr-res" role="row">
                    <span><K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + r.paddler}>{names[r.paddler]}</K.PrLink></span>
                    <span>{r.time}</span>
                    <span>{(r.craft || '').replace('Prone ', '') || '—'}</span>
                    <span>{r.place ? r.place + (r.field ? '/' + r.field : '') : '—'}</span>
                    <span>{r.fpct != null ? r.fpct + '%' : '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        <p className="pr-muted pr-small">Place within division · % = share of the prone field beaten.</p>
      </section>
      <p className="pr-foot">Results typed in from public race results. <a href={people.remove}>Remove my profile</a></p>
    </div>
  );
}

// Crew results on a race page (used by paddle-races.jsx).
function PpRaceResults({ race, people, hrefFor, go }) {
  const K = window.PaddleRacesKit;
  if (!people) return null;
  const names = {};
  (people.paddlers || []).forEach(p => { names[p.id] = p.name; });
  const rows = (people.results || []).filter(r => r.race === race.id && names[r.paddler])
    .sort((a, b) => (a.distance || '').localeCompare(b.distance || '') || (a.craft || '').localeCompare(b.craft || '') || (a.place || 99) - (b.place || 99));
  if (!rows.length) return null;
  return (
    <section className="pr-group" aria-labelledby="pr-rr-h">
      <h2 className="pr-h2" id="pr-rr-h">Results</h2>
      <ul className="pr-list">
        {rows.map(r => (
          <li key={r.paddler + r.distance} className="pr-rr">
            <K.PrLink hrefFor={hrefFor} go={go} id={'paddler-' + r.paddler}>{names[r.paddler]}</K.PrLink>
            <span className="pr-muted">{r.division || r.craft}</span>
            <b>{r.time || '—'}</b>
            <span>{r.place ? r.place + (r.field ? '/' + r.field : '') : ''}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

window.PaddlePaddlers = { PpIndex, PpProfile, PpRaceResults, PpPredictBox, ppPredict, PpGroup, ppBestByYear };
