// Paddle Tracker: race list, race page, course map and race-day forecast.
//
// Portable on purpose (a separate Paddle Tracker site is planned). Needs only
// React, Leaflet (lazy-loaded) and its own files:
//   /api/v1/paddle_races.json            hand-maintained race list (PaddleGuru forbids scraping)
//   /api/v1/paddle_courses/<id>.geojson  course per race distance
//   /api/v1/paddle_race_forecast.json    src/paddle/forecast.py
//   paddle-races.css                     styles, prefix `pr-`
// Mount: <window.PaddleRaces raceId="" hrefFor={id => url} go={id => navigate}/>
// (in Paddletracker, web/paddle-mode.jsx: /sd/paddle/races[/<id>], /sd/paddle/paddlers[/<id>]).
const { useState: usePrState, useEffect: usePrEffect, useRef: usePrRef, useMemo: usePrMemo } = React;

const PR_TZ = 'America/Los_Angeles';
const PR_API = '/api/v1/';
const PR_COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const PR_REL = { tail: 'Downwind', light: 'Light', cross: 'Side wind', head: 'Headwind' };
const PR_SWELL = { with: 'with you', against: 'against you', side: 'side-on' };
const PR_COLORS = { great: '#1E6B47', good: '#3E8E5E', fair: '#D9A23A', poor: '#D9722E', hard: '#B23A3A', none: '#8C9A9C' };

// Stylesheet: linked from index.html; added here too for pages that don't link it.
const PR_V = (() => { try { return (document.currentScript.src.split('?v=')[1] || ''); } catch (e) { return ''; } })();
function prEnsureCss() {
  if (document.querySelector('link[href*="paddle-races.css"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = '/paddle-races.css' + (PR_V ? '?v=' + PR_V : '');
  document.head.appendChild(l);
}

function prDir(d) { return d == null ? '' : PR_COMPASS[Math.round((((d % 360) + 360) % 360) / 22.5) % 16]; }
function prKey(label) { return label ? label.toLowerCase() : 'none'; }
function prToday() { return new Date().toLocaleDateString('en-CA', { timeZone: PR_TZ }); }
function prDate(day, opts) {
  return new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', Object.assign({ timeZone: 'UTC' }, opts));
}
function prClock(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: PR_TZ, hour: 'numeric', minute: '2-digit' });
}
function prHhmm(s) {
  if (!s) return '';
  const [h, m] = s.split(':').map(Number);
  return ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM');
}
function prMiles(m, leg) {
  if (m == null) return '';
  if (!leg && m < 1) return (Math.round(m * 1609 / 100) * 100) + ' m';
  return (Math.round(m * 10) / 10) + ' mi';
}

const _prCache = {};
function prFetch(name) {
  const pre = !_prCache[name] && window.__ptPre && window.__ptPre[name];   // started early by index.html
  if (pre) { delete window.__ptPre[name]; _prCache[name] = pre.catch(e => { delete _prCache[name]; throw e; }); }
  if (!_prCache[name]) {
    _prCache[name] = fetch(PR_API + name + (name.endsWith('forecast.json') ? '?h=' + new Date().toISOString().slice(0, 13) : ''))
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .catch(e => { delete _prCache[name]; throw e; });
  }
  return _prCache[name];
}
function usePrJson(name) {
  const [st, setSt] = usePrState({ data: null, error: null });
  usePrEffect(() => {
    if (!name) return undefined;
    let alive = true;
    setSt({ data: null, error: null });
    prFetch(name).then(d => alive && setSt({ data: d, error: null }), e => alive && setSt({ data: null, error: e }));
    return () => { alive = false; };
  }, [name]);
  return st;
}

function PrPill({ label, big }) {
  return <span className={`pr-pill pr-${prKey(label)}${big ? ' pr-pill-big' : ''}`}>{label || 'No forecast'}</span>;
}
function PrLink({ hrefFor, go, id, className, children }) {
  return (
    <a className={className} href={hrefFor(id)}
       onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; e.preventDefault(); go(id); }}>
      {children}
    </a>
  );
}

// ── back links that go back to where you came from ─────────────────────────
// Each in-app page records the page it was opened from in its history entry, so the
// "← …" link on a race, paddler or crew page reads "← Rankings" when you came from the
// rankings and takes you back there (same tab, same scroll), not to a fixed parent page.
const PT_TOP = { '/sd/paddle': 'Home', '/sd/paddle/races': 'Races', '/sd/paddle/races/rankings': 'Rankings',
  '/sd/paddle/races/power': 'Power rankings', '/sd/paddle/races/my-season': 'My season', '/sd/paddle/paddlers': 'Paddlers',
  '/sd/paddle/conditions': 'Conditions', '/sd/paddle/map': 'Map' };
function ptLabelNow() {
  const p = location.pathname.replace(/\/$/, '');
  if (PT_TOP[p]) return PT_TOP[p];
  if (/^\/sd\/paddle\/conditions\//.test(p)) return 'Conditions';
  const t = (document.title || '').split(' | ')[0].split(':')[0].replace(/ Results$/, '').trim();
  return !t ? 'Back' : t.length <= 34 ? t : t.slice(0, 32).trim() + '…';
}
let ptCur = null, ptNavs = 0;
// Where you were on each page, so going back (this link or the browser's) returns you there.
const ptYs = (() => { try { return JSON.parse(sessionStorage.getItem('pt_y') || '{}'); } catch (e) { return {}; } })();
window.addEventListener('scroll', () => { if (ptCur && ptCur.path === location.pathname) ptCur.y = window.scrollY; }, { passive: true });
function ptRestore(y) {
  // The app shows each new view from the top once it commits, which can land after this
  // starts: keep putting the page back until it has stayed there, unless the reader scrolls.
  let tries = 0, ok = 0, stop = false;
  const quit = () => { stop = true; };
  ['touchstart', 'wheel', 'keydown'].forEach(e => window.addEventListener(e, quit, { once: true, passive: true }));
  const go = () => {
    if (stop || !ptCur || location.pathname !== ptCur.path || tries++ > 24) return;
    if (Math.abs(window.scrollY - y) <= 4) { if (++ok >= 3) return; }
    else { ok = 0; if (document.documentElement.scrollHeight - window.innerHeight >= y - 4) window.scrollTo(0, y); }
    setTimeout(go, 70);
  };
  setTimeout(go, 30);
}
function ptTrack() {
  const path = location.pathname, n = window.__ttInAppNavs || 0;
  if (ptCur && ptCur.path !== path) {
    ptYs[ptCur.path] = ptCur.y || 0;
    try { sessionStorage.setItem('pt_y', JSON.stringify(ptYs)); } catch (e) { /* ignore */ }
    if (n === ptNavs && ptYs[path] > 0) ptRestore(ptYs[path]);   // back or forward, not a new page
    const st = history.state || {};
    if (n > ptNavs && !st.ptFrom && /^\/sd\/paddle/.test(ptCur.path)) {
      try { history.replaceState(Object.assign({}, st, { ptFrom: { path: ptCur.path, label: ptCur.label } }), ''); } catch (e) { /* ignore */ }
      window.dispatchEvent(new Event('pt-from'));
    }
  }
  if (!ptCur || ptCur.path !== path) ptCur = { path, label: ptLabelNow(), y: 0 };
  ptNavs = n;
}
try {
  const t = document.querySelector('title');
  if (t && window.MutationObserver) new MutationObserver(() => { if (ptCur && ptCur.path === location.pathname) ptCur.label = ptLabelNow(); })
    .observe(t, { childList: true, characterData: true, subtree: true });
} catch (e) { /* ignore */ }
window.__ptTrack = ptTrack;
// Back and forward bring back a kept view without rendering it again, so follow the address too.
window.addEventListener('popstate', () => setTimeout(ptTrack, 0));

// "← where you came from", else "← {label}" to a fixed parent (none when label is empty).
function PrBack({ hrefFor, go, id, label }) {
  const [, bump] = usePrState(0);
  usePrEffect(() => {
    const f = () => bump(x => x + 1);
    window.addEventListener('pt-from', f); window.addEventListener('popstate', f);
    return () => { window.removeEventListener('pt-from', f); window.removeEventListener('popstate', f); };
  }, []);
  const from = window.history.state && window.history.state.ptFrom;
  if (from && from.path && from.path !== location.pathname) {
    return <a className="pr-crumb" href={from.path}
              onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; e.preventDefault(); window.history.back(); }}>← {from.label}</a>;
  }
  return label ? <PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id={id}>← {label}</PrLink> : null;
}

// ── race list ───────────────────────────────────────────────────────────────
// A future date counts as confirmed once the organiser has posted that year's race (a PaddleGuru
// page or a sign-up link); until then it's shown as an estimate, in grey rather than blue.
function prConfirmed(r, today) {
  if (!r.date || r.dateAssumed) return false;
  if (r.date < (today || prToday())) return true;
  return !!(r.confirmed || r.paddleguru || r.registration);
}
const prWhen = r => r.date || r.dateEst || '';
const prMonth = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 15)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// Every race still to come, confirmed or estimated, in date order and split by month.
function prSchedule(races, today, only) {
  const thisYear = Number(today.slice(0, 4));
  const up = races.filter(r => (only ? only(r) : true) && (prWhen(r) ? prWhen(r) >= today : (r.year || 0) > thisYear))
    .sort((a, b) => (prWhen(a) || '9999').localeCompare(prWhen(b) || '9999') || a.name.localeCompare(b.name));
  const groups = [];
  up.forEach(r => {
    const ym = prWhen(r).slice(0, 7), key = ym || 'tba';
    let g = groups[groups.length - 1];
    if (!g || g.key !== 'm' + key) { g = { key: 'm' + key, title: ym ? prMonth(ym) : 'Date TBA', races: [] }; groups.push(g); }
    g.races.push(r);
  });
  return groups;
}

