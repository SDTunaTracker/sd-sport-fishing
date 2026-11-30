"""Surftracker written report: facts, template writer, fact checker, Claude path."""
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from src.surf import report as R

NOW = datetime(2026, 11, 27, 14, 0, tzinfo=timezone.utc)      # Fri 6 AM PST


def _hours(face, sets, wind_kt, wind_from=90, tp=15.0, dp=265, days=6):
    out = []
    t0 = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc)
    for i in range(days * 8):
        t = t0 + timedelta(hours=3 * i)
        loc_h = (t.hour - 8) % 24
        out.append({"t": t.isoformat(timespec="minutes"), "faceFt": list(face), "faceMidFt": sum(face) / 2,
                    "setsFt": sets, "hsM": 1.0, "tpS": tp, "dpDeg": dp, "windKt": wind_kt if loc_h < 11 else wind_kt + 8,
                    "windFrom": wind_from if loc_h < 11 else 270, "windGustKt": wind_kt + 4, "tideFt": 3.0,
                    "conf": "high" if i < 16 else "medium" if i < 40 else "low",
                    "score": 3.2 if loc_h < 11 else 2.0, "label": "FAIR" if loc_h < 11 else "POOR–FAIR",
                    "windType": "offshore" if loc_h < 11 else "onshore"})
    return out


def surf_payload(face=(3, 5), sets=6, wind=3):
    breaks = []
    for bid, name, lat in (("oceanside-pier", "Oceanside Pier", 33.19), ("swamis", "Swamis", 33.03),
                           ("blacks", "Blacks", 32.88), ("ocean-beach", "Ocean Beach Pier", 32.75),
                           ("imperial-beach", "Imperial Beach Pier", 32.58)):
        breaks.append({"id": bid, "name": name, "lat": lat, "lon": -117.3, "type": "beach",
                       "hours": _hours(face, sets, wind)})
    sun = []
    for d in range(8):
        day = datetime(2026, 11, 26, tzinfo=timezone.utc) + timedelta(days=d)
        sun.append({"date": day.date().isoformat(),
                    "firstLight": (day + timedelta(hours=14, minutes=2)).isoformat(timespec="minutes"),
                    "sunrise": (day + timedelta(hours=14, minutes=29)).isoformat(timespec="minutes"),
                    "sunset": (day + timedelta(hours=24, minutes=44)).isoformat(timespec="minutes"),
                    "lastLight": (day + timedelta(hours=25, minutes=10)).isoformat(timespec="minutes")})
    return {
        "generatedAt": NOW.isoformat(timespec="minutes"), "breaks": breaks, "sun": sun,
        "tides": {"hilo": [{"t": "2026-11-27T18:03+00:00", "ft": 6.4, "type": "H"},
                           {"t": "2026-11-28T01:41+00:00", "ft": -1.1, "type": "L"},
                           {"t": "2026-11-28T08:37+00:00", "ft": 3.6, "type": "H"}]},
        "waterTemp": {"station": "201", "t": NOW.isoformat(timespec="minutes"), "f": 64},
        "buoys": {"191": {"t": NOW.isoformat(timespec="minutes"), "hsFt": 7.3, "tpS": 14.3, "dpDeg": 263}},
        "nwsAlerts": [{"event": "Beach Hazards Statement", "until": "2026-11-28T16:00:00-08:00"}],
        "nws": {"periods": [{"ripRisk": "High"}]},
    }


def test_facts_come_from_data():
    f = R.facts(surf_payload(), None, NOW)
    t = f["today"]
    assert f["reportDay"] == "Friday" and f["covers"] == "morning"
    assert t["size"]["typicalFaceFt"] == [3, 5] and t["size"]["biggestSetsFt"] == 6
    assert t["waterTempF"] == 64 and t["wetsuit"] == "3/2 fullsuit"
    assert t["swell"]["buoy"]["swellFt"] == 7.3 and t["swell"]["periodS"] == 15
    assert [r["region"] for r in f["regions"]] == R.REGION_NAMES
    assert t["wind"]["morning"]["type"] == "offshore"
    assert f["nws"]["alerts"][0]["until"] == "Saturday 4 PM"
    assert 1 <= len(f["outlook"]) <= R.OUTLOOK_DAYS


