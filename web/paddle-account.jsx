// Paddletracker accounts (its own sign-in; nothing shared with Tuna Tracker).
// Backend: cloudflare-worker/paddle-accounts.js at /sd/paddle/api/*. Until that answers, everything here
// stays hidden and the site works from this device's storage as before.
//
// window.PTA: the account store. Pages read My season and "This is me" from localStorage as always;
// when signed in, changes also go to the account, and signing in on another device brings them there.
// Components (window.PaddleAccount): PtaButton (header), PtaAbout (profile extras), PtaEditBtn.

const PTA_API = '/sd/paddle/api/';
// Flip to true once the accounts Worker is deployed (docs/paddle-accounts/SETUP.md). Until then the live site
// makes no account requests. Local dev servers, and ?accounts=test (remembered for the tab), always try.
const PTA_LIVE = false;
const ptaTry = () => {
  if (PTA_LIVE || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return true;
  try {
    if (/[?&]accounts=test\b/.test(location.search)) sessionStorage.setItem('pt_acct_test', '1');
    return sessionStorage.getItem('pt_acct_test') === '1';
  } catch (e) { return false; }
};
const PTA_CONTACT = 'thetunatracker@gmail.com';

const PTA = (function () {
  let st = { on: false, user: null, pub: {}, sheet: null, msg: null };
  const emit = () => window.dispatchEvent(new Event('pt-acct'));
  const set = p => { st = Object.assign({}, st, p); emit(); };

  async function api(method, path, body, raw) {
    const opt = { method, credentials: 'same-origin', headers: {} };
    if (raw) { opt.body = raw; opt.headers['Content-Type'] = raw.type || 'application/octet-stream'; }
    else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
    const r = await fetch(PTA_API + path, opt);
    const ct = r.headers.get('Content-Type') || '';
    if (!ct.includes('application/json')) throw Object.assign(new Error('off'), { code: 'off' });
    const j = await r.json();
    if (!r.ok || !j.ok) throw Object.assign(new Error(j.error || r.status), { code: j.error || 'http_' + r.status, data: j });
    return j;
  }

  const readLocal = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const writeLocal = (k, v) => {
    try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ }
  };
  async function nameOf(pid) {
    try {
      const K = window.PaddleRacesKit;
      const d = K && K.prFetch ? await K.prFetch('paddle_people.json') : await (await fetch('/api/v1/paddle_people.json')).json();
      const p = (d.paddlers || []).find(x => x.id === pid);
      if (p) return p.name;
    } catch (e) { /* fall through */ }
    return pid.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  // Account → this device. On sign-in the two lists are merged (nothing on either side is lost);
  // afterwards the account is the source of truth, so a race removed on the phone goes away on the iPad.
  async function reconcile(justSignedIn) {
    const u = st.user;
    if (!u) return;
    const local = readLocal('pt_season', []) || [];
    let list = u.season || [];
    if (justSignedIn) {
      const have = new Set(list.map(x => x.race));
      const extra = local.filter(x => x && x.race && !have.has(x.race));
      if (extra.length) {
        list = list.concat(extra);
        try { const j = await api('PUT', 'me/season', { list }); list = j.season; set({ user: Object.assign({}, st.user, { season: list }) }); } catch (e) { /* keep local */ }
      }
    }
    writeLocal('pt_season', list);
    const lme = readLocal('pt_me', null);
    if (u.paddler_id) {
      if (!lme || lme.id !== u.paddler_id) writeLocal('pt_me', { id: u.paddler_id, name: await nameOf(u.paddler_id) });
    } else if (justSignedIn && lme && lme.id) {
      await claim(lme.id);
    }
    window.dispatchEvent(new Event('pt-season'));
  }

  async function loadPub() {
    try { const j = await api('GET', 'paddlers'); set({ pub: j.paddlers || {} }); } catch (e) { /* optional */ }
  }
  async function init() {
    if (!ptaTry()) return;
    try {
      const j = await api('GET', 'me');
      set({ on: true, user: j.user });
      loadPub();
      if (j.user) reconcile(false);
    } catch (e) { set({ on: false }); }
  }

  let seasonTimer = null;
  function saveSeason(list) {
    if (!st.user) return;
    clearTimeout(seasonTimer);
    seasonTimer = setTimeout(() => {
      api('PUT', 'me/season', { list }).then(j => set({ user: Object.assign({}, st.user, { season: j.season }) })).catch(() => {});
    }, 400);
  }
  async function claim(pid) {
    try {
      const j = await api('POST', 'me/claim', { paddler_id: pid });
      set({ user: j.user, msg: null });
      loadPub();
      return true;
    } catch (e) {
      set({ msg: e.code === 'taken' ? { k: 'taken', pid } : { k: 'err' } });
      return false;
    }
  }
  async function unclaim() {
    try { const j = await api('DELETE', 'me/claim'); set({ user: j.user }); loadPub(); } catch (e) { /* ignore */ }
  }
  // Called by My season's storage writes (paddle-races.jsx psWrite) while signed in.
  function setMe(me) {
    if (!st.user) return;
    if (me && me.id) { if (st.user.paddler_id !== me.id) claim(me.id); }
    else if (st.user.paddler_id) unclaim();
  }

  return {
    nav: null,
    get: () => st, api, init, set, saveSeason, setMe, claim, unclaim, loadPub,
    user: () => st.user,
    open: sheet => set({ sheet: sheet || 'account' }),
    close: () => set({ sheet: null }),
    signedIn: async user => { set({ user, sheet: 'account' }); await reconcile(true); loadPub(); },
    signOut: async () => { try { await api('POST', 'auth/signout'); } catch (e) { /* ignore */ } set({ user: null, sheet: null }); },
  };
})();
window.PTA = PTA;

function usePta() {
  const [, bump] = React.useState(0);
  React.useEffect(() => {
    const on = () => bump(n => n + 1);
    window.addEventListener('pt-acct', on);
    return () => window.removeEventListener('pt-acct', on);
  }, []);
  return PTA.get();
}

// Square-crop and shrink a picked photo to 640 px JPEG before upload (phones take 4000 px photos).
async function ptaShrink(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) {
    const url = URL.createObjectURL(file);
    src = new Image(); src.src = url;
    await src.decode();
  }
  const w = src.width, h = src.height, side = Math.min(w, h);
  const sx = (w - side) / 2, sy = (h - side) * 0.3;        // tall photos: keep the top, where faces are
  const out = Math.min(640, side);
  const c = document.createElement('canvas');
  c.width = out; c.height = out;
  c.getContext('2d').drawImage(src, sx, sy, side, side, 0, 0, out, out);
  return await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.86));
}

