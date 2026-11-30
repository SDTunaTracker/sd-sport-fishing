// Spot conditions view: map with swell / wind / current arrows, a model
// picker, a 10-day wind bar, an hourly table and a wind chart against the
// nearest real station. Portable: its own helpers, fetchers and sv- CSS, no
// imports from surf.jsx or paddle.jsx. Not loaded with the page: index.html
// carries it as <script type="text/javascript-deferred" id="tt-spotview-js">,
// so load it on demand (needs window.React; Leaflet it loads itself):
//   const s = document.createElement('script');
//   s.src = document.getElementById('tt-spotview-js').getAttribute('src');
//   s.onload = () => { /* window.SpotView is ready */ }; document.head.appendChild(s);
// then mount as
//   <window.SpotView name lat lon seaward hours tides sun line [onAt] [startMs]/>
// hours: the page's own forecast rows [{t, windKt, windFrom, windGustKt, hsM, tpS, dpDeg}]
//   (any step; waves come only from here). seaward: the direction the shore faces, deg.
// Live data, fetched in the browser (all free, public, CORS-enabled):
//   wind models   Open-Meteo (ECMWF IFS 0.25, GFS, HRRR, ICON), CC BY 4.0
//   observed wind NWS api.weather.gov station observations, NOAA CO-OPS La Jolla pier
//   current       NOAA CO-OPS current predictions (San Diego Bay stations only)
const { useState: useSvState, useEffect: useSvEffect, useMemo: useSvMemo, useRef: useSvRef } = React;

const SV_TZ = 'America/Los_Angeles';
const SV_FT = 3.281;
const SV_H = 3600e3;
const SV_MODELS = [
  { id: 'ecmwf', label: 'ECMWF', om: 'ecmwf_ifs025', color: '#2F6FD6' },
  { id: 'gfs', label: 'GFS', om: 'gfs_seamless', color: '#D9544D' },
  { id: 'hrrr', label: 'HRRR', om: 'ncep_hrrr_conus', color: '#8A5CC7' },
  { id: 'icon', label: 'ICON', om: 'icon_seamless', color: '#1A9A86' },
];
// Wind observation stations along the San Diego coast (NWS ASOS + NOAA La Jolla pier).
const SV_OBS = [
  { id: '9410230', src: 'coops', name: 'La Jolla pier', lat: 32.8669, lon: -117.2571 },
  { id: 'KOKB', src: 'nws', name: 'Oceanside airport', lat: 33.2195, lon: -117.3496 },
  { id: 'KCRQ', src: 'nws', name: 'Carlsbad airport', lat: 33.1283, lon: -117.28 },
  { id: 'KSAN', src: 'nws', name: 'San Diego airport', lat: 32.7336, lon: -117.1831 },
  { id: 'KNZY', src: 'nws', name: 'North Island', lat: 32.6992, lon: -117.2153 },
  { id: 'KNRS', src: 'nws', name: 'Imperial Beach', lat: 32.5667, lon: -117.1167 },
];
// NOAA current prediction stations: all of San Diego Bay's (CO-OPS PCT00xx) and Queens Gate, Long Beach.
const SV_CUR = [
  { id: 'PCT0026', name: 'Point Loma Light', lat: 32.66583, lon: -117.22617 },
  { id: 'PCT0031', name: 'San Diego Bay entrance', lat: 32.6817, lon: -117.23 },
  { id: 'PCT0036', name: 'Ballast Point', lat: 32.6845, lon: -117.23217 },
  { id: 'PCT0046', name: 'Ballast Point north', lat: 32.69583, lon: -117.2325 },
  { id: 'PCT0051', name: 'La Playa', lat: 32.7, lon: -117.23333 },
  { id: 'PCT0056', name: 'North Island', lat: 32.713, lon: -117.21283 },
  { id: 'PCT0061', name: 'Harbor Island', lat: 32.71917, lon: -117.19167 },
  { id: 'PCT0081', name: 'G St. Pier', lat: 32.70833, lon: -117.1775 },
  { id: 'PCT0091', name: 'Coronado', lat: 32.698, lon: -117.16383 },
  { id: 'PCT0101', name: '28th St. Pier', lat: 32.68283, lon: -117.14283 },
  { id: 'PCT0106', name: 'National City', lat: 32.65, lon: -117.11667 },
  { id: 'PCT0066', name: 'San Diego, west of', lat: 32.71667, lon: -117.18333 },
  { id: 'PCT0071', name: 'Airport', lat: 32.722, lon: -117.17783 },
  { id: 'PCT0076', name: 'B St. Pier', lat: 32.717, lon: -117.17633 },
  { id: 'PCT0096', name: '28th St. Pier SW', lat: 32.67467, lon: -117.1495 },
  { id: 'PCT0116', name: 'Sweetwater Channel', lat: 32.645, lon: -117.12283 },
  { id: 'lb0101', name: 'Queens Gate (Long Beach)', lat: 33.717, lon: -118.1879 },   // continuous series, not max/slack; same easing works
];
const SV_CUR_KM = 2;

