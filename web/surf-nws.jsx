// surf-nws.jsx: NWS San Diego surf commentary for Surftracker, shown verbatim.
// - SurfNwsAlerts: banner for active surf and coastal alerts (top of every tab)
// - SurfNwsNotes:  the forecaster's .BEACHES notes from the Area Forecast Discussion
// Data: surf.json nwsAlerts / nwsNotes (src/surf/nws.py). NWS text is public
// domain; we quote it as issued and credit the National Weather Service San Diego.
// NWS surf heights are breaking surf, the same measure as ours.

const { useState: useNwsState } = React;

function nwsWhen(iso, opts) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-US', Object.assign({ timeZone: 'America/Los_Angeles' }, opts));
  } catch (e) { return ''; }
}

const NWS_RANK = { warning: 3, watch: 2, advisory: 1, statement: 0 };

function NwsWarnGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" focusable="false">
      <path d="M12 3.4 21.3 20H2.7Z" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round"/>
      <line x1="12" y1="9.6" x2="12" y2="14.2" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"/>
      <circle cx="12" cy="16.9" r="1.05" fill="currentColor"/>
    </svg>
  );
}

// One compact banner for every active NWS alert. NWS bundles the same headline
// text across several products, so we list the events tersely (event + "until"
// time) and reveal the full text ONCE, de-duplicated, behind "Details" — instead
// of three cards repeating the same wall of all-caps.
function SurfNwsAlerts({ alerts }) {
  const now = Date.now();
  const [open, setOpen] = useNwsState(false);
  const live = (alerts || []).filter(a => !a.until || Date.parse(a.until) > now);
  if (!live.length) return null;
  const top = live.reduce((m, a) => ((NWS_RANK[a.level] || 0) > (NWS_RANK[m.level] || 0) ? a : m), live[0]);
  const seen = new Set();
  const details = [];
  live.forEach(a => [a.headline, a.description, a.instruction].forEach(t => {
    const k = (t || '').trim();
    if (k && !seen.has(k)) { seen.add(k); details.push(t); }
  }));
  const fmt = iso => nwsWhen(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return (
    <div className="sf-wrap sfa-wrap" aria-label="National Weather Service alerts">
      <div className={`sfa sfa-${top.level}`} role="region">
        <button type="button" className="sfa-top" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="sfa-ico" aria-hidden="true"><NwsWarnGlyph/></span>
          <span className="sfa-list">
            {live.map((a, i) => (
              <span key={i} className="sfa-item">
                <b className="sfa-event">{a.event}</b>
                {a.until && <span className="sfa-until">until {fmt(a.until)}</span>}
              </span>
            ))}
          </span>
          <span className="sfa-more">{open ? 'Hide' : 'Details'}</span>
        </button>
        {open && details.length > 0 && (
          <div className="sfa-body">
            {details.map((t, i) => <p key={i} className="sfa-text">{t}</p>)}
            <p className="sfa-src">National Weather Service San Diego, as issued.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function SurfNwsNotes({ notes }) {
  // Collapsed by default (owner, 2026-11-28: less text). Alerts stay in the banner.
  const [open, setOpen] = useNwsState(false);
  if (!notes || !notes.paragraphs || !notes.paragraphs.length) return null;
  const issued = nwsWhen(notes.issued, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <section className="sfn" aria-label="NWS forecaster notes">
      <div className="sfn-h">NWS forecaster notes · Beaches</div>
      {open && notes.paragraphs.map((p, i) => <p key={i} className="sfn-p">{p}</p>)}
      <button type="button" className="sfr-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide notes' : 'Read notes'}</button>
      <div className="sfn-src">
        NWS San Diego{issued ? ` · ${issued}` : ''} · breaking surf heights{' '}
        {notes.url && <a href={notes.url} target="_blank" rel="noopener">Full ↗</a>}
      </div>
    </section>
  );
}

window.SurfNwsAlerts = SurfNwsAlerts;
window.SurfNwsNotes = SurfNwsNotes;
