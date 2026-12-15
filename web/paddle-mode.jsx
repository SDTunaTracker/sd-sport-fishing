// Paddletracker: the paddle side of the site (/sd/paddle/*), its own mode like
// Surftracker. Own header (wordmark, 4 tabs, "← Tunatracker"), own footer, and
// it hosts the self-contained paddle pages, which take navigation as props:
//   Home        PaddleHome (below)                 /sd/paddle
//   Conditions  web/paddle.jsx         <PaddleView/>   /sd/paddle/conditions[/spot/<id>]
//   Races       web/paddle-races.jsx   <PaddleRaces/>  /sd/paddle/races[/<race>]
//   Paddlers    web/paddle-paddlers.jsx (via PaddleRaces)  /sd/paddle/paddlers[/<id>]
//   Map         web/paddle-map.jsx     <PaddleMap/>    /sd/paddle/map
// Portable on purpose (a standalone Paddletracker site is planned): the host
// passes navigate(view, params) and a path builder; nothing else from the app.

const PT_TABS = [['conditions', 'Conditions'], ['races', 'Races'], ['paddlers', 'Paddlers'], ['map', 'Map']];

function ptPath(params) {
  const fn = window.ttPathFromRoute;
  return fn ? fn('paddle', params || {}) : '/sd/paddle';
}
// <a> props: a real href (new tab, crawlable), SPA navigation on a plain click.
function ptLinkProps(navigate, params) {
  return {
    href: ptPath(params),
    onClick: e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
      e.preventDefault();
      navigate('paddle', params);
    },
  };
}

function PaddleMark({ size }) {
  const z = size || 22;
  return (
    <svg width={z} height={z} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M17.5 3.5l3 3-9.2 9.2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
      <path d="M11.3 15.7c-1.3 1.3-3.6 2.6-5.3 1-1.6-1.7-.3-4 1-5.3l1.2-1.2 4.3 4.3z" fill="currentColor"/>
      <path d="M2 20.5c1.7 0 2.6-.9 3.8-.9s2.1.9 3.8.9 2.6-.9 3.8-.9 2.1.9 3.8.9 2.6-.9 3.8-.9"
            fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
    </svg>
  );
}

function PaddletrackerHeader({ sub, navigate }) {
  const active = sub === 'group' ? 'paddlers' : (sub || 'home');
  return (
    <header className="pt-header">
      <div className="pt-head-inner">
        <a className="pt-brand" {...ptLinkProps(navigate, { sub: 'home' })} aria-label="Paddletracker home">
          <span className="pt-brand-mark"><PaddleMark size={22}/></span>
          <span className="pt-brand-text">Paddletracker<small>San Diego</small></span>
        </a>
        <nav className="pt-nav" aria-label="Paddletracker">
          {PT_TABS.map(([id, label]) => (
            <a key={id} className={`pt-tab${active === id ? ' on' : ''}`} aria-current={active === id ? 'page' : undefined}
               {...ptLinkProps(navigate, { sub: id })}>{label}</a>
          ))}
        </nav>
        <a className="pt-back" href="/sd/today" aria-label="Back to Tunatracker"
           onClick={e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate('today'); }}>
          <span aria-hidden="true">←</span><span className="pt-back-l"> Tunatracker</span>
        </a>
      </div>
    </header>
  );
}

function PaddletrackerFooter({ navigate }) {
  return (
    <footer className="pt-footer">
      <div className="pt-foot-inner">
        <span><b>Paddletracker</b> · free, no ads</span>
        <span className="pt-foot-links">
          <a href="/sd/surf" onClick={e => { e.preventDefault(); navigate('surf', {}); }}>Surftracker</a>
          <span aria-hidden="true">·</span>
          <a href="/sd/today" onClick={e => { e.preventDefault(); navigate('today'); }}>Tunatracker</a>
          <span aria-hidden="true">·</span>
          <a href="/privacy/">Privacy</a>
        </span>
      </div>
    </footer>
  );
}

// PaddleRaces ids: '' = race list, 'paddlers' = index, 'paddler-<id>' = profile, 'group-<id>' = group, else a race id.
function ptRaceParams(id) {
  if (!id) return { sub: 'races' };
  if (id === 'paddlers') return { sub: 'paddlers' };
  if (id.startsWith('paddler-')) return { sub: 'paddlers', spot: id.slice(8) };
  if (id.startsWith('group-')) return { sub: 'group', spot: id.slice(6) };
  return { sub: 'races', spot: id };
}