// ── small helpers ──────────────────────────────────────────────────────
const _svFmt = new Map();
function svFmt(ms, opts, loc) {
  const k = (loc || '') + JSON.stringify(opts);
  let f = _svFmt.get(k);
  if (!f) { f = new Intl.DateTimeFormat(loc || 'en-US', Object.assign({ timeZone: SV_TZ }, opts)); _svFmt.set(k, f); }
  return f.format(new Date(ms));
}
function svDay(ms) { return svFmt(ms, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA'); }
function svHour(ms) { return Number(svFmt(ms, { hour: 'numeric', hourCycle: 'h23' })) % 24; }
function svClock(ms) { return svFmt(ms, { hour: 'numeric' }).replace(' ', '').replace('AM', 'a').replace('PM', 'p'); }
const SV_DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
function svDir(d) { return d == null ? '' : SV_DIRS[Math.round((((d % 360) + 360) % 360) / 22.5) % 16]; }
function svKm(a, b) {
  const dy = (a.lat - b.lat) * 111.2, dx = (a.lon - b.lon) * 111.2 * Math.cos(a.lat * Math.PI / 180);
  return Math.hypot(dx, dy);
}
function svNearest(list, at) {
  let best = null, bd = Infinity;
  list.forEach(s => { const d = svKm(at, s); if (d < bd) { bd = d; best = s; } });
  return best ? Object.assign({ km: bd }, best) : null;
}
// Calm green → strong red, for the week bar, table cells and the wind arrow.
const SV_WSTOPS = [[0, [62, 166, 98]], [6, [126, 196, 92]], [10, [226, 207, 72]], [14, [240, 160, 58]], [19, [226, 87, 46]], [26, [178, 36, 58]], [34, [120, 40, 110]]];
function svWindRgb(kt) {
  if (kt == null) return [200, 204, 210];
  for (let i = 1; i < SV_WSTOPS.length; i++) {
    const [k1, c1] = SV_WSTOPS[i];
    if (kt <= k1) {
      const [k0, c0] = SV_WSTOPS[i - 1], f = (kt - k0) / (k1 - k0);
      return c0.map((v, j) => Math.round(v + (c1[j] - v) * f));
    }
  }
  return SV_WSTOPS[SV_WSTOPS.length - 1][1];
}
function svWindColor(kt, a) { const c = svWindRgb(kt); return a == null ? `rgb(${c})` : `rgba(${c},${a})`; }

// Linear in time between the page's rows (any step up to 6 h); directions on the circle.
function svInterp(rows, ms, key, circ) {
  let lo = 0, hi = rows.length - 1;
  if (!rows.length || ms < rows[0].ms || ms > rows[hi].ms) return null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m].ms <= ms) lo = m; else hi = m; }
  const a = rows[lo], b = rows[hi];
  if (a.ms === ms || hi === lo) return a[key] == null ? null : a[key];
  if (b.ms === ms) return b[key] == null ? null : b[key];
  if (a[key] == null || b[key] == null || b.ms - a.ms > 6 * SV_H) return null;
  const f = (ms - a.ms) / (b.ms - a.ms);
  if (circ) { const d = ((b[key] - a[key] + 540) % 360) - 180; return (a[key] + d * f + 360) % 360; }
  return a[key] + (b[key] - a[key]) * f;
}
function svTideAt(tides, ms) {
  const pts = tides && tides.hourly;
  if (!pts || pts.length < 2) return null;
  for (let k = 1; k < pts.length; k++) {
    const t1 = Date.parse(pts[k][0]);
    if (t1 >= ms) {
      const t0 = Date.parse(pts[k - 1][0]);
      if (t0 > ms) return null;
      return pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * (ms - t0) / Math.max(1, t1 - t0);
    }
  }
  return null;
}
function svIsDay(ms, sun) {
  const s = (sun || []).find(x => x.date === svDay(ms));
  if (!s) { const h = svHour(ms); return h >= 6 && h < 18; }
  return ms >= Date.parse(s.sunrise) - 1800e3 && ms <= Date.parse(s.sunset) + 1800e3;
}

