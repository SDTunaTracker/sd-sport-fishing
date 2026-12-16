from src.surf import paddle as P


def test_bay_light_wind_is_good_and_says_flat_water():
    r = P.rate_hour("bay", (5, 300, 7), 3.0, 3.1, None, None, False)
    assert r["label"] == "Good" and "flat water" in r["reason"]


def test_bay_wind_thresholds_and_gusts():
    assert P.rate_hour("bay", (11, 300, 12), None, None, None, None, False)["label"] == "OK"
    hard = P.rate_hour("bay", (12, 300, 22), None, None, None, None, False)   # gusts (0.7 x 22) push it over
    assert hard["label"] == "Hard" and "gusts 22" in hard["reason"]


def test_coast_offshore_wind_is_hard_with_reason():
    # beach faces W (270); wind from E (90) is offshore
    r = P.rate_hour("coast", (10, 90, 12), None, None, {"faceFt": [1, 2]}, 270, False)
    assert r["label"] == "Hard" and "offshore" in r["reason"] and "out to sea" in r["reason"]


def test_coast_onshore_chop_and_surf_to_launch_through():
    r = P.rate_hour("coast", (9, 280, 10), None, None, {"faceFt": [4, 6]}, 270, False)
    assert r["label"] == "Hard"
    assert r["reason"].startswith("4–6 ft surf") and "onshore, some chop" in r["reason"]


def test_surf_thresholds_are_set_for_prone():
    calm = (3, 280, 5)
    rate = lambda f: P.rate_hour("coast", calm, None, None, {"faceFt": f}, 270, False)["label"]
    assert rate([2, 3]) == "Good"
    assert rate([2, 4]) == "OK" and rate([3, 5]) == "OK"
    assert rate([4, 6]) == "Hard"


def test_falling_tide_at_a_mouth_caps_at_ok():
    calm = P.rate_hour("bay", (4, 300, 5), 4.0, 3.2, None, None, True)
    assert calm["label"] == "OK" and "outgoing tide" in calm["reason"]
    away = P.rate_hour("bay", (4, 300, 5), 4.0, 3.2, None, None, False)
    assert away["label"] == "Good"
    windy = P.rate_hour("bay", (11, 300, 12), 4.0, 3.2, None, None, True)   # OK wind + ebb stays OK
    assert windy["label"] == "OK"


def test_no_wind_means_no_rating():
    r = P.rate_hour("bay", None, 3.0, 3.1, None, None, False)
    assert r["level"] is None and "No wind" in r["reason"]


def test_best_window_is_longest_daylight_run_at_the_days_best_level():
    sun = [{"date": "2026-11-28", "sunrise": "2026-11-28T14:30+00:00", "sunset": "2026-11-29T00:43+00:00"}]
    lv = [2, 2, 2, 1, 1, 2, 0, 0, 1, 1, 1]   # 15:00 .. 01:00 UTC
    hours = [{"t": f"2026-11-28T{15 + i:02d}:00+00:00" if 15 + i < 24 else f"2026-11-29T{15 + i - 24:02d}:00+00:00",
              "level": v, "reason": "x"} for i, v in enumerate(lv)]
    w = P.best_windows(hours, sun)[0]
    assert w["label"] == "Good" and w["from"] == "2026-11-28T15:00+00:00" and w["to"] == "2026-11-28T18:00+00:00"
    assert "worseAfter" in w


def test_paddle_spots_are_unique_and_coast_spots_name_a_surf_spot():
    ids = [s[0] for s in P.PADDLE_SPOTS]
    assert len(ids) == len(set(ids))
    from src.surf.breaks import BREAKS
    from src.surf.spots import SPOTS
    surf_ids = {b["id"] for b in BREAKS} | {s[0] for s in SPOTS}
    for s in P.PADDLE_SPOTS:
        assert s[4] in ("bay", "harbour", "lagoon", "coast")
        assert s[5] in P.TIDE_NAMES
        if P.REGION[s[0]] == "sd":
            assert (s[6] in surf_ids) if s[4] == "coast" else s[6] is None
            assert 32.5 < s[2] < 33.3 and -117.45 < s[3] < -117.1
        else:   # Orange County, Los Angeles, Central Coast: beaches use the marine-forecast estimate
            assert s[6] is None and ((s[0] in P.SWELL_NORMAL) == (s[4] == "coast"))
            assert 33.3 < s[2] < 35.5 and -121 < s[3] < -117.6


def test_every_spot_has_a_region_and_regions_run_south_to_north():
    assert set(P.REGION) == {s[0] for s in P.PADDLE_SPOTS}
    assert [r[0] for r in P.REGIONS] == ["sd", "oc", "la", "cc"]
    assert set(P.REGION.values()) == {"sd", "oc", "la", "cc"}


def test_swell_face_estimate():
    assert P.swell_face(None, 12) is None
    assert P.swell_face(1.0, 8) == [2, 3]          # 3.3 ft at short period
    assert P.swell_face(1.0, 15) == [3, 5]         # long-period swell stands up taller
    assert P.swell_face(0.1, 6)[1] >= 1