function prGroups(races, today) {
  const thisYear = Number(today.slice(0, 4));
  const isPast = r => r.date ? r.date < today : (r.year || 0) < thisYear;
  const up = races.filter(r => r.date && r.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const rest = races.filter(r => !(r.date && r.date >= today));
  const years = [...new Set(rest.map(r => r.year || 0))].sort((a, b) => b - a);
  const md = {};
  races.filter(r => r.date).sort((a, b) => a.date.localeCompare(b.date)).forEach(r => { md[r.series] = r.date.slice(4); });
  const groups = [];
  if (up.length) groups.push({ key: 'up', title: 'Upcoming', races: up });
  // next seasons (dates TBA) first, then past seasons, newest first
  years.sort((a, b) => (a > thisYear) === (b > thisYear) ? (a > thisYear ? a - b : b - a) : (a > thisYear ? -1 : 1));
  // The oldest seasons with a single race each (Catalina Classic history back to 1955) share one
  // fold instead of a fold per year.
  const count = y => rest.filter(r => (r.year || 0) === y).length;
  const arch = [];
  for (let i = years.length - 1; i >= 0 && years[i] > 0 && years[i] < thisYear && count(years[i]) === 1; i--) arch.push(years[i]);
  const archive = arch.length >= 3 ? new Set(arch) : new Set();
  years.forEach(y => {
    if (archive.has(y)) return;
    const key = r => r.date || r.dateEst || (md[r.series] ? y + md[r.series] : '9999');   // TBA: estimate, else last season's slot
    const rs = rest.filter(r => (r.year || 0) === y)
      .sort((a, b) => key(a).localeCompare(key(b)) || a.name.localeCompare(b.name));
    const tba = rs.every(r => !r.date);
    groups.push({ key: 'y' + y, title: y ? String(y) + (tba ? ' · dates TBA' : '') : 'Date TBC', races: rs, isPast, old: y > 0 && y < thisYear });
  });
  if (archive.size) {
    const rs = rest.filter(r => archive.has(r.year || 0)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    groups.push({ key: 'yarch', title: `${arch[0]}–${arch[arch.length - 1]}`, races: rs, isPast, old: true });
  }
  return groups;
}

// Short "where · how far" line for race lists: the town (or start → finish) and the long course.
function prWhere(r) {
  const n = (r.location && r.location.name) || '';
  const parts = n.split(',').map(x => x.trim()).filter(Boolean);
  let w = (parts.length > 1 ? parts[parts.length - 1] : n);
  if (w.indexOf(' / ') > 0) w = w.split(' / ').pop();
  return / to /.test(w) ? w.replace(/\s+to\s+/, ' → ').replace(/ Pier$/, '') : w;
}
function prMeta(r) {
  const mi = (r.distances || []).map(d => +d.miles || 0).filter(Boolean);
  return [prWhere(r), mi.length ? prMiles(Math.max(...mi)).replace(' ', '\u00a0') : null].filter(Boolean).join(', ');
}
const prTag = r => (r.series === 'catalina-classic' ? 'Final' : PS_QUAL.has(r.series) ? 'Qualifier' : null);
function PrTag({ r }) {
  const t = prTag(r);
  return t ? <span className={'pr-chip pr-chip-q' + (t === 'Final' ? ' pr-chip-fin' : '')} title={t === 'Final' ? 'Catalina Classic: the season final' : 'Catalina Classic qualifier: counts toward the season rankings'}>{t}</span> : null;
}

function PrRaceRow({ r, fc, cond, past, win, hrefFor, go }) {
  const f = (fc && fc.races && fc.races[r.id]) || (cond && cond.races && cond.races[r.id]);
  const main = f && f[Object.keys(f)[0]];
  return (
    <li className="pr-li">
      <PrLink className={`pr-row${past && !win ? ' pr-past' : ''}${win ? ' pr-row-res' : ''}`} hrefFor={hrefFor} go={go} id={r.id}>
        <PrLogo race={r} size={40}/>
        {(() => {
          const d = r.date || r.dateEst, est = !prConfirmed(r);
          return d
            ? <span className={'pr-row-date pr-dt' + (est ? ' pr-dt-est' : '')} title={est ? (r.date ? 'Date not confirmed yet' : 'Estimated from past editions') : prDate(d, { weekday: 'long' })}>
                <i>{prDate(d, { month: 'short' })}</i><b>{est ? '~' : ''}{prDate(d, { day: 'numeric' })}</b>
              </span>
            : <span className="pr-row-date pr-dt pr-dt-est"><i>Date</i><b>TBA</b></span>;
        })()}
        <span className="pr-row-main">
          <span className="pr-row-name">{r.name}</span>
          <span className="pr-row-sub">{prTag(r) && <><PrTag r={r}/> </>}{prMeta(r)}</span>
          {win && win.length > 0 ? <span className="pr-row-win">{win.map(w => <span key={w.k}><i className={'pr-dv ' + prDvClass(w.k)}>{w.k === 'Unlimited' ? 'Unlim' : w.k}</i><b>{w.name}</b><em>{w.time}</em></span>)}</span> : win ? <span className="pr-row-nores">No prone results on file</span> : null}
        </span>
        {main && !win && <span className="pr-row-fc" title={past ? 'Race-day conditions' : 'Forecast'}><PrPill label={main.label}/></span>}
      </PrLink>
      {!past && <PrSignup race={r} today={prToday()} small/>}
    </li>
  );
}

// Division winners per race for the Results view (longest distance; Unlimited men and women).
function prWinners(people) {
  if (!people || !people.results) return {};
  const names = {}; (people.paddlers || []).forEach(p => { names[p.id] = p.name; });
  const by = {};
  people.results.forEach(x => {
    if (x.place !== 1 || !names[x.paddler] || !/^Prone/.test(x.craft || '')) return;
    const w = (x.div && x.div.gender) === 'women' || /women/i.test(x.division || '');
    const k = w ? 'W' : x.craft === 'Prone unlimited' ? 'U' : null;
    if (!k) return;
    const o = (by[x.race] = by[x.race] || {});
    if (!o[k] || (x.field || 0) > (o[k].field || 0)) o[k] = { k: k === 'W' ? 'Women' : 'Unlimited', name: names[x.paddler], time: x.time || '', field: x.field };
  });
  const out = {};
  Object.keys(by).forEach(id => { out[id] = ['U', 'W'].map(k => by[id][k]).filter(Boolean); });
  return out;
}

function PrList({ doc, fc, cond, people, hrefFor, go }) {
  const today = prToday();
  const groups = prGroups(doc.races || [], today);
  const thisYear = Number(today.slice(0, 4));
  // the app routes on the hash, so the choice is kept for the tab session rather than in the URL
  const [view, setView] = usePrState(() => { try { const v = sessionStorage.getItem('pt_races_view'); return v === 'results' || v === 'qual' ? v : 'schedule'; } catch (e) { return 'schedule'; } });
  const pick = v => { setView(v); try { sessionStorage.setItem('pt_races_view', v); } catch (e) { /* ignore */ } };
  const wins = usePrMemo(() => prWinners(people), [people]);
  const yearOf = g => (g.key === 'up' ? Infinity : g.key === 'yarch' ? 0 : Number(g.key.slice(1)) || 0);
  const shown = view === 'schedule' ? prSchedule(doc.races || [], today)
    : view === 'qual' ? prSchedule(doc.races || [], today, r => PS_QUAL.has(r.series))
    : groups.filter(g => g.key !== 'up' && yearOf(g) <= thisYear)
        // results only: races with no prone results on file stay on their own pages, not in this list
        .map(g => ({ ...g, races: g.races.filter(r => (r.date ? r.date < today : (r.year || 0) < thisYear) && (!Object.keys(wins).length || (wins[r.id] && wins[r.id].length))).slice().reverse() }))
        .filter(g => g.races.length)
        .map((g, i) => ({ ...g, old: i > 0 }));                          // the latest season open, the rest folded
  return (
    <div className={"pr-wrap" + (view === "qual" ? " pr-qview" : "")}>
      <div className="pr-list-head">
        <h1 className="pr-title">Races</h1>
        <PrLink className="pr-qchip pr-qchip-hi" hrefFor={hrefFor} go={go} id="my-season">My season</PrLink>
      </div>
      <div className="pr-view" role="tablist" aria-label="Show">
        <button type="button" role="tab" aria-selected={view === 'schedule'} className={view === 'schedule' ? 'on' : ''} onClick={() => pick('schedule')}>Schedule</button>
        <button type="button" role="tab" aria-selected={view === 'qual'} className={view === 'qual' ? 'on' : ''} onClick={() => pick('qual')}>Qualifiers</button>
        <button type="button" role="tab" aria-selected={view === 'results'} className={view === 'results' ? 'on' : ''} onClick={() => pick('results')}>Results</button>
      </div>
      {view === 'qual' && (
        <div className="pr-qintro">
          <p><b>Catalina qualifiers</b> count toward the season rankings. Race three to be ranked.</p>
          <PrLink className="pr-qintro-a" hrefFor={hrefFor} go={go} id="rankings">See the rankings →</PrLink>
        </div>
      )}
      {view !== 'results' && <p className="pr-key">Dates marked ~ aren't posted yet. They're based on past years.</p>}
      {shown.map(g => {
        const list = (
          <ul className="pr-list">
            {g.races.map(r => <PrRaceRow key={r.id} r={r} fc={fc} cond={cond} past={g.isPast ? g.isPast(r) : false} win={view === 'results' ? (wins[r.id] || []) : null} hrefFor={hrefFor} go={go}/>)}
          </ul>
        );
        // Older seasons fold away so the phone list starts with what's next.
        return g.old ? (
          <details key={g.key} className="pr-group pr-fold">
            <summary className="pr-h2">{g.title}<span className="pr-count">{g.races.length} races</span></summary>
            {list}
          </details>
        ) : (
          <section key={g.key} className="pr-group" aria-labelledby={'pr-g-' + g.key}>
            <h2 className="pr-h2" id={'pr-g-' + g.key}>{g.title}</h2>
            {list}
          </section>
        );
      })}
      {!shown.length && <p className="pr-muted">No races listed yet.</p>}
      {view === 'results' && <p className="pr-foot">Official results from each race organizer.</p>}
    </div>
  );
}

// ── course map ──────────────────────────────────────────────────────────────
let _prLeaflet = null;
function prEnsureLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (_prLeaflet) return _prLeaflet;
  _prLeaflet = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js'; s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.L); s.onerror = reject;
    document.head.appendChild(s);
    if (!document.querySelector('link[href*="leaflet.css"]')) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css'; l.crossOrigin = 'anonymous';
      document.head.appendChild(l);
    }
  });
  return _prLeaflet;
}

function prWaypoints(geo) {
  return geo.features.filter(f => f.properties.kind === 'waypoint').sort((a, b) => a.properties.i - b.properties.i);
}

// ── water depth: NOAA NCEI's elevation mosaic (CUDEM in bays and along the coast), coloured in
// depth bands on the fly by its image server; land comes back transparent. Depths are approximate
// (NAVD88, within a foot or so of low tide in San Diego), for seeing channels versus shallows.
const PR_DEPTH = [[3, '#d4eef9'], [6, '#a8d8f1'], [10, '#76bbe4'], [20, '#4592d0'], [40, '#2165ad'], [null, '#0e3d7c']];
const prHex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function prDepthLayer(L, opts) {
  const ft = 0.3048, cuts = PR_DEPTH.map(b => b[0]).filter(Boolean);
  const ranges = [], out = [];
  let top = 0.3;
  cuts.concat([36000]).forEach((d, i) => { ranges.push(-d * ft, top); out.push(i + 1); top = -d * ft; });
  const rule = { rasterFunction: 'Colormap', rasterFunctionArguments: {
    Colormap: PR_DEPTH.map((b, i) => [i + 1, ...prHex(b[1])]),
    Raster: { rasterFunction: 'Remap', rasterFunctionArguments: { InputRanges: ranges, OutputValues: out, NoDataRanges: [0.3, 9000] } } } };
  const base = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer/exportImage'
    + '?bboxSR=3857&imageSR=3857&format=png32&transparent=true&f=image&renderingRule=' + encodeURIComponent(JSON.stringify(rule));
  // One image for the whole view, fetched again after each pan or zoom (no tiles, so no seams between
  // them); the old image stays until the new one has loaded.
  const D = L.Layer.extend({
    options: Object.assign({ pane: 'prDepth', opacity: 0.8 }, opts),
    getAttribution: () => 'Depth: NOAA NCEI',
    onAdd(m) {
      if (!m.getPane(this.options.pane)) m.createPane(this.options.pane).style.zIndex = 250;   // over the base map, under the course
      this._m = m; this._n = 0;
      m.on('moveend', this._up, this);
      this._up();
    },
    onRemove(m) {
      m.off('moveend', this._up, this);
      [this._img, this._next].forEach(x => x && m.removeLayer(x));
      this._img = this._next = null;
    },
    _up() {
      const m = this._m;
      if (!m._loaded) return;              // no view yet: the first fitBounds/setView ends in a moveend
      const bb = m.getBounds(), sz = m.getSize(), r = Math.min(2, window.devicePixelRatio || 1);
      if (m.getZoom() < 8 || !sz.x || !sz.y) return;
      const a = L.CRS.EPSG3857.project(bb.getSouthWest()), b = L.CRS.EPSG3857.project(bb.getNorthEast());
      const url = `${base}&bbox=${a.x.toFixed(1)},${a.y.toFixed(1)},${b.x.toFixed(1)},${b.y.toFixed(1)}&size=${Math.round(sz.x * r)},${Math.round(sz.y * r)}`;
      const n = ++this._n, img = L.imageOverlay(url, bb, { pane: this.options.pane, opacity: this.options.opacity, interactive: false });
      if (this._next) m.removeLayer(this._next);
      this._next = img;
      img.once('load', () => {
        if (n !== this._n || !this._m) return;
        if (this._img) m.removeLayer(this._img);
        this._img = img; this._next = null;
      });
      img.addTo(m);
    },
  });
  return new D();
}
function PrDepthLegend({ className }) {
  return (
    <div className={'pr-depth-key' + (className ? ' ' + className : '')} aria-label="Water depth key">
      <span>Depth, ft</span>
      {PR_DEPTH.map((b, i) => <i key={i} style={{ background: b[1], color: i > 2 ? '#fff' : '#12324f' }}>
        {b[0] == null ? PR_DEPTH[i - 1][0] + '+' : (i ? PR_DEPTH[i - 1][0] + '–' : '<') + b[0]}</i>)}
    </div>
  );
}

