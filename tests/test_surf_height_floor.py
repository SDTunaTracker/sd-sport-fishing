"""Oversized-surf must never read FLAT. The height preference curve
(_height_score) floors the oversized side instead of collapsing to 0, so a
genuinely huge day is challenging/closed-out (POOR-ish), not flat. The floor
only engages above the per-break ceiling d, so no normal-sized forecast shifts.
(src/surf/forecast._height_score + rate)"""
from src.surf.forecast import _height_score, _trap, rate

# beach curve: a=1.5, b=3, c=6, d=10
BEACH = (1.5, 3, 6, 10)
B = {"type": "beach", "swell": (250, 290), "tide": (0, 6), "potential": 5.0}
NORMAL = 270.0


def _r(face, speed=5, wfrom=90):   # clean light-offshore so only height drives it
    return rate(face_mid_ft=face, tp=15.0, dp=270.0, wind=(speed, wfrom, speed + 3),
                tide_ft=3.0, b=B, normal=NORMAL)


def test_tiny_surf_is_flat():
    # below a (1.5 ft) really is flat — that's correct, unchanged
    assert _height_score(1.0, *BEACH) == 0.0
    assert _r(1.0)["label"] == "FLAT"


def test_ideal_size_scores_full():
    assert _height_score(4.0, *BEACH) == 1.0


def test_huge_day_is_not_flat():
    # 14 ft face on a beach break: the bug made this 0 -> FLAT. Now floored.
    assert _height_score(14.0, *BEACH) == 0.2
    r = _r(14.0)
    assert r["label"] != "FLAT"
    assert r["label"] in ("POOR", "POOR–FAIR", "FAIR")


def test_floor_only_above_ceiling():
    # Everything up to ~9.2 ft is byte-identical to the old trapezoid, so no
    # normal-sized forecast (current data maxes ~7 ft) changes at all.
    for x10 in range(16, 93):              # 1.6 .. 9.2 ft
        x = x10 / 10.0
        assert abs(_height_score(x, *BEACH) - _trap(x, *BEACH)) < 1e-9, x


def test_monotonic_non_increasing_past_peak():
    # once past the ideal band the score never rises again (no big- get-better bug)
    xs = [6, 7, 8, 9, 10, 12, 20]
    vals = [_height_score(x, *BEACH) for x in xs]
    assert all(vals[i] >= vals[i + 1] - 1e-9 for i in range(len(vals) - 1)), vals
    assert vals[-1] == 0.2            # 20 ft still floored, not zero
