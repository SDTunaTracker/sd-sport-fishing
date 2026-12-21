// Shared UI primitives: header, sidenav, charts, formatting helpers
const SPECIES_COLORS = {
  Bluefin:   '#1F4E8F',
  Yellowfin: '#FFBA30',
  Yellowtail: '#1E9B6B',
  Dorado:    '#3DD1A4',
  Skipjack:  '#FF7705',
  Bigeye:    '#5F2E8F',
  Albacore:  '#99D6EF',
};
// Realistic side-profile fish illustrations (NOAA Fisheries; see web/fish/CREDITS.md).
// Species without a NOAA illustration (yellowtail, bonito, calico bass, ...) get none
// rather than a look-alike: callers fall back to their color dot.
const FISH_ART = {
  Bluefin: 'bluefin', 'Bluefin Tuna': 'bluefin', Yellowfin: 'yellowfin', 'Yellowfin Tuna': 'yellowfin',
  Albacore: 'albacore', Bigeye: 'bigeye', 'Bigeye Tuna': 'bigeye', Skipjack: 'skipjack', 'Skipjack Tuna': 'skipjack',
  Dorado: 'dorado', 'Mahi Mahi': 'dorado', Wahoo: 'wahoo', Halibut: 'halibut', 'California Halibut': 'halibut',
  Lingcod: 'lingcod', Mackerel: 'mackerel', 'Pacific Mackerel': 'mackerel',
  Yellowtail: 'yellowtail', 'California Yellowtail': 'yellowtail',
};
const hasFishArt = (species) => !!FISH_ART[species];
// Decorative: the species name is always printed next to it, so alt is empty.
function FishArt({ species, width = 44, className = '' }) {
  const key = FISH_ART[species];
  if (!key) return null;
  return (
    <img className={`fish-art ${className}`} src={`/fish/${key}.webp`} alt="" aria-hidden="true"
         width={width} height={Math.round(width * 0.45)} loading="lazy" decoding="async"/>
  );
}

// The 4 species that count toward "trophy fish" per the project spec.
const TROPHY_SPECIES = ['Bluefin', 'Yellowfin', 'Yellowtail', 'Dorado'];

const fmt = {
  n: (v, d=0) => (v == null || isNaN(v) ? '—' : v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })),
  pct: (v, d=0) => (v == null || isNaN(v) ? '—' : `${(v * 100).toFixed(d)}%`),
  tpa: (v) => (v == null || isNaN(v) ? '—' : v.toFixed(2)),
  date: (s) => {
    const d = new Date(s + 'T00:00:00');
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  },
};

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// Brand symbol "Tail & Tally": three count bars running into a tuna tail.
// See docs/brand/BRAND_GUIDE.md. Decorative next to the wordmark, so aria-hidden.
const BRAND_NAME = 'Tunatracker';
function BrandMark({ size = 28, className = 'brand-mark' }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M22 30.6 C28 30.4 32 29.6 35 28.6 C37 19 45 10 59 4 C52 12 47.5 22 47 32 C47.5 42 52 52 59 60 C45 54 37 45 35 35.4 C32 34.4 28 33.6 22 33.4 Z"/>
      <rect fill="currentColor" x="3" y="35" width="4.5" height="7" rx="1.2"/>
      <rect fill="currentColor" x="9.5" y="30" width="4.5" height="12" rx="1.2"/>
      <rect fill="currentColor" x="16" y="25" width="4.5" height="17" rx="1.2"/>
    </svg>
  );
}

