"""Tide flow along race legs (src/paddle/forecast.flow_rel)."""
from datetime import datetime, timezone

from src.paddle import forecast as F

T = datetime(2027, 1, 30, 17, 20, tzinfo=timezone.utc)
H = int(T.timestamp()) // 3600 * 3600
# Mission Bay inlet at the origin of this toy: a leg due east of it, heading east (away from the inlet)
LEG = {"water": "bay", "bearing": 90, "midLat": 32.7566, "midLon": -117.23}
INLET = (32.7566, -117.2530)


def tide(rate):
    return ({H: 3.0, H + 3600: 3.0 + rate}, *INLET)


def test_flood_runs_away_from_the_inlet():
    assert F.flow_rel(LEG, None, T, tide(0.6)) == ("with", "tide")
    assert F.flow_rel({**LEG, "bearing": 270}, None, T, tide(0.6)) == ("against", "tide")


def test_ebb_runs_back_to_the_inlet():
    assert F.flow_rel(LEG, None, T, tide(-0.6)) == ("against", "tide")


def test_slack_cross_and_ocean_legs_say_nothing():
    assert F.flow_rel(LEG, None, T, tide(0.1))[0] is None            # tide barely moving
    assert F.flow_rel({**LEG, "bearing": 0}, None, T, tide(0.6))[0] is None   # flow across the leg
    assert F.flow_rel({**LEG, "water": "ocean"}, None, T, tide(0.6)) == (None, None)
    assert F.flow_rel(LEG, None, T, None) == (None, None)


def test_a_current_prediction_wins_over_the_tide():
    assert F.flow_rel(LEG, -0.8, T, tide(0.6)) == ("against", "current")
    assert F.flow_rel(LEG, 0.1, T, tide(0.6)) == (None, "current")


def test_every_tide_flow_course_exists():
    for cid in F.TIDE_FLOW:
        assert (F.CO.COURSES / f"{cid}.geojson").exists(), cid
