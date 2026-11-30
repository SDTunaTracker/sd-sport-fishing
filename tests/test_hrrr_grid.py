"""src/hrrr_grid.py: Open-Meteo HRRR responses -> web/api/v1/hrrr_wind.json."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from src import hrrr_grid as H

N = H.GRID["nx"] * H.GRID["ny"]
NOW = datetime(2026, 11, 30, 16, 42, tzinfo=timezone.utc)


def _locs(hours=50, horizon=45, t0="2026-11-30T16:00"):
    base = datetime.fromisoformat(t0)
    t = [(base + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(hours)]
    return [{"hourly": {"time": t,
                        "wind_speed_10m": [p / 10 + h if h < horizon else None for h in range(hours)],
                        "wind_direction_10m": [300 if h < horizon else None for h in range(hours)]}}
            for p in range(N)]


def test_grid_covers_oceanside_to_the_border_and_catalina():
    pts = H.grid_points()
    assert len(pts) == N == 216
    assert pts[0] == (33.6, -118.7) and pts[-1] == (32.5, -117.0)       # row-major, north-west first
    lats = {p[0] for p in pts}
    lons = {p[1] for p in pts}
    assert min(lats) <= 32.53 and max(lats) >= 33.45                    # border … Catalina (Avalon 33.34)
    assert min(lons) <= -118.6 and max(lons) >= -117.2                  # San Clemente Island … the coast


def test_build_stops_at_hrrr_horizon_and_starts_this_hour():
    g = H.build(_locs(), NOW)
    assert g["start"] == "2026-11-30T16:00:00Z" and g["model"] == "HRRR" and g["grid"] == H.GRID
    assert len(g["wind"]["speed"]) == 45 and len(g["wind"]["speed"][0]) == N
    assert g["wind"]["speed"][1][10] == 2.0 and g["wind"]["dir"][0][0] == 300


def test_build_rejects_short_or_wrong_responses():
    with pytest.raises(ValueError):
        H.build(_locs()[:-1], NOW)
    with pytest.raises(ValueError):
        H.build(_locs(t0="2026-11-29T00:00", hours=10), NOW)


def test_fetch_batches_and_waits_on_429(monkeypatch):
    calls, sleeps = [], []

    class R:
        def __init__(self, code, body=None):
            self.status_code, self.body, self.headers = code, body, {"Retry-After": "9"}

        def raise_for_status(self):
            if self.status_code >= 400:
                raise RuntimeError(self.status_code)

        def json(self):
            return self.body

    seq = iter([R(429)] + [None] * 10)

    def get(url, params=None, headers=None, timeout=None):
        calls.append(params)
        r = next(seq)
        n = len(params["latitude"].split(","))
        return r or R(200, [{"hourly": {}}] * n)

    monkeypatch.setattr(H.requests, "get", get)
    out = H.fetch(sleep=sleeps.append)
    assert len(out) == N
    assert len(calls) == 1 + -(-N // H.BATCH)                          # 3 batches + the retried one
    assert all(c["models"] == "gfs_hrrr" for c in calls)
    assert sleeps[0] == 9.0                                           # honours Retry-After


def test_refreshes_only_when_three_hours_old(tmp_path):
    p = tmp_path / "hrrr_wind.json"
    assert H.stale(p, NOW)
    p.write_text(json.dumps({"generated": (NOW - timedelta(hours=1)).isoformat()}), encoding="utf-8")
    assert not H.stale(p, NOW)
    assert H.run(out=p, now=NOW) is None                               # fresh: no requests
    p.write_text(json.dumps({"generated": (NOW - timedelta(hours=3)).isoformat()}), encoding="utf-8")
    assert H.stale(p, NOW)


def test_published_file_is_small_and_sane():
    p = H.OUT
    if not p.exists():
        pytest.skip("no hrrr_wind.json yet")
    import gzip
    raw = p.read_bytes()
    assert len(gzip.compress(raw)) < 300_000
    g = json.loads(raw)
    assert g["grid"] == H.GRID and 24 <= len(g["wind"]["speed"]) <= H.HOURS
