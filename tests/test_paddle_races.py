"""Paddle Tracker races: data files, course geometry, leg scoring, forecast build (offline)."""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from src.paddle import course as CO
from src.paddle import forecast as F
from src.paddle import score as S

ROOT = Path(__file__).resolve().parents[1]
RACES = json.loads((ROOT / "web/api/v1/paddle_races.json").read_text(encoding="utf-8"))


# ── data files ──────────────────────────────────────────────────────────────

def test_race_ids_unique_and_fields():
    ids = [r["id"] for r in RACES["races"]]
    assert len(ids) == len(set(ids))
    for r in RACES["races"]:
        assert r["name"] and r["status"] and r["location"]["name"]
        assert r.get("series") and r["id"].startswith(r["series"] + "-")
        if r["date"]:
            assert str(r["year"]) == r["date"][:4]
        if r.get("paddleguru"):
            assert r["paddleguru"].startswith("https://paddleguru.com/")
        if r.get("startLocal"):
            h, m = r["startLocal"].split(":")
            assert 0 <= int(h) < 24 and 0 <= int(m) < 60


def test_every_course_file_validates_and_is_used():
    files = {p.stem for p in CO.COURSES.glob("*.geojson")}
    used = {d["courseId"] for r in RACES["races"] for d in r["distances"] if d.get("courseId")}
    assert used <= files
    for cid in files:
        fc = CO.load(cid)
        assert fc["properties"]["id"] == cid
        assert fc["properties"]["status"]


def test_loop_course_matches_published_length():
    fc = CO.load("the-loop")
    assert 10.5 <= CO.total_mi(fc) <= 12.0          # published 11.25 mi
    legs = CO.legs(fc)
    assert legs[0]["water"] == "ocean" and any(l.get("current") == "PCT0031" for l in legs)


def test_validate_catches_mismatched_waypoint():
    fc = CO.load("malibu-downwinder")
    fc = json.loads(json.dumps(fc))
    fc["features"][1]["geometry"]["coordinates"] = [-117.0, 32.0]
    assert any("not on the course line" in e for e in CO.validate(fc))


def test_bearing_and_distance():
    assert CO.bearing_deg(32.7, -117.2, 32.8, -117.2) == pytest.approx(0, abs=0.01)
    assert CO.bearing_deg(32.7, -117.2, 32.7, -117.1) == pytest.approx(90, abs=0.1)
    assert CO.distance_mi(32.7, -117.2, 32.8, -117.2) == pytest.approx(6.91, abs=0.02)


# ── scoring ─────────────────────────────────────────────────────────────────

def _s(kt, frm, bearing, gust=None, ocean=True):
    return S.leg_score((kt, gust or kt, frm), bearing, ocean)


def test_downwind_beats_light_beats_side_beats_head():
    down = _s(12, 90, 270)
    light = _s(3, 0, 270)
    side = _s(12, 0, 270)
    head = _s(12, 270, 270)
    assert down["windRel"] == "tail" and side["windRel"] == "cross" and head["windRel"] == "head"
    assert light["windRel"] == "light"
    assert down["score"] > light["score"] > side["score"] > head["score"]
    assert down["label"] == "Great" and head["label"] in ("Poor", "Hard")


def test_stronger_and_gustier_is_worse_upwind():
    assert _s(15, 270, 270)["score"] < _s(9, 270, 270)["score"]
    assert _s(12, 0, 270, gust=24)["score"] < _s(12, 0, 270)["score"]


def test_light_wind_with_model_gusts_stays_light():
    assert _s(3, 200, 0, gust=9)["windRel"] == "light"


def test_swell_against_and_big_swell_penalised():
    base = S.leg_score((3, 3, 0), 270, True)["score"]
    against = S.leg_score((3, 3, 0), 270, True, swell=(5, 12, 270))["score"]   # from W, paddling W
    withit = S.leg_score((3, 3, 0), 270, True, swell=(4, 12, 90))["score"]
    big = S.leg_score((3, 3, 0), 270, True, swell=(7, 14, 180))["score"]
    assert against < base <= withit and big < base


def test_swell_ignored_on_bay_legs():
    assert S.leg_score((3, 3, 0), 270, False, swell=(8, 14, 270))["score"] == 3.0


def test_current_with_and_against():
    assert S.leg_score((3, 3, 0), 0, False, current_kt=1.0)["score"] > 3.0
    assert S.leg_score((3, 3, 0), 0, False, current_kt=-1.0)["score"] < 3.0


def test_reason_reads_plainly():
    legs = [
        {"leg": "on the ocean leg", "miles": 3, "windKt": 12, "windFrom": 315, "windRel": "tail", "score": 3.8},
        {"leg": "into the bay", "miles": 2, "windKt": 12, "windFrom": 315, "windRel": "head", "score": 1.0},
    ]
    assert S.reason(legs) == "NW 12 kt → downwind on the ocean leg, headwind into the bay"
    o = S.overall(legs, water_f=64)
    assert o["label"] == "Fair" and o["reason"].startswith("NW 12 kt")


def test_reason_cold_water_and_light():
    legs = [{"leg": "down the Silver Strand", "miles": 5, "windKt": 3, "windFrom": 200, "windRel": "light", "score": 3}]
    assert S.reason(legs, water_f=55) == "Light wind (SSW 3 kt) all race; cold water (55°F)"


# ── current interpolation ──────────────────────────────────────────────────

