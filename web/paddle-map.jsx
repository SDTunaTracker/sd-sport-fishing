// Paddletracker map (/sd/paddle/map): every race course on one full-screen map,
// with wind, swell, tide/current and water-temperature layers and a time scrubber.
// Portable (own data, own Leaflet loader, CSS prefix pm-). Needs only:
//   /api/v1/paddle_races.json, /api/v1/paddle_courses/<id>.geojson   races and courses
//   /api/v1/met_grid.json        wind + swell, 9x9 grid at 0.5°, 72 hourly frames (src/met_grid.py)
//   /api/v1/hrrr_wind.json       coastal HRRR wind, 0.1°, ~48 h (src/hrrr_grid.py), blended in
//   /api/v1/paddle_spots.json    tides (La Jolla, San Diego Bay), bay-entrance current, water temp
// Mount: <window.PaddleMap raceHref={id => url} raceGo={id => navigate} exit={() => ...}/>
const { useState: usePmState, useEffect: usePmEffect, useRef: usePmRef, useMemo: usePmMemo } = React;

const PM_API = '/api/v1/';
const PM_TZ = 'America/Los_Angeles';
const PM_SERIES_COLORS = ['#D9483B', '#2F6FD0', '#1E8A5A', '#B5539E', '#E08A1E', '#127E8C', '#6A4FC9', '#9A6B2F',
  '#C2366B', '#3E8E3E', '#2A5D8F', '#B0412E', '#5E7F12', '#8E44AD', '#0B7A75', '#A35C00'];
// Station positions (NOAA / CDIP published coordinates).
const PM_TIDE_POS = { '9410230': [32.8669, -117.2571], '9410170': [32.7142, -117.1736] };
const PM_CURRENT_POS = [32.6833, -117.2333];   // NOAA PCT0031, San Diego Bay Entrance
const PM_TEMP_POS = [32.868, -117.267];        // CDIP 201, Scripps Nearshore
const PM_HOURS = 72;                           // scrubber span from the current hour
const PM_START = { lat: 33.05, lon: -117.75, zoom: 8 };

// desktop pointer: hovering a course previews its name
const pmHover = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;

const _pmFmt = new Map();
function pmTime(ms, opts) {
  const k = JSON.stringify(opts);
  let f = _pmFmt.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: PM_TZ }, opts)); _pmFmt.set(k, f); }
  return f.format(new Date(ms));
}
function pmToday() { return pmTime(Date.now(), { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/(\d+)\/(\d+)\/(\d+)/, '$3-$1-$2'); }
function pmDate(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); }
function pmJson(name) {
  // index.html starts the map's files while the app scripts load (window.__ptPre); take those first
  const pre = window.__ptPre && window.__ptPre[name];
  if (pre) { delete window.__ptPre[name]; return pre; }
  return fetch(PM_API + name, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
}

let _pmLeaflet = null;
function pmLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (_pmLeaflet) return _pmLeaflet;
  _pmLeaflet = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js'; s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.L); s.onerror = e => { _pmLeaflet = null; reject(e); };
    document.head.appendChild(s);
    if (!document.querySelector('link[href*="leaflet.css"]')) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css'; l.crossOrigin = 'anonymous';
      document.head.appendChild(l);
    }
  });
  return _pmLeaflet;
}

// ── races → one map item per series ──────────────────────────────────────────
function pmIsUpcoming(r, today) {
  if (r.date) return r.date >= today;
  return (r.year || 0) >= Number(today.slice(0, 4));
}
// One item per race series: its current race (the next upcoming one, else the latest) and that race's course.
function pmItems(races, today) {
  const by = {};
  races.forEach(r => { if (r.series) (by[r.series] = by[r.series] || []).push(r); });
  const key = r => r.date || r.dateEst || String(r.year || 0) + '-99';
  const courseOf = r => (r.distances || []).map(d => d.courseId).find(Boolean) || null;
  return Object.keys(by).sort().map((s, i) => {
    const rs = by[s].slice().sort((a, b) => key(a).localeCompare(key(b)));
    const race = rs.find(r => pmIsUpcoming(r, today)) || rs[rs.length - 1];
    const course = courseOf(race) || rs.map(courseOf).filter(Boolean).pop() || null;
    const loc = (race.location && race.location.lat != null ? race : rs.slice().reverse().find(r => r.location && r.location.lat != null) || {}).location;
    return { series: s, race, course, loc, color: PM_SERIES_COLORS[i % PM_SERIES_COLORS.length] };
  });
}
function pmWhen(r) {
  return r.date ? pmDate(r.date) : r.dateEst ? '~' + pmDate(r.dateEst).replace(/, \d{4}$/, '') + ' (est.)' : (r.year ? r.year + ' · TBA' : 'TBA');
}
function pmMiles(r) {
  const all = [...new Set((r.distances || []).filter(d => d.miles).map(d => Math.round(d.miles * 10) / 10))].sort((a, b) => b - a);
  const mi = all.filter(m => m >= 1.5 || m === all[0]);   // like the race header: no kids' sprint, one decimal
  return mi.length ? (mi.length > 1 ? mi.slice(0, -1).join(', ') + ' or ' + mi[mi.length - 1] : mi[0]) + ' mi' : '';
}
function pmWaypoints(geo) {
  if (Array.isArray(geo)) return geo;          // paddle_course_lines.json: already [[lat, lon], ...]
  return geo.features.filter(x => x.properties.kind === 'waypoint').sort((a, b) => a.properties.i - b.properties.i)
    .map(x => [x.geometry.coordinates[1], x.geometry.coordinates[0]]);
}

