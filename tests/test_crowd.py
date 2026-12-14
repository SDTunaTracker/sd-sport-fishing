"""Tests for the surfer-crowd counter's pure logic (no CV / network)."""
from tools.crowd.aggregate import (
    point_in_poly, in_surf_zone, count_in_frame, smooth_count,
    crowd_level, make_record, hourly_profile,
)

ROI = [(0.04, 0.46), (0.95, 0.40), (0.97, 0.62), (0.03, 0.70)]


def test_point_in_poly_basic():
    sq = [(0, 0), (1, 0), (1, 1), (0, 1)]
    assert point_in_poly(0.5, 0.5, sq)
    assert not point_in_poly(1.5, 0.5, sq)
    assert not point_in_poly(-0.1, 0.5, sq)
    assert not point_in_poly(0.5, 0.5, [(0, 0), (1, 0)])  # degenerate


def test_in_surf_zone_uses_waterline():
    # centre inside ROI band
    assert in_surf_zone({"cx": 0.5, "cy": 0.5, "by": 0.55}, ROI)
    # a person on the dry beach (waterline well below ROI) is excluded
    assert not in_surf_zone({"cx": 0.5, "cy": 0.85, "by": 0.92}, ROI)
    # falls back to cy when by missing
    assert in_surf_zone({"cx": 0.5, "cy": 0.55}, ROI)


def test_count_in_frame_gates_class_conf_and_roi():
    dets = [
        {"cls": "person", "conf": 0.9, "cx": 0.5, "cy": 0.5, "by": 0.55},   # count
        {"cls": "person", "conf": 0.1, "cx": 0.5, "cy": 0.5, "by": 0.55},   # low conf -> no
        {"cls": "person", "conf": 0.9, "cx": 0.5, "cy": 0.9, "by": 0.95},   # on beach -> no
        {"cls": "surfboard", "conf": 0.9, "cx": 0.5, "cy": 0.5, "by": 0.55},# not person -> no
        {"cls": "person", "conf": 0.8, "cx": 0.2, "cy": 0.5, "by": 0.6},    # count
    ]
    assert count_in_frame(dets, ROI, min_conf=0.25) == 2


def test_smooth_count_median_rejects_transients():
    assert smooth_count([5, 6, 5, 20, 5, 6, 5]) == 5     # one false spike ignored
    assert smooth_count([0, 5, 6, 0, 5, 6, 5]) == 5      # dropped frames ignored
    assert smooth_count([]) == 0
    assert smooth_count([None, 4, 4]) == 4


def test_crowd_level_buckets():
    th = (1, 6, 14, 26)
    assert crowd_level(0, th) == "empty"
    assert crowd_level(1, th) == "light"
    assert crowd_level(5, th) == "light"
    assert crowd_level(6, th) == "moderate"
    assert crowd_level(14, th) == "crowded"
    assert crowd_level(30, th) == "packed"


def test_make_record_shape():
    r = make_record("oceanside-pier", "2026-12-14T09:00:00-08:00", 8, frames=7, conf_mean=0.71)
    assert r["spot"] == "oceanside-pier"
    assert r["surfers"] == 8 and r["level"] == "moderate"
    assert r["frames"] == 7 and r["confMean"] == 0.71


def test_hourly_profile_averages_by_local_hour():
    recs = [
        {"t": "2026-12-14T09:00:00-08:00", "surfers": 10},
        {"t": "2026-12-15T09:30:00-08:00", "surfers": 6},
        {"t": "2026-12-14T15:00:00-08:00", "surfers": 20},
    ]
    prof = hourly_profile(recs)
    assert prof[9] == 8.0      # (10 + 6) / 2
    assert prof[15] == 20.0