function AuthButton() {
  const { user, loaded, signIn, isSignedIn } = useAuth();

  React.useEffect(() => {
    if (!isSignedIn) return;
    const el = document.getElementById('clerk-user-button');
    if (!el || !window.Clerk || el.childElementCount > 0) return;

    // Derive the current region prefix from the hash so the Preferences link
    // always lands on the right region's account page (e.g. #sd/account).
    function prefixedAccountHash() {
      const h = window.location.hash.replace(/^#/, '');
      const slash = h.indexOf('/');
      const prefix = slash !== -1 ? h.slice(0, slash) : 'sd';
      return '#' + prefix + '/account';
    }

    window.Clerk.mountUserButton(el, {
      afterSignOutUrl: window.location.pathname,
      userProfileMode: 'modal',
      customMenuItems: [
        {
          label: 'Preferences',
          onClick: () => { window.location.hash = prefixedAccountHash().slice(1); },
          mountIcon: (iconEl) => {
            iconEl.innerHTML = '<i class="fa-solid fa-sliders" style="font-size:13px"></i>';
          },
          unmountIcon: (iconEl) => { iconEl.innerHTML = ''; },
        },
      ],
    });
  }, [isSignedIn, user]);

  if (!loaded) return null;

  if (isSignedIn) {
    return <div id="clerk-user-button" className="header-clerk-btn"></div>;
  }

  return (
    <button className="auth-signin-btn" onClick={signIn}>Sign In</button>
  );
}

const REGION_OPTIONS = [
  { id: 'san_diego',  label: 'San Diego' },
  { id: 'oc_la',     label: 'OC / LA' },
  { id: 'sf_bay',    label: 'SF Bay Area' },
];
// One region at a time. 'all_socal' (retired) may still be a saved preference: San Diego.
const REGION_ID_TO_ARRAYS = { san_diego: ['san_diego'], oc_la: ['oc_la'], all_socal: ['san_diego'], sf_bay: ['sf_bay'] };

// Returns an onClick that lets real <a> nav links work as SPA navigation while
// preserving native browser behavior for modified clicks (new tab, etc.).
function spaLinkHandler(fn) {
  return function (e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
    e.preventDefault();
    fn();
  };
}

function AppHeader({ active, onNavigate, hrefFor, regions, onRegionToggle, onRegionsDirect }) {
  const [menuState, setMenuState] = React.useState('closed'); // 'closed' | 'open' | 'closing'
  const [regionOpen, setRegionOpen] = React.useState(false);
  const dropdownRef = React.useRef(null);
  const { isSignedIn } = useAuth();

  const isSfbay = !!(regions && regions[0] === 'sf_bay');
  // SF Bay has its own, smaller page set (web/sfbay.jsx); no forecasts there.
  const NAV = isSfbay ? [
    { id: 'today',    label: 'Today',    icon: 'fa-chart-column' },
    { id: 'boats',    label: 'Boats',    icon: 'fa-sailboat' },
    { id: 'landings', label: 'Landings', icon: 'fa-anchor' },
  ] : [
    { id: 'today',       label: 'Today',        icon: 'fa-chart-column' },
    // Forecast entry removed 2026-09-06 (soft-retire). See _redirects for /sd/forecast handling.
    { id: 'charts',      label: 'Charts',       icon: 'fa-map' },
    { id: 'boats',       label: 'Boats',        icon: 'fa-sailboat' },
    { id: 'analytics',   label: 'Analytics',    icon: 'fa-magnifying-glass-chart' },
    { id: 'tripplanner', label: 'Trip Planner', icon: 'fa-calendar-check' },
  ];

  function openMenu() { setMenuState('open'); }

  function closeMenu() {
    setMenuState('closing');
    window.setTimeout(() => setMenuState(s => s === 'closing' ? 'closed' : s), 220);
  }

  function handleNavItem(id) {
    setMenuState('closed');
    // navigate() (app.jsx) only sets the tab highlight and progress bar now
    // and renders the new page after the browser has painted, so the drawer
    // closes in the same quick frame. (The old requestAnimationFrame here ran
    // before that paint, so the drawer stayed up until the page rendered.)
    onNavigate && onNavigate(id);
  }

  const currentChoice =
    isSfbay ? 'sf_bay' :
    regions && regions[0] === 'oc_la' ? 'oc_la' : 'san_diego';
  const currentLabel = (REGION_OPTIONS.find(o => o.id === currentChoice) || REGION_OPTIONS[0]).label;

  function handleRegionSelect(optionId) {
    if (onRegionsDirect) {
      onRegionsDirect(REGION_ID_TO_ARRAYS[optionId] || ['san_diego']);
    }
    if (window.setUserPref) window.setUserPref('region_choice', optionId);
    setRegionOpen(false);
  }

  React.useEffect(() => {
    if (!regionOpen) return;
    function onOutsideClick(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) setRegionOpen(false);
    }
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, [regionOpen]);

  const menuVisible = menuState !== 'closed';
  const menuClosing = menuState === 'closing';

  return (
    <React.Fragment>
      <div className="app-header">
        <div className="header-top">
          {/* Logo: fish icon + wordmark + region dropdown */}
          <div className="logo-wrap" ref={dropdownRef}>
            <div className="logo">
              <a className="logo-home" href={hrefFor ? hrefFor('home') : '/'} aria-label={`${BRAND_NAME} home`}
                 onClick={spaLinkHandler(() => handleNavItem('home'))}>
                <BrandMark size={30} className="brand-mark logo-mark"/>
                <span className="logo-wordmark">{BRAND_NAME}</span>
              </a>
              <div className="logo-text">
                <button className="logo-region-btn" aria-expanded={regionOpen} aria-label={`Region: ${currentLabel}. Change region`} onClick={e => { e.stopPropagation(); setRegionOpen(o => !o); }}>
                  <span>{currentLabel}</span>
                  <i className={`fa-solid fa-chevron-${regionOpen ? 'up' : 'down'}`} style={{fontSize:7}}/>
                </button>
              </div>
            </div>
            {regionOpen && (
              <div className="region-dropdown">
                <div className={`region-dropdown-item${currentChoice === 'san_diego' ? ' sel' : ''}`}
                     onClick={() => handleRegionSelect('san_diego')}>
                  <span className={`rdrop-dot${currentChoice === 'san_diego' ? ' sel' : ''}`}/>
                  <span>San Diego</span>
                </div>
                {window.FEATURES && window.FEATURES.SHOW_OCLA ? (
                  <div className={`region-dropdown-item${currentChoice === 'oc_la' ? ' sel' : ''}`}
                       onClick={() => handleRegionSelect('oc_la')}>
                    <span className={`rdrop-dot${currentChoice === 'oc_la' ? ' sel' : ''}`}/>
                    <span>OC / LA</span>
                  </div>
                ) : (
                  <div className="region-dropdown-item region-dropdown-item-cs">
                    <i className="fa-solid fa-lock" style={{fontSize:9,color:'var(--tb-gray-3)'}}/>
                    <span style={{color:'var(--tb-gray-3)'}}>OC / LA</span>
                    <span className="rdrop-cs-badge">Coming Soon</span>
                  </div>
                )}
                {window.FEATURES && window.FEATURES.SHOW_SFBAY && (
                  <React.Fragment>
                    <div className="region-dropdown-divider" role="separator"><span>NorCal</span></div>
                    <div className={`region-dropdown-item${currentChoice === 'sf_bay' ? ' sel' : ''}`}
                         onClick={() => handleRegionSelect('sf_bay')}>
                      <span className={`rdrop-dot${currentChoice === 'sf_bay' ? ' sel' : ''}`}/>
                      <span>SF Bay Area</span>
                    </div>
                  </React.Fragment>
                )}
              </div>
            )}
          </div>
          {/* Nav tabs — desktop only. Real <a href> links so search engines can
              crawl them; onClick handles in-app SPA navigation. */}
          <div className="header-nav">
            {NAV.map(t => (
              <a key={t.id}
                 href={hrefFor ? hrefFor(t.id) : undefined}
                 className={`tab${active === t.id ? ' sel' : ''}`}
                 aria-current={active === t.id ? 'page' : undefined}
                 onClick={spaLinkHandler(() => handleNavItem(t.id))}>
                <i className={`fa-solid ${t.icon}`}></i>{t.label}
              </a>
            ))}
          </div>
          {/* Auth button + hamburger — always grouped on the right */}
          <div className="header-right">
            <AuthButton/>
            <span className="header-hamburger iconbtn" title="Menu"
                  role="button" tabIndex={0} aria-label="Menu" aria-expanded={menuState === 'open'}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); menuState === 'open' ? closeMenu() : openMenu(); } }}
                  onClick={() => menuState === 'open' ? closeMenu() : openMenu()}>
              <i className="fa-solid fa-bars" aria-hidden="true"></i>
            </span>
          </div>
        </div>
      </div>

      {/* Mobile slide-in nav panel */}
      {menuVisible && (
        <div className={`mobile-menu-overlay${menuClosing ? ' closing' : ''}`}
             onClick={closeMenu}>
          <div className="mobile-menu" onClick={e => e.stopPropagation()}>
            <div className="mobile-menu-head">
              <a className="mm-logo" href={hrefFor ? hrefFor('home') : '/'} aria-label={`${BRAND_NAME} home`}
                 onClick={spaLinkHandler(() => handleNavItem('home'))}>
                <BrandMark size={24}/>
                <span>{BRAND_NAME}</span>
              </a>
              <span className="mm-close" onClick={closeMenu}>
                <i className="fa-solid fa-xmark"></i>
              </span>
            </div>
            {NAV.map(t => (
              <a key={t.id}
                 href={hrefFor ? hrefFor(t.id) : undefined}
                 className={`mobile-menu-item${active === t.id ? ' sel' : ''}`}
                 aria-current={active === t.id ? 'page' : undefined}
                 onClick={spaLinkHandler(() => handleNavItem(t.id))}>
                <i className={`fa-solid ${t.icon}`}></i>
                <span>{t.label}</span>
              </a>
            ))}
            <div className="mobile-menu-divider"></div>
            <a className="mobile-menu-item"
               href="mailto:thetunatracker@gmail.com?subject=Tuna%20Tracker%20Inquiry"
               onClick={() => setMenuState('closed')}>
              <i className="fa-solid fa-envelope"></i>
              <span>Contact</span>
            </a>
            {!isSignedIn && (
              <React.Fragment>
                <div className="mobile-menu-divider"></div>
                <div className="mobile-menu-item"
                     onClick={() => { setMenuState('closed'); window.Clerk && window.Clerk.openSignIn(); }}>
                  <i className="fa-solid fa-right-to-bracket"></i>
                  <span>Sign In</span>
                </div>
              </React.Fragment>
            )}
            {/* Surftracker and Paddletracker: the discreet side projects, last lines of the menu (San Diego only). */}
            {currentChoice === 'san_diego' && (
              <React.Fragment>
                <div className="mobile-menu-divider"></div>
                <a className="mobile-menu-item mobile-menu-quiet" href="/sd/surf"
                   onClick={spaLinkHandler(() => handleNavItem('surf'))}>
                  <i className="fa-solid fa-water"></i>
                  <span>Surftracker</span>
                </a>
                <a className="mobile-menu-item mobile-menu-quiet" href="/sd/paddle"
                   onClick={spaLinkHandler(() => handleNavItem('paddle'))}>
                  <i className="fa-solid fa-person-swimming"></i>
                  <span>Paddletracker</span>
                </a>
              </React.Fragment>
            )}
          </div>
        </div>
      )}
    </React.Fragment>
  );
}