// ── fetchers (cached per page load) ───────────────────────────────────
const _svCache = new Map();
function svOnce(key, make) {
  if (!_svCache.has(key)) _svCache.set(key, make().catch(e => { _svCache.delete(key); throw e; }));
  return _svCache.get(key);
}
async function svJson(url, tries) {
  for (let i = 0; ; i++) {
    const r = await fetch(url);
    if (r.status === 429 && i < (tries || 2)) { await new Promise(ok => setTimeout(ok, 2500 * (i + 1))); continue; }
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return r.json();
  }
}
// {modelId: Map(ms -> {kt, from, gust})}
function svFetchModels(lat, lon) {
  const la = lat.toFixed(3), lo = lon.toFixed(3);
  return svOnce(`om:${la},${lo}`, async () => {
    const j = await svJson('https://api.open-meteo.com/v1/forecast?latitude=' + la + '&longitude=' + lo +
      '&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&models=' + SV_MODELS.map(m => m.om).join(',') +
      '&wind_speed_unit=kn&timezone=UTC&past_days=1&forecast_days=10', 3);
    const h = j.hourly || {}, out = {};
    SV_MODELS.forEach(m => {
      const sp = h['wind_speed_10m_' + m.om] || [], dr = h['wind_direction_10m_' + m.om] || [], gu = h['wind_gusts_10m_' + m.om] || [];
      const map = new Map();
      (h.time || []).forEach((t, i) => {
        if (sp[i] == null) return;
        map.set(Date.parse(t + 'Z'), { kt: sp[i], from: dr[i], gust: gu[i] });
      });
      out[m.id] = map;
    });
    return out;
  });
}
// [{ms, kt, from, gust}] for the last ~36 h
function svFetchObs(st) {
  return svOnce('obs:' + st.id, async () => {
    if (st.src === 'coops') {
      const j = await svJson('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=wind&station=' + st.id +
        '&range=36&units=english&time_zone=gmt&format=json&application=thetunatracker');
      return svHourly((j.data || []).map(d => ({ ms: Date.parse(d.t.replace(' ', 'T') + 'Z'), kt: parseFloat(d.s), from: parseFloat(d.d), gust: parseFloat(d.g) }))
        .filter(d => isFinite(d.kt)));
    }
    const start = new Date(Date.now() - 36 * SV_H).toISOString().replace(/\.\d+Z$/, 'Z');
    const j = await svJson('https://api.weather.gov/stations/' + st.id + '/observations?start=' + start);
    const kt = v => (v && v.value != null ? v.value / 1.852 : null);   // km/h → kt
    return svHourly((j.features || []).map(f => f.properties).map(p => ({ ms: Date.parse(p.timestamp), kt: kt(p.windSpeed), from: p.windDirection && p.windDirection.value, gust: kt(p.windGust) }))
      .filter(d => d.kt != null));
  });
}
function svHourly(pts) {
  const by = new Map();
  pts.forEach(p => {
    const k = Math.round(p.ms / SV_H) * SV_H;
    let b = by.get(k);
    if (!b) { b = { ms: k, n: 0, kt: 0, gust: null }; by.set(k, b); }
    b.n++; b.kt += p.kt;
    if (p.gust != null && isFinite(p.gust)) b.gust = Math.max(b.gust || 0, p.gust);
  });
  return [...by.values()].map(b => ({ ms: b.ms, kt: b.kt / b.n, gust: b.gust })).sort((a, b) => a.ms - b.ms);
}
// Max / slack events → signed speed (flood +) by cosine easing between events.
function svFetchCurrent(st) {
  return svOnce('cur:' + st.id, async () => {
    const d = new Date(Date.now() - 30 * SV_H), ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
    const j = await svJson('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=currents_predictions&station=' + st.id +
      '&begin_date=' + ymd + '&range=288&interval=MAX_SLACK&units=english&time_zone=gmt&format=json&application=thetunatracker');
    const cp = (j.current_predictions && j.current_predictions.cp) || [];
    return cp.map(e => ({ ms: Date.parse(e.Time.replace(' ', 'T') + 'Z'), v: e.Velocity_Major, flood: e.meanFloodDir, ebb: e.meanEbbDir }));
  });
}
function svCurrentAt(ev, ms) {
  if (!ev || ev.length < 2) return null;
  for (let k = 1; k < ev.length; k++) {
    const a = ev[k - 1], b = ev[k];
    if (a.ms <= ms && b.ms >= ms) {
      const f = (ms - a.ms) / Math.max(1, b.ms - a.ms), e = (1 - Math.cos(Math.PI * f)) / 2;
      const v = a.v + (b.v - a.v) * e;
      return { kt: Math.abs(v), toward: v >= 0 ? a.flood : a.ebb, flood: v >= 0 };
    }
  }
  return null;
}
function useSvLoad(fn, deps) {
  const [v, setV] = useSvState({ data: null, error: null });
  useSvEffect(() => {
    let alive = true;
    setV({ data: null, error: null });
    const p = fn();
    if (!p) return undefined;
    p.then(d => alive && setV({ data: d, error: null }), e => alive && setV({ data: null, error: e }));
    return () => { alive = false; };
  }, deps);
  return v;
}
function useSvWidth(ref) {
  const [w, setW] = useSvState(0);
  useSvEffect(() => {
    if (!ref.current) return undefined;
    const upd = () => setW(Math.round(ref.current.getBoundingClientRect().width));
    upd();
    const ro = window.ResizeObserver ? new ResizeObserver(upd) : null;
    if (ro) ro.observe(ref.current); else window.addEventListener('resize', upd);
    return () => { if (ro) ro.disconnect(); else window.removeEventListener('resize', upd); };
  }, []);
  return w;
}
let _svLeaflet = null;
function svEnsureLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (_svLeaflet) return _svLeaflet;
  _svLeaflet = new Promise((resolve, reject) => {
    const el = document.getElementById('tt-leaflet-js');
    const s = document.createElement('script');
    s.src = (el && el.getAttribute('src')) || 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js';
    s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.L);
    s.onerror = e => { _svLeaflet = null; reject(e); };
    document.head.appendChild(s);
  });
  return _svLeaflet;
}

