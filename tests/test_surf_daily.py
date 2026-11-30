"""Once-a-day surf verification job (src/surf/daily.py) and the rolling calibration hook."""
import json
import sqlite3
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from src.surf import daily as Dl
from src.surf import forecast as F


def _surf(issued="2026-11-30T14:00+00:00"):
    return {"generatedAt": issued, "breaks": [{"id": "oceanside-pier", "hours": [
        {"t": "2026-12-01T14:00+00:00", "faceFt": [3, 5], "faceMidFt": 3.9, "hsM": 0.9, "tpS": 15.0,
         "dpDeg": 265, "conf": "high"},
        {"t": "2026-12-02T17:00+00:00", "faceFt": [4, 6], "faceMidFt": 5.0, "hsM": 1.1, "tpS": 16.0,
         "dpDeg": 266, "conf": "medium"}]}]}


def test_archive_forecast_is_idempotent_and_finds_hours_by_day(tmp_path):
    c = sqlite3.connect(tmp_path / "t.db")
    assert Dl.archive_forecast(c, _surf()) == 2
    Dl.archive_forecast(c, _surf())
    assert c.execute("SELECT COUNT(*) FROM surf_fcst").fetchone() == (2,)
    t = datetime(2026, 12, 1, 14, 20, tzinfo=timezone.utc)
    assert Dl.archived_forecasts(c, "oceanside-pier", t) == {"d2": 3.9}       # lead 24 h -> day 2
    assert Dl.archived_forecasts(c, "oceanside-pier", t + timedelta(hours=6)) == {}


def test_score_observations_fetches_each_row_once(tmp_path, monkeypatch):
    (tmp_path / "observations.csv").write_text(
        "date,time,location,surf_lo_ft,surf_hi_ft,surf_form,source\n2026-11-28,,Oceanside Pier,6,7,,owner\n",
        encoding="utf-8")
    monkeypatch.setattr(Dl, "OBS_DIR", tmp_path)
    monkeypatch.setattr(Dl, "SCORED", tmp_path / "scored.json")
    calls = []

    def face(brk, t):
        calls.append((brk, t))
        return {"ft": 4.0, "tp": 14.3}
    c = sqlite3.connect(tmp_path / "t.db")
    c.executescript(Dl.FCST_DDL)
    assert Dl.score_observations(c, face) == {"rows": 1, "new": 1}
    assert Dl.score_observations(c, face) == {"rows": 1, "new": 0}
    assert calls == [("oceanside-pier", datetime(2026, 11, 28, 16, 0, tzinfo=timezone.utc))]   # 08:00 PT default
    row = json.loads((tmp_path / "scored.json").read_text())["2026-11-28T16:00+00:00|oceanside-pier|owner"]
    assert row["ours"] == 4.0 and row["mid"] == 6.5


def test_scorecard_rows_and_forecast_days():
    rows = {str(i): {"ours": 8.0, "mid": 9.0, "nwsMid": 7.0, "fcst": {"d1": 8.5}} for i in range(12)}
    rows["x"] = {"ours": 4.0, "mid": 6.5}
    card = Dl.scorecard(rows)
    ours, nws = card["rows"]
    assert ours["who"] == "Surftracker" and ours["n"] == 13 and nws["n"] == 12
    assert ours["biasFt"] == round((12 * -1 - 2.5) / 13, 1) and nws["biasFt"] == -2.0
    assert card["byForecastDay"]["d1"] == {"n": 12, "biasFt": -0.5, "rmseFt": 0.5, "within1_5": 1.0}
    assert not any("forecast day" in s for s in card["notYet"])


def _frame(days=50, ratio_recent=1.0, seed=0):
    rng = np.random.default_rng(seed)
    idx = pd.date_range("2026-10-10", periods=24 * days, freq="1h", tz="UTC")
    ec = 1.0 + 0.3 * np.sin(np.arange(len(idx)) / 30) + 0.05 * rng.standard_normal(len(idx))
    ww = 0.7 * ec + 0.05 * rng.standard_normal(len(idx))
    obs = ec * np.where(np.arange(len(idx)) > 24 * (days - 45), ratio_recent, 1.0) + 0.02 * rng.standard_normal(len(idx))
    return pd.DataFrame({"obs_hs": obs, "ec_hs": ec, "ww_hs": ww}, index=idx)


def test_refit_uses_rolling_only_when_it_beats_static_on_held_out_days():
    static = {"a_ec": 1.0, "a_ww": 1.43, "w_ec": 1.0}
    today = datetime(2026, 11, 29, tzinfo=timezone.utc)
    drift = Dl.refit_site(_frame(ratio_recent=1.25), static, today)
    assert drift["use"] is True and drift["heldOutRmseM"]["policy"] < drift["heldOutRmseM"]["static"]
    assert abs(drift["rolling"]["a_ec"] * drift["rolling"]["w_ec"] + 0.7 * drift["rolling"]["a_ww"]
               * (1 - drift["rolling"]["w_ec"]) - 1.25) < 0.05
    steady = Dl.refit_site(_frame(ratio_recent=1.0), static, today)
    assert steady["heldOutHours"] >= 24 * 7
    assert Dl.refit_site(_frame(days=5), static, today)["use"] is False


