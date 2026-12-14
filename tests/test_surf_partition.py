"""Unit tests for physics.partition_swells (spectral swell-train splitting).

Pure math, no network — synthetic frequency spectra with known peaks.
"""
import math

from src.surf.physics import partition_swells, spectral_hs


def _grid(f_lo=0.03, f_hi=0.5, df=0.005):
    n = int(round((f_hi - f_lo) / df)) + 1
    return [round(f_lo + i * df, 5) for i in range(n)], [df] * n


def _spectrum(peaks):
    """peaks = [(f0, sigma, amp, dir_deg)] -> (freqs, dfs, energy, dirs).

    energy is the sum of Gaussian bumps; each band's direction is the
    direction of the peak contributing the most energy at that frequency.
    """
    freqs, dfs = _grid()
    energy, dirs = [], []
    for f in freqs:
        contrib = [(amp * math.exp(-((f - f0) / sigma) ** 2), d) for (f0, sigma, amp, d) in peaks]
        e = sum(c for c, _ in contrib)
        energy.append(e)
        dirs.append(max(contrib, key=lambda c: c[0])[1] if contrib else float("nan"))
    return freqs, dfs, energy, dirs


def test_empty_and_zero():
    assert partition_swells([], [], [], []) == []
    f, d = _grid()
    assert partition_swells(f, d, [0.0] * len(f), [math.nan] * len(f)) == []


def test_single_peak():
    f, d, e, dr = _spectrum([(0.08, 0.012, 10.0, 280.0)])          # ~12.5 s
    trains = partition_swells(f, d, e, dr)
    assert len(trains) == 1
    t = trains[0]
    assert abs(t["tpS"] - 1 / 0.08) < 1.0
    assert abs(((t["dpDeg"] - 280.0 + 180) % 360) - 180) < 4.0
    assert abs(t["hsM"] - spectral_hs(f, d, e)) < 1e-6
    assert abs(t["share"] - 1.0) < 1e-9


def test_two_well_separated_trains_ordered_by_height():
    # Long-period groundswell (bigger) + short-period windsea.
    f, d, e, dr = _spectrum([(0.07, 0.010, 12.0, 270.0),          # ~14.3 s, from W
                             (0.18, 0.015, 4.0, 200.0)])          # ~5.6 s, from SSW
    trains = partition_swells(f, d, e, dr)
    assert len(trains) == 2
    swell, windsea = trains
    assert swell["hsM"] > windsea["hsM"]                          # sorted by height
    assert abs(swell["tpS"] - 1 / 0.07) < 1.2
    assert abs(windsea["tpS"] - 1 / 0.18) < 1.2
    assert abs(((swell["dpDeg"] - 270 + 180) % 360) - 180) < 6.0
    assert abs(((windsea["dpDeg"] - 200 + 180) % 360) - 180) < 6.0


def test_energy_conserved_across_partitions():
    f, d, e, dr = _spectrum([(0.07, 0.010, 12.0, 270.0), (0.18, 0.015, 4.0, 200.0)])
    trains = partition_swells(f, d, e, dr, max_trains=99, min_share=0.0, prom_frac=0.0)
    combined = math.sqrt(sum(t["hsM"] ** 2 for t in trains))
    assert abs(combined - spectral_hs(f, d, e)) < 1e-6
    assert abs(sum(t["share"] for t in trains) - 1.0) < 1e-6


def test_tiny_bump_filtered_out():
    f, d, e, dr = _spectrum([(0.07, 0.010, 12.0, 270.0),
                             (0.18, 0.015, 4.0, 200.0),
                             (0.33, 0.010, 0.25, 150.0)])         # negligible
    trains = partition_swells(f, d, e, dr)
    assert len(trains) == 2                                       # the 3rd is dropped
    assert all(t["share"] >= 0.12 for t in trains)


def test_direction_wraparound_circular_mean():
    f, d, e, dr = _spectrum([(0.08, 0.012, 10.0, 358.0)])
    dr = [2.0 if i % 2 else 354.0 for i in range(len(f))]         # straddles North
    t = partition_swells(f, d, e, dr)[0]
    assert abs(((t["dpDeg"] - 0 + 180) % 360) - 180) < 6.0        # ~0/360, not ~178


def test_swell_partitions_integration(monkeypatch):
    """forecast.swell_partitions glue: time keying, rounding, ordering, None dir."""
    import datetime
    from src.surf import forecast
    f, d, e, dr = _spectrum([(0.07, 0.010, 12.0, 270.0), (0.18, 0.015, 4.0, 200.0)])
    spec = {"waveTime": [1000, 2000], "waveFrequency": f, "waveBandwidth": d,
            "waveEnergyDensity": [e, e], "waveMeanDirection": [dr, dr],
            "waveFlagPrimary": [1, 1]}
    monkeypatch.setattr(forecast.C, "mop_url", lambda *a, **k: "dummy", raising=False)
    monkeypatch.setattr(forecast.C, "spectra", lambda *a, **k: spec, raising=False)
    out = forecast.swell_partitions("BP100", "ecmwf_fc", datetime.datetime(2026, 1, 1))
    assert set(out) == {1000, 2000}
    for trains in out.values():
        assert len(trains) == 2
        assert trains[0]["hsM"] >= trains[1]["hsM"]            # sorted by height
        assert set(trains[0]) == {"hsM", "tpS", "dpDeg", "share"}
        assert isinstance(trains[0]["dpDeg"], int)             # rounded, not NaN

    # waveFlagPrimary != 1 -> that time is skipped (unreliable spectrum).
    spec["waveFlagPrimary"] = [1, 0]
    out2 = forecast.swell_partitions("BP100", "ecmwf_fc", datetime.datetime(2026, 1, 1))
    assert set(out2) == {1000}
