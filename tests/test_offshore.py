"""Fishing-grounds marine read: the 'fishable' rating, day summary and build
shape. Pure logic — no network. (src/surf/offshore)"""
from src.surf.offshore import (rate_conditions, summarize_day, build, GROUNDS,
                               _haversine_nm, _bearing, PT_LOMA)


# ── rate_conditions: worse of seas and wind drives the label ──────────────────
def test_calm_is_prime():
    assert rate_conditions(2.0, 6.0) == ("prime", "Prime")


def test_light_is_fishable():
    assert rate_conditions(4.0, 12.0) == ("good", "Fishable")


def test_wind_alone_downgrades():
    # flat seas but 24 kt wind -> rough, not prime
    assert rate_conditions(2.0, 24.0)[0] == "rough"


def test_seas_alone_downgrade():
    # light wind but 9 ft seas -> rough
    assert rate_conditions(9.0, 8.0)[0] == "rough"


def test_worse_of_the_two_wins():
    # 6 ft seas (fair) + 26 kt wind (rough) -> rough
    assert rate_conditions(6.0, 26.0)[0] == "rough"


def test_gale_is_dangerous():
    assert rate_conditions(12.0, 35.0) == ("gale", "Dangerous")


def test_unknowns_ignored():
    assert rate_conditions(None, 6.0) == ("prime", "Prime")
    assert rate_conditions(3.0, None) == ("prime", "Prime")
    assert rate_conditions(None, None) == ("unknown", "No data")


# ── summarize_day ────────────────────────────────────────────────────────────
def _hours(sea, wind, gust, dawn_wind):
    rows = []
    for h in range(0, 24):
        w = dawn_wind if 5 <= h <= 9 else wind
        rows.append({"hour": h, "seaFt": sea, "swellFt": sea * 0.8, "swellS": 12,
                     "swellDir": 270, "windKt": w, "windDir": 300, "gustKt": gust})
    return rows


def test_day_rating_uses_peak_wind():
    # calm dawn but strong afternoon wind -> the day reads rough (honest worst)
    d = summarize_day(_hours(3.0, 24.0, 30.0, 6.0))
    assert d["rate"] == "rough"
    assert d["windHi"] == 24
    assert d["dawnWindKt"] == 6          # the calmer dawn window is reported separately


def test_day_ranges_and_swell():
    d = summarize_day(_hours(4.0, 10.0, 14.0, 8.0))
    assert d["seaLo"] == 4.0 and d["seaHi"] == 4.0
    assert d["label"] == "Fishable"
    assert d["swellS"] == 12 and d["swellDir"] == 270


# ── build: shape, ordering, distance ─────────────────────────────────────────
def test_build_shape_and_distance_ordering():
    # minimal synthetic marine+wind for every ground, one day of 24 hours
    marine, wind = [], []
    for _ in GROUNDS:
        times = [f"2026-12-20T{h:02d}:00" for h in range(24)]
        marine.append({"hourly": {"time": times,
                                  "wave_height": [1.0] * 24, "swell_wave_height": [0.8] * 24,
                                  "swell_wave_period": [12] * 24, "swell_wave_direction": [270] * 24}})
        wind.append({"hourly": {"time": times, "wind_speed_10m": [8.0] * 24,
                                "wind_direction_10m": [300] * 24, "wind_gusts_10m": [12.0] * 24}})
    payload = build(GROUNDS, marine, wind)
    g = payload["grounds"]
    assert len(g) == len(GROUNDS)
    # ordered nearest-first from Point Loma
    nms = [x["nm"] for x in g]
    assert nms == sorted(nms)
    # the 9 Mile really is ~9 nm out and first
    assert g[0]["id"] == "nine-mile" and 6 <= g[0]["nm"] <= 14
    # each ground has a day with a rating + bearing label
    d0 = g[0]["days"][0]
    assert d0["label"] == "Fishable" and d0["wd"] == "Sun"   # 2026-12-20 is a Sunday
    assert g[0]["bearing"] in ("W", "WSW", "SW", "WNW")


def test_cortes_is_long_range():
    nm = _haversine_nm(PT_LOMA, (32.45, -119.18))
    assert nm > 90      # Cortes is a genuine long-range run