def test_current_at_interpolates_between_slack_and_max():
    t0 = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    ev = [{"t": t0.isoformat(), "type": "slack", "kt": 0, "towardDeg": None},
          {"t": (t0 + timedelta(hours=3)).isoformat(), "type": "ebb", "kt": 2.0, "towardDeg": 190}]
    assert F.current_at(ev, t0)[0] == pytest.approx(0)
    kt, toward = F.current_at(ev, t0 + timedelta(hours=1.5))
    assert kt == pytest.approx(1.0, abs=0.01) and toward == 190
    assert F.current_at(ev, t0 + timedelta(hours=5)) is None


# ── build, offline ─────────────────────────────────────────────────────────

@pytest.fixture
def offline(monkeypatch):
    def wind(pts):
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        hrs = {int((now + timedelta(hours=h)).timestamp()): (12.0, 315.0, 16.0) for h in range(-24, 24 * 8)}
        return [dict(hrs) for _ in pts]
    monkeypatch.setattr(F.SF, "wind_hourly", wind)
    monkeypatch.setattr(F.SF, "mop_series", lambda *a, **k: {})
    monkeypatch.setattr(F.SF, "currents", lambda *a, **k: [])
    monkeypatch.setattr(F, "water_temp", lambda now: {"station": "201", "f": 64, "c": 17.8, "t": now.isoformat()})


def test_build_skips_races_out_of_range(offline):
    p = F.build(now=datetime(2026, 11, 27, 18, tzinfo=timezone.utc))
    assert p["races"] == {}


def test_build_preview_scores_every_leg(offline, tmp_path):
    now = datetime.now(timezone.utc)
    day = (now.astimezone(F.TZ).date() + timedelta(days=1)).isoformat()
    p = F.build(now=now, as_if={"the-loop-2025": day})
    e = p["races"]["the-loop-2025"]["loop"]
    assert e["preview"] and not e["startAssumed"] and e["start"] == "07:00"     # posted on PaddleGuru
    assert all(l["score"] is not None for l in e["legs"])
    assert e["reason"].startswith("NW 12 kt → ")
    # pace: last leg ETA ≈ start + 11 mi / 4.5 mph
    first, last = datetime.fromisoformat(e["legs"][0]["eta"]), datetime.fromisoformat(e["legs"][-1]["eta"])
    assert 2.0 < (last - first).total_seconds() / 3600 < 2.7


def test_best_start_window_when_flexible(offline, tmp_path):
    races = json.loads(json.dumps(RACES))
    for r in races["races"]:
        if r["id"] == "malibu-downwinder-2026":
            r["startFlexible"] = True
    f = tmp_path / "races.json"
    f.write_text(json.dumps(races), encoding="utf-8")
    now = datetime.now(timezone.utc)
    day = (now.astimezone(F.TZ).date() + timedelta(days=2)).isoformat()
    e = F.build(now=now, as_if={"malibu-downwinder-2026": day}, races_path=f)["races"]["malibu-downwinder-2026"]["main"]
    b = e["bestStart"]
    assert b and b["from"] <= b["best"] <= b["to"] and b["byStart"][0]["start"] == "06:00"


# ── race list editing (src/paddle/races.py) ────────────────────────────────

from src.paddle import races as RA


def test_race_file_checks_clean():
    assert RA.check(RACES) == []


def test_every_series_has_a_2027_entry_awaiting_a_date():
    series = {r["series"] for r in RACES["races"]}
    tba = {r["series"] for r in RACES["races"] if r["year"] == 2027}
    assert series == tba
    # TBA until the organiser posts a date (Hanohano, Waterman and Paddle Laguna 2027 are posted on PaddleGuru)
    for r in RACES["races"]:
        if r["year"] == 2027:
            assert (r["status"] == RA.TBA and r["date"] is None) or (r["status"] == RA.DRAFT and r["date"].startswith("2027-")), r["id"]


def test_set_date_moves_tba_to_draft_and_cleans_url():
    doc = json.loads(json.dumps(RACES))
    r = RA.set_fields(doc, "the-loop-2027", day="2027-05-15", start="07:30",
                      url="https://paddleguru.com/races/THELOOP2027/schedule?fbclid=x")
    assert r["date"] == "2027-05-15" and r["status"] == RA.DRAFT and r["startLocal"] == "07:30"
    assert r["paddleguru"] == "https://paddleguru.com/races/THELOOP2027"
    assert RA.check(doc) == []
    RA.set_fields(doc, "the-loop-2027", confirm=True)
    assert r["status"] == RA.CONFIRMED


def test_new_season_adds_one_tba_per_series():
    doc = json.loads(json.dumps(RACES))
    added = RA.new_season(doc, 2028)
    assert len(added) == len({r["series"] for r in RACES["races"]})
    assert RA.new_season(doc, 2028) == []
    assert RA.check(doc) == []


def test_check_flags_bad_rows():
    doc = {"races": [{"id": "x-2027", "series": "x", "year": 2027, "date": "2026-01-01", "status": "nope",
                      "startLocal": "7am", "paddleguru": "https://example.com", "location": {},
                      "distances": [{"id": "a", "courseId": "missing"}]}]}
    errs = " | ".join(RA.check(doc))
    for bit in ("status", "not in year", "HH:MM", "paddleguru", "location", "missing"):
        assert bit in errs


def test_water_temp_only_for_san_diego_races():
    by = {r["id"]: r for r in RACES["races"]}
    assert F.near_sst_buoy(by["the-loop-2026"]) and F.near_sst_buoy(by["waterman-challenge-2026"])
    assert not F.near_sst_buoy(by["catalina-classic-2026"]) and not F.near_sst_buoy(by["tahoe-downwind-2026"])
    assert F.near_sst_buoy(by["seaside-slide-2026"])   # Seaside Reef, Cardiff