// ── map with arrows ───────────────────────────────────────────────────
function svArrowSvg(toward, fill, size) {
  const s = size || 54;
  return `<svg width="${s}" height="${s}" viewBox="-27 -27 54 54" aria-hidden="true">` +
    `<g transform="rotate(${Math.round(toward)})"><path d="M0 -25 L15 -5 L6 -5 L6 24 L-6 24 L-6 -5 L-15 -5 Z" fill="${fill}" stroke="rgba(0,0,0,.45)" stroke-width="1.5" stroke-linejoin="round"/></g></svg>`;
}
function svBadge(cls, toward, fill, label) {
  return `<div class="sv-ar ${cls}">${svArrowSvg(toward, fill)}<span>${label}</span></div>`;
}
// glance (phones, inside a host's sheet): a fixed instrument, no pan or pinch, so it never fights the
// sheet or the host map; a tap opens full screen, where pan and zoom work; Back, Esc or ✕ return.
function SvMap({ lat, lon, seaward, at, name, full, setFull, glance }) {
  const box = useSvRef(null);
  const st = useSvRef({});
  const openFull = useSvRef(null);
  openFull.current = () => { if (!full) setFull(true); };
  const [failed, setFailed] = useSvState(false);
  // anchor: ~400 m out to sea, so the arrows sit on the water
  const anchor = seaward == null ? [lat, lon]
    : [lat + Math.cos(seaward * Math.PI / 180) * 0.0036, lon + Math.sin(seaward * Math.PI / 180) * 0.0036 / Math.cos(lat * Math.PI / 180)];
  useSvEffect(() => {
    let alive = true;
    svEnsureLeaflet().then(L => {
      if (!alive || !box.current) return;
      const touch = L.Browser.mobile || !!glance;
      const m = L.map(box.current, glance
        ? { zoomControl: false, attributionControl: true, scrollWheelZoom: false, dragging: false, touchZoom: false,
            doubleClickZoom: false, boxZoom: false, keyboard: false, tap: false }
        : { zoomControl: true, attributionControl: true, scrollWheelZoom: false, dragging: !touch, tap: false });
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 18, maxNativeZoom: 17, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
      }).addTo(m);
      m.setView([lat * 0.35 + anchor[0] * 0.65, lon * 0.35 + anchor[1] * 0.65], 15, { animate: false });
      L.circleMarker([lat, lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#E4572E', fillOpacity: 1 }).addTo(m).bindTooltip(name || '');
      const mk = cls => L.marker(anchor, { icon: L.divIcon({ className: 'sv-mk', html: '', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(m);
      // kept-alive pages are hidden (0 × 0) and shown again: resize the map when its box changes
      const ro = window.ResizeObserver ? new ResizeObserver(() => m.invalidateSize()) : null;
      if (ro) ro.observe(box.current);
      st.current = { L, m, swell: mk(), wind: mk(), cur: mk(), touch, ro, zc: glance ? L.control.zoom({ position: 'topleft' }) : null };
      draw();
    }).catch(() => { if (alive) setFailed(true); });
    return () => {
      alive = false;
      if (st.current.ro) st.current.ro.disconnect();
      if (st.current.m) st.current.m.remove();
      st.current = {};
    };
  }, [lat, lon]);
  function draw() {
    const s = st.current;
    if (!s.m || !at) return;
    // badges spread along the shore: swell, wind, current
    const along = seaward == null ? 90 : seaward + 90;
    const off = k => [Math.round(-Math.sin(along * Math.PI / 180) * 66 * k), Math.round(Math.cos(along * Math.PI / 180) * 66 * k)];
    const put = (marker, html, k) => {
      const [dx, dy] = off(k);
      marker.setIcon(s.L.divIcon({ className: 'sv-mk', html: html ? `<div class="sv-mk-in" style="transform:translate(${dx}px,${-dy}px)">${html}</div>` : '', iconSize: [0, 0] }));
    };
    put(s.swell, at.hsM != null && at.dpDeg != null
      ? svBadge('sv-ar-swell', at.dpDeg + 180, '#3B8BEB', `${(at.hsM * SV_FT).toFixed(1)} ft · ${Math.round(at.tpS)} s`) : '', at.cur ? -1 : -0.6);
    put(s.wind, at.windKt != null && at.windFrom != null
      ? svBadge('sv-ar-wind', at.windFrom + 180, svWindColor(at.windKt), `${at.windKt < 10 ? at.windKt.toFixed(1) : Math.round(at.windKt)} kt${at.windGustKt != null ? ` · g${Math.round(at.windGustKt)}` : ''}`) : '', at.cur ? 0 : 0.6);
    put(s.cur, at.cur ? svBadge('sv-ar-cur', at.cur.toward, '#2FB36B', `${at.cur.kt.toFixed(1)} kt`) : '', 1);
  }
  useSvEffect(draw, [at]);
  const recenter = () => st.current.m && st.current.m.setView([lat * 0.35 + anchor[0] * 0.65, lon * 0.35 + anchor[1] * 0.65], 15);
  // full screen has its own history entry: Back closes it (and ✕ / Esc go through Back)
  const closeFull = () => {
    if (window.history.state && window.history.state.svFull) window.history.back();
    else setFull(false);
  };
  useSvEffect(() => {
    const s = st.current;
    if (!s.m) return undefined;
    setTimeout(() => s.m && s.m.invalidateSize(), 30);
    const extra = ['touchZoom', 'doubleClickZoom', 'boxZoom', 'keyboard'];
    if (full) {
      s.m.scrollWheelZoom.enable(); s.m.dragging.enable();
      if (glance) { extra.forEach(h => s.m[h].enable()); if (s.zc) s.zc.addTo(s.m); setTimeout(recenter, 60); }
    } else {
      s.m.scrollWheelZoom.disable(); if (s.touch) s.m.dragging.disable();
      if (glance) { extra.forEach(h => s.m[h].disable()); if (s.zc) s.zc.remove(); setTimeout(recenter, 40); }
    }
    if (!full) return undefined;
    try { window.history.pushState(Object.assign({}, window.history.state, { svFull: 1 }), '', window.location.href); } catch (e) {}
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); closeFull(); } };
    const pop = () => { if (!(window.history.state && window.history.state.svFull)) setFull(false); };
    window.addEventListener('keydown', esc);
    window.addEventListener('popstate', pop);
    return () => { window.removeEventListener('keydown', esc); window.removeEventListener('popstate', pop); };
  }, [full]);
  if (failed) return <div className="sv-map sv-map-off">Map unavailable</div>;
  return (
    <div className={`sv-map${full ? ' sv-full' : ''}${glance ? ' sv-glance' : ''}`}>
      <div className="sv-map-el" ref={box} onClick={glance && !full ? e => { if (!e.target.closest('a')) openFull.current(); } : undefined}/>
      <div className="sv-map-btns">
        {(!glance || full) && <button type="button" onClick={recenter} aria-label="Recenter map" title="Recenter">◎</button>}
        <button type="button" onClick={() => (full ? closeFull() : setFull(true))} aria-label={full ? 'Close full screen' : 'Full screen map'} title={full ? 'Close' : 'Full screen'}>{full ? '✕' : '⤢'}</button>
      </div>
      {at && <div className="sv-full-when">{svFmt(at.ms, { weekday: 'short', hour: 'numeric' })}</div>}
    </div>
  );
}

// ── week bar ─────────────────────────────────────────────────────────
function SvWeek({ days, timeline, windOf, day, pick, nowMs }) {
  const t0 = timeline[0], t1 = timeline[timeline.length - 1] + SV_H;
  const n = days.length;
  const stops = [];
  timeline.forEach(ms => {
    const w = windOf(ms);
    if (w == null) return;
    stops.push(`${svWindColor(w)} ${(((ms + SV_H / 2) - t0) / (t1 - t0) * 100).toFixed(2)}%`);
  });
  const onBand = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const ms = t0 + (e.clientX - r.left) / r.width * (t1 - t0);
    pick(Math.floor(ms / SV_H) * SV_H);
  };
  const di = days.findIndex(d => d.key === day);
  const pct = ms => ((ms - t0) / (t1 - t0) * 100) + '%';
  return (
    <div className="sv-week">
      <div className="sv-week-days" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {days.map(d => (
          <button type="button" key={d.key} className={d.key === day ? 'on' : ''} onClick={() => pick(null, d.key)} aria-pressed={d.key === day}>
            <b>{d.wd}</b><span>{d.dom}</span>
          </button>
        ))}
      </div>
      <div className="sv-band" onClick={onBand} aria-hidden="true"
           style={{ background: stops.length > 1 ? `linear-gradient(90deg, ${stops.join(', ')})` : undefined }}>
        {di >= 0 && <i className="sv-band-sel" style={{ left: pct(days[di].start), width: `calc(${pct(days[di].end)} - ${pct(days[di].start)})` }}/>}
        {nowMs >= t0 && nowMs <= t1 && <i className="sv-band-now" style={{ left: pct(nowMs) }}/>}
      </div>
    </div>
  );
}