def test_template_passes_its_own_fact_check():
    f = R.facts(surf_payload(), None, NOW)
    rep = R.template(f)
    assert R.check(rep, f) == []
    assert "3–5 ft" in rep["today"] and "sets to 6 ft" in rep["today"]
    assert "64°F" in rep["today"] and "tide" in rep["today"].lower()
    assert rep["paddle"]


def test_flat_day_template():
    f = R.facts(surf_payload(face=(0, 1), sets=1, wind=2), None, NOW)
    rep = R.template(f)
    assert "flat to 1 ft" in rep["today"]
    assert R.check(rep, f) == []


@pytest.mark.parametrize("bad, why", [
    ("Most spots 4–7 ft this morning.", "range"),                   # invented height range
    ("Sets to 9 ft at Blacks.", "sets"),                             # sets value not in data
    ("Most spots run 3–5 ft with sets to 5 ft.", "sets"),            # face top used as sets
    ("A 7.3 ft long-period west swell is running.", "swell"),        # buoy swell fine...
    ("Expect 3–5 ft west swell all day.", "calls a surf height swell"),
    ("Offshore 12 kt early.", "kt"),
    ("High tide at 9:15 AM.", "time"),
    ("A south swell fills in.", "direction"),
    ("Lines are stacking, we saw it on the cams!", "banned"),
    ("Water is 70°F.", "°F"),
])
def test_check_rejects_invented_facts(bad, why):
    f = R.facts(surf_payload(), None, NOW)
    rep = R.template(f)
    rep["today"] = rep["today"] + " " + bad
    probs = R.check(rep, f)
    if why == "swell":
        assert not any("7.3" in p for p in probs)      # labelled buoy swell height is allowed
    else:
        assert probs, bad


def test_check_requires_the_essentials():
    f = R.facts(surf_payload(), None, NOW)
    rep = R.template(f)
    rep["today"] = "Most spots run 3–5 ft."
    probs = " ".join(R.check(rep, f))
    for need in ("tide", "wind", "swell", "water"):
        assert need in probs


def _fake_client(*texts, raise_exc=None):
    calls = []

    class Msgs:
        def create(self, **kw):
            calls.append(kw)
            if raise_exc:
                raise raise_exc
            text = texts[min(len(calls), len(texts)) - 1]
            return SimpleNamespace(stop_reason="end_turn", usage=SimpleNamespace(input_tokens=5000, output_tokens=900),
                                   content=[SimpleNamespace(type="text", text=text)])
    return SimpleNamespace(messages=Msgs()), calls


def test_claude_path_accepts_a_clean_draft():
    f = R.facts(surf_payload(), None, NOW)
    good = json.dumps(R.template(f))
    client, calls = _fake_client(good)
    out = R.write_report(f, client=client)
    assert out["engine"] == R.MODEL and out["tries"] == 1
    kw = calls[0]
    assert kw["model"] == "claude-haiku-5-5"
    assert kw["output_config"]["format"]["type"] == "json_schema"
    assert "FACTS" in kw["messages"][0]["content"]


def test_claude_path_retries_then_falls_back():
    f = R.facts(surf_payload(), None, NOW)
    bad = R.template(f)
    bad["today"] += " Sets to 12 ft at Blacks."
    good = R.template(f)
    client, calls = _fake_client(json.dumps(bad), json.dumps(good))
    out = R.write_report(f, client=client)
    assert out["engine"] == R.MODEL and out["tries"] == 2
    assert "fact check" in calls[1]["messages"][0]["content"]

    client, calls = _fake_client(json.dumps(bad), json.dumps(bad))
    out = R.write_report(f, client=client)
    assert out["engine"] == "template" and out["tries"] == 2 and out["rejected"]
    assert R.check({k: out[k] for k in ("headline", "today", "outlook", "regions", "paddle")}, f) == []


