// San Diego surf forecast page (/sd/surf). Reads api/v1/surf.json, written by
// src/surf/forecast.py (+ display-only fields from src/surf/extras.py):
// CDIP MOP per break, our breaking step, Open-Meteo wind, NOAA tides, a 0–5
// rating, sun times, buoy water temperature and the NWS Surf Zone Forecast.
//
// Labelled "Model forecast" everywhere. Face heights and ratings are model
// estimates (no surf observations yet); the only accuracy numbers shown are
// the held-out buoy scores in surf.json's `verification` block.
//
// Layout (glance → detail), after Surfline / Surf-forecast.com:
//   conditions (sun, water, tide curve) + break map
//   per break: today's AM/PM, best window, 7-day strip (rating + height / 3 h)
//   expanded: tide curve with the break's tide window, hourly table
const { useState: useSfState, useEffect: useSfEffect, useMemo: useSfMemo, useRef: useSfRef } = React;

const SF_TZ = 'America/Los_Angeles';
const SF_STALE_H = 12;
const SF_FT = 3.281;

const _sfFmt = new Map();
function sfLocal(iso, opts) {
  const k = opts ? JSON.stringify(opts) : '';
  let f = _sfFmt.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: SF_TZ }, opts)); _sfFmt.set(k, f); }
  return f.format(new Date(iso));
}
const _sfDay = new Map();
function sfDayKey(iso) {
  let v = _sfDay.get(iso);
  if (v === undefined) {
    if (_sfDay.size > 20000) _sfDay.clear();
    v = sfLocal(iso, { year: 'numeric', month: '2-digit', day: '2-digit' });
    _sfDay.set(iso, v);
  }
  return v;
}
function sfHour(iso) { return Number(sfLocal(iso, { hour: 'numeric', hour12: false })) % 24; }
// Local time of day in hours (e.g. 6.5 = 6:30 AM).
function sfFrac(iso) {
  return sfHour(iso) + Number(sfLocal(iso, { minute: 'numeric' })) / 60;
}
function sfClock(iso) {
  return sfLocal(iso, { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' AM', 'a').replace(' PM', 'p');
}
function sfFracClock(f) {
  const h = Math.floor(f), m = Math.round((f - h) * 60);
  const hh = ((h + 11) % 12) + 1;
  return hh + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? ' AM' : ' PM');
}

const SF_COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
function sfDir(d) { return d == null ? '' : SF_COMPASS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16]; }
// Swell-train energy type from peak period: long-period groundswell carries
// more power and cleaner lines than short-period local windswell.
function sfSwellKind(tp) { return tp >= 13 ? 'groundswell' : tp >= 9 ? 'mid-period' : 'windswell'; }
function sfSwellKindClass(tp) { return tp >= 13 ? 'sf-tr-gnd' : tp >= 9 ? 'sf-tr-mid' : 'sf-tr-wind'; }

// "Sets to X ft": hours[].setsFt is the H1/10 bigger-waves height (1.27 x breaking
// height), the same statistic as NWS San Diego's "with sets to X ft". Shown only
// when it tops the band.
function sfSets(h) { return h && h.setsFt != null && h.faceFt && h.setsFt > h.faceFt[1] ? h.setsFt : null; }
function sfSetsTxt(h, unit) { const x = sfSets(h); return x == null ? '' : ` · sets to ${x}${unit === false ? '' : ' ft'}`; }

function sfBand(lo, hi) {
  const m = (lo + hi) / 2;
  if (m < 1) return 'flat';
  if (m < 2) return 'ankle–knee';
  if (m < 3) return 'knee–waist';
  if (m < 4) return 'waist–chest';
  if (m < 5) return 'chest–shoulder';
  if (m < 6) return 'head high';
  if (m < 8) return 'overhead';
  return 'well overhead';
}