function PrCourseMap({ geo, legs, sel, onSel }) {
  const box = usePrRef(null);
  const map = usePrRef(null);
  const layer = usePrRef(null);
  const [failed, setFailed] = usePrState(false);
  // Leaflet (~150 KB) and the tiles wait until the map is near the screen; on a results page it sits well below the fold
  const [near, setNear] = usePrState(() => !('IntersectionObserver' in window));
  usePrEffect(() => {
    if (near || !box.current) return undefined;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, [near]);
  usePrEffect(() => {
    if (!near) return undefined;
    let alive = true;
    prEnsureLeaflet().then(L => {
      if (!alive || !box.current || map.current) return;
      const m = L.map(box.current, { scrollWheelZoom: false, attributionControl: true });
      // load tiles during a pan/zoom, keep a ring round the view; CORS so the service worker can keep them
      const tileOpts = { updateWhenIdle: false, updateWhenZooming: false, keepBuffer: 4, crossOrigin: true };
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        ...tileOpts, maxZoom: 16, attribution: 'Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap contributors',
      }).addTo(m);
      // Close in, the base map runs out of detail: switch to satellite so the coastline, piers and jetties stay sharp.
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        ...tileOpts, minZoom: 17, maxZoom: 18, maxNativeZoom: 17, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
      }).addTo(m);
      // depth on bay and channel courses, where the tide runs along channels: deep water carries it
      if (prWaypoints(geo).some(f => f.properties.water === 'bay' || f.properties.water === 'channel')) prDepthLayer(L).addTo(m);
      map.current = m;
      layer.current = L.layerGroup().addTo(m);
      draw(true);
      setTimeout(() => { m.invalidateSize(); }, 250);
    }).catch(() => alive && setFailed(true));
    return () => { alive = false; if (map.current) { map.current.remove(); map.current = null; } };
  }, [geo, near]);
  usePrEffect(() => { draw(false); }, [legs, sel]);
  function draw(fit) {
    const L = window.L, m = map.current;
    if (!L || !m || !layer.current) return;
    layer.current.clearLayers();
    const pts = prWaypoints(geo);
    const ll = pts.map(f => [f.geometry.coordinates[1], f.geometry.coordinates[0]]);
    for (let i = 0; i < ll.length - 1; i++) {
      const lg = legs && legs[i];
      const key = lg ? prKey(lg.label) : 'none';
      const on = !!(sel && sel.indexOf(i) >= 0);
      L.polyline([ll[i], ll[i + 1]], { color: '#fff', weight: on ? 11 : 8, opacity: 0.9 }).addTo(layer.current);
      L.polyline([ll[i], ll[i + 1]], { color: PR_COLORS[key], weight: on ? 7 : 5, opacity: 1,
        dashArray: lg && lg.label ? null : '6 6', className: 'pr-leg' })
        .bindTooltip(`<b>${i + 1}. ${pts[i].properties.leg}</b>${lg && lg.label ? ' · ' + lg.label + (lg.windRel ? ' · ' + PR_REL[lg.windRel] : '') : ''}`,
                     { sticky: true, className: 'pr-tip' })
        .on('click', () => onSel(i))
        .addTo(layer.current);
      // heading arrow at the middle of the leg
      const a = ll[i], b = ll[i + 1];
      const p1 = m.project(a), p2 = m.project(b);
      const deg = Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180 / Math.PI;
      L.marker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], { interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'pr-arrow-wrap', iconSize: [14, 14], iconAnchor: [7, 7],
          html: `<svg class="pr-arrow" viewBox="0 0 14 14" style="transform:rotate(${deg}deg)"><path d="M3 2l8 5-8 5z" fill="${PR_COLORS[key]}" stroke="#fff" stroke-width="1.2"/></svg>` }) })
        .addTo(layer.current);
    }
    pts.forEach((f, i) => {
      const role = f.properties.role;
      if (role === 'via') return;
      const txt = role === 'start' ? 'S' : role === 'finish' ? 'F' : '';
      L.marker(ll[i], { keyboard: false, title: f.properties.name,
        icon: L.divIcon({ className: 'pr-wp-wrap', iconSize: [20, 20], iconAnchor: [10, 10],
          html: `<span class="pr-wp pr-wp-${role}">${txt}</span>` }) })
        .bindTooltip(f.properties.name, { direction: 'top', offset: [0, -8], className: 'pr-tip' })
        .addTo(layer.current);
    });
    if (fit) m.fitBounds(ll, { paddingTopLeft: [56, 28], paddingBottomRight: [28, 36] });   // clear of the zoom buttons and the credit line
  }
  if (failed) return <div className="pr-map pr-map-fail">Map unavailable.</div>;
  const tidal = prWaypoints(geo).some(f => f.properties.water === 'bay' || f.properties.water === 'channel');
  return <>
    <div className="pr-map" ref={box} role="img" aria-label="Race course map"/>
    {tidal && <PrDepthLegend/>}
  </>;
}

// ── race page ───────────────────────────────────────────────────────────────
// Rows = named legs (consecutive segments with the same `leg` name). sel = row index.
function prLegGroups(pts, legs) {
  const groups = [];
  pts.slice(0, -1).forEach((p, i) => {
    const name = p.properties.leg;
    const g = groups.length && groups[groups.length - 1].name === name ? groups[groups.length - 1] : null;
    if (g) g.idx.push(i); else groups.push({ name, idx: [i] });
  });
  groups.forEach(g => {
    const ls = legs ? g.idx.map(i => legs[i]).filter(Boolean) : [];
    g.miles = ls.reduce((t, l) => t + l.miles, 0);
    g.first = ls[0] || null;
    g.long = ls.slice().sort((a, b) => b.miles - a.miles)[0] || null;
    const scored = ls.filter(l => l.score != null);
    g.worst = scored.sort((a, b) => a.score - b.score)[0] || null;
    g.swell = ls.filter(l => l.swellFt != null).sort((a, b) => b.swellFt - a.swellFt)[0] || null;
    g.cur = ls.filter(l => l.currentKt != null).sort((a, b) => Math.abs(b.currentKt) - Math.abs(a.currentKt))[0] || null;
    g.flow = ls.filter(l => l.flowRel).sort((a, b) => b.miles - a.miles)[0] || null;
  });
  return groups;
}

// Where to paddle on a leg when the water is moving along it: deep water runs fastest,
// shallow edges slowest. `deep` (left | right | middle, facing the way you paddle) is set
// per leg on courses where we know the channel.
const PR_OTHER = { left: 'right', right: 'left' };
function prFlowTip(l) {
  const what = l.flowSrc === 'current' ? 'Current' : 'Tide';
  if (l.flowRel === 'with') {
    return `${what} with you: stay in the deep water${l.deep === 'middle' ? ' mid-channel' : l.deep ? ' on your ' + l.deep : ''}`;
  }
  return `${what} against you: hug the shallow edge${PR_OTHER[l.deep] ? ' on your ' + PR_OTHER[l.deep] : ''}`;
}
// One line under the race call: which legs have the tide with you and which against.
function PrFlowLine({ groups }) {
  const w = [], a = [];
  groups.forEach((g, n) => { if (g.flow) (g.flow.flowRel === 'with' ? w : a).push(n + 1); });
  if (!w.length && !a.length) return null;
  const legs = v => (v.length > 1 ? 'legs ' + v.slice(0, -1).join(', ') + ' and ' + v[v.length - 1] : 'leg ' + v[0]);
  return (
    <p className="pr-flowline">
      <b>Tide tactics</b>
      {w.length > 0 && <span>With you on {legs(w)}: stay in the deeper water, where it runs fastest.</span>}
      {a.length > 0 && <span>Against you on {legs(a)}: hug the shallow edges, where it runs slowest.</span>}
    </p>
  );
}

function PrLegTable({ groups, sel, onSel }) {
  return (
    <div className="pr-legs" role="table" aria-label="Leg by leg forecast">
      <div className="pr-leg-row pr-leg-head" role="row">
        <span role="columnheader">Leg</span><span role="columnheader">On it</span>
        <span role="columnheader">Wind</span><span role="columnheader">Swell / current</span><span role="columnheader"></span>
      </div>
      {groups.map((g, n) => {
        const w = g.worst || g.first, L1 = g.long;
        return (
          <button type="button" key={n} role="row" className={`pr-leg-row${sel === n ? ' on' : ''}`} onClick={() => onSel(sel === n ? null : n)}>
            <span role="cell" className="pr-leg-name">
              <i className={`pr-dot pr-${prKey(w && w.label)}`}/>{n + 1}. {g.name}
              <small>{L1 ? `heading ${prDir(L1.bearing)}, ${prMiles(g.miles, true)}` : ''}</small>
              {g.flow && <small className={'pr-flow pr-flow-' + g.flow.flowRel}>{prFlowTip(g.flow)}</small>}
            </span>
            <span role="cell">{g.first ? prClock(g.first.eta) : ''}</span>
            <span role="cell">
              {w && w.windKt != null ? <>{prDir(w.windFrom)} {Math.round(w.windKt)} kt{w.gustKt && w.gustKt >= w.windKt + 3 ? <span className="pr-g"> g{Math.round(w.gustKt)}</span> : ''}<small>{PR_REL[w.windRel]}</small></> : '—'}
            </span>
            <span role="cell">
              {g.swell ? <>{g.swell.swellFt} ft {g.swell.swellS ? Math.round(g.swell.swellS) + 's' : ''}<small>swell {g.swell.swellRel ? PR_SWELL[g.swell.swellRel] : prDir(g.swell.swellFrom)}</small></>
                : g.cur ? <>{Math.abs(g.cur.currentKt).toFixed(1)} kt<small>{g.cur.currentKt > 0.2 ? 'current with you' : g.cur.currentKt < -0.2 ? 'current against you' : 'slack'}</small></>
                : '—'}
            </span>
            <span role="cell">{w && <PrPill label={w.label}/>}</span>
          </button>
        );
      })}
    </div>
  );
}