function PaddleMode({ navigate, sub, spot }) {
  const s = sub || 'home';
  if (s === 'home') return <PaddleHome navigate={navigate}/>;
  const raceHref = id => ptPath(ptRaceParams(id));
  const raceGo = id => navigate('paddle', ptRaceParams(id));
  if (s === 'map') {
    if (!window.PaddleMap) return <div className="pd-wrap"><p className="pd-sub">Map unavailable.</p></div>;
    return <window.PaddleMap raceHref={raceHref} raceGo={raceGo}
                             exit={() => navigate('paddle', { sub: 'conditions' })}/>;
  }
  if ((s === 'races' || s === 'paddlers' || s === 'group') && window.PaddleRaces) {
    const raceId = s === 'group' ? 'group-' + (spot || '') : s === 'paddlers' ? (spot ? 'paddler-' + spot : 'paddlers') : spot;
    return <window.PaddleRaces raceId={raceId || ''} hrefFor={raceHref} go={raceGo}/>;
  }
  if (!window.PaddleView) return null;
  return <window.PaddleView spot={spot || ''}
                            link={id => ptLinkProps(navigate, id ? { sub: 'conditions', spot: id } : { sub: 'conditions' })}
                            surfLink={id => ({ href: '/sd/surf/break/' + encodeURIComponent(id),
                                               onClick: e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate('surf', { sub: 'break', spot: id }); } })}/>;
}