function sfRateKey(label) { return String(label || 'flat').toLowerCase().replace(/[^a-z]+/g, '-'); }
function sfRatingClass(label) { return 'sf-rate sf-rate-' + sfRateKey(label); }
function sfTitle(label) {
  return String(label || '').toLowerCase().replace(/(^|[–-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}

// The step closest to a local hour on a given day, within 2 h (steps are
// 3-hourly); none when that time has passed or isn't in the forecast.
function sfPick(hours, dayKey, localHour) {
  let best = null, bestD = 99;
  hours.forEach(h => {
    if (sfDayKey(h.t) !== dayKey) return;
    const d = Math.abs(sfHour(h.t) - localHour);
    if (d < bestD) { best = h; bestD = d; }
  });
  return bestD <= 2 ? best : null;
}

function sfSunFor(sun, dayKey) {
  return (sun || []).find(s => s.sunrise && sfDayKey(s.sunrise) === dayKey) || null;
}
// Daylight test for a step: between first light and last light that day.
// Without sun data, 6 AM–6 PM.
function sfIsDay(iso, sun) {
  const s = sfSunFor(sun, sfDayKey(iso));
  const t = Date.parse(iso);
  if (!s || !s.firstLight || !s.lastLight) { const h = sfHour(iso); return h >= 6 && h <= 18; }
  return t >= Date.parse(s.firstLight) && t <= Date.parse(s.lastLight);
}

// Best window on a day: the highest-rated daylight step (each step stands for
// about 3 h of model time), shown as ±1.5 h around it, clipped to first light
// and sunset. Ties go to the earlier step (morning wind is usually lighter).
function sfBestWindow(hours, dayKey, sun) {
  const nowMs = Date.now() - 90 * 60000;
  const s = sfSunFor(sun, dayKey);
  const steps = hours.filter(h => sfDayKey(h.t) === dayKey && Date.parse(h.t) >= nowMs && sfIsDay(h.t, sun));
  if (!steps.length) return null;
  let best = steps[0];
  steps.forEach(h => { if (h.score > best.score + 0.05) best = h; });
  let a = sfFrac(best.t) - 1.5, b = sfFrac(best.t) + 1.5;
  if (s && s.firstLight) a = Math.max(a, sfFrac(s.firstLight));
  if (s && s.sunset) b = Math.min(b, sfFrac(s.sunset));
  a = Math.ceil(a * 2) / 2; b = Math.floor(b * 2) / 2;
  return { h: best, from: a, to: Math.max(b, a + 0.5) };
}

// One request per URL (the URLs carry the hour), shared by every Surftracker
// tab: App keeps visited tabs mounted, and each one reads the same files.
const _sfOnce = {};
function sfFetchOnce(url, parse) {
  if (!_sfOnce[url]) {
    _sfOnce[url] = fetch(url).then(parse);
    _sfOnce[url].catch(() => { delete _sfOnce[url]; });   // let a later tab retry
  }
  return _sfOnce[url];
}

// More county spots (src/surf/spots.py, default settings), optional: the page
// works without it and drops it when it is older than its staleAfterHours.
function useSurfSpots() {
  const [spots, setSpots] = useSfState(null);
  useSfEffect(() => {
    let alive = true;
    const hour = Math.floor(Date.now() / 3600000);
    sfFetchOnce('/api/v1/surf_spots.json?h=' + hour, r => (r.ok ? r.json() : null))
      .then(d => {
        if (!alive || !d || !Array.isArray(d.spots)) return;
        const ageH = (Date.now() - Date.parse(d.generatedAt)) / 3600000;
        if (ageH <= (d.staleAfterHours || 30)) setSpots(d);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return spots;
}

// Areas, north to south (same limits as src/surf/spots.py AREAS).
const SF_AREAS = [[32.975, 'North County'], [32.81, 'Del Mar–La Jolla'], [32.70, 'PB–Point Loma'], [-90, 'Coronado–Imperial Beach']];
function sfArea(lat) { return SF_AREAS.find(a => lat > a[0])[1]; }

function useSurfData() {
  const [state, setState] = useSfState({ data: null, error: false });
  useSfEffect(() => {
    let alive = true;
    const hour = Math.floor(Date.now() / 3600000);
    sfFetchOnce('/api/v1/surf.json?h=' + hour, r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(d => { if (alive) setState({ data: d, error: false }); })
      .catch(() => { if (alive) setState({ data: null, error: true }); });
    return () => { alive = false; };
  }, []);
  return state;
}

// Width of an element, kept current (SVG charts draw at real pixel width so
// their text stays readable on a phone).
function useSfWidth(fallback) {
  const ref = useSfRef(null);
  const [w, setW] = useSfState(fallback);
  useSfEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const set = () => { const v = Math.round(el.getBoundingClientRect().width); if (v > 0) setW(v); };
    set();
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', set); return () => window.removeEventListener('resize', set); }
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// ── Tide curve ────────────────────────────────────────────────────────────
// Hourly NOAA predictions for the local day, hi/lo labels, night shading and,
// for a break, its tide window shaded with the in-window part of the curve
// drawn heavier.
function SurfTide({ tides, dayKey, sun, win, marks, compact }) {
  const [ref, W] = useSfWidth(600);
  const H = compact ? 118 : 132;
  const pad = { l: 30, r: 8, t: 16, b: 20 };
  const hourly = (tides && tides.hourly) || [];
  const pts = [];
  let last = -1;
  hourly.forEach(([t, ft], i) => {
    if (sfDayKey(t) === dayKey) { pts.push([sfFrac(t), ft]); last = i; }
  });
  // close the day with the next local midnight
  if (last >= 0 && hourly[last + 1]) pts.push([24, hourly[last + 1][1]]);
  if (pts.length < 6) return null;
  pts.sort((a, b) => a[0] - b[0]);
  const hilo = ((tides && tides.hilo) || []).filter(x => sfDayKey(x.t) === dayKey);
  const vals = pts.map(p => p[1]).concat(win ? win : []);
  const lo = Math.floor(Math.min(-1, ...vals) - 0.8), hi = Math.ceil(Math.max(6, ...vals) + 0.6);
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const x = f => pad.l + f / 24 * iw;
  const y = ft => pad.t + (hi - ft) / (hi - lo) * ih;
  const line = pts.map((p, i) => (i ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join(' ');
  const area = line + ` L${x(pts[pts.length - 1][0]).toFixed(1)} ${y(lo)} L${x(pts[0][0]).toFixed(1)} ${y(lo)} Z`;
  const s = sfSunFor(sun, dayKey);
  const dawn = s && s.firstLight ? sfFrac(s.firstLight) : null;
  const dusk = s && s.lastLight ? sfFrac(s.lastLight) : null;
  const isToday = dayKey === sfDayKey(new Date().toISOString());
  const nowF = isToday ? sfFrac(new Date().toISOString()) : null;
  const clipId = 'sfclip-' + Math.random().toString(36).slice(2, 8);
  const gridFt = [];
  for (let v = Math.ceil(lo / 2) * 2; v <= hi; v += 2) gridFt.push(v);
  const label = win
    ? `Tide at La Jolla on this day, with this break's best tide (${win[0]} to ${win[1]} ft) shaded`
    : 'Tide at La Jolla on this day';
  return (
    <div className="sf-tide" ref={ref}>
      <svg width={W} height={H} role="img" aria-label={label}>
        {dawn != null && <rect className="sf-tide-night" x={pad.l} y={pad.t} width={Math.max(0, x(dawn) - pad.l)} height={ih}/>}
        {dusk != null && <rect className="sf-tide-night" x={x(dusk)} y={pad.t} width={Math.max(0, x(24) - x(dusk))} height={ih}/>}
        {gridFt.map(v => (
          <g key={v}>
            <line className="sf-tide-grid" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)}/>
            <text className="sf-tide-ax" x={pad.l - 5} y={y(v) + 3.5} textAnchor="end">{v}</text>
          </g>
        ))}
        {win && <rect className="sf-tide-win" x={pad.l} width={iw} y={y(win[1])} height={Math.max(1, y(win[0]) - y(win[1]))}/>}
        <path className="sf-tide-area" d={area}/>
        <path className="sf-tide-line" d={line}/>
        {win && (
          <>
            <clipPath id={clipId}><rect x={pad.l} width={iw} y={y(win[1])} height={Math.max(1, y(win[0]) - y(win[1]))}/></clipPath>
            <path className="sf-tide-line-in" d={line} clipPath={`url(#${clipId})`}/>
          </>
        )}
        {(marks || []).map(f => <line key={f} className="sf-tide-mark" x1={x(f)} x2={x(f)} y1={y(lo)} y2={y(lo) - 4}/>)}
        {nowF != null && <line className="sf-tide-now" x1={x(nowF)} x2={x(nowF)} y1={pad.t} y2={y(lo)}/>}
        {hilo.map(p => {
          const f = sfFrac(p.t), px = x(f), py = y(p.ft);
          const up = p.type === 'H';
          const anchor = px < pad.l + 26 ? 'start' : px > W - pad.r - 26 ? 'end' : 'middle';
          return (
            <g key={p.t}>
              <circle className="sf-tide-dot" cx={px} cy={py} r="3"/>
              <text className="sf-tide-lbl" x={px} y={up ? py - 6 : py + 13} textAnchor={anchor}>
                {p.ft} ft {sfClock(p.t)}
              </text>
            </g>
          );
        })}
        {[0, 6, 12, 18].map(f => (
          <text key={f} className="sf-tide-ax" x={x(f) + (f === 0 ? 0 : 0)} y={H - 5} textAnchor={f === 0 ? 'start' : 'middle'}>
            {f === 0 ? '12a' : f === 12 ? '12p' : f < 12 ? f + 'a' : (f - 12) + 'p'}
          </text>
        ))}
        <text className="sf-tide-ax" x={W - pad.r} y={H - 5} textAnchor="end">ft MLLW</text>
      </svg>
    </div>
  );
}

// ── Conditions: sun, water temperature, tide ─────────────────────────────
function SurfConditions({ data, dayKey }) {
  const s = sfSunFor(data.sun, dayKey);
  const wt = data.waterTemp;
  const nwsWater = data.nws && data.nws.periods && data.nws.periods[0] && data.nws.periods[0].water;
  return (
    <section className="sf-cond" aria-label="Conditions">
      <div className="sf-cond-tiles">
        <div className="sf-tile"><span>First light</span><b>{s && s.firstLight ? sfLocal(s.firstLight, { hour: 'numeric', minute: '2-digit' }) : '—'}</b></div>
        <div className="sf-tile"><span>Sunrise</span><b>{s && s.sunrise ? sfLocal(s.sunrise, { hour: 'numeric', minute: '2-digit' }) : '—'}</b></div>
        <div className="sf-tile"><span>Sunset</span><b>{s && s.sunset ? sfLocal(s.sunset, { hour: 'numeric', minute: '2-digit' }) : '—'}</b></div>
        <div className="sf-tile" title={wt ? `CDIP buoy ${wt.station}, ${sfLocal(wt.t, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}>
          <span>Water</span>
          <b>{wt ? `${wt.f}°F` : nwsWater ? nwsWater.replace(' degrees', '°F') : '—'}</b>
          <i>{wt ? `${sfWetsuit(wt.f)} · buoy ${wt.station}` : nwsWater ? 'NWS' : ''}</i>
        </div>
      </div>
      <div className="sf-cond-tide">
        <div className="sf-sec-h">Tide · La Jolla</div>
        <SurfTide tides={data.tides} dayKey={dayKey} sun={data.sun} compact/>
      </div>
    </section>
  );
}

// ── Break map (Leaflet, lazy-loaded like the Charts page) ────────────────
let _sfLeaflet = null;
function sfEnsureLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (_sfLeaflet) return _sfLeaflet;
  _sfLeaflet = new Promise((resolve, reject) => {
    const el = document.getElementById('tt-leaflet-js');
    const src = (el && el.getAttribute('src')) || 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js';
    const s = document.createElement('script');
    s.src = src; s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.L);
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return _sfLeaflet;
}

const _sfMaps = {};   // cacheKey -> { el, map, layer, labels }: reused when the tab comes back
function SurfMap({ breaks, best, open, onPick, cap, cacheKey, camSpots }) {
  const box = useSfRef(null);
  const map = useSfRef(null);
  const layer = useSfRef(null);
  const labels = useSfRef(null);
  const placeRef = useSfRef(null);   // latest placeLabels (fresh breaks/best/open) for map events
  const [failed, setFailed] = useSfState(false);
  useSfEffect(() => {
    let alive = true;
    sfEnsureLeaflet().then(L => {
      if (!alive || !box.current || map.current) return;
      const c = cacheKey && _sfMaps[cacheKey];
      if (c) {
        box.current.appendChild(c.el);
        map.current = c.map; layer.current = c.layer; labels.current = c.labels;
        c.place = () => placeRef.current && placeRef.current();
        c.map.invalidateSize();
        c.map.fitBounds(breaks.map(b => [b.lat, b.lon]), { padding: [18, 18], animate: false });   // same view as a fresh map
        draw();
        return;
      }
      const el = document.createElement('div');
      el.className = 'sf-map-el';
      box.current.appendChild(el);
      const m = L.map(el, { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 16, attribution: 'Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap contributors',
      }).addTo(m);
      const fit = () => { m.invalidateSize(); m.fitBounds(breaks.map(b => [b.lat, b.lon]), { padding: [18, 18] }); };
      fit();
      setTimeout(fit, 250);   // the grid cell settles its height after first paint
      map.current = m;
      m.createPane('sfLabels').style.zIndex = 590;   // under the pins (600), over tiles
      layer.current = L.layerGroup().addTo(m);
      labels.current = L.layerGroup().addTo(m);
      const entry = { el, map: m, layer: layer.current, labels: labels.current, place: () => placeRef.current && placeRef.current() };
      m.on('zoomend moveend resize', () => entry.place());
      if (cacheKey) _sfMaps[cacheKey] = entry;
      draw();
    }).catch(() => { if (alive) setFailed(true); });
    return () => {
      alive = false;
      const c = cacheKey && _sfMaps[cacheKey];
      if (c && c.map === map.current) { c.place = null; if (c.el.parentNode) c.el.parentNode.removeChild(c.el); }
      else if (map.current) map.current.remove();
      map.current = null;
    };
  }, []);
  function draw() {
    const L = window.L;
    if (!L || !layer.current) return;
    layer.current.clearLayers();
    breaks.forEach(b => {
      const bw = best[b.id];
      const key = bw ? sfRateKey(bw.h.label) : 'none';
      const txt = bw ? (bw.h.faceFt[0] === bw.h.faceFt[1] ? bw.h.faceFt[0] : bw.h.faceFt[0] + '–' + bw.h.faceFt[1]) : '·';
      // Surfline-style: rating-coloured dots when zoomed out (so the coastline
      // stays legible), height pills (surf height in a rating pill) once zoomed
      // in. Redrawn on zoom.
      const z = (map.current && map.current.getZoom()) || 0;
      const hasCam = !!(camSpots && camSpots.has(b.id));
      const icon = (bw && z >= 11) ? L.divIcon({
        className: 'sf-pill-wrap',
        html: `<span class="sf-pill sf-c-${key}${b.defaults ? ' def' : ''}${open === b.id ? ' on' : ''}${hasCam ? ' cam' : ''}">${txt}${hasCam ? '<i class="sf-pill-cam" aria-hidden="true"></i>' : ''}</span>`,
        iconSize: [hasCam ? 52 : 38, 20], iconAnchor: [hasCam ? 26 : 19, 10],
      }) : L.divIcon({
        className: 'sf-pin-wrap',
        html: `<span class="sf-pin sf-pin-${key}${b.defaults ? ' def' : ''}${open === b.id ? ' on' : ''}${hasCam ? ' cam' : ''}"></span>`,
        iconSize: b.defaults ? [11, 11] : [16, 16], iconAnchor: b.defaults ? [5.5, 5.5] : [8, 8],
      });
      L.marker([b.lat, b.lon], { icon, title: b.name, keyboard: true, zIndexOffset: open === b.id ? 1000 : 0 })
        .bindTooltip(`<b>${b.name}</b> surf ${txt} ft${bw ? sfSetsTxt(bw.h, false) : ''}${bw ? ' · ' + sfTitle(bw.h.label) : ''}${hasCam ? ' · 📹 live cam' : ''}${b.defaults ? ' · default settings' : ''}`,
                     { direction: 'left', offset: [-8, 0], className: 'sf-tip' })
        .on('click', () => onPick(b.id))
        .addTo(layer.current);
    });
    placeLabels();
  }
  // Spot names next to the pins once zoomed in: tuned breaks from zoom 11, every
  // spot from 12. Greedy placement (right, left, above, below the pin) that
  // never covers a pin or another label; a name with no free spot is skipped
  // until the map is zoomed further in.
  function placeLabels() {
    const L = window.L, m = map.current;
    if (!L || !m || !labels.current) return;
    labels.current.clearLayers();
    const z = m.getZoom();
    if (z < 11) return;
    const size = m.getSize();
    const font = '600 12px ' + getComputedStyle(box.current).fontFamily;
    const ctx = (placeLabels.cv || (placeLabels.cv = document.createElement('canvas'))).getContext('2d');
    ctx.font = font;
    const pts = breaks.map(b => ({ b, p: m.latLngToContainerPoint([b.lat, b.lon]), r: best[b.id] ? 15 : (b.defaults ? 6.5 : 9) }))
      .filter(o => o.p.x > -60 && o.p.y > -30 && o.p.x < size.x + 60 && o.p.y < size.y + 30);
    const boxes = pts.map(o => ({ x0: o.p.x - o.r, y0: o.p.y - o.r, x1: o.p.x + o.r, y1: o.p.y + o.r }));
    // the zoom buttons and the tile credits are obstacles too
    const mr = box.current.getBoundingClientRect();
    box.current.querySelectorAll('.leaflet-control').forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.width) boxes.push({ x0: r.left - mr.left - 3, y0: r.top - mr.top - 3, x1: r.right - mr.left + 3, y1: r.bottom - mr.top + 3 });
    });
    const hit = (r, list) => list.some(q => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
    const rank = o => (o.b.id === open ? 0 : 10) + (o.b.defaults ? 5 : 0)
      - ['flat', 'poor', 'poor-fair', 'fair', 'fair-good', 'good'].indexOf(best[o.b.id] ? sfRateKey(best[o.b.id].h.label) : 'flat') / 10;
    const placed = [];
    pts.filter(o => z >= 12 || !o.b.defaults).sort((a, c) => rank(a) - rank(c)).forEach(o => {
      const w = Math.ceil(ctx.measureText(o.b.name).width) + 10, h = 18, { x, y } = o.p, g = o.r + 3;
      const spots = [[x + g, y - h / 2], [x - g - w, y - h / 2], [x - w / 2, y - g - h], [x - w / 2, y + g]];
      for (const [x0, y0] of spots) {
        const r = { x0, y0, x1: x0 + w, y1: y0 + h };
        if (r.x0 < 2 || r.y0 < 2 || r.x1 > size.x - 2 || r.y1 > size.y - 2) continue;
        if (hit(r, boxes) || hit(r, placed)) continue;
        placed.push({ x0: x0 - 2, y0: y0 - 2, x1: r.x1 + 2, y1: r.y1 + 2 });
        L.marker([o.b.lat, o.b.lon], {
          pane: 'sfLabels', keyboard: false, interactive: true,
          icon: L.divIcon({ className: 'sf-lbl-wrap', iconSize: [w, h], iconAnchor: [x - x0, y - y0],
                            html: `<span class="sf-lbl${o.b.defaults ? ' def' : ''}">${o.b.name.replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';')}</span>` }),
        }).on('click', () => onPick(o.b.id)).addTo(labels.current);
        break;
      }
    });
  }
  placeRef.current = draw;   // map zoom/move re-runs draw() (dot vs pill by zoom) + its placeLabels()
  useSfEffect(() => { draw(); }, [breaks, best, open, camSpots]);
  if (failed) return null;
  return (
    <section className="sf-map-wrap" aria-label="Map of surf breaks">
      <div className="sf-map" ref={box}/>
      <div className="sf-map-cap">{cap || "Colour = best rating today. Tap a spot."}</div>
    </section>
  );
}

// ── 7-day strip: rating bar + height bar per 3 h step ────────────────────
// Each strip is scaled to its own break's biggest day (at least 6 ft), the way
// Surfline scales per spot; the top line is labelled so sizes stay readable.
function SurfStrip({ b, days, dayKey, sun, onDay }) {
  const keys = days.map(d => d.key);
  let top = 0;
  b.hours.forEach(h => { if (keys.indexOf(sfDayKey(h.t)) >= 0 && h.faceFt[1] > top) top = h.faceFt[1]; });
  const scaleFt = Math.max(6, Math.ceil(top / 2) * 2);
  return (
    <div className="sf-strip" role="group" aria-label={`${b.name}, 7-day outlook`}>
      {days.map(d => {
        const steps = b.hours.filter(h => sfDayKey(h.t) === d.key);
        return (
          <button key={d.key} type="button" className={`sf-sday${d.key === dayKey ? ' on' : ''}`}
                  onClick={e => { e.stopPropagation(); onDay(d.key); }}
                  aria-label={`${d.label}: surf up to ${Math.max(0, ...steps.map(h => h.faceFt[1]))} ft`}>
            <span className="sf-sday-lbl">{d.wd}<span className="sf-sday-n"> {d.dn}</span></span>
            <span className="sf-bars">
              {steps.map(h => {
                const night = !sfIsDay(h.t, sun);
                // faceMidFt (round 8) is the unrounded mid face; older files fall back to the band mid
                const mid = h.faceMidFt != null ? h.faceMidFt : (h.faceFt[0] + h.faceFt[1]) / 2;
                const pMid = Math.min(100, mid / scaleFt * 100);
                const pHi = Math.min(100, h.faceFt[1] / scaleFt * 100);
                const key = sfRateKey(h.label);
                return (
                  <span key={h.t} className={`sf-bar${night ? ' night' : ''}`}
                        title={`${sfLocal(h.t, { weekday: 'short', hour: 'numeric' })} · ${h.faceFt[0]}–${h.faceFt[1]} ft${sfSetsTxt(h, false)} · ${sfTitle(h.label)}${h.windKt != null ? ` · wind ${h.windKt} kt ${h.windType}` : ''}`}>
                    <span className={`sf-bar-hi sf-c-${key}`} style={{ height: pHi + '%' }}/>
                    <span className={`sf-bar-mid sf-c-${key}`} style={{ height: Math.max(pMid, mid > 0 ? 3 : 0) + '%' }}/>
                  </span>
                );
              })}
            </span>
            <span className="sf-rbar">
              {steps.map(h => <span key={h.t} className={`sf-c-${sfRateKey(h.label)}${sfIsDay(h.t, sun) ? '' : ' night'}`}/>)}
            </span>
          </button>
        );
      })}
      <span className="sf-strip-scale" aria-hidden="true">bars to {scaleFt} ft</span>
    </div>
  );
}

function SurfSlot({ h, label, def }) {
  if (!h) return <div className="sf-slot sf-slot-empty"><span className="sf-slot-lbl">{label}</span>—</div>;
  const [lo, hi] = h.faceFt;
  return (
    <div className="sf-slot">
      <span className="sf-slot-lbl">{label}</span>
      <span className="sf-face" title="Surf height: breaking wave face at the beach">{lo === hi ? lo : `${lo}–${hi}`}<small> ft</small>
        {h.energyKj != null && <em className="sf-kj" title="Wave energy at the model point, kJ (Surf-forecast.com scale: about 100 small, 200–1000 punchy)">{h.energyKj} kJ</em>}
      </span>
      <span className="sf-band">{sfBand(lo, hi)}{sfSets(h) != null && <span className="sf-sets"> · sets to {sfSets(h)} ft</span>}</span>
      <span className={sfRatingClass(h.label)}>{sfTitle(h.label)}{h.faded ? ' · wind' : ''}</span>
      {def && <span className="sf-def-tag" title="Generic break settings, not tuned for this spot; rating capped at Fair">default settings</span>}
    </div>
  );
}

function SurfBest({ bw, isToday, dayLabel }) {
  if (!bw) return null;
  const h = bw.h;
  const when = `${sfFracClock(bw.from)}–${sfFracClock(bw.to)}`.replace(/ AM–(\d[\d:]*) AM/, '–$1 AM').replace(/ PM–(\d[\d:]*) PM/, '–$1 PM');
  if (h.score < 0.5) {
    return <div className="sf-best sf-best-none"><b>{isToday ? 'Best window today' : `Best window ${dayLabel}`}:</b> none. Flat or near flat all day.</div>;
  }
  return (
    <div className={`sf-best sf-best-${sfRateKey(h.label)}`}>
      <span className="sf-best-k">{isToday ? 'Best window today' : `Best window ${dayLabel}`}</span>
      <span className="sf-best-t">{when}</span>
      <span className="sf-best-d">
        {h.faceFt[0]}–{h.faceFt[1]} ft{sfSetsTxt(h, false)} · <b>{sfTitle(h.label)}</b>
        {h.windKt != null ? ` · ${h.windKt} kt ${h.windType}` : ''}
        {h.tideFt != null ? ` · tide ${h.tideFt} ft` : ''}
      </span>
    </div>
  );
}

// Render children once the placeholder comes within ~1.5 screens of the viewport (or after 2.5 s).
function SfLazy({ minHeight, children }) {
  const ref = useSfRef(null);
  const [on, setOn] = useSfState(typeof IntersectionObserver === 'undefined');
  useSfEffect(() => {
    if (on || !ref.current) return undefined;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setOn(true); io.disconnect(); } }, { rootMargin: '1200px 0px' });
    io.observe(ref.current);
    const t = setTimeout(() => setOn(true), 2500);   // never leave a strip unrendered (hidden tabs pause the observer)
    return () => { io.disconnect(); clearTimeout(t); };
  }, [on]);
  return on ? children : <div ref={ref} style={{ minHeight }} aria-hidden="true"/>;
}

const SurfBreakRow = React.memo(SurfBreakRowInner, (a, b) => {
  for (const k in a) if (k !== 'navigate' && a[k] !== b[k]) return false;
  return true;
});
function SurfBreakRowInner({ b, days, dayKey, dayLabel, data, sun, tides, buoy, bw, open, onToggle, onDay, fav, onFav, navigate }) {
  const am = sfPick(b.hours, dayKey, 7);
  const pm = sfPick(b.hours, dayKey, 13);
  const ref = am || pm;
  const steps = b.hours.filter(h => sfDayKey(h.t) === dayKey);
  const isToday = days[0] && days[0].key === dayKey;
  return (
    <li className={`sf-break${open ? ' open' : ''}`} id={`sf-${b.id}`}>
      <button className="sf-break-head" onClick={() => onToggle(b.id)} aria-expanded={open}>
        <span className="sf-break-name">{b.name}
          <i>{b.type === 'reef' ? 'reef' : 'beach'} · faces {sfDir(b.shoreNormal)}</i>
        </span>
        <SurfSlot h={am} label="Morning" def={b.defaults}/>
        <SurfSlot h={pm} label="Afternoon" def={b.defaults}/>
        <span className="sf-chev" aria-hidden="true">{open ? '–' : '+'}</span>
      </button>
      {b.note && <div className="sf-note" role="note">{b.note}</div>}
      <div className="sf-break-glance">
        <SurfBest bw={bw} isToday={isToday} dayLabel={dayLabel}/>
        <SfLazy minHeight={74}><SurfStrip b={b} days={days} dayKey={dayKey} sun={sun} onDay={onDay}/></SfLazy>
      </div>
      {ref && (
        <div className="sf-break-sub">
          <span className="sf-sub-i"><SurfMetricIcon k="swell"/>{(ref.hsM * SF_FT).toFixed(1)} ft {Math.round(ref.tpS)} s {sfDir(ref.dpDeg)}</span>
          {(am && am.windKt != null) || (pm && pm.windKt != null) ? (
            <span className="sf-sub-i"><SurfMetricIcon k="wind"/>
              {am && am.windKt != null ? `AM ${am.windKt} ${am.windType}` : ''}
              {am && am.windKt != null && pm && pm.windKt != null ? ' · ' : ''}
              {pm && pm.windKt != null ? `PM ${pm.windKt} ${pm.windType}` : ''}
            </span>
          ) : null}
          {ref.conf !== 'high' ? <span className="sf-sub-i sf-sub-note">{ref.conf} confidence</span> : null}
          {ref.modelsDisagree ? <span className="sf-sub-i sf-sub-note">models disagree</span> : null}
        </div>
      )}
      {open && (
        <div className="sf-detail">
          {data && <SurfDiscussion b={b} data={data} days={days} compact/>}
          <div className="sf-actions">
            {onFav && <SurfStar on={fav} onClick={() => onFav(b.id)} name={b.name}/>}
            {navigate && <a className="sf-go" {...sfLinkProps(navigate, { sub: 'break', spot: b.id })}>Open {b.name} →</a>}
          </div>
          <div className="sf-detail-tide">
            <div className="sf-sec-h">Tide · best for this break {b.tideWindow ? `${b.tideWindow[0]} to ${b.tideWindow[1]} ft` : ''}</div>
            <SurfTide tides={tides} dayKey={dayKey} sun={sun} win={b.tideWindow} marks={steps.map(h => sfFrac(h.t))}/>
          </div>
          <div className="sf-steps" role="table" aria-label={`${b.name} by time of day`}>
            <div className="sf-step sf-step-h" role="row">
              <span>Time</span><span>Surf</span><span className="sf-nocase">kJ</span><span>Wind</span><span>Tide</span><span>Rating</span>
            </div>
            {steps.map(h => (
              <div key={h.t} className={`sf-step${sfIsDay(h.t, sun) ? '' : ' night'}`} role="row">
                <span>{sfClock(h.t)}</span>
                <span>{h.faceFt[0]}–{h.faceFt[1]} ft{sfSets(h) != null && <small className="sf-sets"> · sets {sfSets(h)}</small>}</span>
                <span>{h.energyKj != null ? h.energyKj : '—'}</span>
                <span>{h.windKt == null ? '—' : `${h.windKt} kt ${sfDir(h.windFrom)}`}</span>
                <span>{h.tideFt == null ? '—' : h.tideFt}</span>
                <span className={sfRatingClass(h.label)}>{h.score.toFixed(1)}</span>
              </div>
            ))}
          </div>
          {b.defaults && (
            <div className="sf-def-box">
              <b>Default settings.</b> This spot uses the same wave model as the main breaks, but with generic
              settings: its break type is a guess, any tide is scored the same, and its swell window
              ({b.swellWindow ? `${Math.round(((b.swellWindow[0] % 360) + 360) % 360)}° to ${Math.round(((b.swellWindow[1] % 360) + 360) % 360)}°` : 'generic'}) comes from the
              direction the beach faces. Its rating is capped at Fair until the spot is tuned against observations.
            </div>
          )}
          <div className="sf-detail-notes">
            MOP point {b.mop} at {b.mopDepthM} m, beach faces {Math.round(b.shoreNormal)}°.
            {b.swellWindow ? ` Works best on swell from ${b.swellWindow[0]}° to ${b.swellWindow[1]}°.` : ''}
            {ref && ref.kgM ? ` Model breaker-height check: Hb ${ref.hbM.toFixed(1)} m (Komar–Gaughan ${ref.kgM.toFixed(1)} m), an internal step, not the surf height shown.` : ''}
            {buoy ? ` Nearest buoy (CDIP ${buoy.station}) now, wave height offshore (not surf height): ${buoy.hsFt} ft @ ${Math.round(buoy.tpS)} s from ${sfDir(buoy.dpDeg)}, ${sfLocal(buoy.t, { hour: 'numeric', minute: '2-digit' })}.` : ''}
            {' '}Energy: ~100 kJ small, 200–1000 kJ punchy.
          </div>
        </div>
      )}
    </li>
  );
}

function SurfNws({ nws }) {
  if (!nws || !nws.periods || !nws.periods.length) return null;
  const p = nws.periods[0];
  return (
    <section className="sf-nws" aria-label="National Weather Service surf zone forecast">
      <div className="sf-nws-h">NWS Surf Zone Forecast · San Diego County</div>
      {nws.headlines && nws.headlines.length > 0 && (
        <ul className="sf-nws-heads">{nws.headlines.map(h => <li key={h}>{h}</li>)}</ul>
      )}
      <div className="sf-nws-row">
        <span><b>{p.name}</b></span>
        {p.ripRisk && <span>Rip current risk: <b className={/high/i.test(p.ripRisk) ? 'sf-hi' : ''}>{p.ripRisk}</b></span>}
        {p.surf && <span>Surf: {p.surf}</span>}
        {p.water && <span>Water {p.water}</span>}
      </div>
      <div className="sf-nws-src">NWS{nws.issued ? ` · ${sfLocal(nws.issued, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</div>
    </section>
  );
}

function SurfLegend({ note }) {
  return (
    <div className="sf-legend" aria-label="Rating colours">
      {['FLAT', 'POOR', 'POOR–FAIR', 'FAIR', 'FAIR–GOOD'].map(l => (
        <span key={l}><i className={`sf-c-${sfRateKey(l)}`}/>{sfTitle(l)}</span>
      ))}
      <span className="sf-legend-note">{note || 'Bars: surf (face) height per 3 h · faded = dark'}</span>
    </div>
  );
}


// ════════════════════════════════════════════════════════════════════════
// Surftracker: the discreet surf mode of the site (/sd/surf/*). Its own
// header, nav (Report · Forecast · Map · Cams) and footer, with a way back to
// Tunatracker. Reached only from a quiet link on Charts and in the footer.
// ════════════════════════════════════════════════════════════════════════

function sfPath(params) {
  const fn = window.ttPathFromRoute;
  return fn ? fn('surf', params || {}) : '/sd/surf';
}
// <a> props for in-app links: real hrefs (open in new tab, crawlable), SPA nav on click.
function sfLinkProps(navigate, params) {
  return {
    href: sfPath(params),
    onClick: e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
      e.preventDefault();
      navigate('surf', params);
    },
  };
}

function SurfWave({ size }) {
  const z = size || 22;
  return (
    <svg width={z} height={z} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 15c2.2 0 3.3-1.6 4.5-3.4C8 9.3 9.6 6.5 13.4 6.5c3.1 0 5 2 5 4.3 0 1.8-1.3 3-2.9 3-1.2 0-2.1-.8-2.1-1.9"
            fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
      <path d="M2 19.5c1.7 0 2.6-.9 3.8-.9s2.1.9 3.8.9 2.6-.9 3.8-.9 2.1.9 3.8.9 2.6-.9 3.8-.9"
            fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
    </svg>
  );
}

function SurftrackerHeader({ sub, navigate }) {
  const tabs = [['report', 'Report'], ['forecast', 'Forecast'], ['map', 'Map'], ['cams', 'Cams'], ['buoys', 'Buoys']];
  const active = sub === 'break' ? 'forecast' : sub;
  return (
    <header className="st-header">
      <div className="st-head-inner">
        <a className="st-brand" {...sfLinkProps(navigate, { sub: 'report' })} aria-label="Surftracker home">
          <span className="st-brand-mark"><SurfWave size={22}/></span>
          <span className="st-brand-text">Surftracker<small>San Diego</small></span>
        </a>
        {/* Paddling lives in Paddletracker (web/paddle-mode.jsx, /sd/paddle). */}
        <a className="st-paddle-link" href="/sd/paddle"
           onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; e.preventDefault(); navigate('paddle', { sub: 'home' }); }}>Paddletracker</a>
        <nav className="st-nav" aria-label="Surftracker">
          {tabs.map(([id, label]) => (
            <a key={id} className={`st-tab${active === id ? ' on' : ''}`} aria-current={active === id ? 'page' : undefined}
               {...sfLinkProps(navigate, { sub: id })}>{label}</a>
          ))}
        </nav>
        <a className="st-back" href="/sd/today" aria-label="Back to Tunatracker"
           onClick={e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate('today'); }}>
          <span aria-hidden="true">←</span><span className="st-back-l"> Tunatracker</span>
        </a>
      </div>
    </header>
  );
}

function SurftrackerFooter({ navigate }) {
  return (
    <footer className="st-footer">
      <div className="st-foot-inner">
        <span><b>Surftracker</b> · free, no ads.</span>
        <span className="st-foot-links">
          <a href="/sd/today" onClick={e => { e.preventDefault(); navigate('today'); }}>← Back to Tunatracker</a>
          <span aria-hidden="true">·</span>
          <a href="/privacy/">Privacy</a>
        </span>
      </div>
    </footer>
  );
}
window.SurftrackerHeader = SurftrackerHeader;
window.SurftrackerFooter = SurftrackerFooter;

// ── favourites ("My spots"), per viewer, in this browser only ───────────
const SF_FAV_KEY = 'tt_surf_favs';
function useSurfFavs() {
  const [favs, setFavs] = useSfState(() => {
    try { const v = JSON.parse(localStorage.getItem(SF_FAV_KEY) || '[]'); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  });
  const toggle = React.useCallback(id => setFavs(f => {
    const next = f.indexOf(id) >= 0 ? f.filter(x => x !== id) : f.concat([id]);
    try { localStorage.setItem(SF_FAV_KEY, JSON.stringify(next)); } catch (e) {}
    return next;
  }), []);
  return [favs, toggle];
}
function SurfStar({ on, onClick, name, compact }) {
  return (
    <button type="button" className={`sf-star${on ? ' on' : ''}${compact ? ' compact' : ''}`} aria-pressed={!!on}
            aria-label={on ? `Remove ${name} from my spots` : `Add ${name} to my spots`}
            onClick={e => { e.stopPropagation(); e.preventDefault(); onClick(); }}>
      <span aria-hidden="true">{on ? '★' : '☆'}</span>{compact ? null : (on ? ' My spot' : ' Add to my spots')}
    </button>
  );
}

// ── shared data: main breaks + county spots, day list ─────────────────
function useSurfAll() {
  const { data, error } = useSurfData();
  const extra = useSurfSpots();
  const base = useSfMemo(() => (data ? data.breaks.map(b => Object.assign({}, b, { area: sfArea(b.lat), key: true })) : []), [data]);
  const more = useSfMemo(() => ((extra && extra.spots) || []).map(b => Object.assign({}, b, { area: b.area || sfArea(b.lat) })), [extra]);
  const all = useSfMemo(() => {
    const have = {};
    base.forEach(b => { have[b.id] = 1; });
    return base.concat(more.filter(b => !have[b.id])).sort((a, b) => b.lat - a.lat);
  }, [base, more]);
  const days = useSfMemo(() => {
    if (!data || !data.breaks[0]) return [];
    const now = Date.now() - 3 * 3600000;
    const keys = [];
    data.breaks[0].hours.forEach(h => {
      if (Date.parse(h.t) < now) return;
      const k = sfDayKey(h.t);
      if (keys.indexOf(k) < 0) keys.push(k);
    });
    return keys.map(k => {
      const h = data.breaks[0].hours.find(x => sfDayKey(x.t) === k);
      return { key: k, label: sfLocal(h.t, { weekday: 'short', month: 'short', day: 'numeric' }),
               dn: sfLocal(h.t, { day: 'numeric' }), wd: sfLocal(h.t, { weekday: 'short' }) };
    });
  }, [data]);
  return { data, error, extra, all, days };
}

function sfWetsuit(f) {
  if (f == null) return null;
  if (f >= 72) return 'Boardshorts or a spring suit';
  if (f >= 66) return 'Spring suit or 2 mm';
  if (f >= 61) return '3/2 full suit';
  if (f >= 56) return '4/3 full suit';
  return '5/4 with booties';
}

// Seasonal water-temp context: current reading vs the San Diego monthly average
// (La Jolla / Scripps climatology, °F). A reading well below normal flags
// upwelling — colder, often cleaner water. Live reading always takes priority.
const SF_WATER_CLIMO = [58, 58, 59, 60, 62, 65, 68, 70, 70, 66, 62, 59];
const SF_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function sfWaterContext(f) {
  if (f == null) return null;
  const mo = new Date().getMonth();
  const d = Math.round(f - SF_WATER_CLIMO[mo]);
  if (Math.abs(d) <= 1) return `≈ ${SF_MON[mo]} normal`;
  return `${Math.abs(d)}° ${d > 0 ? 'above' : 'below'} ${SF_MON[mo]} normal`;
}

// The step nearest to now (within ~1.5 h) and the one after it.
function sfNowNext(hours) {
  const t = Date.now();
  let i = -1, best = 1e15;
  hours.forEach((h, k) => { const d = Math.abs(Date.parse(h.t) - t); if (d < best) { best = d; i = k; } });
  if (i < 0 || best > 1.6 * 3600000) return [null, null];
  return [hours[i], hours[i + 1] || null];
}

function sfIsDarkNow(sun) {
  return !sfIsDay(new Date().toISOString(), sun);
}

function SurfAreaChips({ value, onChange, counts, withKey, total }) {
  const opts = (withKey ? [['key', 'Main breaks']] : []).concat(SF_AREAS.map(a => [a[1], a[1]]), [['all', 'All']]);
  return (
    <div className="sf-areas" role="tablist" aria-label="Area">
      {opts.map(([id, lbl]) => (
        <button key={id} type="button" role="tab" aria-selected={value === id} className={`sf-area${value === id ? ' on' : ''}`}
                onClick={() => onChange(id)}>
          {lbl}{counts ? <span className="sf-area-n"> {id === 'all' ? total : id === 'key' ? counts.key : (counts[id] || 0)}</span> : null}
        </button>
      ))}
    </div>
  );
}
function sfInArea(b, area) { return area === 'all' || (area === 'key' ? b.key : b.area === area); }
function sfCounts(all) {
  const c = { key: 0 };
  all.forEach(b => { c[b.area] = (c[b.area] || 0) + 1; if (b.key) c.key += 1; });
  return c;
}

function SurfTopBar({ title, data, children, chip }) {
  const ageH = (Date.now() - Date.parse(data.generatedAt)) / 3600000;
  const stale = ageH > (data.staleAfterHours || SF_STALE_H);
  return (
    <React.Fragment>
      <div className="sf-top">
        <h1 className="sf-title">{title}</h1>
        {chip !== false && <span className="sf-chip">{chip || 'Model forecast'}</span>}
        <span className="sf-muted">Updated {sfLocal(data.generatedAt, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
        {children}
      </div>
      {stale && <p className="sf-stale">Forecast is {Math.round(ageH)} h old.</p>}
      {sfWindNote(data) && <p className="sf-stale sf-windnote">{sfWindNote(data)}</p>}
    </React.Fragment>
  );
}

function SurfDays({ days, day, setDay }) {
  return (
    <div className="sf-days" role="tablist" aria-label="Day">
      {days.map(d => (
        <button key={d.key} role="tab" aria-selected={day === d.key}
                className={`sf-day${day === d.key ? ' on' : ''}`} onClick={() => setDay(d.key)}>{d.label}</button>
      ))}
    </div>
  );
}

// ── Report: where to surf now, my spots, conditions ─────────────────────
// "Best sessions this week": scan every break × every daylight day, take each
// break's best window, and surface the standout sessions across the whole region
// — the cross-spot optimisation a single-spot page can't do. Deduped to one per
// break and at most two per day so it reads as varied options, best first.
function sfBestSessions(all, days, sun) {
  if (!all || !all.length || !days || !days.length) return [];
  const cands = [];
  all.forEach(b => days.forEach(d => {
    const bw = sfBestWindow(b.hours, d.key, sun);
    if (bw && bw.h.score != null && bw.h.score >= 2.5)
      cands.push({ b, d, bw, score: bw.h.score,
        ft: bw.h.faceMidFt != null ? bw.h.faceMidFt : (bw.h.faceFt[0] + bw.h.faceFt[1]) / 2 });
  }));
  cands.sort((x, y) => y.score - x.score || y.ft - x.ft);
  const out = [], usedBreak = new Set(), perDay = {};
  for (const c of cands) {
    if (usedBreak.has(c.b.id) || (perDay[c.d.key] || 0) >= 2) continue;
    out.push(c); usedBreak.add(c.b.id); perDay[c.d.key] = (perDay[c.d.key] || 0) + 1;
    if (out.length >= 4) break;
  }
  return out;
}

function SurfBestSessions({ all, days, sun, navigate }) {
  const best = sfBestSessions(all, days, sun);
  if (best.length < 2) return null;
  return (
    <section className="st-sec st-sessions">
      <h2 className="st-h2">Best sessions this week</h2>
      <p className="st-sessions-sub">We scanned every break and every daylight hour — here’s where and when to paddle out.</p>
      <div className="st-sessions-list">
        {best.map(({ b, d, bw }) => {
          const h = bw.h;
          return (
            <a key={b.id + d.key} className={`st-session st-session-${sfRateKey(h.label)}`} {...sfLinkProps(navigate, { sub: 'break', spot: b.id })}>
              <span className="st-session-when"><b>{d.wd}</b> {sfFracClock(bw.from)}–{sfFracClock(bw.to)}</span>
              <span className="st-session-spot">{b.name} →</span>
              <span className="st-session-cond">{h.faceFt[0]}–{h.faceFt[1]} ft{sfSets(h) != null ? ` · sets ${sfSets(h)}` : ''} · <span className={sfRatingClass(h.label)}>{sfTitle(h.label)}</span>{h.windKt != null ? ` · ${h.windKt} kt ${h.windType}` : ''}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}

function SurfReport({ ctx, navigate, favs, toggleFav }) {
  const { data, all, days, extra } = ctx;
  const [area, setArea] = useSfState('all');
  const [more, setMore] = useSfState(false);
  const today = days[0] ? days[0].key : null;
  const dark = sfIsDarkNow(data.sun);
  // After dark, rank by tomorrow's best daylight window instead of "now".
  const tomorrow = days[1] ? days[1].key : null;
  const rows = all.filter(b => sfInArea(b, area)).map(b => {
    const [now, next] = sfNowNext(b.hours);
    const bwToday = today ? sfBestWindow(b.hours, today, data.sun) : null;
    const bwTom = tomorrow ? sfBestWindow(b.hours, tomorrow, data.sun) : null;
    const rankBy = dark ? (bwTom ? bwTom.h.score : -1)
      : Math.max(now ? now.score : -1, next ? next.score - 0.05 : -1);
    return { b, now, next, bw: dark ? bwTom : bwToday, rankBy };
  }).sort((x, y) => y.rankBy - x.rankBy || y.b.lat - x.b.lat);
  const shown = more ? rows : rows.slice(0, 12);
  const mine = favs.map(id => all.find(b => b.id === id)).filter(Boolean);
  const counts = sfCounts(all);
  return (
    <div className="sf-wrap">
      <SurfTopBar title="Surf report" data={data}/>
      {window.SurfAutoReport && <window.SurfAutoReport/>}
      <SurfEssentials data={data} region nowLabel="now"/>
      <SurfNws nws={data.nws}/>
      {window.SurfNwsNotes && <window.SurfNwsNotes notes={data.nwsNotes}/>}
      {rows[0] && rows[0].rankBy >= 0.5 && (() => {
        const top = rows[0];
        const h = dark ? (top.bw && top.bw.h) : top.now;
        const bw = top.bw;
        return (
          <section className="st-sec st-call" aria-label={dark ? "Tomorrow's call" : "Today's call"}>
            <h2 className="st-h2">{dark ? "Tomorrow's call" : "Today's call"}</h2>
            <a className="st-callcard" {...sfLinkProps(navigate, { sub: 'break', spot: top.b.id })}>
              <div className="st-callcard-head">
                <span className="st-callcard-name">{top.b.name}</span>
                <span className="st-callcard-go" aria-hidden="true">→</span>
              </div>
              {h && (
                <div className="st-now-hero st-callcard-hero">
                  <span className={`st-now-rate rate-${sfRateKey(h.label)}`}>{sfTitle(h.label)}</span>
                  <span className="st-now-size">{h.faceFt[0] === h.faceFt[1] ? h.faceFt[0] : `${h.faceFt[0]}–${h.faceFt[1]}`}<small> ft</small></span>
                  {h.windType && <span className="st-now-wind">{h.windType}</span>}
                </div>
              )}
              <span className="st-callcard-meta">{top.b.area}
                {bw && bw.h.score >= 0.5 ? ` · best window ${sfFracClock(bw.from)}–${sfFracClock(bw.to)}` : ''}</span>
            </a>
            <SurfDiscussion b={top.b} data={data} days={days} compact/>
          </section>
        );
      })()}
      <SurfBestSessions all={all} days={days} sun={data.sun} navigate={navigate}/>

      {mine.length > 0 && (
        <section className="st-sec" aria-label="My spots">
          <h2 className="st-h2">My spots</h2>
          <div className="st-cards">
            {mine.map(b => {
              const [now] = sfNowNext(b.hours);
              const bw = today ? sfBestWindow(b.hours, today, data.sun) : null;
              const h = now || (bw && bw.h);
              return (
                <a key={b.id} className={`st-card st-card-${h ? sfRateKey(h.label) : 'none'}`} {...sfLinkProps(navigate, { sub: 'break', spot: b.id })}>
                  <span className="st-card-name">{b.name}</span>
                  <span className="st-card-h" title="Surf height: breaking wave face at the beach">{h ? `${h.faceFt[0]}–${h.faceFt[1]}` : '—'}<small> ft</small>{sfSets(h) != null && <small className="st-sets">sets to {sfSets(h)} ft</small>}</span>
                  <span className={h ? sfRatingClass(h.label) : 'sf-rate'}>{h ? sfTitle(h.label) : '—'}</span>
                  {h && <SurfEssentials data={data} h={h} compact/>}
                  {bw && bw.h.score >= 0.5 && <span className="st-card-bw">Best {sfFracClock(bw.from)}–{sfFracClock(bw.to)}</span>}
                </a>
              );
            })}
          </div>
        </section>
      )}

      <section className="st-sec" aria-labelledby="st-now-h">
        <div className="st-sec-head">
          <h2 className="st-h2" id="st-now-h">{dark ? 'Best bets for tomorrow' : 'Where to surf now'}</h2>
          <span className="sf-muted">{dark
            ? `By best daylight window ${days[1] ? days[1].wd : 'tomorrow'}`
            : 'By rating, now and next 3 h'}</span>
        </div>
        {extra && <SurfAreaChips value={area} onChange={id => { setArea(id); setMore(false); }} counts={counts} total={all.length}/>}
        <ol className="st-rank">
          {shown.map(({ b, now, next, bw }, i) => {
            const h = dark ? (bw && bw.h) : now;
            return (
              <li key={b.id} className="st-rank-row">
                <a className="st-rank-link" {...sfLinkProps(navigate, { sub: 'break', spot: b.id })}>
                  <span className="st-rank-n">{i + 1}</span>
                  <span className="st-rank-name">{b.name}
                    <i>{b.area}{b.defaults ? <em className="sf-def"> · default settings</em> : null}</i>
                  </span>
                  <span className="st-rank-h" title="Surf height: breaking wave face at the beach">{h ? `${h.faceFt[0]}–${h.faceFt[1]}` : '—'}<small> ft</small>{sfSets(h) != null && <small className="st-sets">sets to {sfSets(h)} ft</small>}</span>
                  <span className="st-rank-r">
                    {h ? <span className={sfRatingClass(h.label)}>{sfTitle(h.label)}</span> : '—'}
                    {!dark && next && h && sfRateKey(next.label) !== sfRateKey(h.label)
                      ? <small className="st-rank-next">→ {sfTitle(next.label)}</small> : null}
                  </span>
                  <span className="st-rank-w">{h ? <SurfEssentials data={data} h={h} compact="ws"/> : ''}
                    {!dark && bw && bw.h.score >= 0.5 ? <small>Best {sfFracClock(bw.from)}–{sfFracClock(bw.to)}</small> : null}
                    {dark && bw ? <small>{sfFracClock(bw.from)}–{sfFracClock(bw.to)}</small> : null}
                  </span>
                </a>
                <SurfStar on={favs.indexOf(b.id) >= 0} onClick={() => toggleFav(b.id)} name={b.name} compact/>
              </li>
            );
          })}
        </ol>
        {rows.length > 12 && (
          <button type="button" className="st-more" onClick={() => setMore(!more)}>
            {more ? 'Show top 12' : `Show all ${rows.length} spots`}
          </button>
        )}
      </section>

      {today && (
        <section className="st-sec" aria-label="Today's conditions">
          <h2 className="st-h2">Today</h2>
          <SurfConditions data={data} dayKey={today}/>
        </section>
      )}
      <SurfAbout data={data} extra={extra}/>
    </div>
  );
}

// ── Forecast: day tabs + every break with its 7-day strip ───────────────
function SurfForecastPage({ ctx, navigate, favs, toggleFav }) {
  const { data, all, days, extra } = ctx;
  const [day, setDay] = useSfState(null);
  const [open, setOpen] = useSfState(null);
  const [area, setArea] = useSfState('key');
  const toggleOpen = React.useCallback(id => setOpen(o => (o === id ? null : id)), []);
  useSfEffect(() => { if (!day && days.length) setDay(days[0].key); }, [days]);
  const best = useSfMemo(() => {
    const out = {};
    if (day) all.forEach(b => { out[b.id] = sfBestWindow(b.hours, day, data.sun); });
    return out;
  }, [all, day]);
  const { cams } = useSurfCams();
  const camSpots = useSfMemo(() => {
    const s = new Set();
    (cams || []).forEach(c => (c.covers || []).forEach(id => s.add(id)));
    return s;
  }, [cams]);
  const dayObj = days.find(d => d.key === day);
  const [q, setQ] = useSfState('');
  const ql = q.trim().toLowerCase();
  const shown = ql
    ? all.filter(b => b.name.toLowerCase().includes(ql) || (b.area || '').toLowerCase().includes(ql))
    : all.filter(b => sfInArea(b, area));
  const pick = id => {
    const b = all.find(x => x.id === id);
    if (b && !sfInArea(b, area)) setArea(b.area);
    setOpen(id);
    setTimeout(() => { const el = document.getElementById('sf-' + id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 30);
  };
  return (
    <div className="sf-wrap">
      <SurfTopBar title="Surf forecast" data={data}/>
      {window.SurfAutoOutlook && <window.SurfAutoOutlook/>}
      <SurfDays days={days} day={day} setDay={setDay}/>
      {day && (
        <div className="sf-overview">
          <SurfConditions data={data} dayKey={day}/>
          <SurfMap breaks={all} best={best} open={open} onPick={pick} cacheKey="forecast" camSpots={camSpots}/>
        </div>
      )}
      <div className="sf-search">
        <span className="sf-search-ico" aria-hidden="true">🔍</span>
        <input type="search" className="sf-search-in" value={q} onChange={e => { setQ(e.target.value); setOpen(null); }}
               placeholder={`Search ${all.length} spots…`} aria-label="Search surf spots by name"/>
        {ql && <button type="button" className="sf-search-x" onClick={() => setQ('')} aria-label="Clear search">✕</button>}
      </div>
      {extra && !ql && <SurfAreaChips value={area} onChange={id => { setArea(id); setOpen(null); }} counts={sfCounts(all)} withKey total={all.length}/>}
      <SurfLegend/>
      {ql && <p className="sf-search-n">{shown.length} {shown.length === 1 ? 'spot' : 'spots'} matching “{q.trim()}”</p>}
      <ul className="sf-list">
        {shown.map(b => (
          <SurfBreakRow key={b.id} b={b} days={days} dayKey={day} dayLabel={dayObj ? dayObj.wd : ''}
                        data={data} sun={data.sun} tides={data.tides} buoy={data.buoys && data.buoys[b.buoy]}
                        bw={best[b.id]} open={open === b.id}
                        onToggle={toggleOpen} onDay={setDay}
                        fav={favs.indexOf(b.id) >= 0} onFav={toggleFav} navigate={navigate}/>
        ))}
        {ql && shown.length === 0 && <li className="sf-search-none">No spots match “{q.trim()}”. Try a landing or area name.</li>}
      </ul>
      <SurfAbout data={data} extra={extra}/>
    </div>
  );
}

// ── Map: every spot, coloured by the day's best rating ─────────────────
function SurfMapPage({ ctx, navigate }) {
  const { data, all, days } = ctx;
  const [day, setDay] = useSfState(null);
  const [sel, setSel] = useSfState(null);
  const selRef = useSfRef(null);
  const selB = sel && all.find(b => b.id === sel);
  useSfEffect(() => { if (sel && selRef.current) selRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [sel]);
  useSfEffect(() => { if (!day && days.length) setDay(days[0].key); }, [days]);
  const best = useSfMemo(() => {
    const out = {};
    if (day) all.forEach(b => { out[b.id] = sfBestWindow(b.hours, day, data.sun); });
    return out;
  }, [all, day]);
  const { cams } = useSurfCams();
  const camSpots = useSfMemo(() => {
    const s = new Set();
    (cams || []).forEach(c => (c.covers || []).forEach(id => s.add(id)));
    return s;
  }, [cams]);
  return (
    <div className="sf-wrap">
      <SurfTopBar title="Surf map" data={data}/>
      <SurfDays days={days} day={day} setDay={setDay}/>
      <div className="st-bigmap">
        <SurfMap breaks={all} best={best} open={sel} onPick={id => setSel(id)} cacheKey="map"
                 camSpots={camSpots}
                 cap="Colour = best rating today. Tap a spot. 📹 = live cam."/>
      </div>
      <SurfLegend note="Zoom in for surf-height pills · 📹 = live cam"/>
      {selB && (
        <div className="st-panel st-map-compass" ref={selRef}>
          <div className="st-map-compass-h">
            <h2 className="st-h2">{selB.name}</h2>
            <a className="sf-go" {...sfLinkProps(navigate, { sub: 'break', spot: selB.id })}>Full forecast →</a>
            <button type="button" className="st-more" onClick={() => setSel(null)} aria-label="Close spot compass">Close</button>
          </div>
          <SurfCompass b={selB} sun={data.sun} data={data} title="Spot compass"/>
        </div>
      )}
      <div className="st-maplist">
        {SF_AREAS.map(([, a]) => {
          const list = all.filter(b => b.area === a);
          if (!list.length) return null;
          return (
            <section key={a} className="st-maplist-area">
              <h2 className="st-h3">{a}</h2>
              <ul>
                {list.map(b => {
                  const bw = best[b.id];
                  return (
                    <li key={b.id}>
                      <a {...sfLinkProps(navigate, { sub: 'break', spot: b.id })}>
                        <i className={`st-dot sf-c-${bw ? sfRateKey(bw.h.label) : 'flat'}`}/>
                        <span>{b.name}{b.defaults ? <em className="sf-def"> *</em> : null}</span>
                        <b>{bw ? `${bw.h.faceFt[0]}–${bw.h.faceFt[1]} ft` : '—'}</b>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      <p className="sf-muted">* Default settings: generic break settings, rating capped at Fair until the spot is tuned.</p>
    </div>
  );
}

// ── The four essentials: tide, wind, water temp, swell ──────────────────
// What surfers and paddlers check first. Shown at the top of every break
// page, in the spot compass (for the scrubbed hour) and, compact, on Report
// cards. Tide: NOAA La Jolla. Water: latest CDIP buoy reading. Wind and swell:
// the model hour. Swell is labelled swell; surf stays breaking face height.
function sfTideAt(tides, ms) {
  const pts = tides && tides.hourly;
  if (!pts || pts.length < 2) return null;
  for (let k = 1; k < pts.length; k++) {
    const t1 = Date.parse(pts[k][0]);
    if (t1 >= ms) {
      const t0 = Date.parse(pts[k - 1][0]);
      if (t0 > ms) return null;
      const f = (ms - t0) / Math.max(1, t1 - t0);
      return pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * f;
    }
  }
  return null;
}
function sfTideNext(tides, ms) {
  return ((tides && tides.hilo) || []).find(x => Date.parse(x.t) > ms) || null;
}
function sfWindNote(data) {
  return data && data.windNote ? 'Wind from the last update; live wind unavailable.' : null;
}

function SurfTideSpark({ tides, ms }) {
  const pts = (tides && tides.hourly) || [];
  const t0 = ms - 6 * 3600e3, t1 = ms + 18 * 3600e3;
  const seg = pts.filter(p => { const t = Date.parse(p[0]); return t >= t0 && t <= t1; });
  if (seg.length < 3) return null;
  const vs = seg.map(p => p[1]), lo = Math.min(...vs), hi = Math.max(...vs);
  const W = 92, H = 26, x = t => (t - t0) / (t1 - t0) * W, y = v => H - 3 - (v - lo) / Math.max(0.1, hi - lo) * (H - 6);
  const d = seg.map((p, k) => `${k ? 'L' : 'M'}${x(Date.parse(p[0])).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(' ');
  const now = sfTideAt(tides, ms);
  return (
    <svg className="sf-es-spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <path d={d}/>
      {now != null && <circle cx={x(ms)} cy={y(now)} r="3"/>}
    </svg>
  );
}

// Cohesive hand-drawn line-icon set for the conditions tiles — a crafted
// identity in place of text-only labels (and never emoji).
function SurfMetricIcon({ k }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' };
  const paths = {
    tide: <><path {...p} d="M2 11c2.4-3 4.8-3 7.2 0s4.8 3 7.2 0"/><path {...p} strokeWidth="1.3" opacity=".45" d="M2 15.2h14.4"/></>,
    wind: <><path {...p} d="M2.5 7.5h8.6a2.1 2.1 0 1 0-2.1-2.4"/><path {...p} d="M2.5 11h11a2.1 2.1 0 1 1-2.1 2.4"/><path {...p} strokeWidth="1.3" opacity=".5" d="M2.5 14.4h6"/></>,
    water: <><path {...p} d="M9.5 3.2a1.8 1.8 0 0 1 1.8 1.8v6.1a3.1 3.1 0 1 1-3.6 0V5a1.8 1.8 0 0 1 1.8-1.8z"/><path {...p} strokeWidth="1.4" d="M9.5 8.5v4"/></>,
    swell: <><path {...p} d="M2 8c1.6-1.9 3.2-1.9 4.8 0s3.2 1.9 4.8 0 3.2-1.9 4.8 0"/><path {...p} opacity=".55" d="M2 12.4c1.6-1.9 3.2-1.9 4.8 0s3.2 1.9 4.8 0 3.2-1.9 4.8 0"/></>,
  };
  return <svg className="sf-es-ico" viewBox="0 0 19 19" width="15" height="15" aria-hidden="true" focusable="false">{paths[k]}</svg>;
}

function SurfEssentials({ data, b, h, ms, compact, nowLabel, region }) {
  const at = ms || Date.now();
  const tide = sfTideAt(data.tides, at);
  const rising = tide != null && sfTideAt(data.tides, at + 30 * 60e3) > tide;
  const next = sfTideNext(data.tides, at);
  const wt = data.waterTemp;
  const nwsWater = data.nws && data.nws.periods && data.nws.periods[0] && data.nws.periods[0].water;
  const wNote = sfWindNote(data);
  const hasWind = h && h.windKt != null && h.windFrom != null;
  const wcls = hasWind ? 'sf-es-w-' + sfWindClass(h.windType) : '';
  const arr = deg => <i className="sf-es-arr" style={{ transform: `rotate(${(deg + 180) % 360}deg)` }} aria-hidden="true">↑</i>;
  const swellFt = h && h.hsM != null ? (h.hsM * SF_FT).toFixed(1) : null;
  const nextTxt = next ? `${next.type === 'H' ? 'High' : 'Low'} ${next.ft} ft ${sfLocal(next.t, { hour: 'numeric', minute: '2-digit' })}` : '';
  if (compact) {
    return (
      <span className="sf-es-mini">
        {compact !== 'ws' && tide != null && <span title={`Tide at La Jolla${nextTxt ? '; next ' + nextTxt : ''}`}>Tide {tide.toFixed(1)}{rising ? '↑' : '↓'}</span>}
        <span className={wcls} title={wNote || ''}>{hasWind ? <>{arr(h.windFrom)}{h.windKt} kt{h.windGustKt ? ` g${h.windGustKt}` : ''} {h.windType}</> : 'Wind —'}</span>
        {compact !== 'ws' && wt && <span title={`CDIP buoy ${wt.station}`}>{wt.f}°F</span>}
        {swellFt && <span title="Swell just offshore (not surf height)">Swell {swellFt} ft {Math.round(h.tpS)} s</span>}
      </span>
    );
  }
  return (
    <div className={region ? 'sf-es sf-es-region' : 'sf-es'} role="group" aria-label="Tide, wind, water temperature and swell">
      <div className="sf-es-tile">
        <span className="sf-es-k"><SurfMetricIcon k="tide"/>Tide{nowLabel ? ` · ${nowLabel}` : ''}</span>
        <b>{tide != null ? `${tide.toFixed(1)} ft` : '—'} {tide != null && <small>{rising ? '↑ rising' : '↓ falling'}</small>}</b>
        <SurfTideSpark tides={data.tides} ms={at}/>
        <span className="sf-es-s">{nextTxt ? `Next: ${nextTxt}` : ''}</span>
        <span className="sf-es-src">NOAA La Jolla</span>
      </div>
      {!region && <div className={`sf-es-tile ${wcls}`}>
        <span className="sf-es-k"><SurfMetricIcon k="wind"/>Wind</span>
        <b>{hasWind ? <>{arr(h.windFrom)}{h.windKt} kt</> : '—'} {hasWind && h.windGustKt != null && <small>gusts {h.windGustKt}</small>}</b>
        <span className="sf-es-s">{hasWind ? `from ${sfDir(h.windFrom)} · ${h.windType}${b ? ' here' : ''}` : 'No wind forecast'}</span>
        <span className="sf-es-src">{wNote || 'ECMWF model'}</span>
      </div>}
      <div className="sf-es-tile">
        <span className="sf-es-k"><SurfMetricIcon k="water"/>Water</span>
        <b>{wt ? `${wt.f}°F` : nwsWater ? nwsWater.replace(' degrees', '°F') : '—'}</b>
        <span className="sf-es-s">{wt ? [sfWetsuit(wt.f), sfWaterContext(wt.f)].filter(Boolean).join(' · ') : ''}</span>
        <span className="sf-es-src">{wt ? `CDIP buoy ${wt.station}, ${sfLocal(wt.t, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : nwsWater ? 'NWS surf zone forecast' : ''}</span>
      </div>
      {!region && <div className="sf-es-tile sf-es-swell">
        <span className="sf-es-k"><SurfMetricIcon k="swell"/>Swell</span>
        <b>{swellFt ? <>{arr(h.dpDeg)}{swellFt} ft</> : '—'} {swellFt && <small>{Math.round(h.tpS)} s</small>}</b>
        <span className="sf-es-s">{swellFt ? `from ${sfDir(h.dpDeg)} ${Math.round(h.dpDeg)}°` : ''}</span>
        {h && Array.isArray(h.swells) && h.swells.length > 1 && (
          <div className="sf-es-trains" title="Separate swell trains in the offshore spectrum (primary, secondary, windsea)">
            {h.swells.map((w, i) => (
              <span key={i} className="sf-es-train">
                {w.dpDeg != null && arr(w.dpDeg)}{(w.hsM * SF_FT).toFixed(1)} ft
                <small>{Math.round(w.tpS)} s{w.dpDeg != null ? ` ${sfDir(w.dpDeg)}` : ''}</small>
                <em className={'sf-tr-kind ' + sfSwellKindClass(w.tpS)}>{sfSwellKind(w.tpS)}</em>
              </span>
            ))}
          </div>
        )}
        <span className="sf-es-src">{h ? `Surf ${h.faceFt[0]}–${h.faceFt[1]} ft (face)` : ''}</span>
      </div>}
    </div>
  );
}

// ── Spot compass: how swell and wind meet this beach, hour by hour ───────
// A small fixed map centred on the spot, the beach's facing direction as a
// shaded fan, and arrows for swell (from the MOP point just offshore) and
// wind (coloured offshore / cross / onshore for this beach). A scrubber steps
// through the forecast hours; the strip below lists wind, gusts and swell.
// No current arrow: we have no nearshore current data yet, so none is drawn.
const SF_WIND_TXT = {
  glassy: 'light, close to glassy', offshore: 'offshore', cross: 'cross-shore', 'light onshore': 'light onshore',
  bumpy: 'onshore, bumpy', onshore: 'onshore', 'blown out': 'strong onshore, blown out',
};
function sfAngDiff(a, b) { return ((a - b + 540) % 360) - 180; }
function sfSwellTxt(dp, normal) {
  const d = Math.abs(sfAngDiff(dp, normal));
  if (d <= 25) return 'straight in';
  if (d <= 50) return 'angled in';
  if (d <= 75) return 'wrapping in, partly shadowed';
  return 'mostly blocked';
}
function sfCompassLine(h, b) {
  const parts = [];
  if (h.windKt == null || h.windFrom == null) parts.push('No wind forecast for this hour');
  else parts.push(`Wind ${sfDir(h.windFrom)} ${h.windKt} kt${h.windGustKt ? ` (gusts ${h.windGustKt})` : ''} → ${SF_WIND_TXT[h.windType] || h.windType} here`);
  if (h.dpDeg != null && h.tpS != null)
    parts.push(`swell ${sfDir(h.dpDeg)} ${Math.round(h.tpS)} s → ${sfSwellTxt(h.dpDeg, b.shoreNormal)} for this ${sfDir(b.shoreNormal)}-facing beach`);
  return parts.join('; ') + '.';
}
function sfNearestStep(hours) {
  const now = Date.now();
  let best = 0, bd = Infinity;
  hours.forEach((h, i) => { const d = Math.abs(Date.parse(h.t) - now); if (d < bd) { bd = d; best = i; } });
  return best;
}
function useSfBox(ref) {
  const [sz, setSz] = useSfState({ w: 0, h: 0 });
  useSfEffect(() => {
    if (!ref.current) return;
    const upd = () => { const r = ref.current.getBoundingClientRect(); setSz({ w: Math.round(r.width), h: Math.round(r.height) }); };
    upd();
    const ro = window.ResizeObserver ? new ResizeObserver(upd) : null;
    if (ro) ro.observe(ref.current); else window.addEventListener('resize', upd);
    return () => { if (ro) ro.disconnect(); else window.removeEventListener('resize', upd); };
  }, []);
  return sz;
}

function SurfCompassDial({ b, h, w, hgt }) {
  const R = Math.max(40, Math.min(w, hgt - 52) / 2 - 10);   // keep the ring clear of the tile credits
  const pt = (deg, r) => [Math.sin(deg * Math.PI / 180) * r, -Math.cos(deg * Math.PI / 180) * r];
  const n = b.shoreNormal;
  const win = b.swellWindow || [n - 60, n + 60];
  const [a0, a1] = [win[0], win[0] + ((win[1] - win[0] + 360) % 360 || 360)];
  const [fx0, fy0] = pt(a0, R * 0.96), [fx1, fy1] = pt(a1, R * 0.96);
  const fan = `M0 0 L${fx0} ${fy0} A${R * 0.96} ${R * 0.96} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${fx1} ${fy1} Z`;
  const arrow = (from, r1, r0, cls) => {
    const [x1, y1] = pt(from, r1), [x0, y0] = pt(from, r0);
    const ang = Math.atan2(y0 - y1, x0 - x1);
    const hx = (sz, t) => `${x0 - Math.cos(ang) * sz + Math.cos(ang + Math.PI / 2) * t},${y0 - Math.sin(ang) * sz + Math.sin(ang + Math.PI / 2) * t}`;
    return (
      <g className={cls}>
        <line x1={x1} y1={y1} x2={x0 - Math.cos(ang) * 10} y2={y0 - Math.sin(ang) * 10}/>
        <polygon points={`${x0},${y0} ${hx(14, 7)} ${hx(14, -7)}`}/>
      </g>
    );
  };
  const wcls = h && h.windKt != null ? 'sf-cp-wind sf-cp-w-' + sfWindClass(h.windType) : '';
  return (
    <svg className="sf-cp-svg" width={w} height={hgt} viewBox={`${-w / 2} ${-hgt / 2} ${w} ${hgt}`} aria-hidden="true">
      <circle className="sf-cp-ring" r={R}/>
      {Array.from({ length: 36 }, (_, i) => {
        const [x1, y1] = pt(i * 10, R), [x0, y0] = pt(i * 10, R - (i % 9 === 0 ? 9 : 4));
        return <line key={i} className="sf-cp-tick" x1={x1} y1={y1} x2={x0} y2={y0}/>;
      })}
      {['N', 'E', 'S', 'W'].map((c, i) => {
        const [x, y] = pt(i * 90, R - 18);
        return <text key={c} className="sf-cp-card" x={x} y={y + 4} textAnchor="middle">{c}</text>;
      })}
      <path className="sf-cp-fan" d={fan}/>
      <line className="sf-cp-normal" x1="0" y1="0" x2={pt(n, R * 0.96)[0]} y2={pt(n, R * 0.96)[1]}/>
      {h && h.dpDeg != null && arrow(h.dpDeg, R * 0.9, R * 0.12, 'sf-cp-swell')}
      {h && h.windKt != null && h.windFrom != null && arrow(h.windFrom, R * 0.66, R * 0.1, wcls)}
      <circle className="sf-cp-spot" r="6"/>
    </svg>
  );
}

function SurfCompass({ b, sun, title, data }) {
  const box = useSfRef(null);
  const mapEl = useSfRef(null);
  const map = useSfRef(null);
  const [failed, setFailed] = useSfState(false);
  const hours = b.hours || [];
  const [i, setI] = useSfState(() => sfNearestStep(hours));
  useSfEffect(() => { setI(sfNearestStep(hours)); }, [b.id]);
  const { w, h: hgt } = useSfBox(box);
  useSfEffect(() => {
    let alive = true;
    sfEnsureLeaflet().then(L => {
      if (!alive || !mapEl.current) return;
      if (!map.current) {
        const m = L.map(mapEl.current, { zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false,
                                         doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false });
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 16, attribution: 'Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap contributors',
        }).addTo(m);
        map.current = m;
      }
      map.current.invalidateSize();
      map.current.setView([b.lat, b.lon], 14, { animate: false });
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [b.id, w, hgt]);
  useSfEffect(() => () => { if (map.current) { map.current.remove(); map.current = null; } }, []);
  const cur = hours[Math.min(i, hours.length - 1)];
  if (!cur) return null;
  const dk = sfDayKey(cur.t);
  const steps = hours.map((x, k) => ({ x, k })).filter(o => sfDayKey(o.x.t) === dk);
  const hasGust = hours.some(x => x.windGustKt != null);
  const when = sfLocal(cur.t, { weekday: 'short', hour: 'numeric' });
  const arrowStyle = deg => ({ transform: `rotate(${(deg + 180) % 360}deg)` });
  return (
    <section className="sf-cp" aria-label={`${b.name} spot compass`}>
      {title && <div className="sf-sec-h">{title}</div>}
      {data && <SurfEssentials data={data} b={b} h={cur} ms={Date.parse(cur.t)} nowLabel={when}/>}
      <div className="sf-cp-stage" ref={box}>
        {!failed && <div className="sf-cp-map" ref={mapEl}/>}
        {w > 0 && <SurfCompassDial b={b} h={cur} w={w} hgt={hgt}/>}
      </div>
      <div className="sf-cp-legend" aria-hidden="true">
        <span className="sf-cp-chip sf-cp-swell"><i/>Swell</span>
        <span className={`sf-cp-chip sf-cp-wind sf-cp-w-${cur.windKt != null ? sfWindClass(cur.windType) : 'none'}`}><i/>Wind</span>
        <span className="sf-cp-chip sf-cp-face"><i/>Beach faces {sfDir(b.shoreNormal)} {Math.round(b.shoreNormal)}°</span>
      </div>
      <p className="sf-cp-line"><b>{when}:</b> {sfCompassLine(cur, b)}{' '}
        <span className="sf-cp-surf">Surf {cur.faceFt[0]}–{cur.faceFt[1]} ft (face){sfSetsTxt(cur)}.</span>
        {data && sfWindNote(data) && <span className="sf-cp-note"> {sfWindNote(data)}</span>}</p>
      <div className="sf-cp-scrub">
        <button type="button" onClick={() => setI(Math.max(0, i - 1))} disabled={i <= 0} aria-label="Earlier">‹</button>
        <input type="range" min="0" max={hours.length - 1} value={i} onChange={e => setI(Number(e.target.value))}
               aria-label="Forecast time" aria-valuetext={when}/>
        <button type="button" onClick={() => setI(Math.min(hours.length - 1, i + 1))} disabled={i >= hours.length - 1} aria-label="Later">›</button>
        <button type="button" className="sf-cp-now" onClick={() => setI(sfNearestStep(hours))}>Now</button>
      </div>
      <div className="sf-cp-strip" role="table" aria-label={`${b.name}, ${sfLocal(cur.t, { weekday: 'long' })}, wind and swell by time`}>
        <div className="sf-cp-col sf-cp-head" role="row">
          <span role="rowheader">{sfLocal(cur.t, { weekday: 'short' })}</span>
          <span role="rowheader">Wind kt</span>
          {hasGust && <span role="rowheader">Gusts</span>}
          <span role="rowheader">Swell ft</span>
          <span role="rowheader">Period</span>
          <span role="rowheader">Surf</span>
        </div>
        {steps.map(({ x, k }) => (
          <button type="button" key={x.t} role="row" onClick={() => setI(k)}
                  className={`sf-cp-col${k === i ? ' on' : ''}${sfIsDay(x.t, sun) ? '' : ' night'}`}>
            <span>{sfClock(x.t)}</span>
            <span className={x.windKt != null ? 'sf-cp-w-' + sfWindClass(x.windType) : ''}>
              {x.windFrom != null && <i className="sf-cp-arr" style={arrowStyle(x.windFrom)}>↑</i>}{x.windKt != null ? x.windKt : '—'}
            </span>
            {hasGust && <span>{x.windGustKt != null ? x.windGustKt : '—'}</span>}
            <span>{x.dpDeg != null && <i className="sf-cp-arr" style={arrowStyle(x.dpDeg)}>↑</i>}{x.hsM != null ? (x.hsM * SF_FT).toFixed(1) : '—'}</span>
            <span>{x.tpS != null ? Math.round(x.tpS) + ' s' : '—'}</span>
            <span>{x.faceFt[0]}–{x.faceFt[1]}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ── Wind timeline for one day: arrow + speed per 3 h, shaded by type ────
function sfWindClass(t) {
  if (t === 'glassy' || t === 'offshore') return 'good';
  if (t === 'light onshore' || t === 'cross') return 'ok';
  if (!t || t === 'unknown') return 'none';
  return 'bad';
}
function SurfWind({ steps, sun }) {
  if (!steps.length) return null;
  return (
    <div className="st-wind" role="table" aria-label="Wind by time of day">
      {steps.map(h => (
        <div key={h.t} role="row" className={`st-wind-c st-w-${sfWindClass(h.windType)}${sfIsDay(h.t, sun) ? '' : ' night'}`}>
          <span className="st-wind-t">{sfClock(h.t)}</span>
          {h.windFrom != null
            ? <span className="st-wind-a" style={{ transform: `rotate(${(h.windFrom + 180) % 360}deg)` }}
                    title={`From ${sfDir(h.windFrom)}`} aria-label={`from ${sfDir(h.windFrom)}`}>↑</span>
            : <span className="st-wind-a" aria-hidden="true">·</span>}
          <span className="st-wind-s">{h.windKt == null ? '—' : h.windKt}<small> kt</small></span>
          <span className="st-wind-k">{h.windType === 'unknown' ? '' : h.windType}</span>
        </div>
      ))}
    </div>
  );
}

// Continuous surf-height graph: breaking-wave face band (lo–hi) with a
// rating-coloured mid line, dots per 3-hourly step, night shading + now marker.
function SurfHeightGraph({ steps, sun, dayKey }) {
  const [ref, W] = useSfWidth(600);
  const H = 150;
  const pad = { l: 26, r: 12, t: 16, b: 20 };
  if (!steps || steps.length < 2) return null;
  const pts = steps.map(h => ({
    f: sfFrac(h.t), t: h.t,
    lo: h.faceFt[0], hi: h.faceFt[1],
    mid: h.faceMidFt != null ? h.faceMidFt : (h.faceFt[0] + h.faceFt[1]) / 2,
    key: sfRateKey(h.label), label: h.label, score: h.score,
  })).sort((a, b) => a.f - b.f);
  const top = Math.max(2, ...pts.map(p => p.hi));
  const hi = Math.ceil(top + (top <= 4 ? 0.5 : 1));
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const x = f => pad.l + f / 24 * iw;
  const y = ft => pad.t + (hi - Math.max(0, ft)) / hi * ih;
  const base = y(0);
  const x0 = pts[0].f, x1 = pts[pts.length - 1].f;
  const topLine = pts.map((p, i) => (i ? 'L' : 'M') + x(p.f).toFixed(1) + ' ' + y(p.hi).toFixed(1)).join(' ');
  const bandBottom = pts.slice().reverse().map(p => 'L' + x(p.f).toFixed(1) + ' ' + y(p.lo).toFixed(1)).join(' ');
  const band = topLine + ' ' + bandBottom + ' Z';
  const s = sfSunFor(sun, dayKey);
  const dawn = s && s.firstLight ? sfFrac(s.firstLight) : null;
  const dusk = s && s.lastLight ? sfFrac(s.lastLight) : null;
  const isToday = dayKey === sfDayKey(new Date().toISOString());
  const nowF = isToday ? sfFrac(new Date().toISOString()) : null;
  const grid = [];
  for (let v = 2; v <= hi; v += 2) grid.push(v);
  const peak = pts.reduce((a, p) => (p.hi > a.hi ? p : a), pts[0]);
  return (
    <div className="sf-hg" ref={ref}>
      <svg width={W} height={H} role="img" aria-label={`Surf height through the day, up to ${peak.hi} ft face`}>
        {dawn != null && <rect className="sf-tide-night" x={x(Math.max(x0, 0))} y={pad.t} width={Math.max(0, x(Math.min(dawn, x1)) - x(Math.max(x0, 0)))} height={ih}/>}
        {dusk != null && <rect className="sf-tide-night" x={x(Math.max(dusk, x0))} y={pad.t} width={Math.max(0, x(x1) - x(Math.max(dusk, x0)))} height={ih}/>}
        {grid.map(v => (
          <g key={v}>
            <line className="sf-tide-grid" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)}/>
            <text className="sf-tide-ax" x={pad.l - 5} y={y(v) + 3.5} textAnchor="end">{v}</text>
          </g>
        ))}
        <path className="sf-hg-band" d={band}/>
        {pts.slice(1).map((p, i) => {
          const a = pts[i];
          return <line key={p.t} className={`sf-hg-seg sf-cs-${a.key}`} x1={x(a.f)} y1={y(a.mid)} x2={x(p.f)} y2={y(p.mid)}/>;
        })}
        {pts.map(p => <circle key={p.t} className={`sf-hg-dot sf-cf-${p.key}`} cx={x(p.f)} cy={y(p.mid)} r="2.6"/>)}
        {nowF != null && nowF >= x0 && nowF <= x1 && <line className="sf-tide-now" x1={x(nowF)} x2={x(nowF)} y1={pad.t} y2={base}/>}
        <text className="sf-hg-peak" x={Math.min(Math.max(x(peak.f), pad.l + 14), W - pad.r - 14)} y={y(peak.hi) - 5} textAnchor="middle">{peak.hi} ft</text>
        {[0, 6, 12, 18].filter(f => f >= Math.floor(x0) - 1 && f <= Math.ceil(x1) + 1).map(f => (
          <text key={f} className="sf-tide-ax" x={x(f)} y={H - 5} textAnchor={f === 0 ? 'start' : 'middle'}>
            {f === 0 ? '12a' : f === 12 ? '12p' : f < 12 ? f + 'a' : (f - 12) + 'p'}
          </text>
        ))}
        <text className="sf-tide-ax" x={W - pad.r} y={H - 5} textAnchor="end">ft face</text>
      </svg>
    </div>
  );
}

// Multi-day surf-height forecast graph — the Surfline centerpiece: the whole
// forecast as one continuous area coloured per 3-hour step by rating, with day
// dividers/labels, night shading, a now marker, and tap-for-detail. Fits the
// week to width (no scroll). Reads clean now that ratings are distinct hues.
function SurfForecastGraph({ hours, sun }) {
  const [ref, W] = useSfWidth(600);
  const [sel, setSel] = useSfState(null);
  const H = 246, pad = { l: 24, r: 8 };
  const surfTop = 24, surfBot = 142, windY = 170, tideTop = 190, tideBot = 228;
  if (!hours || hours.length < 3) return null;
  const pts = hours.map(h => ({ ms: Date.parse(h.t), t: h.t, lo: h.faceFt[0], hi: h.faceFt[1],
    mid: h.faceMidFt != null ? h.faceMidFt : (h.faceFt[0] + h.faceFt[1]) / 2,
    key: sfRateKey(h.label), label: h.label, sets: sfSets(h),
    windKt: h.windKt, windFrom: h.windFrom, windType: h.windType, tideFt: h.tideFt,
    conf: h.conf, disagree: !!h.modelsDisagree })).sort((a, b) => a.ms - b.ms);
  const t0 = pts[0].ms, tN = pts[pts.length - 1].ms;
  const topFt = Math.max(2, ...pts.map(p => p.hi));
  const hiY = Math.ceil(topFt + (topFt <= 4 ? 0.5 : 1));
  const iw = W - pad.l - pad.r;
  const x = ms => pad.l + (ms - t0) / (tN - t0 || 1) * iw;
  const yS = ft => surfTop + (hiY - Math.max(0, ft)) / hiY * (surfBot - surfTop);
  const tv = pts.map(p => p.tideFt).filter(v => v != null);
  const tLo = tv.length ? Math.floor(Math.min(...tv)) : 0, tHi = tv.length ? Math.ceil(Math.max(...tv)) : 6;
  const yT = ft => tideTop + (tHi - ft) / ((tHi - tLo) || 1) * (tideBot - tideTop);
  const days = [];
  pts.forEach(p => { const k = sfDayKey(p.t); const g = days[days.length - 1];
    if (!g || g.key !== k) days.push({ key: k, t: p.t, x0: p.ms, x1: p.ms, pts: [p] }); else { g.x1 = p.ms; g.pts.push(p); } });
  const grid = [];
  for (let v = 2; v <= hiY; v += 2) grid.push(v);
  const nowMs = Date.now(), nowIn = nowMs >= t0 && nowMs <= tN;
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1];
    segs.push({ key: a.key, conf: a.conf, d: `M${x(a.ms).toFixed(1)} ${surfBot} L${x(a.ms).toFixed(1)} ${yS(a.mid).toFixed(1)} L${x(b.ms).toFixed(1)} ${yS(b.mid).toFixed(1)} L${x(b.ms).toFixed(1)} ${surfBot} Z` }); }
  const surfLine = pts.map((p, i) => (i ? 'L' : 'M') + x(p.ms).toFixed(1) + ' ' + yS(p.mid).toFixed(1)).join(' ');
  const tideLine = pts.filter(p => p.tideFt != null).map((p, i) => (i ? 'L' : 'M') + x(p.ms).toFixed(1) + ' ' + yT(p.tideFt).toFixed(1)).join(' ');
  const wSeen = new Set(), windArrows = [];
  days.forEach(g => [9, 15].forEach(hr => {
    let best = null, bd = Infinity;
    g.pts.forEach(p => { const d = Math.abs(sfHour(p.t) - hr); if (d < bd && p.windKt != null && p.windFrom != null) { bd = d; best = p; } });
    if (best && bd <= 3 && !wSeen.has(best.ms)) { wSeen.add(best.ms); windArrows.push(best); }
  }));
  const onTap = e => { const r = e.currentTarget.getBoundingClientRect(); const px = (e.clientX - r.left) * (W / r.width);
    let bi = 0, bd = Infinity; pts.forEach((p, i) => { const d = Math.abs(x(p.ms) - px); if (d < bd) { bd = d; bi = i; } }); setSel(bi); };
  const sp = sel != null ? pts[sel] : null;
  const nowPt = nowIn && pts.length ? pts.reduce((bst, p) => Math.abs(p.ms - nowMs) < Math.abs(bst.ms - nowMs) ? p : bst, pts[0]) : null;
  return (
    <div className="sf-fg" ref={ref}>
      <svg width={W} height={H} role="img" aria-label="7-day forecast: surf height, wind and tide aligned" onClick={onTap}>
        {days.map(g => { const s = sfSunFor(sun, g.key); const fl = s && s.firstLight ? Date.parse(s.firstLight) : null; const ll = s && s.lastLight ? Date.parse(s.lastLight) : null;
          return <g key={'n' + g.key}>{fl != null && fl > g.x0 && <rect className="sf-tide-night" x={x(g.x0)} y={surfTop} width={Math.max(0, x(Math.min(fl, g.x1)) - x(g.x0))} height={tideBot - surfTop}/>}{ll != null && ll < g.x1 && <rect className="sf-tide-night" x={x(Math.max(ll, g.x0))} y={surfTop} width={Math.max(0, x(g.x1) - x(Math.max(ll, g.x0)))} height={tideBot - surfTop}/>}</g>; })}
        {grid.map(v => <g key={v}><line className="sf-tide-grid" x1={pad.l} x2={W - pad.r} y1={yS(v)} y2={yS(v)}/><text className="sf-tide-ax" x={pad.l - 5} y={yS(v) + 3.5} textAnchor="end">{v}</text></g>)}
        {days.map((g, i) => <g key={'d' + g.key}>{i > 0 && <line className="sf-fg-div" x1={x(g.x0)} x2={x(g.x0)} y1={surfTop} y2={tideBot}/>}<text className="sf-fg-day" x={(x(g.x0) + x(g.x1)) / 2} y={13} textAnchor="middle">{sfLocal(g.t, { weekday: 'short' })}</text></g>)}
        {segs.map((s, i) => <path key={i} className={`sf-fg-area sf-cf-${s.key}`}
          style={{ fillOpacity: s.conf === 'low' ? 0.62 : s.conf === 'medium' ? 0.78 : 0.9 }} d={s.d}/>)}
        <path className="sf-fg-line" d={surfLine} pathLength="1"/>
        {nowPt && <g className="sf-fg-now" aria-hidden="true">
          <circle className={`sf-fg-now-pulse sf-cf-${nowPt.key}`} cx={x(nowMs)} cy={yS(nowPt.mid)} r="4"/>
          <circle className={`sf-fg-now-dot sf-cf-${nowPt.key}`} cx={x(nowMs)} cy={yS(nowPt.mid)} r="4.5"/>
        </g>}
        <text className="sf-fg-rl" x={pad.l} y={windY - 12}>WIND</text>
        {windArrows.map(p => <text key={'w' + p.ms} className={`sf-fg-warr sf-fg-w-${sfWindClass(p.windType)}`} x={x(p.ms)} y={windY + 4} fontSize="13" textAnchor="middle" transform={`rotate(${(p.windFrom + 180) % 360} ${x(p.ms).toFixed(1)} ${windY})`} aria-hidden="true">↑</text>)}
        <text className="sf-fg-rl" x={pad.l} y={tideTop - 5}>TIDE</text>
        {tideLine && <path className="sf-fg-tide" d={tideLine}/>}
        <text className="sf-tide-ax" x={pad.l - 5} y={yT(tHi) + 3.5} textAnchor="end">{tHi}</text>
        <text className="sf-tide-ax" x={pad.l - 5} y={yT(tLo) + 3.5} textAnchor="end">{tLo}</text>
        {nowIn && <line className="sf-tide-now" x1={x(nowMs)} x2={x(nowMs)} y1={surfTop} y2={tideBot}/>}
        {sp && <><line className="sf-fg-sel" x1={x(sp.ms)} x2={x(sp.ms)} y1={surfTop} y2={tideBot}/>
          <circle className={`sf-fg-dot sf-cf-${sp.key}`} cx={x(sp.ms)} cy={yS(sp.mid)} r="3.6"/>
          {sp.tideFt != null && <circle className="sf-fg-tdot" cx={x(sp.ms)} cy={yT(sp.tideFt)} r="3"/>}</>}
      </svg>
      <div className="sf-fg-readout">
        {sp
          ? <span><b>{sfLocal(sp.t, { weekday: 'short', hour: 'numeric' })}</b> · {sp.lo}–{sp.hi} ft{sp.sets != null ? ` · sets ${sp.sets}` : ''} · <span className={sfRatingClass(sp.label)}>{sfTitle(sp.label)}</span>{sp.windKt != null ? ` · ${sp.windKt} kt ${sp.windType}` : ''}{sp.tideFt != null ? ` · tide ${sp.tideFt} ft` : ''}{sp.conf ? <span className={`sf-fg-conf sf-fg-conf-${sp.conf}`}>{sp.conf === 'high' ? 'high confidence' : sp.conf === 'low' ? 'low confidence this far out' : 'medium confidence'}{sp.disagree ? ' · models disagree' : ''}</span> : null}</span>
          : <span className="sf-fg-hint">Surf · wind · tide, aligned · <b>fill fades as confidence drops further out</b> — tap any hour</span>}
      </div>
    </div>
  );
}

// Swell Watch: the multi-day OFFSHORE swell story (height + period + direction
// of the primary train per day), with a building / holding / easing headline —
// the Stormsurf-style "what's the swell doing this week" at a glance. Reads the
// partitioned swell trains (h.swells); falls back to the bulk swell if absent.
function sfSwellWatch(hours, days) {
  if (!hours || !days || days.length < 2) return null;
  const byDay = {};
  hours.forEach(h => {
    const k = sfDayKey(h.t);
    const trains = (h.swells && h.swells.length) ? h.swells
      : (h.hsM != null ? [{ hsM: h.hsM, tpS: h.tpS, dpDeg: h.dpDeg }] : []);
    trains.forEach(s => {
      if (s.hsM == null) return;
      if (!byDay[k] || s.hsM > byDay[k].hsM) byDay[k] = { hsM: s.hsM, tpS: s.tpS, dpDeg: s.dpDeg };
    });
  });
  const rows = days.map(d => {
    const s = byDay[d.key];
    if (!s) return null;
    return { key: d.key, wd: d.wd || d.label, ft: s.hsM * SF_FT, tp: s.tpS, dp: s.dpDeg,
             kind: sfSwellKind(s.tpS), kindClass: sfSwellKindClass(s.tpS) };
  }).filter(Boolean);
  if (rows.length < 2) return null;
  const today = rows[0];
  let peak = rows[0];
  rows.forEach(r => { if (r.ft > peak.ft) peak = r; });
  const last = rows[rows.length - 1];
  const r1 = ft => (Math.round(ft * 2) / 2).toFixed(ft < 10 ? 1 : 0).replace(/\.0$/, '');
  let trend, text;
  if (peak.ft >= today.ft + 0.8 && peak.key !== today.key) {
    trend = 'build';
    text = `Building — ${sfDir(peak.dp)} ${peak.kind}, peaks ${peak.wd} near ${r1(peak.ft)} ft @ ${Math.round(peak.tp)} s.`;
  } else if (peak.key === today.key && last.ft <= today.ft - 0.8) {
    trend = 'ease';
    text = `Easing — ${sfDir(today.dp)} ${today.kind} down from ~${r1(today.ft)} ft today.`;
  } else {
    trend = 'hold';
    text = `Holding — ${sfDir(today.dp)} ${today.kind} near ${r1(today.ft)} ft @ ${Math.round(today.tp)} s.`;
  }
  return { rows, peakKey: peak.key, headline: { trend, text } };
}

function SurfSwellWatch({ hours, days, onDay, selected }) {
  const sw = sfSwellWatch(hours, days);
  if (!sw) return null;
  const max = Math.max(1, ...sw.rows.map(r => r.ft));
  const glyph = sw.headline.trend === 'build' ? '↗' : sw.headline.trend === 'ease' ? '↘' : '→';
  return (
    <div className="st-panel sf-sw">
      <div className="sf-sec-h">Swell Watch</div>
      <p className={`sf-sw-head sf-sw-${sw.headline.trend}`}>
        <span className="sf-sw-glyph" aria-hidden="true">{glyph}</span>{sw.headline.text}
      </p>
      <div className="sf-sw-days" role="group" aria-label="Primary swell by day">
        {sw.rows.map(r => (
          <button key={r.key} type="button"
                  className={`sf-sw-day${r.key === sw.peakKey ? ' peak' : ''}${r.key === selected ? ' sel' : ''}`}
                  onClick={() => onDay && onDay(r.key)}
                  aria-pressed={r.key === selected}
                  aria-label={`${r.wd}: swell ${r.ft.toFixed(1)} ft at ${Math.round(r.tp)} s from ${sfDir(r.dp)} — show this day`}>
            <span className="sf-sw-ft">{r.ft.toFixed(1)}</span>
            <div className="sf-sw-track">
              <span className={`sf-sw-bar ${r.kindClass}`} style={{ height: Math.max(4, r.ft / max * 100) + '%' }}/>
            </div>
            {r.dp != null
              ? <i className="sf-sw-arr" style={{ transform: `rotate(${(r.dp + 180) % 360}deg)` }}
                   title={`from ${sfDir(r.dp)} (${Math.round(r.dp)}°)`} aria-hidden="true">↑</i>
              : <i className="sf-sw-arr" aria-hidden="true">·</i>}
            <span className="sf-sw-tp">{Math.round(r.tp)}s</span>
            <span className="sf-sw-wd">{r.wd}</span>
          </button>
        ))}
      </div>
      <span className="sf-sw-scale" aria-hidden="true">tap a day · primary swell height (offshore) · period · direction</span>
    </div>
  );
}

// Auto-generated forecast discussion in the style of a Surfline / Stormsurf
// write-up: an expert-toned narrative (swell source → face size → wind → tide →
// week outlook → confidence), grounded entirely in our model data and hedged to
// the model's own confidence flags. Labelled as a MODEL discussion — it never
// claims to be a human forecaster, and every number traces to the data.
function sfDiscussion(b, data, days) {
  const hours = b.hours || [];
  if (!hours.length || !days || !days.length) return null;
  const now = hours[sfNearestStep(hours)];
  if (!now || !now.faceFt) return null;
  const FT = SF_FT;
  const face = `${now.faceFt[0]}–${now.faceFt[1]} ft`;
  const body = sfBand(now.faceFt[0], now.faceFt[1]);
  const facing = sfDir(b.shoreNormal), type = b.type === 'reef' ? 'reef' : 'beach';
  const today = days[0] && days[0].key;
  const sw = sfSwellWatch(hours, days);
  const windPhrase = h => {
    if (!h || h.windKt == null) return '';
    const c = sfWindClass(h.windType);
    if (c === 'good') return h.windType === 'glassy' ? `glassy and clean at ${h.windKt} kt` : `clean under ${h.windKt} kt offshore`;
    if (c === 'ok') return `lightly textured by ${h.windKt} kt ${h.windType}`;
    return `roughed up by ${h.windKt} kt ${h.windType} wind`;
  };

  // LEAD — current state + trend + best window (Surfline "bottom line")
  let lead = `${b.name} is running ${body} (${face}) and rates ${sfTitle(now.label)} right now`;
  const wp = windPhrase(now);
  lead += wp ? `, ${wp}. ` : '. ';
  if (sw) {
    const peak = sw.rows.find(r => r.key === sw.peakKey), td = sw.rows[0];
    if (sw.headline.trend === 'build' && peak) lead += `The ${sfDir(peak.dp)} ${peak.kind} is on the way up, filling toward ${peak.ft.toFixed(1)} ft by ${peak.wd}. `;
    else if (sw.headline.trend === 'ease') lead += `The ${sfDir(td.dp)} swell is easing from here. `;
    else lead += `The ${sfDir(td.dp)} swell holds fairly steady through the week. `;
  }
  const bw = today ? sfBestWindow(hours, today, data.sun) : null;
  if (bw && bw.h.score >= 0.5) lead += `Best window today looks like ${sfFracClock(bw.from)}–${sfFracClock(bw.to)} (${sfTitle(bw.h.label)}).`;

  // SWELL — trains + Stormsurf-style bracketed face + peak timing
  const trains = (now.swells && now.swells.length) ? now.swells
    : (now.hsM != null ? [{ hsM: now.hsM, tpS: now.tpS, dpDeg: now.dpDeg }] : []);
  const tTxt = s => `${(s.hsM * FT).toFixed(1)} ft at ${Math.round(s.tpS)} s from the ${sfDir(s.dpDeg)} (${sfSwellKind(s.tpS)})`;
  let swell = '';
  if (trains.length) {
    swell = `Offshore the primary swell is ${tTxt(trains[0])}`;
    swell += trains[1] ? `, with a secondary ${tTxt(trains[1])} in the mix. ` : '. ';
    swell += `At this ${facing}-facing ${type} that works out to about ${face} on the face`;
    swell += sfSets(now) != null ? `, sets to ${sfSets(now)} ft.` : '.';
    if (sw) {
      const peak = sw.rows.find(r => r.key === sw.peakKey), td = sw.rows[0];
      if (peak && peak.key !== td.key && peak.ft >= td.ft + 0.5)
        swell += ` It builds through the week, topping out ${peak.wd} near ${peak.ft.toFixed(1)} ft @ ${Math.round(peak.tp)} s.`;
    }
  }

  // WIND — today AM vs PM (Surfline time-block)
  const steps = hours.filter(h => sfDayKey(h.t) === today);
  const am = steps.find(h => sfHour(h.t) >= 6 && sfHour(h.t) <= 9) || steps[0];
  const pm = steps.find(h => sfHour(h.t) >= 13 && sfHour(h.t) <= 16);
  let wind = '';
  if (am && am.windKt != null) {
    const amGood = sfWindClass(am.windType) === 'good';
    wind = `${amGood ? 'Mornings are the call' : 'Early is your best bet'} — ${am.windKt} kt ${am.windType}${amGood ? ' and clean' : ''}`;
    if (pm && pm.windKt != null) {
      const pmBad = sfWindClass(pm.windType) === 'bad';
      wind += pmBad ? `, before it swings to ${pm.windKt} kt ${pm.windType} and roughs up by afternoon.`
                    : `, holding ${pm.windKt} kt ${pm.windType} into the afternoon.`;
    } else wind += '.';
  }

  // TIDE — today's swings + the break's preferred window
  const hilo = ((data.tides && data.tides.hilo) || []).filter(x => sfDayKey(x.t) === today);
  let tide = '';
  if (hilo.length) {
    tide = 'Tide runs ' + hilo.slice(0, 4).map(p => `${p.ft} ft ${p.type === 'H' ? 'high' : 'low'} at ${sfClock(p.t)}`).join(', ') + '.';
    const tw = b.tideWindow;
    if (tw && !b.defaults && !(tw[0] <= 0 && tw[1] >= 6)) tide += ` This spot tends to like ${tw[0]}–${tw[1]} ft.`;
  }

  // THIS WEEK — numeric swell-height trend (Stormsurf-style)
  let outlook = '';
  if (sw && sw.rows.length >= 3) {
    outlook = 'Offshore swell-height trend: ' + sw.rows.map(x => `${x.wd} ${x.ft.toFixed(1)}`).join(' · ') + ' ft.';
    const peak = sw.rows.find(x => x.key === sw.peakKey);
    if (peak) outlook += ` Best size ${peak.wd}.`;
  }

  // CONFIDENCE — honest, but read like a forecaster's aside, not a disclaimer
  let note;
  if (now.modelsDisagree) note = 'The two wave models part ways midweek, so take those numbers as a rough cut.';
  else if (now.shelterRisk) note = 'This spot sits in a swell shadow — it can sneak in a touch bigger than the model shows.';
  else if (now.offBuoy) note = 'The model is running a little off the live buoy right now, so give the size some slack.';
  else if (now.conf && now.conf !== 'high') note = 'Confidence eases further out — the back half of the week is the loosest read.';
  else note = 'Both wave models agree on this one — a confident read.';

  const rows = [swell && { k: 'Swell', v: swell }, wind && { k: 'Wind', v: wind },
                tide && { k: 'Tide', v: tide }, outlook && { k: 'This week', v: outlook }].filter(Boolean);
  return { lead, rows, note, updated: data.generatedAt };
}

function SurfDiscussion({ b, data, days, compact }) {
  const d = sfDiscussion(b, data, days);
  if (!d) return null;
  if (compact) {
    return (
      <div className="sf-disc sf-disc-compact">
        <p className="sf-disc-lead">{d.lead}</p>
        {d.note && <p className="sf-disc-note">{d.note}</p>}
      </div>
    );
  }
  return (
    <div className="st-panel sf-disc">
      <div className="sf-sec-h">Forecast discussion</div>
      <p className="sf-disc-lead">{d.lead}</p>
      <dl className="sf-disc-rows">
        {d.rows.map(r => (
          <div key={r.k} className="sf-disc-row"><dt>{r.k}</dt><dd>{r.v}</dd></div>
        ))}
      </dl>
      {d.note && <p className="sf-disc-note">{d.note}</p>}
      <p className="sf-disc-by">Written from the CDIP nearshore wave model and Open-Meteo wind — a computed read, not a person
        {d.updated ? ` · updated ${sfLocal(d.updated, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</p>
    </div>
  );
}

// Swell-component graph (Surfline "open the graph"): the primary swell over the
// forecast, filled by swell kind, with a dashed secondary train, and ONE
// direction arrow per day whose SIZE scales with period (longer period = bigger
// arrow — Surfline's signature). Y toggles between swell height and energy.
function SurfSwellGraph({ hours, sun }) {
  const [ref, W] = useSfWidth(600);
  const [metric, setMetric] = useSfState('h');
  const [sel, setSel] = useSfState(null);
  const H = 180, pad = { l: 26, r: 10, t: 22, b: 22 }, FT = SF_FT;
  if (!hours || hours.length < 3) return null;
  const pts = hours.map(h => {
    const tr = (h.swells && h.swells.length) ? h.swells : (h.hsM != null ? [{ hsM: h.hsM, tpS: h.tpS, dpDeg: h.dpDeg }] : []);
    const pr = tr[0], se = tr[1];
    return { ms: Date.parse(h.t), t: h.t,
      prFt: pr ? pr.hsM * FT : 0, prTp: pr ? pr.tpS : null, prDp: pr ? pr.dpDeg : null,
      prKind: pr ? sfSwellKind(pr.tpS) : null, prCls: pr ? sfSwellKindClass(pr.tpS) : '',
      seFt: se ? se.hsM * FT : null, seTp: se ? se.tpS : null, seDp: se ? se.dpDeg : null,
      energy: h.energyKj != null ? h.energyKj : null };
  }).sort((a, b) => a.ms - b.ms);
  const hasEnergy = pts.some(p => p.energy != null);
  const t0 = pts[0].ms, tN = pts[pts.length - 1].ms;
  const val = p => metric === 'h' ? p.prFt : (p.energy || 0);
  const maxV = Math.max(metric === 'h' ? 2 : 60, ...pts.map(val));
  const hiY = metric === 'h' ? Math.ceil(maxV + 0.5) : Math.ceil(maxV / 50) * 50;
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const x = ms => pad.l + (ms - t0) / (tN - t0 || 1) * iw;
  const y = v => pad.t + (hiY - Math.max(0, v)) / hiY * ih;
  const base = y(0);
  const days = [];
  pts.forEach(p => { const k = sfDayKey(p.t); const g = days[days.length - 1];
    if (!g || g.key !== k) days.push({ key: k, t: p.t, x0: p.ms, x1: p.ms, pts: [p] }); else { g.x1 = p.ms; g.pts.push(p); } });
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1];
    segs.push({ cls: metric === 'h' ? a.prCls : '', d: `M${x(a.ms).toFixed(1)} ${base.toFixed(1)} L${x(a.ms).toFixed(1)} ${y(val(a)).toFixed(1)} L${x(b.ms).toFixed(1)} ${y(val(b)).toFixed(1)} L${x(b.ms).toFixed(1)} ${base.toFixed(1)} Z` }); }
  const primLine = pts.map((p, i) => (i ? 'L' : 'M') + x(p.ms).toFixed(1) + ' ' + y(val(p)).toFixed(1)).join(' ');
  const secPts = metric === 'h' ? pts.filter(p => p.seFt != null) : [];
  const secLine = secPts.map((p, i) => (i ? 'L' : 'M') + x(p.ms).toFixed(1) + ' ' + y(p.seFt).toFixed(1)).join(' ');
  const arrows = metric === 'h' ? days.map(g => {
    let best = g.pts[0], bd = Infinity;
    g.pts.forEach(p => { const d = Math.abs(sfHour(p.t) - 12); if (d < bd) { bd = d; best = p; } });
    return best;
  }).filter(p => p.prDp != null && p.prTp != null) : [];
  const nowMs = Date.now(), nowIn = nowMs >= t0 && nowMs <= tN;
  const grid = []; const stp = metric === 'h' ? 2 : (hiY > 200 ? 100 : 50);
  for (let v = stp; v <= hiY; v += stp) grid.push(v);
  const onTap = e => { const r = e.currentTarget.getBoundingClientRect(); const px = (e.clientX - r.left) * (W / r.width);
    let bi = 0, bd = Infinity; pts.forEach((p, i) => { const d = Math.abs(x(p.ms) - px); if (d < bd) { bd = d; bi = i; } }); setSel(bi); };
  const sp = sel != null ? pts[sel] : null;
  return (
    <div className="sf-xg" ref={ref}>
      <div className="sf-xg-toggle">
        <button type="button" className={metric === 'h' ? 'on' : ''} onClick={() => setMetric('h')}>Height</button>
        <button type="button" className={metric === 'e' ? 'on' : ''} onClick={() => setMetric('e')} disabled={!hasEnergy}>Energy</button>
      </div>
      <svg width={W} height={H} onClick={onTap} role="img" aria-label="Swell height and period over the forecast">
        {days.map(g => { const s = sfSunFor(sun, g.key); const fl = s && s.firstLight ? Date.parse(s.firstLight) : null; const ll = s && s.lastLight ? Date.parse(s.lastLight) : null;
          return <g key={'n' + g.key}>{fl != null && fl > g.x0 && <rect className="sf-tide-night" x={x(g.x0)} y={pad.t} width={Math.max(0, x(Math.min(fl, g.x1)) - x(g.x0))} height={ih}/>}{ll != null && ll < g.x1 && <rect className="sf-tide-night" x={x(Math.max(ll, g.x0))} y={pad.t} width={Math.max(0, x(g.x1) - x(Math.max(ll, g.x0)))} height={ih}/>}</g>; })}
        {grid.map(v => <g key={v}><line className="sf-tide-grid" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)}/><text className="sf-tide-ax" x={pad.l - 5} y={y(v) + 3.5} textAnchor="end">{v}</text></g>)}
        {days.map((g, i) => <g key={'d' + g.key}>{i > 0 && <line className="sf-fg-div" x1={x(g.x0)} x2={x(g.x0)} y1={pad.t} y2={base}/>}<text className="sf-fg-day" x={(x(g.x0) + x(g.x1)) / 2} y={13} textAnchor="middle">{sfLocal(g.t, { weekday: 'short' })}</text></g>)}
        {segs.map((s, i) => <path key={i} className={`sf-xg-area ${s.cls}`} d={s.d}/>)}
        {secLine && <path className="sf-xg-sec" d={secLine}/>}
        <path className="sf-xg-prim" d={primLine}/>
        {arrows.map(p => { const sz = Math.max(9, Math.min(18, 7 + (p.prTp - 6) * 0.72)); const ax = x(p.ms), ay = y(p.prFt) - 11;
          return <text key={'a' + p.ms} className={`sf-xg-arr ${p.prCls}`} x={ax} y={ay} fontSize={sz.toFixed(1)} textAnchor="middle" transform={`rotate(${(p.prDp + 180) % 360} ${ax.toFixed(1)} ${ay.toFixed(1)})`} aria-hidden="true">↑</text>; })}
        {nowIn && <line className="sf-tide-now" x1={x(nowMs)} x2={x(nowMs)} y1={pad.t} y2={base}/>}
        {sp && <><line className="sf-fg-sel" x1={x(sp.ms)} x2={x(sp.ms)} y1={pad.t} y2={base}/><circle className="sf-xg-dot" cx={x(sp.ms)} cy={y(val(sp))} r="3.4"/></>}
        <text className="sf-tide-ax" x={W - pad.r} y={H - 6} textAnchor="end">{metric === 'h' ? 'ft' : 'kJ'}</text>
      </svg>
      <div className="sf-fg-readout">
        {sp
          ? <span><b>{sfLocal(sp.t, { weekday: 'short', hour: 'numeric' })}</b> · {sp.prFt.toFixed(1)} ft @ {Math.round(sp.prTp)} s {sfDir(sp.prDp)} <em className={'sf-tr-kind ' + sp.prCls}>{sp.prKind}</em>{sp.seFt != null ? ` · 2nd ${sp.seFt.toFixed(1)} ft @ ${Math.round(sp.seTp)} s ${sfDir(sp.seDp)}` : ''}</span>
          : <span className="sf-fg-hint">Bigger arrow = longer period · dashed = secondary swell · tap for detail</span>}
      </div>
    </div>
  );
}

function SurfSwellDetail({ hours, sun }) {
  const [open, setOpen] = useSfState(false);
  return (
    <div className="st-panel">
      <button type="button" className="sf-xg-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="sf-sec-h" style={{ margin: 0 }}>Swell detail</span>
        <span className="sf-xg-open">{open ? 'Hide graph –' : 'Open graph +'}</span>
      </button>
      {open && <SurfSwellGraph hours={hours} sun={sun}/>}
    </div>
  );
}

// Share button: native share sheet on mobile (navigator.share), clipboard copy
// elsewhere, with a short human summary of the spot right now.
function sfShareText(b, data) {
  const h = b.hours[sfNearestStep(b.hours)];
  if (!h) return b.name + ' surf forecast';
  const parts = [`${b.name}: ${h.faceFt[0]}–${h.faceFt[1]} ft, ${sfTitle(h.label)}`];
  if (h.windKt != null) parts.push(`${h.windKt} kt ${h.windType}`);
  const bw = sfBestWindow(b.hours, sfDayKey(new Date().toISOString()), data.sun);
  if (bw && bw.h.score >= 0.5) parts.push(`best ${sfFracClock(bw.from)}–${sfFracClock(bw.to)}`);
  return parts.join(' · ');
}
function SurfShareBtn({ b, data }) {
  const [done, setDone] = useSfState(false);
  const share = async () => {
    const text = sfShareText(b, data), url = typeof location !== 'undefined' ? location.href : '';
    try { if (navigator.share) { await navigator.share({ title: `${b.name} surf`, text, url }); return; } }
    catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(`${text} — ${url}`); setDone(true); setTimeout(() => setDone(false), 1800); }
    catch (e) { /* no clipboard */ }
  };
  return <button type="button" className="sf-share" onClick={share} aria-label={`Share ${b.name} forecast`}>{done ? '✓ Copied' : '↗ Share'}</button>;
}

// "Nearby right now": the closest breaks with their CURRENT height + rating, so
// you can tell at a glance whether a neighbour is working better than here — the
// core "where do I actually paddle out" decision, which plain name-links can't
// answer. Sorted best-first.
function SurfNearby({ near, navigate }) {
  if (!near || !near.length) return null;
  const rows = near.map(b => ({ b, h: b.hours[sfNearestStep(b.hours)] }))
    .sort((a, c) => ((c.h && c.h.score) || -1) - ((a.h && a.h.score) || -1));
  return (
    <div className="st-panel">
      <div className="sf-sec-h">Nearby right now</div>
      <div className="st-nearby">
        {rows.map(({ b, h }) => (
          <a key={b.id} className="st-nearby-row" {...sfLinkProps(navigate, { sub: 'break', spot: b.id })}>
            <span className="st-nearby-name">{b.name}</span>
            <span className="st-nearby-h">{h ? `${h.faceFt[0]}–${h.faceFt[1]}` : '—'}<small> ft</small></span>
            <span className={h ? sfRatingClass(h.label) : 'sf-rate'}>{h ? sfTitle(h.label) : '—'}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

// Daylight / dawn-patrol planning for the selected day: first light (when it's
// light enough to paddle out), sunrise, sunset, last light, and total daylight.
function SurfDaylight({ sun, dayKey }) {
  const s = sfSunFor(sun, dayKey);
  if (!s || !s.sunrise || !s.sunset) return null;
  const dur = (Date.parse(s.sunset) - Date.parse(s.sunrise)) / 3600000;
  const dh = Math.floor(dur), dm = Math.round((dur - dh) * 60);
  const items = [s.firstLight && ['First light', s.firstLight], ['Sunrise', s.sunrise],
    ['Sunset', s.sunset], s.lastLight && ['Last light', s.lastLight]].filter(Boolean);
  return (
    <div className="st-panel">
      <div className="sf-sec-h">Daylight</div>
      <div className="sf-dl">
        {items.map(([lbl, t]) => (
          <div key={lbl} className="sf-dl-item"><span className="sf-dl-t">{sfClock(t)}</span><span className="sf-dl-l">{lbl}</span></div>
        ))}
        <div className="sf-dl-item sf-dl-dur"><span className="sf-dl-t">{dh}h {dm}m</span><span className="sf-dl-l">Daylight</span></div>
      </div>
    </div>
  );
}

// Week-at-a-glance tide table — every high/low for the forecast week in one
// scannable grid (we had per-day tide graphs but no multi-day table). La Jolla,
// the SD reference station.
function SurfTideTable({ tides, days }) {
  const hilo = (tides && tides.hilo) || [];
  if (!hilo.length || !days || !days.length) return null;
  const byDay = {};
  hilo.forEach(p => { (byDay[sfDayKey(p.t)] = byDay[sfDayKey(p.t)] || []).push(p); });
  const rows = days.map(d => ({ d, events: (byDay[d.key] || []).slice().sort((a, b) => Date.parse(a.t) - Date.parse(b.t)) }))
    .filter(r => r.events.length);
  if (!rows.length) return null;
  return (
    <div className="st-panel">
      <div className="sf-sec-h">This week’s tides · {tides.name || 'La Jolla'}</div>
      <div className="st-tidetable">
        {rows.map(({ d, events }) => (
          <div key={d.key} className="st-tt-row">
            <span className="st-tt-day">{d.wd}</span>
            <span className="st-tt-events">
              {events.map(p => (
                <span key={p.t} className={`st-tt-ev st-tt-${p.type === 'H' ? 'hi' : 'lo'}`}>
                  <b>{p.type === 'H' ? 'H' : 'L'}</b> {p.ft}<small>ft</small> {sfClock(p.t)}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
      <span className="sf-fg-hint" style={{ display: 'block', marginTop: '8px' }}>Heights in ft above MLLW · times local (PT).</span>
    </div>
  );
}

// ── Break page ────────────────────────────────────────────────────────
// Immersive, dark Surfline-style spot header: a full-bleed hero with the live
// cam (or a dramatic ocean treatment) behind the spot name and the verdict —
// the "open a spot, see real waves + how it's breaking" moment, above the fold.
function SurfSpotHero({ b, nowH, cams, status, navigate, favs, toggleFav }) {
  const mine = (cams || []).filter(c => c.youtube && c.covers.indexOf(b.id) >= 0);
  const cam = mine.find(c => !sfCamOffline(status, c.id)) || mine[0] || null;
  const camOff = cam && sfCamOffline(status, cam.id);
  const yt = cam ? encodeURIComponent(cam.youtube) : null;
  const key = nowH ? sfRateKey(nowH.label) : 'none';
  const fav = favs.indexOf(b.id) >= 0;
  return (
    <header className={`sf-sh${cam ? ' has-cam' : ''}`}>
      <div className="sf-sh-media" aria-hidden="true">
        {cam
          ? <img src={`https://i.ytimg.com/vi/${yt}/hqdefault_live.jpg`} alt="" loading="eager" decoding="async"
                 onError={e => { if (!/hqdefault\.jpg$/.test(e.currentTarget.src)) e.currentTarget.src = `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`; }}/>
          : <div className={`sf-sh-ocean sf-sh-ocean-${key}`}/>}
        <div className="sf-sh-scrim"/>
      </div>
      <div className="sf-sh-top">
        <a className="sf-sh-crumb" {...sfLinkProps(navigate, { sub: 'forecast' })}>← All breaks</a>
        <div className="sf-sh-acts">
          <button type="button" className={`sf-sh-ico${fav ? ' on' : ''}`} onClick={() => toggleFav(b.id)}
                  aria-label={fav ? 'Remove from my spots' : 'Add to my spots'} aria-pressed={fav}>{fav ? '★' : '☆'}</button>
          {cam && <a className="sf-sh-ico" {...sfLinkProps(navigate, { sub: 'cams', spot: cam.id })} aria-label="Live cam">▶</a>}
        </div>
      </div>
      <div className="sf-sh-body">
        {cam && <span className={`st-cam-live sf-sh-live${camOff ? ' off' : ''}`}>{camOff ? 'Cam' : 'Live'}</span>}
        <h1 className="sf-sh-name">{b.name}</h1>
        {nowH && (
          <div className="sf-sh-verdict">
            <span className={`sf-sh-rate rate-${key}`}>{sfTitle(nowH.label)}</span>
            <span className="sf-sh-size">{nowH.faceFt[0] === nowH.faceFt[1] ? nowH.faceFt[0] : `${nowH.faceFt[0]}–${nowH.faceFt[1]}`}<small> ft</small></span>
            {nowH.windType && <span className="sf-sh-wind">{nowH.windType}</span>}
          </div>
        )}
      </div>
    </header>
  );
}

function SurfBreakPage({ ctx, navigate, spot, favs, toggleFav }) {
  const { data, all, days, extra } = ctx;
  const [day, setDay] = useSfState(null);
  useSfEffect(() => { if (!day && days.length) setDay(days[0].key); }, [days]);
  useSfEffect(() => { window.scrollTo(0, 0); }, [spot]);
  const [tried, setTried] = useSfState(false);
  useSfEffect(() => { const t = setTimeout(() => setTried(true), 4000); return () => clearTimeout(t); }, []);
  const { cams: heroCams, status: heroCamStatus } = useSurfCams();
  const b = all.find(x => x.id === spot);
  // Sticky "now" bar: appears once the current-conditions hero scrolls under the
  // header, so surf height / rating / wind stay visible down the long page.
  const heroRef = useSfRef(null);
  const dayRef = useSfRef(null);
  const tabsRef = useSfRef(null);
  const [tab, setTab] = useSfState('live');
  const [showNow, setShowNow] = useSfState(false);
  const [headerH, setHeaderH] = useSfState(56);
  const onTab = t => { setTab(t); const el = tabsRef.current;
    if (el) { const top = el.getBoundingClientRect().top + window.scrollY - headerH - 4; if (window.scrollY > top) window.scrollTo({ top, behavior: 'auto' }); } };
  useSfEffect(() => {
    const hdr = typeof document !== 'undefined' && document.querySelector('.st-header');
    const hh = hdr ? hdr.offsetHeight : 56;
    setHeaderH(hh);
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setShowNow(!e.isIntersecting),
      { rootMargin: `-${hh + 2}px 0px 0px 0px`, threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [spot, b]);
  if (!b) {
    if (!extra && !tried) return <div className="sf-wrap"><p className="sf-muted">Loading…</p></div>;
    return (
      <div className="sf-wrap">
        <h1 className="sf-title">Spot not found</h1>
        <p className="sf-muted">We don't have a forecast for “{spot}”. <a {...sfLinkProps(navigate, { sub: 'forecast' })}>See all breaks →</a></p>
      </div>
    );
  }
  const dk = day || (days[0] && days[0].key);
  const dayObj = days.find(d => d.key === dk);
  const am = sfPick(b.hours, dk, 7), pm = sfPick(b.hours, dk, 13);
  const ref = am || pm;
  const steps = b.hours.filter(h => sfDayKey(h.t) === dk);
  const bw = dk ? sfBestWindow(b.hours, dk, data.sun) : null;
  const buoy = data.buoys && data.buoys[b.buoy];
  const near = all.filter(x => x.id !== b.id).map(x => ({ x, d: Math.abs(x.lat - b.lat) + Math.abs(x.lon - b.lon) }))
    .sort((p, q) => p.d - q.d).slice(0, 4).map(p => p.x);
  const swellTxt = w => `${Math.round(((w % 360) + 360) % 360)}°`;
  const nowH = b.hours[sfNearestStep(b.hours)];
  return (
    <div className="sf-wrap st-break">
      {showNow && nowH && (
        <div className="st-nowbar" style={{ top: headerH }} onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
             role="button" tabIndex={0} aria-label={`${b.name} now: back to top`}>
          <span className="st-nowbar-name">{b.name}</span>
          <span className="st-nowbar-surf">{nowH.faceFt[0]}–{nowH.faceFt[1]}<small> ft</small></span>
          <span className={sfRatingClass(nowH.label)}>{sfTitle(nowH.label)}</span>
          {nowH.windKt != null && (
            <span className={`st-nowbar-wind nb-w-${sfWindClass(nowH.windType)}`}>
              {nowH.windFrom != null && <i className="st-nowbar-arr" style={{ transform: `rotate(${(nowH.windFrom + 180) % 360}deg)` }} aria-hidden="true">↑</i>}
              {nowH.windKt}<small> kt</small>
            </span>
          )}
        </div>
      )}
      <SurfSpotHero b={b} nowH={nowH} cams={heroCams} status={heroCamStatus} navigate={navigate} favs={favs} toggleFav={toggleFav}/>
      <div className="sf-sh-meta">
        <span className="sf-chip">Model forecast</span>
        {b.defaults && <span className="sf-chip sf-chip-warn">Default settings</span>}
        <SurfShareBtn b={b} data={data}/>
        <span className="sf-sh-sub">{b.area} · {b.type === 'reef' ? 'reef' : 'beach'} · faces {sfDir(b.shoreNormal)} ({Math.round(b.shoreNormal)}°) · updated {sfLocal(data.generatedAt, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      </div>
      <div ref={heroRef}><SurfEssentials data={data} b={b} h={b.hours[sfNearestStep(b.hours)]} nowLabel="now"/></div>
      {b.note && <div className="sf-note st-note" role="note">{b.note}</div>}
      <div className="st-tabs" ref={tabsRef} role="tablist" aria-label="Break sections">
        {[['live', 'Live'], ['forecast', 'Forecast'], ['analysis', 'Analysis']].map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id}
                  className={`st-tab2${tab === id ? ' on' : ''}`} onClick={() => onTab(id)}>{label}</button>
        ))}
      </div>

      {tab === 'live' && (
        <>
          <SurfBreakCams spot={b.id} navigate={navigate}/>
          <SurfDiscussion b={b} data={data} days={days}/>
          <SurfNearby near={near} navigate={navigate}/>
        </>
      )}

      {tab === 'forecast' && (
        <>
          <SurfSwellWatch hours={b.hours} days={days} selected={dk}
            onDay={k => { setDay(k); const el = dayRef.current;
              if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - headerH - 8, behavior: 'smooth' }); }}/>
          <div ref={dayRef}><SurfDays days={days} day={dk} setDay={setDay}/></div>
          <div className="st-break-top">
            <div className="st-slots">
              <SurfSlot h={am} label="Morning" def={b.defaults}/>
              <SurfSlot h={pm} label="Afternoon" def={b.defaults}/>
            </div>
            <SurfBest bw={bw} isToday={days[0] && days[0].key === dk} dayLabel={dayObj ? dayObj.wd : ''}/>
          </div>
          <div className="st-panel">
            <div className="sf-sec-h">Surf height · 7-day forecast</div>
            <SurfForecastGraph hours={b.hours} sun={data.sun}/>
            <div className="sf-sec-h" style={{ marginTop: '14px' }}>By time of day · {dayObj ? dayObj.label : ''}</div>
            <div className="sf-steps" role="table" aria-label={`${b.name} by time of day`}>
              <div className="sf-step sf-step-h" role="row">
                <span>Time</span><span>Surf</span><span className="sf-nocase">kJ</span><span>Wind</span><span>Tide</span><span>Rating</span>
              </div>
              {steps.map(h => (
                <div key={h.t} className={`sf-step${sfIsDay(h.t, data.sun) ? '' : ' night'}`} role="row">
                  <span>{sfClock(h.t)}</span>
                  <span>{h.faceFt[0]}–{h.faceFt[1]} ft{sfSets(h) != null && <small className="sf-sets"> · sets {sfSets(h)}</small>}</span>
                  <span>{h.energyKj != null ? h.energyKj : '—'}</span>
                  <span>{h.windKt == null ? '—' : `${h.windKt} kt ${sfDir(h.windFrom)}`}</span>
                  <span>{h.tideFt == null ? '—' : h.tideFt}</span>
                  <span className={sfRatingClass(h.label)}>{h.score.toFixed(1)}</span>
                </div>
              ))}
            </div>
            {ref && (
              <p className="st-fine">
                Offshore swell (not surf): {(ref.hsM * SF_FT).toFixed(1)} ft @ {Math.round(ref.tpS)} s {sfDir(ref.dpDeg)} ({ref.dpDeg}°)
                {ref.energyKj != null ? `, ${ref.energyKj} kJ` : ''}.
                {ref.conf !== 'high' ? (ref.shelterRisk ? ' Medium confidence: the model may under-call this swell here.'
                  : ref.offBuoy ? ' Medium confidence: model off the live buoy.'
                  : ` ${ref.conf[0].toUpperCase() + ref.conf.slice(1)} confidence this far out.`) : ''}
                {ref.modelsDisagree ? ' The two wave models disagree for this time.' : ''}
              </p>
            )}
          </div>
          <div className="st-two">
            <div className="st-panel">
              <div className="sf-sec-h">Wind · {dayObj ? dayObj.label : ''}</div>
              <SurfWind steps={steps} sun={data.sun}/>
            </div>
            <div className="st-panel">
              <div className="sf-sec-h">Tide · La Jolla{!b.defaults && b.tideWindow ? ` · best ${b.tideWindow[0]} to ${b.tideWindow[1]} ft` : ''}</div>
              <SurfTide tides={data.tides} dayKey={dk} sun={data.sun} win={b.defaults ? null : b.tideWindow} marks={steps.map(h => sfFrac(h.t))}/>
            </div>
          </div>
          <div className="st-panel">
            <div className="sf-sec-h">7-day outlook</div>
            <SurfStrip b={b} days={days} dayKey={dk} sun={data.sun} onDay={setDay}/>
            <SurfLegend/>
          </div>
          <SurfSwellDetail hours={b.hours} sun={data.sun}/>
          {b.defaults && (
            <div className="sf-def-box">
              <b>Default settings:</b> not tuned yet, so the rating stops at Fair.
            </div>
          )}
        </>
      )}

      {tab === 'analysis' && (
        <>
          <div className="st-panel" id="compass">
            <SurfCompass b={b} sun={data.sun} data={data} title="Spot compass"/>
          </div>
          {window.SurfScorecard && (data.verification || {}).scorecard && (
            <div className="st-panel">
              <div className="sf-sec-h">Forecast accuracy</div>
              <p className="st-fine" style={{ margin: '0 0 10px' }}>Most surf sites never show this. We check our breaking-surf height against what actually broke — and publish it.</p>
              <window.SurfScorecard card={data.verification.scorecard}/>
            </div>
          )}
          <SurfDaylight sun={data.sun} dayKey={dk}/>
          <SurfTideTable tides={data.tides} days={days}/>
          <div className="st-panel">
            <div className="sf-sec-h">Details</div>
            <p className="st-fine">
              Model point {b.mop} ({b.mopDepthM} m)
              {buoy ? ` · Buoy ${buoy.station}: swell ${buoy.hsFt} ft · ${Math.round(buoy.tpS)} s ${sfDir(buoy.dpDeg)}, ${sfLocal(buoy.t, { hour: 'numeric', minute: '2-digit' })}` : ''}
            </p>
          </div>
          <SurfAbout data={data} extra={extra} compact hideScorecard/>
        </>
      )}
    </div>
  );
}

function SurfAbout({ data, extra, compact, hideScorecard }) {
  const v = data.verification || {};
  return (
    <section className="sf-about">
      <p className="sf-about-line">Surf = breaking face height at the beach. Swell = offshore wave height. Check NWS rip current risk before you go.</p>
      <details className="sf-about-more">
      <summary>How it works &amp; accuracy</summary>
      {!compact && <p>{data.method}</p>}
      <div className="sf-checked">
        {v.observed && <p><b>Surf height vs observed breaking surf:</b> {v.observed}</p>}
        {!hideScorecard && window.SurfScorecard && <window.SurfScorecard card={v.scorecard}/>}
        <p>
          <b>Secondary check, swell model:</b> {v.what}. Over {v.testPeriod}, its wave-height error was{' '}
          {v.hsRmseM ? `${(v.hsRmseM.blend * SF_FT).toFixed(1)} ft (RMS)` : '—'}, better than{' '}
          {(v.beats || []).join(' and ')}. This is wave height at the buoys, not surf height. {v.leadNote}
        </p>
        {v.wind && <p><b>Wind:</b> {v.wind}</p>}
        <p><b>Not yet checked:</b> {v.notVerified} {v.scale} Ratings top out at Fair–Good: a model alone can't call a day Good or Epic.</p>
      </div>
      <p className="sf-muted">Occasional sets run larger. Best window is the highest-rated daylight 3-hour step. Sun times are for La Jolla; water temperature is the latest CDIP buoy reading.{extra ? ' "Default settings" spots use generic break settings, not yet tuned, and update about twice a day.' : ''}</p>
      </details>
      <p className="sf-credits">{(data.credits || []).concat(data.waterTemp ? [`Water temperature: CDIP buoy ${data.waterTemp.station}`] : [], ['Map tiles: Esri, © OpenStreetMap contributors'], extra && extra.sources ? [extra.sources] : []).join(' · ')}</p>
    </section>
  );
}

// ── Live cams (/sd/surf/cams) ─────────────────────────────────────────────
// Cam list: api/v1/surf_cams.json (hand-edited). Daily status from
// src/surf/cams.py: api/v1/surf_cams_status.json (optional). Only YouTube
// streams whose operators allow embedding. Nothing loads from YouTube except a
// still picture until someone taps a cam; then one youtube-nocookie player.
function useSurfCams() {
  const [st, setSt] = useSfState({ cams: null, status: null, error: false });
  useSfEffect(() => {
    let alive = true;
    const day = new Date().toISOString().slice(0, 13);
    Promise.all([
      fetch('/api/v1/surf_cams.json?h=' + day).then(r => (r.ok ? r.json() : Promise.reject(r.status))),
      fetch('/api/v1/surf_cams_status.json?h=' + day).then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([list, status]) => {
      if (!alive) return;
      // a status file older than its staleAfterHours says nothing: show the cams
      const fresh = status && status.generatedAt && (Date.now() - Date.parse(status.generatedAt)) / 36e5 < (status.staleAfterHours || 72);
      setSt({ cams: (list && list.cams) || [], status: fresh ? status.cams || {} : {}, error: false });
    }).catch(() => { if (alive) setSt({ cams: [], status: {}, error: true }); });
    return () => { alive = false; };
  }, []);
  return st;
}

function sfCamOffline(status, id) {
  const s = status && status[id];
  return s && s.status === 'offline' ? s : null;
}

function SurfCamCard({ cam, status, playing, onPlay, focus, names, rates, navigate }) {
  const off = sfCamOffline(status, cam.id);
  const ref = useSfRef(null);
  useSfEffect(() => { if (focus && ref.current) ref.current.scrollIntoView({ block: 'center' }); }, [focus]);
  const sky = cam.source === 'skyline' && cam.skyline;
  const yt = encodeURIComponent(cam.youtube || '');
  const watch = sky ? sky.page : `https://www.youtube.com/watch?v=${yt}`;
  const spotLinks = ids => ids.filter(id => names[id]).map((id, i) => (
    <React.Fragment key={id}>{i ? ', ' : ''}<a {...sfLinkProps(navigate, { sub: 'break', spot: id })}>{names[id]}</a></React.Fragment>
  ));
  return (
    <li ref={ref} id={'cam-' + cam.id} className={`st-cam${off ? ' off' : ''}${focus ? ' focus' : ''}`}>
      <div className="st-cam-frame">
        {off ? (
          <div className="st-cam-off" role="status">
            <b>Cam offline</b>
            <span>{off.reason}</span>
            {off.lastSeen && <span>Last seen live {sfLocal(off.lastSeen, { month: 'short', day: 'numeric' })}.</span>}
            <a href={cam.operator.url} target="_blank" rel="noopener noreferrer">Check {cam.operator.name.replace(/ \(.*\)$/, '')}{sky ? '' : ' on YouTube'} ↗</a>
          </div>
        ) : sky ? (
          // SkylineWebcams' own Embed code, unmodified (their terms): a live still that links to their player.
          <div className="st-cam-sky">
            <div className="st-cam-sky-embed" dangerouslySetInnerHTML={{ __html: sky.embedHtml }}/>
            <span className="st-cam-live">Live</span>
            <span className="st-cam-sky-go" aria-hidden="true">Watch on SkylineWebcams ↗</span>
          </div>
        ) : playing ? (
          <iframe src={`https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&mute=1&playsinline=1&rel=0`}
                  title={`${cam.name} live cam`} loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
                  allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen/>
        ) : (
          <button type="button" className="st-cam-play" onClick={onPlay} aria-label={`Play ${cam.name} live cam`}>
            <img src={`https://i.ytimg.com/vi/${yt}/hqdefault_live.jpg`} alt="" loading="lazy" decoding="async"
                 onError={e => { if (!/hqdefault\.jpg$/.test(e.currentTarget.src)) e.currentTarget.src = `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`; }}/>
            <span className="st-cam-live">Live</span>
            <span className="st-cam-btn" aria-hidden="true"/>
          </button>
        )}
      </div>
      <div className="st-cam-body">
        <div className="st-cam-name-row">
          <div className="st-cam-name">{cam.name}</div>
          {(() => {
            const sid = (cam.covers && cam.covers[0]) || (cam.near && cam.near[0]);
            const r = sid && rates && rates[sid];
            return r ? (
              <a className="st-cam-cond" {...sfLinkProps(navigate, { sub: 'break', spot: sid })} title={`${names[sid]} forecast`}>
                <span className={sfRatingClass(r.label)}>{sfTitle(r.label)}</span>
                <span className="st-cam-cond-ft">{r.faceFt[0]}–{r.faceFt[1]} ft</span>
              </a>
            ) : null;
          })()}
        </div>
        <div className="st-cam-by">
          Cam by <a href={cam.operator.url} target="_blank" rel="noopener noreferrer">{cam.operator.name}</a>
          {!off && !sky && <> · <a href={watch} target="_blank" rel="noopener noreferrer">YouTube ↗</a></>}
        </div>
        {cam.covers.length > 0 && <div className="st-cam-spots"><span>In view:</span> {spotLinks(cam.covers)}</div>}
        {cam.near.length > 0 && <div className="st-cam-spots"><span>Nearby:</span> {spotLinks(cam.near)}</div>}
        {cam.note && <p className="st-cam-note">{cam.note}</p>}
      </div>
    </li>
  );
}

function SurfCamsPage({ ctx, navigate, camId }) {
  const { cams, status, error } = useSurfCams();
  const [playing, setPlaying] = useSfState(null);
  useSfEffect(() => { if (!camId) window.scrollTo(0, 0); }, []);
  const names = {}, rates = {};
  (ctx.all || []).forEach(b => { names[b.id] = b.name; const [now] = sfNowNext(b.hours); if (now) rates[b.id] = now; });
  if (!cams) return <div className="sf-wrap"><h1 className="sf-title">Live cams</h1><p className="sf-muted">Loading cams…</p></div>;
  if (error || !cams.length) return <div className="sf-wrap"><h1 className="sf-title">Live cams</h1><p className="sf-muted">The cam list is unavailable right now.</p></div>;
  const surf = cams.filter(c => c.kind === 'surf');   // owner rule: surf breaks only, no harbour/bay cams
  const areas = SF_AREAS.map(a => a[1]).filter(a => surf.some(c => c.area === a));
  surf.forEach(c => { if (areas.indexOf(c.area) < 0) areas.push(c.area); });
  const card = c => (
    <SurfCamCard key={c.id} cam={c} status={status} names={names} rates={rates} navigate={navigate} focus={camId === c.id}
                 playing={playing === c.id} onPlay={() => setPlaying(c.id)}/>
  );
  const nOff = surf.filter(c => sfCamOffline(status, c.id)).length;
  return (
    <div className="sf-wrap st-cams">
      <div className="sf-top">
        <h1 className="sf-title">Live cams</h1>
        <span className="sf-chip">{surf.length - nOff} of {surf.length} online</span>
      </div>
      <p className="sf-muted st-sub">Tap a cam to play.</p>

      <section className="st-sec" aria-labelledby="st-cams-surf">
        <h2 className="st-h2" id="st-cams-surf">Surf cams</h2>
        {areas.map(a => (
          <div key={a} className="st-cam-area">
            <h3 className="st-h3">{a}</h3>
            <ul className="st-cam-grid">{surf.filter(c => c.area === a).map(card)}</ul>
          </div>
        ))}
      </section>

      <p className="st-fine">
        Cams belong to their operators; tap through to support them. Checked daily.
      </p>
    </div>
  );
}

// Break page: "Live cam" links for any cam whose view covers this break.
function SurfBreakCams({ spot, navigate }) {
  const { cams, status } = useSurfCams();
  const mine = (cams || []).filter(c => c.covers.indexOf(spot) >= 0);
  if (!mine.length) return null;
  return (
    <div className="st-break-cams">
      {mine.map(c => {
        const off = sfCamOffline(status, c.id);
        return (
          <a key={c.id} className={`st-cam-link${off ? ' off' : ''}`} {...sfLinkProps(navigate, { sub: 'cams', spot: c.id })}>
            <span className="st-cam-dot" aria-hidden="true"/>{off ? 'Cam offline' : 'Live cam'}: {c.name} →
          </a>
        );
      })}
    </div>
  );
}

function sfAgo(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
}

// Live buoys tab (/sd/surf/buoys): current readings from the Scripps CDIP
// nearshore buoys, newest first, each labelled by the SD area it covers and
// linked to the breaks it feeds. Offshore swell, not surf height.
function SurfBuoysPage({ ctx, navigate }) {
  const { data, all } = ctx;
  const buoys = data.buoys || {};
  const meta = {};
  all.forEach(b => { if (!b.buoy) return;
    (meta[b.buoy] = meta[b.buoy] || { spots: [], lats: [], area: b.area }).spots.push(b);
    meta[b.buoy].lats.push(b.lat); });
  const rows = Object.keys(buoys).map(id => {
    const m = meta[id] || { spots: [], lats: [] };
    return { id, r: buoys[id], spots: m.spots, area: m.area,
      lat: m.lats.length ? m.lats.reduce((a, c) => a + c, 0) / m.lats.length : 0 };
  }).sort((a, b) => b.lat - a.lat);
  return (
    <div className="sf-wrap">
      <SurfTopBar title="Live buoys" data={data} chip="Live · CDIP"/>
      <p className="sf-muted st-buoys-sub">Current readings from the Scripps CDIP nearshore buoys — swell just offshore (not surf height), north to south.</p>
      {rows.length === 0 && <p className="sf-muted">No buoy readings available right now.</p>}
      <div className="st-buoys">
        {rows.map(({ id, r, spots, area }) => (
          <div key={id} className="st-buoy">
            <div className="st-buoy-head">
              <span className="st-buoy-name"><SurfMetricIcon k="swell"/>CDIP {id}{area ? <small> · {area}</small> : ''}</span>
              <span className="st-buoy-age">{sfAgo(r.t)}</span>
            </div>
            <div className="st-buoy-read">
              <span className="st-buoy-cell"><b>{r.hsFt}<small> ft</small></b><span>Wave height</span></span>
              <span className="st-buoy-cell"><b>{Math.round(r.tpS)}<small> s</small></b><span>Period</span></span>
              <span className="st-buoy-cell"><b><i className="st-buoy-arr" style={{ transform: `rotate(${(r.dpDeg + 180) % 360}deg)` }} aria-hidden="true">↑</i>{sfDir(r.dpDeg)}</b><span>From {Math.round(r.dpDeg)}°</span></span>
            </div>
            {spots.length > 0 && (
              <div className="st-buoy-spots">Feeds {spots.slice(0, 4).map((s, i) => (
                <span key={s.id}>{i > 0 ? ', ' : ''}<a {...sfLinkProps(navigate, { sub: 'break', spot: s.id })}>{s.name}</a></span>
              ))}</div>
            )}
          </div>
        ))}
      </div>
      <p className="sf-credits st-buoys-credit">Buoy data: Coastal Data Information Program (CDIP), Scripps Institution of Oceanography. Wave height = significant wave height (Hs); period = peak period (Tp); direction is where the swell comes from.</p>
    </div>
  );
}

// ── Fishing grounds: offshore marine forecast at the SD banks, from
// web/api/v1/offshore.json (src/surf/offshore.py). Model open-water conditions
// — wind, swell, seas and a plain "fishable" read — NOT navigation.
//
// PARKED: this is a FISHING feature, so it's not wired into the Surftracker nav
// (that's surf). The backend keeps generating offshore.json; SurfGroundsPage +
// useOffshore are kept here, ready to surface on the Tunatracker fishing side.
function useOffshore() {
  const [st, setSt] = useSfState({ data: null, status: 'loading' });
  useSfEffect(() => {
    let alive = true;
    const h = new Date().toISOString().slice(0, 13);
    fetch('/api/v1/offshore.json?h=' + h)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(j => { if (alive) setSt({ data: j, status: 'ok' }); })
      .catch(() => { if (alive) setSt({ data: null, status: 'none' }); });
    return () => { alive = false; };
  }, []);
  return st;
}

const OG_LABEL = { prime: 'Prime', good: 'Fishable', fair: 'Sloppy', rough: 'Rough', gale: 'Dangerous', unknown: '—' };

function SurfGroundsPage({ ctx, navigate }) {
  const { data } = ctx;
  const { data: off, status } = useOffshore();
  const [dayIdx, setDayIdx] = useSfState(0);
  const grounds = (off && off.grounds) || [];
  const dayAxis = (grounds[0] && grounds[0].days) || [];
  const di = Math.min(dayIdx, Math.max(0, dayAxis.length - 1));
  return (
    <div className="sf-wrap">
      <SurfTopBar title="Fishing grounds" data={data} chip="Model · offshore"/>
      <p className="sf-muted st-buoys-sub">Open-water wind, swell and seas at the San Diego banks — and whether it looks fishable. Model forecast at approximate bank centers; decision support, not navigation.</p>

      {status === 'loading' && <p className="sf-muted">Loading offshore forecast…</p>}
      {status === 'none' && (
        <div className="st-panel og-empty">
          <p><b>The offshore forecast will appear after the next data run.</b></p>
          <p className="sf-muted">This board is populated by the hourly pipeline. In the meantime, the NWS coastal waters forecast and the live buoys tab have current conditions.</p>
          <p><a className="sf-go" {...sfLinkProps(navigate, { sub: 'buoys' })}>Live buoys →</a></p>
        </div>
      )}

      {status === 'ok' && dayAxis.length > 0 && (
        <>
          <div className="sf-days" role="tablist" aria-label="Forecast day">
            {dayAxis.map((d, i) => (
              <button key={d.date} type="button" role="tab" aria-selected={i === di}
                      className={`sf-day${i === di ? ' on' : ''}`} onClick={() => setDayIdx(i)}>
                {i === 0 ? 'Today' : d.wd}
              </button>
            ))}
          </div>

          <div className="st-grounds">
            {grounds.map(g => {
              const day = g.days[di] || {};
              const key = day.rate || 'unknown';
              return (
                <div key={g.id} className={`st-ground og-${key}`}>
                  <div className="st-ground-head">
                    <span className="st-ground-name">{g.name}<small> · ~{g.nm} nm {g.bearing}</small></span>
                    <span className={`og-pill og-${key}`}>{day.label || '—'}</span>
                  </div>
                  <div className="st-ground-read">
                    <span className="st-ground-cell"><b>{day.seaLo != null ? `${day.seaLo}–${day.seaHi}` : '—'}<small> ft</small></b><span>Seas</span></span>
                    <span className="st-ground-cell"><b>{day.swellFt != null ? day.swellFt : '—'}<small> ft</small>{day.swellS != null ? <small> {day.swellS}s</small> : ''}</b><span>Swell{day.swellDir != null ? ` ${sfDir(day.swellDir)}` : ''}</span></span>
                    <span className="st-ground-cell"><b>{day.windLo != null ? `${day.windLo}–${day.windHi}` : '—'}<small> kt</small></b><span>Wind{day.windDir != null ? ` ${sfDir(day.windDir)}` : ''}</span></span>
                    <span className="st-ground-cell"><b>{day.dawnWindKt != null ? day.dawnWindKt : '—'}<small> kt</small></b><span>Dawn</span></span>
                  </div>
                  <div className="st-ground-strip" aria-hidden="true">
                    {g.days.map((d2, i) => (
                      <button key={d2.date} type="button" title={`${d2.wd}: ${d2.label}`}
                              className={`og-cell og-${d2.rate || 'unknown'}${i === di ? ' on' : ''}`}
                              onClick={() => setDayIdx(i)}><span>{d2.wd[0]}</span></button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="og-legend" aria-hidden="true">
            {['prime', 'good', 'fair', 'rough', 'gale'].map(k => (
              <span key={k} className="og-leg"><i className={`og-sw og-${k}`}/>{OG_LABEL[k]}</span>
            ))}
          </div>
          <p className="sf-credits">{off.note} Source: {off.source}. Gusts can run well above the sustained wind shown. Always check the official NWS marine forecast before heading out.</p>
        </>
      )}
    </div>
  );
}

function SurfView({ navigate, sub, spot }) {
  const ctx = useSurfAll();
  const [favs, toggleFav] = useSurfFavs();
  const { data, error } = ctx;
  if (error) return <div className="sf-wrap"><h1 className="sf-title">Surftracker</h1><p className="sf-muted">The surf forecast is unavailable right now.</p></div>;
  if (!data) return <div className="sf-wrap"><h1 className="sf-title">Surftracker</h1><p className="sf-muted">Loading surf forecast…</p></div>;
  const props = { ctx, navigate, favs, toggleFav };
  const page = sub === 'forecast' ? <SurfForecastPage {...props}/>
    : sub === 'map' ? <SurfMapPage {...props}/>
    : sub === 'cams' ? <SurfCamsPage {...props} camId={spot}/>
    : sub === 'buoys' ? <SurfBuoysPage {...props}/>
    : sub === 'break' && spot ? <SurfBreakPage {...props} spot={spot}/>
    : <SurfReport {...props}/>;
  // NWS surf alerts banner (surf-nws.jsx) above every Surftracker tab.
  return <>{window.SurfNwsAlerts && <window.SurfNwsAlerts alerts={data.nwsAlerts}/>}{page}</>;
}

window.SurfView = SurfView;