function SideNav({ active, onNavigate }) {
  const items = [
    { group: 'Analyze' },
    { id: 'today', label: 'Today', icon: 'fa-chart-column' },
    { id: 'analytics', label: 'Analytics', icon: 'fa-magnifying-glass-chart' },
    { id: 'boats', label: 'Boat Leaderboard', icon: 'fa-sailboat' },
    { id: 'landings', label: 'Landings', icon: 'fa-anchor' },
    { id: 'headtohead', label: 'Head-to-Head', icon: 'fa-scale-balanced' },
    { id: 'seasonality', label: 'Seasonality', icon: 'fa-calendar-days' },
    { id: 'moon', label: 'Moon & Tides', icon: 'fa-moon' },
    { group: 'Plan' },
    { id: 'tripplanner', label: 'Trip Planner', icon: 'fa-calendar-check' },
    { group: 'My Stuff' },
    { id: 'watchlist', label: 'Watchlist', icon: 'fa-bookmark' },
    { id: 'recent', label: 'Recent', icon: 'fa-clock-rotate-left' },
    { group: 'Admin' },
    { id: 'settings', label: 'Settings', icon: 'fa-gear' },
  ];
  return (
    <aside className="sidenav">
      {items.map((it, i) => it.group
        ? <div key={i} className="group">{it.group}</div>
        : (
          <div key={it.id}
               className={`sideitem${active === it.id ? ' sel' : ''}`}
               onClick={() => onNavigate && onNavigate(it.id)}>
            <i className={`fa-solid ${it.icon}`}></i>{it.label}
          </div>
        )
      )}
    </aside>
  );
}