function PtaInitial({ user, size }) {
  const z = size || 30;
  if (user && user.photo) return <img className="pta-av" src={user.photo} alt="" width={z} height={z}/>;
  const ch = (user && user.email ? user.email[0] : '?').toUpperCase();
  return <span className="pta-av pta-av-t" style={{ width: z, height: z, fontSize: Math.round(z * 0.45) }} aria-hidden="true">{ch}</span>;
}

// Header button + the sheet it opens (mounted once, in the Paddletracker header).
function PtaButton({ navigate }) {
  const s = usePta();
  PTA.nav = navigate;
  React.useEffect(() => { PTA.init(); }, []);
  if (!s.on) return null;
  return (
    <>
      {s.user
        ? <button type="button" className="pta-btn pta-btn-me" onClick={() => PTA.open('account')} aria-label="Your Paddletracker account"><PtaInitial user={s.user} size={30}/></button>
        : <button type="button" className="pta-btn" onClick={() => PTA.open('signin')}>Sign in</button>}
      {s.sheet && <PtaSheet s={s}/>}
    </>
  );
}

function PtaSheet({ s }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    const esc = e => { if (e.key === 'Escape') PTA.close(); };
    document.addEventListener('keydown', esc);
    const prev = document.activeElement;
    const f = ref.current && ref.current.querySelector('input, button:not(.pta-x)');
    if (f) f.focus({ preventScroll: true });
    document.documentElement.classList.add('pta-lock');
    return () => { document.removeEventListener('keydown', esc); document.documentElement.classList.remove('pta-lock'); if (prev && prev.focus) prev.focus({ preventScroll: true }); };
  }, [s.sheet, !!s.user]);
  const mode = !s.user ? 'signin' : s.sheet === 'signin' ? 'account' : s.sheet;
  const title = mode === 'signin' ? 'Sign in to Paddletracker' : mode === 'edit' ? 'Edit my page' : 'Your account';
  return (
    <div className="pta-scrim" onMouseDown={e => { if (e.target === e.currentTarget) PTA.close(); }}>
      <div className="pta-sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="pta-top">
          <h2 className="pta-h">{title}</h2>
          <button type="button" className="pta-x" onClick={() => PTA.close()} aria-label="Close">×</button>
        </div>
        {mode === 'signin' && <PtaSignIn/>}
        {mode === 'account' && <PtaAccount s={s}/>}
        {mode === 'edit' && <PtaEdit s={s}/>}
      </div>
    </div>
  );
}