// ── Home (/sd/paddle) ───────────────────────────────────────────────────────────
// A clean front door: what it's like on the water right now, the next race, what's
// coming up, and a way into every section. Uses the same data files as the sections
// (paddle_spots.json via __ptPre, paddle_races.json / forecast via PaddleRacesKit).
const usePhState = React.useState, usePhEffect = React.useEffect;
function usePhSpots() {
  const [d, setD] = usePhState(null);
  usePhEffect(() => {
    let alive = true;
    const key = 'paddle_spots.json?h=' + new Date().toISOString().slice(0, 13);
    const pre = window.__ptPre && window.__ptPre[key];
    if (pre) delete window.__ptPre[key];
    (pre || fetch('/api/v1/' + key).then(r => (r.ok ? r.json() : Promise.reject(r.status))))
      .then(x => alive && setD(x)).catch(() => {});
    return () => { alive = false; };
  }, []);
  return d;
}
function phNowHour(hours) {
  const n = Date.now();
  return (hours || []).find(h => Date.parse(h.t) + 3600e3 > n) || null;
}
function phDays(day, today) {
  return Math.round((Date.parse(day + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 864e5);
}
function phMiles(r) {
  const m = (r.distances || []).map(d => d.miles).filter(x => x >= 1);
  return m.length ? m.map(x => (Math.round(x * 10) / 10) + ' mi').join(' · ') : '';
}
function PhArrow() { return <span aria-hidden="true" className="ph-arr">→</span>; }

function PaddleHome({ navigate }) {
  const K = window.PaddleRacesKit;
  const spots = usePhSpots();
  const racesSt = K ? K.usePrJson('paddle_races.json') : { data: null };
  const fcSt = K ? K.usePrJson('paddle_race_forecast.json') : { data: null };
  usePhEffect(() => {
    if (window.__setPageMeta) window.__setPageMeta({
      title: 'Paddletracker: San Diego Paddle Conditions, Races & Results',
      desc: 'Wind, tide and water at San Diego paddle spots right now, every Southern California prone paddleboard race with course maps and race-day forecasts, results back to 1955 and season rankings. Free, no ads.',
    });
  }, []);
  const link = params => ptLinkProps(navigate, params);
  const today = K ? K.prToday() : new Date().toISOString().slice(0, 10);

  // Right now
  let now = null;
  if (spots && spots.spots) {
    const rows = spots.spots.map(s => ({ s, h: phNowHour(s.hours) })).filter(x => x.h && x.h.label);
    const good = rows.filter(x => x.h.label === 'Good');
    const rank = { Good: 2, OK: 1, Hard: 0 };
    const best = rows.slice().sort((a, b) => (rank[b.h.label] - rank[a.h.label]) || ((a.h.windKt || 0) - (b.h.windKt || 0)))[0];
    now = { n: rows.length, good: good.length, best, water: spots.waterTemp, at: spots.generatedAt };
  }
  // Races
  const races = ((racesSt.data && racesSt.data.races) || []).filter(r => r.date && r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const next = races[0];
  const soon = races.slice(1, 6);
  const fc = next && fcSt.data && fcSt.data.races && fcSt.data.races[next.id];
  const fcMain = fc && fc[Object.keys(fc)[0]];
  const signup = next && K ? K.prSignup(next, today) : null;
  const raceLink = id => link(id ? { sub: 'races', spot: id } : { sub: 'races' });
  const when = next ? phDays(next.date, today) : null;

  return (
    <div className="pr-wrap ph">
      <section className="ph-hero">
        <p className="ph-kicker">Southern California paddleboarding</p>
        <h1 className="ph-h1">Conditions, races and results, in one place.</h1>
        <p className="ph-lede">Wind, tide and water at {now ? now.n : 12} San Diego spots, every prone race with its course map and race-day forecast, and results back to 1955.</p>
        <div className="ph-ctas">
          <a className="ph-btn ph-btn-primary" {...link({ sub: 'conditions' })}>Check conditions</a>
          <a className="ph-btn" {...raceLink('')}>Race calendar</a>
        </div>
      </section>

      <div className="ph-cards">
        <a className="ph-card" {...link({ sub: 'conditions' })}>
          <span className="ph-card-k">On the water now</span>
          {now ? <>
            <span className="ph-big">{now.good} <small>of {now.n} spots good</small></span>
            {now.best && <span className="ph-line"><b>Best: {now.best.s.name}</b>. {now.best.h.reason}</span>}
            <span className="ph-meta">{now.water && now.water.f ? `Water ${now.water.f}°F` : ''}{now.water && now.water.f && now.at ? ' · ' : ''}{now.at ? 'Updated ' + new Date(now.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' }) : ''}</span>
          </> : <span className="ph-skel" aria-hidden="true"/>}
          <span className="ph-go">All spots <PhArrow/></span>
        </a>

        <div className="ph-card">
          <span className="ph-card-k">Next race</span>
          {next ? <>
            <a className="ph-race" {...raceLink(next.id)}>
              <span className="ph-big ph-race-name">{next.name}</span>
              <span className="ph-line">{K.prDate(next.date, { weekday: 'short', month: 'short', day: 'numeric' })}{when != null ? ` · ${when === 0 ? 'today' : when === 1 ? 'tomorrow' : 'in ' + when + ' days'}` : ''}</span>
              <span className="ph-meta">{[next.location && next.location.name, phMiles(next)].filter(Boolean).join(' · ')}</span>
            </a>
            <span className="ph-row">
              {fcMain && fcMain.label ? <K.PrPill label={fcMain.label}/> : null}
              <a className="ph-go" {...raceLink(next.id)}>Course and forecast <PhArrow/></a>
              {signup && signup.state === 'open' ? <a className="ph-btn ph-btn-sm ph-btn-primary" href={signup.href} target="_blank" rel="noopener">Sign up</a> : null}
            </span>
          </> : <span className="ph-skel" aria-hidden="true"/>}
        </div>
      </div>

      {soon.length > 0 && (
        <section className="ph-sec" aria-labelledby="ph-soon">
          <div className="ph-sec-h"><h2 id="ph-soon" className="ph-h2">Coming up</h2><a className="ph-go" {...raceLink('')}>Full calendar <PhArrow/></a></div>
          <ol className="ph-list">
            {soon.map(r => (
              <li key={r.id}><a className="ph-li" {...raceLink(r.id)}>
                <span className="ph-date"><i>{K.prDate(r.date, { month: 'short' })}</i><b>{K.prDate(r.date, { day: 'numeric' })}</b></span>
                <span className="ph-li-main"><b>{r.name}</b><span>{[r.location && r.location.name, phMiles(r)].filter(Boolean).join(' · ')}</span></span>
                <PhArrow/>
              </a></li>
            ))}
          </ol>
        </section>
      )}

      <section className="ph-sec" aria-labelledby="ph-more">
        <h2 id="ph-more" className="ph-h2">Explore</h2>
        <div className="ph-tiles">
          <a className="ph-tile" {...raceLink('rankings')}><b>Rankings</b><span>Season standings across the Catalina Classic qualifiers.</span></a>
          <a className="ph-tile" {...link({ sub: 'paddlers' })}><b>Paddlers</b><span>Every racer's results, pace and rivals.</span></a>
          <a className="ph-tile" {...link({ sub: 'map' })}><b>Map</b><span>Spots, race courses and water depth.</span></a>
          <a className="ph-tile" {...raceLink('catalina-classic-2026')}><b>Catalina Classic</b><span>The 32-mile crossing, with results back to 1955.</span></a>
        </div>
      </section>
    </div>
  );
}

window.PaddletrackerHeader = PaddletrackerHeader;
window.PaddletrackerFooter = PaddletrackerFooter;
window.PaddleMode = PaddleMode;