function Crumbs({ items, onNav }) {
  return (
    <div className="crumbs">
      {items.map((it, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span className="sep">›</span>}
          {it.onClick
            ? <span className="lk" onClick={it.onClick}>{it.label}</span>
            : <b>{it.label}</b>}
        </React.Fragment>
      ))}
    </div>
  );
}

function KPI({ label, value, unit, delta, deltaLabel, ctx, accent }) {
  const positive = delta == null ? null : delta >= 0;
  return (
    <div className="kpi">
      <div className="k">{label}</div>
      <div className="v" style={accent ? { color: accent } : null}>
        {value}{unit && <span className="u">{unit}</span>}
        {delta != null && (
          <span className={`d${!positive ? ' neg' : ''}`}>
            <i className={`fa-solid ${positive ? 'fa-arrow-up' : 'fa-arrow-down'}`}></i>
            {Math.abs(delta).toFixed(1)}% {deltaLabel}
          </span>
        )}
      </div>
      {ctx && <div className="ctx">{ctx}</div>}
    </div>
  );
}

function Panel({ title, meta, actions, children, padding = true, className = '' }) {
  return (
    <div className={`panel${className ? ' ' + className : ''}`}>
      <div className="phead">
        <div>
          <h3>{title}</h3>
          {meta && <div className="meta">{meta}</div>}
        </div>
        <div className="actions">
          {meta && !title && <span className="meta">{meta}</span>}
          {actions}
        </div>
      </div>
      <div style={padding ? null : {padding: 0}} className={padding ? 'pbody' : ''}>{children}</div>
    </div>
  );
}

