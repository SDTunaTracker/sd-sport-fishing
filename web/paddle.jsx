// Paddle mode (stand-up paddling). Self-contained so it can move to its own
// site: own data (api/v1/paddle_spots.json, src/surf/paddle.py), own helpers,
// own CSS (pd-). The host passes navigation in as props:
//   <PaddleView spot={id|''} link={id => anchorProps} surfLink={surfId => anchorProps|null}/>
const { useState: usePdState, useEffect: usePdEffect } = React;

const PD_TZ = 'America/Los_Angeles';
const PD_DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const PD_KIND = { bay: 'Bay', harbour: 'Harbour', lagoon: 'Lagoon', coast: 'Beach' };
const _pdFmt = new Map();   // cached formatters: toLocaleString with a timeZone is ~35x slower per call
function pdTime(iso, opts) {
  const k = JSON.stringify(opts || {});
  let f = _pdFmt.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: PD_TZ }, opts)); _pdFmt.set(k, f); }
  return f.format(new Date(iso));
}
function pdDir(d) { return d == null ? '' : PD_DIRS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16]; }
function pdKey(label) { return label ? label.toLowerCase() : 'none'; }
function pdNow(hours) { const n = Date.now(); return hours.find(h => Date.parse(h.t) + 3600e3 > n) || hours[hours.length - 1]; }
function pdClock(iso) { return pdTime(iso, { hour: 'numeric', minute: '2-digit' }).replace(':00', ''); }
function pdHour24(iso) { return Number(pdTime(iso, { hour: 'numeric', hourCycle: 'h23' })); }
const PD_LBL = ['Hard', 'OK', 'Good'];
const pdRange = v => v.length ? (Math.min(...v) === Math.max(...v) ? `${Math.min(...v)}` : `${Math.min(...v)}–${Math.max(...v)}`) : '';
// The forecast for each day, sunrise to sunset: the day's usual rating, every hour's rating for
// the strip, morning and afternoon wind, surf, tide, and how the rating changes through the day.
function pdDays(s, sun) {
  const now = Date.now();
  return (sun || []).filter(d => Date.parse(d.sunset) > now).map(d => {
    const a = Date.parse(d.sunrise) - 1800e3, b = Date.parse(d.sunset);
    const hs = s.hours.filter(h => { const t = Date.parse(h.t); return t >= a && t <= b; });
    if (hs.length < 3) return null;
    const lv = hs.map(h => h.level).filter(l => l != null);
    // the middle hour's rating (lower middle on a tie): a day that's half Good, half Hard reads OK, not Good
    const level = lv.length ? lv.slice().sort((x, y) => x - y)[Math.floor((lv.length - 1) / 2)] : null;
    const half = pm => {
      const x = hs.filter(h => (pdHour24(h.t) >= 12) === pm && h.windKt != null);
      if (!x.length) return null;
      const top = x.reduce((m, h) => (h.windKt > m.windKt ? h : m), x[0]);
      const g = Math.max(...x.map(h => h.windGustKt || 0));
      const lo = Math.min(...x.map(h => h.windKt)), hi = top.windKt;
      return `${pm ? 'PM' : 'AM'} ${pdDir(top.windFrom)} ${lo === hi ? hi : `${lo}–${hi}`} kt${g > hi + 2 ? `, g${g}` : ''}`;
    };
    const runs = [];
    hs.filter(h => h.label).forEach(h => { const r = runs[runs.length - 1]; if (r && r.label === h.label) r.to = h.t; else runs.push({ label: h.label, from: h.t, to: h.t }); });
    const flow = !runs.length ? '' : runs.length === 1 ? `${runs[0].label || '—'} all day.`
      : runs.map((r, i) => (i < runs.length - 1 ? `${r.label} until ${pdClock(runs[i + 1].from)}` : r.label)).join(', then ') + '.';
    const face = hs.filter(h => h.faceFt).flatMap(h => h.faceFt), exit = hs.filter(h => h.exitFaceFt).flatMap(h => h.exitFaceFt);
    const tide = hs.map(h => h.tideFt).filter(t => t != null);
    const m = [half(false), half(true)].filter(Boolean);
    if (face.length) m.push(`Surf ${pdRange(face)} ft`);
    if (exit.length) m.push(`Inlet surf ${pdRange(exit)} ft`);
    if (tide.length) m.push(`Tide ${Math.min(...tide).toFixed(1)}–${Math.max(...tide).toFixed(1)} ft`);
    return { date: d.date, sun: d, hours: hs, level, label: level == null ? null : PD_LBL[level], meta: m, flow };
  }).filter(Boolean);
}
// Every daylight hour as a coloured block: the whole day at a glance.
function PaddleStrip({ hours }) {
  return (
    <span className="pd-strip" aria-hidden="true">
      {hours.map(h => <i key={h.t} className={'pd-sb pd-sb-' + pdKey(h.label)}/>)}
      <small>{pdTime(hours[0].t, { hour: 'numeric' })}</small><small>{pdTime(hours[hours.length - 1].t, { hour: 'numeric' })}</small>
    </span>
  );
}
function pdWetsuit(f) {
  if (f == null) return '';
  if (f >= 70) return 'Boardshorts or spring suit';
  if (f >= 64) return 'Spring suit or 2 mm';
  if (f >= 58) return '3/2 wetsuit';
  return 'Full wetsuit, cold water';
}
function pdTideAt(t, ms) {
  const p = (t && t.hourly) || [];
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
const pdGist = r => String(r || '').replace(/[\d.–-]+/g, '#').replace(/\b(N|NNE|NE|ENE|E|ESE|SE|SSE|S|SSW|SW|WSW|W|WNW|NW|NNW)\b/g, '');
const PD_BUOY = { '201': 'Scripps Pier buoy', '220': 'Mission Bay buoy', '213': 'San Pedro South buoy', '092': 'San Pedro buoy',
                  '028': 'Santa Monica Bay buoy', '076': 'Diablo Canyon buoy' };
// Regions, south to north (paddle_spots.json "regions"); older files have San Diego only.
const PD_REGIONS = [['sd', 'San Diego'], ['oc', 'Orange County'], ['la', 'Los Angeles'], ['cc', 'Central Coast']];
const pdRegion = s => s.region || 'sd';
const pdFace = (f, est) => (est ? '~' : '') + (f[0] === f[1] ? f[1] : f[0] + '–' + f[1]) + ' ft';
const pdWater = (pd, s) => { const r = (pd.regions || []).find(x => x.id === pdRegion(s)); return r ? r.waterTemp : pd.waterTemp; };
function pdUpdated(iso) { return `${pdTime(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' })} PT`; }

// How the ratings work: replaces the bare "Rule of thumb" chip.
function PaddleHow() {
  const [open, setOpen] = usePdState(false);
  return (
    <>
      <button type="button" className="pd-chip pd-how-btn" aria-expanded={open} onClick={() => setOpen(!open)}>How ratings work</button>
      {open && (
        <div className="pd-how">
          <p><b>Good / OK / Hard</b> is a simple rule of thumb from the forecast, not a verified model. It looks at:</p>
          <ul>
            <li><b>Wind</b>, counting gusts at 70%. Offshore or cross-offshore wind over 8 kt at a beach is always Hard: it can push you out to sea.</li>
            <li><b>Surf</b> you have to launch through at beach spots, set for prone paddlers: up to 3 ft is Good, 4 to 5 ft is OK, 6 ft and up is Hard. The same goes for the surf at the Agua Hedionda inlet.</li>
            <li><b>Current</b> at the San Diego Bay entrance, and outgoing tide near harbour and lagoon mouths.</li>
          </ul>
          <p>Each day's forecast runs sunrise to sunset; the day's rating is the middle of its hourly ratings, and the coloured strip shows every hour. Always check the water yourself before you go.</p>
        </div>
      )}
    </>
  );
}

// The day's tide as a small curve: highs and lows, now marked.
function PaddleTide({ tides, sun }) {
  if (!tides || !tides.hourly || !sun) return null;
  const a = Date.parse(sun.sunrise) - 2 * 3600e3, b = Date.parse(sun.sunset) + 2 * 3600e3;
  const pts = tides.hourly.map(p => [Date.parse(p[0]), p[1]]).filter(p => p[0] >= a && p[0] <= b);
  if (pts.length < 4) return null;
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1]));
  const W = 320, H = 84, pad = 14;
  const x = t => ((t - a) / (b - a)) * W;
  const y = v => pad + (1 - (v - lo) / Math.max(0.5, hi - lo)) * (H - 2 * pad);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  const marks = (tides.hilo || []).filter(e => { const t = Date.parse(e.t); return t >= a && t <= b; });
  const now = Date.now();
  return (
    <figure className="pd-tide" aria-label="Tide for the day">
      <svg viewBox={`0 0 ${W} ${H + 14}`} role="img">
        <path d={`${d}L${x(pts[pts.length - 1][0]).toFixed(1)},${H}L${x(pts[0][0]).toFixed(1)},${H}Z`} className="pd-tide-fill"/>
        <path d={d} className="pd-tide-line"/>
        {now > a && now < b && <line x1={x(now)} x2={x(now)} y1="0" y2={H} className="pd-tide-now"/>}
        {marks.map(e => (
          <text key={e.t} x={Math.min(W - 26, Math.max(26, x(Date.parse(e.t))))} y={e.type === 'H' ? y(e.ft) - 4 : Math.min(H - 2, y(e.ft) + 12)} textAnchor="middle" className="pd-tide-lbl">
            {e.type === 'H' ? 'H' : 'L'} {Number(e.ft).toFixed(1)}
          </text>
        ))}
        {[Date.parse(sun.sunrise), Date.parse(sun.sunset)].map((t, i) => (
          <text key={i} x={Math.min(W - 28, Math.max(28, x(t)))} y={H + 12} textAnchor="middle" className="pd-tide-ax">{i ? 'Sunset' : 'Sunrise'} {pdClock(new Date(t).toISOString())}</text>
        ))}
      </svg>
      <figcaption className="pd-src">Tide, {tides.name} (ft).</figcaption>
    </figure>
  );
}