def test_site_cal_matches_plain_blend_and_mixes_only_when_used(monkeypatch):
    c = F.CAL["sites"]["264"]
    plain = F.site_cal("264", rolling={})
    assert abs(F.blend_hs(1.0, 0.6, plain) - (c["w_ec"] * c["a_ec"] + (1 - c["w_ec"]) * c["a_ww"] * 0.6)) < 1e-9
    assert abs(F.blend_hs(1.0, None, plain) - c["a_ec"]) < 1e-9
    assert F.blend_hs(1.0, 0.6, plain) == F.blend_hs(1.0, 0.6, c)        # old-format dict still works
    roll = {"264": {"use": True, "shrink": 0.5, "rolling": {"a_ec": 2 * c["a_ec"], "a_ww": c["a_ww"], "w_ec": 1.0}}}
    mixed = F.site_cal("264", rolling=roll)
    assert abs(mixed["a_ec"] - 1.5 * c["a_ec"]) < 1e-9
    assert F.site_cal("264", rolling={"264": {**roll["264"], "use": False}}) == plain
    monkeypatch.setattr(F, "ROLLING_CAL_APPLY", False)
    monkeypatch.setattr(F, "_rolling_cal", lambda: roll)
    assert F.site_cal("264") == plain                                     # switch off: file ignored
    monkeypatch.setattr(F, "ROLLING_CAL_APPLY", True)
    assert F.site_cal("264") == mixed


def test_verification_reads_daily_scorecard(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "VERIFY_PATH", tmp_path / "missing.json")
    assert F.verification()["scorecard"] == F.VERIFICATION["scorecard"]
    card = {"truth": "x", "rows": [{"who": "Surftracker", "n": 56, "biasFt": -0.6, "rmseFt": 2.2, "within1_5": 0.61}],
            "notYet": []}
    lead = {"e3_f1": {"0-23h": {"rmseM": 0.1, "n": 900}, "48-71h": {"rmseM": 0.15, "n": 800}}}
    (tmp_path / "v.json").write_text(json.dumps({"generatedAt": "t", "scorecard": card, "buoyLeadRmseM": lead}))
    monkeypatch.setattr(F, "VERIFY_PATH", tmp_path / "v.json")
    v = F.verification()
    assert v["scorecard"] == card and v["observed"].startswith("56 observed") and "61%" in v["observed"]
    assert v["leadNote"] == "Last 30 days, archived runs: day 1 0.3 ft, day 3 0.5 ft."


def test_lead_scores_from_archived_runs():
    idx = pd.date_range("2026-11-27", periods=96, freq="1h", tz="UTC")
    df = pd.DataFrame({"obs_hs": 1.2, "ec_hs": 1.0, "ww_hs": 0.7}, index=idx)
    c = sqlite3.connect(":memory:")
    from src.surf.runs import DDL
    c.executescript(DDL)
    rows = []
    for k, hs in (("ecmwf_fc", 1.0), ("forecast", 0.7)):
        for h in range(30, 90):
            v = idx[h]
            rows.append(("BP264", k, "2026-11-28T06:00+00:00", v.strftime("%Y-%m-%dT%H:%M+00:00"), h - 30, hs, 14, 270))
    c.executemany("INSERT INTO surf_runs VALUES (?,?,?,?,?,?,?,?)", rows)
    static = {"264": {"a_ec": 1.0, "a_ww": 1.0 / 0.7, "w_ec": 0.5}}
    out = Dl.lead_scores(c, {"264": df}, static, datetime(2026, 11, 20, tzinfo=timezone.utc))
    assert out["e3"]["0-23h"]["rmseM"] == 0.2 and out["e3"]["0-23h"]["n"] == 24
    assert out["e3_f1"]["0-23h"]["rmseM"] < 0.2              # the live-buoy nudge pulls toward 1.2


def test_head_to_head_scores_both_on_the_same_observed_rows(tmp_path, monkeypatch):
    c = sqlite3.connect(tmp_path / "t.db")
    Dl.archive_forecast(c, {"generatedAt": "2026-11-27T15:00+00:00", "breaks": [{"id": "oceanside-pier", "hours": [
        {"t": "2026-11-28T16:00+00:00", "faceFt": [3, 5], "faceMidFt": 4.4}]}]})
    rows = [
        {"day": "2026-11-28", "time": "", "spot": "oceanside-pier", "obs_lo": 6, "obs_hi": 7, "sl_lo": 6, "sl_hi": 8,
         "sl_when": "day-before", "note": "overhead"},
        {"day": "2026-11-29", "time": "07:00", "spot": "swamis", "obs_lo": 3, "obs_hi": 4, "sl_lo": None, "sl_hi": None,
         "sl_when": "", "note": ""},
        {"day": "2026-11-30", "time": "", "spot": "blacks", "obs_lo": None, "obs_hi": None, "sl_lo": 4, "sl_hi": 5,
         "sl_when": "same-day", "note": ""},
    ]
    res = Dl.head_to_head(rows, c, face_fn=lambda brk, t: {"ft": 3.0})
    first = res["rows"][0]
    assert first["ours"] == 4.4 and first["oursFrom"] == "d2" and first["surfline"] == 7.0 and first["obs"] == 6.5
    assert res["rows"][1]["oursFrom"] == "nowcast"           # no archived forecast: nowcast, marked
    assert res["rows"][2]["ours"] is None                    # Surfline-only row: nothing to score yet
    p = res["paired"]
    assert p["n"] == 1 and p["surftracker"]["biasFt"] == -2.1 and p["surfline"]["biasFt"] == 0.5
    assert res["surftrackerAllObserved"]["n"] == 2
    out = tmp_path / "admin.json"
    assert Dl.write_admin_h2h(res, out) is False             # no admin payload this run: skip
    out.write_text(json.dumps({"ADMIN": {"dbStats": {}}, "META": {}}))
    assert Dl.write_admin_h2h(res, out) is True
    body = json.loads(out.read_text())
    assert body["ADMIN"]["surfH2H"]["paired"]["n"] == 1 and "dbStats" in body["ADMIN"]


def test_surf_log_needs_the_token(monkeypatch):
    monkeypatch.delenv("ADMIN_INGEST_TOKEN", raising=False)
    assert Dl.fetch_surf_log() is None