# ── past-race conditions (src/paddle/conditions.py) ────────────────────────

from src.paddle import conditions as CD


def test_conditions_scores_past_races_once(monkeypatch, tmp_path):
    calls = []

    def fake(points, day):
        calls.append(day)
        t0 = int(datetime.fromisoformat(day + "T00:00:00+00:00").timestamp())
        return [{t0 + h * 3600: (15.0, 270.0, 18.0) for h in range(48)} for _ in points]
    monkeypatch.setattr(CD, "archive_wind", fake)
    monkeypatch.setattr(CD.SF, "currents", lambda *a, **k: [])
    out = CD.build(today=datetime(2026, 11, 27).date())
    mal = out["races"]["malibu-downwinder-2026"]["main"]
    assert mal["reason"].startswith("W 15 kt → downwind")      # W wind, paddling ESE
    assert mal["label"] in ("Great", "Good")
    n = len(calls)
    again = CD.build(existing=out, today=datetime(2026, 11, 27).date())
    assert len(calls) == n and again["races"].keys() == out["races"].keys()
    assert "the-loop-2027" not in out["races"]                   # no date yet


# ── paddler profiles (src/paddle/results.py) ───────────────────────────────

from src.paddle import results as RS

FIX = ROOT / "tests" / "fixtures" / "paddle"


def test_fixture_results_check_clean():
    people, results = RS.load(FIX)
    assert RS.check(people, results, RACES) == []


def test_hidden_paddler_and_results_never_published(tmp_path):
    pub = RS.build(src=FIX, out=tmp_path / "people.json")
    ids = {p["id"] for p in pub["paddlers"]}
    assert "test-paddler-hidden" not in ids
    assert all(r["paddler"] in ids for r in pub["results"])
    assert "Hidden" not in (tmp_path / "people.json").read_text(encoding="utf-8")
    assert pub["remove"].startswith("mailto:")
    assert all(set(p) == {"id", "name", "crew", "note"} for p in pub["paddlers"])


def test_check_rejects_unknown_ids_extra_fields_and_bad_places():
    people = {"paddlers": [{"id": "a-b", "name": "A B", "hidden": False, "email": "x"}]}
    results = {"results": [
        {"paddler": "nobody", "race": "the-loop-2026", "distance": "loop", "craft": "Prone 14'"},
        {"paddler": "a-b", "race": "no-race", "craft": "Kayak"},
        {"paddler": "a-b", "race": "the-loop-2026", "distance": "loop", "craft": "SUP", "time": "2h", "place": 5,
         "field": 3, "age": 44},
    ]}
    errs = " | ".join(RS.check(people, results, RACES))
    for bit in ("unknown paddler", "unknown race", "craft", "not h:mm:ss", "field 3", "fields not allowed: age",
                "fields not allowed: email"):
        assert bit in errs, bit


def test_times_parse():
    assert RS.seconds("2:05:31") == 7531 and RS.seconds("58:02") == 3482 and RS.seconds("1:00:00.5") == 3600.5


def test_live_people_file_matches_source_and_has_no_test_data(tmp_path):
    live = json.loads((ROOT / "web/api/v1/paddle_people.json").read_text(encoding="utf-8"))
    built = RS.build(out=tmp_path / "p.json")
    assert live == built, "run: python -m src.paddle.results build"
    assert not any("test" in p["id"] for p in live["paddlers"])


# ── imports from any source (src/paddle/importer.py) ───────────────────────

import shutil

from src.paddle import importer as IM
from src.paddle.sources import catalina_classic as CC


@pytest.fixture
def src(tmp_path):
    d = tmp_path / "paddle"
    d.mkdir()
    (d / "paddle_paddlers.json").write_text(json.dumps({"paddlers": [
        {"id": "pat-lee", "name": "Pat Lee", "hidden": False, "crew": True, "note": None},
        {"id": "sam-ray", "name": "Sam Ray", "hidden": False, "crew": False, "note": None},
        {"id": "sam-ray-2", "name": "Sam Ray", "hidden": False, "crew": False, "note": None},
    ]}), encoding="utf-8")
    (d / "paddle_results.json").write_text(json.dumps({"results": []}), encoding="utf-8")
    return d


def _csv(tmp_path, text):
    f = tmp_path / "r.csv"
    f.write_text(text, encoding="utf-8")
    return IM.read_csv(f)


def test_norm_name_and_craft():
    assert IM.norm_name("José  O'Neil-Smith Jr.") == "jose oneil smith"
    assert IM.craft_of("Prone 14' Men 40-49") == "Prone 14'" and IM.craft_of("Unlimited") == "Prone unlimited"
    assert IM.craft_of("SUP 14 Women") == "SUP" and IM.craft_of("OC-1 Men") == "OC1" and IM.craft_of("") is None


