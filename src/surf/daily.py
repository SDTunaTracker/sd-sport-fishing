"""Once-a-day surf verification job (daily scrape, full mode only).

Four steps, each isolated (one failing never stops the others, never fails CI):

1. archive   Snapshot today's published break forecasts (web/api/v1/surf.json) into
             tracker.db `surf_fcst`, so breaking face height can be scored by lead
             once observations arrive. (MOP runs are archived hourly by runs.py.)
2. observed  Score breaking face height against every observation row
             (data/surf_obs/*.csv, obscheck format): production face height from the
             MOP nowcast at that break and hour, plus any archived forecast for that
             hour (by forecast day). Results cached in data/surf_obs/scored.json, so
             each row is fetched once.
3. buoys     Re-score the archived MOP runs (surf_runs) at the 8 validation buoys over
             the last 30 days, by lead: E3 blend and E3 + F1 (live-buoy nudge).
4. refit     Per buoy, refit the E3 blend on the trailing 30 days (round 13, F2) and
             decide `use` on held-out days: over the last 14 days, each day predicted
             with a fit made before it, did half static + half rolling beat static?
             Writes data/surf_calibration.json. forecast.py applies it only when
             ROLLING_CAL_APPLY is on (owner decision; off by default).

5. h2h       Head-to-head (owner only): reads the owner's surf log (what Surfline
             called, what the surf was; stored privately in the analytics Worker's D1,
             logged from the owner page) and scores Surftracker and Surfline against
             the observed surf on the same rows. Written only into build/admin.json,
             which the workflow pushes behind Cloudflare Access: the repo is public,
             and Surfline's numbers are a benchmark, never used for fitting.

Outputs: web/api/v1/surf_verify.json (scorecard + lead table, read by forecast.py
into surf.json's verification block), data/surf_obs/scored.json,
data/surf_calibration.json, tracker.db tables surf_fcst and surf_daily.

Surf height is breaking face height throughout; buoy Hs is the secondary check.

    python -m src.surf.daily              # all steps
    python -m src.surf.daily --steps observed,buoys
"""
from __future__ import annotations

import argparse
import csv
import json
import logging
import math
import os
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from . import cdip as C

log = logging.getLogger("surf.daily")
ROOT = Path(__file__).resolve().parents[2]
DB = ROOT / "tracker.db"
SURF_JSON = ROOT / "web" / "api" / "v1" / "surf.json"
VERIFY_OUT = ROOT / "web" / "api" / "v1" / "surf_verify.json"
OBS_DIR = ROOT / "data" / "surf_obs"
SCORED = OBS_DIR / "scored.json"
ROLL_OUT = ROOT / "data" / "surf_calibration.json"
ADMIN_JSON = ROOT / "build" / "admin.json"
SURF_LOG_URL = "https://thetunatracker.com/a/surf-log"

SITES = ("264", "045", "262", "153", "100", "201", "220", "191")
WINDOW_D = 30          # rolling refit window (round 13: chosen on TRAIN 2024-04..2025-03)
HOLD_D = 14            # held-out days for the apply decision
SHRINK = 0.5           # applied fit = SHRINK x rolling + (1 - SHRINK) x static
LEAD_BUCKETS = ((0, 24), (24, 48), (48, 72), (72, 120), (120, 169))
SCORE_DAYS = 30
BUDGET_S = 8 * 60      # stop starting new steps after this (daily scrape has 30 min total)
W_GRID = np.linspace(0, 1, 21)

FCST_DDL = """
CREATE TABLE IF NOT EXISTS surf_fcst (
    break TEXT NOT NULL, issued TEXT NOT NULL, valid_ts TEXT NOT NULL, lead_h REAL NOT NULL,
    face_mid REAL, face_lo REAL, face_hi REAL, hs REAL, tp REAL, dp REAL, conf TEXT,
    PRIMARY KEY (break, issued, valid_ts)
);
CREATE INDEX IF NOT EXISTS idx_surf_fcst_valid ON surf_fcst(break, valid_ts);
CREATE TABLE IF NOT EXISTS surf_daily (
    day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (day, kind, key)
);
"""


