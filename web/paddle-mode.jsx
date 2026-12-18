// Paddletracker: the paddle side of the site (/sd/paddle/*), its own mode like
// Surftracker. Own header (wordmark, tabs, search), own footer (no links out: it is set up to
// become a site of its own), and
// it hosts the self-contained paddle pages, which take navigation as props:
//   Home        PaddleHome (below)                 /sd/paddle
//   Conditions  web/paddle.jsx         <PaddleView/>   /sd/paddle/conditions[/spot/<id>]
//   Races       web/paddle-races.jsx   <PaddleRaces/>  /sd/paddle/races[/<race>]
//   Paddlers    web/paddle-paddlers.jsx (via PaddleRaces)  /sd/paddle/paddlers[/<id>]
//   Map         web/paddle-map.jsx     <PaddleMap/>    /sd/paddle/map
// Portable on purpose (a standalone Paddletracker site is planned): the host
// passes navigate(view, params) and a path builder; nothing else from the app.

// Racing first: Races, Rankings, Paddlers; conditions and the map live under More.
const PT_TABS = [['races', 'Races', { sub: 'races' }], ['rankings', 'Rankings', { sub: 'races', spot: 'rankings' }], ['paddlers', 'Paddlers', { sub: 'paddlers' }]];
const PT_MORE = [['My season', { sub: 'races', spot: 'my-season' }, 'Your races, reminders, predicted times'],
                 ['Training conditions', { sub: 'conditions' }, 'Wind, tide and water, San Diego to the Central Coast'],
                 ['Map', { sub: 'map' }, 'Training spots and race courses']];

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