def test_csv_import_matches_listed_and_flags_shared_names(src, tmp_path):
    rows = _csv(tmp_path, "First Name,Last Name,Division,Time,Place,Age,Hometown\n"
                          "pat,LEE,Prone 14' Men,2:10:00,2,44,Somewhere\n"
                          "Sam,Ray,Prone stock Men,2:20:00,3,50,X\n"
                          "Alex,Kim,Prone stock Men,2:30:00,4,30,Y\n"
                          "Jo,Fin,SUP Women,2:00:00,1,30,Z\n"
                          "Dee,Nf,Prone stock Men,,,30,Z\n")
    rep = IM.import_rows(rows, "the-loop-2026", source="https://example.org/r", full_results=True, src=src)
    # prone only by default (owner): the SUP row is skipped, not stored
    assert rep == {"added": 1, "updated": 0, "newPaddlers": 0, "notListed": 1, "notProne": 1, "dnf": 1, "ambiguous": 1}
    res = json.loads((src / "paddle_results.json").read_text())["results"]
    assert res == [{"paddler": "pat-lee", "race": "the-loop-2026", "distance": "loop", "division": "Prone 14' Men",
                    "craft": "Prone 14'", "time": "2:10:00", "place": 2, "field": 2, "source": "https://example.org/r",
                    "div": {"gender": "men", "board": "14", "age": "none"}}]      # parsed on import (src/paddle/divisions.py)
    assert "44" not in (src / "paddle_results.json").read_text()          # age never stored
    amb = json.loads((src / "paddle_ambiguous.json").read_text())["ambiguous"]
    assert amb[0]["name"] == "Sam Ray" and set(amb[0]["candidates"]) == {"sam-ray", "sam-ray-2"}


def test_override_assign_resolves_ambiguous_and_reimport_updates(src, tmp_path):
    (src / "paddle_overrides.json").write_text(json.dumps({"aliases": {}, "assign": [
        {"name": "Sam Ray", "race": "the-loop-2026", "paddler": "sam-ray-2"}]}), encoding="utf-8")
    rows = _csv(tmp_path, "name,division,time,place,field\nSam Ray,Prone stock Men,2:20:00,3,9\n")
    assert IM.import_rows(rows, "the-loop-2026", src=src)["added"] == 1
    rows = _csv(tmp_path, "name,division,time,place,field\nSam Ray,Prone stock Men,2:19:00,2,9\n")
    assert IM.import_rows(rows, "the-loop-2026", src=src)["updated"] == 1
    res = json.loads((src / "paddle_results.json").read_text())["results"]
    assert len(res) == 1 and res[0]["paddler"] == "sam-ray-2" and res[0]["time"] == "2:19:00"


def test_add_new_prone_only_and_division_history(src, tmp_path):
    rows = _csv(tmp_path, "name,division,time,place,field\nAlex Kim,Prone stock Men,2:30:00,4,9\n"
                          "Jo Fin,SUP Women,2:00:00,1,5\n")
    rep = IM.import_rows(rows, "the-loop-2026", prone_only=True, add_new=True, src=src)
    assert rep["newPaddlers"] == 1 and rep["notProne"] == 1
    # same name later in an OC race: history doesn't fit -> flagged, not merged
    rows = _csv(tmp_path, "name,division,time,place,field\nAlex Kim,OC-1 Men,1:30:00,2,9\n")
    rep = IM.import_rows(rows, "waterman-challenge-2026", add_new=True, prone_only=False, src=src)
    assert rep["ambiguous"] == 1 and rep["added"] == 0
    # by default an OC row is not imported at all, so no crew or OC profile is made
    rep = IM.import_rows(rows, "waterman-challenge-2026", add_new=True, src=src)
    assert rep["notProne"] == 1 and rep["newPaddlers"] == 0 and rep["added"] == 0


def test_same_name_twice_in_one_race_is_flagged(src, tmp_path):
    rows = _csv(tmp_path, "name,division,time\nChris Day,Prone stock Men,2:00:00\nChris Day,Prone 14' Men,2:05:00\n")
    rep = IM.import_rows(rows, "the-loop-2026", add_new=True, src=src)
    assert rep["ambiguous"] == 2 and rep["newPaddlers"] == 0


CC_HTML = """<table><tr><th>PLACE</th><th>TIME</th><th>NAME</th><th>S/U</th><th>M/F</th><th>NOTES</th></tr>
<tr><td>1</td><td>5:38:44</td><td>ANN MCRAE</td><td>U</td><td>F</td><td></td></tr>
<tr><td>2</td><td>6:01:00</td><td>BO DIAZ</td><td>S</td><td>M</td><td></td></tr>
<tr><td>3</td><td>5:59:00</td><td>CY LO</td><td>S</td><td>M</td><td></td></tr>
<tr><td></td><td>DNF</td><td>DEE NO</td><td>S</td><td>M</td><td>DNF</td></tr></table>"""


def test_catalina_parse_keeps_only_allowed_fields_and_division_places():
    rows = CC.parse(CC_HTML, "https://x/2021")
    assert [r["name"] for r in rows] == ["Ann McRae", "Bo Diaz", "Cy Lo"]
    bo, cy = rows[1], rows[2]
    assert (cy["place"], cy["field"], bo["place"]) == ("1", "2", "2")     # by time within Stock Men
    assert rows[0]["division"] == "Unlimited Women" and rows[0]["craft"] == "Prone unlimited"
    assert set(rows[0]) == {"name", "division", "craft", "time", "source", "place", "field"}


CC_HTML_2 = """<table><tr><th>Place</th><th>Time</th><th>Last</th><th>First</th><th>Class</th><th>Gender</th></tr>
<tr><td>1</td><td>5:23:14</td><td>Ash</td><td>Al</td><td>UL</td><td>M</td></tr>
<tr><td>2</td><td>05:55.1</td><td>Bay</td><td>Bo</td><td>UL</td><td>M</td></tr>
<tr><td>3</td><td>5:58 51</td><td>Cole</td><td>Cy</td><td>UL</td><td>M</td></tr>
<tr><td>4</td><td>Unofficial Time</td><td>Dunn</td><td>Di</td><td>UL</td><td>M</td></tr>
<tr><td>999</td><td>DNF</td><td>Eck</td><td>Ed</td><td>UL</td><td>M</td></tr>
<tr><td>999</td><td>DNS</td><td>Fox</td><td>Fi</td><td>S</td><td>F</td></tr></table>"""