// ── weather at an hour ───────────────────────────────────────────────────────
function pmGridFrame(met, ms) {
  if (!met || !met.grid) return null;
  const i = Math.floor((ms - Date.parse(met.start)) / 3600e3);
  if (!(i >= 0 && i < met.wind.speed.length)) return null;
  const G = met.grid, pts = [];
  for (let j = 0; j < G.ny; j++) for (let k = 0; k < G.nx; k++) {
    const n = j * G.nx + k;
    pts.push({ lat: G.la1 - j * G.dy, lon: G.lo1 + k * G.dx,
      windKt: met.wind.speed[i][n] == null ? null : met.wind.speed[i][n] * 1.944, windFrom: met.wind.dir[i][n],
      swellFt: met.swell.height[i][n] == null ? null : met.swell.height[i][n] * 3.281, swellFrom: met.swell.dir[i][n],
      swellS: met.swell.period[i][n] });
  }
  return pts;
}
function pmTideAt(st, ms) {
  const p = (st && st.hourly) || [];
  for (let k = 1; k < p.length; k++) {
    const t1 = Date.parse(p[k][0]);
    if (t1 >= ms) {
      const t0 = Date.parse(p[k - 1][0]);
      if (t0 > ms) return null;
      return p[k - 1][1] + (p[k][1] - p[k - 1][1]) * (ms - t0) / Math.max(1, t1 - t0);
    }
  }
  return null;
}
function pmCurrentAt(spots, ms) {
  const s = spots && (spots.spots || []).find(x => x.currentStation && x.currentScored);
  if (!s) return null;
  const h = s.hours.find(x => Date.parse(x.t) <= ms && Date.parse(x.t) + 3600e3 > ms);
  return h && h.current ? h.current : (h ? { kt: 0, type: 'slack' } : null);
}
// Live wind: leaflet-velocity particles from the met grid (the same library Charts loads;
// index.html carries it as a deferred <script id="tt-leaflet-vel-js">).
const PM_WIND_KT = [0, 5, 10, 15, 20, 25, 30];          // legend stops; particle colour k sits at k × 5 kt
const PM_WIND_COLORS = ['#4A78D6', '#1FA0B5', '#2EAA4E', '#D9BC16', '#F07D1A', '#D8363B', '#8E2DB5'];
let _pmVel = null;
function pmVelocity() {
  if (window.L && window.L.velocityLayer) return Promise.resolve(window.L);
  if (_pmVel) return _pmVel;
  const tag = document.getElementById('tt-leaflet-vel-js');
  _pmVel = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = tag ? tag.src : '/lib/leaflet-velocity/leaflet-velocity.js';
    s.onload = () => (window.L.velocityLayer ? resolve(window.L) : reject(new Error('no velocity')));
    s.onerror = e => { _pmVel = null; reject(e); };
    document.head.appendChild(s);
  });
  return _pmVel;
}
function pmFrame(g, ms) {
  if (!g || !g.grid || !g.wind) return -1;
  const i = Math.floor((ms - Date.parse(g.start)) / 3600e3);
  return i >= 0 && i < g.wind.speed.length ? i : -1;
}
// u/v (m/s, toward) at a point, bilinear in u/v like leaflet-velocity; null outside the grid or on a gap
function pmSampleUV(g, i, la, lo) {
  const G = g.grid, y = (G.la1 - la) / G.dy, x = (lo - G.lo1) / G.dx;
  if (y < 0 || x < 0 || y > G.ny - 1 || x > G.nx - 1) return null;
  const j0 = Math.min(Math.floor(y), G.ny - 2), i0 = Math.min(Math.floor(x), G.nx - 2), fy = y - j0, fx = x - i0;
  let u = 0, v = 0;
  for (const [dj, di, w] of [[0, 0, (1 - fy) * (1 - fx)], [0, 1, (1 - fy) * fx], [1, 0, fy * (1 - fx)], [1, 1, fy * fx]]) {
    const k = (j0 + dj) * G.nx + i0 + di, s = g.wind.speed[i][k], d = g.wind.dir[i][k];
    if (s == null || d == null) return null;
    const r = d * Math.PI / 180;
    u += -s * Math.sin(r) * w; v += -s * Math.cos(r) * w;
  }
  return [u, v];
}
// Wind for the particle layer at an hour: HRRR (0.1°, src/hrrr_grid.py) where and while it runs,
// met_grid.json's 0.5° wind elsewhere. HRRR fades in over its outer 0.2° and fades out over its
// last 3 h, so there is no seam. Returns { key, model, data } or null.
const PM_EDGE = 0.2, PM_FADE_H = 3;
function pmWindField(met, hr, ms) {
  const im = pmFrame(met, ms), ih = pmFrame(hr, ms);
  if (im < 0 && ih < 0) return null;
  const head = (G, n) => ({ parameterCategory: 2, parameterNumber: n, lo1: G.lo1, la1: G.la1, dx: G.dx, dy: G.dy, nx: G.nx, ny: G.ny,
    lo2: G.lo1 + (G.nx - 1) * G.dx, la2: G.la1 - (G.ny - 1) * G.dy, refTime: new Date(ms).toISOString() });
  const base = im >= 0 ? met.grid : null;
  // output grid: the 0.5° box at HRRR's 0.1° when both are there, else whichever grid is
  const G = ih >= 0 && base ? { nx: Math.round((base.nx - 1) * base.dx / hr.grid.dx) + 1, ny: Math.round((base.ny - 1) * base.dy / hr.grid.dy) + 1,
    lo1: base.lo1, la1: base.la1, dx: hr.grid.dx, dy: hr.grid.dy } : (base || hr.grid);
  const H = hr && hr.grid, wt = im < 0 ? 1 : ih < 0 ? 0
    : Math.max(0, Math.min(1, (Date.parse(hr.start) + (hr.wind.speed.length - 1) * 3600e3 - ms) / (PM_FADE_H * 3600e3)));
  const key = im + '|' + ih, model = ih >= 0 && wt > 0 ? 'HRRR' : 'Global';
  const u = [], v = [];
  for (let j = 0; j < G.ny; j++) for (let k = 0; k < G.nx; k++) {
    const la = G.la1 - j * G.dy, lo = G.lo1 + k * G.dx;
    const a = im >= 0 ? pmSampleUV(met, im, la, lo) : null;
    const b = ih >= 0 ? pmSampleUV(hr, ih, la, lo) : null;
    let w = 0;
    if (b) {
      const edge = Math.min(la - (H.la1 - (H.ny - 1) * H.dy), H.la1 - la, lo - H.lo1, H.lo1 + (H.nx - 1) * H.dx - lo);
      w = a ? wt * Math.max(0, Math.min(1, edge / PM_EDGE)) : 1;
    }
    const p = b && a ? [w * b[0] + (1 - w) * a[0], w * b[1] + (1 - w) * a[1]] : (b || a);
    u.push(p ? p[0] : null); v.push(p ? p[1] : null);
  }
  return { key, model, data: [{ header: head(G, 2), data: u }, { header: head(G, 3), data: v }] };
}