# ── 1. archive the published forecast ───────────────────────────────────────

def archive_forecast(conn: sqlite3.Connection, surf: dict) -> int:
    """Store each break's hourly face forecast keyed by the issue time. Idempotent."""
    conn.executescript(FCST_DDL)
    issued = surf.get("generatedAt") or surf.get("updated")
    if not issued:
        return 0
    t0 = datetime.fromisoformat(issued.replace("Z", "+00:00"))
    rows = []
    for b in surf.get("breaks", []):
        for h in b.get("hours", []):
            tv = datetime.fromisoformat(h["t"].replace("Z", "+00:00"))
            lo, hi = (h.get("faceFt") or [None, None])[:2]
            rows.append((b["id"], issued, h["t"], round((tv - t0).total_seconds() / 3600, 2),
                         h.get("faceMidFt"), lo, hi, h.get("hsM"), h.get("tpS"), h.get("dpDeg"), h.get("conf")))
    conn.executemany("INSERT OR IGNORE INTO surf_fcst VALUES (?,?,?,?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    return len(rows)


# ── 2. observed breaking surf ───────────────────────────────────────────────

def _row_key(r: dict) -> str:
    return f"{r['t'].isoformat(timespec='minutes')}|{r['break']}|{r['source']}"


def observation_rows() -> list[dict]:
    from .obscheck import load_records
    rows = []
    for p in sorted(OBS_DIR.glob("*.csv")):
        for r in load_records(p):
            r["file"] = p.name
            rows.append(r)
    return rows


def archived_forecasts(conn: sqlite3.Connection, brk: str, t: datetime) -> dict[str, float]:
    """{'d1': face mid, ...}: latest archived forecast per forecast day for that hour (±90 min)."""
    try:
        cur = conn.execute(
            "SELECT lead_h, face_mid, valid_ts FROM surf_fcst WHERE break=? AND valid_ts BETWEEN ? AND ?",
            (brk, (t - timedelta(minutes=90)).strftime("%Y-%m-%dT%H:%M"),
             (t + timedelta(minutes=90)).strftime("%Y-%m-%dT%H:%M~")))
    except sqlite3.OperationalError:
        return {}
    best: dict[str, tuple[float, float]] = {}
    for lead, face, _ in cur.fetchall():
        if face is None or lead < 0:
            continue
        k = f"d{int(lead // 24) + 1}"
        if k not in best or lead < best[k][0]:
            best[k] = (lead, face)
    return {k: v[1] for k, v in sorted(best.items())}


def score_observations(conn: sqlite3.Connection, face_fn=None) -> dict:
    """Update scored.json for new rows (one MOP fetch per row, ever)."""
    from .obscheck import our_face
    face_fn = face_fn or our_face
    cache = json.loads(SCORED.read_text(encoding="utf-8")) if SCORED.exists() else {}
    new = 0
    for r in observation_rows():
        k = _row_key(r)
        ent = cache.get(k, {})
        if "ours" not in ent:
            try:
                f = face_fn(r["break"], r["t"])
            except Exception as e:  # noqa: BLE001
                log.warning("obs %s: %s", k, e)
                f = None
            if f is None:
                continue
            ent["ours"] = round(f["ft"], 2)
            ent["tp"] = round(f.get("tp") or 0, 1)
            new += 1
        ent.update({"mid": r["mid"], "lo": r["lo"], "hi": r["hi"], "break": r["break"], "source": r["source"],
                    "file": r["file"]})
        fc = archived_forecasts(conn, r["break"], r["t"])
        if fc:
            ent["fcst"] = fc
        cache[k] = ent
    SCORED.parent.mkdir(parents=True, exist_ok=True)
    SCORED.write_text(json.dumps(dict(sorted(cache.items())), indent=0), encoding="utf-8")
    return {"rows": len(cache), "new": new}


def _stats(pairs: list[tuple[float, float]]) -> dict | None:
    if not pairs:
        return None
    e = [p - o for p, o in pairs]
    n = len(e)
    return {"n": n, "biasFt": round(sum(e) / n, 1), "rmseFt": round(math.sqrt(sum(x * x for x in e) / n), 1),
            "within1_5": round(sum(abs(x) <= 1.5 for x in e) / n, 2)}


def scorecard(scored: dict) -> dict:
    rows = list(scored.values())
    ours = _stats([(r["ours"], r["mid"]) for r in rows if "ours" in r])
    nws = _stats([(r["nwsMid"], r["mid"]) for r in rows if r.get("nwsMid") is not None])
    small = [r for r in rows if "ours" in r and r["mid"] < 6]
    n_nws = nws["n"] if nws else 0
    out = {
        "truth": f"{ours['n'] if ours else 0} observed breaking-surf reports (lifeguards, NWS storm reports, "
                 "owner). Not used to fit the model.",
        "rows": [r for r in (
            {"who": "Surftracker", **ours} if ours else None,
            {"who": f"NWS Surf Zone Forecast (middle of its range, {n_nws} of these days)", **nws} if nws else None,
        ) if r],
        "notYet": [f"Small days (under 6 ft): {len(small)} observed reports so far",
                   "Rating (Poor to Good): no observed surf quality yet"],
    }
    by_day = {}
    for d in ("d1", "d2", "d3"):
        s = _stats([(r["fcst"][d], r["mid"]) for r in rows if r.get("fcst", {}).get(d) is not None])
        if s:
            by_day[d] = s
    if by_day:
        out["byForecastDay"] = by_day
    if not by_day or min(s["n"] for s in by_day.values()) < 10:
        out["notYet"].append("Accuracy by forecast day for surf height: being collected since Nov 26, 2026")
    return out


# ── 3/4. buoys: data, lead scores, rolling refit ────────────────────────────

def _hourly_frame(d: dict, smooth: int) -> pd.Series:
    if not d.get("waveTime"):
        return pd.Series(dtype=float)
    s = pd.Series(d["waveHs"], index=pd.to_datetime(d["waveTime"], unit="s", utc=True))
    if "waveFlagPrimary" in d:
        s = s[np.asarray(d["waveFlagPrimary"]) == 1]
    s = s[(s > 0) & (s < 20)]
    s = s[~s.index.duplicated()].resample("1h").mean()
    return s.rolling(smooth, center=True, min_periods=1).mean() if smooth > 1 else s


def site_frame(site: str, since: datetime) -> pd.DataFrame:
    """Hourly obs (realtime file, flag 1, 3 h smoothed as in verify.py) + spliced ec/ww Hs."""
    obs = _hourly_frame(C.series(C.buoy_urls(site)[-1], ["waveHs", "waveFlagPrimary"], since=since,
                                 max_age_s=3 * 3600), 3)
    ec = _hourly_frame(C.series(C.validation_url(site, "ecmwf_fc"), ["waveHs"], since=since, max_age_s=3 * 3600), 1)
    ww = _hourly_frame(C.series(C.validation_url(site, "forecast"), ["waveHs"], since=since, max_age_s=3 * 3600), 1)
    return pd.DataFrame({"obs_hs": obs, "ec_hs": ec, "ww_hs": ww})


def e3_fit(t: pd.DataFrame) -> dict | None:
    t = t.dropna(subset=["obs_hs", "ec_hs", "ww_hs"])
    if len(t) < 24 * 7:
        return None
    a_ec = float((t.ec_hs * t.obs_hs).sum() / (t.ec_hs ** 2).sum())
    a_ww = float((t.ww_hs * t.obs_hs).sum() / (t.ww_hs ** 2).sum())
    err = [float(np.mean((w * a_ec * t.ec_hs + (1 - w) * a_ww * t.ww_hs - t.obs_hs) ** 2)) for w in W_GRID]
    return {"a_ec": round(a_ec, 4), "a_ww": round(a_ww, 4), "w_ec": round(float(W_GRID[int(np.argmin(err))]), 2)}


def e3_pred(df: pd.DataFrame, c: dict) -> pd.Series:
    ww = df.ww_hs.fillna(df.ec_hs * c["a_ec"] / c["a_ww"])
    return c["w_ec"] * c["a_ec"] * df.ec_hs + (1 - c["w_ec"]) * c["a_ww"] * ww


def refit_site(df: pd.DataFrame, static: dict, today: datetime) -> dict:
    """Rolling fit on the last WINDOW_D days; `use` if the half-blend policy beat static on
    each of the last HOLD_D days, each predicted with a fit made strictly before that day."""
    today = pd.Timestamp(today).normalize()
    roll = e3_fit(df[(df.index >= today - pd.Timedelta(days=WINDOW_D)) & (df.index < today)])
    if roll is None:
        return {"use": False, "why": "not enough buoy data"}
    se_s = se_p = 0.0
    n = 0
    for k in range(HOLD_D, 0, -1):
        d0 = today - pd.Timedelta(days=k)
        c = e3_fit(df[(df.index >= d0 - pd.Timedelta(days=WINDOW_D)) & (df.index < d0)])
        day = df[(df.index >= d0) & (df.index < d0 + pd.Timedelta(days=1))].dropna(subset=["obs_hs", "ec_hs"])
        if c is None or day.empty:
            continue
        ps = e3_pred(day, static)
        pp = SHRINK * e3_pred(day, c) + (1 - SHRINK) * ps
        se_s += float(((ps - day.obs_hs) ** 2).sum())
        se_p += float(((pp - day.obs_hs) ** 2).sum())
        n += len(day)
    if n < 24 * 7:
        return {"use": False, "rolling": roll, "why": "not enough held-out hours"}
    r_s, r_p = math.sqrt(se_s / n), math.sqrt(se_p / n)
    return {"use": r_p < r_s, "rolling": roll, "shrink": SHRINK, "heldOutHours": n,
            "heldOutRmseM": {"static": round(r_s, 3), "policy": round(r_p, 3)}}


def lead_scores(conn: sqlite3.Connection, frames: dict[str, pd.DataFrame], static: dict,
                since: datetime) -> dict:
    """RMSE (m) by lead bucket of archived runs at the buoys: E3 and E3 + F1."""
    from .forecast import buoy_factor, BUOY_ADJ_CLIP
    try:
        q = pd.read_sql_query(
            "SELECT point, kind, run_created, valid_ts, lead_h, hs FROM surf_runs "
            "WHERE point LIKE 'BP%' AND valid_ts >= ?", conn, params=(since.strftime("%Y-%m-%dT%H:%M"),))
    except Exception:  # noqa: BLE001 — table missing on a fresh DB
        return {}
    if q.empty:
        return {}
    q["valid"] = pd.to_datetime(q.valid_ts, utc=True).dt.floor("1h")
    q["run"] = pd.to_datetime(q.run_created, utc=True)
    out: dict = {"e3": {}, "e3_f1": {}}
    acc = {m: {b: [0.0, 0] for b in LEAD_BUCKETS} for m in out}
    for site, df in frames.items():
        c = static.get(site)
        if c is None or df.empty:
            continue
        s = q[q.point == f"BP{site}"]
        ec = s[s.kind == "ecmwf_fc"].sort_values("run")
        ww = s[s.kind == "forecast"].sort_values("run")
        if ec.empty:
            continue
        # Pair each ECMWF run with the latest WW3 run created no later than 6 h after it.
        runs_ww = ww.run.drop_duplicates().sort_values()
        lr = np.log(df.obs_hs / e3_pred(df, c))
        for run, g in ec.groupby("run"):
            wr = runs_ww[runs_ww <= run + pd.Timedelta(hours=6)]
            wv = ww[ww.run == wr.iloc[-1]].set_index("valid").hs if len(wr) else pd.Series(dtype=float)
            g = g.set_index("valid")
            f = pd.DataFrame({"ec_hs": g.hs, "ww_hs": wv.reindex(g.index), "lead": g.lead_h})
            f["obs"] = df.obs_hs.reindex(f.index)
            f = f.dropna(subset=["obs", "ec_hs"])
            if f.empty:
                continue
            p = e3_pred(f, c)
            win = lr[(lr.index >= run - pd.Timedelta(hours=7)) & (lr.index <= run - pd.Timedelta(hours=1))].dropna()
            r0 = float(np.clip(win.mean(), -BUOY_ADJ_CLIP, BUOY_ADJ_CLIP)) if len(win) >= 3 else None
            p1 = p * np.array([buoy_factor(r0, L) for L in f.lead])
            for b in LEAD_BUCKETS:
                m = (f.lead >= b[0]) & (f.lead < b[1])
                for name, pr in (("e3", p), ("e3_f1", p1)):
                    acc[name][b][0] += float(((pr[m] - f.obs[m]) ** 2).sum())
                    acc[name][b][1] += int(m.sum())
    for name in out:
        for b, (sse, n) in acc[name].items():
            if n >= 24:
                out[name][f"{b[0]}-{b[1] - 1}h"] = {"rmseM": round(math.sqrt(sse / n), 3), "n": n}
    return out if any(out.values()) else {}


# ── 5. head-to-head vs Surfline (owner only) ───────────────────────────────

def fetch_surf_log(token: str | None = None) -> list[dict] | None:
    """Owner's surf log rows from the analytics Worker, or None without a token."""
    import requests
    token = token or os.environ.get("ADMIN_INGEST_TOKEN")
    if not token:
        return None
    r = requests.get(SURF_LOG_URL, headers={"Authorization": f"Bearer {token}", "User-Agent": C.UA}, timeout=30)
    r.raise_for_status()
    return r.json().get("rows", [])


def _log_time(row: dict) -> datetime:
    from .obscheck import PT
    tm = (row.get("time") or "").strip() or "08:00"
    return datetime.fromisoformat(f"{row['day']}T{tm}").replace(tzinfo=PT).astimezone(timezone.utc)


def _mid(lo, hi):
    if lo is None:
        return None
    return (float(lo) + float(hi if hi is not None else lo)) / 2


def head_to_head(rows: list[dict], conn: sqlite3.Connection, face_fn=None) -> dict:
    """Score Surftracker and Surfline on the owner's rows that have an observed height.

    Ours = the archived forecast for that hour from the same horizon as the Surfline
    call (same-day -> day 1, day-before -> day 2, 2+ days -> day 3), else the closest
    archived day, else our nowcast face (marked). Surfline = the middle of its range."""
    from .obscheck import our_face
    face_fn = face_fn or our_face
    want = {"same-day": "d1", "day-before": "d2", "2+ days": "d3"}
    out_rows, pairs_ours, pairs_sl, ours_all = [], [], [], []
    for r in rows:
        obs = _mid(r.get("obs_lo"), r.get("obs_hi"))
        sl = _mid(r.get("sl_lo"), r.get("sl_hi"))
        try:
            t = _log_time(r)
        except (KeyError, ValueError):
            continue
        fc = archived_forecasts(conn, r["spot"], t)
        k = want.get(r.get("sl_when") or "", "d1")
        ours, kind = None, None
        if fc:
            k = k if k in fc else min(fc, key=lambda d: abs(int(d[1:]) - int(k[1:])))
            ours, kind = fc[k], k
        elif obs is not None:
            try:
                f = face_fn(r["spot"], t)
            except Exception:  # noqa: BLE001
                f = None
            if f:
                ours, kind = round(f["ft"], 1), "nowcast"
        out_rows.append({"day": r["day"], "time": r.get("time") or "", "spot": r["spot"], "obs": obs, "surfline": sl,
                         "slWhen": r.get("sl_when") or "", "ours": ours, "oursFrom": kind, "note": r.get("note") or ""})
        if obs is None or ours is None:
            continue
        ours_all.append((ours, obs))
        if sl is not None:
            pairs_ours.append((ours, obs))
            pairs_sl.append((sl, obs))
    return {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="minutes"),
            "rows": out_rows[:200],
            "paired": {"n": len(pairs_ours), "surftracker": _stats(pairs_ours), "surfline": _stats(pairs_sl)},
            "surftrackerAllObserved": _stats(ours_all)}