def test_catalina_parse_odd_cells_last_first_and_ul():
    rows = CC.parse(CC_HTML_2, "https://x/2018")
    assert [(r["name"], r["time"], r["place"], r["field"]) for r in rows] == [
        ("Al Ash", "5:23:14", "1", "3"), ("Bo Bay", None, "2", "3"), ("Cy Cole", "5:58:51", "3", "3")]
    assert rows[0]["division"] == "Unlimited Men"                       # "UL" is unlimited


def test_transcribed_csvs_hold_only_allowed_fields_and_known_races():
    from src.paddle.sources import transcribed as TR
    races = {r["id"] for r in json.loads((ROOT / "web/api/v1/paddle_races.json").read_text(encoding="utf-8"))["races"]}
    files = sorted(CC.TRANSCRIBED.glob("*.csv"))
    assert files, "expected transcribed organiser PDFs in data/paddle/imports/"
    for f in files:
        head = f.read_text(encoding="utf-8").splitlines()[0].split(",")
        assert set(head) <= {"name", "division", "craft", "time", "place", "field", "source"}, f.name
        assert f.stem in races, f.name
    assert {f.stem for f in TR.files()} >= {"waterman-challenge-2018"}


def test_live_people_are_all_prone_finishers_from_allowed_sources():
    live = json.loads((ROOT / "web/api/v1/paddle_people.json").read_text(encoding="utf-8"))
    allowed = ("https://catalinaclassicpaddleboardrace.com/", "https://watermanchallenge.weebly.com/", "https://paddlelagunabeach.com/results/")
    # PaddleGuru: the owner's accepted-risk decision (2026-11-28), public /results pages only
    pg = re.compile(r"^https://paddleguru\.com/races/[A-Za-z0-9]+/results$")
    # Webscorer forbids scraping: only results the owner pasted in himself (2025 Catalina Classic, 2026-12-14)
    owner = {"https://www.webscorer.com/race?raceid=402717", "https://paddleguru.com/races/SouthCoastOceanRodeo"}  # + Ocean Rodeo 2025 graphics
    assert all(r["source"].startswith(allowed) or pg.match(r["source"]) or r["source"] in owner for r in live["results"])
    assert all(r["craft"] in IM.PRONE for r in live["results"])


PG_PAGE = """<html><body><script id="state" type="application/edn">{:route {:name :x}, :page-state {:title "Test Race 2024",
:dates {:start 1719532800000}, :location {:loc {:position {:latitude 33.0, :longitude -117.3}}},
:contacts ("org@example.com"), :startlist {"Main, 14 Mile Prone Race" {:entries (
 {:athletes ({:type "full-user", :full-name "Ann  Lee ", :username "ann1", :userid "u1"}), :racer-number 7,
  :division {:category {:name "Fourteen (14')"}, :gender "female", :age-group {:name "40-49"}},
  :result {:division-size 3, :status "timed", :time 8643000, :rank {:overall 9, :division 2}}}
 {:athletes ({:full-name "Bo Ray"}), :division {:category {:name "Stock (12' and shorter)"}, :gender "male"},
  :result {:status "dnf"}}
 {:athletes ({:full-name "Cy Day"}), :division {:category {:name "Stock"}, :gender "male"}}
 {:athletes ({:full-name "Di Fox"} {:full-name "Ed Fox"}), :division {:category {:name "Unlimited"}},
  :result {:division-size 1, :status "timed", :time 9000000, :rank {:division 1}}})}
 "SUP 6 mile" {:entries ({:athletes ({:full-name "Fi Sup"}), :division {:category {:name "14' Men"}, :gender "male"},
  :result {:division-size 4, :status "timed", :time 4000000, :rank {:division 1}}})}}}}</script></body></html>"""


def test_paddleguru_parse_keeps_timed_prone_singles_and_only_allowed_fields():
    from src.paddle.sources import paddleguru as PG
    p = PG.parse(PG.state(PG_PAGE), "https://paddleguru.com/races/Test2024/results")
    assert (p["date"], p["lat"]) == ("2024-06-28", 33.0)
    assert list(p["races"]) == ["Main, 14 Mile Prone Race"]          # the SUP course is left out
    (ann,) = p["races"]["Main, 14 Mile Prone Race"]                  # DNF, no result and a two-person entry left out
    assert ann == {"name": "Ann Lee", "division": "14' Women", "craft": "Prone 14'", "time": "2:24:03",
                   "place": "2", "field": "3", "source": "https://paddleguru.com/races/Test2024/results"}


def test_paddleguru_not_found_and_block_pages():
    from src.paddle.sources import Blocked, paddleguru as PG
    nf = '<script id="state" type="application/edn">{:page-state {:status :error, :error-type :not-found}}</script>'
    assert PG.parse(PG.state(nf), "u") is None
    with pytest.raises(Blocked):
        PG.state("<html>Access denied</html>")


def test_paddleguru_craft_reads_the_course_name():
    from src.paddle.sources import paddleguru as PG
    assert PG.craft("14' Men", "Hanohano SUP 6 mile") is None
    assert PG.craft("14' Men", "Prone paddleboard 6 mile") == "Prone 14'"
    assert PG.craft("Unlimited", "Waterman Challenge, 14 Mile Traditional Paddleboard Race") == "Prone unlimited"
    assert PG.craft("OC1 Men", "Long course") is None