// ── Search (header button, "/" or ⌘K): spots, races and paddlers ───────────────
// Loads paddle_search.json (~28 KB gzipped, src/paddle/search.py) on first open.
let _ptIdx = null;
function ptIndex() {
  if (!_ptIdx) _ptIdx = fetch('/api/v1/paddle_search.json').then(r => (r.ok ? r.json() : Promise.reject(r.status)))
    .catch(e => { _ptIdx = null; throw e; });
  return _ptIdx;
}
function ptNorm(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, ''); }
function ptScore(name, extra, toks) {
  const n = ptNorm(name), all = n + ' ' + ptNorm(extra);
  if (!toks.every(t => all.includes(t))) return null;
  const q = toks.join(' ');
  if (n.startsWith(q)) return 0;
  if (n.split(/[\s\-(]+/).some(w => w.startsWith(toks[0]))) return 1;
  return n.includes(toks[0]) ? 2 : 3;
}
function ptFind(idx, q) {
  const toks = ptNorm(q).trim().split(/\s+/).filter(Boolean);
  if (!idx || !toks.length) return [];
  const pick = (rows, nameAt, extra, cap) => rows.map((r, i) => ({ r, i, s: ptScore(r[nameAt], extra(r), toks) }))
    .filter(x => x.s != null).sort((a, b) => a.s - b.s || a.i - b.i).slice(0, cap).map(x => x.r);
  const out = [];
  pick(idx.spots, 1, r => r[2], 4).forEach(r => out.push({ kind: 'Spot', title: r[1], sub: r[2] ? r[2][0].toUpperCase() + r[2].slice(1) + ' · conditions' : 'Conditions', params: { sub: 'conditions', spot: r[0] } }));
  pick(idx.races, 1, r => r[2], 5).forEach(r => out.push({ kind: 'Race', title: r[1], sub: [r[2], r[3] > 1 ? r[3] + ' seasons' : ''].filter(Boolean).join(', '), params: { sub: 'races', spot: r[0] } }));
  pick(idx.paddlers, 1, () => '', 8).forEach(r => out.push({ kind: 'Paddler', title: r[1], sub: r[2] + (r[2] === 1 ? ' result' : ' results') + (r[3] ? ' · last raced ' + r[3] : ''), params: { sub: 'paddlers', spot: r[0] } }));
  return out;
}
const PT_JUMP = [
  ['Conditions', { sub: 'conditions' }], ['Race calendar', { sub: 'races' }], ['My season', { sub: 'races', spot: 'my-season' }],
  ['Rankings', { sub: 'races', spot: 'rankings' }], ['Power rankings', { sub: 'races', spot: 'power' }], ['Paddlers', { sub: 'paddlers' }], ['Map', { sub: 'map' }],
];
function PtSearch({ navigate, close }) {
  const [q, setQ] = React.useState('');
  const [idx, setIdx] = React.useState(null);
  const [err, setErr] = React.useState(false);
  const [sel, setSel] = React.useState(0);
  const inp = React.useRef(null);
  React.useEffect(() => {
    ptIndex().then(setIdx, () => setErr(true));
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    setTimeout(() => inp.current && inp.current.focus(), 30);
    return () => { document.body.style.overflow = prev; };
  }, []);
  const res = React.useMemo(() => ptFind(idx, q), [idx, q]);
  React.useEffect(() => setSel(0), [q]);
  const go = params => { close(); navigate('paddle', params); };
  const list = q.trim() ? res : PT_JUMP.map(([title, params]) => ({ kind: '', title, params }));
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel(i => Math.min(list.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && list[sel]) { e.preventDefault(); go(list[sel].params); }
  };
  let lastKind = null;
  return (
    <div className="pts" role="dialog" aria-modal="true" aria-label="Search Paddletracker" onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="pts-box">
        <div className="pts-bar">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
          <input ref={inp} className="pts-input" type="search" value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey}
                 placeholder="Spots, races, paddlers" aria-label="Search spots, races and paddlers" autoComplete="off" enterKeyHint="go"
                 role="combobox" aria-expanded="true" aria-controls="pts-list" aria-activedescendant={list[sel] ? 'pts-o' + sel : undefined}/>
          <button type="button" className="pts-cancel" onClick={close}>Cancel</button>
        </div>
        <ul className="pts-list" id="pts-list" role="listbox">
          {!q.trim() && <li className="pts-k" role="presentation">Jump to</li>}
          {list.map((x, i) => {
            const head = q.trim() && x.kind !== lastKind ? (lastKind = x.kind, <li key={'h' + x.kind} className="pts-k" role="presentation">{x.kind === 'Spot' ? 'Spots' : x.kind === 'Race' ? 'Races' : 'Paddlers'}</li>) : null;
            return [head, (
              <li key={i} id={'pts-o' + i} role="option" aria-selected={i === sel}>
                <a className={'pts-o' + (i === sel ? ' on' : '')} {...ptLinkProps((v, p) => { close(); navigate(v, p); }, x.params)} onMouseEnter={() => setSel(i)}>
                  <b>{x.title}</b>{x.sub ? <span>{x.sub}</span> : null}
                </a>
              </li>
            )];
          })}
          {q.trim() && idx && !res.length && <li className="pts-none">Nothing matches “{q.trim()}”.</li>}
          {q.trim() && !idx && !err && <li className="pts-none">Loading…</li>}
          {err && <li className="pts-none">Search is unavailable right now.</li>}
        </ul>
      </div>
    </div>
  );
}
function usePtSearchKeys(open) {
  React.useEffect(() => {
    const on = e => {
      const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); open(); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [open]);
}

function PaddletrackerHeader({ sub, spot, navigate }) {
  const active = sub === 'group' ? 'paddlers'
    : sub === 'races' && (spot === 'rankings' || spot === 'power') ? 'rankings'
    : sub === 'conditions' || sub === 'map' || (sub === 'races' && spot === 'my-season') ? 'more'
    : (sub || 'home');
  const [find, setFind] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const openFind = React.useCallback(() => { setFind(true); ptIndex().catch(() => {}); }, []);
  usePtSearchKeys(openFind);
  React.useEffect(() => { setMore(false); }, [sub, spot]);
  // On phones the brand row scrolls away and only the tab row stays pinned (owner, 2026-12-16:
  // more room for the page). --pt-brand-h is that row's height; CSS pins the header at minus it.
  React.useEffect(() => {
    const set = () => {
      const nav = document.querySelector('.pt-header .pt-nav');
      const h = nav && window.matchMedia('(max-width: 760px)').matches ? nav.offsetTop : 0;
      document.documentElement.style.setProperty('--pt-brand-h', h + 'px');
    };
    set(); window.addEventListener('resize', set);
    return () => window.removeEventListener('resize', set);
  }, []);
  React.useEffect(() => {
    if (!more) return undefined;
    const off = e => { if (!e.target.closest || !e.target.closest('.pt-more-wrap')) setMore(false); };
    const esc = e => { if (e.key === 'Escape') setMore(false); };
    document.addEventListener('click', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('click', off); document.removeEventListener('keydown', esc); };
  }, [more]);
  return (
    <header className="pt-header">
      {find && <PtSearch navigate={navigate} close={() => setFind(false)}/>}
      <div className="pt-head-inner">
        <a className="pt-brand" {...ptLinkProps(navigate, { sub: 'home' })} aria-label="Paddletracker home">
          <span className="pt-brand-mark"><PaddleMark size={22}/></span>
          <span className="pt-brand-text">Paddletracker<small>SoCal prone racing</small></span>
        </a>
        <nav className="pt-nav" aria-label="Paddletracker">
          {PT_TABS.map(([id, label, params]) => (
            <a key={id} className={`pt-tab${active === id ? ' on' : ''}`} aria-current={active === id ? 'page' : undefined}
               {...ptLinkProps(navigate, params)}>{label}</a>
          ))}
          <span className="pt-more-wrap">
            <button type="button" className={`pt-tab pt-more${active === 'more' ? ' on' : ''}${more ? ' open' : ''}`} aria-expanded={more} aria-haspopup="true"
                    onClick={() => setMore(v => !v)}>More<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg></button>
            {more && (
              <div className="pt-menu" role="menu">
                {PT_MORE.map(([label, params, hint]) => (
                  <a key={label} role="menuitem" className="pt-menu-a" {...ptLinkProps(navigate, params)}><b>{label}</b><span>{hint}</span></a>
                ))}
              </div>
            )}
          </span>
        </nav>
        <button type="button" className="pt-find" onClick={openFind} aria-label="Search races, paddlers and spots">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
          <span className="pt-find-l">Search</span>
        </button>
      </div>
    </header>
  );
}

function PaddletrackerFooter({ navigate }) {
  return (
    <footer className="pt-footer">
      <div className="pt-foot-inner">
        <span><b>Paddletracker</b>. Results come from each race's organizer.</span>
        <span className="pt-foot-links">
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
  React.useEffect(() => { if (window.__ptTrack) window.__ptTrack(); });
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
                            link={id => ptLinkProps(navigate, id ? { sub: 'conditions', spot: id } : { sub: 'conditions' })}/>;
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
  return m.length ? m.map(x => (Math.round(x * 10) / 10) + '\u00a0mi').join(', ') : '';
}
function PhArrow() { return <span aria-hidden="true" className="ph-arr">→</span>; }

const PH_FEATURED = 'hanohano-2027';
const PH_DV = { Unlimited: 'dv-unl', Stock: 'dv-stk', "14'": 'dv-14', Women: 'dv-wom' };

function PaddleHome({ navigate }) {
  const K = window.PaddleRacesKit;
  const PP = window.PaddlePaddlers;
  const spots = usePhSpots();
  const racesSt = K ? K.usePrJson('paddle_races.json') : { data: null };
  const fcSt = K ? K.usePrJson('paddle_race_forecast.json') : { data: null };
  const peopleSt = K ? K.usePrJson('paddle_people.json') : { data: null };
  usePhEffect(() => {
    if (window.__setPageMeta) window.__setPageMeta({
      title: 'Paddletracker: Prone Paddleboard Races, Results & Rankings',
      desc: 'Every Southern California prone paddleboard race: schedule, course maps, race-day forecasts, results back to 1955, season and power rankings, and paddler profiles. Free, no ads.',
    });
  }, []);
  const link = params => ptLinkProps(navigate, params);
  const raceLink = id => link(id ? { sub: 'races', spot: id } : { sub: 'races' });
  const today = K ? K.prToday() : new Date().toISOString().slice(0, 10);
  const allRaces = (racesSt.data && racesSt.data.races) || [];

  // ── next race (theirs, when My season has one) ──
  const season = K && K.usePrSeason ? K.usePrSeason() : { list: [], me: null };
  const perfSt = K ? K.usePrJson(season.me && season.list.length ? 'paddle_perf.json' : null) : { data: null };
  const races = allRaces.filter(r => r.date && r.date >= today).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const planned = new Map(season.list.map(x => [x.race, x.dist]));
  const mine = races.filter(r => planned.has(r.id));
  // A race pinned to the front page (until race day), ahead of the automatic pick.
  const pinned = races.find(r => r.id === PH_FEATURED);
  const next = pinned || mine[0] || races[0];
  const isMine = !!next && planned.has(next.id);
  const myNext = pinned && mine[0] && mine[0].id !== pinned.id ? mine[0] : null;
  const pdist = isMine ? planned.get(next.id) : null;
  const pred = isMine && season.me && perfSt.data && perfSt.data.ship && PP && PP.ppPredict ? PP.ppPredict(perfSt.data, season.me.id, next.id + '|' + pdist) : null;
  const fmtT = t => t < 3600 ? Math.round(t / 60) + ' min' : Math.floor(t / 3600) + ':' + String(Math.round(t / 60) % 60).padStart(2, '0');
  const fc = next && fcSt.data && fcSt.data.races && fcSt.data.races[next.id];
  const fcMain = fc && fc[Object.keys(fc)[0]];
  const signup = next && K ? K.prSignup(next, today) : null;
  const when = next ? phDays(next.date, today) : null;

  // ── everything built from results ──
  const people = peopleSt.data;
  const rows = React.useMemo(() => (people && PP && racesSt.data ? PP.ppRows(people, racesSt.data, null) : null), [people, racesSt.data]);
  const names = React.useMemo(() => (people ? Object.fromEntries((people.paddlers || []).map(p => [p.id, p.name])) : {}), [people]);
  // the class shown in the power and season cards; shared with the rankings pages
  const [tab, setTab0] = usePhState(() => { try { return localStorage.getItem('pt_class') || 'men-unlimited-0'; } catch (e) { return 'men-unlimited-0'; } });
  const setTab = v => { setTab0(v); try { localStorage.setItem('pt_class', v); } catch (e) { /* private mode */ } };
  const power = React.useMemo(() => (rows ? PP.ppPower(rows, tab, today) : null), [rows, tab, today]);
  const champ = React.useMemo(() => {
    if (!rows) return null;
    let withCat = true; try { withCat = localStorage.getItem('pt_rank_cat') !== '0'; } catch (e) { /* default */ }
    const ys = [...new Set(rows.filter(r => r.place && PP.ppRankQual(r) && r.date <= today).map(r => r.raceObj.year))].sort((a, b) => b - a);
    const y = ys[0]; if (!y) return null;
    const done = !!PP.ppSeasonEnd(rows, y);
    const t = PP.ppTab(tab);
    return { y, done, w: PP.PP_BOARDS.map(([b, l]) => { const k = t.g + '-' + b + '-' + t.a, r = PP.ppRankings(rows, y, k, withCat); return [k, l, (done ? r.full : r.ranked)[0] || null]; }) };
  }, [rows, today, tab]);
  const leaders = React.useMemo(() => (rows && champ && PP.ppLeaders ? PP.ppLeaders(rows, tab, champ.y) : null), [rows, champ, tab]);
  const latest = React.useMemo(() => {
    if (!rows) return [];
    const by = {};
    rows.forEach(r => { if (r.place && r.date && r.date <= today) (by[r.race] = by[r.race] || []).push(r); });
    return Object.values(by).filter(rs => rs.length >= 5).sort((a, b) => b[0].date.localeCompare(a[0].date)).slice(0, 8).map(rs => {
      const race = rs[0].raceObj;
      const long = rs.reduce((m, r) => Math.max(m, (r.dist && r.dist.miles) || 0), 0);
      const main = rs.filter(r => ((r.dist && r.dist.miles) || 0) === long);
      const w = [];
      const pick = (label, f) => { const x = main.filter(r => r.place === 1 && f(r)).sort((a, b) => (b.field || 0) - (a.field || 0))[0]; if (x) w.push({ label, r: x }); };
      pick('Unlimited', r => r.craft === 'Prone unlimited' && !(r.div && r.div.gender === 'women'));
      pick('Stock', r => r.craft === 'Prone stock' && !(r.div && r.div.gender === 'women'));
      if (w.length < 2) pick("14'", r => r.craft === "Prone 14'" && !(r.div && r.div.gender === 'women'));
      pick('Women', r => r.div && r.div.gender === 'women');
      return { race, n: rs.length, w: w.slice(0, 3) };
    });
  }, [rows, today]);
  const defending = React.useMemo(() => {
    if (!rows || !next) return null;
    const prev = rows.filter(r => r.raceObj.series === next.series && r.date < today && r.place === 1 && r.craft === 'Prone unlimited' && !(r.div && r.div.gender === 'women'))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.field || 0) - (a.field || 0))[0];
    return prev || null;
  }, [rows, next && next.id, today]);
  // every race still to come (estimated dates included, in grey until the organiser posts them)
  const whenOf = r => r.date || r.dateEst || '';
  const soon = allRaces.filter(r => r !== next && whenOf(r) >= today)
    .sort((a, b) => whenOf(a).localeCompare(whenOf(b)) || a.name.localeCompare(b.name)).slice(0, 5);
  const confirmed = r => (K && K.prConfirmed ? K.prConfirmed(r, today) : !!r.date);

  // ── conditions, kept small ──
  let now = null;
  if (spots && spots.spots) {
    // the region last picked on the conditions page (San Diego by default)
    let reg = 'sd'; try { reg = localStorage.getItem('pd-region') || 'sd'; } catch (e) { /* default */ }
    const r = (spots.regions || []).find(x => x.id === reg) || (spots.regions || [])[0];
    if (!r || !spots.spots.some(x => (x.region || 'sd') === r.id)) reg = 'sd';
    const rs = spots.spots.filter(x => (x.region || 'sd') === reg).map(s => ({ s, h: phNowHour(s.hours) })).filter(x => x.h && x.h.label);
    const rr = (spots.regions || []).find(x => x.id === reg);
    now = { n: rs.length, good: rs.filter(x => x.h.label === 'Good').length, water: rr ? rr.waterTemp : spots.waterTemp, name: rr ? rr.name : 'San Diego', list: rs.slice(0, 6) };
  }
  // ── season in numbers (latest season with results) ──
  const inNums = React.useMemo(() => {
    if (!people || !people.results || !allRaces.length) return null;
    const yr = {}; allRaces.forEach(r => { yr[r.id] = r.year; });
    let y = 0; people.results.forEach(x => { const v = yr[x.race]; if (v && v > y && String(v) <= today.slice(0, 4)) y = v; });
    if (!y) return null;
    const rs = people.results.filter(x => yr[x.race] === y);
    const first = Math.min(...people.results.map(x => yr[x.race]).filter(Boolean));
    return { y, races: new Set(rs.map(x => x.race)).size, fin: rs.length, pad: new Set(rs.map(x => x.paddler)).size, since: first };
  }, [people, allRaces, today]);
  const Av = ({ pid, size }) => (K && K.PrAvatar ? <K.PrAvatar id={pid} name={names[pid]} size={size || 28}/> : null);
  const Who = ({ pid, size }) => <a className="hx-who" {...link({ sub: 'paddlers', spot: pid })}><Av pid={pid} size={size}/><span>{names[pid] || pid}</span></a>;
  const Skel = ({ h }) => <span className="ph-skel" style={{ height: h || 64 }} aria-hidden="true"/>;

  return (
    <div className="pr-wrap hx">
      {/* Next up */}
      <section className="hx-next hx-photo" aria-labelledby="hx-next-h">
        {next ? <>
          <div className="hx-next-top">
            <span className="hx-kick">{isMine ? 'Your next race' : 'Next up'}</span>
            {fcMain && fcMain.label && when != null && when <= 10 ? <K.PrPill label={fcMain.label}/> : null}
          </div>
          <div className="hx-next-body">
            <div className="hx-next-main">
              <h1 className="hx-next-h" id="hx-next-h"><a {...raceLink(next.id)}>{next.name}</a></h1>
              <p className="hx-next-m">{K.prDate(next.date, { weekday: 'short', month: 'short', day: 'numeric' })}{next.dateAssumed ? ' (est.)' : ''} at {K.prMeta ? K.prMeta(next) : [next.location && next.location.name, phMiles(next)].filter(Boolean).join(', ')}</p>
              {defending && <p className="hx-next-d">Defending champ <Who pid={defending.paddler} size={22}/> <b>{defending.time}</b></p>}
              {myNext && <p className="hx-next-d">Your next race <a className="hx-who" {...raceLink(myNext.id)}><span>{myNext.name}</span></a> <b>{phDays(myNext.date, today)}d</b></p>}
              {pred && <p className="hx-next-d">Your predicted time <b>~{fmtT(pred.mid)}</b> <span>({fmtT(pred.lo)}–{fmtT(pred.hi)})</span></p>}
            </div>
            {when != null && <div className="hx-count" aria-label={when + ' days to go'}><b>{when}</b><span>{when === 1 ? 'day' : 'days'}</span></div>}
          </div>
          <div className="hx-next-ctas">
            {signup && signup.state === 'open' ? <a className="hx-btn hx-btn-gold" href={signup.href} target="_blank" rel="noopener">Sign up</a> : null}
            <a className="hx-btn hx-btn-light" {...raceLink(next.id)}>Preview</a>
            {K.PrSeasonToggle && <K.PrSeasonToggle race={next} short/>}
          </div>
        </> : <Skel h={180}/>}
      </section>

      {inNums && (
        <section className="hx-stats" aria-label={inNums.y + ' season in numbers'}>
          <div><b>{inNums.races}</b><span>races in {inNums.y}</span></div>
          <div><b>{inNums.fin.toLocaleString('en-US')}</b><span>finishes</span></div>
          <div><b>{inNums.pad.toLocaleString('en-US')}</b><span>paddlers</span></div>
          <div><b>{inNums.since}</b><span>first results</span></div>
        </section>
      )}

      {/* Latest results */}
      <section className="hx-sec" aria-labelledby="hx-res-h">
        <div className="hx-sec-h"><h2 id="hx-res-h">Latest results</h2><a className="hx-more" {...raceLink('')} onClick={e => { try { sessionStorage.setItem('pt_races_view', 'results'); } catch (x) { /* ignore */ } const o = raceLink('').onClick; if (o) o(e); }}>All results <PhArrow/></a></div>
        <div className="hx-strip" role="list">
          {latest.length ? latest.map(x => (
            <a key={x.race.id} role="listitem" className="hx-res" {...raceLink(x.race.id)}>
              <span className="hx-res-top"><span>{K.PrLogo ? <K.PrLogo race={x.race} size={28}/> : null}{K.prDate(x.race.date, { month: 'short', day: 'numeric' })}</span><span>{x.n} finishers</span></span>
              <b className="hx-res-name">{x.race.name}</b>
              <span className="hx-res-w">{x.w.map(o => (
                <span key={o.label} className="hx-res-row"><i className={'pr-dv ' + (PH_DV[o.label] || '')} title={o.label}>{o.label === 'Unlimited' ? 'Unlim' : o.label}</i><span className="hx-res-p">{names[o.r.paddler]}</span><span className="hx-res-t">{o.r.time || ''}</span></span>
              ))}</span>
            </a>
          )) : [0, 1, 2].map(i => <span key={i} className="hx-res hx-res-skel"><Skel h={120}/></span>)}
        </div>
      </section>

      {PP && PP.PpClassPicker && <section className="hx-sec hx-cls" aria-labelledby="hx-lb-h">
        <div className="hx-sec-h"><h2 id="hx-lb-h">Leaderboards</h2><a className="hx-more" {...raceLink('rankings')}>All rankings <PhArrow/></a></div>
        <PP.PpClassPicker value={tab} onChange={setTab} compact/>
      </section>}
      <div className="hx-grid">
        {/* Power rankings */}
        <section className="hx-card" aria-labelledby="hx-pw-h">
          <div className="hx-sec-h"><h2 id="hx-pw-h">Power rankings</h2><a className="hx-more" {...raceLink('power')}>Top 100 <PhArrow/></a></div>
          <p className="hx-cls-l">{PP ? PP.ppTabLabel(tab) : ''}</p>
          {power && !power.list.length && <p className="pr-muted pr-small">No ranked paddlers in this class in the last 12 months.</p>}
          {power ? <ol className="hx-board">
            {power.list.slice(0, 5).map(x => (
              <li key={x.pid}>
                <span className="hx-rk">{x.rank}</span>
                <Who pid={x.pid}/>
                <span className={'hx-mv' + (x.move > 0 ? ' up' : x.move < 0 ? ' dn' : '')}>{x.move == null ? 'new' : x.move > 0 ? '▲' + x.move : x.move < 0 ? '▼' + -x.move : '–'}</span>
                <b className="hx-pts">{x.score.toFixed(1)}</b>
              </li>
            ))}
          </ol> : <Skel h={220}/>}
          {power && power.movers.length > 0 && (
            <p className="hx-note"><span>Top mover</span><Who pid={power.movers[0].pid} size={20}/><b>▲{power.movers[0].move} to #{power.movers[0].rank}</b></p>
          )}
          {power && power.rookies.length > 0 && (
            <p className="hx-note"><span>Top rookie</span><Who pid={power.rookies[0].pid} size={20}/><b className="hx-plain">#{power.rookies[0].rank}</b></p>
          )}
        </section>

        {/* Season */}
        <section className="hx-card" aria-labelledby="hx-ch-h">
          <div className="hx-sec-h"><h2 id="hx-ch-h">{champ ? (champ.done ? champ.y + ' champions' : champ.y + ' leaders') : 'Season'}</h2><a className="hx-more" {...raceLink('rankings')}>Standings <PhArrow/></a></div>
          <p className="hx-cls-l">{PP ? PP.ppTabLabel(PP.ppTab(tab).g + '-all-' + PP.ppTab(tab).a).replace(/ $/, '') : ''}</p>
          {champ ? <ul className="hx-champ">
            {champ.w.map(([k, l, x]) => (
              <li key={k}><span className="hx-champ-l">{l}</span>{x ? <><Who pid={x.pid} size={30}/><b className="hx-pts">{x.score.toFixed(1)}</b></> : <span className="hx-muted">—</span>}</li>
            ))}
          </ul> : <Skel h={220}/>}
        </section>
      </div>

      {/* Season leaders: stat leaders like a sports site's "leaders" module */}
      {leaders && (
        <section className="hx-sec" aria-labelledby="hx-ld-h">
          <div className="hx-sec-h"><h2 id="hx-ld-h">{champ.y} season leaders</h2></div>
          <p className="hx-cls-l">{PP.ppTabLabel(tab)}</p>
          <div className="hx-lead">
            {[['wins', 'Wins'], ['podiums', 'Podiums'], ['races', 'Races'], ['miles', 'Miles raced']].map(([k, l]) => {
              const xs = leaders[k], f = v => (k === 'miles' ? Math.round(v) : v);
              return (
                <div key={k} className="hx-lead-c">
                  <span className="hx-lead-k">{l}</span>
                  {xs.length ? <>
                    <div className="hx-lead-1"><Who pid={xs[0].pid} size={34}/><b>{f(xs[0][k])}</b></div>
                    <ol className="hx-lead-r" start={2}>{xs.slice(1).map(x => <li key={x.pid}><Who pid={x.pid} size={18}/><b>{f(x[k])}</b></li>)}</ol>
                  </> : <span className="hx-muted">—</span>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Schedule */}
      {soon.length > 0 && (
        <section className="hx-sec" aria-labelledby="hx-soon-h">
          <div className="hx-sec-h"><h2 id="hx-soon-h">Schedule</h2><a className="hx-more" {...raceLink('')} onClick={e => { try { sessionStorage.setItem('pt_races_view', 'schedule'); } catch (x) { /* ignore */ } const o = raceLink('').onClick; if (o) o(e); }}>Full calendar <PhArrow/></a></div>
          <ol className="ph-list">
            {soon.map(r => (
              <li key={r.id}><a className="ph-li" {...raceLink(r.id)}>
                <span className={'ph-date' + (confirmed(r) ? '' : ' ph-date-est')} title={confirmed(r) ? undefined : 'Estimated date'}><i>{K.prDate(whenOf(r), { month: 'short' })}</i><b>{confirmed(r) ? '' : '~'}{K.prDate(whenOf(r), { day: 'numeric' })}</b></span>
                <span className="ph-li-main"><b>{r.name} {K.PrTag ? <K.PrTag r={r}/> : null}</b><span>{K.prMeta ? K.prMeta(r) : [r.location && r.location.name, phMiles(r)].filter(Boolean).join(' · ')}</span></span>
                <PhArrow/>
              </a></li>
            ))}
          </ol>
        </section>
      )}

      {/* Your season */}
      <a className="hx-plan" {...raceLink('my-season')}>
        <span><b>{season.list.length ? `My season: ${season.list.length} race${season.list.length === 1 ? '' : 's'}` : 'Plan your season'}</b>
          <span>{season.list.length ? 'See what\'s coming up' : 'Save the races you\'re doing'}</span></span>
        <PhArrow/>
      </a>

      {/* Training conditions, secondary */}
      <section className="hx-sec hx-cond" aria-label="Training conditions">
{now && now.list && now.list.length ? (
          <div className="hx-spots">
            <div className="hx-sec-h"><h2>Training conditions</h2><a className="hx-more" {...link({ sub: 'conditions' })}>All spots <PhArrow/></a></div>
            <p className="hx-cls-l">{now.good} of {now.n} {now.name} spots are good right now.{now.water && now.water.f ? ` Water ${now.water.f}°F.` : ''}</p>
            <ul>
              {now.list.map(({ s: sp, h }) => (
                <li key={sp.id}><a {...link({ sub: 'conditions' })}>
                  <span className="hx-sp-n">{sp.name}</span>
                  <span className="hx-sp-w">{h.windKt != null ? Math.round(h.windKt) + ' kt' + (h.windFrom != null ? ' ' + ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(h.windFrom / 45) % 8] : '') : ''}</span>
                  <span className={'pd-pill pd-' + String(h.label).toLowerCase()}>{h.label}</span>
                </a></li>
              ))}
            </ul>
          </div>
        ) : (        <a className="hx-cond-a" {...link({ sub: 'conditions' })}>
          <span className="hx-cond-k">Training conditions</span>
          <span className="hx-cond-v">{now ? <><b>{now.good}</b> of {now.n} {now.name} spots good now{now.water && now.water.f ? ` · water ${now.water.f}°F` : ''}</> : 'Wind, tide and water at SoCal spots'}</span>
          <PhArrow/>
        </a>)}
        <a className="hx-cond-a" {...link({ sub: 'map' })}>
          <span className="hx-cond-k">Map</span><span className="hx-cond-v">Training spots and race courses</span><PhArrow/>
        </a>
      </section>
    </div>
  );
}

window.PaddletrackerHeader = PaddletrackerHeader;
window.PaddletrackerFooter = PaddletrackerFooter;
window.PaddleMode = PaddleMode;