function PrStartWindow({ b }) {
  if (!b) return null;
  const max = 4;
  return (
    <div className="pr-best">
      <div className="pr-best-h"><b>Best start {prHhmm(b.from)}{b.to !== b.from ? '–' + prHhmm(b.to) : ''}</b> <PrPill label={b.label}/></div>
      <div className="pr-bars" aria-hidden="true">
        {b.byStart.map(s => (
          <span key={s.start} className={`pr-bar pr-${prKey(prLabelOf(s.score))}`} style={{ height: (8 + 36 * s.score / max) + 'px' }}
                title={prHhmm(s.start) + ' · ' + prLabelOf(s.score)}/>
        ))}
      </div>
      <div className="pr-bars-x"><span>{prHhmm(b.byStart[0].start)}</span><span>{prHhmm(b.byStart[b.byStart.length - 1].start)}</span></div>
    </div>
  );
}
// ── race info from the organiser's page (race.info, src/paddle/sources/pg_info.py) ──
function prFee(info) {
  const v = ((info && info.fees) || []).map(f => f.usd).filter(x => x != null);
  if (!v.length) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  if (hi === 0) return 'Free';
  const est = info.fees.some(f => f.est);
  return (est ? '~' : '') + (lo === hi ? '$' + lo : '$' + lo + '–' + hi) + (est ? ' (est.)' : '');
}
// Sign up: PaddleGuru registration (or the race's own page), plain link, new tab.
//   open → "Sign up"; not open yet / not posted → the race page, "Registration opens <date|soon>";
//   closed or past → nothing (results are on the race page).
function prPlain(u) { return u ? u.split('#')[0].split('?')[0] : null; }
function prSignup(race, today) {
  if (race.date && race.date < today) return null;
  const i = race.info || {}, r = i.registration || {};
  const reg = prPlain(race.registration) || (race.paddleguru ? race.paddleguru + '/register' : null);
  const page = prPlain(race.paddleguru) || prPlain(i.carried && i.carried.page) || reg || prPlain(race.website);
  const soon = d => ({ href: page, state: 'soon', text: d ? 'Registration opens ' + prDate(d, { month: 'short', day: 'numeric' }) : 'Registration opens soon' });
  if (!race.date && race.status === 'date TBA') return page ? soon(r.opens) : null;
  if (r.closes && r.closes < today) return null;
  if (r.opens && r.opens > today) return page ? soon(r.opens) : null;
  if (reg) return { href: reg, state: 'open', text: 'Sign up', sub: r.closes ? 'Closes ' + prDate(r.closes, { month: 'short', day: 'numeric' }) : '' };
  return page ? soon(null) : null;
}
function PrSignup({ race, today, small }) {
  const s = prSignup(race, today);
  // in lists, only a sign-up button or a real opening date: "opens soon" on every row is noise
  if (!s || (small && s.state === 'soon' && !/\d/.test(s.text))) return null;
  return (
    <a className={`pr-reg pr-reg-${s.state}${small ? ' pr-reg-sm' : ''}`} href={s.href} target="_blank" rel="noopener"
       onClick={e => e.stopPropagation()}>
      {small && s.state === 'soon' ? s.text.replace('Registration opens', 'Opens') : s.text}{s.sub && !small ? <small>{s.sub}</small> : null}
    </a>
  );
}
// division colour (shared with the home result cards): Unlimited coral, Stock green, 14' blue, Women plum
function prDvClass(label) {
  const t = String(label || '').toLowerCase();
  return /women|wahine/.test(t) ? 'dv-wom' : /stock|12'/.test(t) ? 'dv-stk' : /14/.test(t) ? 'dv-14' : /unlim/.test(t) ? 'dv-unl' : '';
}
function PrLogo({ race, size }) {
  const [bad, setBad] = usePrState(false);
  const src = race.logo && race.logo.src;
  return (src && !bad)
    ? <img className="pr-logo" src={src} alt="" width={size} height={size} loading="lazy" onError={() => setBad(true)}/>
    : <span className="pr-logo pr-logo-none" style={{ width: size, height: size }} aria-hidden="true">
        <svg viewBox="0 0 24 24" width={size * .5} height={size * .5}><path d="M3 16c2.5 0 2.5-1.5 5-1.5S10.5 16 13 16s2.5-1.5 5-1.5 2.5 1.5 3 1.5M5 12.5 12 4l7 8.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
      </span>;
}
function prStarts(race) {
  const st = ((race.info && race.info.starts) || []).filter(x => x.time);
  const mapped = (race.distances || []).filter(d => d.courseId).length;
  // some distances without a posted start: name the ones we have ("Short 9:15 AM")
  const lab = l => (/^(short|long)$/i.test(l) ? l + ' course' : l);
  if (st.length && st.length < mapped) return st.map(x => (x.label ? lab(x.label) + ' ' : '') + prHhmm(x.time)).join(', ');
  const t = [...new Set(st.map(x => x.time))].sort();
  if (t.length) return t.map(prHhmm).join(' / ');
  return race.startLocal ? prHhmm(race.startLocal) : null;
}
function PrFacts({ race, today }) {
  const dists = race.distances || [];
  const all = [...new Set(dists.filter(d => d.miles).map(d => +d.miles))].sort((a, b) => b - a);
  const mi = all.filter(m => m >= 1.5 || m === all[0]);   // a kids' sprint isn't what anyone's here for; it's in Race details
  const fee = prFee(race.info);
  const start = prStarts(race);
  const when = race.date && !prConfirmed(race, today) ? '~' + prDate(race.date, { month: 'short', day: 'numeric' }) + ' (est.)'
    : race.date ? prDate(race.date, { weekday: 'short', month: 'short', day: 'numeric' })
    : race.dateEst ? '~' + prDate(race.dateEst, { month: 'short', day: 'numeric' }) + ' (est.)' : 'Date TBA';
  return (
    <div className="pr-facts">
      <dl>
        <div><dt>Date</dt><dd>{when}</dd></div>
        <div><dt>Start</dt><dd>{start || 'TBC'}</dd></div>
        <div><dt>Distance</dt><dd>{mi.length ? (mi.length > 1 ? mi.slice(0, -1).join(', ') + ' or ' + mi[mi.length - 1] : mi[0]) + ' mi' : 'TBC'}</dd></div>
        {fee && <div><dt>Fee</dt><dd>{fee}</dd></div>}
      </dl>
      <div className="ps-facts-acts"><PrSignup race={race} today={today}/>{(!race.date || race.date >= today) && <PrSeasonToggle race={race}/>}</div>
      {race.info && race.info.carried && <p className="pr-carried">Details from the {race.info.carried.year} race until {race.year} is posted.</p>}
    </div>
  );
}
function PrSrc({ url }) {
  return url ? <a className="pr-src-a" href={url} target="_blank" rel="noopener">Source ↗</a> : null;
}
function PrMore({ race }) {
  const i = race.info || {};
  const src = i.sources || {};
  const fmt = d => prDate(d, { month: 'short', day: 'numeric', year: 'numeric' });
  const box = (key, title, rows, url, open) => rows.filter(Boolean).length ? (
    <details className="pr-more" key={key} open={open}>
      <summary>{title}</summary>
      <ul>{rows.filter(Boolean).map((r, n) => <li key={n}>{r}</li>)}</ul>
      <PrSrc url={url}/>
    </details>
  ) : null;
  const kv = (k, v) => v ? <><b>{k}</b> {v}</> : null;
  const r = i.registration || {};
  const divs = (race.divisions || []).filter(d => /prone/i.test(d));
  const soon = !race.date || race.date >= prToday();   // only an upcoming race opens its schedule; the rest stay a tap away
  return (
    <div className="pr-mores">
      {box('sched', 'Schedule', (i.schedule || []).map(x => <><b>{x.t}</b> {x.what}</>), src.schedule, soon)}
      {box('where', 'Check-in & parking', [
        (i.starts || []).length > 1 ? kv('Starts', i.starts.map(x => (x.label ? x.label + ' ' : '') + prHhmm(x.time)).join(', ')) : null,
        kv('Check-in', i.checkIn), kv('Briefing', i.briefing), kv('Start', i.startPlace), kv('Finish', i.finishPlace), kv('Parking', i.parking),
      ], src.location || src.schedule, false)}
      {box('fees', 'Fees & registration', [
        ...(i.fees || []).map(f => <><b>{f.label}</b> {f.usd ? '$' + f.usd : 'Free'}{f.until ? ' until ' + fmt(f.until) : ''}{f.from ? ' from ' + fmt(f.from) : ''}</>),
        i.feeNote, r.opens ? kv('Opens', fmt(r.opens)) : null, r.closes ? kv('Closes', fmt(r.closes)) : null, r.note,
      ], src.registration, false)}
      {box('divs', 'Divisions & awards', [
        divs.length ? kv('Prone', divs.join(', ')) : null, ...(i.crafts || []).map(c => kv(c.name, c.spec)),
        (i.ageGroups || []).length ? kv('Ages', i.ageGroups.join(', ')) : null, kv('Awards', i.awards),
      ], src.divisions || src.info)}
      {box('rules', 'Rules & gear', [...(i.gear || []).map(g => kv('Gear', g)), ...(i.rules || [])], src.rules || src.info)}
      {box('wx', 'Bad weather', [i.weather], src.weather || src.info)}
      {box('extras', 'Extras', i.extras || [], src.info)}
      {box('contact', 'Contact', [kv('Organizer', race.organiser), i.contact ? <a href={i.contact.url} target="_blank" rel="noopener">{i.contact.label}</a> : null],
        src.contact)}
    </div>
  );
}

// "Add to calendar": a one-event .ics file (Apple, Google and Outlook calendars all open it).
// Timed in Pacific time when the start is known, otherwise an all-day event.
function prAddToCalendar(race) {
  const d = race.date.replace(/-/g, '');
  const esc = t => String(t || '').replace(/[\\,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const url = 'https://thetunatracker.com/sd/paddle/races/' + race.id;
  let when;
  const start = race.startLocal || (race.distances || []).map(x => x.startLocal).filter(Boolean).sort()[0];
  if (start) {
    const [hh, mm] = start.split(':').map(Number);
    const end = hh * 60 + mm + 4 * 60;
    const p2 = n => String(n).padStart(2, '0');
    when = [`DTSTART;TZID=America/Los_Angeles:${d}T${p2(hh)}${p2(mm)}00`,
            `DTEND;TZID=America/Los_Angeles:${d}T${p2(Math.min(23, Math.floor(end / 60)))}${p2(end >= 1440 ? 59 : end % 60)}00`];
  } else {
    const n = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8) + 1));
    when = [`DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${n.toISOString().slice(0, 10).replace(/-/g, '')}`];
  }
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Paddletracker//Races//EN', 'BEGIN:VEVENT',
    `UID:${race.id}@thetunatracker.com`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`, ...when,
    `SUMMARY:${esc(race.name + (race.year ? ' ' + race.year : ''))}`, `LOCATION:${esc(race.location.name)}`,
    `DESCRIPTION:${esc('Course map and race-day forecast: ' + url)}`, `URL:${url}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = race.id + '.ics';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Search: a specific title, description and SportsEvent JSON-LD for each race page (web/seo.js).