EV = [{"t": "2026-11-28T00:00+00:00", "type": "slack", "kt": 0.0, "towardDeg": None},
      {"t": "2026-11-28T03:00+00:00", "type": "ebb", "kt": 2.4, "towardDeg": 173},
      {"t": "2026-11-28T06:00+00:00", "type": "slack", "kt": 0.0, "towardDeg": None}]


def _ep(iso):
    from datetime import datetime
    return int(datetime.fromisoformat(iso).timestamp())


def test_current_at_eases_from_slack_to_max_ebb():
    assert P.current_at(EV, _ep("2026-11-28T00:00+00:00"))["type"] == "slack"
    mid = P.current_at(EV, _ep("2026-11-28T01:30+00:00"))
    assert mid["type"] == "ebb" and 1.0 <= mid["kt"] <= 1.4 and mid["towardDeg"] == 173
    peak = P.current_at(EV, _ep("2026-11-28T03:00+00:00"))
    assert peak["kt"] == 2.4
    assert P.current_at(EV, _ep("2026-11-28T09:00+00:00")) is None


def test_ebb_current_scores_at_bay_entrance_spots():
    hard = P.rate_hour("bay", (4, 300, 5), 4.0, 3.2, None, None, True, {"kt": 2.2, "type": "ebb", "towardDeg": 173})
    assert hard["label"] == "Hard" and "ebb current about 2.2 kt" in hard["reason"].lower()
    ok = P.rate_hour("bay", (4, 300, 5), 4.0, 3.2, None, None, True, {"kt": 1.1, "type": "ebb", "towardDeg": 173})
    assert ok["label"] == "OK" and "outgoing tide" not in ok["reason"]   # real current replaces the tide proxy
    calm = P.rate_hour("bay", (4, 300, 5), 4.0, 3.2, None, None, True, {"kt": 0.3, "type": "flood", "towardDeg": 355})
    assert calm["label"] == "Good"


def test_cross_offshore_still_warns_out_to_sea():
    # beach faces WNW (292.5); offshore is ESE (112.5). NE (45) is 67.5 deg off: cross-offshore
    r = P.rate_hour("coast", (8, 45, 18), None, None, {"faceFt": [1, 2]}, 292.5, False)
    assert r["label"] == "Hard" and "cross-offshore: it can push you out to sea" in r["reason"]
    straight = P.rate_hour("coast", (8, 112, 12), None, None, {"faceFt": [1, 2]}, 292.5, False)
    assert "ESE 8 kt, gusts 12 offshore:" in straight["reason"]


def test_chop_words_scale_with_wind_and_gusts():
    assert P._chop(9, False) == "some chop"
    assert P._chop(12, False) == "choppy"
    assert P._chop(15, False) == "rough, hard going"
    r = P.rate_hour("bay", (4, 300, 16), None, None, None, None, False)   # light wind, big gusts
    assert r["label"] == "OK" and "in the gusts" in r["reason"]


def test_best_window_ends_before_sunset_with_summary():
    from datetime import datetime, timedelta, timezone
    base = datetime(2026, 12, 13, 20, 0, tzinfo=timezone.utc)   # noon PT
    hours = [{"t": (base + timedelta(hours=i)).isoformat(), "level": 2, "reason": "Light wind.",
              "windKt": 4 + i, "windFrom": 300, "windGustKt": 8 + i, "tideFt": 3.0 - 0.5 * i,
              "faceFt": [1, 2]} for i in range(6)]
    sun = [{"date": "2026-12-13", "sunrise": "2026-12-13T14:50:00+00:00", "sunset": "2026-12-14T00:43:00+00:00"}]
    w = P.best_windows(hours, sun)[0]
    assert w["to"].startswith("2026-12-14T00:00") or w["to"].startswith("2026-12-13T16:00")
    end = datetime.fromisoformat(w["to"])
    assert end <= datetime(2026, 12, 14, 0, 13, tzinfo=timezone.utc) and end.minute % 15 == 0
    m = w["summary"]
    assert m["windKt"] == [4, 8] and m["gustKt"] == 12 and m["faceFt"] == [1, 2] and m["tideTrend"] == "falling"


def test_big_surf_at_the_inlet_downgrades_agua_hedionda():
    calm = P.rate_hour("lagoon", (4, 300, 6), 3.0, 3.1, None, None, True, None, {"faceFt": [2, 3]})
    assert calm["label"] == "Good"
    ok = P.rate_hour("lagoon", (4, 300, 6), 3.0, 3.1, None, None, True, None, {"faceFt": [3, 4]})
    assert ok["label"] == "OK" and "surf at the inlet" in ok["reason"]
    hard = P.rate_hour("lagoon", (4, 300, 6), 3.0, 3.1, None, None, True, None, {"faceFt": [4, 6]})
    assert hard["label"] == "Hard" and "paddle out of the lagoon" in hard["reason"]
    assert "agua-hedionda" in P.EXIT_SURF


def test_swamis_is_rated_without_surf():
    ids = {s[0] for s in P.PADDLE_SPOTS}
    assert "swamis-paddle" in ids and P.SURF_UNSCORED <= ids