def write_admin_h2h(h2h: dict, path: Path | None = None) -> bool:
    """Add the comparison to build/admin.json (owner-only payload). False if absent."""
    path = path or ADMIN_JSON
    if not path.exists():
        return False
    body = json.loads(path.read_text(encoding="utf-8"))
    body.setdefault("ADMIN", {})["surfH2H"] = h2h
    path.write_text(json.dumps(body), encoding="utf-8")
    return True


# ── main ────────────────────────────────────────────────────────────────────

def run(steps: set[str], now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    t_start = time.monotonic()
    report: dict = {"generatedAt": now.isoformat(timespec="seconds")}
    conn = sqlite3.connect(DB)
    conn.executescript(FCST_DDL)

    def step(name, fn):
        if name not in steps:
            return None
        if time.monotonic() - t_start > BUDGET_S:
            report[name] = {"skipped": "time budget"}
            return None
        try:
            res = fn()
            report[name] = res if isinstance(res, dict) else {"ok": res}
            return res
        except Exception as e:  # noqa: BLE001 — never fail the scrape
            log.exception("surf daily %s failed", name)
            report[name] = {"error": str(e)[:200]}
            return None

    step("archive", lambda: {"rows": archive_forecast(conn, json.loads(SURF_JSON.read_text(encoding="utf-8")))})
    step("observed", lambda: score_observations(conn))

    from .forecast import CAL
    static = {s: CAL["sites"][s] for s in SITES if s in CAL.get("sites", {})}
    frames: dict[str, pd.DataFrame] = {}
    if steps & {"buoys", "refit"}:
        since = now - timedelta(days=WINDOW_D + HOLD_D + 2)
        for s in SITES:
            try:
                frames[s] = site_frame(s, since)
            except Exception as e:  # noqa: BLE001
                log.warning("buoy %s: %s", s, e)
    step("buoys", lambda: lead_scores(conn, frames, static, now - timedelta(days=SCORE_DAYS)))

    def refit():
        out = {"method": f"F2: per buoy, E3 refit on the last {WINDOW_D} days; applied as {SHRINK:g} rolling + "
                         f"{1 - SHRINK:g} static where it beat static on the last {HOLD_D} held-out days",
               "fitAt": now.isoformat(timespec="minutes"), "sites": {}}
        for s, df in frames.items():
            if s in static:
                out["sites"][s] = refit_site(df, static[s], now)
        ROLL_OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
        return {s: v.get("use") for s, v in out["sites"].items()}
    step("refit", refit)

    def h2h():
        rows = fetch_surf_log()
        if rows is None:
            return {"skipped": "no ADMIN_INGEST_TOKEN"}
        res = head_to_head(rows, conn)
        return {"rows": len(rows), "paired": res["paired"]["n"], "written": write_admin_h2h(res)}
    step("h2h", h2h)

    scored = json.loads(SCORED.read_text(encoding="utf-8")) if SCORED.exists() else {}
    verify = {"generatedAt": report["generatedAt"], "scorecard": scorecard(scored) if scored else None,
              "buoyLeadRmseM": report.get("buoys") if isinstance(report.get("buoys"), dict) and
              "error" not in report["buoys"] else None}
    VERIFY_OUT.write_text(json.dumps(verify, indent=1), encoding="utf-8")
    conn.execute("INSERT OR REPLACE INTO surf_daily VALUES (?,?,?,?)",
                 (now.strftime("%Y-%m-%d"), "report", "all", json.dumps(report)))
    conn.commit()
    conn.close()
    report["seconds"] = round(time.monotonic() - t_start, 1)
    return report


def main(argv=None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--steps", default="archive,observed,buoys,refit,h2h")
    a = ap.parse_args(argv)
    print(json.dumps(run(set(a.steps.split(","))), indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
