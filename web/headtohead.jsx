// Head-to-Head — leaderboard restricted to "apples-to-apples" matchups
// (same date + same trip length + ≥2 boats), so the ranking isolates skill
// from external factors like weather, moon, or whether the fish were biting.
const { useState, useMemo } = React;
function HeadToHead({ filters, setFilters, navigate, regions }) {
  const trips = useMemo(() => SDA.filterTrips(filters, regions), [filters, regions]);
  const matchups = useMemo(() => SDA.peerMatchups(trips, filters.species), [trips, filters.species]);
  const rows = useMemo(() => SDA.peerLeaderboard(trips, filters.species), [trips, filters.species]);
  const eligible = rows.filter((r) => r.matchupCount >= (filters.minTrips || 1));
  // Focus boat: set by a boat page's Compare button (sessionStorage), or picked here.
  const [focus, setFocus] = useState(() => {
    try { const b = sessionStorage.getItem('tt_h2h_focus'); sessionStorage.removeItem('tt_h2h_focus'); return b || ''; }
    catch (e) { return ''; }
  });
  const focusRow = focus ? rows.find((r) => r.boat === focus) : null;
  const shownDays = useMemo(() => focus ? matchups.filter((m) => m.trips.some((t) => t.boat === focus)) : matchups, [matchups, focus]);

  // Sortable leaderboard state. Default: by winRate descending — boats that
  // most often top their same-date-same-length cohort sit at the top.
  const [sortBy, setSortBy] = useState('winRate');
  const [sortDir, setSortDir] = useState('desc');
  const toggleSort = (k) => {
    if (sortBy === k) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else { setSortBy(k); setSortDir(k === 'boat' || k === 'landing' ? 'asc' : 'desc'); }
  };
  const headerCell = (k, label, num, extra) => (
    <th className={`${num ? 'num' : ''} ${sortBy === k ? 'active' : ''} ${extra || ''}`}
        style={{cursor: 'pointer', userSelect: 'none'}}
        onClick={() => toggleSort(k)}>
      {label}
      <span className="sortarrow" style={{marginLeft: 4, opacity: sortBy === k ? 1 : 0.4}}>
        {sortBy === k ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
      </span>
    </th>
  );
  const sortedEligible = useMemo(() => {
    const arr = [...eligible];
    arr.sort((a, b) => {
      const av = a[sortBy], bv = b[sortBy];
      const cmp = typeof av === 'string' ? av.localeCompare(bv) : (av - bv);
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return arr;
  }, [eligible, sortBy, sortDir]);
  const totalMatchups = matchups.length;
  const tripsInMatchups = matchups.reduce((s, m) => s + m.trips.length, 0);
  const bestDay = matchups[0];  // matchups already sorted desc by date

  const speciesActive = filters.species && filters.species !== 'all';
  const speciesLabel = speciesActive ? filters.species : SDA.rankLabel();

  return (
    <React.Fragment>
      <Crumbs items={[
        { label: 'Analytics', onClick: () => navigate('analytics', { subtab: 'overview' }) },
        { label: 'Head-to-Head' },
      ]}/>
      <div className="pagehead">
        <div>
          <h1>Head-to-Head <span className="region-subtitle-badge">{(regions && window.getRegionSubtitle) ? window.getRegionSubtitle(regions) : 'San Diego'}</span></h1>
          <div className="sub">
            Only trips where 2+ boats ran the same trip on the same day.
          </div>
        </div>
      </div>

      <div className="h2h-focus">
        <label htmlFor="h2h-focus-sel">Compare a boat</label>
        <select id="h2h-focus-sel" value={focus} onChange={(e) => setFocus(e.target.value)}>
          <option value="">All boats</option>
          {[...rows].sort((a, b) => a.boat.localeCompare(b.boat)).map((r) => <option key={r.boat} value={r.boat}>{r.boat}</option>)}
        </select>
        {focusRow && (
          <div className="h2h-focus-sum">
            {filters.year && filters.year !== 'all' ? `In ${filters.year}, ` : ''}<b>{focusRow.boat}</b> won {focusRow.wins} of {focusRow.matchupCount} shared days ({fmt.pct(focusRow.winRate, 0)}),{' '}
            {(focusRow.avgDelta >= 0 ? '+' : '') + focusRow.avgDelta.toFixed(2)} tuna per angler per day vs the other boats.
          </div>
        )}
      </div>

      <div className="kpis">
        <KPI label="Shared days" value={fmt.n(totalMatchups)}
             ctx={`${fmt.n(tripsInMatchups)} trips`}/>
        <KPI label="Boats" value={fmt.n(eligible.length)}
             ctx={`${filters.minTrips}+ shared days`}/>
        <KPI label="Latest"
             value={bestDay ? fmt.date(bestDay.date) : '—'}
             ctx={bestDay ? `${bestDay.trips.length} boats · ${bestDay.tripLength}` : ''}/>
        <KPI label="Top boat"
             value={eligible[0]?.boat || '—'}
             ctx={eligible[0] ? `+${eligible[0].avgDelta.toFixed(2)} vs others` : ''}/>
      </div>

      <Panel title="Vs other boats"
             meta={`${speciesLabel} per angler per day vs the other boats. + is better.`}
             padding={false}>
        {eligible.length === 0 ? (
          <div className="muted-block" style={{padding: 16}}>
            No boats meet the minimum matchup threshold. Try lowering "Min Trips" in the filter bar.
          </div>
        ) : (
          <div style={{maxHeight: 500, overflow: 'auto'}} tabIndex={0} role="region" aria-label="Boats vs others">
            <table className="dt">
              <thead><tr>
                <th style={{width: 36}}>#</th>
                {headerCell('boat', 'Boat')}
                {headerCell('landing', 'Landing', false, 'h2h-sm-hide')}
                {headerCell('matchupCount', 'Days', true, 'h2h-sm-hide')}
                {headerCell('wins', 'Wins', true, 'h2h-sm-hide')}
                {headerCell('winRate', <MetricLabel {...METRIC_DEFINITIONS.winRate} />, true)}
                {headerCell('avgDelta', 'Vs others', true)}
                {headerCell('bestWin', 'Best win', true, 'h2h-sm-hide')}
                {headerCell('worstLoss', 'Worst loss', true, 'h2h-sm-hide')}
              </tr></thead>
              <tbody>
                {sortedEligible.map((r, i) => (
                  <tr key={r.boat} className={`clickable${r.boat === focus ? ' h2h-focus-row' : ''}`} onClick={() => navigate('boat', { boat: r.boat })}>
                    <td><span className="rank" style={{color: i < 3 ? 'var(--ss-orange-500)' : null, fontWeight: i < 3 ? 700 : 500}}>{i + 1}</span></td>
                    <td><b>{r.boat}</b></td>
                    <td className="h2h-sm-hide">{r.landing}</td>
                    <td className="num h2h-sm-hide">{r.matchupCount}</td>
                    <td className="num h2h-sm-hide">{r.wins}</td>
                    <td className="num">{fmt.pct(r.winRate, 0)}</td>
                    <td className="num" style={{
                      color: r.avgDelta > 0 ? 'var(--ss-darkseagreen-500)'
                            : r.avgDelta < 0 ? 'var(--ss-orange-500)' : 'var(--ss-slate)',
                      fontWeight: 600,
                    }}>{(r.avgDelta >= 0 ? '+' : '') + r.avgDelta.toFixed(2)}</td>
                    <td className="num h2h-sm-hide" style={{color: 'var(--ss-darkseagreen-500)'}}>+{r.bestWin.toFixed(2)}</td>
                    <td className="num h2h-sm-hide" style={{color: 'var(--ss-orange-500)'}}>{r.worstLoss.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title={focus ? `Days ${focus} fished with others` : 'Recent days'}
             meta="Tap a boat for details."
             padding={false}>
        {shownDays.length === 0 ? (
          <div className="muted-block" style={{padding: 16}}>
            No shared days for these filters.
          </div>
        ) : (
          <div style={{maxHeight: 720, overflow: 'auto'}} tabIndex={0} role="region" aria-label="Recent days">
            {shownDays.slice(0, 60).map((m) => (
              <MatchupCard key={`${m.date}-${m.tripLength}`} m={m} navigate={navigate} filters={filters} speciesActive={speciesActive} speciesLabel={speciesLabel}/>
            ))}
          </div>
        )}
      </Panel>
    </React.Fragment>
  );
}

function MatchupCard({ m, navigate, filters, speciesActive, speciesLabel }) {
  const top = m.trips[0]._tpapd;
  return (
    <div style={{
      borderBottom: '1px solid var(--ss-border-2)',
      padding: '12px 14px',
    }}>
      <div style={{
        display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 8,
      }}>
        <span style={{font: '700 13px/16px var(--ss-font-sans)', color: 'var(--ss-black)'}}>
          {fmt.date(m.date)}
        </span>
        <span className="tag" style={{
          background: 'var(--ss-clay)', color: 'var(--ss-slate)',
          font: '600 12px/14px var(--ss-font-sans)',
          padding: '2px 6px', borderRadius: 4,
          
        }}>{m.tripLength}</span>
        <span style={{font: '400 11px/14px var(--ss-font-sans)', color: 'var(--ss-slate)'}}>
          {m.trips.length} boats · median {m.peerMedianTPAPerDay.toFixed(2)}
        </span>
      </div>
      <div>
        {m.trips.map((t, i) => {
          const isWinner = t._tpapd >= top - 1e-9;
          const vsMedian = t._tpapd - m.peerMedianTPAPerDay;
          return (
            <div key={`${t.boat}-${i}`} className="h2h-row" style={{
              display: 'grid',
              gap: 8,
              alignItems: 'center',
              padding: '4px 0',
              font: '400 12px/16px var(--ss-font-sans)',
            }}>
              <span style={{
                font: '700 11px/14px var(--ss-font-sans)',
                color: isWinner ? 'var(--ss-orange-500)' : 'var(--ss-slate)',
              }}>{isWinner ? <i className="fa-solid fa-trophy"></i> : (i + 1)}</span>
              <span style={{cursor: 'pointer', color: 'var(--ss-black)'}}
                    onClick={() => navigate('boat', { boat: t.boat })}>
                <b>{t.boat}</b>
                <span className="h2h-sm-hide" style={{color: 'var(--ss-slate)', marginLeft: 8, font: '400 11px/14px var(--ss-font-sans)'}}>
                  {t.landing.replace(' Sportfishing', '').replace(' Landing', '').replace(' Sea Center', '')}
                </span>
              </span>
              <span className="num h2h-sm-hide" style={{color: 'var(--ss-slate)', textAlign: 'right', fontVariantNumeric: 'tabular-nums'}}>
                {t.anglers} anglers
              </span>
              <span className="num" style={{textAlign: 'right', fontVariantNumeric: 'tabular-nums'}}>
                {speciesActive ? (t[filters.species] || 0) : (t.rankCount ?? t.trophyCount)} {speciesLabel.toLowerCase()}
              </span>
              <span className="num" style={{
                textAlign: 'right',
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 600,
                color: isWinner ? 'var(--ss-orange-500)' : 'var(--ss-black)',
              }}>
                {t._tpapd.toFixed(2)}
              </span>
              <span className="num" style={{
                textAlign: 'right',
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 600,
                color: vsMedian > 0 ? 'var(--ss-darkseagreen-500)'
                      : vsMedian < 0 ? 'var(--ss-orange-500)' : 'var(--ss-slate)',
              }}>
                {(vsMedian >= 0 ? '+' : '') + vsMedian.toFixed(2)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

Object.assign(window, { HeadToHead });