function pdArrow(toward) {
  return <i className="pd-arr" style={{ transform: `rotate(${toward}deg)` }} aria-hidden="true">↑</i>;
}

function usePaddleData() {
  const [st, setSt] = usePdState({ data: null, error: false });
  usePdEffect(() => {
    let alive = true;
    const key = 'paddle_spots.json?h=' + new Date().toISOString().slice(0, 13);
    const pre = window.__ptPre && window.__ptPre[key];    // started early by index.html
    if (pre) delete window.__ptPre[key];
    (pre || fetch('/api/v1/' + key).then(r => (r.ok ? r.json() : Promise.reject(r.status))))
      .then(d => { if (alive) setSt({ data: d, error: false }); })
      .catch(() => { if (alive) setSt({ data: null, error: true }); });
    return () => { alive = false; };
  }, []);
  return st;
}

function PaddlePill({ label }) { return <span className={`pd-pill pd-${pdKey(label)}`}>{label || '—'}</span>; }

// Tide, wind, water, waves and (where NOAA predicts it) current, for one hour.
function PaddleTiles({ pd, s, h }) {
  const ms = h ? Date.parse(h.t) : Date.now();
  const tides = (pd.tides || {})[s.tideStation];
  const tide = pdTideAt(tides, ms);
  const rising = tide != null && pdTideAt(tides, ms + 30 * 60e3) > tide;
  const next = ((tides && tides.hilo) || []).find(x => Date.parse(x.t) > ms);
  const wt = pdWater(pd, s);
  const wind = h && h.windKt != null;
  const cur = h && h.current;
  return (
    <div className="pd-tiles">
      <div className="pd-tile">
        <span className="pd-k">Tide</span>
        <b>{tide != null ? `${tide.toFixed(1)} ft ${rising ? '↑' : '↓'}` : '—'}</b>
        <span className="pd-s">{next ? `${next.type === 'H' ? 'High' : 'Low'} ${next.ft} ft ${pdTime(next.t, { hour: 'numeric', minute: '2-digit' })}` : ''}</span>
        <span className="pd-src">{tides ? tides.name : ''}</span>
      </div>
      <div className="pd-tile">
        <span className="pd-k">Wind</span>
        <b>{wind ? <>{h.windFrom != null && pdArrow((h.windFrom + 180) % 360)}{h.windKt} kt</> : '—'}{wind && h.windGustKt != null && <small> g{h.windGustKt}</small>}</b>
        <span className="pd-s">{wind ? pdDir(h.windFrom) : ''}</span>
        {pd.windNote && <span className="pd-src">From last update</span>}
      </div>
      <div className="pd-tile">
        <span className="pd-k">Water</span>
        <b>{wt ? `${wt.f}°F` : '—'}</b>
        <span className="pd-s">{wt ? pdWetsuit(wt.f) : ''}</span>
        <span className="pd-src">{wt ? `${PD_BUOY[wt.station] || `Buoy ${wt.station}`}${s.kind === 'coast' ? '' : ', open coast'}` : ''}</span>
      </div>
      {s.exitSurf ? (
      <div className="pd-tile">
        <span className="pd-k">Surf at inlet</span>
        <b>{h && h.exitFaceFt ? `${h.exitFaceFt[0]}–${h.exitFaceFt[1]} ft` : '—'}</b>
        <span className="pd-s">Big surf makes it hard to paddle out</span>
      </div>
      ) : (
      <div className="pd-tile">
        <span className="pd-k">{s.kind === 'coast' ? 'Surf' : 'Waves'}</span>
        <b>{h && h.faceFt ? pdFace(h.faceFt, h.surfEst) : s.kind === 'coast' ? '—' : 'Flat'}</b>
        <span className="pd-s">{h && h.hsM != null ? `Swell ${(h.hsM * 3.281).toFixed(1)} ft, ${Math.round(h.tpS)} s ${pdDir(h.dpDeg)}` : s.kind === 'coast' ? '' : 'Sheltered'}{s.surfScored === false ? ', not in the rating' : ''}{s.surfEst ? ', estimate from the offshore forecast' : ''}</span>
      </div>
      )}
      {s.currentStation && (
        <div className="pd-tile">
          <span className="pd-k">Current</span>
          <b>{cur ? (cur.type === 'slack' ? 'Slack' : <>{cur.towardDeg != null && pdArrow(cur.towardDeg)}{cur.kt} kt</>) : '—'}</b>
          <span className="pd-s">{cur && cur.type !== 'slack' ? (cur.type === 'ebb' ? 'Ebb, outgoing' : 'Flood, incoming') : ''}</span>
          <span className="pd-src">{pd.currentStationName}{s.currentScored ? '' : ' (indicative)'}</span>
        </div>
      )}
    </div>
  );
}