// ─── Tiny SVG charts ────────────────────────────────
function Sparkline({ values, width = 80, height = 24, color = '#008566', fill = true }) {
  if (!values || values.length === 0) return null;
  const max = Math.max(...values, 0.001);
  const min = Math.min(...values, 0);
  const range = (max - min) || 1;
  const dx = width / (values.length - 1 || 1);
  const points = values.map((v, i) => `${i*dx},${height - ((v - min)/range)*height}`).join(' ');
  const area = `0,${height} ${points} ${width},${height}`;
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {fill && <polygon points={area} fill={color} fillOpacity="0.12"/>}
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.5"/>
    </svg>
  );
}

// Charts are drawn in a fixed coordinate box and scaled to fit. On a phone a
// 680-1080 wide box shrinks to a third of its size and 9px labels render at
// ~3-4px, so under 600px draw a narrow box with larger labels, and shorten
// month names to one letter when there are many bars.
function chartFit(width, n, yLabels) {
  const narrow = typeof window !== 'undefined' && window.innerWidth < 600;
  if (!narrow) return { width, padL: 40, fy: 9, fx: 10, lab: (l) => l };
  // Room for the widest y-axis label ("15,179" needs ~44 at 11px).
  const longest = Math.max(3, ...(yLabels || []).map(l => String(l).length));
  return {
    width: Math.min(width, 340), padL: Math.round(longest * 6.4 + 8), fy: 11, fx: 11,
    lab: (l) => (n > 8 && MONTH_NAMES.includes(l) ? l[0] : l),
  };
}
const CHART_SVG_STYLE = { maxWidth: '100%', height: 'auto' };