def test_api_failure_and_no_key_fall_back(monkeypatch):
    f = R.facts(surf_payload(), None, NOW)
    client, _ = _fake_client(raise_exc=RuntimeError("down"))
    assert R.write_report(f, client=client)["engine"] == "template"
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    out = R.write_report(f)
    assert out["engine"] == "template" and out["tries"] == 0


def test_build_and_due(tmp_path):
    rep = R.build(NOW, use_claude=False, surf=surf_payload(), spots=None)
    assert rep["engine"] == "template" and rep["note"].startswith("Auto-written")
    assert R.due(None, surf_payload(), NOW)
    assert R.due(rep, surf_payload(), NOW + timedelta(hours=R.REFRESH_H))


def test_tide_direction_body_size_and_paddle_order():
    f = R.facts(surf_payload(), None, NOW)
    t = f["today"]
    assert t["tideTrend"] == {"morning": "rising, then falling (on the drop) after the high",  # 10:03 AM high
                              "afternoon": "falling (on the drop)"}
    assert t["size"]["feel"] == "chest to shoulder"                  # middle of 3–5 ft, as the page's sfBand
    rep = R.template(f)
    assert R.check(dict(rep, today=rep["today"] + " Head high sets."), f)
    assert not R.check(dict(rep, today=rep["today"] + " Chest to shoulder high, cleaner on the drop."), f)
    f2 = dict(f, today=dict(t, tideTrend={"afternoon": "falling (on the drop)"}))
    assert R.check(dict(rep, today=rep["today"] + " Best on the push."), f2)
    p = f["paddle"]
    assert p["calmest"]["kt"] == 3 and p["windRisesTo"]["kt"] == 11
    order = [R.WEEKDAYS.index(p[k]["day"]) * 24 + int(p[k]["around"].split()[0]) % 12
             + (12 if "PM" in p[k]["around"] or p[k]["around"] == "noon" else 0) for k in ("calmest", "windRisesTo")]
    assert order[0] < order[1]


def test_outlook_and_region_ranges_are_scoped():
    f = R.facts(surf_payload(), None, NOW)
    day = f["outlook"][0]
    day.update(typicalFaceFt=[5, 8], biggestFaceFt=[6, 9])
    rep = R.template(f)
    assert R.check(rep, f) == []
    bad = dict(rep, outlook=f"{day['day']} builds to 3–5 ft. " + rep["outlook"])
    assert any("outlook " + day["day"] in p for p in R.check(bad, f))
    regs = [dict(r) for r in rep["regions"]]
    f["regions"][0].update(typicalFaceFt=[1, 2], biggestFaceFt=[1, 2])
    f["regions"][0]["best"]["faceFt"] = [1, 2]
    regs[0]["line"] = "Most spots run 3–5 ft."
    assert any("region North County" in p for p in R.check(dict(rep, regions=regs), f))


# ── Stormsurf second opinion (facts only) ───────────────────────────────────
# A synthetic page in Stormsurf's layout (our own made-up numbers, not their text).

from src.surf import stormsurf as SS                                    # noqa: E402

SS_HTML = """<html><body><td>Updated:</font><br>Thursday, November 26, 2026 4:00 PM</td>
<p>Small Test Gale</p>
<p>North CA: Rough data suggest swell arrival on Sun (11/29) building to 6.1 ft @ 14 secs (8.0 ft). Swell Direction: 285 degrees</p>
<p>Southern CA: Rough data suggest swell arrival on Mon (11/30) building to 3.9 ft @ 14-15 secs in the afternoon (5.0 ft).
Swell fading Tues AM (12/1) from 3.1 ft @ 13 secs early (4.0 ft). Swell Direction: 290 degrees</p>
<p>California Nearshore Forecast</p>
<ul><li><font>Sat AM (11/28) light winds for North CA. In the afternoon west winds 10-15 kts for Central and Southern CA.</font> <li><font>Sun AM (11/29) north winds 20 kts for North CA and northeast 5 kts for Southern CA. In the afternoon variable south of the Golden Gate.</font></ul>
<p>Sierra Snow Forecast: Mon AM (11/30) south winds 40 kts for Southern CA.</p>
</body></html>"""