function pmArrow(toward, color, size) {
  const z = size || 22;
  return `<svg width="${z}" height="${z}" viewBox="0 0 24 24" style="transform:rotate(${toward}deg)" aria-hidden="true">`
    + `<path d="M12 2l6 10h-4v10h-4V12H6z" fill="${color}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
}

// ── tapped point: the shared spot view (web/spotview.jsx) ───────────────────────
// index.html carries spotview.js as a deferred <script id="tt-spotview-js">; load it on first tap.
let _pmSv = null;
function pmLoadSpotView() {
  if (window.SpotView) return Promise.resolve(window.SpotView);
  if (_pmSv) return _pmSv;
  const tag = document.getElementById('tt-spotview-js');
  if (!tag) return Promise.reject(new Error('no spot view'));
  _pmSv = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = tag.getAttribute('src');
    s.onload = () => resolve(window.SpotView); s.onerror = e => { _pmSv = null; reject(e); };
    document.head.appendChild(s);
  });
  return _pmSv;
}
function usePmSpotView(want) {
  const [ok, setOk] = usePmState(!!window.SpotView);
  usePmEffect(() => { if (want && !ok) pmLoadSpotView().then(() => setOk(true), () => {}); }, [want]);
  return ok ? window.SpotView : null;
}
// Rows for the spot view at a tapped point: swell from the Open-Meteo marine API (free; the
// spot view takes waves only from its host), plus a paddle spot's own wind rows when it is one.
const _pmSwell = new Map();
function pmSwellRows(lat, lon) {
  const k = lat.toFixed(2) + ',' + lon.toFixed(2);
  if (!_pmSwell.has(k)) _pmSwell.set(k, fetch('https://marine-api.open-meteo.com/v1/marine?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
    + '&hourly=swell_wave_height,swell_wave_period,swell_wave_direction&timezone=UTC&past_days=1&forecast_days=10')
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(j => (j.hourly.time || []).map((t, i) => ({ t: t + ':00Z', hsM: j.hourly.swell_wave_height[i], tpS: j.hourly.swell_wave_period[i], dpDeg: j.hourly.swell_wave_direction[i] }))
      .filter(r => r.hsM != null))
    .catch(e => { _pmSwell.delete(k); throw e; }));
  return _pmSwell.get(k);
}
function usePmPointHours(pt) {
  const [rows, setRows] = usePmState(null);
  usePmEffect(() => {
    if (!pt) { setRows(null); return undefined; }
    let alive = true;
    const own = (pt.spot && pt.spot.hours) || [];
    setRows(own.length ? own : null);
    pmSwellRows(pt.lat, pt.lon).then(sw => {
      if (!alive) return;
      const by = new Map(own.map(h => [Date.parse(h.t), Object.assign({}, h)]));
      sw.forEach(r => { const k = Date.parse(r.t); by.set(k, Object.assign(by.get(k) || { t: r.t }, { hsM: r.hsM, tpS: r.tpS, dpDeg: r.dpDeg })); });
      setRows([...by.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t)));
    }, () => {});
    return () => { alive = false; };
  }, [pt && pt.lat, pt && pt.lon]);
  return rows;
}
function pmTideFor(pt, spots) {
  if (!pt || !spots || !spots.tides) return null;
  let best = null, bd = Infinity;
  Object.entries(PM_TIDE_POS).forEach(([id, p]) => {
    const d = Math.hypot((p[0] - pt.lat) * 111, (p[1] - pt.lon) * 93);
    if (d < bd && spots.tides[id]) { bd = d; best = id; }
  });
  return best && bd <= 30 ? { tides: spots.tides[best], name: spots.tides[best].name } : null;
}
// Race legs coloured by the wind relative to each leg, with the race-forecast rule
// (src/paddle/score.py: tail <= 45 deg, head >= 135 deg, light < 6 kt and gusts < 12 kt).
const PM_REL_COLOR = { tail: '#1E8A5A', cross: '#E08A1E', head: '#D9483B', light: '#6FA8DC' };
function pmLegRel(w, bearing) {
  if (!w || w.kt == null || w.from == null) return null;
  if (w.kt < 6 && (w.g == null || w.g < 12)) return 'light';
  const rel = Math.abs((((w.from + 180) % 360) - bearing + 540) % 360 - 180);
  return rel <= 45 ? 'tail' : rel >= 135 ? 'head' : 'cross';
}
function pmBearing(a, b) {
  const p = Math.PI / 180, y = Math.sin((b[1] - a[1]) * p) * Math.cos(b[0] * p);
  const x = Math.cos(a[0] * p) * Math.sin(b[0] * p) - Math.sin(a[0] * p) * Math.cos(b[0] * p) * Math.cos((b[1] - a[1]) * p);
  return (Math.atan2(y, x) / p + 360) % 360;
}

// Quick read at a point for the pin card: wind (HRRR where it runs, else global) and the nearest swell cell.
const PM_DIR16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
function pmPointWx(met, hr, ms, lat, lon) {
  const out = {};
  const ih = pmFrame(hr, ms), im = pmFrame(met, ms);
  const uv = (ih >= 0 && pmSampleUV(hr, ih, lat, lon)) || (im >= 0 && pmSampleUV(met, im, lat, lon)) || null;
  if (uv) {
    out.windKt = Math.hypot(uv[0], uv[1]) * 1.944;
    out.windFrom = (Math.atan2(-uv[0], -uv[1]) * 180 / Math.PI + 360) % 360;
  }
  const f = pmGridFrame(met, ms);
  if (f) {
    let b = null, bd = Infinity;
    f.forEach(p => {
      if (p.swellFt == null) return;
      const d = Math.hypot(p.lat - lat, (p.lon - lon) * Math.cos(lat * Math.PI / 180));
      if (d < bd) { bd = d; b = p; }
    });
    if (b && bd < 0.6) { out.swellFt = b.swellFt; out.swellS = b.swellS; }
  }
  return out;
}
function pmWxLine(w) {
  if (!w) return '';
  const a = [];
  if (w.windKt != null) a.push(`${Math.round(w.windKt)} kt ${PM_DIR16[Math.round(w.windFrom / 22.5) % 16]}`);
  if (w.swellFt != null) a.push(`swell ${w.swellFt.toFixed(1)} ft${w.swellS ? ' ' + Math.round(w.swellS) + ' s' : ''}`);
  return a.join(', ');
}

// ── sheets: drag or flick the grip down to close (phones) ─────────────────────
const pmReduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const pmPhone = () => typeof matchMedia === 'function' && matchMedia('(max-width: 760px)').matches;
// grip: where the finger goes down; s: what moves. Closes past 30% of s or on a quick flick, else snaps back.
function pmDragClose(grip, s, close, when) {
  let d = null, moved = false;
  const down = e => {
    if (!when() || e.button > 0) return;
    const sc = e.target.closest && e.target.closest('.pm-rlist');
    if (sc && sc.scrollTop > 0) return;   // a scrolled list scrolls instead
    d = { y0: e.clientY, y: e.clientY, t: e.timeStamp, v: 0, id: e.pointerId, on: false };
  };
  const move = e => {
    if (!d || e.pointerId !== d.id) return;
    const dy = e.clientY - d.y0;
    if (!d.on) {
      if (Math.abs(dy) < 6) return;
      if (dy < 0) { d = null; return; }
      d.on = true; moved = true;
      grip.setPointerCapture(e.pointerId);
      s.style.transition = 'none';
    }
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = 0.7 * d.v + 0.3 * ((e.clientY - d.y) / dt);
    d.y = e.clientY; d.t = e.timeStamp;
    s.style.transform = `translateY(${Math.max(0, dy)}px)`;
    e.preventDefault();
  };
  const up = e => {
    if (!d || e.pointerId !== d.id) return;
    const was = d.on, dy = e.clientY - d.y0, v = d.v;
    d = null;
    if (!was) return;
    if (dy > s.offsetHeight * 0.3 || v > 0.6) close(dy);
    else { s.style.transition = pmReduced() ? 'none' : 'transform .18s ease-out'; s.style.transform = ''; }
  };
  const click = e => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } };
  grip.addEventListener('pointerdown', down);
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
  grip.addEventListener('click', click, true);
  return () => {
    grip.removeEventListener('pointerdown', down); grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
    grip.removeEventListener('click', click, true);
  };
}
function pmSlideOut(s, done) {
  if (!s || pmReduced() || !pmPhone()) { done(); return; }
  s.style.transition = 'transform .2s ease-in';
  s.style.transform = 'translateY(100%)';
  setTimeout(done, 200);
}
// Layers: a bottom sheet on phones, a side sheet on desktop. Esc and Back close it (the page handles both).
function PmSheet({ onClose, children, label }) {
  const el = usePmRef(null);
  const closing = usePmRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    pmSlideOut(el.current, onClose);
  };
  usePmEffect(() => {
    const s = el.current;
    s.addEventListener('pm-close', close);
    // no keyboard popping up on phones: focus the search box only with a mouse
    const first = s.querySelector(pmCoarse ? '.pm-layer' : '.pm-layer, .pm-find input');
    if (first) first.focus({ preventScroll: true });
    // iPhone keyboard: keep the sheet above it (the layout viewport does not shrink)
    const vv = window.visualViewport, ov = s.parentNode;
    const fit = () => {
      if (!vv || !ov) return;
      const kb = window.innerHeight - vv.height > 120;   // the on-screen keyboard is up
      // pin the sheet to what is actually visible above the keyboard
      Object.assign(ov.style, kb ? { position: 'fixed', top: Math.round(vv.offsetTop) + 'px', height: Math.round(vv.height) + 'px', bottom: 'auto', left: '0', right: '0', zIndex: '5000' }
        : { position: '', top: '', height: '', bottom: '', left: '', right: '', zIndex: '' });
      s.classList.toggle('pm-kb', kb);
    };
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
    const off = pmDragClose(s, s, close, pmPhone);
    return () => { s.removeEventListener('pm-close', close); off(); if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); } };
  }, []);
  return (
    <div className="pm-sheet-overlay" onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="pm-sheet" ref={el} role="dialog" aria-modal="true" aria-label={label || 'Map layers'}>
        <div className="pm-sheet-handle" aria-hidden="true"/>
        {children}
      </div>
    </div>
  );
}

// ── remembered across tabs and reloads in this browser tab: view, layers, the open card ──
const PM_MEM = 'pm-map-v1';
const _pmMem = (() => { try { return JSON.parse(sessionStorage.getItem(PM_MEM)) || {}; } catch (e) { return {}; } })();
function pmRemember(patch) {
  Object.assign(_pmMem, patch);
  try { sessionStorage.setItem(PM_MEM, JSON.stringify(_pmMem)); } catch (e) {}
}
const pmCoarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const PM_NAV = e => e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1;

// ── the page ─────────────────────────────────────────────────────────────────
// Taps: a course or a paddle spot opens its card; a long press (right-click on desktop)
// drops a pin with a card. The card's Forecast opens the spot view. Tapping empty map
// only closes the top card or panel. Every card, panel and sheet gets a history entry,
// so Back and Esc close the top one.
function PaddleMap({ raceHref, raceGo, exit }) {
  const box = usePmRef(null);
  const wrap = usePmRef(null);
  const mapRef = usePmRef(null);
  const raceLayer = usePmRef(null);
  const wxLayer = usePmRef(null);
  const ptLayer = usePmRef(null);
  const velRef = usePmRef(null);
  const panel = usePmRef(null);
  const viewBefore = usePmRef(null);   // the view before the forecast panel opened
  const autoMove = usePmRef(false);    // true while the page itself moves the map
  const pmAuto = fn => { autoMove.current = true; try { fn(); } finally { setTimeout(() => { autoMove.current = false; }, 400); } };
  const panelHead = usePmRef(null);
  const [races, setRaces] = usePmState(null);
  const [courses, setCourses] = usePmState({});
  const [met, setMet] = usePmState(null);
  const [hr, setHr] = usePmState(null);   // HRRR coastal wind (hrrr_wind.json)
  const [spots, setSpots] = usePmState(null);
  const [failed, setFailed] = usePmState(false);
  const [ready, setReady] = usePmState(false);
  const [layers, setLayers] = usePmState(() => Object.assign({ courses: true, wind: true, swell: false, tide: false, temp: false }   /* wind is on when the map opens */, _pmMem.layers));
  const hour0 = usePmMemo(() => Math.floor(Date.now() / 3600e3) * 3600e3, []);
  const [ms, setMs] = usePmState(hour0);
  const step = Math.max(0, Math.round((ms - hour0) / 3600e3));
  const setStep = v => setMs(m => hour0 + 3600e3 * (typeof v === 'function' ? v(Math.max(0, Math.round((m - hour0) / 3600e3))) : v));
  const [sheet, setSheet] = usePmState(false);
  const [list, setList] = usePmState(false);      // the race list: jump to any race on the map
  const [q, setQ] = usePmState('');
  const listBtn = usePmRef(null);
  const pend = usePmRef(null);
  const layersBtn = usePmRef(null);
  const [sel, setSel] = usePmState(null);      // a picked course (one per race series)
  const [mark, setMark] = usePmState(null);    // a picked paddle spot or dropped pin: { lat, lon, name?, spot? }
  // the spot view's point, in a panel
  const [pt, setPt] = usePmState(null);
  const [ptAt, setPtAt] = usePmState(null);        // the spot view's selected hour
  const [startMs, setStartMs] = usePmState(null);  // "Race morning" jump
  const [hint, setHint] = usePmState(() => { try { return !localStorage.getItem('pm-hint'); } catch (e) { return false; } });
  const SV = usePmSpotView(!!pt);
  const ptHours = usePmPointHours(pt);
  const pv = { wind: pt && ptAt && ptAt.windKt != null ? { kt: ptAt.windKt, from: ptAt.windFrom, g: ptAt.windGustKt } : null };
  const today = pmToday();
  const items = usePmMemo(() => races ? pmItems(races, today) : [], [races, today]);

  // ── open/close: one stack, one history entry per open layer ──
  // Coming back (e.g. Back from a race page) to an entry that had a card open: reopen the card.
  const back0 = usePmMemo(() => (window.history.state && window.history.state.pm) || 0, []);
  const path0 = usePmMemo(() => window.location.pathname, []);
  const stack = usePmRef(back0 ? ['sel'].concat(Array(back0 - 1).fill('')) : []);
  const shut = {
    sel: () => { setSel(null); setMark(null); },
    pt: () => { setPt(null); setPtAt(null); setStartMs(null); },
    sheet: () => { setSheet(false); if (layersBtn.current) layersBtn.current.focus({ preventScroll: true }); },
    list: () => { setList(false); setQ(''); },
  };
  const popTo = n => { const s = stack.current; while (s.length > n) { const k = s.pop(); if (shut[k]) shut[k](); } };
  const open = k => {
    const s = stack.current;
    if (s.includes(k)) return;
    s.push(k);
    try { window.history.pushState({ pm: s.length }, '', window.location.href); } catch (e) {}
  };
  const close = k => {
    const s = stack.current, i = s.indexOf(k);
    if (i < 0) return;
    if (window.history.state && window.history.state.pm === s.length) window.history.go(i - s.length);   // popstate closes it
    else popTo(i);
  };
  const closeTop = () => { const s = stack.current; if (s.length) close(s[s.length - 1]); };
  usePmEffect(() => {
    const onPop = () => {
      if (window.location.pathname === path0) popTo((window.history.state && window.history.state.pm) || 0);
      else return;
      if (pend.current) { const it = pend.current; pend.current = null; act.current.pickCourse(it); }   // a race picked from the list
    };
    const onKey = e => {
      if (e.key !== 'Escape' || !stack.current.length || document.querySelector('.sv-full')) return;
      e.preventDefault(); closeTop();
    };
    window.addEventListener('popstate', onPop);
    document.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('popstate', onPop); document.removeEventListener('keydown', onKey); };
  }, []);

  // picks
  const fcTarget = (s, mk) => {
    if (s) {
      const geo = s.course && courses[s.course];
      const at = geo ? pmWaypoints(geo)[0] : s.loc && s.loc.lat != null ? [s.loc.lat, s.loc.lon] : null;   // the course start
      return at ? { lat: at[0], lon: at[1], name: s.race.name } : null;
    }
    if (mk) return { lat: mk.lat, lon: mk.lon, name: mk.name, spot: mk.spot || ((spots && spots.spots) || []).find(x => mk.name && x.name === mk.name) };
    return null;
  };
  const pickCourse = it => {
    setMark(null); setSel(it); open('sel');
    if (stack.current.includes('pt')) { const t = fcTarget(it, null); if (t) setPt(t); }
  };
  const pickMark = mk => {
    setSel(null); setMark(mk); open('sel');
    if (stack.current.includes('pt')) setPt(fcTarget(null, mk));
  };
  // from the race list: close the list, then pick the race (the map flies to it)
  const jumpTo = it => {
    pend.current = it;
    close('list');
    setTimeout(() => { if (pend.current) { const x = pend.current; pend.current = null; pickCourse(x); } }, 350);
  };
  const openForecast = () => { const t = fcTarget(sel, mark); if (t) { setPt(t); open('pt'); } };
  const act = usePmRef({});
  act.current = { closeTop, pickCourse, pickMark, hideHint: () => setHint(false) };

  // remember
  usePmEffect(() => { pmRemember({ layers }); }, [layers]);
  usePmEffect(() => { pmRemember({ sel: sel ? sel.series : null, mark: mark ? { lat: mark.lat, lon: mark.lon, name: mark.name } : null }); }, [sel, mark]);
  const restored = usePmRef(false);
  usePmEffect(() => {
    if (restored.current || !back0 || !items.length) return;
    restored.current = true;
    const it = _pmMem.sel && items.find(x => x.series === _pmMem.sel);
    if (it) setSel(it);
    else if (_pmMem.mark) setMark(_pmMem.mark);
    else popTo(0);
  }, [items]);

  // data
  usePmEffect(() => {
    let alive = true;
    pmJson('paddle_races.json').then(d => alive && setRaces(d.races || []), () => alive && setFailed(true));
    pmJson('paddle_spots.json').then(d => alive && setSpots(d), () => alive && setSpots({ error: true }));   // tides, current, spot pins
    return () => { alive = false; };
  }, []);
  // every course line in one small file, fetched at once (not after the race list)
  const [bundle, setBundle] = usePmState(null);      // null loading, false failed
  usePmEffect(() => {
    let alive = true;
    pmJson('paddle_course_lines.json').then(d => alive && (setBundle(true), setCourses(d.courses || {})), () => alive && setBundle(false));
    return () => { alive = false; };
  }, []);
  usePmEffect(() => {
    if (bundle !== false) return undefined;            // fallback: one file per course
    const need = [...new Set(items.map(it => it.course).filter(Boolean))];
    if (!need.length) return undefined;
    let alive = true;
    Promise.all(need.map(id => pmJson('paddle_courses/' + id + '.geojson').then(g => [id, g], () => [id, null])))
      .then(list => { if (alive) setCourses(Object.fromEntries(list.filter(x => x[1]))); });
    return () => { alive = false; };
  }, [items, bundle]);
  usePmEffect(() => {
    if ((layers.wind || layers.swell || mark) && !met) pmJson('met_grid.json').then(setMet, () => setMet({ error: true }));
    if ((layers.wind || mark) && !hr) pmJson('hrrr_wind.json').then(setHr, () => setHr({ error: true }));
  }, [layers.wind, layers.swell, !!mark]);

  // map
  usePmEffect(() => {
    let alive = true;
    pmLeaflet().then(L => {
      if (!alive || !box.current || mapRef.current) return;
      const v = _pmMem.view;
      const m = L.map(box.current, { zoomControl: false, attributionControl: true, worldCopyJump: true })
        .setView(v ? [v[0], v[1]] : [PM_START.lat, PM_START.lon], v ? v[2] : PM_START.zoom);
      if (!pmCoarse) L.control.zoom({ position: 'topright' }).addTo(m);   // phones pinch, like any maps app
      // tiles: fetch during a pan/zoom too (phones default to waiting till it stops), keep a ring
      // around the view, and CORS so the service worker can keep them for the next visit
      const tileOpts = { updateWhenIdle: false, updateWhenZooming: false, keepBuffer: 4, crossOrigin: true };
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}', {
        ...tileOpts, maxZoom: 13, attribution: 'Tiles © Esri — GEBCO, NOAA, DeLorme, HERE, Garmin',
      }).addTo(m);
      // Close in, the base map runs out of detail: switch to satellite so the coastline, piers and jetties stay sharp.
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        ...tileOpts, minZoom: 14, maxZoom: 18, maxNativeZoom: 17, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
      }).addTo(m);
      m.createPane('pmDepth').style.zIndex = 250;     // above the base maps, under everything drawn
      m.createPane('pmWx').style.zIndex = 420;
      m.createPane('pmRace').style.zIndex = 440;
      m.createPane('pmPt').style.zIndex = 460;
      wxLayer.current = L.layerGroup().addTo(m);
      raceLayer.current = L.layerGroup().addTo(m);
      ptLayer.current = L.layerGroup().addTo(m);
      // empty map: close the top card or panel, nothing more (a pan never counts as a tap)
      // long press / right-click: drop a pin (and ignore the click some browsers send after a long press)
      let held = 0;
      m.on('click', () => { if (Date.now() - held > 800) act.current.closeTop(); });
      m.on('contextmenu', e => { held = Date.now(); act.current.pickMark({ lat: e.latlng.lat, lon: e.latlng.lng }); });
      m.on('movestart', () => {
        act.current.hideHint();
        if (!autoMove.current && viewBefore.current) viewBefore.current.moved = true;   // you moved it
      });
      m.on('moveend', () => { const c = m.getCenter(); pmRemember({ view: [+c.lat.toFixed(4), +c.lng.toFixed(4), m.getZoom()] }); });
      mapRef.current = m;
      setReady(true);
      setTimeout(() => m.invalidateSize(), 200);
    }).catch(() => alive && setFailed(true));
    return () => { alive = false; if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; } };
  }, []);

  // fill the screen below the header, whatever its height (one row on desktop, two on phones)
  usePmEffect(() => {
    const fit = () => {
      const el = wrap.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.height = Math.max(380, window.innerHeight - top) + 'px';
      if (mapRef.current) mapRef.current.invalidateSize();
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [ready, failed]);

  // first visit: one short hint, gone after a few seconds or the first pan
  usePmEffect(() => {
    if (!hint || !ready) return undefined;
    try { localStorage.setItem('pm-hint', '1'); } catch (e) {}
    const t = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(t);
  }, [hint, ready]);

  // races layer
  usePmEffect(() => {
    const L = window.L, g = raceLayer.current;
    if (!ready || !L || !g) return;
    g.clearLayers();
    if (!layers.courses) return;
    items.forEach(it => {
      const geo = it.course && courses[it.course];
      const on = sel && sel.series === it.series;
      const dim = sel && !on ? .25 : 1;
      const tip = layer => (pmHover ? layer.bindTooltip(it.race.name, { sticky: true, direction: 'top', offset: [0, -8], className: 'pm-tip' }) : layer);
      const pick = e => { if (e) L.DomEvent.stopPropagation(e); act.current.pickCourse(it); };
      const pin = (html, z) => L.divIcon({ className: 'pm-pin-wrap', iconSize: [40, 40], iconAnchor: [20, 20], html: `<span class="pm-hit">${html}</span>` });
      if (geo) {
        const ll = pmWaypoints(geo);
        L.polyline(ll, { pane: 'pmRace', color: '#fff', weight: on ? 11 : 7, opacity: .95 * dim, interactive: false }).addTo(g);
        if (on && pv.wind) {
          // each leg coloured by the wind relative to it: downwind / side / head / light (race-forecast rule)
          for (let i = 0; i < ll.length - 1; i++) {
            const rel = pmLegRel(pv.wind, pmBearing(ll[i], ll[i + 1]));
            L.polyline([ll[i], ll[i + 1]], { pane: 'pmRace', color: PM_REL_COLOR[rel], weight: 7, opacity: 1, interactive: false }).addTo(g);
          }
        } else {
          L.polyline(ll, { pane: 'pmRace', color: it.color, weight: on ? 7 : 4, opacity: dim, interactive: false }).addTo(g);
        }
        tip(L.polyline(ll, { pane: 'pmRace', opacity: 0, weight: pmCoarse ? 30 : 22 })).on('click', pick).addTo(g);   // easy tap target
        if (on) {
          // the picked course: Start / Finish flags (one flag when they share a spot, e.g. Hanohano's laps)
          const a = ll[0], b = ll[ll.length - 1];
          const same = Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 93) < 0.3;
          const flag = (p, t) => L.marker(p, { pane: 'pmPt', keyboard: false, interactive: false,
            icon: L.divIcon({ className: 'pm-pin-wrap', iconSize: [0, 0], iconAnchor: [0, 0],
              html: `<span class="pm-flag" style="--c:${it.color}">${t}</span>` }) }).addTo(g);
          flag(a, same ? 'Start · Finish' : 'Start');
          if (!same) flag(b, 'Finish');
        } else {
          tip(L.marker(ll[0], { pane: 'pmRace', keyboard: false, opacity: dim,
            icon: pin(`<span class="pm-pin" style="background:${it.color}">S</span>`) })).on('click', pick).addTo(g);
        }
      } else if (it.loc && it.loc.lat != null) {
        tip(L.marker([it.loc.lat, it.loc.lon], { pane: 'pmRace', keyboard: false, opacity: dim,
          icon: pin(`<span class="pm-pin pm-pin-dot${on ? ' on' : ''}" style="background:${it.color}"></span>`) }))
          .on('click', pick).addTo(g);
      }
    });
  }, [ready, layers.courses, items, courses, sel, pv.wind && pv.wind.kt, pv.wind && pv.wind.from, pv.wind && pv.wind.g]);

  // paddle-spot pins and the picked / forecast point
  usePmEffect(() => {
    const L = window.L, g = ptLayer.current;
    if (!ready || !L || !g) return;
    g.clearLayers();
    ((spots && spots.spots) || []).forEach(s => {
      L.marker([s.lat, s.lon], { pane: 'pmRace', keyboard: false, title: s.name,
        icon: L.divIcon({ className: 'pm-pin-wrap', iconSize: [40, 40], iconAnchor: [20, 20],
          html: `<span class="pm-hit"><span class="pm-spot${mark && mark.name === s.name ? ' on' : ''}"></span></span>` }) })
        .on('click', e => { L.DomEvent.stopPropagation(e); act.current.pickMark({ lat: s.lat, lon: s.lon, name: s.name, spot: s }); })
        .addTo(g);
    });
    const p = mark && !mark.name ? mark : pt && !sel && !(mark && mark.name) ? pt : null;
    if (p) {
      L.marker([p.lat, p.lon], { pane: 'pmPt', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'pm-pin-wrap', iconSize: [22, 22], iconAnchor: [11, 11], html: '<span class="pm-pt"></span>' }) }).addTo(g);
    }
  }, [ready, spots, pt, mark, sel]);

  // keep what you picked in view: the course when it is picked, the point when the panel opens
  usePmEffect(() => {
    const m = mapRef.current, L = window.L;
    if (!m || !L || !sel) return;
    const geo = sel.course && courses[sel.course];
    if (!geo) {
      if (sel.loc && sel.loc.lat != null) pmAuto(() => m.flyTo([sel.loc.lat, sel.loc.lon], Math.max(m.getZoom(), 12), { duration: pmReduced() ? 0 : 0.6 }));
      return;
    }
    const b = L.latLngBounds(pmWaypoints(geo));
    if (!m.getBounds().contains(b)) pmAuto(() => m.flyToBounds(b, { paddingTopLeft: [30, 60], paddingBottomRight: [30, 190], maxZoom: 13, duration: pmReduced() ? 0 : 0.6 }));
  }, [sel && sel.series, ready]);
  // Closing the panel puts the map back where it was, unless you moved it meanwhile.
  usePmEffect(() => {
    const m = mapRef.current;
    if (!m) return undefined;
    const t = setTimeout(() => {
      if (!pt) {
        const v = viewBefore.current;
        viewBefore.current = null;
        pmAuto(() => { m.invalidateSize(); if (v && !v.moved) m.setView(v.c, v.z, { animate: false }); });
        return;
      }
      if (!viewBefore.current) viewBefore.current = { c: m.getCenter(), z: m.getZoom(), moved: false };
      const geo = sel && sel.course && courses[sel.course];
      pmAuto(() => {
        m.invalidateSize();
        if (geo) m.fitBounds(pmWaypoints(geo), { padding: [24, 24], maxZoom: 13, animate: false });   // whole course, legs readable
        else if (!m.getBounds().pad(-0.15).contains([pt.lat, pt.lon])) m.panTo([pt.lat, pt.lon], { animate: false });
      });
    }, 60);
    return () => clearTimeout(t);
  }, [!!pt, pt && pt.lat]);

  // the forecast panel: drag its top bar down to close it (phones)
  usePmEffect(() => {
    if (!pt || !panelHead.current || !panel.current) return undefined;
    return pmDragClose(panelHead.current, panel.current, () => pmSlideOut(panel.current, () => close('pt')), () => window.innerWidth < 900);
  }, [!!pt]);

  // water depth (NOAA NCEI elevation, coloured in bands): channels versus shallows
  const depthLayer = usePmRef(null);
  usePmEffect(() => {
    const L = window.L, m = mapRef.current, K = window.PaddleRacesKit;
    if (!ready || !L || !m || !K || !K.prDepthLayer) return;
    if (layers.depth && !depthLayer.current) depthLayer.current = K.prDepthLayer(L, { pane: 'pmDepth' }).addTo(m);
    if (!layers.depth && depthLayer.current) { m.removeLayer(depthLayer.current); depthLayer.current = null; }
  }, [ready, layers.depth]);

  // weather layers
  usePmEffect(() => {
    const L = window.L, g = wxLayer.current;
    if (!ready || !L || !g) return;
    g.clearLayers();
    const icon = (html, w, h, ax, ay) => L.divIcon({ className: 'pm-wx-wrap', iconSize: [w, h], iconAnchor: [ax, ay], html });
    const add = (ll, ic) => L.marker(ll, { pane: 'pmWx', interactive: false, keyboard: false, icon: ic }).addTo(g);
    const frame = layers.swell ? pmGridFrame(met, ms) : null;
    if (frame) frame.forEach(p => {
      if (layers.swell && p.swellFt != null) {
        add([p.lat, p.lon], icon(`<span class="pm-swell">${pmArrow((p.swellFrom + 180) % 360, '#2F6FD0', 18)}<b>${p.swellFt.toFixed(p.swellFt < 10 ? 1 : 0)}′${p.swellS ? ' ' + Math.round(p.swellS) + 's' : ''}</b></span>`, 64, 20, 9, 10));
      }
    });
    if (layers.tide && spots && spots.tides) {
      Object.entries(spots.tides).forEach(([id, st]) => {
        const pos = PM_TIDE_POS[id];
        const ft = pmTideAt(st, ms), nx = pmTideAt(st, ms + 3600e3);
        if (!pos || ft == null) return;
        const tr = nx == null ? '' : nx > ft + 0.02 ? '▲' : nx < ft - 0.02 ? '▼' : '–';
        add(pos, icon(`<span class="pm-tide"><i>Tide</i><b>${ft.toFixed(1)} ft ${tr}</b></span>`, 76, 34, -6, 17));
      });
      const c = pmCurrentAt(spots, ms);
      if (c) {
        add(PM_CURRENT_POS, icon(`<span class="pm-tide pm-current">${c.kt >= 0.2 && c.towardDeg != null ? pmArrow(c.towardDeg, '#127E8C', 18) : ''}<b>${c.kt >= 0.2 ? c.kt.toFixed(1) + ' kt ' + (c.type || '') : 'Slack'}</b></span>`, 96, 26, 104, 13));
      }
    }
    if (layers.temp && spots && spots.waterTemp && spots.waterTemp.f != null) {
      add(PM_TEMP_POS, icon(`<span class="pm-temp"><b>${spots.waterTemp.f}°F</b></span>`, 52, 24, 60, 12));
    }
  }, [ready, layers, met, spots, ms]);

  // live wind particles; off (or tab hidden, or the map mostly covered on a phone) removes the
  // layer, which stops its animation loop
  // phones: the forecast panel covers most of the map, so the particles pause while it is open
  const phoneW = typeof window !== 'undefined' && window.innerWidth < 900;
  const covered = !!pt && phoneW;
  const wf = layers.wind && !covered ? pmWindField(met, hr, ms) : null;
  const windI = wf ? wf.key : '';
  const [hidden, setHidden] = usePmState(typeof document !== 'undefined' && document.hidden);
  usePmEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  usePmEffect(() => {
    const m = mapRef.current;
    const drop = () => { if (velRef.current) { m && m.removeLayer(velRef.current); velRef.current = null; } };
    if (!ready || !m || !wf || hidden) { drop(); return undefined; }
    let alive = true;
    pmVelocity().then(L => {
      if (!alive || !mapRef.current) return;
      const data = wf.data;
      if (velRef.current) { velRef.current.setData(data); return; }
      velRef.current = L.velocityLayer({
        data, paneName: 'pmWx', displayValues: false, minVelocity: 0, maxVelocity: 30 / 1.944,
        velocityScale: 0.015, particleAge: 80, lineWidth: 1.6, particleMultiplier: 0.0016, frameRate: 24,
        colorScale: PM_WIND_COLORS, opacity: 0.9,
      }).addTo(mapRef.current);
    }, () => {});
    return () => { alive = false; };
  }, [ready, windI, hidden]);
  usePmEffect(() => () => { if (velRef.current && mapRef.current) mapRef.current.removeLayer(velRef.current); velRef.current = null; }, []);

  const anyTime = layers.wind || layers.swell || layers.tide;
  const hrH = hr && hr.wind ? Math.round((Date.parse(hr.start) - hour0) / 3600e3) + hr.wind.speed.length : 0;
  const metNote = [layers.wind && !covered && met && hr && !wf ? `Wind: next ${Math.max(hrH, met.wind ? Math.round((Date.parse(met.start) - hour0) / 3600e3) + met.wind.speed.length : 0)} h` : '',
    layers.swell && met && met.wind && !pmGridFrame(met, ms) ? `Swell: next ${Math.round((Date.parse(met.start) - hour0) / 3600e3) + met.wind.speed.length} h` : ''].filter(Boolean).join(', ');
  const on = Object.entries(layers).filter(([, v]) => v).map(([k]) => ({ courses: 'Courses', depth: 'Depth', wind: 'Wind', swell: 'Swell', tide: 'Tide', temp: 'Temp' })[k]).filter(Boolean);
  // race morning (8 am local) of the picked upcoming race, anywhere in the 10-day point forecast
  let raceMorning = null;
  if (sel && sel.race.date && sel.race.date >= today) {
    for (let n = 0; n < 240 && raceMorning == null; n++) {
      const t = hour0 + n * 3600e3;
      if (pmTime(t, { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/(\d+)\/(\d+)\/(\d+)/, '$3-$1-$2') === sel.race.date
          && pmTime(t, { hour: 'numeric', hourCycle: 'h23' }) === '8') raceMorning = t;
    }
  }
  const toggle = k => {
    setLayers(l => Object.assign({}, l, { [k]: !l[k] }));
    if (k === 'courses' && layers.courses && sel) close('sel');
  };
  const markWx = mark && met && !met.error ? pmWxLine(pmPointWx(met, hr && !hr.error ? hr : null, ms, mark.lat, mark.lon)) : '';
  const goRace = e => { if (PM_NAV(e)) return; e.preventDefault(); raceGo(sel.race.id); };

  if (failed) return <div className="pm-wrap pm-fail"><p>Map unavailable.</p><button className="pm-btn" onClick={exit}>Back</button></div>;
  return (
    <div className={`pm-wrap${pt ? ' pm-has-pt' : ''}`} ref={wrap}>
      <div className="pm-map" ref={box} role="region" aria-label="Race courses map"/>
      {!ready && <div className="pm-loading">Loading map…</div>}
      <div className="pm-chips" aria-hidden={sheet ? 'true' : undefined}>
        {hint && ready && <span className="pm-chip pm-hint">{pmCoarse ? 'Press and hold for a forecast' : 'Right-click for a forecast'}</span>}
        {metNote && <span className="pm-chip pm-chip-warn">{metNote}</span>}
        {layers.depth && window.PaddleRacesKit && window.PaddleRacesKit.PrDepthLegend && <span className="pm-chip pm-dlegend"><window.PaddleRacesKit.PrDepthLegend/></span>}
        {wf && (
          <span className="pm-chip pm-wlegend">
            <b>Wind · {step === 0 ? 'now ' : ''}{pmTime(ms, step === 0 ? { hour: 'numeric' } : { weekday: 'short', hour: 'numeric' })} · <span className="pm-model">{wf.model}</span></b>
            <span className="pm-wbar" aria-hidden="true">{PM_WIND_COLORS.map(c => <i key={c} style={{ background: c }}/>)}</span>
            <span className="pm-wkt">{PM_WIND_KT.map((k, n) => <i key={k}>{n === PM_WIND_KT.length - 1 ? k + '+' : k}</i>)}<em>kt</em></span>
          </span>
        )}
      </div>

      <div className="pm-bottom">
        {sel && (
          <div className="pm-card pm-card-race" role="group" aria-label={sel.race.name}>
            <span className="pm-card-bar" style={{ background: sel.color }}/>
            {sel.race.logo ? <img className="pm-logo" src={sel.race.logo.src} alt="" width="40" height="40"/> : null}
            <a className="pm-card-main pm-card-link" href={raceHref(sel.race.id)} onClick={goRace}>
              <b className="pm-card-name">{sel.race.name}</b>
              <span className="pm-card-sub">{[pmWhen(sel.race), pmMiles(sel.race)].filter(Boolean).join(', ')}</span>
            </a>
            <button type="button" className="pm-x" aria-label="Close" onClick={() => close('sel')}>×</button>
            {(() => {
              // Sign up: same rule as the race page (web/paddle-races.jsx prSignup)
              const K = window.PaddleRacesKit, su = K && K.prSignup ? K.prSignup(sel.race, K.prToday()) : null;
              if (pt && !su) return null;
              return (
                <div className="pm-card-acts">
                  {!pt && <button type="button" className="pm-btn" onClick={openForecast}>Forecast</button>}
                  {su && <a className={`pm-btn pm-signup${su.state === 'soon' ? ' pm-btn-ghost' : ''}`} href={su.href} target="_blank" rel="noopener">
                    {su.state === 'soon' ? su.text.replace('Registration opens', 'Opens') : su.text}</a>}
                </div>
              );
            })()}
          </div>
        )}
        {mark && !sel && (
          <div className="pm-card" role="group" aria-label={mark.name || 'Dropped pin'}>
            <span className="pm-card-bar" style={{ background: '#123E5C' }}/>
            <div className="pm-card-main">
              <b className="pm-card-name">{mark.name || 'Dropped pin'}</b>
              <span className="pm-card-sub">{markWx || `${mark.lat.toFixed(3)}°, ${mark.lon.toFixed(3)}°`}</span>
            </div>
            {!pt && <button type="button" className="pm-btn" onClick={openForecast}>Forecast</button>}
            <button type="button" className="pm-x" aria-label="Close" onClick={() => close('sel')}>×</button>
          </div>
        )}
        {anyTime && (
          <div className="pm-scrub">
            <button type="button" className="pm-step" aria-label="Hour back" onClick={() => setStep(s => Math.max(0, s - 1))}>‹</button>
            <input type="range" min="0" max={PM_HOURS - 1} value={step} aria-label="Time"
                   onChange={e => setStep(Number(e.target.value))}/>
            <button type="button" className="pm-step" aria-label="Hour forward" onClick={() => setStep(s => Math.min(PM_HOURS - 1, s + 1))}>›</button>
            <span className="pm-when">{step === 0 ? 'Now' : pmTime(ms, { weekday: 'short', hour: 'numeric' })}{wf && <i>{wf.model === 'HRRR' ? 'HRRR 3 km' : 'Global'}</i>}</span>
          </div>
        )}
        <div className="pm-dock">
          <button type="button" className="pm-dock-main pm-dock-races" aria-haspopup="dialog" aria-expanded={list} onClick={() => { setList(true); open('list'); }} ref={listBtn}>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 18s-5.5-5.2-5.5-9.3a5.5 5.5 0 0 1 11 0C15.5 12.8 10 18 10 18Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/><circle cx="10" cy="8.6" r="2" fill="currentColor"/></svg>
            <span className="pm-dock-text"><b>Races</b><i>{items.length ? items.length + ' on the map' : 'Loading'}</i></span>
          </button>
          <button type="button" className="pm-dock-main" aria-haspopup="dialog" aria-expanded={sheet} onClick={() => { setSheet(true); open('sheet'); }} ref={layersBtn}>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5 2.5 6.5 10 10.5l7.5-4L10 2.5Z M2.5 10 10 14l7.5-4 M2.5 13.5 10 17.5l7.5-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/></svg>
            <span className="pm-dock-text"><b>Layers</b><i>{on.length ? on.join(', ') : 'None'}</i></span>
          </button>
        </div>
      </div>

      {pt && (
        <section className="pp-panel" ref={panel} aria-label={`${pt.name || 'Dropped pin'} forecast`}>
          <div className="pp-head" ref={panelHead}>
            <span className="pp-grip" aria-hidden="true"/>
            <b className="pp-name">{pt.name || 'Dropped pin'}</b>
            <button type="button" className="pp-x" aria-label="Close forecast" onClick={() => close('pt')}>×</button>
          </div>
          {sel && (raceMorning != null || pv.wind) && (
            <div className="pp-tools">
              {raceMorning != null && <button type="button" className="pm-btn pm-btn-ghost" onClick={() => setStartMs(raceMorning)}>Race morning</button>}
              {pv.wind && <span className="pp-key"><i style={{ background: PM_REL_COLOR.tail }}/>Down<i style={{ background: PM_REL_COLOR.cross }}/>Side<i style={{ background: PM_REL_COLOR.head }}/>Head<i style={{ background: PM_REL_COLOR.light }}/>Light</span>}
            </div>
          )}
          {SV ? (() => {
            const td = pmTideFor(pt, spots);
            return <SV key={pt.lat.toFixed(4) + ',' + pt.lon.toFixed(4)}
                       name={pt.name || `${pt.lat.toFixed(3)}°, ${pt.lon.toFixed(3)}°`} lat={pt.lat} lon={pt.lon}
                       seaward={pt.spot ? pt.spot.shoreNormal : undefined} hours={ptHours || []}
                       tides={td ? td.tides : undefined} tideName={td ? td.name : undefined} sun={spots && spots.sun}
                       line={pt.spot ? (t => { const h = (pt.spot.hours || []).find(x => Math.abs(Date.parse(x.t) - t) < 1800e3); return h ? h.reason : ''; }) : undefined}
                       onAt={setPtAt} startMs={startMs} glance={phoneW}/>;
          })() : <p className="pp-load">Loading…</p>}
        </section>
      )}

      {list && <PmSheet label="Races" onClose={() => close('list')}>
        <div className="pm-sheet-top">
          <div className="pm-sheet-h">Races</div>
          <button type="button" className="pm-sheet-x" aria-label="Close" onClick={e => e.currentTarget.dispatchEvent(new CustomEvent('pm-close', { bubbles: true }))}>×</button>
        </div>
        <label className="pm-find"><span className="pr-sr">Find a race</span>
          <input type="search" name="pm-race-q" value={q} placeholder="Find a race or beach" onChange={e => setQ(e.target.value)}
                 autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
                 onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const b = e.currentTarget.closest('.pm-sheet').querySelector('.pm-rlist-b'); if (b) b.click(); else e.currentTarget.blur(); } }}/></label>
        <ul className="pm-rlist">
          {(() => {
            const t = q.trim().toLowerCase();
            // typing: races whose name matches come before ones that only match on the beach ("catalina" → Catalina Classic, not Rock 2 Rock)
            const nm = it => !t ? 0 : it.race.name.toLowerCase().startsWith(t) ? 0 : it.race.name.toLowerCase().includes(t) ? 1 : 2;
            const key = it => nm(it) + (pmIsUpcoming(it.race, today) ? '0' : '1') + (it.race.date || it.race.dateEst || '9999');
            const rows = items.filter(it => it.loc || it.course)
              .filter(it => !t || (it.race.name + ' ' + ((it.race.location && it.race.location.name) || '')).toLowerCase().includes(t))
              .sort((a, b) => key(a).localeCompare(key(b)));
            let last = null;
            return rows.length ? rows.flatMap(it => {
              const up = pmIsUpcoming(it.race, today), out = [];
              if (!t && up !== last) { out.push(<li key={'h' + up} className="pm-rlist-h">{up ? 'Coming up' : 'Earlier this year and before'}</li>); last = up; }
              out.push(<li key={it.series}><button type="button" className={`pm-rlist-b${sel && sel.series === it.series ? ' on' : ''}`} onClick={() => jumpTo(it)}>
                <i className="pm-rlist-dot" style={{ background: it.color }}/>
                <span><b>{it.race.name}</b><small>{[(it.race.location && it.race.location.name) || '', pmWhen(it.race).replace(' (est.)', ''), pmMiles(it.race)].filter(Boolean).join(', ')}</small></span>
              </button></li>);
              return out;
            }) : <li className="pm-rlist-none">No race matches “{q}”.</li>;
          })()}
        </ul>
      </PmSheet>}

      {sheet && <PmSheet onClose={() => close('sheet')}>
        <div className="pm-sheet-top">
          <div className="pm-sheet-h">Layers</div>
          <button type="button" className="pm-sheet-x" aria-label="Close" onClick={e => e.currentTarget.dispatchEvent(new CustomEvent('pm-close', { bubbles: true }))}>×</button>
        </div>
        <div className="pm-layers">
          {[['courses', 'Courses'], ['depth', 'Depth'], ['wind', 'Wind'], ['swell', 'Swell'], ['tide', 'Tide'], ['temp', 'Water temp']].map(([k, l]) => (
            <button key={k} className={`pm-layer${layers[k] ? ' on' : ''}`} aria-pressed={layers[k]} onClick={() => toggle(k)}>{l}</button>
          ))}
        </div>
        <p className="pm-credit">Wind, swell: Open-Meteo · Tide, current: NOAA · Depth: NOAA NCEI, approximate · Temp: CDIP</p>
      </PmSheet>}
    </div>
  );
}

window.PaddleMap = PaddleMap;
PaddleMap.helpers = { pmFrame, pmSampleUV, pmWindField, pmPointWx, pmWxLine };   // for tests/paddle-map.test.mjs
