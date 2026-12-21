"""Tide-stage breaking (EXPERIMENT, off by default).

The competitor/methodology audit surfaced one accuracy technique we don't
model: depth-limited surf height rises and falls with the tide (Hmax = γ·h,
h = still-water depth + tide). physics.bj_profile grew an optional `tide`
(metres) that raises the water column. This is OFF in production
(SURF_TIDE_BREAKING unset) and must be A/B'd on held-out observations before
being enabled, because it shifts the calibrated mean.

These tests pin: (1) tide=0 changes nothing, (2) the effect has the right sign
and is monotonic, (3) it stays small/bounded, (4) the production flag is off.
"""
from src.surf.physics import bj_profile
from src.surf import forecast


def _hb(tide):
    return bj_profile(2.0, 14, 10, 0.02, 270, 270, tide=tide)[0]


def test_tide_zero_is_identical():
    base = bj_profile(2.0, 14, 10, 0.02, 270, 270)[0]          # no tide arg
    assert _hb(0.0) == base                                     # explicit 0 == default
    assert base > 0


def test_higher_tide_bigger_surf_monotonic():
    # depth-limited breaking: deeper water (higher tide) -> waves break bigger
    lo, mid, hi = _hb(-1.5), _hb(0.0), _hb(1.5)
    assert lo < mid < hi
    # and strictly monotonic across the range
    vals = [_hb(t) for t in (-1.5, -1.0, -0.5, 0.0, 0.5, 1.0, 1.5)]
    assert all(vals[i] < vals[i + 1] for i in range(len(vals) - 1)), vals


def test_effect_is_bounded_and_sensible():
    base = _hb(0.0)
    # a ~1.5 m tide swing should nudge, not transform, the height (profile starts
    # at the 10 m MOP point, so tide is a small fraction) — guards against a bug
    # that makes tide dominate.
    assert abs(_hb(1.5) / base - 1) < 0.10
    assert abs(_hb(-1.5) / base - 1) < 0.10


def test_negative_tide_floor_does_not_crash():
    # an extreme low tide must not drive the starting depth <= 0
    assert _hb(-9.9) > 0


def test_production_flag_is_off_by_default():
    # with SURF_TIDE_BREAKING unset, the forecast is byte-identical (tide=0 path)
    assert forecast.TIDE_BREAKING is False