def _ss_block():
    return {"status": "ok", "fetchedOn": "2026-11-26", "data": SS.extract(SS_HTML, NOW)}


def test_stormsurf_extract_keeps_socal_numbers_only():
    d = SS.extract(SS_HTML, NOW)
    assert d["updated"].startswith("2026-11-26T16:00")
    (sw,) = d["swells"]                                     # the North CA line is ignored
    assert sw["fromDeg"] == [290] and sw["fromDir"] == ["WNW"]
    arr, fade = sw["events"]
    assert (arr["event"], arr["day"], arr["part"], arr["swellFt"], arr["periodS"]) == \
        ("arrives", "Monday", "afternoon", 3.9, [14, 15])
    assert (fade["event"], fade["day"], fade["part"]) == ("fading", "Tuesday", "morning")
    assert [(w["day"], w["part"], w.get("from"), w["kt"]) for w in d["wind"]] == \
        [("Saturday", "afternoon", "W", [10, 15]), ("Sunday", "morning", "NE", [5, 5])]
    assert "Rough data" not in json.dumps(d)                # no prose kept


def test_stormsurf_vs_our_model_timing():
    outlook = [{"day": "Saturday"}, {"day": "Sunday", "trend": "building"}, {"day": "Monday"}]
    f = SS.facts(_ss_block(), NOW, "Friday", outlook)
    assert f["swells"][0]["vsOurModel"] == "a day later than our model"
    f = SS.facts(_ss_block(), NOW, "Friday", [{"day": "Saturday"}, {"day": "Sunday"}, {"day": "Monday", "newSwell": True}])
    assert f["swells"][0]["vsOurModel"] == "same day as our model"
    assert SS.facts(_ss_block(), NOW + timedelta(days=5), "Wednesday", []) is None     # too old
    assert SS.facts({"status": "blocked"}, NOW, "Friday", outlook) is None


def test_stormsurf_in_facts_template_and_credit():
    f = R.facts(surf_payload(), None, NOW, ss_block=_ss_block())
    ss = f["stormsurf"]
    assert ss["updated"] == "Thursday 4:00 PM" and ss["swells"][0]["vsOurModel"]
    rep = R.template(f)
    assert "Stormsurf has a WNW swell arriving Monday afternoon with 3.9 ft of swell at 14–15 s" in rep["outlook"]
    assert R.check(rep, f) == []
    no_ss = rep["outlook"][:rep["outlook"].index(" Stormsurf")]       # a disagreement must be said
    assert any("Stormsurf differs" in p for p in R.check(dict(rep, outlook=no_ss), f))
    out = R.build(NOW, use_claude=False, surf=surf_payload(), spots=None, ss_block=_ss_block())
    assert out["credit"]["name"] == "Stormsurf" and out["stormsurf"]["status"] == "ok"
    plain = R.build(NOW, use_claude=False, surf=surf_payload(), spots=None)
    assert "credit" not in plain and "Stormsurf" not in plain["outlook"]
    assert R.facts(surf_payload(), None, NOW, ss_block={"status": "ok", "data": {"oops": 1}}).get("stormsurf") is None


@pytest.mark.parametrize("bad", [
    "Stormsurf has the WNW swell arriving Tuesday afternoon.",           # arrival day wrong
    "Stormsurf has 6 ft of swell at 14 s on Monday.",                    # height not theirs
    "Stormsurf expects the swell Monday evening.",                       # part of day wrong
    "Stormsurf has the WNW swell Monday, a day later than our model.",   # timing vs ours wrong
    "Stormsurf has the swell from the south Monday.",                    # direction wrong
    "Stormsurf has a bigger swell than our model on Monday.",            # size comparison
    "Stormsurf has 3.9 ft Monday afternoon.",                            # swell as surf size
    "Stormsurf has 3–5 ft of swell Monday.",                             # our range credited to them
])
def test_check_rejects_false_stormsurf_claims(bad):
    f = R.facts(surf_payload(), None, NOW, ss_block=_ss_block())
    rep = R.template(f)
    assert R.check(dict(rep, outlook=rep["outlook"] + " " + bad), f), bad