// ── wind chart ───────────────────────────────────────────────────────
function SvChart({ hours, series, obs, obsName, sel, nowMs, pick }) {
  const ref = useSvRef(null);
  const W = useSvWidth(ref);
  if (!hours.length) return <div ref={ref}/>;
  const H = 176, padL = 28, padR = 8, padT = 18, padB = 22;
  const t0 = hours[0], t1 = hours[hours.length - 1];
  const vis = obs ? obs.filter(o => o.ms >= t0 - SV_H && o.ms <= t1 + SV_H) : [];
  let vmax = 10;
  series.forEach(s => hours.forEach(ms => { const v = s.get(ms); if (v && v.kt != null) vmax = Math.max(vmax, v.kt, s.gust && v.gust != null ? v.gust : 0); }));
  vis.forEach(o => { vmax = Math.max(vmax, o.kt, o.gust || 0); });
  vmax = Math.ceil((vmax + 2) / 5) * 5;
  const x = ms => padL + (ms - t0) / Math.max(1, t1 - t0) * (W - padL - padR);
  const y = v => padT + (1 - v / vmax) * (H - padT - padB);
  const path = (pts) => {
    let d = '', pen = false;
    pts.forEach(([ms, v]) => {
      if (v == null || !isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(ms).toFixed(1)} ${y(v).toFixed(1)}`; pen = true;
    });
    return d;
  };
  const ticks = []; for (let v = 0; v <= vmax; v += vmax > 25 ? 10 : 5) ticks.push(v);
  const onPick = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const ms = t0 + (e.clientX - r.left - padL) / Math.max(1, r.width - padL - padR) * (t1 - t0);
    pick(Math.min(t1, Math.max(t0, Math.round(ms / SV_H) * SV_H)));
  };
  const bw = (W - padL - padR) / Math.max(1, hours.length - 1);
  return (
    <div className="sv-chart" ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} onClick={onPick} role="img"
             aria-label={'Wind speed by hour' + (vis.length ? `, with observed wind at ${obsName}` : '')}>
          {ticks.map(v => <g key={v}><line className="sv-grid" x1={padL} x2={W - padR} y1={y(v)} y2={y(v)}/><text className="sv-ax" x={padL - 5} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
          {hours.map((ms, i) => (i % 3 === 0 ? <text key={ms} className="sv-ax" x={x(ms)} y={H - 6} textAnchor="middle">{svClock(ms)}</text> : null))}
          {sel >= t0 && sel <= t1 && <rect className="sv-chart-sel" x={x(sel) - bw / 2} y={padT} width={bw} height={H - padT - padB}/>}
          {nowMs >= t0 && nowMs <= t1 && <line className="sv-chart-now" x1={x(nowMs)} x2={x(nowMs)} y1={padT} y2={H - padB}/>}
          {series.map(s => (
            <g key={s.id}>
              {s.gust && <path className="sv-ln-gust" stroke={s.color} d={path(hours.map(ms => [ms, s.get(ms) && s.get(ms).gust]))}/>}
              <path className="sv-ln" stroke={s.color} d={path(hours.map(ms => [ms, s.get(ms) && s.get(ms).kt]))}/>
            </g>
          ))}
          {vis.length > 1 && <path className="sv-ln-obs" d={path(vis.map(o => [o.ms, o.kt]))}/>}
          {vis.length > 0 && vis.map(o => <circle key={o.ms} className="sv-obs-pt" cx={x(o.ms)} cy={y(o.kt)} r="2"/>)}
          <text className="sv-ax sv-ax-u" x={padL - 5} y={9} textAnchor="end">kt</text>
        </svg>
      )}
      <div className="sv-legend">
        {series.map(s => <span key={s.id}><i style={{ background: s.color }}/>{s.label}{s.gust ? <> <i className="sv-dash" style={{ borderColor: s.color }}/>gusts</> : null}</span>)}
        {obsName && <span><i className="sv-obs-i"/>Station: {obsName}{!vis.length ? ' (no recent data)' : ''}</span>}
      </div>
    </div>
  );
}

// ── main view ────────────────────────────────────────────────────────
function SpotView({ name, lat, lon, seaward, hours, tides, tideName, sun, line, waveSrc, onAt, startMs, glance }) {
  const [model, setModel] = useSvState('best');
  const [full, setFull] = useSvState(false);
  const nowMs = Date.now();
  const nowH = Math.floor(nowMs / SV_H) * SV_H;
  const [sel, setSel] = useSvState(nowH);
  const tbl = useSvRef(null);

  const base = useSvMemo(() => (hours || []).map(h => Object.assign({ ms: Date.parse(h.t) }, h)).sort((a, b) => a.ms - b.ms), [hours]);
  const om = useSvLoad(() => (lat != null ? svFetchModels(lat, lon) : null), [lat, lon]);
  const obsSt = useSvMemo(() => svNearest(SV_OBS, { lat, lon }), [lat, lon]);
  const curSt = useSvMemo(() => { const s = svNearest(SV_CUR, { lat, lon }); return s && s.km <= SV_CUR_KM ? s : null; }, [lat, lon]);
  const obs = useSvLoad(() => (obsSt ? svFetchObs(obsSt) : null), [obsSt && obsSt.id]);
  const cur = useSvLoad(() => (curSt ? svFetchCurrent(curSt) : null), [curSt && curSt.id]);

  // Best: ECMWF (the model our surf forecast uses) hourly; the page's own rows if Open-Meteo is down.
  const baseWind = useSvMemo(() => {
    const m = new Map();
    if (!base.length) return m;
    for (let ms = Math.ceil(base[0].ms / SV_H) * SV_H; ms <= base[base.length - 1].ms; ms += SV_H) {
      const kt = svInterp(base, ms, 'windKt');
      if (kt != null) m.set(ms, { kt, from: svInterp(base, ms, 'windFrom', true), gust: svInterp(base, ms, 'windGustKt') });
    }
    return m;
  }, [base]);
  const models = om.data;
  const best = models && models.ecmwf && models.ecmwf.size ? models.ecmwf : baseWind;
  const series = model === 'compare'
    ? SV_MODELS.filter(m => models && models[m.id] && models[m.id].size).map(m => ({ id: m.id, label: m.label, color: m.color, get: ms => models[m.id].get(ms) }))
    : [model === 'best' || !models || !models[model]
      ? { id: 'best', label: 'Best', color: '#2F6FD6', gust: true, get: ms => best.get(ms) }
      : (m => ({ id: m.id, label: m.label, color: m.color, gust: true, get: ms => models[m.id].get(ms) }))(SV_MODELS.find(m => m.id === model))];
  const main = model === 'compare' ? { get: ms => best.get(ms) } : series[0];

  // Timeline: every hour from local midnight today to the end of the longest series (≤ 10 days).
  const { timeline, days } = useSvMemo(() => {
    const today = svDay(nowMs);
    let end = base.length ? base[base.length - 1].ms : nowMs;
    if (models) SV_MODELS.forEach(m => { const mm = models[m.id]; if (mm) mm.forEach((v, k) => { if (k > end) end = k; }); });
    end = Math.min(end, nowMs + 10.5 * 24 * SV_H);
    const tl = [];
    for (let ms = nowH - 30 * SV_H; ms <= end; ms += SV_H) if (svDay(ms) >= today) tl.push(ms);
    const ds = [];
    tl.forEach(ms => {
      const k = svDay(ms);
      let d = ds[ds.length - 1];
      if (!d || d.key !== k) {
        d = { key: k, start: ms, end: ms + SV_H, hours: [], wd: svFmt(ms, { weekday: 'short' }).toUpperCase(), dom: svFmt(ms, { day: 'numeric' }) };
        ds.push(d);
      }
      d.hours.push(ms); d.end = ms + SV_H;
    });
    return { timeline: tl, days: ds.filter(d => d.hours.length >= 6) };
  }, [base, models, nowH]);

  const selDayKey = svDay(sel);
  const day = days.find(d => d.key === selDayKey) || days[0];
  const pick = (ms, dayKey) => {
    if (ms != null) { setSel(ms); return; }
    const d = days.find(x => x.key === dayKey);
    if (!d) return;
    const want = d.key === svDay(nowMs) ? nowH : d.hours.find(h => svHour(h) === svHour(sel)) || d.hours[Math.floor(d.hours.length / 2)];
    setSel(want);
  };

  const at = useSvMemo(() => {
    const w = best.get(sel);
    const c = cur.data ? svCurrentAt(cur.data, sel) : null;
    return {
      ms: sel,
      windKt: w ? w.kt : null, windFrom: w ? w.from : null, windGustKt: w ? w.gust : null,
      hsM: svInterp(base, sel, 'hsM'), tpS: svInterp(base, sel, 'tpS'), dpDeg: svInterp(base, sel, 'dpDeg', true),
      cur: c,
    };
  }, [sel, best, base, cur.data]);
  // Optional host hooks (Paddletracker map): onAt(at) hears the selected hour's values
  // (it colours race legs by this wind); startMs jumps the selection (e.g. race morning).
  useSvEffect(() => { if (onAt) onAt(at); }, [at]);
  useSvEffect(() => { if (startMs != null) setSel(Math.floor(startMs / SV_H) * SV_H); }, [startMs]);

  // keep the selected hour in view in the table
  useSvEffect(() => {
    const box = tbl.current;
    if (!box) return undefined;
    const go = () => {
      const el = box.querySelector('.sv-col.sel');
      if (!el || !box.clientWidth) return;
      const l = el.offsetLeft, r = l + el.offsetWidth;
      if (l < box.scrollLeft + 60 || r > box.scrollLeft + box.clientWidth) box.scrollLeft = Math.max(0, l - box.clientWidth / 2 + el.offsetWidth / 2);
    };
    const tm = setTimeout(go, 0);
    // first layout can land after this effect (fonts, panel sizing): re-centre once when the table gets its size
    let w0 = box.clientWidth;
    const ro = window.ResizeObserver ? new ResizeObserver(() => { if (box.clientWidth !== w0) { w0 = box.clientWidth; go(); } }) : null;
    if (ro) ro.observe(box);
    return () => { clearTimeout(tm); if (ro) ro.disconnect(); };
  }, [sel, model, days.length, day && day.key, models, day && day.hours.length]);

  const hrs = day ? day.hours : [];
  const hasGust = hrs.some(ms => { const v = main.get(ms); return v && v.gust != null; });
  const hasSwell = hrs.some(ms => svInterp(base, ms, 'hsM') != null);
  const hasTide = !!(tides && tides.hourly && hrs.some(ms => svTideAt(tides, ms) != null));
  const arr = (deg, cls) => (deg == null ? null : <i className={cls || 'sv-a'} style={{ transform: `rotate(${Math.round(deg)}deg)` }} aria-hidden="true">↑</i>);
  const n1 = v => (v == null ? '—' : v < 10 ? (Math.round(v * 10) / 10).toString() : Math.round(v).toString());
  const models4 = SV_MODELS.filter(m => !models || (models[m.id] && models[m.id].size));
  const dayModels = models ? models4.filter(m => hrs.some(ms => models[m.id].has(ms))) : [];
  const curLabel = curSt ? `NOAA current prediction, ${curSt.name}` : '';

  return (
    <section className="sv" aria-label={`${name || 'Spot'} conditions`}>
      <SvMap lat={lat} lon={lon} seaward={seaward} at={at} name={name} full={full} setFull={setFull} glance={glance}/>
      {line && <p className="sv-line"><b>{svFmt(sel, { weekday: 'short', hour: 'numeric' })}:</b> {line(sel)}</p>}

      <div className="sv-models" role="group" aria-label="Wind model">
        {[{ id: 'best', label: 'Best' }, { id: 'compare', label: 'Compare' }].concat(models4).map(m => (
          <button type="button" key={m.id} className={model === m.id ? 'on' : ''} aria-pressed={model === m.id}
                  disabled={m.id !== 'best' && !models} onClick={() => setModel(m.id)}>{m.label}</button>
        ))}
        {om.error && <span className="sv-models-note">Models unavailable</span>}
      </div>

      {days.length > 0 && <SvWeek days={days} timeline={timeline} windOf={ms => { const v = main.get(ms); return v ? v.kt : null; }}
                                  day={day && day.key} pick={pick} nowMs={nowMs}/>}

      {day && (
        <div className="sv-tbl" ref={tbl} role="table" aria-label={`${name || 'Spot'}, ${svFmt(day.start, { weekday: 'long' })}, hourly`}>
          <div className="sv-col sv-head" role="row">
            <span role="rowheader" className="sv-r-t">{svFmt(day.start, { weekday: 'short', day: 'numeric' })}</span>
            <span role="rowheader">Wind</span>
            {model === 'compare'
              ? dayModels.map(m => <span role="rowheader" key={m.id} style={{ color: m.color }}>{m.label}</span>)
              : <span role="rowheader">kt</span>}
            {model !== 'compare' && hasGust && <span role="rowheader">Gust</span>}
            {hasSwell && <span role="rowheader">Swell ft</span>}
            {hasSwell && <span role="rowheader">Per. s</span>}
            {hasTide && <span role="rowheader">Tide ft</span>}
            {curSt && <span role="rowheader">Curr. kt</span>}
          </div>
          {hrs.map(ms => {
            const w = main.get(ms);
            const hs = svInterp(base, ms, 'hsM'), tp = svInterp(base, ms, 'tpS'), dp = svInterp(base, ms, 'dpDeg', true);
            const c = curSt && cur.data ? svCurrentAt(cur.data, ms) : null;
            const tide = hasTide ? svTideAt(tides, ms) : null;
            return (
              <button type="button" key={ms} role="row" onClick={() => setSel(ms)} aria-pressed={ms === sel}
                      className={`sv-col${ms === sel ? ' sel' : ''}${ms === nowH ? ' now' : ''}${svIsDay(ms, sun) ? '' : ' night'}`}>
                <span className="sv-r-t">{ms === nowH ? 'Now' : svClock(ms)}</span>
                <span>{w ? arr(w.from + 180) : '·'}</span>
                {model === 'compare'
                  ? dayModels.map(m => { const v = models[m.id].get(ms); return <span key={m.id} className="sv-kt" style={v ? { background: svWindColor(v.kt, 0.55) } : undefined}>{v ? n1(v.kt) : '—'}</span>; })
                  : <span className="sv-kt" style={w ? { background: svWindColor(w.kt, 0.6) } : undefined}>{w ? n1(w.kt) : '—'}</span>}
                {model !== 'compare' && hasGust && <span className="sv-kt" style={w && w.gust != null ? { background: svWindColor(w.gust, 0.35) } : undefined}>{w && w.gust != null ? n1(w.gust) : '—'}</span>}
                {hasSwell && <span>{hs != null ? <>{arr(dp + 180, 'sv-a sv-a-sw')}{(hs * SV_FT).toFixed(1)}</> : '—'}</span>}
                {hasSwell && <span>{tp != null ? Math.round(tp) : '—'}</span>}
                {hasTide && <span>{tide != null ? tide.toFixed(1) : '—'}</span>}
                {curSt && <span>{c ? <>{arr(c.toward, 'sv-a sv-a-cur')}{c.kt.toFixed(1)}</> : '—'}</span>}
              </button>
            );
          })}
        </div>
      )}

      {day && <SvChart hours={hrs} series={model === 'compare' ? series.filter(x => dayModels.some(m => m.id === x.id)) : series} obs={obs.data} obsName={obsSt && day.start <= nowMs ? obsSt.name : null} sel={sel} nowMs={nowMs} pick={setSel}/>}

      <p className="sv-src">
        Wind: {model === 'best' ? (models ? 'ECMWF' : 'ECMWF (last update)') : model === 'compare' ? 'ECMWF, GFS, HRRR, ICON' : (SV_MODELS.find(m => m.id === model) || {}).label} via Open-Meteo
        {hasSwell ? ` · Swell: ${waveSrc || 'model'}` : ''}
        {hasTide ? ` · Tide: NOAA ${tideName || ''}` : ''}
        {curSt ? ` · Current: ${curLabel}` : ''}
        {obsSt ? ` · Station: ${obsSt.src === 'coops' ? 'NOAA' : 'NWS'} ${obsSt.id}` : ''}
      </p>
    </section>
  );
}

SpotView.helpers = { svInterp, svCurrentAt, svHourly, svWindRgb, svNearest, SV_OBS, SV_CUR };   // for tests
window.SpotView = SpotView;
