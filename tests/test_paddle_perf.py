"""src/paddle/perf.py: pace model, backtest gate and predictions; pg_startlist matching."""
from __future__ import annotations

import json
import math

from src.paddle import course as CO
from src.paddle import perf as PF
from src.paddle.sources import pg_startlist as SL

PERF = json.loads(PF.OUT.read_text(encoding="utf-8"))


def _obs(p, k, date, miles, secs, cls="stock", tail=None):
    return {"p": p, "k": k, "course": k.split("-")[0] + "|main", "date": date, "miles": miles, "secs": secs,
            "y": math.log(secs / miles), "cls": cls, "tail": tail}


def test_fit_separates_paddler_ability_from_a_slow_day():
    obs = []
    for i, day in enumerate(["2025-01-01", "2025-02-01", "2025-03-01", "2025-04-01"]):
        slow = 1.2 if i == 2 else 1.0                      # one slow race for everyone
        for p, base in (("fast", 600), ("mid", 720), ("slow", 840)):
            obs.append(_obs(p, f"r{i}-main|main", day, 6, 6 * base * slow))
    m = PF.fit(obs, "2025-05-01")
    assert m["a"]["fast"] < m["a"]["mid"] < m["a"]["slow"]
    e = {k.split("|")[0]: v for k, v in m["e"].items()}
    assert e["r2-main"] - e["r1-main"] > math.log(1.15)    # the slow day is the race's, not the paddlers'


def test_tailwind_component_signs():
    leg = {"miles": 1, "bearing": 0, "windKt": 10}
    assert PF.tail_kt({"legs": [dict(leg, windFrom=180)]}) == 10.0      # wind from the south, heading north
    assert PF.tail_kt({"legs": [dict(leg, windFrom=0)]}) == -10.0


def test_published_model_beats_the_baseline_and_is_calibrated():
    b = PERF["backtest"]
    assert PERF["ship"] is True
    assert b["timeErrPct"]["model"] < b["timeErrPct"]["baseline"]
    assert b["placeErr"]["model"] <= b["placeErr"]["baseline"]
    assert 75 <= b["coverage80"] <= 92 and 75 <= b["placeCoverage"] <= 95   # out-of-sample 80% bands
    assert b["n"] > 1000
    assert all(len(v["field"]) >= 0 and v["size"] > 0 for v in PERF["upcoming"].values())


def test_predicted_time_range_is_ordered_and_in_a_sane_pace():
    for k, u in PERF["upcoming"].items():
        for pid in u["field"][:3]:
            a, n, cls = PERF["a"][pid]
            y = a + PERF["c"].get(cls, 0) + u["base"] + u["wind"]
            secs = math.exp(y) * u["miles"]
            q = PERF["backtest"]["q"]["few" if n <= 2 else "more"]
            lo, hi = secs * math.exp(q["lo"]), secs * math.exp(q["hi"])
            assert lo < secs < hi
            assert 1.0 < u["miles"] / (secs / 3600) < 9.0, (k, pid)


def test_start_list_keeps_only_prone_and_known_ids(monkeypatch):
    assert SL.is_prone("Prone 14'") and SL.is_prone("Prone Stock") and not SL.is_prone("OC1") and not SL.is_prone("SUP 14'")
    race = {"id": "x-2027", "paddleguru": "https://paddleguru.com/races/X2027",
            "distances": [{"id": "long", "label": "Long course", "miles": 9, "courseId": "a"},
                          {"id": "short", "label": "Short course", "miles": 4.5, "courseId": "b"}]}
    state = {"page-state": {"private-startlist?": False, "startlist": {"Short Course": {"entries": [
        {"athletes": [{"full-name": "Dave Price"}], "division": {"category": {"name": "Prone Stock"}}},
        {"athletes": [{"full-name": "Some One New"}], "division": {"category": {"name": "Prone 14'"}}},
        {"athletes": [{"full-name": "Oc Paddler"}], "division": {"category": {"name": "OC1"}}}]}}}}
    monkeypatch.setattr(SL, "polite_get", lambda url, max_age_s=0: "x")
    monkeypatch.setattr(SL.PG, "state", lambda h: state)
    out = SL.read(race, {"dave-price"})
    assert out["x-2027|short"]["known"] == ["dave-price"] and out["x-2027|short"]["others"] == 1
    saved = json.loads((CO.ROOT / "data/paddle/startlists.json").read_text(encoding="utf-8"))
    assert all(set(v) == {"known", "others", "checked", "source"} for k, v in saved.items() if not k.startswith("_"))  # no names


def test_plain_number_helpers():
    import subprocess, json
    js = (CO.ROOT / "web/paddle-paddlers.jsx").read_text(encoding="utf-8")
    start = js.index("function ppSecs(")
    end = js.index("function ppPct(")
    probe = js[start:end] + "\nconsole.log(JSON.stringify([ppPace5(703), ppPace5(707.6), ppRange(3169, 4234), ppRange(2423, 3237), ppRange(6347, 8480)]));"
    out = subprocess.run(["node", "-e", _strip_jsx(probe)], capture_output=True, text=True, check=True, encoding="utf-8").stdout
    assert json.loads(out) == ["11:45", "11:50", "53 min–1:11", "40–54 min", "1:46–2:21"]


def _strip_jsx(src):
    # PpTrendTag is JSX; the number helpers above it are plain JS
    i = src.index("function PpTrendTag(")
    j = src.index("\n}\n", i) + 3
    return src[:i] + src[j:]


def test_paddler_page_and_race_page_show_ranges_and_the_typical_miss():
    src = (CO.ROOT / "web/paddle-paddlers.jsx").read_text(encoding="utf-8")
    # most likely time, then a plain range (no seconds on long races), places, one "rough guess" cue;
    # past times on the same race for paddlers who have done it; the backtest behind "How accurate?"
    assert "<b>~{mid}</b>" in src and "ppRange(p.lo, p.hi)" in src and "ppOrd(p.pLo) + '–' + ppOrd(p.pHi)" in src
    assert "Your times here: " in src and "u.hist" in src and "u.bias" in src
    assert "rough guess" in src and "few: me[1] <= 2" in src
    assert "Typical miss ±" in src and "<summary>How accurate?</summary>" in src and "perf.ship" in src
    assert "Predict my race" in src and "PpPredictBox" in (CO.ROOT / "web/paddle-races.jsx").read_text(encoding="utf-8")


def test_distance_effect_stays_zero_while_every_edition_is_one_series_at_one_distance():
    # the early backtest years are all Catalina Classics (32 mi): distance can't be told apart from
    # the series level, so beta must not take an arbitrary value (it once predicted a 4.5 mi race at 12 s)
    eds = [{"e": 0.1 * i, "x": math.log(32 / 6), "tail": None, "course": "catalina|main"} for i in range(8)]
    beta, gamma, lvl = PF._regress(eds)
    assert abs(beta) < 1e-3 and abs(gamma) < 1e-3
    assert abs(lvl["catalina"] - 0.35) < 1e-2