def test_stormsurf_numbers_need_the_credit_and_the_facts():
    f = R.facts(surf_payload(), None, NOW, ss_block=_ss_block())
    rep = R.template(f)
    # their numbers without crediting them
    assert R.check(dict(rep, outlook=rep["outlook"] + " A WNW swell arrives Monday with 3.9 ft of swell at 14–15 s."), f)
    # credit in a region line or headline
    regs = [dict(r) for r in rep["regions"]]
    regs[0]["line"] += " Stormsurf agrees."
    assert R.check(dict(rep, regions=regs), f)
    # a true claim is fine
    ok = " Stormsurf has west wind 10–15 kt Saturday afternoon."
    assert R.check(dict(rep, outlook=rep["outlook"] + ok), f) == []
    # no Stormsurf facts: no mention at all
    f0 = R.facts(surf_payload(), None, NOW)
    rep0 = R.template(f0)
    assert R.check(dict(rep0, outlook=rep0["outlook"] + " Stormsurf agrees."), f0)


class _Resp:
    def __init__(self, code, text=""):
        self.status_code, self.text = code, text


def _fake_get(monkeypatch, *responses):
    calls = []
    import requests

    def get(url, headers=None, timeout=None):
        calls.append(url)
        r = responses[min(len(calls), len(responses)) - 1]
        if isinstance(r, Exception):
            raise r
        return r
    monkeypatch.setattr(requests, "get", get)
    return calls


def test_stormsurf_fetch_is_polite(monkeypatch):
    ok_robots = _Resp(200, "User-agent: ZumBot\nDisallow: /\n")
    calls = _fake_get(monkeypatch, ok_robots, _Resp(200, SS_HTML))
    b = SS.get(NOW, None)
    assert b["status"] == "ok" and calls == [SS.ROBOTS, SS.URL]       # two requests
    calls.clear()
    assert SS.get(NOW + timedelta(hours=5), {"stormsurf": b}) == b and calls == []   # once a day
    # robots.txt says no -> stop, and stay stopped
    calls = _fake_get(monkeypatch, _Resp(200, "User-agent: *\nDisallow: /page2/\n"))
    b = SS.get(NOW, None)
    assert b["status"] == "disallowed" and calls == [SS.ROBOTS]
    calls.clear()
    assert SS.get(NOW + timedelta(days=3), {"stormsurf": b})["status"] == "disallowed" and calls == []
    # 403 -> blocked for good
    calls = _fake_get(monkeypatch, ok_robots, _Resp(403))
    b = SS.get(NOW, None)
    assert b["status"] == "blocked"
    calls.clear()
    assert SS.get(NOW + timedelta(days=2), {"stormsurf": b})["status"] == "blocked" and calls == []
    # server error / network error -> failed today, last good facts kept, retried tomorrow
    import requests
    good = {"status": "ok", "fetchedOn": "2026-11-26", "data": {"updated": "x"}}
    _fake_get(monkeypatch, ok_robots, _Resp(503))
    assert SS.get(NOW, {"stormsurf": good}) == {"status": "failed", "fetchedOn": "2026-11-27", "http": 503,
                                                "data": {"updated": "x"}}
    _fake_get(monkeypatch, requests.ConnectionError("down"))
    assert SS.get(NOW, None)["status"] == "failed"
    monkeypatch.setenv("SURF_STORMSURF", "0")
    assert SS.get(NOW, None) == {"status": "off"}


# ── paddle line: trend claims need facts, suggested spots must be OK launches ──

def _paddle_rep(f, extra):
    rep = R.template(f)
    return dict(rep, paddle=rep["paddle"] + " " + extra)