function VBarChart({ data, width: width0 = 720, height = 240, color = '#008566', valueKey = 'value', labelKey = 'label', formatY = (v) => v }) {
  const fit = chartFit(width0, data.length, [formatY(Math.max(...data.map(d => d[valueKey]), 0.001))]), width = fit.width;
  const padL = fit.padL, padR = 12, padT = 12, padB = 28;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const max = Math.max(...data.map(d => d[valueKey]), 0.001);
  const bw = w / data.length;
  const grid = 4;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={CHART_SVG_STYLE}>
      {[...Array(grid+1)].map((_, i) => {
        const y = padT + (h * i / grid);
        const v = max * (1 - i/grid);
        return (
          <g key={i}>
            <line x1={padL} y1={y} x2={padL + w} y2={y} stroke="#EDEDED" strokeWidth="1"/>
            <text x={padL - 6} y={y + 4} textAnchor="end" fontSize={fit.fy} fill="#6B7480" fontFamily="var(--ss-font-sans)">
              {formatY(v)}
            </text>
          </g>
        );
      })}
      {data.map((d, i) => {
        const v = d[valueKey];
        const bh = (v / max) * h;
        const x = padL + i * bw + 3;
        const y = padT + h - bh;
        return (
          <g key={i}>
            <rect x={x} y={y} width={bw - 6} height={bh} fill={d.color || color} rx="2"/>
            <text x={x + (bw-6)/2} y={padT + h + 14} textAnchor="middle" fontSize={fit.fx} fill="#445460" fontFamily="var(--ss-font-sans)">
              {fit.lab(d[labelKey])}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function StackedBarChart({ data, series, width: width0 = 720, height = 240, formatY = (v) => v }) {
  const fit = chartFit(width0, data.length, [formatY(Math.max(...data.map(d => series.reduce((s, k) => s + (d[k] || 0), 0)), 0.001))]), width = fit.width;
  const padL = fit.padL, padR = 12, padT = 12, padB = 28;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const max = Math.max(...data.map(d => series.reduce((s, k) => s + (d[k] || 0), 0)), 0.001);
  const bw = w / data.length;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={CHART_SVG_STYLE}>
      {[0,1,2,3,4].map(i => {
        const y = padT + (h * i / 4);
        const v = max * (1 - i/4);
        return (
          <g key={i}>
            <line x1={padL} y1={y} x2={padL + w} y2={y} stroke="#EDEDED" strokeWidth="1"/>
            <text x={padL - 6} y={y + 4} textAnchor="end" fontSize={fit.fy} fill="#6B7480">{formatY(v)}</text>
          </g>
        );
      })}
      {data.map((d, i) => {
        const x = padL + i * bw + 3;
        let acc = 0;
        return (
          <g key={i}>
            {series.map((k) => {
              const v = d[k] || 0;
              const bh = (v / max) * h;
              const y = padT + h - acc - bh;
              acc += bh;
              return <rect key={k} x={x} y={y} width={bw - 6} height={bh} fill={SPECIES_COLORS[k] || '#008566'}/>;
            })}
            <text x={x + (bw-6)/2} y={padT + h + 14} textAnchor="middle" fontSize={fit.fx} fill="#445460">{fit.lab(d.label)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function LineChart({ data, valueKey = 'value', labelKey = 'label', width: width0 = 720, height = 240, color = '#008566', formatY = (v) => v }) {
  const fit = chartFit(width0, data.length, [formatY(Math.max(...data.map(d => d[valueKey]), 0.001))]), width = fit.width;
  const padL = fit.padL, padR = 12, padT = 12, padB = 28;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const max = Math.max(...data.map(d => d[valueKey]), 0.001);
  const dx = w / (data.length - 1 || 1);
  const pts = data.map((d, i) => [padL + i * dx, padT + h - (d[valueKey] / max) * h]);
  const ptsStr = pts.map(p => p.join(',')).join(' ');
  const area = `${pts[0][0]},${padT+h} ${ptsStr} ${pts[pts.length-1][0]},${padT+h}`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={CHART_SVG_STYLE}>
      {[0,1,2,3,4].map(i => {
        const y = padT + (h * i / 4);
        const v = max * (1 - i/4);
        return (
          <g key={i}>
            <line x1={padL} y1={y} x2={padL + w} y2={y} stroke="#EDEDED"/>
            <text x={padL - 6} y={y + 4} textAnchor="end" fontSize={fit.fy} fill="#6B7480">{formatY(v)}</text>
          </g>
        );
      })}
      <polygon points={area} fill={color} fillOpacity="0.10"/>
      <polyline points={ptsStr} stroke={color} strokeWidth="2" fill="none"/>
      {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r="2.5" fill="#fff" stroke={color} strokeWidth="1.5"/>)}
      {data.map((d, i) => (
        <text key={i} x={padL + i*dx} y={padT + h + 14} textAnchor="middle" fontSize={fit.fx} fill="#445460">{fit.lab(d[labelKey])}</text>
      ))}
    </svg>
  );
}

function Donut({ data, size = 160, thickness = 26 }) {
  const total = data.reduce((s, d) => s + d.value, 0) || 1;
  const r = size / 2 - thickness / 2;
  const cx = size / 2, cy = size / 2;
  let acc = 0;
  const arcs = data.map((d, i) => {
    const a0 = (acc / total) * Math.PI * 2 - Math.PI / 2;
    acc += d.value;
    const a1 = (acc / total) * Math.PI * 2 - Math.PI / 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
    return <path key={i} d={`M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1}`} stroke={d.color} strokeWidth={thickness} fill="none"/>;
  });
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={cx} cy={cy} r={r} stroke="var(--ss-clay)" strokeWidth={thickness} fill="none"/>
      {arcs}
    </svg>
  );
}

// Moon glyph
function MoonGlyph({ phase, size = 36 }) {
  const map = {
    'New': 'shape-new', 'Waxing Crescent': 'shape-waxc', 'First Quarter': 'shape-firstq',
    'Waxing Gibbous': 'shape-waxg', 'Full': 'shape-full', 'Waning Gibbous': 'shape-wang',
    'Last Quarter': 'shape-lastq', 'Waning Crescent': 'shape-wanc',
  };
  return (
    <div className={`glyph ${map[phase]}`} style={{ width: size, height: size }}>
      <div className="lit"></div>
    </div>
  );
}

function OcLaComingSoon({ onSwitchRegion }) {
  return (
    <div className="coming-soon-page">
      <div className="coming-soon-content">
        <div className="coming-soon-icon"><i className="fa-solid fa-map-location-dot"></i></div>
        <h2>OC / LA — Coming Soon</h2>
        <p>We're expanding north. Orange County and LA sportfishing data will be live soon.</p>
        {onSwitchRegion && (
          <button className="btn primary" style={{marginTop: 20}}
                  onClick={() => onSwitchRegion('san_diego')}>
            Back to San Diego
          </button>
        )}
      </div>
    </div>
  );
}

function SkeletonRows({ count = 3, height = 42, className = '' }) {
  return (
    <div className={`skel-block${className ? ' ' + className : ''}`} aria-hidden="true" aria-busy="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skel-shimmer skel-row" style={height !== 42 ? { height } : undefined} />
      ))}
    </div>
  );
}

function PageHeader({ eyebrow, title, sub }) {
  return (
    <div className="page-header">
      {eyebrow && <div className="page-header-eyebrow">{eyebrow}</div>}
      <h1 className="page-header-title">{title}</h1>
      {sub && <div className="page-header-sub">{sub}</div>}
    </div>
  );
}

function SectionHeader({ eyebrow, title, linkLabel, onLink }) {
  return (
    <div className="section-header">
      {eyebrow && <div className="section-header-eyebrow">{eyebrow}</div>}
      <div className="section-header-row">
        <h2 className="section-header-title">{title}</h2>
        {linkLabel && (
          <button className="section-header-link" onClick={onLink}>{linkLabel} →</button>
        )}
      </div>
    </div>
  );
}

function AppFooter({ regions } = {}) {
  // Region-aware footer: OC/LA visitors get OC/LA links and data sources.
  const footRegions = regions || ['san_diego'];
  const pfx = '/' + (window.regionsToHashPrefix ? window.regionsToHashPrefix(footRegions) : 'sd');
  const footLandings = (window.getLandingsForRegion && window.getEffectiveRegion
    && window.getLandingsForRegion(window.getEffectiveRegion(footRegions))) || null;
  const lastScrape = window.SD?.META?.lastScrape;
  const updatedStr = lastScrape
    ? new Date(lastScrape).toLocaleString('en-US', {
        month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit',
        timeZone: 'America/Los_Angeles', timeZoneName: 'short',
      })
    : null;
  // Same rounding as the homepage hero, so the two trip counts always agree.
  const totalTrips = (window.ttRegionData ? window.ttRegionData.totalTripCount() : ((window.SD && window.SD.META && window.SD.META.tripCount) || 0));
  const tripDisplay = totalTrips
    ? (Math.floor(totalTrips / 100) * 100).toLocaleString() + '+ trips since 2015.'
    : 'Since 2015.';

  return (
    <footer className="app-footer">
      <div className="app-footer-inner">
        <div className="app-footer-brand">
          <div className="app-footer-logo"><BrandMark size={26}/>{BRAND_NAME}</div>
          <p className="app-footer-blurb">
            {regions && window.getEffectiveRegion && window.getEffectiveRegion(regions) !== 'san_diego'
              ? 'Daily SoCal fish counts and boat rankings.'
              : 'Daily San Diego fish counts and boat rankings.'}
            {' '}{tripDisplay}
          </p>
          {updatedStr && (
            <div className="app-footer-updated">Data as of {updatedStr}</div>
          )}
        </div>

        <div className="app-footer-col">
          <a href={pfx + "/home"}               className="app-footer-nav-link">Home</a>
          <a href={pfx + "/today"}              className="app-footer-nav-link">Today's Report</a>
          {/* Forecast link removed 2026-09-06 (soft-retire); /sd/forecast 301s to /sd/charts via web/_redirects. */}
          <a href={pfx + "/charts"}             className="app-footer-nav-link">Charts</a>
          <a href={pfx + "/boats"}              className="app-footer-nav-link">Boats</a>
          <a href={pfx + "/analytics/overview"} className="app-footer-nav-link">Analytics</a>
          <a href={pfx + "/tripplanner"}        className="app-footer-nav-link">Trip Planner</a>
        </div>

        <div className="app-footer-col">
          <div className="app-footer-col-head">Sources</div>
          {/* One credit line (owner, 2026-11-28: less text). */}
          <div className="app-footer-data-note">
            {(footLandings || (window.REGIONS || []).flatMap(r => r.landings))
              .map(l => l.replace(/ (Sportfishing|Landing|Sea Center)$/, '')).join(' · ')}
            {' '}via{' '}
            <a href="https://fishcounts.com" target="_blank" rel="noopener noreferrer"
               className="app-footer-ext-link">fishcounts.com</a>{' '}
            &amp; landing sites. Fish illustrations:{' '}
            <a href="https://www.fisheries.noaa.gov/species-directory" target="_blank" rel="noopener noreferrer"
               className="app-footer-ext-link">NOAA Fisheries</a>; yellowtail photo: Brian Gratwicke,{' '}
            <a href="https://creativecommons.org/licenses/by/2.0/" target="_blank" rel="noopener noreferrer"
               className="app-footer-ext-link">CC BY 2.0</a>.
          </div>
        </div>
      </div>

      <div className="app-footer-bottom">
        <span>&copy; 2026 {BRAND_NAME}</span>
        <nav className="app-footer-links">
          <a href="mailto:thetunatracker@gmail.com?subject=Tuna%20Tracker%20Inquiry"
             className="app-footer-link">Contact</a>
          <span className="app-footer-sep">·</span>
          <a href="/privacy/" className="app-footer-link">Privacy</a>
          {(!regions || (window.getEffectiveRegion && window.getEffectiveRegion(regions) === 'san_diego')) && (
            <React.Fragment>
              <span className="app-footer-sep">·</span>
              <a href="/sd/surf" className="app-footer-link app-footer-quiet">Surftracker</a>
              <span className="app-footer-sep">·</span>
              <a href="/sd/paddle" className="app-footer-link app-footer-quiet">Paddletracker</a>
            </React.Fragment>
          )}
        </nav>
      </div>
    </footer>
  );
}

// ── LastUpdated — data freshness checkpoint ──────────────────────
// Shows the time the data is current "as of" — i.e. the last successful
// scrape RUN, not the last time the numbers changed. So an hourly check
// that finds no new fish still advances this time.
// Source: window.SD.META.lastScrape (MAX(finished_at) from scrape_log WHERE status='ok')
// compact=true → shorter label, used inline next to section headings.

function LastUpdated({ isoStr, compact }) {
  var unknown = <span className="last-updated fresh">As of: unknown</span>;
  if (!isoStr) return unknown;

  var d = new Date(isoStr);
  if (isNaN(d.getTime())) return unknown;

  // Absolute Pacific time via Intl
  var datePart = d.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    timeZone: 'America/Los_Angeles',
  });
  var timePart = d.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit',
    timeZone: 'America/Los_Angeles', timeZoneName: 'short',
  });
  var abs   = datePart + ' · ' + timePart;
  var label = compact ? abs : 'As of ' + abs;

  return (
    <span className={'last-updated fresh' + (compact ? ' compact' : '')}>
      {label}
    </span>
  );
}

// ── Account-page shared primitives ──────────────────────────────

function SettingsToggle({ on, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!!on}
      className={'acct-tog' + (on ? ' on' : '')}
      onClick={() => onChange && onChange(!on)}
    />
  );
}

