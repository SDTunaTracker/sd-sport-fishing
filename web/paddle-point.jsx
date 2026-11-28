// Paddletracker point forecast (used by web/paddle-map.jsx): tap a spot on the
// map and see the wind, swell and current there as labelled arrows, a week bar,
// an hourly table and a wind chart with the nearest real station's observations.
// Portable (CSS prefix pp-, own fetches). Free public sources, all browser-callable:
//   wind     Open-Meteo forecast API: ECMWF IFS 0.25°, GFS, HRRR, ICON (kn, 10 days)
//   swell    Open-Meteo marine API (swell height/period/direction)
//   current  NOAA CO-OPS current predictions (slack/max events, interpolated hourly)
//   tide     /api/v1/paddle_spots.json (NOAA predictions at La Jolla and San Diego Bay)
//   observed NWS api.weather.gov station observations (nearest airport/coastal station)
const { useState: usePpState, useEffect: usePpEffect, useRef: usePpRef, useMemo: usePpMemo } = React;

const PP_TZ = 'America/Los_Angeles';
const PP_MODELS = [
  { id: 'ecmwf', om: 'ecmwf_ifs025', label: 'ECMWF', color: '#2F6FD0' },
  { id: 'gfs', om: 'gfs_seamless', label: 'GFS', color: '#D9483B' },
  { id: 'hrrr', om: 'gfs_hrrr', label: 'HRRR', color: '#B5539E' },
  { id: 'icon', om: 'icon_seamless', label: 'ICON', color: '#1E8A5A' },
];
const PP_CHIPS = [['best', 'Best'], ['compare', 'Compare']].concat(PP_MODELS.map(m => [m.id, m.label]));
// NOAA current-prediction stations (CO-OPS); arrows only within PP_CURRENT_KM of one.
const PP_CURRENTS = [
  ['PCT0026', 'Point Loma Light', 32.66583, -117.22617], ['PCT0031', 'San Diego Bay Entrance', 32.6817, -117.23],
  ['PCT0036', 'Ballast Point S', 32.6845, -117.23217], ['PCT0046', 'Ballast Point N', 32.69583, -117.2325],
  ['PCT0051', 'La Playa', 32.7, -117.23333], ['PCT0056', 'North Island', 32.713, -117.21283],
  ['PCT0061', 'Harbor Island', 32.71917, -117.19167], ['PCT0066', 'San Diego W', 32.71667, -117.18333],
  ['PCT0071', 'Airport', 32.722, -117.17783], ['PCT0076', 'B St. Pier', 32.717, -117.17633],
  ['PCT0081', 'G St. Pier', 32.70833, -117.1775], ['PCT0091', 'Coronado NE', 32.698, -117.16383],
  ['PCT0096', '28th St. Pier', 32.67467, -117.1495], ['PCT0101', '28th St. Pier N', 32.68283, -117.14283],
  ['PCT0106', 'National City', 32.65, -117.11667], ['PCT0116', 'Sweetwater Channel', 32.645, -117.12283],
  ['lb0101', 'Queens Gate', 33.717, -118.1879],
];
const PP_CURRENT_KM = 2.5;
const PP_TIDES = { '9410230': [32.8669, -117.2571], '9410170': [32.7142, -117.1736] };
// NWS observing stations near the race coast (id, name, lat, lon).
const PP_OBS = [
  ['KOKB', 'Oceanside', 33.2194, -117.3494], ['KCRQ', 'Carlsbad', 33.1283, -117.28], ['KNKX', 'Miramar', 32.8678, -117.1417],
  ['KSAN', 'San Diego Intl', 32.7336, -117.1831], ['KNZY', 'North Island', 32.6992, -117.2153], ['KSNA', 'Santa Ana', 33.6756, -117.8683],
  ['KLGB', 'Long Beach', 33.8117, -118.1464], ['KLAX', 'Los Angeles', 33.9381, -118.3889], ['KSMO', 'Santa Monica', 34.0158, -118.4514],
  ['KAVX', 'Catalina', 33.4049, -118.4158], ['KTRK', 'Truckee', 39.32, -120.14],
];

