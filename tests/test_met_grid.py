"""src/met_grid.py: Open-Meteo responses -> web/api/v1/met_grid.json."""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from src import met_grid as M

N = M.GRID["nx"] * M.GRID["ny"]


def _times(start="2026-11-27T00:00", hours=96):   # forecast_days=4
    t0 = datetime.fromisoformat(start)
    return [(t0.replace(tzinfo=None) + __import__("datetime").timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M")
            for h in range(hours)]


def _locs(fields: dict):
    t = _times()
    return [{"hourly": {"time": t, **{f: [fn(p, h) for h in range(len(t))] for f, fn in fields.items()}}}
            for p in range(N)]


WIND = _locs({"windspeed_10m": lambda p, h: p + h / 10, "winddirection_10m": lambda p, h: 270})
MARINE = _locs({"swell_wave_height": lambda p, h: None if p == 0 else 1.234,
                "swell_wave_direction": lambda p, h: 250, "swell_wave_period": lambda p, h: 14.04})


def test_grid_matches_charts_jsx_row_major():
    lats, lons = M.grid_points()
    assert len(lats) == N and lats[0] == "35.00" and lons[0] == "-121.00"
    assert lats[-1] == "31.00" and lons[-1] == "-117.00" and lats[9] == "34.50"


def test_build_starts_at_the_current_utc_hour():
    now = datetime(2026, 11, 27, 17, 42, tzinfo=timezone.utc)
    g = M.build(WIND, MARINE, now)
    assert g["start"] == "2026-11-27T17:00:00Z" and g["grid"] == M.GRID
    assert len(g["wind"]["speed"]) == M.HOURS and len(g["wind"]["speed"][0]) == N
    assert g["wind"]["speed"][0][3] == 4.7          # point 3, hour index 17
    assert g["wind"]["dir"][0][0] == 270
    assert g["swell"]["height"][0][0] is None        # land point stays null
    assert g["swell"]["height"][0][1] == 1.23 and g["swell"]["period"][0][1] == 14.0


def test_build_rejects_wrong_point_count_and_missing_hour():
    with pytest.raises(ValueError):
        M.build(WIND[:-1], MARINE, datetime(2026, 11, 27, 1, tzinfo=timezone.utc))
    with pytest.raises(ValueError):
        M.build(WIND, MARINE, datetime(2026, 12, 5, 1, tzinfo=timezone.utc))


# ── resilience (batched requests, retries, keeping the last good frames) ────────────────────
import json as _json

import requests as _rq


class _R:
    def __init__(self, code=200, body=None, headers=None):
        self.status_code, self._body, self.headers = code, body, headers or {}

    def raise_for_status(self):
        if self.status_code >= 400:
            raise _rq.HTTPError(f"HTTP {self.status_code}", response=self)

    def json(self):
        return self._body


def _answer(params, fields):
    k = len(params["latitude"].split(","))
    src = WIND if "windspeed_10m" in fields else MARINE
    return [src[0]] * k


def test_fetch_batches_and_retries_a_timeout(monkeypatch):
    calls, sleeps = [], []
    state = {"failed": False}

    def get(url, params=None, headers=None, timeout=None):
        calls.append(params)
        if not state["failed"]:
            state["failed"] = True
            raise _rq.ReadTimeout("read timed out")
        return _R(200, _answer(params, params["hourly"]))

    monkeypatch.setattr(M.requests, "get", get)
    out = M._fetch(M.MARINE_URL, "swell_wave_height", None, sleep=sleeps.append)
    assert len(out) == N and len(calls) == N // M.BATCH + 1       # 3 batches + 1 retry
    assert sleeps == [5.0] and all(c["forecast_days"] == 4 for c in calls)


def test_429_waits_for_retry_after(monkeypatch):
    seq = iter([_R(429, headers={"Retry-After": "20"})] + [None] * 5)
    sleeps = []

    def get(url, params=None, headers=None, timeout=None):
        r = next(seq)
        return r or _R(200, _answer(params, params["hourly"]))

    monkeypatch.setattr(M.requests, "get", get)
    M._fetch(M.WIND_URL, "windspeed_10m", None, sleep=sleeps.append)
    assert sleeps == [20.0]


def test_marine_down_keeps_the_last_swell_frames_shifted(monkeypatch, tmp_path):
    now = datetime(2026, 11, 27, 17, 10, tzinfo=timezone.utc)
    out = tmp_path / "met_grid.json"
    prev = M.build(WIND, MARINE, datetime(2026, 11, 27, 15, 0, tzinfo=timezone.utc))   # 2 h older
    out.write_text(_json.dumps(prev), encoding="utf-8")

    def get(url, params=None, headers=None, timeout=None):
        if "marine" in url:
            raise _rq.ReadTimeout("read timed out")
        return _R(200, _answer(params, params["hourly"]))

    monkeypatch.setattr(M.requests, "get", get)
    g = M.run(out=out, now=now, sleep=lambda s: None)
    assert g["start"] == "2026-11-27T17:00:00Z" and g["stale"] == {"swell": prev["generated"]}
    assert g["swell"]["height"][0] == prev["swell"]["height"][2]        # shifted by the 2 hours
    assert g["swell"]["height"][-1] == [None] * N                       # hours the old file didn't cover
    assert len(g["swell"]["height"]) == len(g["wind"]["speed"]) == M.HOURS
    assert g["wind"]["speed"][0][1] == round(17 / 10, 1)                # wind is fresh (hour 17)


def test_both_down_raises_so_the_old_file_stays(monkeypatch, tmp_path):
    def get(url, params=None, headers=None, timeout=None):
        raise _rq.ConnectTimeout("no")

    monkeypatch.setattr(M.requests, "get", get)
    with pytest.raises(RuntimeError):
        M.run(out=tmp_path / "met_grid.json", now=datetime(2026, 11, 27, 17, tzinfo=timezone.utc), sleep=lambda s: None)