def test_paddle_facts_launches_and_trend():
    f = R.facts(surf_payload(), None, NOW)                      # 3–5 ft everywhere: no easy launch
    p = f["paddle"]
    assert p["oceanLaunches"] == [] and p["oceanOk"] is False
    assert p["surfTrend"] == {"day": "Saturday", "trend": "holding"}
    assert "Oceanside Pier" in f["_spotNames"]
    flat = R.facts(surf_payload(face=(0, 1), sets=1, wind=2), None, NOW)["paddle"]
    assert flat["oceanOk"] is True and len(flat["oceanLaunches"]) == 4


@pytest.mark.parametrize("extra", [
    "Wind picks up after that.",                                 # no windRisesTo
    "Expect the breeze to freshen by afternoon.",
    "It gets choppy later.",
])
def test_paddle_rejects_unsupported_wind_rise(extra):
    f = R.facts(surf_payload(), None, NOW)
    f["paddle"].pop("windRisesTo")
    rep = R.template(f)
    assert R.check(rep, f) == []
    assert any("windRisesTo" in x for x in R.check(dict(rep, paddle=rep["paddle"] + " " + extra), f)), extra
    f2 = R.facts(surf_payload(), None, NOW)                      # with the fact, the claim is fine
    assert R.check(_paddle_rep(f2, "Wind picks up after that."), f2) == []


def test_paddle_rejects_surf_trend_without_the_fact():
    f = R.facts(surf_payload(), None, NOW)                      # surfTrend: holding
    assert any("surfTrend" in x for x in R.check(_paddle_rep(f, "The surf builds Saturday."), f))
    assert any("surfTrend" in x for x in R.check(_paddle_rep(f, "Swell eases tomorrow."), f))
    f["paddle"]["surfTrend"]["trend"] = "building"
    assert R.check(_paddle_rep(f, "The surf builds Saturday."), f) == []
    assert not any("surfTrend" in x for x in R.check(_paddle_rep(f, "Rising tide on the push."), f))


@pytest.mark.parametrize("extra", [
    "Stick to the bays, or head to Oceanside Pier if you want the ocean.",   # contradiction
    "Imperial Beach Pier is the pick for an ocean launch.",
    "Ocean launches look fine early.",
])
def test_paddle_rejects_spots_not_ok(extra):
    f = R.facts(surf_payload(), None, NOW)                      # oceanLaunches empty
    assert any("oceanLaunches" in x for x in R.check(_paddle_rep(f, extra), f)), extra


def test_paddle_spot_rules_allow_ok_and_negated():
    f = R.facts(surf_payload(), None, NOW)
    assert R.check(_paddle_rep(f, "Skip Oceanside Pier today."), f) == []
    f = R.facts(surf_payload(face=(0, 1), sets=1, wind=2), None, NOW)
    rep = R.template(f)
    assert "Ocean launches look reasonable at" in rep["paddle"] and R.check(rep, f) == []
    f["paddle"]["oceanLaunches"] = ["Swamis"]
    assert R.check(_paddle_rep(f, "Swamis is an easy launch."), f) == []
    assert any("Blacks" in x for x in R.check(_paddle_rep(f, "Blacks is an easy launch too."), f))


def test_paddle_violation_retries_then_falls_back():
    f = R.facts(surf_payload(), None, NOW)
    good = R.template(f)
    bad = dict(good, paddle=good["paddle"] + " Or head to Blacks if you want the ocean.")
    client, calls = _fake_client(json.dumps(bad), json.dumps(good))
    out = R.write_report(f, client=client)
    assert out["engine"] == R.MODEL and out["tries"] == 2
    assert "oceanLaunches" in calls[1]["messages"][0]["content"]
    assert "_spotNames" not in calls[0]["messages"][0]["content"]          # checker-only key
    client, _ = _fake_client(json.dumps(bad), json.dumps(bad))
    out = R.write_report(f, client=client)
    assert out["engine"] == "template" and any("paddle" in x for x in out["rejected"])
    assert "Blacks" not in out["paddle"]