// Area by latitude, north to south (spot ids change; the coast doesn't).
const PD_AREAS = [['north-county', 'North County', 33.0], ['la-jolla', 'La Jolla', 32.83],
                  ['mission-bay', 'Mission Bay', 32.75], ['sd-bay', 'San Diego Bay', -90]];
// San Diego spots by sub-area; spots elsewhere use their region as the area
const pdArea = s => ((s.region || 'sd') === 'sd' ? PD_AREAS.find(a => s.lat > a[2])
  : (PD_AREA_X[s.region] = PD_AREA_X[s.region] || [s.region, (PD_REGIONS.find(r => r[0] === s.region) || [0, s.region])[1], 99]));
const PD_AREA_X = {};

// The list shows the easy hours as plain numbers; only a warning gets a sentence.
function pdWhy(r) {
  const m = /^Light wind \(([^)]*)\)(?:, (.*?))?\.?$/.exec(r || '');
  if (!m) return r || '';
  const rest = m[2] && !/^(flat water|light conditions)$/.test(m[2]) ? '. ' + m[2][0].toUpperCase() + m[2].slice(1) : '';
  return 'Wind ' + m[1] + rest;
}
function PaddleRow({ s, h, week, link }) {
  return (
    <li>
      <a className="pd-row" {...link(s.id)}>
        <span className="pd-name">{s.name}<i>{PD_KIND[s.kind]}</i></span>
        <PaddlePill label={h && h.label}/>
        <span className="pd-why">{h ? pdWhy(h.reason) : ''}</span>
        <span className="pd-meta">
          {/* wind is already in the line above */}
          {h && h.tideFt != null && <span>Tide {h.tideFt.toFixed(1)} ft</span>}
          {h && h.faceFt && <span>Surf {pdFace(h.faceFt, h.surfEst)}</span>}
          {s.currentScored && h && h.current && h.current.type !== 'slack' && <span>{h.current.type === 'ebb' ? 'Ebb' : 'Flood'} {h.current.kt} kt</span>}
          {week.length > 0 && (
            <span className="pd-week" aria-label={'This week: ' + week.map(d => `${pdTime(d.sun.sunrise, { weekday: 'short' })} ${d.label}`).join(', ')}>
              {week.map(d => <i key={d.date} className={'pd-wk pd-' + pdKey(d.label)} aria-hidden="true">{pdTime(d.sun.sunrise, { weekday: 'short' }).slice(0, 2)}</i>)}
            </span>
          )}
        </span>
      </a>
    </li>
  );
}