function SettingsChip({ selected, onClick, removable, onRemove, add, children }) {
  return (
    <button
      type="button"
      className={'acct-chip' + (selected ? ' sel' : '') + (add ? ' add' : '')}
      onClick={onClick}
    >
      {selected && <span className="acct-chip-dot" aria-hidden="true">●</span>}
      <span>{children}</span>
      {removable && (
        <span
          className="acct-chip-x"
          role="button"
          aria-label={'Remove ' + children}
          onClick={e => { e.stopPropagation(); onRemove && onRemove(); }}
        >×</span>
      )}
    </button>
  );
}

function SegmentedControl({ options, value, onChange }) {
  return (
    <div className="acct-seg" role="group">
      {options.map(opt => (
        <button
          key={opt.value}
          type="button"
          className={'acct-seg-btn' + (value === opt.value ? ' on' : '')}
          aria-pressed={value === opt.value}
          onClick={() => onChange && onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

Object.assign(window, {
  SPECIES_COLORS, fmt, MONTH_NAMES, FISH_ART, FishArt, hasFishArt,
  BrandMark, BRAND_NAME, AppHeader, AppFooter, SideNav, Crumbs, KPI, Panel, SkeletonRows,
  Sparkline, VBarChart, StackedBarChart, LineChart, Donut, MoonGlyph,
  PageHeader, SectionHeader,
  SettingsToggle, SettingsChip, SegmentedControl,
  LastUpdated,
});
