"""NOAA CoastWatch ERDDAP put the GitHub runners on its blacklist (HTTP 403,
~2026-11-25) after many small per-point MUR requests every hour. MUR is now one
regional request a day (src/mur.py), throttled with upwelling and chlorophyll
by src/erddap_guard.py, and points are read from that cache."""
import json
import sqlite3
from datetime import date, datetime, timedelta, timezone

import pytest

from src import erddap_guard as G
from src import mur, sst

NOW = datetime(2026, 11, 30, 14, 40, tzinfo=timezone.utc)
TODAY = date(2026, 11, 30)


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    mur._CACHE.clear()
    monkeypatch.setattr(mur, "_refreshed", False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    yield
    mur._CACHE.clear()


class Resp:
    def __init__(self, status, payload=None, text=""):
        self.status_code, self._p, self.text = status, payload, text

    def json(self):
        return self._p


class Session:
    def __init__(self, *resps):
        self.resps, self.urls = list(resps), []

    def get(self, url, **kw):
        self.urls.append(url)
        return self.resps.pop(0)


def _payload(days, sst=20.0):
    rows = []
    for d in days:
        for i in range(8):
            for j in range(8):
                la, lo = round(32.0 + 0.04 * i, 2), round(-118.6 + 0.04 * j, 2)
                v = None if (i, j) == (2, 2) else sst + i * 0.1   # one masked cell
                rows.append([f"{d}T09:00:00Z", la, lo, v])
    return {"table": {"columnNames": ["time", "latitude", "longitude", "analysed_sst"], "rows": rows}}


def _grid_file(tmp_path, d="2026-11-25"):
    p = tmp_path / "sst_grid.json"
    p.write_text(json.dumps(mur.build_grid(d, [(la, lo, v) for _, la, lo, v in _payload([d])["table"]["rows"]])))
    return p


def test_guard_waits_a_day_after_ok_or_403_and_6h_after_errors():
    c = sqlite3.connect(":memory:")
    assert G.due(c, "mur", NOW)
    G.record(c, "mur", 403, False, NOW)
    assert G.state(c, "mur")["last_status"] == "blocked-403"
    assert not G.due(c, "mur", NOW + timedelta(hours=19))
    assert G.due(c, "mur", NOW + timedelta(hours=20))
    G.record(c, "mur", 503, False, NOW)
    assert G.due(c, "mur", NOW + timedelta(hours=6))
    G.record(c, "mur", 200, True, NOW)
    assert not G.due(c, "mur", NOW + timedelta(hours=12))
    assert G.state(c, "mur")["last_ok"].startswith("2026-11-30T14:40")


def test_refresh_one_request_writes_grid_and_serves_points(tmp_path):
    grid = _grid_file(tmp_path)
    c = sqlite3.connect(":memory:")
    s = Session(Resp(200, _payload(["2026-11-26", "2026-11-27"], sst=21.0)))
    msg = mur.refresh(c, today=TODAY, now=NOW, grid_path=grid, session=s)
    assert "+2 day(s)" in msg and len(s.urls) == 1
    assert "(2026-11-26T09:00:00Z):1:(last)" in s.urls[0] and "):4:(" in s.urls[0]
    assert json.loads(grid.read_text())["date"] == "2026-11-27"
    # Every point comes from the cache: no per-point request.
    rows = sst._fetch_mur(32.08, -118.52, date(2026, 11, 24), date(2026, 11, 27))
    assert [d.isoformat() for d, _ in rows] == ["2026-11-25", "2026-11-26", "2026-11-27"]
    # The masked cell resolves to its nearest valid neighbour.
    assert mur.point_value(mur._CACHE[date(2026, 11, 27)], 32.08, -118.52) is not None
    # Same day again: throttled, no request.
    s2 = Session()
    assert "skipped" in mur.refresh(c, today=TODAY + timedelta(days=3), now=NOW + timedelta(hours=1),
                                    grid_path=grid, session=s2)
    assert s2.urls == []


def test_refresh_403_keeps_grid_and_backs_off(tmp_path):
    grid = _grid_file(tmp_path)
    before = grid.read_text()
    c = sqlite3.connect(":memory:")
    s = Session(Resp(403, text="Your IP address is on this ERDDAP's request blacklist."))
    assert "HTTP 403" in mur.refresh(c, today=TODAY, now=NOW, grid_path=grid, session=s)
    assert grid.read_text() == before
    assert G.state(c, "mur")["last_status"] == "blocked-403"
    s2 = Session()
    mur.refresh(c, today=TODAY, now=NOW + timedelta(hours=5), grid_path=grid, session=s2)
    assert s2.urls == []


def test_current_grid_makes_no_request(tmp_path):
    grid = _grid_file(tmp_path, "2026-11-29")
    s = Session()
    assert "current" in mur.refresh(sqlite3.connect(":memory:"), today=TODAY, now=NOW, grid_path=grid, session=s)
    assert s.urls == []


def test_no_point_requests_on_github_actions(monkeypatch):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setattr(sst, "_fetch_erddap", lambda *a, **k: pytest.fail("per-point ERDDAP request"))
    assert sst._fetch_mur(32.0, -118.5, date(2026, 11, 1), date(2026, 11, 10)) == []


def test_manual_backfill_off_ci_still_requests(monkeypatch):
    called = []
    monkeypatch.setattr(sst, "_fetch_erddap", lambda *a, **k: called.append(a) or [])
    sst._fetch_mur(32.0, -118.5, date(2026, 11, 1), date(2026, 11, 10))
    assert called


def test_upwelling_stops_after_403(monkeypatch):
    from src import upwelling as U
    calls = []

    def fake_get(url, **kw):
        calls.append(url)
        return Resp(403, text="blacklist")
    monkeypatch.setattr(U.requests, "get", fake_get)
    assert U.fetch_upwelling_range(date(2025, 1, 1), date(2026, 11, 1)) == []
    assert len(calls) == 1 and U.last_status == 403