function PaddleList({ pd, link, areas = true }) {
  const [order, setOrderState] = usePdState(() => {
    try { return localStorage.getItem('pd-order') === 'area' ? 'area' : 'best'; } catch (e) { return 'best'; }
  });
  const setOrder = v => { setOrderState(v); try { localStorage.setItem('pd-order', v); } catch (e) { /* private mode */ } };
  const rows = pd.spots.map(s => {
    const h = pdNow(s.hours);
    const week = pdDays(s, pd.sun);
    return { s, h, week, rank: h && h.level != null ? h.level : -1 };
  });
  const toggle = (
    <div className="pd-order-row">
    <div className="pd-order" role="group" aria-label="Order spots">
      {[['best', 'Best now'], ['area', 'By area']].map(([k, l]) => (
        <button key={k} type="button" className={'pd-order-b' + (order === k ? ' on' : '')} aria-pressed={order === k} onClick={() => setOrder(k)}>{l}</button>
      ))}
    </div>
    {rows.some(x => x.week.length) && <span className="pd-wk-key" aria-hidden="true">This week: <i className="pd-wk pd-good">Good</i><i className="pd-wk pd-ok">OK</i><i className="pd-wk pd-hard">Hard</i></span>}
    </div>
  );
  if (order === 'best') {
    const wk = r => r.week.reduce((t, d) => t + (d.level || 0), 0);
    rows.sort((a, b) => b.rank - a.rank || wk(b) - wk(a));
    return <>{toggle}<ol className="pd-list">{rows.map(r => <PaddleRow key={r.s.id} {...r} link={link}/>)}</ol></>;
  }
  rows.sort((a, b) => b.s.lat - a.s.lat);
  if (!areas) return <>{toggle}<ol className="pd-list">{rows.map(r => <PaddleRow key={r.s.id} {...r} link={link}/>)}</ol></>;   // north to south
  const groups = PD_AREAS.map(a => ({ a, rows: rows.filter(r => pdArea(r.s) === a) })).filter(g => g.rows.length);
  return (
    <>
      {toggle}
      <nav className="pd-jump" aria-label="Jump to area">
        {groups.map(g => <a key={g.a[0]} href={'#pd-' + g.a[0]} onClick={e => { e.preventDefault(); const el = document.getElementById('pd-' + g.a[0]); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>{g.a[1]}</a>)}
      </nav>
      {groups.map(g => (
        <section key={g.a[0]} className="pd-area" aria-labelledby={'pd-' + g.a[0]}>
          <h2 className="pd-area-h" id={'pd-' + g.a[0]}>{g.a[1]}</h2>
          <ol className="pd-list">{g.rows.map(r => <PaddleRow key={r.s.id} {...r} link={link}/>)}</ol>
        </section>
      ))}
    </>
  );
}

function PaddleSpot({ pd, s, link, surfLink }) {
  const [day, setDay] = usePdState(null);
  usePdEffect(() => { window.scrollTo(0, 0); }, [s.id]);
  usePdEffect(() => {
    if (!window.__setPageMeta) return;
    window.__setPageMeta({
      title: `${s.name} Paddle Conditions: Wind, Tide & 7-Day Paddle Forecast`,
      desc: `Paddleboard conditions at ${s.name} (${PD_KIND[s.kind].toLowerCase()}) right now and for the next 7 days: wind and gusts, tide, water temperature${s.kind === 'coast' ? ', surf' : ''} and a Good / OK / Hard rating for each day and hour.`,
      jsonld: { '@context': 'https://schema.org', '@type': 'Place', name: s.name,
        geo: { '@type': 'GeoCoordinates', latitude: s.lat, longitude: s.lon },
        address: { '@type': 'PostalAddress', addressRegion: 'CA', addressCountry: 'US' } },
    });
  }, [s.id]);
  const h = pdNow(s.hours);
  const days = pdDays(s, pd.sun);
  const dk = day || (days[0] && days[0].date);
  const sun = (pd.sun || []).find(x => x.date === dk);
  const steps = sun ? s.hours.filter(x => Date.parse(x.t) >= Date.parse(sun.sunrise) - 3600e3 && Date.parse(x.t) <= Date.parse(sun.sunset)) : [];
  const surf = s.surfRef && surfLink ? surfLink(s.surfRef) : null;
  return (
    <div className="pd-wrap">
      <a className="pd-crumb" {...link('')}>← All paddle spots</a>
      <div className="pd-top">
        <h1 className="pd-title">{s.name}</h1>
        <PaddleHow/>
      </div>
      <p className="pd-sub">{PD_KIND[s.kind]}{s.shoreNormal != null ? `, faces ${pdDir(s.shoreNormal)}` : ''}, updated {pdUpdated(pd.generatedAt)}</p>
      <div className={`pd-now pd-now-${pdKey(h && h.label)}`}>
        <PaddlePill label={h && h.label}/> <b>{h ? pdWhy(h.reason) : ''}</b>
      </div>
      <PaddleTiles pd={pd} s={s} h={h}/>
      {s.note && <p className="pd-note">{s.note}</p>}
      {surf && <p className="pd-sub"><a {...surf}>Surf forecast here →</a></p>}
      <section className="pd-panel">
        <h2 className="pd-h">7-day forecast</h2>
        <ul className="pd-days">
          {days.map(w => (
            <li key={w.date}>
              <button type="button" className={`pd-day${w.date === dk ? ' on' : ''}`} aria-pressed={w.date === dk} onClick={() => setDay(w.date)}>
                <span className="pd-d">{pdTime(w.sun.sunrise, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                <PaddlePill label={w.label}/>
                <PaddleStrip hours={w.hours}/>
                <span className="pd-m">{w.meta.map((t, i) => <span key={i} className="pd-mi">{t}</span>)}</span>
                <span className="pd-r">{w.flow}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="pd-panel">
        <h2 className="pd-h">{sun ? pdTime(sun.sunrise, { weekday: 'long' }) : ''} by hour <span className="pd-tz">PT</span></h2>
        <PaddleTide tides={(pd.tides || {})[s.tideStation]} sun={sun}/>
        <div className="pd-hours" role="table" aria-label={`${s.name} by hour`}>
          {steps.map((x, i) => (
            <div key={x.t} role="row" className="pd-hr">
              <span className="pd-hr-t">{pdTime(x.t, { hour: 'numeric' })}</span>
              <PaddlePill label={x.label}/>
              <span className="pd-hr-w">{x.windKt != null ? <>{x.windFrom != null && pdArrow((x.windFrom + 180) % 360)}{x.windKt} kt{x.windGustKt != null ? ` g${x.windGustKt}` : ''}</> : '—'}</span>
              <span className="pd-hr-x">{x.tideFt != null ? `Tide ${x.tideFt.toFixed(1)}` : ''}{x.faceFt ? `, Surf ${pdFace(x.faceFt, x.surfEst)}` : ''}{x.exitFaceFt ? `, Inlet surf ${x.exitFaceFt[0]}–${x.exitFaceFt[1]}` : ''}{x.current && x.current.type !== 'slack' ? `, ${x.current.type === 'ebb' ? 'Ebb' : 'Flood'} ${x.current.kt} kt` : ''}</span>
              {/* Only when the story changes: an hour that says the same thing as the one before (numbers aside) stays one line. */}
              <span className="pd-hr-r">{i && pdGist(x.reason) === pdGist(steps[i - 1].reason) ? '' : pdWhy(x.reason)}</span>
            </div>
          ))}
        </div>
      </section>
      <PaddleNearby pd={pd} s={s} link={link}/>
      <p className="pd-src pd-credit">{pd.sources}</p>
    </div>
  );
}

// Other spots in the same area, then the closest elsewhere, with their rating now:
// move between spots without going back to the list.
function PaddleNearby({ pd, s, link }) {
  const area = pdArea(s);
  const d = o => Math.hypot(o.lat - s.lat, (o.lon - s.lon) * Math.cos(s.lat * Math.PI / 180));
  const others = pd.spots.filter(o => o.id !== s.id).sort((a, b) =>
    (pdArea(a) === area ? 0 : 1) - (pdArea(b) === area ? 0 : 1) || d(a) - d(b)).slice(0, 5);
  if (!others.length) return null;
  return (
    <nav className="pd-panel pd-near" aria-label="Nearby spots">
      <h2 className="pd-h">Nearby spots</h2>
      <ul>
        {others.map(o => {
          const h = pdNow(o.hours);
          return (
            <li key={o.id}>
              <a {...link(o.id)}><span>{o.name}<i>{pdArea(o)[1]}</i></span><PaddlePill label={h && h.label}/></a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function PaddleView({ spot, link, surfLink }) {
  const { data: pd, error } = usePaddleData();
  const [region, setRegion0] = usePdState(() => { try { return localStorage.getItem('pd-region') || 'sd'; } catch (e) { return 'sd'; } });
  const setRegion = k => { setRegion0(k); try { localStorage.setItem('pd-region', k); } catch (e) { /* private mode */ } };
  if (error) return <div className="pd-wrap"><h1 className="pd-title">Paddle</h1><p className="pd-sub">Paddle forecast unavailable right now.</p></div>;
  if (!pd) return <div className="pd-wrap"><h1 className="pd-title">Paddle</h1><p className="pd-sub">Loading…</p></div>;
  const s = spot && pd.spots.find(x => x.id === spot);
  if (spot && !s) return <div className="pd-wrap"><h1 className="pd-title">Spot not found</h1><p className="pd-sub"><a {...link('')}>All paddle spots →</a></p></div>;
  if (s) return <PaddleSpot pd={pd} s={s} link={link} surfLink={surfLink}/>;
  const regions = PD_REGIONS.filter(([k]) => pd.spots.some(x => pdRegion(x) === k));
  const reg = regions.some(([k]) => k === region) ? region : 'sd';
  const regName = (regions.find(([k]) => k === reg) || PD_REGIONS[0])[1];
  const wt = pdWater(pd, { region: reg });
  const spots = pd.spots.filter(x => pdRegion(x) === reg);
  return (
    <div className="pd-wrap">
      <div className="pd-top">
        <h1 className="pd-title">{regName} paddle report</h1>
        <PaddleHow/>
      </div>
      {regions.length > 1 && (
        <div className="pd-regions" role="tablist" aria-label="Region">
          {regions.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={k === reg} className={k === reg ? 'on' : ''} onClick={() => setRegion(k)}>{l}</button>)}
        </div>
      )}
      <p className="pd-sub">Updated {pdUpdated(pd.generatedAt)}
        {wt ? `. Water ${wt.f}°F, ${pdWetsuit(wt.f).toLowerCase()}` : ''}{pd.windNote ? '. Wind from last update' : ''}</p>
      <PaddleList pd={{ ...pd, spots }} link={link} areas={reg === 'sd'}/>
      <p className="pd-src pd-credit">{pd.sources}</p>
    </div>
  );
}

window.PaddleView = PaddleView;