def test_paddleguru_never_keeps_kids_races_and_reads_ul():
    from src.paddle.sources import paddleguru as PG
    for course in ("Kids 1000m", "Grom Race", "2 Mile Youth Paddle Race (17 and Under)", "Kids prone"):
        assert PG.MINORS.search(course), course
    assert PG.craft("Prone UL", "Classic 8 Mile Race") == "Prone unlimited"
    two = [{"id": "long", "miles": 9}, {"id": "short", "miles": 4.5}]
    assert PG.distance_for({"distances": two}, "Short Course ", ["Long Course", "Short Course "])["id"] == "short"
    assert PG.distance_for({"distances": [{"id": "loop"}]}, "The Loop", ["The Loop"])["id"] == "loop"


def test_paddletracker_is_its_own_mode_and_old_surf_links_redirect():
    app = (ROOT / "web/app.jsx").read_text(encoding="utf-8")
    surf = (ROOT / "web/surf.jsx").read_text(encoding="utf-8")
    index = (ROOT / "web/index.html").read_text(encoding="utf-8")
    assert "if (seg === 'paddle')" in app and "moved: true" in app            # /sd/paddle/* + redirects from /sd/surf/{paddle,races}
    assert "parts[0] === 'paddle' || parts[0] === 'races'" in app
    assert "st-mode" not in surf and "PaddleRaces" not in surf and "PaddleView" not in surf   # moved, not forked
    for f in ("paddle-mode", "paddle-map"):
        assert f"dist/{f}.js" in index and (ROOT / f"web/{f}.jsx").exists()
    sitemap = ROOT / "web/sitemap.xml"
    if sitemap.exists():
        assert "/paddle/paddlers" not in sitemap.read_text(encoding="utf-8")   # profiles never in the sitemap


def test_map_mounts_the_shared_spot_view_and_colours_legs_with_the_race_rule():
    src = (ROOT / "web/paddle-map.jsx").read_text(encoding="utf-8")
    index = (ROOT / "web/index.html").read_text(encoding="utf-8")
    assert not (ROOT / "web/paddle-point.jsx").exists()                               # no second spot view
    assert 'id="tt-spotview-js"' in index and "tt-spotview-js" in src and "<SV " in src and "onAt={setPtAt}" in src
    # leg colours mirror src/paddle/score.py: tail <= 45 deg, head >= 135 deg, light < 6 kt and gusts < 12 kt
    from src.paddle import score as S
    assert (S.LIGHT_KT, S.LIGHT_GUST_KT) == (6.0, 12.0)
    assert "rel <= 45 ? 'tail' : rel >= 135 ? 'head' : 'cross'" in src and "w.kt < 6 && (w.g == null || w.g < 12)" in src


# ── round 8: PaddleGuru courses, prone pace, estimated dates, prone-only site ────────────
def test_every_series_has_a_course_and_seaside_has_a_place():
    from src.paddle import course as CO2
    by_series = {}
    for r in RACES["races"]:
        for d in r.get("distances", []):
            if d.get("courseId"):
                by_series.setdefault(r["series"], set()).add(d["courseId"])
    assert set(by_series) == {r["series"] for r in RACES["races"]}
    for ids in by_series.values():
        for cid in ids:
            assert CO2.validate(CO2.load(cid)) == []
    loop = next(r for r in RACES["races"] if r["id"] == "the-loop-2027")
    assert any(d.get("courseId") == "the-lap" for d in loop["distances"])
    ss = next(r for r in RACES["races"] if r["id"] == "seaside-slide-2026")
    assert ss["location"]["lat"] and "TBC" not in ss["location"]["name"]


def test_pace_is_the_25th_percentile_with_series_then_default_fallback():
    from src.paddle import pace as PA
    races = {"defaults": {"paceMph": 4.5}, "races": [
        {"id": "a-2025", "series": "a", "distances": [{"id": "main", "miles": 10}]},
        {"id": "a-2026", "series": "a", "distances": [{"id": "main", "miles": 10}, {"id": "short", "miles": 2}]},
        {"id": "b-2026", "series": "b", "distances": [{"id": "main", "miles": 5}]},
    ]}
    res = [{"race": "a-2025", "distance": "main", "craft": "Prone stock", "time": t}
           for t in ("2:00:00", "2:30:00", "2:30:00", "3:20:00", "5:00:00")]   # 5, 4, 4, 3, 2 mph
    res += [{"race": "a-2026", "distance": "main", "craft": "OC1", "time": "1:00:00"}] * 5   # not prone: ignored
    n = PA.apply(races, res)
    a25, a26 = races["races"][0]["distances"][0], races["races"][1]["distances"]
    assert a25["paceMph"] == 3.0                       # p25 of 2,3,4,4,5
    assert a26[0]["paceMph"] == 3.0 and a26[1]["paceMph"] == 3.0   # same distance across years, then series
    assert races["races"][2]["distances"][0]["paceMph"] == 4.5
    assert n == {"race": 1, "series": 2, "default": 1}
    assert all(d.get("paceMph") for r in RACES["races"] for d in r["distances"])