function ppKm(a, b, c, d) {
  const p = Math.PI / 180, h = Math.sin((c - a) * p / 2) ** 2 + Math.cos(a * p) * Math.cos(c * p) * Math.sin((d - b) * p / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function ppNearest(list, lat, lon) {
  let best = null, bd = Infinity;
  list.forEach(s => { const d = ppKm(lat, lon, s[2], s[3]); if (d < bd) { bd = d; best = s; } });
  return best ? { s: best, km: bd } : null;
}
const _ppFmt = new Map();
function ppT(ms, opts) {
  const k = JSON.stringify(opts);
  let f = _ppFmt.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: PP_TZ }, opts)); _ppFmt.set(k, f); }
  return f.format(new Date(ms));
}
function ppDay(ms) { return ppT(ms, { year: 'numeric', month: '2-digit', day: '2-digit' }); }
function ppHour(ms) { return Number(ppT(ms, { hour: 'numeric', hourCycle: 'h23' })); }
function ppWindColor(kt) {
  if (kt == null) return '#C9D3D6';
  const s = [[0, '#6FA8DC'], [5, '#4CB08A'], [10, '#9CCB3B'], [14, '#F2C230'], [18, '#F08A24'], [23, '#D9483B'], [30, '#9B3FB0']];
  for (let i = s.length - 1; i >= 0; i--) if (kt >= s[i][0]) return s[i][1];
  return s[0][1];
}