function prSeo(race, people) {
  if (!window.__setPageMeta) return;
  const when = race.date ? prDate(race.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
    : race.dateEst ? `around ${prDate(race.dateEst, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'date to be announced';
  const miles = (race.distances || []).filter(d => d.miles).map(d => prMiles(d.miles));
  const yr = race.year ? ' ' + race.year : '';
  const ld = {
    '@context': 'https://schema.org', '@type': 'SportsEvent', name: race.name + yr, sport: 'Paddleboarding',
    location: { '@type': 'Place', name: race.location.name,
      geo: { '@type': 'GeoCoordinates', latitude: race.location.lat, longitude: race.location.lon },
      address: { '@type': 'PostalAddress', addressLocality: race.location.name, addressRegion: 'CA', addressCountry: 'US' } },
    url: 'https://thetunatracker.com' + window.location.pathname.replace(/\/+$/, ''),
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
  };
  // same fields as src/spa_shells.py race_ld (the shell's copy); a posted date only, never an estimate
  if (race.date && !race.dateAssumed) { ld.startDate = race.date + (race.startLocal ? 'T' + race.startLocal : ''); ld.endDate = race.date; ld.eventStatus = 'https://schema.org/EventScheduled'; }
  if (race.organiser) ld.organizer = { '@type': 'Organization', name: race.organiser };
  if (race.logo && race.logo.src) ld.image = 'https://thetunatracker.com' + race.logo.src;
  if (race.paddleguru) ld.sameAs = race.paddleguru;
  // a past race with results (same wording as src/spa_shells.py): the page is mostly its results
  const secs = t => t.split(':').reverse().reduce((a, v, i) => a + Number(v) * [1, 60, 3600][i], 0);
  const fin = people && people.results ? people.results.filter(x => x.race === race.id && x.time && /^\d{1,2}(:\d{2}){1,2}$/.test(x.time)) : [];
  const names = fin.length ? Object.fromEntries((people.paddlers || []).map(p => [p.id, p.name])) : {};
  const best = fin.filter(x => names[x.paddler]).sort((a, b) => secs(a.time) - secs(b.time))[0];
  if (best) {
    window.__setPageMeta({
      title: `${race.name}${yr} Results: Finish Times & Course Map`,
      desc: `${race.name}${yr} results: ${fin.length} prone finisher${fin.length === 1 ? '' : 's'}, ${race.location.name}. ` +
        `Fastest: ${names[best.paddler]} in ${best.time}. Every finisher's time and place, plus the course map.`,
      jsonld: Object.assign(ld, { description: `${race.name}${yr} results: ${fin.length} prone finisher${fin.length === 1 ? '' : 's'}, ${race.location.name}.` }),
    });
    return;
  }
  window.__setPageMeta({
    title: `${race.name}${yr}: Course Map, Date & Race-Day Forecast`,
    desc: `${race.name}${yr}, ${when} at ${race.location.name}` + (miles.length ? ` (${miles.join(' / ')})` : '') +
      '. Paddleboard race course map, start time, sign-up link and race-day wind and swell forecast.',
    jsonld: ld,
  });
}

// ---- Ocean water quality (paddle_water.json, src/paddle/water.py) -------------------------
// The Loop starts in the ocean off Coronado; when the county posts that shoreline the race runs
// The Lap (bay only). Shows the county's posting now and its recent daily samples.
const PR_WQ = { open: 'Open', advisory: 'Advisory', warning: 'Warning', closure: 'Closed', unknown: 'Unknown' };
const PR_WQ_RANK = { open: 0, advisory: 1, warning: 2, closure: 3 };

function PrWqSpark({ rows, limit }) {
  if (!rows || rows.length < 2) return null;
  // log scale from 30 to 6x the limit (or the highest sample), so the limit sits mid-height
  const w = 4, gap = 1.5, h = 24, lo = Math.log10(30), hi = Math.log10(Math.max(limit * 6, ...rows.map(r => r[1] || 1)));
  const y = v => h - Math.max(1.5, Math.min(1, (Math.log10(Math.max(30, v)) - lo) / (hi - lo)) * h);
  const ly = y(limit);
  return (
    <svg className="pr-wq-spark" width={rows.length * (w + gap)} height={h} role="img"
         aria-label={`Last ${rows.length} samples; ${rows.filter(r => r[1] >= limit).length} over the county limit`}>
      {rows.map((r, i) => <rect key={r[0]} x={i * (w + gap)} y={y(r[1])} width={w} height={h - y(r[1])}
                                className={r[1] >= limit ? 'over' : 'ok'}><title>{prDate(r[0], { month: 'short', day: 'numeric' })}: {r[1].toLocaleString()}</title></rect>)}
      <line x1="0" x2={rows.length * (w + gap)} y1={ly} y2={ly} className="lim"/>
    </svg>
  );
}