def test_tba_dates_are_estimated_as_the_nearest_saturday():
    from datetime import date as D
    from src.paddle import races as RA
    assert RA.nearest_saturday(D(2027, 1, 24)) == D(2027, 1, 23)    # Sun → Sat before
    assert RA.nearest_saturday(D(2027, 7, 12)) == D(2027, 7, 10)    # Mon → Sat before
    assert RA.nearest_saturday(D(2027, 8, 26)) == D(2027, 8, 28)    # Thu → Sat after
    doc = {"races": [{"id": "x-2026", "series": "x", "year": 2026, "date": "2026-01-24", "status": "draft — confirm"},
                     {"id": "x-2027", "series": "x", "year": 2027, "date": None, "status": "date TBA"}]}
    assert RA.estimate_dates(doc) == 1 and doc["races"][1]["dateEst"] == "2027-01-23"
    assert doc["races"][1]["status"] == "date TBA"
    for r in RACES["races"]:
        if r["status"] == "date TBA":
            assert D.fromisoformat(r["dateEst"]).weekday() == 5


def test_public_people_file_is_prone_only():
    people = {"paddlers": [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}, {"id": "c", "name": "C crew", "crew": True},
                           {"id": "d", "name": "D"}]}
    results = {"results": [{"paddler": "a", "craft": "Prone 14'"}, {"paddler": "a", "craft": "SUP"},
                           {"paddler": "b", "craft": "OC1"}, {"paddler": "c", "craft": "Prone"}]}
    pub = RS.public(people, results)
    assert [p["id"] for p in pub["paddlers"]] == ["a", "d"]           # b: OC only; c: crew; d: no results yet
    assert pub["crafts"] == ["Prone stock", "Prone 14'", "Prone unlimited", "Prone"]
    assert pub["results"] == [{"paddler": "a", "craft": "Prone 14'"}]
    live = json.loads((ROOT / "web" / "api" / "v1" / "paddle_people.json").read_text(encoding="utf-8"))
    assert {r["craft"] for r in live["results"]} <= set(RS.PRONE)
    src = (ROOT / "web" / "paddle-paddlers.jsx").read_text(encoding="utf-8")
    for word in ("OC1", "OC2", "OC6", "Surfski", "SUP"):
        assert word not in src


def test_hanohano_long_is_the_short_loop_lapped_at_published_length():
    short, long_ = CO.load("hanohano-short"), CO.load("hanohano-long")
    sl, ll = CO.legs(short), CO.legs(long_)
    i0 = next(i for i, l in enumerate(sl) if l["from"] == "Bonita Cove mouth")           # out of the cove first
    i1 = max(i for i, l in enumerate(sl) if l["from"] == "Bonita Cove mouth")            # back at the mouth
    loop = [(l["from"].split(",")[0], l["bearing"]) for l in sl[i0:i1]]   # cove mouth … round Vacation Isle
    lap = [(l["from"].split(",")[0], l["bearing"]) for l in ll[i0:i0 + len(loop)]]
    n = len(loop)                                                         # legs per lap
    assert lap == loop and ll[i0 + n]["from"] == "Bonita Cove mouth, lap 2" and len(ll) == len(sl) + n
    assert (CO.total_mi(short), CO.total_mi(long_)) == (4.5, 9.0)
    assert ll[-1]["startMi"] + ll[-1]["miles"] == pytest.approx(9.0, abs=0.02)
    for r in RACES["races"]:
        if r["series"] == "hanohano":
            d = {x["id"]: x for x in r["distances"]}
            assert (d["long"]["courseId"], d["long"]["miles"]) == ("hanohano-long", 9)
    cond = json.loads((ROOT / "web/api/v1/paddle_race_conditions.json").read_text(encoding="utf-8"))["races"]
    assert sum(l["miles"] for l in cond["hanohano-2026"]["long"]["legs"]) == pytest.approx(9.0, abs=0.05)


def test_course_length_mi_scales_legs_only_when_set():
    ws = [{"lat": 32.70, "lon": -117.20, "name": "S", "role": "start", "leg": "x", "water": "bay"},
          {"lat": 32.71, "lon": -117.20, "name": "F", "role": "finish"}]
    raw = CO.total_mi(CO.build("t", "t", "", [], ws))
    assert CO.total_mi(CO.build("t", "t", "", [], ws, lengthMi=round(raw * 2, 3))) == pytest.approx(raw * 2, abs=0.1)


def test_map_names_the_picked_course_and_flows_live_wind():
    src = (ROOT / "web/paddle-map.jsx").read_text(encoding="utf-8")
    css = (ROOT / "web/paddle-races.css").read_text(encoding="utf-8")
    # picked course: others fade, bottom card (logo, name · date · miles linking to the race, Forecast, Sign up),
    # Start/Finish flags, hover name
    assert "sel && !on ? .25 : 1" in src and 'className="pm-card pm-card-race"' in src and "pmWhen(sel.race), pmMiles(sel.race)" in src
    assert 'href={raceHref(sel.race.id)} onClick={goRace}' in src and "K.prSignup(sel.race, K.prToday())" in src
    assert 'className="pm-logo"' in src and "onClick={openForecast}>Forecast</button>" in src
    assert "'Start · Finish' : 'Start'" in src and "flag(b, 'Finish')" in src and "bindTooltip(it.race.name" in src
    # wind: leaflet-velocity from met_grid, legend in kt, removed when off or the tab is hidden (stops the loop)
    assert "tt-leaflet-vel-js" in src and "L.velocityLayer(" in src and "pmWindField(met, hr, ms)" in src
    assert "!wf || hidden" in src and "visibilitychange" in src and "PM_WIND_KT" in src
    assert "hrrr_wind.json" in src and "'HRRR 3 km'" in src           # HRRR blended in, model on the slider
    assert "maxVelocity: 30 / 1.944" in src            # colour k = k × 5 kt, matching the legend
    # Leaflet exempts only overlayPane SVGs from styles.css's phone-width svg { max-width: 100% }
    assert ".pm-map .leaflet-pane svg { max-width: none !important" in css


