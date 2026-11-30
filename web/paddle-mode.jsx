// Paddletracker: the paddle side of the site (/sd/paddle/*), its own mode like
// Surftracker. Own header (wordmark, 4 tabs, "← Tunatracker"), own footer, and
// it hosts the self-contained paddle pages, which take navigation as props:
//   Conditions  web/paddle.jsx         <PaddleView/>   /sd/paddle[/spot/<id>]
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
  const active = sub === 'group' ? 'paddlers' : (sub || 'conditions');
  return (
    <header className="pt-header">
      <div className="pt-head-inner">
        <a className="pt-brand" {...ptLinkProps(navigate, { sub: 'conditions' })} aria-label="Paddletracker home">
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
  const s = sub || 'conditions';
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

window.PaddletrackerHeader = PaddletrackerHeader;
window.PaddletrackerFooter = PaddletrackerFooter;
window.PaddleMode = PaddleMode;
