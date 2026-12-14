"""The wind guardrail: clearly wind-compromised surf can't earn a top rating,
however good the swell. Only the onshore family is capped; clean wind is
untouched. (src/surf/forecast.rate + WIND_CEIL)"""
from src.surf.forecast import rate

# A good-swell day so height/period/direction all score ~1 and only wind varies.
# Break faces west (normal 270): offshore wind is from the east (~90), onshore
# from the west (~270).
B = {"type": "beach", "swell": (250, 290), "tide": (0, 6), "potential": 5.0}
NORMAL = 270.0
GOOD = dict(face_mid_ft=4.0, tp=15.0, dp=270.0, tide_ft=3.0, b=B, normal=NORMAL)


def _r(speed, wfrom):
    return rate(wind=(speed, wfrom, speed + 3), **GOOD)


def test_clean_day_untouched():
    r = _r(5, 90)        # light offshore
    assert r["windType"] == "offshore"
    assert r["label"] == "FAIR–GOOD"           # still the top model rating
    assert r["score"] >= 3.0


def test_blown_out_capped_to_poor():
    r = _r(20, 270)      # 20 kt straight onshore
    assert r["windType"] == "blown out"
    assert r["label"] == "POOR"                # was FAIR–GOOD before the guardrail
    assert r["score"] <= 1.5


def test_onshore_capped_to_poor_fair():
    r = _r(10, 270)      # 10 kt onshore
    assert r["windType"] == "onshore"
    assert r["label"] == "POOR–FAIR"
    assert r["score"] <= 2.24


def test_bumpy_capped_to_fair():
    r = _r(7, 270)       # 7 kt onshore
    assert r["windType"] == "bumpy"
    assert r["label"] == "FAIR"                # not FAIR–GOOD, and not faded away silently
    assert 2.5 <= r["score"] <= 3.0


def test_light_onshore_not_capped():
    # under 6 kt onshore is "light onshore" (sw 0.8) — surfable, so NOT capped
    r = _r(4, 270)
    assert r["windType"] == "light onshore"
    assert r["label"] == "FAIR–GOOD"


def test_guardrail_never_raises():
    # a poor-swell day stays poor; the cap is a min(), never a floor
    r = rate(face_mid_ft=0.6, tp=7.0, dp=270.0, tide_ft=3.0, b=B, normal=NORMAL,
             wind=(20, 270, 23))
    assert r["score"] <= 1.5


def test_strong_cross_capped():
    # 20 kt cross-shore (from the south at a west-facing break) is choppy -> capped
    r = _r(20, 180)
    assert r["windType"] == "cross"
    assert r["label"] in ("POOR", "POOR–FAIR")   # not FAIR–GOOD
    assert r["score"] <= 2.24


def test_light_cross_not_capped():
    r = _r(5, 180)
    assert r["windType"] == "cross"
    assert r["label"] == "FAIR–GOOD"             # light cross is fine


def test_strong_offshore_not_capped():
    # 30 kt offshore has a low wind score (0.4) but holds the face — must NOT cap
    r = _r(30, 90)
    assert r["windType"] == "offshore"
    assert r["label"] == "FAIR–GOOD"