// ── fetching (with one retry on 429 and a best_match fallback) ──────────────────
const _ppCache = new Map();
function ppFetch(url, tries) {
  return fetch(url).then(r => {
    if (r.status === 429 && (tries || 0) < 2) return new Promise(res => setTimeout(res, 1500 * ((tries || 0) + 1))).then(() => ppFetch(url, (tries || 0) + 1));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
}
function ppOnce(key, fn) {
  if (!_ppCache.has(key)) _ppCache.set(key, fn().catch(e => { _ppCache.delete(key); throw e; }));
  return _ppCache.get(key);
}
function ppWind(lat, lon) {
  const base = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
    + '&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kn&timeformat=unixtime&forecast_days=10&past_days=1';
  return ppOnce('w' + lat.toFixed(2) + lon.toFixed(2), () =>
    ppFetch(base + '&models=' + PP_MODELS.map(m => m.om).join(',')).then(d => {
      const h = d.hourly, out = { t: h.time.map(x => x * 1000), m: {} };
      PP_MODELS.forEach(m => { out.m[m.id] = { kt: h['wind_speed_10m_' + m.om], g: h['wind_gusts_10m_' + m.om], dir: h['wind_direction_10m_' + m.om] }; });
      return out;
    }).catch(() => ppFetch(base).then(d => {              // fallback: the API's own best match, shown as ECMWF
      const h = d.hourly;
      return { t: h.time.map(x => x * 1000), m: { ecmwf: { kt: h.wind_speed_10m, g: h.wind_gusts_10m, dir: h.wind_direction_10m } }, fallback: true };
    })));
}
function ppSwell(lat, lon) {
  return ppOnce('s' + lat.toFixed(2) + lon.toFixed(2), () =>
    ppFetch('https://marine-api.open-meteo.com/v1/marine?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
      + '&hourly=swell_wave_height,swell_wave_period,swell_wave_direction&length_unit=imperial&timeformat=unixtime&forecast_days=10&past_days=1')
      .then(d => ({ t: d.hourly.time.map(x => x * 1000), ft: d.hourly.swell_wave_height, s: d.hourly.swell_wave_period, dir: d.hourly.swell_wave_direction })));
}
function ppCurrent(id) {
  const d = new Date(Date.now() - 86400e3);
  const ymd = d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
  return ppOnce('c' + id, () =>
    ppFetch('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=currents_predictions&station=' + id
      + '&begin_date=' + ymd + '&range=264&units=english&time_zone=gmt&format=json&application=paddletracker')
      .then(j => (j.current_predictions && j.current_predictions.cp || []).map(e => ({
        t: Date.parse(e.Time.replace(' ', 'T') + ':00Z'), v: Number(e.Velocity_Major) || 0,
        flood: Number(e.meanFloodDir), ebb: Number(e.meanEbbDir) }))));
}
function ppObs(id) {
  const start = new Date(Date.now() - 48 * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z');
  return ppOnce('o' + id, () =>
    ppFetch('https://api.weather.gov/stations/' + id + '/observations?start=' + start)
      .then(j => (j.features || []).map(f => {
        const p = f.properties, k = v => v && v.value != null ? v.value / 1.852 : null;   // km/h -> kt
        return { t: Date.parse(p.timestamp), kt: k(p.windSpeed), g: k(p.windGust), dir: p.windDirection && p.windDirection.value };
      }).filter(o => o.kt != null).sort((a, b) => a.t - b.t)));
}

// values at a time
function ppIdx(t, ms) {
  if (!t || !t.length) return -1;
  const i = Math.round((ms - t[0]) / 3600e3);
  return i >= 0 && i < t.length ? i : -1;
}
function ppCurAt(ev, ms) {
  if (!ev || ev.length < 2) return null;
  for (let i = 1; i < ev.length; i++) {
    if (ev[i].t >= ms) {
      const a = ev[i - 1], b = ev[i];
      if (a.t > ms) return null;
      const f = (ms - a.t) / Math.max(1, b.t - a.t);
      const v = a.v + (b.v - a.v) * (1 - Math.cos(Math.PI * f)) / 2;
      return { kt: Math.abs(v), toward: v >= 0 ? a.flood : a.ebb, type: Math.abs(v) < 0.1 ? 'slack' : v > 0 ? 'flood' : 'ebb' };
    }
  }
  return null;
}
function ppTideAt(st, ms) {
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

// Everything for one point. spots = paddle_spots.json (tides), may be null.
function usePointData(pt, spots) {
  const [st, setSt] = usePpState({});
  usePpEffect(() => {
    if (!pt) { setSt({}); return undefined; }
    let alive = true;
    const set = (k, v) => alive && setSt(s => Object.assign({}, s, { [k]: v }));
    setSt({ loading: true });
    ppWind(pt.lat, pt.lon).then(v => set('wind', v), () => set('windErr', true));
    ppSwell(pt.lat, pt.lon).then(v => set('swell', v), () => set('swell', null));
    const cur = ppNearest(PP_CURRENTS, pt.lat, pt.lon);
    if (cur && cur.km <= PP_CURRENT_KM) ppCurrent(cur.s[0]).then(v => set('current', { name: cur.s[1], ev: v }), () => {});
    const obs = ppNearest(PP_OBS, pt.lat, pt.lon);
    if (obs && obs.km <= 60) ppObs(obs.s[0]).then(v => set('obs', { id: obs.s[0], name: obs.s[1], rows: v }), () => {});
    return () => { alive = false; };
  }, [pt && pt.lat, pt && pt.lon]);
  const tideSt = usePpMemo(() => {
    if (!pt || !spots || !spots.tides) return null;
    const n = ppNearest(Object.entries(PP_TIDES).map(([id, p]) => [id, id, p[0], p[1]]), pt.lat, pt.lon);
    return n && n.km <= 30 ? spots.tides[n.s[0]] : null;
  }, [pt && pt.lat, pt && pt.lon, spots]);
  return Object.assign({}, st, { tide: tideSt });
}

function ppModelOf(model) { return model === 'best' || model === 'compare' ? 'ecmwf' : model; }
// Wind/swell/current/tide at one time, for the arrows and the selected table column.
function ppAt(d, model, ms) {
  const out = {};
  const w = d.wind, mid = ppModelOf(model);
  if (w) {
    const i = ppIdx(w.t, ms), m = w.m[mid] || w.m.ecmwf;
    if (i >= 0 && m && m.kt[i] != null) out.wind = { kt: m.kt[i], g: m.g && m.g[i], from: m.dir[i] };
  }
  if (d.swell) {
    const i = ppIdx(d.swell.t, ms);
    if (i >= 0 && d.swell.ft[i] != null) out.swell = { ft: d.swell.ft[i], s: d.swell.s[i], from: d.swell.dir[i] };
  }
  if (d.current) out.current = ppCurAt(d.current.ev, ms);
  if (d.tide) out.tide = ppTideAt(d.tide, ms);
  return out;
}

// ── arrows at the point (an SVG for a Leaflet divIcon) ────────────────────────────
// Each arrow comes in from where it's coming from and ends at the point (direction of travel).
function ppArrowsHtml(v, scale) {
  const k = scale || 1, R = Math.round(120 * k), C = Math.round(130 * k);
  const parts = [`<svg class="pp-arrows" width="${2 * C}" height="${2 * C}" viewBox="0 0 ${2 * C} ${2 * C}" aria-hidden="true">`,
    `<circle cx="${C}" cy="${C}" r="${R - 30}" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1.2" stroke-dasharray="3 5"/>`];
  [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([l, a]) => {
    const r = R - 30, x = C + r * Math.sin(a * Math.PI / 180), y = C - r * Math.cos(a * Math.PI / 180);
    parts.push(`<text x="${x}" y="${y + 4}" text-anchor="middle" class="pp-cmp${l === 'N' ? ' pp-cmp-n' : ''}">${l}</text>`);
  });
  const labels = [];
  const arrow = (from, len, w, color, text, side) => {
    if (from == null) return;
    // body along the line from the "from" side to the point, offset sideways so arrows don't stack
    const a = from * Math.PI / 180, ux = Math.sin(a), uy = -Math.cos(a);   // unit vector toward "from"
    const px = -uy * side, py = ux * side;                                // perpendicular offset
    const x0 = C + ux * len + px, y0 = C + uy * len + py, x1 = C + ux * 14 + px, y1 = C + uy * 14 + py;
    const hx = -ux, hy = -uy, nx = -hy, ny = hx;                          // head points toward the point
    const head = `${x1 + hx * 6},${y1 + hy * 6} ${x1 - hx * 10 + nx * (w + 5)},${y1 - hy * 10 + ny * (w + 5)} ${x1 - hx * 10 - nx * (w + 5)},${y1 - hy * 10 - ny * (w + 5)}`;
    parts.push(`<line x1="${x0}" y1="${y0}" x2="${x1 - hx * 8}" y2="${y1 - hy * 8}" stroke="#fff" stroke-width="${2 * w + 3}" stroke-linecap="round"/>`,
      `<line x1="${x0}" y1="${y0}" x2="${x1 - hx * 8}" y2="${y1 - hy * 8}" stroke="${color}" stroke-width="${2 * w}" stroke-linecap="round"/>`,
      `<polygon points="${head}" fill="${color}" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>`);
    labels.push(`<span class="pp-lab" style="left:${C + ux * (len + Math.round(30 * k)) + px}px;top:${C + uy * (len + Math.round(30 * k)) + py}px;background:${color}">${text}</span>`);
  };
  if (v.swell) arrow(v.swell.from, R, 7, '#2F6FD0', `${v.swell.ft.toFixed(1)} ft · ${Math.round(v.swell.s * 10) / 10} s`, 0);
  if (v.wind) arrow(v.wind.from, R - Math.round(18 * k), 4, ppWindColor(v.wind.kt), `${Math.round(v.wind.kt)}${v.wind.g != null ? ' g' + Math.round(v.wind.g) : ''} kt`, -16);
  if (v.current && v.current.kt >= 0.1 && v.current.toward != null) arrow((v.current.toward + 180) % 360, R - Math.round(40 * k), 6, '#1E8A5A', `${v.current.kt.toFixed(1)} kt`, 16);
  parts.push(`<circle cx="${C}" cy="${C}" r="6" fill="#fff" stroke="#123E5C" stroke-width="3"/>`, '</svg>');
  return `<div class="pp-arrows-wrap" style="width:${2 * C}px;height:${2 * C}px">${parts.join('')}${labels.join('')}</div>`;
}

// ── panel: chips, week bar, hourly table + chart ──────────────────────────────────
function PpWeekBar({ d, model, dayMs, onDay }) {
  const w = d.wind;
  const days = usePpMemo(() => {
    const out = [], seen = new Set(), now = Date.now();
    if (!w) return out;
    w.t.forEach(t => {
      const k = ppDay(t);
      if (t < now - 3600e3 && ppDay(now) !== k) return;
      if (!seen.has(k)) { seen.add(k); out.push({ k, t }); }
    });
    return out.slice(0, 10);
  }, [w]);
  if (!w || !days.length) return null;
  const m = w.m[ppModelOf(model)] || w.m.ecmwf;
  const t0 = days[0].t, t1 = t0 + days.length * 24 * 3600e3;
  const stops = [];
  w.t.forEach((t, i) => { if (t >= t0 && t < t1) stops.push(`${ppWindColor(m.kt[i])} ${((t - t0) / (t1 - t0) * 100).toFixed(2)}%`); });
  const sel = ppDay(dayMs);
  return (
    <div className="pp-week" role="group" aria-label="Day">
      <div className="pp-days" style={{ gridTemplateColumns: `repeat(${days.length}, 1fr)` }}>
        {days.map(x => (
          <button key={x.k} className={x.k === sel ? 'on' : ''} aria-pressed={x.k === sel} onClick={() => onDay(x.t)}>
            <i>{ppT(x.t, { weekday: 'short' }).slice(0, 2).toUpperCase()}</i><b>{ppT(x.t, { day: 'numeric' })}</b>
          </button>
        ))}
      </div>
      <div className="pp-band" style={{ background: stops.length ? `linear-gradient(90deg, ${stops.join(', ')})` : '#C9D3D6' }}>
        <span className="pp-band-sel" style={{ left: `${days.findIndex(x => x.k === sel) / days.length * 100}%`, width: `${100 / days.length}%` }}/>
      </div>
    </div>
  );
}

function ppArrowSvg(toward, color, z) {
  if (toward == null) return null;
  return <svg width={z || 16} height={z || 16} viewBox="0 0 24 24" style={{ transform: `rotate(${toward}deg)` }} aria-hidden="true">
    <path d="M12 2l6 10h-4v10h-4V12H6z" fill={color}/></svg>;
}

const PP_COL = 46;   // px per hour column (table and chart share it)
function PpHourly({ d, model, dayMs, ms, onHour }) {
  const box = usePpRef(null);
  const w = d.wind;
  const hours = usePpMemo(() => {
    if (!w) return [];
    const k = ppDay(dayMs);
    return w.t.filter(t => ppDay(t) === k);
  }, [w, dayMs]);
  usePpEffect(() => {
    const el = box.current, i = hours.indexOf(ms);
    if (el && i >= 0) el.scrollLeft = Math.max(0, (i - 2) * PP_COL);
  }, [hours.length && hours[0], ms]);
  if (!w) return <div className="pp-load">{d.windErr ? 'Forecast unavailable.' : 'Loading…'}</div>;
  if (!hours.length) return null;
  const now = Math.floor(Date.now() / 3600e3) * 3600e3;
  const models = model === 'compare' ? PP_MODELS.filter(m => w.m[m.id]) : [w.m[ppModelOf(model)] ? PP_MODELS.find(m => m.id === ppModelOf(model)) : PP_MODELS[0]];
  const vals = hours.map(t => ppAt(d, model, t));
  const rows = [];
  const row = (key, label, cells, cls) => rows.push(
    <tr key={key} className={cls || ''}><th scope="row">{label}</th>{cells.map((c, i) => (
      <td key={i} className={(hours[i] === now ? 'now ' : '') + (hours[i] === ms ? 'sel' : '')} onClick={() => onHour(hours[i])}>{c}</td>))}</tr>);
  row('t', '', hours.map(t => <span className="pp-h">{ppT(t, { hour: 'numeric' }).replace(' ', ' ')}</span>), 'pp-tr-time');
  row('wd', '', vals.map(v => v.wind ? ppArrowSvg((v.wind.from + 180) % 360, ppWindColor(v.wind.kt)) : '–'));
  models.forEach(m => {
    const mm = w.m[m.id];
    row('k' + m.id, model === 'compare' ? <span style={{ color: m.color }}>{m.label}</span> : 'kt',
      hours.map(t => { const i = ppIdx(w.t, t); const v = mm && i >= 0 ? mm.kt[i] : null; return v == null ? '–' : <b style={{ background: ppWindColor(v) }} className="pp-kt">{Math.round(v)}</b>; }));
  });
  row('g', 'gust', vals.map(v => v.wind && v.wind.g != null ? Math.round(v.wind.g) : '–'));
  if (d.swell) {
    row('sf', 'ft', vals.map(v => v.swell ? v.swell.ft.toFixed(1) : '–'), 'pp-tr-swell');
    row('ss', 's', vals.map(v => v.swell && v.swell.s != null ? Math.round(v.swell.s) : '–'), 'pp-tr-swell');
    row('sd', '', vals.map(v => v.swell ? ppArrowSvg((v.swell.from + 180) % 360, '#2F6FD0', 14) : '–'), 'pp-tr-swell');
  }
  if (d.tide) row('td', 'tide', vals.map(v => v.tide != null ? v.tide.toFixed(1) : '–'));
  if (d.current) row('cu', 'cur', vals.map(v => v.current ? (v.current.kt < 0.1 ? '0' : v.current.kt.toFixed(1)) : '–'), 'pp-tr-cur');
  return (
    <div className="pp-scroll" ref={box}>
      <table className="pp-table" style={{ width: 52 + hours.length * PP_COL }}>
        <colgroup><col style={{ width: 52 }}/>{hours.map(t => <col key={t} style={{ width: PP_COL }}/>)}</colgroup>
        <tbody>{rows}</tbody>
      </table>
      <PpChart d={d} model={model} hours={hours} ms={ms} now={now} models={models}/>
    </div>
  );
}

function PpLegend({ d, model }) {
  if (!d.wind) return null;
  const models = model === 'compare' ? PP_MODELS.filter(m => d.wind.m[m.id]) : [PP_MODELS.find(m => m.id === ppModelOf(model)) || PP_MODELS[0]];
  return (
    <div className="pp-legend">
      {models.map(m => <span key={m.id}><i style={{ background: m.color }}/>{m.label}</span>)}
      {model !== 'compare' && <span><i className="pp-dash" style={{ borderColor: models[0].color }}/>gust</span>}
      {d.obs && <span><i style={{ background: '#17332C' }}/>Station: {d.obs.id} {d.obs.name}</span>}
    </div>
  );
}

function PpChart({ d, model, hours, ms, now, models }) {
  const w = d.wind, H = 120, P = 52, W = hours.length * PP_COL;
  const t0 = hours[0], t1 = hours[hours.length - 1];
  const x = t => P + (t - t0) / Math.max(1, t1 - t0) * (W - PP_COL) + PP_COL / 2;
  const obs = d.obs ? d.obs.rows.filter(o => o.t >= t0 - 1800e3 && o.t <= t1 + 1800e3) : [];
  let max = 10;
  models.forEach(m => hours.forEach(t => { const i = ppIdx(w.t, t), mm = w.m[m.id]; if (mm && i >= 0) max = Math.max(max, mm.kt[i] || 0, (model !== 'compare' && mm.g && mm.g[i]) || 0); }));
  obs.forEach(o => { max = Math.max(max, o.kt, o.g || 0); });
  max = Math.ceil((max + 2) / 5) * 5;
  const y = v => 8 + (H - 22) * (1 - v / max);
  const path = pts => pts.filter(p => p[1] != null).map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + y(p[1]).toFixed(1)).join(' ');
  const lines = [];
  models.forEach(m => {
    const mm = w.m[m.id];
    if (!mm) return;
    const pts = hours.map(t => { const i = ppIdx(w.t, t); return [x(t), i >= 0 ? mm.kt[i] : null]; });
    lines.push(<path key={'k' + m.id} d={path(pts)} fill="none" stroke={m.color} strokeWidth="2.2"/>);
    if (model !== 'compare' && mm.g) {
      const gp = hours.map(t => { const i = ppIdx(w.t, t); return [x(t), i >= 0 ? mm.g[i] : null]; });
      lines.push(<path key={'g' + m.id} d={path(gp)} fill="none" stroke={m.color} strokeWidth="1.4" strokeDasharray="4 4" opacity=".7"/>);
    }
  });
  if (obs.length) lines.push(<path key="obs" d={path(obs.map(o => [x(o.t), o.kt]))} fill="none" stroke="#17332C" strokeWidth="2.2"/>);
  const ticks = [];
  for (let v = 0; v <= max; v += max > 20 ? 10 : 5) ticks.push(v);
  return (
    <div className="pp-chart">
      <svg width={P + W} height={H} style={{ width: P + W, height: H, maxWidth: 'none' }} role="img" aria-label="Wind, knots">
        {ticks.map(v => <g key={v}><line x1={P} x2={P + W} y1={y(v)} y2={y(v)} stroke="#E3E8EA"/><text x={P - 6} y={y(v) + 4} textAnchor="end" className="pp-ax">{v}</text></g>)}
        {hours.indexOf(ms) >= 0 && <rect x={x(ms) - PP_COL / 2} y={4} width={PP_COL} height={H - 16} fill="rgba(18,62,92,.08)"/>}
        {now >= t0 && now <= t1 && <line x1={x(now)} x2={x(now)} y1={4} y2={H - 12} stroke="#123E5C" strokeDasharray="2 3"/>}
        {lines}
        <text x={4} y={14} className="pp-ax">kt</text>
      </svg>
    </div>
  );
}

function PaddlePointPanel({ pt, d, model, setModel, dayMs, ms, onDay, onHour, onClose, race, raceLink }) {
  const v = ppAt(d, model, ms);
  return (
    <section className="pp-panel" aria-label="Point forecast">
      <div className="pp-head">
        <div className="pp-title">
          <b>{pt.name || `${pt.lat.toFixed(3)}°, ${pt.lon.toFixed(3)}°`}</b>
          <span>{ppT(ms, { weekday: 'short', hour: 'numeric' })}
            {v.wind ? ` · ${Math.round(v.wind.kt)}${v.wind.g != null ? ' g' + Math.round(v.wind.g) : ''} kt` : ''}
            {v.swell ? ` · ${v.swell.ft.toFixed(1)} ft ${Math.round(v.swell.s)} s` : ''}
            {v.current && v.current.kt >= 0.1 ? ` · ${v.current.kt.toFixed(1)} kt ${v.current.type}` : ''}</span>
        </div>
        {race && raceLink}
        <button className="pp-x" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="pp-chips" role="group" aria-label="Model">
        {PP_CHIPS.map(([id, l]) => (
          <button key={id} className={model === id ? 'on' : ''} aria-pressed={model === id}
                  disabled={!!(d.wind && id !== 'best' && id !== 'compare' && !d.wind.m[id])} onClick={() => setModel(id)}>{l}</button>
        ))}
      </div>
      <PpWeekBar d={d} model={model} dayMs={dayMs} onDay={onDay}/>
      <PpHourly d={d} model={model} dayMs={dayMs} ms={ms} onHour={onHour}/>
      <PpLegend d={d} model={model}/>
      <p className="pp-src">{model === 'best' || model === 'compare' ? 'Wind ECMWF' : 'Wind ' + PP_MODELS.find(m => m.id === model).label}
        {d.wind && d.wind.fallback ? ' (fallback)' : ''} · Swell Open-Meteo{d.current ? ` · Current NOAA ${d.current.name}` : ''}{d.tide ? ' · Tide NOAA' : ''}</p>
    </section>
  );
}

// leg colours from the race-forecast rule (src/paddle/score.py: tail ≤45°, head ≥135°, light < 6 kt & gusts < 12)
function ppLegRel(wind, bearing) {
  if (!wind) return null;
  if (wind.kt < 6 && (wind.g == null || wind.g < 12)) return 'light';
  const rel = Math.abs((((wind.from + 180) % 360) - bearing + 540) % 360 - 180);
  return rel <= 45 ? 'tail' : rel >= 135 ? 'head' : 'cross';
}
const PP_REL_COLOR = { tail: '#1E8A5A', cross: '#E08A1E', head: '#D9483B', light: '#6FA8DC' };
function ppBearing(a, b) {
  const p = Math.PI / 180, y = Math.sin((b[1] - a[1]) * p) * Math.cos(b[0] * p);
  const x = Math.cos(a[0] * p) * Math.sin(b[0] * p) - Math.sin(a[0] * p) * Math.cos(b[0] * p) * Math.cos((b[1] - a[1]) * p);
  return (Math.atan2(y, x) / p + 360) % 360;
}

window.PaddlePoint = { usePointData, ppAt, ppArrowsHtml, PaddlePointPanel, ppLegRel, ppBearing, PP_REL_COLOR, ppDay, ppHour };
