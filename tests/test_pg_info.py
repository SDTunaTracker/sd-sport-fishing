"""src/paddle/sources/pg_info.py: race info from PaddleGuru / organiser pages -> race.info."""
from __future__ import annotations

import json
import re

from src.paddle import course as CO
from src.paddle.sources import pg_info as PI

RACES = json.loads(CO.RACES.read_text(encoding="utf-8"))
CUR = json.loads(PI.CURATED.read_text(encoding="utf-8"))


def _doc():
    return {"races": [{"id": "x-2027", "series": "x", "year": 2027, "date": None, "distances": [{"id": "main"}]}]}


def test_merge_fills_info_registration_and_organiser_only_from_given_data():
    doc = _doc()
    cur = {"x-2027": {"fees": [{"label": "Prone", "usd": 60}], "gear": ["Leash"], "weather": None,
                      "sources": {"registration": "https://paddleguru.com/races/X2027/registration"},
                      "top": {"organiser": "Club X", "registration": "https://paddleguru.com/races/X2027/registration"}}}
    facts = {"x-2027": {"slug": "X2027", "date": "2027-01-23", "regOpens": "2026-09-01", "regCloses": "2027-01-22"}}
    n = PI.merge(doc, cur, facts)
    r = doc["races"][0]
    assert n == {"races": 1, "fields": 3}
    assert r["date"] == "2027-01-23" and r["organiser"] == "Club X"
    assert r["info"]["registration"] == {"opens": "2026-09-01", "closes": "2027-01-22"}
    assert "weather" not in r["info"]                           # silent page → no field


def test_every_curated_group_cites_a_source_and_has_no_invented_keys():
    allowed = set(PI.INFO_KEYS) | {"top", "slug", "acceptDate"}
    for rid, c in CUR.items():
        if rid.startswith("_"):
            continue
        assert set(c) <= allowed, (rid, set(c) - allowed)
        src = c.get("sources") or {}
        assert src and all(re.match(r"https://", u) for u in src.values()), rid
        for f in c.get("fees") or []:
            assert isinstance(f["usd"], (int, float)) and f["label"]
        for s in c.get("starts") or []:
            assert re.fullmatch(r"\d\d:\d\d", s["time"]), (rid, s)


def test_published_races_carry_the_info():
    by = {r["id"]: r for r in RACES["races"]}
    for rid in CUR:
        if rid.startswith("_"):
            continue
        assert rid in by, rid
        assert by[rid].get("info"), rid
    cc = by["catalina-classic-2026"]["info"]
    assert cc["starts"][0]["time"] == "06:00" and "5:00 AM" in cc["checkIn"]


def test_race_page_shows_short_facts_and_hides_long_items_behind_a_tap():
    src = (CO.ROOT / "web/paddle-races.jsx").read_text(encoding="utf-8")
    assert "<PrFacts race={race} today={today}/>" in src and "<PrMore race={race}/>" in src
    assert '<details className="pr-more"' in src                     # schedule, rules, policy: tap to open
    for k in ("'Date'", "'Start'", "'Distance'", "'Fee'"):
        assert k.strip("'") in src
    assert "Register" in src and "Registration closed" in src


def test_race_dates_read_as_utc_days_registration_as_local(monkeypatch):
    # PaddleGuru stores the race day as midnight UTC (shows as 4–5 PM the day before in California)
    state = ('<script id="state" type="application/edn">{:page-state {:title "X 2027" '
             ':dates {:start 1801267200000 :end 1801267200000} '
             ':registration {:dates {:start 1790870400000 :end 1801267200000}} '
             ':location {:display-str "Somewhere" :loc {:position {:latitude 33.0 :longitude -117.3}}}}}</script>')
    monkeypatch.setattr(PI, "polite_get", lambda url: state)
    f = PI.page_facts("X2027")
    assert f["date"] == "2027-01-30"                # 2027-01-30T00:00Z
    assert f["regOpens"] == "2026-10-01"            # 2026-10-01T09:00 PDT
    assert f["pin"] == {"lat": 33.0, "lon": -117.3}