def test_map_courses_are_a_layer_and_the_sheet_swipes_away():
    src = (ROOT / "web/paddle-map.jsx").read_text(encoding="utf-8")
    css = (ROOT / "web/paddle-races.css").read_text(encoding="utf-8")
    assert "courses: true, wind: false" in src and "if (!layers.courses) return;" in src
    for gone in ("f.prone", "f.year", "<select", "paddle_people.json", "'Upcoming'"):
        assert gone not in src
    assert "rs.find(r => pmIsUpcoming(r, today)) || rs[rs.length - 1]" in src     # next upcoming, else latest
    # sheets (Layers, and the forecast panel's top bar): drag past 30% or flick closes, else snaps back;
    # tap outside; desktop close button
    assert "s.offsetHeight * 0.3 || v > 0.6" in src and "translateY(${Math.max(0, dy)}px)" in src
    assert "pmDragClose(s, s, close, pmPhone)" in src and "pmDragClose(panelHead.current, panel.current" in src
    assert "touch-action: none; overscroll-behavior: contain" in css and "prefers-reduced-motion" in css
    assert "@media (min-width: 761px) { .pm-sheet-x { display: block; } }" in css


def test_map_taps_open_only_what_you_meant_and_back_closes_the_top():
    src = (ROOT / "web/paddle-map.jsx").read_text(encoding="utf-8")
    css = (ROOT / "web/paddle-races.css").read_text(encoding="utf-8")
    # empty map only closes the top card or panel; a long press / right-click drops a pin (ignoring the trailing click)
    assert "m.on('click', () => { if (Date.now() - held > 800) act.current.closeTop(); });" in src
    assert "m.on('contextmenu', e => { held = Date.now(); act.current.pickMark(" in src
    # the forecast panel opens only from a card's Forecast button
    assert "setPt(t); open('pt');" in src and src.count("open('pt')") == 1
    # one stack for card, panel and Layers, one history entry each: Back and Esc close the top one
    assert "window.history.pushState({ pm: s.length }" in src and "window.history.go(i - s.length)" in src
    assert "window.location.pathname === path0" in src                     # app navigation is not ours
    assert "e.key !== 'Escape'" in src and "closeTop()" in src
    # touch: no zoom buttons, 40 px pin hit areas; view, layers and the card kept across tabs
    assert "if (!pmCoarse) L.control.zoom(" in src and ".pm-hit { display: grid; place-items: center; width: 40px; height: 40px; }" in css
    assert "sessionStorage.setItem(PM_MEM" in src and "pmRemember({ layers })" in src
    # phones: the spot view's arrow map is a fixed glance in the panel; tap = full screen with its own Back entry
    sv = (ROOT / "web/spotview.jsx").read_text(encoding="utf-8")
    assert "glance={phoneW}" in src and "const covered = !!pt && phoneW;" in src     # main-map wind pauses under the panel
    assert "dragging: false, touchZoom: false" in sv and "{ svFull: 1 }" in sv
    assert ".pp-panel:has(.sv-full) { z-index: 4000; }" in css


def test_course_lines_bundle_matches_the_course_files():
    # the all-courses map reads paddle_course_lines.json: rerun `python -m src.paddle.course` after editing a course
    live = json.loads((ROOT / "web/api/v1/paddle_course_lines.json").read_text(encoding="utf-8"))
    assert live == CO.lines_bundle()
    assert set(live["courses"]) == {f.stem for f in (ROOT / "web/api/v1/paddle_courses").glob("*.geojson")}


def test_catalina_transcribed_years_are_clean():
    """Hand-transcribed Catalina Classic sheets: every row a valid finish, every year has its race entry."""
    import csv
    from src.paddle.sources import catalina_classic as CC
    ids = {r["id"] for r in json.loads(CO.RACES.read_text(encoding="utf-8"))["races"]}
    divs = {f"{k}{s}" for k in ("Unlimited", "Stock") for s in ("", " Men", " Women")}
    for y in CC.PDF_YEARS:
        rows = list(csv.DictReader(open(CC.TRANSCRIBED / f"catalina-classic-{y}.csv", encoding="utf-8")))
        assert rows and f"catalina-classic-{y}" in ids, y
        for r in rows:
            h, m, s = (int(v) for v in r["time"].split(":"))
            assert 4 <= h <= 11 and m < 60 and s < 60, (y, r)
            assert r["division"] in divs and r["craft"] == "Prone " + r["division"].split()[0].lower(), (y, r)
            assert r["name"].strip() == r["name"] and " " in r["name"], (y, r)
            assert r["source"].startswith("https://catalinaclassicpaddleboardrace.com/") or \
                (y == 2025 and r["source"] == "https://www.webscorer.com/race?raceid=402717"), (y, r)


def test_display_name_tidies_odd_words_only():
    from src.paddle.results import display_name as d
    assert d("chad papa") == "Chad Papa"
    assert d("Mary kate Comas") == "Mary Kate Comas"
    assert d("KOREY CARROLL") == "Korey Carroll"
    assert d("BODIE addison") == "Bodie Addison"
    assert d("KRS PHO") == "KRS PHO"            # short capitals left alone
    assert d("Ryan McCue") == "Ryan McCue"
    assert d("Joe de la Cruz") == "Joe de la Cruz"
