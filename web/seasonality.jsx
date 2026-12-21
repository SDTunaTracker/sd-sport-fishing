// Seasonality view — species catch patterns by month
const { useMemo } = React;

// This year vs last year: fish per angler by month, two lines, direct-labeled.
function YoyChart({ rows, thisYear, lastYear, unit }) {
  const [hover, setHover] = React.useState(null);
  const W = 360, H = 190, padL = 34, padR = 44, padT = 12, padB = 24;
  const w = W - padL - padR, h = H - padT - padB, dx = w / 11;
  const vals = rows.flatMap(r => [r.cur, r.prev]).filter(v => v != null);
  const raw = Math.max(0.01, ...vals);
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50].find(st => raw / st <= 4) || 100;
  const max = Math.ceil(raw / step) * step;
  const x = i => padL + i * dx, y = v => padT + h - (v / max) * h;
  const path = key => rows.reduce((d, r, i) => r[key] == null ? d : d + (d && rows[i - 1] && rows[i - 1][key] != null ? ' L' : ' M') + x(i).toFixed(1) + ',' + y(r[key]).toFixed(1), '').trim();
  const last = key => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i][key] != null) return i; return -1; };
  const lc = last('cur'), lp = last('prev');
  const fmtV = v => v == null ? '–' : v.toFixed(2);
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => +(i * step).toFixed(2));
  let curLY = lc >= 0 ? y(rows[lc].cur) : 0, prevLY = lp >= 0 ? y(rows[lp].prev) : 0;
  if (lc === lp && Math.abs(curLY - prevLY) < 12) { if (curLY < prevLY) curLY -= 6, prevLY += 6; else curLY += 6, prevLY -= 6; }
  return (
    <div className="yoy-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img"
           aria-label={`${unit} by month, ${thisYear} vs ${lastYear}`}
           onMouseLeave={() => setHover(null)}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="#E5E7EB" strokeWidth="1"/>
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#66726A">{t}</text>
          </g>
        ))}
        {rows.map((r, i) => (i % 2 === 0) && (
          <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize="11" fill="#66726A">{r.label}</text>
        ))}
        <path d={path('prev')} fill="none" stroke="#8A94A6" strokeWidth="2" strokeDasharray="5 4" strokeLinecap="round"/>
        <path d={path('cur')} fill="none" stroke="#008566" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        {lp >= 0 && <text x={x(lp) + 6} y={prevLY + 4} fontSize="11" fill="#475569">{lastYear}</text>}
        {lc >= 0 && <text x={x(lc) + 6} y={curLY + 4} fontSize="11" fontWeight="700" fill="#1F2A24">{thisYear}</text>}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + h} stroke="#9CA3AF" strokeWidth="1"/>}
        {hover != null && rows[hover].prev != null && <circle cx={x(hover)} cy={y(rows[hover].prev)} r="4" fill="#8A94A6" stroke="#fff" strokeWidth="2"/>}
        {hover != null && rows[hover].cur != null && <circle cx={x(hover)} cy={y(rows[hover].cur)} r="4" fill="#008566" stroke="#fff" strokeWidth="2"/>}
        {rows.map((r, i) => (
          <rect key={i} x={x(i) - dx / 2} y={padT} width={dx} height={h} fill="transparent"
                onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}/>
        ))}
      </svg>
      <div className="yoy-tip" aria-live="polite">
        {hover == null
          ? <span>Tap a month</span>
          : <span><b>{rows[hover].label}</b> · {thisYear} <b>{fmtV(rows[hover].cur)}</b> · {lastYear} {fmtV(rows[hover].prev)}</span>}
      </div>
    </div>
  );
}
function SeasonalityView({ filters, setFilters, navigate, regions }) {
  const trips = useMemo(() => SDA.filterTrips(filters, regions), [filters, regions]);
  const monthly = useMemo(() => SDA.monthlyTrend(trips, filters.species), [trips, filters.species]);

  const yoy = useMemo(() => {
    const all = SDA.filterTrips({ ...filters, year: 'all', month: 'all', species: 'all' }, regions);
    const sf = SDA.speciesField(filters.species);
    const now = window.TT_DATES ? window.TT_DATES.getPacificYear() : new Date().getFullYear();
    const nowMonth = new Date().getMonth() + 1;
    const acc = {};
    all.forEach(t => {
      if (t.year !== now && t.year !== now - 1) return;
      const k = t.year + '-' + t.month;
      const a = acc[k] || (acc[k] = { fish: 0, anglers: 0 });
      a.fish += t[sf] || 0; a.anglers += t.anglers || 0;
    });
    const rate = (yr, m) => { const a = acc[yr + '-' + m]; return a && a.anglers >= 50 ? a.fish / a.anglers : null; };
    const rows = MONTH_NAMES.map((label, i) => ({
      label, cur: (i + 1 <= nowMonth) ? rate(now, i + 1) : null, prev: rate(now - 1, i + 1),
    }));
    const sum = (yr) => { let f = 0, n = 0; for (let m = 1; m <= nowMonth; m++) { const a = acc[yr + '-' + m]; if (a) { f += a.fish; n += a.anglers; } } return n ? f / n : null; };
    return { rows, now, cur: sum(now), prev: sum(now - 1), has: rows.some(r => r.cur != null) && rows.some(r => r.prev != null) };
  }, [filters, regions]);
  const yoyDelta = (yoy.cur != null && yoy.prev) ? Math.round((yoy.cur / yoy.prev - 1) * 100) : null;

  return (
    <React.Fragment>
      <Crumbs items={[
        { label: 'Analytics', onClick: () => navigate('analytics', { subtab: 'seasonality' }) },
        { label: 'Seasonality' },
      ]}/>
      <div className="pagehead">
        <div>
          <h1>Species Seasonality <span className="region-subtitle-badge">{(regions && window.getRegionSubtitle) ? window.getRegionSubtitle(regions) : 'San Diego'}</span></h1>
          <div className="sub">Monthly catch patterns across {fmt.n(trips.length)} trips</div>
        </div>
      </div>
      {yoy.has && (
        <Panel title={`${yoy.now} vs ${yoy.now - 1}`}
               meta={yoyDelta == null ? 'Fish per angler' : `Fish per angler, year to date: ${yoyDelta >= 0 ? '+' : ''}${yoyDelta}%`}>
          <YoyChart rows={yoy.rows} thisYear={yoy.now} lastYear={yoy.now - 1} unit="Fish per angler"/>
        </Panel>
      )}
      <Panel title="By month" meta="Fish caught each month">
        <div className="chart-legend" style={{marginBottom: 8}}>
          {Object.entries(SPECIES_COLORS).map(([sp, c]) => (
            <span key={sp} className="ll"><span className="sw" style={{background: c}}></span>{sp}</span>
          ))}
        </div>
        <StackedBarChart width={1080} height={220}
          data={monthly.map((m, i) => ({
            label: MONTH_NAMES[i],
            Bluefin:    trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Bluefin||0), 0),
            Yellowfin:  trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Yellowfin||0), 0),
            Yellowtail: trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Yellowtail||0), 0),
            Dorado:     trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Dorado||0), 0),
            Skipjack:   trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Skipjack||0), 0),
            Bigeye:     trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Bigeye||0), 0),
            Albacore:   trips.filter(t => t.month === i+1).reduce((s, t) => s + (t.Albacore||0), 0),
          }))}
          series={['Bluefin','Yellowfin','Yellowtail','Dorado','Skipjack','Bigeye','Albacore']}
          formatY={v => fmt.n(Math.round(v))}
        />
      </Panel>
    </React.Fragment>
  );
}

Object.assign(window, { SeasonalityView });