function PrWater({ race, daysOut, distId, onBackup }) {
  const st = usePrJson('paddle_water.json');
  const w = st.data;
  const g = w && w.groups && w.groups[race.series];
  if (!g) return null;
  const limit = w.threshold || 1413;
  const sites = (g.sites || []).map(k => w.sites && w.sites[k]).filter(Boolean);
  const posted = (PR_WQ_RANK[g.status] || 0) >= 1;
  const backup = (race.distances || []).find(d => d.id === g.backup);
  const hrs = (Date.now() - Date.parse(w.updated)) / 36e5;
  const asOf = hrs < 3 ? 'now' : 'as of ' + new Date(w.updated).toLocaleString('en-US',
    { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
  const soon = daysOut != null && daysOut >= 0 && daysOut <= 7;
  // no county posting this run: say what the latest samples show instead
  const known = g.status && g.status !== 'unknown';
  const lastOver = sites.filter(x => { const l = x.samples && x.samples[x.samples.length - 1]; return l && l[1] >= limit; }).length;
  const tag = known ? g.status : lastOver ? 'advisory' : 'open';
  const headline = known ? `${g.label} ${posted ? 'is posted' : 'is open'} ${asOf}`
    : `Latest samples: ${lastOver ? `over the county limit at ${lastOver} of ${sites.length} sites` : 'under the county limit'}`;
  return (
    <section className={`pr-wq pr-wq-${tag}`} aria-label="Ocean water quality">
      <div className="pr-call-top">
        <span className="pr-call-k">Ocean water</span>
        <span className={`pr-wq-tag pr-wq-${tag}`}>{known ? PR_WQ[g.status] : lastOver ? 'Over limit' : 'Under limit'}</span>
        <span className="pr-wq-what">{headline}</span>
      </div>
      {(posted || (!known && lastOver)) && soon && backup && <p className="pr-wq-call">If that holds on race day, expect {backup.label.replace(/\s*\(backup\)/i, '')}.</p>}
      <ul className="pr-wq-sites">
        {sites.map(s => {
          const last = s.samples && s.samples[s.samples.length - 1];
          const over = (s.samples || []).filter(r => r[1] >= limit).length;
          return (
            <li key={s.siteId}>
              <span className="pr-wq-name">{s.short || s.name}</span>
              {s.status && s.status !== 'unknown' ? <span className={`pr-wq-tag sm pr-wq-${s.status}`}>{PR_WQ[s.status] || s.status}</span> : <span/>}
              <PrWqSpark rows={s.samples} limit={limit}/>
              <span className="pr-wq-last">
                {last ? <><b className={last[1] >= limit ? 'over' : ''}>{last[1].toLocaleString()}</b> on {prDate(last[0], { month: 'short', day: 'numeric' })}</> : 'no samples'}
                {s.samples && s.samples.length > 1 ? <small>, {over}/{s.samples.length} over</small> : null}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="pr-small pr-wq-note">{g.note}{' '}
        {backup && distId !== backup.id && <button type="button" className="pr-linkbtn" onClick={() => onBackup(backup.id)}>See {backup.label.replace(/\s*\(backup\)/i, '')}</button>}
      </p>
      <p className="pr-muted pr-small">{known ? '' : 'County posting not available right now. '}Daily county samples (Enterococcus, copies/100 mL); the county's limit is {limit.toLocaleString()}.
        {' '}<a href={w.link} target="_blank" rel="noopener">sdbeachinfo.com</a></p>
    </section>
  );
}

function prLabelOf(s) { return s >= 3.5 ? 'Great' : s >= 2.5 ? 'Good' : s >= 1.5 ? 'Fair' : s >= 0.5 ? 'Poor' : 'Hard'; }

// Other editions of the series: one scrolling line (the Catalina Classic has 40-odd), current year in view.
function PrYears({ others, race, hrefFor, go }) {
  const ref = usePrRef(null);
  usePrEffect(() => {
    const el = ref.current, cur = el && el.querySelector('b');
    if (el && cur && el.scrollWidth > el.clientWidth) el.scrollLeft = cur.offsetLeft - el.clientWidth / 2 + cur.offsetWidth / 2;
  }, [race.id]);
  return (
    <p className="pr-years" ref={ref} aria-label="Other years">{others.map(o => o.id === race.id
      ? <b key={o.id} aria-current="page">{o.year}</b>
      : <PrLink key={o.id} hrefFor={hrefFor} go={go} id={o.id}>{o.year}</PrLink>)}</p>
  );
}

// Initials avatar for a paddler: a steady colour per person (from the id), no photos
// unless the racer adds one themselves (planned, opt-in).
const PR_AV = ['#123E5C', '#1E6B47', '#2E6E8E', '#7A4E2D', '#5B4B8A', '#8A3B4A', '#3D6B6B', '#6B5A1E'];
// Opt-in racer photos only (id -> image path). No photo, nothing: no initials circles.
const PR_PHOTOS = {};
function PrAvatar({ id, size }) {
  const A = window.PaddleAccount;
  if (A) A.usePta();                                   // re-render when account photos load
  const src = (A && A.ptaPhotoFor(id)) || PR_PHOTOS[id];
  if (!src) return null;
  const z = size || 36;
  return <img className="pr-av pr-av-img" src={src} alt="" width={z} height={z} loading="lazy"/>;
}

// ── Sticky section bar (race pages, paddler profiles) ───────────────────────────
// Lists only the sections that rendered something; the one on screen is highlighted.
// Targets carry data-ptsec="<id>" (and scroll-margin for the sticky headers).
function PrJump({ items, dep }) {
  const [have, setHave] = usePrState([]);
  const [on, setOn] = usePrState(null);
  usePrEffect(() => {
    const h = document.querySelector('.pt-header');
    if (h) document.documentElement.style.setProperty('--pt-head-h', h.offsetHeight + 'px');
    const t = setTimeout(() => {
      setHave(items.filter(([id]) => { const el = document.querySelector('[data-ptsec="' + id + '"]'); return el && el.childElementCount > 0 && el.offsetHeight > 8; }).map(x => x[0]));
    }, 60);
    return () => clearTimeout(t);
  });
  usePrEffect(() => {
    if (!('IntersectionObserver' in window) || !have.length) return undefined;
    const vis = {};
    const io = new IntersectionObserver(es => {
      es.forEach(e => { vis[e.target.dataset.ptsec] = e.isIntersecting ? e.boundingClientRect.top : null; });
      const best = have.filter(id => vis[id] != null).sort((a, b) => Math.abs(vis[a]) - Math.abs(vis[b]))[0];
      if (best) setOn(best);
    }, { rootMargin: '-35% 0px -55% 0px' });
    have.forEach(id => { const el = document.querySelector('[data-ptsec="' + id + '"]'); if (el) io.observe(el); });
    return () => io.disconnect();
  }, [have.join('|'), dep]);
  // a shared link like …/the-loop-2026#course opens at that section once it has rendered
  const jumped = usePrRef(false);
  usePrEffect(() => {
    const h = window.location.hash.replace(/^#/, '');
    if (jumped.current || !h || !have.includes(h)) return;
    jumped.current = true;
    setTimeout(() => { const el = document.querySelector('[data-ptsec="' + h + '"]'); if (el) el.scrollIntoView({ block: 'start' }); setOn(h); }, 150);
  }, [have.join('|')]);
  const shown = items.filter(([id]) => have.includes(id));
  if (shown.length < 2) return null;
  return (
    <nav className="pr-jump" aria-label="On this page">
      {shown.map(([id, label]) => (
        <a key={id} href={'#' + id} className={'pr-jump-a' + (on === id ? ' on' : '')} aria-current={on === id ? 'true' : undefined}
           onClick={e => { e.preventDefault(); const el = document.querySelector('[data-ptsec="' + id + '"]'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); setOn(id);
             try { history.replaceState(history.state, '', window.location.pathname + window.location.search + '#' + id); } catch (_) { /* sharing the section is a nicety */ } }}>{label}</a>
      ))}
    </nav>
  );
}

// Race-page header photos, by series: only photos the site has the right to use
// (e.g. { 'the-loop': '/img/paddle/coronado' } with coronado.jpg/.webp in web/img/paddle).
// owner-supplied photos (Tyler's own, 2026-12-16): series id -> /img/paddle/<file> (.jpg + .webp)
const PR_PHOTO = { 'the-loop': '/img/paddle/the-loop' };

function PrRacePage({ race, fc, cond, people, perf, others, all, hrefFor, go }) {
  const dists = race.distances || [];
  const [distId, setDistId] = usePrState((dists.find(d => d.courseId) || dists[0] || {}).id);
  const [sel, setSel] = usePrState(null);
  usePrEffect(() => { window.scrollTo(0, 0); }, [race.id]);
  usePrEffect(() => { prSeo(race, people); }, [race.id, people]);
  const dist = dists.find(d => d.id === distId) || dists[0] || {};
  const geoSt = usePrJson(dist.courseId ? 'paddle_courses/' + dist.courseId + '.geojson' : null);
  const geo = geoSt.data;
  const today = prToday();
  const past = race.date && race.date < today;
  const fFc = fc && fc.races && fc.races[race.id] && fc.races[race.id][dist.id];
  const fPast = past && cond && cond.races && cond.races[race.id] && cond.races[race.id][dist.id];
  const f = fFc || fPast || null;
  const daysOut = race.date ? Math.round((Date.parse(race.date) - Date.parse(today)) / 864e5) : null;
  const pts = geo ? prWaypoints(geo) : [];
  const groups = prLegGroups(pts, f && f.legs);
  const draft = race.status && race.status.startsWith('draft');
  return (
    <div className="pr-wrap">
      <PrBack hrefFor={hrefFor} go={go} id="" label="All races"/>
      <header className={'pr-hero' + (past ? ' pr-hero-past' : '') + (PR_PHOTO[race.series] ? ' pr-hero-photo' : '')}
              style={PR_PHOTO[race.series] ? { '--pr-photo': `url(${PR_PHOTO[race.series]}.jpg)`, '--pr-photo-w': `url(${PR_PHOTO[race.series]}.webp)` } : undefined}>
        <div className="pr-hero-top">
          <span className="pr-hero-k">{past ? 'Final results' : daysOut != null && daysOut >= 0 ? (daysOut === 0 ? 'Race day' : daysOut === 1 ? 'Tomorrow' : 'In ' + daysOut + ' days') : 'Race preview'}</span>
          <span className="pr-hero-tr">
          {race.date && !past && <button type="button" className="pr-cal-i" onClick={() => prAddToCalendar(race)} aria-label="Add to calendar" title="Add to calendar">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="M3.5 9.5h17M8 3v4M16 3v4M12 12.5v5M9.5 15h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
        </button>}</span>
        </div>
        <div className="pr-head"><PrLogo race={race} size={56}/>
          <div className="pr-hero-name"><h1 className="pr-title">{race.name} {race.year ? <span className="pr-year">{race.year}</span> : null}</h1>
            <p className="pr-meta">{race.location.name}</p></div></div>
        <PrFacts race={race} today={today}/>
      </header>
      {others.length > 1 && <PrYears others={others} race={race} hrefFor={hrefFor} go={go}/>}

      {dists.length > 1 && (
        <div className="pr-tabs" role="tablist" aria-label="Distance">
          {dists.map(d => (
            <button key={d.id} type="button" role="tab" aria-selected={d.id === dist.id}
                    className={`pr-tab${d.id === dist.id ? ' on' : ''}`} onClick={() => { setDistId(d.id); setSel(null); }}>
              {d.label} <small>{prMiles(d.miles)}</small>
            </button>
          ))}
        </div>
      )}

      <PrJump dep={race.id + dist.id} items={past
        ? [['results', 'Results'], ['course', 'Course'], ['conditions', 'Conditions'], ['records', 'History'], ['details', 'Details']]
        : [['conditions', 'Forecast'], ['course', 'Course'], ['field', 'Who to watch'], ['predict', 'Predict'], ['records', 'History'], ['details', 'Details']]}/>
      {window.PaddlePaddlers && window.PaddlePaddlers.PpYouHere && <window.PaddlePaddlers.PpYouHere race={race} people={people} others={others} hrefFor={hrefFor} go={go}/>}
      {past && <div data-ptsec="results" className="pr-sec">{window.PaddlePaddlers && <window.PaddlePaddlers.PpRaceResults race={race} people={people} hrefFor={hrefFor} go={go}/>}</div>}

      <section data-ptsec="conditions" className="pr-call" aria-label={fPast && !fFc ? 'Race-day conditions' : 'Race-day forecast'}>
        {f ? (
          <>
            <div className="pr-call-top">
              {fPast && !fFc && <span className="pr-call-k">Race day</span>}
              <PrPill big label={f.label}/><span className="pr-call-reason">{f.reason}</span>
            </div>
            <p className="pr-muted pr-small" title={`Legs timed at ${f.paceMph} mph${fPast && !fFc ? '; past wind from the ERA5 reanalysis' : ''}`}>
              {f.preview ? 'Preview for ' + prDate(f.date, { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' : ''}
              Start {prHhmm(f.start)}{f.startAssumed ? ' (assumed)' : ''}
              {f.waterF ? ', water ' + f.waterF + '°F' : ''}
            </p>
            <PrStartWindow b={f.bestStart}/>
            <PrFlowLine groups={groups}/>
          </>
        ) : (
          <p className="pr-muted">
            {past ? (dist.courseId ? 'Race-day conditions not in yet.' : 'Past race.') : !race.date ? 'Forecast once the date is set.'
              : !dist.courseId ? 'Forecast once the course is mapped.'
              : daysOut != null && daysOut > ((fc && fc.horizonDays) || 7) ? `The race-day forecast shows up ${prDate(new Date(Date.parse(race.date + 'T12:00:00Z') - ((fc && fc.horizonDays) || 7) * 864e5).toISOString().slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })}, ${((fc && fc.horizonDays) || 7) === 7 ? 'a week' : ((fc && fc.horizonDays) || 7) + ' days'} before the race.`
              : 'No forecast yet.'}
          </p>
        )}
      </section>

      {!past && <PrWater race={race} daysOut={daysOut} distId={dist.id} onBackup={id => { setDistId(id); setSel(null); }}/>}

      <div data-ptsec="course" className="pr-sec">
      {dist.courseId ? (
        geo ? (
          <>
            <PrCourseMap geo={geo} legs={f && f.legs} sel={sel != null && groups[sel] ? groups[sel].idx : null}
                         onSel={i => setSel(groups.findIndex(g => g.idx.indexOf(i) >= 0))}/>
            {geo.properties.summary && <details className="pr-more pr-course-about"><summary>About the course</summary><p className="pr-muted pr-small">{geo.properties.summary}{geo.properties.status && geo.properties.status.startsWith('draft') ? ' Draft course.' : ''}</p></details>}
            {/* before the forecast opens the legs have no wind yet: list them behind a tap */}
            {groups.length > 0 && <details className="pr-more"><summary>{f ? 'Leg by leg' : 'Course legs'} ({groups.length})</summary><PrLegTable groups={groups} sel={sel} onSel={setSel}/></details>}
          </>
        ) : geoSt.error ? <p className="pr-muted">Course map unavailable.</p> : <p className="pr-muted">Loading course…</p>
      ) : <p className="pr-muted">Course not mapped yet.</p>}
      </div>

      {!past && <div data-ptsec="field" className="pr-sec">{window.PaddlePaddlers && window.PaddlePaddlers.PpContenders && people && all && <window.PaddlePaddlers.PpContenders race={race} people={people} races={all} hrefFor={hrefFor} go={go}/>}</div>}
      {!past && <div data-ptsec="predict" className="pr-sec">{window.PaddlePaddlers && perf && <window.PaddlePaddlers.PpPredictBox race={race} perf={perf} people={people}/>}</div>}

      <section data-ptsec="details" className="pr-details" aria-labelledby="pr-det-h">
        <h2 className="pr-h2" id="pr-det-h">Race details</h2>
        <PrMore race={race}/>
        <dl className="pr-dl">
          <dt>Distances</dt><dd>{dists.map(d => d.label + (d.miles ? ' ' + prMiles(d.miles) : '')).join(', ') || 'TBC'}</dd>
          {race.course && !dist.courseId && <><dt>Course</dt><dd>{race.course}</dd></>}
          {race.results && <><dt>Results</dt><dd><a href={race.results} target="_blank" rel="noopener">Official results ↗</a></dd></>}
          {race.website && <><dt>Website</dt><dd><a href={race.website} target="_blank" rel="noopener">{race.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a></dd></>}
        </dl>
        {race.paddleguru
          ? <a className="pr-pg" href={race.paddleguru} target="_blank" rel="noopener">Race page on PaddleGuru →</a>
          : null}
        {race.sources && race.sources.length > 0 && <details className="pr-src"><summary>Sources</summary>{race.sources.join('; ')}.</details>}
      </section>
      {past && <div data-ptsec="predict" className="pr-sec">{window.PaddlePaddlers && perf && <window.PaddlePaddlers.PpPredictBox race={race} perf={perf} people={people}/>}</div>}
      {!past && <div data-ptsec="results" className="pr-sec">{window.PaddlePaddlers && <window.PaddlePaddlers.PpRaceResults race={race} people={people} hrefFor={hrefFor} go={go}/>}</div>}
      <div data-ptsec="records" className="pr-sec">{window.PaddlePaddlers && window.PaddlePaddlers.PpCourseRecords && <window.PaddlePaddlers.PpCourseRecords race={race} races={{ races: others }} people={people} hrefFor={hrefFor} go={go}/>}
        {window.PaddlePaddlers && window.PaddlePaddlers.PpPastWinners && people && <window.PaddlePaddlers.PpPastWinners race={race} races={{ races: others }} people={people} hrefFor={hrefFor} go={go}/>}</div>
    </div>
  );
}

// ── My season: a paddler's own race plan ────────────────────────────────────────
// Stored on the device (localStorage) and, when signed in, in the Paddletracker
// account (paddle-account.jsx), so it follows them to other devices.
// Entry: [{ race: '<race id>', dist: '<distance id>' }]. "Me" is an optional paddler
// profile ({ id, name }) for predicted times.
const PS_KEY = 'pt_season', PS_ME = 'pt_me';
// This device's copy (localStorage) is what pages read. Signed in to a Paddletracker account
// (paddle-account.jsx), changes also go to the account, and other devices get them when they sign in.
function psRead(key) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}
function psWrite(key, pref, val) {
  try { if (val == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* private mode */ }
  const A = window.PTA;
  if (A && A.user()) { if (key === PS_KEY) A.saveSeason(val || []); else if (key === PS_ME) A.setMe(val); }
  window.dispatchEvent(new Event('pt-season'));
}
function usePrSeason() {
  const read = () => ({ list: psRead(PS_KEY) || [], me: psRead(PS_ME) });
  const [st, setSt] = usePrState(read);
  usePrEffect(() => {
    const on = () => setSt(read());
    ['pt-season', 'storage'].forEach(e => window.addEventListener(e, on));
    return () => ['pt-season', 'storage'].forEach(e => window.removeEventListener(e, on));
  }, []);
  return {
    list: st.list, me: st.me,
    has: id => st.list.some(x => x.race === id),
    add: (race, dist) => psWrite(PS_KEY, 'paddle_season', st.list.filter(x => x.race !== race).concat([{ race, dist }])),
    remove: race => psWrite(PS_KEY, 'paddle_season', st.list.filter(x => x.race !== race)),
    setDist: (race, dist) => psWrite(PS_KEY, 'paddle_season', st.list.map(x => x.race === race ? { race, dist } : x)),
    setMe: me => psWrite(PS_ME, 'paddle_me', me),
  };
}
function psMainDist(race) {
  const ds = (race.distances || []).filter(d => d.miles);
  return (ds.slice().sort((a, b) => b.miles - a.miles)[0] || (race.distances || [])[0] || {}).id || 'main';
}
function psWhen(r) { return r.date || r.dateEst || ''; }
function psUpcoming(all, today) {
  return all.filter(r => (r.date ? r.date >= today : r.dateEst ? r.dateEst >= today : false))
    .sort((a, b) => psWhen(a).localeCompare(psWhen(b)) || a.name.localeCompare(b.name));
}
const PS_QUAL = new Set(['catalina-classic', 'lifeguard-lap', 'malibu-downwinder', 'the-loop', 'nac-el-morro',
  'r10', 'south-bay-paddle', 'waterman-challenge', 'rock-2-rock', 'paddle-laguna',
  'around-the-cape', 'molokai-2-oahu', 'ocean-state-crossing']);   // last three: on the list, no results here yet

// Calendar file: one event per dated race, with reminders two weeks out (sign up),
// two days out (forecast) and on the morning.
function psIcsEsc(t) { return String(t || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1'); }
function psFold(line) { const out = []; while (line.length > 73) { out.push(line.slice(0, 73)); line = ' ' + line.slice(73); } out.push(line); return out.join('\r\n'); }
function psUtc(day, hhmm) {                    // LA local time → UTC "YYYYMMDDTHHMMSSZ"
  const guess = Date.parse(day + 'T' + hhmm + ':00Z');
  const la = new Date(new Date(guess).toLocaleString('en-US', { timeZone: PR_TZ }) + ' UTC').getTime();
  return new Date(guess + (guess - la)).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}
function psIcs(items, origin) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Paddletracker//My season//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:My paddle season'];
  items.forEach(({ r, d }) => {
    if (!r.date) return;
    const url = origin + '/sd/paddle/races/' + r.id;
    const t = r.startLocal || (((r.info && r.info.starts) || []).find(x => x.time) || {}).time;
    const miles = d && d.miles ? d.miles : null;
    L.push('BEGIN:VEVENT', 'UID:' + r.id + '@thetunatracker.com', 'DTSTAMP:' + stamp);
    if (t) {
      L.push('DTSTART:' + psUtc(r.date, t));
      L.push('DURATION:PT' + Math.max(2, Math.ceil((miles || 8) / 5)) + 'H');
    } else {
      const next = new Date(Date.parse(r.date + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
      L.push('DTSTART;VALUE=DATE:' + r.date.replace(/-/g, ''), 'DTEND;VALUE=DATE:' + next.replace(/-/g, ''));
    }
    L.push(psFold('SUMMARY:' + psIcsEsc(r.name + (miles ? ' (' + prMiles(miles) + ')' : ''))));
    if (r.location && r.location.name) L.push(psFold('LOCATION:' + psIcsEsc(r.location.name)));
    L.push(psFold('URL:' + url));
    L.push(psFold('DESCRIPTION:' + psIcsEsc('Course map, race-day forecast and results: ' + url)));
    [['-P14D', 'two weeks out: are you signed up?'], ['-P2D', 'race-day forecast is out'], [t ? '-PT3H' : 'PT6H', 'race day']].forEach(([tr, what]) => {
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:' + tr, psFold('DESCRIPTION:' + psIcsEsc(r.name + ', ' + what)), 'END:VALARM');
    });
    L.push('END:VEVENT');
  });
  L.push('END:VCALENDAR');
  return L.join('\r\n') + '\r\n';
}
function psDownload(text, name) {
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// Moving My season to another device, with no account: the phone makes a link that carries the
// chosen profile and races in its #hash (never sent to the server); opening it on the iPad asks
// before adding them. One-time copy, not live sync.
function psPack(me, list) {
  const o = { v: 1, l: list.map(x => [x.race, x.dist]) };
  if (me) o.m = [me.id, me.name];
  const b = btoa(unescape(encodeURIComponent(JSON.stringify(o))));
  return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function psUnpack(h) {
  try {
    const m = /^#add=([A-Za-z0-9_-]+)$/.exec(h || '');
    if (!m) return null;
    const o = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')))));
    if (!o || o.v !== 1 || !Array.isArray(o.l)) return null;
    const list = o.l.filter(x => Array.isArray(x) && typeof x[0] === 'string' && x[0].length < 120)
      .slice(0, 60).map(x => ({ race: x[0], dist: typeof x[1] === 'string' ? x[1] : 'main' }));
    const me = Array.isArray(o.m) && o.m[0] != null && typeof o.m[1] === 'string' && o.m[1].length < 80
      ? { id: o.m[0], name: o.m[1] } : null;
    return { list, me };
  } catch (e) { return null; }
}
function psClearHash() {
  try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) {}
}
function PsSend({ ss }) {
  const [msg, setMsg] = usePrState('');
  const [url, setUrl] = usePrState('');
  const send = () => {
    const u = location.origin + '/sd/paddle/races/my-season#add=' + psPack(ss.me, ss.list);
    if (navigator.share) {
      navigator.share({ title: 'My paddle season', url: u }).catch(() => {});
      return;
    }
    const done = () => setMsg('Link copied. Open it on your other device.');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(u).then(done, () => setUrl(u));
    else setUrl(u);
  };
  return (
    <section className="ps-send">
      <div className="ps-send-t"><b>On your iPad or computer too?</b>
        <span>Send yourself a link. Open it there and your profile and races come with it.</span></div>
      <button type="button" className="hx-btn ps-send-btn" onClick={send}>Send to another device</button>
      {msg && <p className="ps-send-ok" role="status">{msg}</p>}
      {url && <input className="ps-input ps-send-url" readOnly value={url} onFocus={e => e.target.select()} aria-label="Link to open on your other device"/>}
    </section>
  );
}
function PsReceive({ ss, byId }) {
  const [got, setGot] = usePrState(() => psUnpack(location.hash));
  usePrEffect(() => {   // the link opened in a tab already on this page only changes the hash
    const on = () => { const g = psUnpack(location.hash); if (g) { setGot(g); window.scrollTo(0, 0); } };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  if (!got) return null;
  const races = got.list.filter(x => byId[x.race]);
  const fresh = races.filter(x => !ss.has(x.race));
  const newMe = got.me && (!ss.me || String(ss.me.id) !== String(got.me.id)) ? got.me : null;
  const close = () => { psClearHash(); setGot(null); };
  if (!fresh.length && !newMe) {
    return <section className="ps-recv"><p>This device already has everything in that link.</p>
      <button type="button" className="ps-link" onClick={close}>OK</button></section>;
  }
  const take = () => {
    if (fresh.length) {
      const merged = ss.list.filter(x => !fresh.some(y => y.race === x.race)).concat(fresh);
      psWrite(PS_KEY, 'paddle_season', merged);
    }
    if (newMe) psWrite(PS_ME, 'paddle_me', newMe);
    close();
  };
  const parts = [fresh.length ? fresh.length + (fresh.length === 1 ? ' race' : ' races') : '', newMe ? newMe.name + ' as you' : ''].filter(Boolean);
  return (
    <section className="ps-recv" role="dialog" aria-label="Add from your other device">
      <p><b>From your other device:</b> {parts.join(' and ')}.{ss.me && newMe ? ' This replaces ' + ss.me.name + ' here.' : ''}</p>
      <div className="ps-recv-acts">
        <button type="button" className="hx-btn hx-btn-gold" onClick={take}>Add to this device</button>
        <button type="button" className="ps-link" onClick={close}>No thanks</button>
      </div>
    </section>
  );
}

function PrSeasonToggle({ race, short }) {
  const ss = usePrSeason();
  const on = ss.has(race.id);
  return (
    <button type="button" className={'ps-toggle' + (on ? ' on' : '')} aria-pressed={on}
            onClick={() => (on ? ss.remove(race.id) : ss.add(race.id, psMainDist(race)))}>
      {short ? (on ? '✓ My season' : '+ My season') : on ? '✓ In my season' : '+ Add to my season'}
    </button>
  );
}

function PrSeason({ doc, fc, people, perf, hrefFor, go }) {
  const acct = window.PaddleAccount ? window.PaddleAccount.usePta() : null;
  const ss = usePrSeason();
  const today = prToday();
  const [q, setQ] = usePrState('');
  usePrEffect(() => {
    window.scrollTo(0, 0);
    if (window.__setPageMeta) window.__setPageMeta({
      title: 'My Paddle Season: Plan Your Race Calendar',
      desc: 'Pick the paddleboard races you want to do this year: countdown, race-day forecast, your predicted time, and calendar reminders for each one.',
    });
  }, []);
  const all = doc.races || [];
  const byId = {}; all.forEach(r => { byId[r.id] = r; });
  const items = ss.list.map(x => ({ x, r: byId[x.race] })).filter(o => o.r)
    .map(o => ({ ...o, d: (o.r.distances || []).find(d => d.id === o.x.dist) || (o.r.distances || [])[0] }))
    .sort((a, b) => psWhen(a.r).localeCompare(psWhen(b.r)));
  const upcoming = psUpcoming(all, today).filter(r => !ss.has(r.id));
  const PP = window.PaddlePaddlers;
  const me = ss.me;
  const pred = (r, d) => (me && perf && perf.ship && PP && PP.ppPredict && d ? PP.ppPredict(perf, me.id, r.id + '|' + d.id) : null);
  const miles = items.reduce((s, o) => s + (o.d && o.d.miles ? +o.d.miles : 0), 0);
  // the season runs to the Catalina Classic: qualifiers after the next Catalina count toward the one after
  const nextCat = all.filter(r => r.series === 'catalina-classic' && r.date && r.date >= today).map(r => r.date).sort()[0] || null;
  const quals = items.filter(o => PS_QUAL.has(o.r.series) && !(nextCat && o.r.date && o.r.date > nextCat)).length;
  const dated = items.filter(o => o.r.date).length;
  const matches = q.length >= 2 && people && people.paddlers
    ? people.paddlers.filter(p => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 6) : [];
  const days = r => psWhen(r) ? Math.round((Date.parse(psWhen(r) + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 864e5) : null;
  const fmtT = s => s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ':' + String(Math.round(s / 60) % 60).padStart(2, '0');

  const [qOnly, setQOnly] = usePrState(false);
  const addList = qOnly ? upcoming.filter(r => PS_QUAL.has(r.series)) : upcoming;
  const nextItem = items.find(o => o.r.date && o.r.date >= today) || null;
  const nNext = nextItem ? days(nextItem.r) : null;
  // seasons run January to the Catalina Classic: once this year's Catalina is done, planning is for next year
  const catThis = all.find(r => r.series === 'catalina-classic' && r.year === Number(today.slice(0, 4)) && r.date);
  const seasonYear = nextCat ? nextCat.slice(0, 4) : String(Number(today.slice(0, 4)) + (catThis && catThis.date < today ? 1 : 0));
  const cal = dated > 0 ? () => psDownload(psIcs(items, location.origin), 'my-paddle-season.ics') : null;

  return (
    <div className="pr-wrap ps">
      <PrBack hrefFor={hrefFor} go={go} id="" label=""/>
      <header className="pr-hero ps-hero">
        <div className="pr-hero-top"><span className="pr-hero-k">My season {seasonYear}</span>
          <span className="pr-hero-tr ps-saved">{acct && acct.user ? 'Saved to your account' : 'Saved on this device'}</span></div>
        {items.length ? <>
          <div className="ps-hero-next">
            <div className="ps-hero-main">
              <span className="ps-hero-l">{nextItem ? 'Next up' : 'Your races'}</span>
              <h1 className="pr-title">{nextItem ? <PrLink hrefFor={hrefFor} go={go} id={nextItem.r.id}>{nextItem.r.name}</PrLink> : 'My season'}</h1>
              {nextItem && <p className="pr-meta">{prDate(nextItem.r.date, { weekday: 'short', month: 'short', day: 'numeric' })}{nextItem.d && nextItem.d.miles ? ', ' + prMiles(nextItem.d.miles) : ''}</p>}
            </div>
            {nNext != null && <div className="hx-count"><b>{nNext}</b><span>{nNext === 1 ? 'day' : 'days'}</span></div>}
          </div>
          <div className="ps-hero-stats">
            <div><b>{items.length}</b><span>{items.length === 1 ? 'race' : 'races'}</span></div>
            <div><b>{Math.round(miles)}</b><span>miles</span></div>
            <div className="ps-hero-q"><b>{quals}<small>/3</small></b><span>qualifiers{quals >= 3 ? ' · ranked' : ''}</span>
              <i className="ps-qbar" aria-hidden="true">{[0, 1, 2].map(k => <em key={k} className={k < quals ? 'on' : ''}/>)}</i></div>
          </div>
          {cal && <div className="pr-hero-acts"><button type="button" className="hx-btn hx-btn-gold" onClick={cal}>Add all to my calendar</button></div>}
        </> : <>
          <h1 className="pr-title">Plan your season</h1>
          <p className="ps-hero-p">Add the races you're doing. You'll get a countdown and, the week of, the forecast.</p>
        </>}
      </header>

      <PsReceive ss={ss} byId={byId}/>

      <section className="ps-me">
        {me ? <p className="ps-me-on"><span>Predictions for</span> <PrLink className="hx-who" hrefFor={hrefFor} go={go} id={'paddler-' + me.id}>{PrAvatar && <PrAvatar id={me.id} name={me.name} size={24}/>}<span>{me.name}</span></PrLink> <button type="button" className="ps-link" onClick={() => ss.setMe(null)}>Change</button></p> : <>
          <label className="ps-label" htmlFor="ps-q">Find yourself for predicted times</label>
          <input id="ps-q" className="ps-input" type="search" placeholder="Your name" value={q} onChange={e => setQ(e.target.value)} autoComplete="off"/>
          {matches.length > 0 && <ul className="ps-matches">{matches.map(p => (
            <li key={p.id}><button type="button" onClick={() => { ss.setMe({ id: p.id, name: p.name }); setQ(''); }}>{p.name}</button></li>
          ))}</ul>}
          {q.length >= 2 && people && !matches.length && <p className="pr-muted pr-small">No racer by that name yet.</p>}
        </>}
      </section>

      {items.length > 0 && (
        <section className="ps-sec">
          <h2 className="pr-h2">Your races</h2>
          <ol className="ps-cards">
            {items.map(({ r, d }) => {
              const n = days(r);
              const f = fc && fc.races && fc.races[r.id];
              const fl = f && (f[d && d.id] || f[Object.keys(f)[0]]);
              const p = pred(r, d);
              const dists = (r.distances || []).filter(x => x.miles);
              return (
                <li key={r.id} className="ps-card">
                  <div className="ps-card-top">
                    <span className={'ph-date' + (prConfirmed(r) ? '' : ' ph-date-est')}><i>{prDate(psWhen(r), { month: 'short' })}</i><b>{prConfirmed(r) ? '' : '~'}{psWhen(r) ? prDate(psWhen(r), { day: 'numeric' }) : ''}</b></span>
                    <span className="ps-main">
                      <PrLink className="ps-name" hrefFor={hrefFor} go={go} id={r.id}>{r.name}</PrLink>
                      <span className="ps-sub">
                        <span className="ps-when">{n != null ? (!prConfirmed(r) ? 'About ' + Math.max(1, Math.round(n / 7)) + (Math.round(n / 7) === 1 ? ' week' : ' weeks') : n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : 'In ' + n + ' days') : 'Date TBA'}</span>
                        <PrTag r={r}/>
                        {fl && fl.label ? <PrPill label={fl.label}/> : null}
                      </span>
                    </span>
                    <button type="button" className="ps-x" aria-label={'Remove ' + r.name} onClick={() => ss.remove(r.id)}>×</button>
                  </div>
                  <div className="ps-card-bot">
                    {dists.length > 1
                      ? <select className="ps-dist" value={d ? d.id : ''} onChange={e => ss.setDist(r.id, e.target.value)} aria-label={'Distance for ' + r.name}>
                          {dists.map(x => <option key={x.id} value={x.id}>{(x.label ? x.label + ', ' : '') + prMiles(x.miles)}</option>)}
                        </select>
                      : <span className="ps-mi">{d && d.miles ? prMiles(d.miles) : ''}</span>}
                    {p ? <span className="ps-pred"><span>Predicted</span> <b>~{fmtT(p.mid)}</b></span> : <span/>}
                    <PrSignup race={r} today={today} small/>
                  </div>
                </li>
              );
            })}
          </ol>
          {dated > 0 && <p className="pr-muted pr-small">The calendar file adds each race with reminders two weeks out, two days out and on race morning. Races without a date yet are left out.</p>}
        </section>
      )}

      {acct && acct.on
        ? !acct.user && (
          <section className="ps-send">
            <div className="ps-send-t"><b>On your iPad or computer too?</b>
              <span>Sign in and your season and your paddler page come with you to every device.</span></div>
            <button type="button" className="hx-btn ps-send-btn" onClick={() => window.PTA.open('signin')}>Sign in</button>
          </section>)
        : (items.length > 0 || me) && <PsSend ss={ss}/>}

      {upcoming.length > 0 && (
        <section className="ps-sec">
          <div className="ps-h"><h2 className="pr-h2">{items.length ? 'Add more races' : 'Pick your races'}</h2>
            <button type="button" role="switch" aria-checked={qOnly} className={'pp-cat ps-qonly' + (qOnly ? ' on' : '')} onClick={() => setQOnly(v => !v)}><span className="pp-cat-k" aria-hidden="true"><i/></span>Qualifiers only</button></div>
          <ul className={"ps-add" + (qOnly ? " pr-qview" : "")}>
            {addList.map(r => (
              <li key={r.id}>
                <span className={'ph-date' + (prConfirmed(r) ? '' : ' ph-date-est')}><i>{prDate(psWhen(r), { month: 'short' })}</i><b>{prConfirmed(r) ? '' : '~'}{prDate(psWhen(r), { day: 'numeric' })}</b></span>
                <span className="ps-main"><span className="ps-name-r"><PrLink className="ps-name" hrefFor={hrefFor} go={go} id={r.id}>{r.name}</PrLink></span>
                  <span className="ps-sub">{prTag(r) && <><PrTag r={r}/> </>}{prMeta(r)}</span></span>
                <button type="button" className="ps-plus" aria-label={'Add ' + r.name} onClick={() => ss.add(r.id, psMainDist(r))}>+</button>
              </li>
            ))}
          </ul>
          {!addList.length && <p className="pr-muted pr-small">No qualifiers left to add.</p>}
        </section>
      )}
    </div>
  );
}

function PaddleRaces({ raceId, hrefFor, go }) {
  usePrEffect(prEnsureCss, []);
  const races = usePrJson('paddle_races.json');
  const fc = usePrJson('paddle_race_forecast.json');
  const cond = usePrJson('paddle_race_conditions.json');
  const people = usePrJson('paddle_people.json');
  const perf = usePrJson('paddle_perf.json');
  const groups = usePrJson('paddle_groups.json');
  if (races.error) return <div className="pr-wrap"><h1 className="pr-title">Races</h1><p className="pr-muted">The race list is unavailable right now.</p></div>;
  if (!races.data) return <div className="pr-wrap"><h1 className="pr-title">Races</h1><p className="pr-muted">Loading races…</p></div>;
  const props = { fc: fc.data, cond: cond.data, people: people.data, hrefFor, go };
  const PP = window.PaddlePaddlers;
  if (raceId === 'paddlers' || raceId === 'rankings' || raceId === 'power' || (raceId && (raceId.startsWith('paddler-') || raceId.startsWith('group-')))) {
    if (!PP) return null;
    if (people.error) return <div className="pr-wrap"><h1 className="pr-title">Paddlers</h1><p className="pr-muted">Unavailable right now.</p></div>;
    if (!people.data) return <div className="pr-wrap"><h1 className="pr-title">Paddlers</h1><p className="pr-muted">Loading…</p></div>;
    const p = { people: people.data, races: races.data, cond: cond.data, perf: perf.data, groups: groups.data, hrefFor, go };
    if (raceId === 'rankings') return PP.PpRankings ? <PP.PpRankings {...p}/> : null;
    if (raceId === 'power') return PP.PpPower ? <PP.PpPower {...p}/> : null;
    if (raceId.startsWith('group-')) return PP.PpGroup ? <PP.PpGroup key={raceId} id={raceId.slice(6)} {...p}/> : null;
    return raceId === 'paddlers' ? <PP.PpIndex {...p}/> : <PP.PpProfile key={raceId} id={raceId.slice(8)} {...p}/>;
  }
  if (raceId === 'my-season') return <PrSeason doc={races.data} fc={fc.data} people={people.data} perf={perf.data} hrefFor={hrefFor} go={go}/>;
  if (raceId) {
    const all = races.data.races || [];
    const race = all.find(r => r.id === raceId);
    if (!race) return <div className="pr-wrap"><h1 className="pr-title">Race not found</h1><PrLink className="pr-crumb" hrefFor={hrefFor} go={go} id="">← All races</PrLink></div>;
    const others = all.filter(r => r.series && r.series === race.series).sort((a, b) => (a.year || 0) - (b.year || 0));
    return <PrRacePage key={race.id} race={race} others={others} all={races.data} perf={perf.data} {...props}/>;
  }
  return <PrList doc={races.data} {...props}/>;
}

window.PaddleRacesKit = { prFetch, PrLogo, prDvClass, prMeta, prWhere, PrTag, PrBack, prConfirmed, prWhen, PS_QUAL, PrSeasonToggle, PrAvatar, PrJump, usePrSeason, usePrJson, PrPill, PrLink, prDate, prMiles, prKey, prSignup, prToday, prDepthLayer, PrDepthLegend };
window.PaddleRaces = PaddleRaces;