const PTA_ERR = {
  bad_email: 'That email doesn’t look right.',
  wait: 'We just sent a code. Give it a minute before asking for another.',
  too_many: 'Too many codes for now. Try again in an hour.',
  mail_failed: 'We couldn’t send the email just now. Try again in a minute.',
  wrong_code: 'That code isn’t right.',
  expired: 'That code has expired. Ask for a new one.',
  too_many_tries: 'Too many wrong tries. Ask for a new code.',
  bad_code: 'Enter the 6 digits from the email.',
};

function PtaSignIn() {
  const [email, setEmail] = React.useState(() => { try { return localStorage.getItem('pt_acct_email') || ''; } catch (e) { return ''; } });
  const [step, setStep] = React.useState('email');
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  const [sentAt, setSentAt] = React.useState(0);
  const [, tick] = React.useState(0);
  React.useEffect(() => {
    if (step !== 'code') return undefined;
    const t = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, [step]);
  const send = async e => {
    if (e) e.preventDefault();
    setBusy(true); setMsg('');
    try {
      await PTA.api('POST', 'auth/start', { email: email.trim() });
      try { localStorage.setItem('pt_acct_email', email.trim()); } catch (e2) { /* ignore */ }
      setStep('code'); setCode(''); setSentAt(Date.now());
    } catch (err) { setMsg(PTA_ERR[err.code] || 'Something went wrong. Try again.'); }
    setBusy(false);
  };
  const verify = async (e, c) => {
    if (e) e.preventDefault();
    const v = (c || code).replace(/\D/g, '');
    if (v.length !== 6) { setMsg(PTA_ERR.bad_code); return; }
    setBusy(true); setMsg('');
    try {
      const j = await PTA.api('POST', 'auth/verify', { email: email.trim(), code: v });
      await PTA.signedIn(j.user);
    } catch (err) {
      setMsg((PTA_ERR[err.code] || 'Something went wrong. Try again.') + (err.code === 'wrong_code' && err.data && err.data.left != null ? ' ' + err.data.left + (err.data.left === 1 ? ' try' : ' tries') + ' left.' : ''));
      setBusy(false);
    }
  };
  const wait = Math.max(0, 60 - Math.floor((Date.now() - sentAt) / 1000));
  if (step === 'email') {
    return (
      <form className="pta-body" onSubmit={send}>
        <p className="pta-lead">Your page, photo and season come with you to every device. No password: we email you a code.</p>
        <label className="pta-lab" htmlFor="pta-email">Email</label>
        <input id="pta-email" className="pta-in" type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck="false"
               value={email} onChange={e => setEmail(e.target.value)} required placeholder="you@example.com"/>
        {msg && <p className="pta-err" role="alert">{msg}</p>}
        <button type="submit" className="pta-go" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Email me a code'}</button>
      </form>
    );
  }
  return (
    <form className="pta-body" onSubmit={verify}>
      <p className="pta-lead">Enter the 6-digit code we sent to <b>{email.trim()}</b>.</p>
      <label className="pta-lab" htmlFor="pta-code">Code</label>
      <input id="pta-code" className="pta-in pta-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7}
             value={code} onChange={e => { const v = e.target.value.replace(/[^\d]/g, '').slice(0, 6); setCode(v); if (v.length === 6 && !busy) verify(null, v); }} required placeholder="123456"/>
      {msg && <p className="pta-err" role="alert">{msg}</p>}
      <button type="submit" className="pta-go" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p className="pta-row">
        <button type="button" className="ps-link" onClick={() => { setStep('email'); setMsg(''); }}>Use a different email</button>
        {wait > 0 ? <span className="pta-mut">New code in {wait}s</span> : <button type="button" className="ps-link" onClick={() => send()}>Send a new code</button>}
      </p>
      <p className="pta-mut pta-small">Not there? Check spam or promotions for an email from Paddletracker.</p>
    </form>
  );
}

function ptaGo(params) {
  PTA.close();
  if (PTA.nav) { PTA.nav('paddle', params); window.scrollTo(0, 0); return; }
  location.href = window.ttPathFromRoute ? window.ttPathFromRoute('paddle', params) : '/sd/paddle';
}

function PtaAccount({ s }) {
  const u = s.user;
  const lme = (() => { try { return JSON.parse(localStorage.getItem('pt_me') || 'null'); } catch (e) { return null; } })();
  const name = u.paddler_id && lme && lme.id === u.paddler_id ? lme.name : u.paddler_id;
  const [confirmDel, setConfirmDel] = React.useState(false);
  const n = (u.season || []).length;
  return (
    <div className="pta-body">
      <div className="pta-who"><PtaInitial user={u} size={44}/><div><b>{name || 'Signed in'}</b><span>{u.email}</span></div></div>
      {u.paddler_id
        ? <div className="pta-acts">
            <button type="button" className="pta-go" onClick={() => PTA.open('edit')}>Edit my page</button>
            <button type="button" className="pta-sec" onClick={() => ptaGo({ sub: 'paddlers', spot: u.paddler_id })}>See my page</button>
          </div>
        : <p className="pta-note">Find yourself on <button type="button" className="ps-link" onClick={() => ptaGo({ sub: 'paddlers' })}>Paddlers</button> and tap <b>This is me</b>. Then you can add a photo and a few lines about yourself.</p>}
      <p className="pta-line"><span>My season</span><button type="button" className="ps-link" onClick={() => ptaGo({ sub: 'races', spot: 'my-season' })}>{n ? n + (n === 1 ? ' race' : ' races') : 'Pick races'}</button></p>
      <p className="pta-mut pta-small">Saved to your account, so it shows up on any device you sign in on.</p>
      {u.owner && <PtaOwner/>}
      <div className="pta-foot">
        <button type="button" className="pta-sec" onClick={() => PTA.signOut()}>Sign out</button>
        {confirmDel
          ? <span className="pta-del-q">Delete your account, photo and saved season? <button type="button" className="ps-link pta-danger" onClick={async () => { try { await PTA.api('DELETE', 'me'); } catch (e) { /* ignore */ } PTA.set({ user: null, sheet: null }); PTA.loadPub(); }}>Delete</button> <button type="button" className="ps-link" onClick={() => setConfirmDel(false)}>Keep it</button></span>
          : <button type="button" className="ps-link pta-mutlink" onClick={() => setConfirmDel(true)}>Delete account</button>}
      </div>
    </div>
  );
}

// Owner only: recent claims, photos and page edits, each with an undo.
function PtaOwner() {
  const [items, setItems] = React.useState(null);
  const load = () => PTA.api('GET', 'admin/log').then(j => setItems(j.items), () => setItems([]));
  React.useEffect(() => { load(); }, []);
  const undo = async (uid, what) => { try { await PTA.api('POST', 'admin/remove', { user_id: uid, what }); } catch (e) { /* ignore */ } load(); PTA.loadPub(); };
  const when = ts => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <section className="pta-own">
      <h3 className="pta-h3">Recent changes</h3>
      {!items ? <p className="pta-mut">Loading…</p> : !items.length ? <p className="pta-mut">Nothing yet.</p> : (
        <ul className="pta-log">
          {items.slice(0, 30).map(x => (
            <li key={x.id}>
              <div><b>{x.action === 'claim' ? 'Claimed ' + String(x.detail || '').split(' ')[0] : x.action === 'photo' ? 'New photo' : x.action === 'profile' ? 'Edited page' : x.action === 'removed' ? 'You removed ' + x.detail : 'Unclaimed ' + x.detail}</b>
                <span>{x.email || 'deleted account'} · {when(x.ts)}</span></div>
              {x.email && x.action === 'claim' && x.paddler_id && <button type="button" className="ps-link pta-danger" onClick={() => undo(x.user_id, 'claim')}>Undo claim</button>}
              {x.email && x.action === 'photo' && x.photo && <span className="pta-log-ph"><img src={x.photo} alt="" width="32" height="32"/><button type="button" className="ps-link pta-danger" onClick={() => undo(x.user_id, 'photo')}>Remove</button></span>}
              {x.email && x.action === 'profile' && <button type="button" className="ps-link pta-danger" onClick={() => undo(x.user_id, 'profile')}>Clear</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PtaEdit({ s }) {
  const u = s.user;
  const [f, setF] = React.useState({ bio: u.bio || '', home: u.home || '', boards: u.boards || '', ig: u.ig ? '@' + u.ig : '', strava: u.strava ? 'strava.com/athletes/' + u.strava : '' });
  const [busy, setBusy] = React.useState('');
  const [msg, setMsg] = React.useState('');
  const fileRef = React.useRef(null);
  const on = k => e => setF(Object.assign({}, f, { [k]: e.target.value }));
  const pick = async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setBusy('photo'); setMsg('');
    try {
      const blob = await ptaShrink(file);
      const j = await PTA.api('POST', 'me/photo', undefined, blob);
      PTA.set({ user: Object.assign({}, PTA.get().user, { photo: j.user.photo }) });
      PTA.loadPub();
    } catch (err) {
      setMsg(err.code === 'photos_off' ? 'Photos aren’t switched on yet.' : err.code === 'too_big' ? 'That photo is too big. Try another.' : 'That photo didn’t upload. Try a JPEG or PNG.');
    }
    setBusy('');
  };
  const dropPhoto = async () => {
    setBusy('photo');
    try { const j = await PTA.api('DELETE', 'me/photo'); PTA.set({ user: Object.assign({}, PTA.get().user, { photo: j.user.photo }) }); PTA.loadPub(); } catch (e) { /* ignore */ }
    setBusy('');
  };
  const save = async e => {
    e.preventDefault();
    setBusy('save'); setMsg('');
    try {
      const j = await PTA.api('PUT', 'me/profile', f);
      PTA.set({ user: Object.assign({}, PTA.get().user, j.user, { season: PTA.get().user.season }), sheet: null });
      PTA.loadPub();
    } catch (err) {
      setMsg(err.code === 'bad_ig' ? 'Instagram: just your handle, like @yourname.' : err.code === 'bad_strava' ? 'Strava: paste your profile link (strava.com/athletes/…).' : 'That didn’t save. Try again.');
      setBusy('');
    }
  };
  return (
    <form className="pta-body" onSubmit={save}>
      <div className="pta-ph">
        <PtaInitial user={u} size={72}/>
        <div className="pta-ph-acts">
          <button type="button" className="pta-sec" disabled={!!busy} onClick={() => fileRef.current && fileRef.current.click()}>{busy === 'photo' ? 'Uploading…' : u.photo ? 'Change photo' : 'Add a photo'}</button>
          {u.photo && <button type="button" className="ps-link" disabled={!!busy} onClick={dropPhoto}>Remove</button>}
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={pick}/>
        </div>
      </div>
      <p className="pta-mut pta-small">Your photo shows on your page and next to your name in rankings and results.</p>
      <label className="pta-lab" htmlFor="pta-bio">About you <span className="pta-mut">{f.bio.length}/280</span></label>
      <textarea id="pta-bio" className="pta-in pta-ta" rows={3} maxLength={280} value={f.bio} onChange={on('bio')} placeholder="How you got into prone, races you love, what you're training for"/>
      <label className="pta-lab" htmlFor="pta-home">Home break</label>
      <input id="pta-home" className="pta-in" maxLength={60} value={f.home} onChange={on('home')} placeholder="Where you train, like Swamis"/>
      <label className="pta-lab" htmlFor="pta-boards">Boards</label>
      <input id="pta-boards" className="pta-in" maxLength={120} value={f.boards} onChange={on('boards')} placeholder="Like 18' unlimited, 12' stock"/>
      <div className="pta-two">
        <div><label className="pta-lab" htmlFor="pta-ig">Instagram</label>
          <input id="pta-ig" className="pta-in" autoCapitalize="off" spellCheck="false" value={f.ig} onChange={on('ig')} placeholder="@yourname"/></div>
        <div><label className="pta-lab" htmlFor="pta-strava">Strava</label>
          <input id="pta-strava" className="pta-in" autoCapitalize="off" spellCheck="false" inputMode="url" value={f.strava} onChange={on('strava')} placeholder="Profile link"/></div>
      </div>
      {msg && <p className="pta-err" role="alert">{msg}</p>}
      <div className="pta-acts">
        <button type="submit" className="pta-go" disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        <button type="button" className="pta-sec" onClick={() => PTA.open('account')}>Cancel</button>
      </div>
    </form>
  );
}

// Profile page extras: what the paddler wrote on their page (shown only once someone has claimed it).
function PtaAbout({ id }) {
  const s = usePta();
  if (!s.on) return null;
  const p = s.pub[id];
  const mine = s.user && s.user.paddler_id === id;
  if (!p) return null;
  const has = p.bio || p.home || p.boards || p.ig || p.strava;
  if (!has && !mine) return null;
  return (
    <section className="pta-about" aria-label="About">
      {p.bio && <p className="pta-bio">{p.bio}</p>}
      {(p.home || p.boards) && <dl className="pta-facts">
        {p.home && <div><dt>Home break</dt><dd>{p.home}</dd></div>}
        {p.boards && <div><dt>Boards</dt><dd>{p.boards}</dd></div>}
      </dl>}
      {(p.ig || p.strava) && <p className="pta-links">
        {p.ig && <a href={'https://instagram.com/' + p.ig} target="_blank" rel="noopener noreferrer nofollow">Instagram @{p.ig}</a>}
        {p.strava && <a href={'https://www.strava.com/athletes/' + p.strava} target="_blank" rel="noopener noreferrer nofollow">Strava</a>}
      </p>}
      {mine && !has && <p className="pta-mut">Add a photo, your home break and a few lines about yourself.</p>}
      {mine && <button type="button" className="pta-sec pta-edit-btn" onClick={() => PTA.open('edit')}>Edit my page</button>}
    </section>
  );
}

// "This is me" notes for the profile page: signed-out nudge, or why a claim didn't go through.
function PtaMeNote({ id }) {
  const s = usePta();
  if (!s.on) return null;
  if (s.msg && s.msg.k === 'taken' && s.msg.pid === id) {
    return <p className="pp-me-note pta-warn" role="status">Another account already has this page. If it’s yours, <a href={'mailto:' + PTA_CONTACT + '?subject=' + encodeURIComponent('Paddletracker: my page ' + id)}>email us</a> and we’ll sort it out.</p>;
  }
  if (!s.user) return <p className="pp-me-note pta-nudge"><button type="button" className="ps-link" onClick={() => PTA.open('signin')}>Sign in</button> to keep it on all your devices and add a photo to your page.</p>;
  return null;
}

// Account photo for a paddler, if they added one (PrAvatar uses it before the hand-picked photos).
function ptaPhotoFor(id) {
  const s = PTA.get();
  return s.on && s.pub[id] && s.pub[id].photo || null;
}

window.PaddleAccount = { PtaButton, PtaAbout, PtaMeNote, usePta, ptaPhotoFor };
