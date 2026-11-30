"""MUR SST (JPL jplMURSST41): one regional ERDDAP request a day, every point read from it.

Before 2026-11-30 each SST point (4 San Diego, 5 OC/LA) was its own ERDDAP
request, repeated on full runs, and the workflow fetched the Charts grid
separately. That volume is the likely reason NOAA CoastWatch put the GitHub
Actions runners on its request blacklist (see src/erddap_guard.py, which also
has the admin contact).

Now the pipeline calls `refresh(conn)` once per full run:
  * at most one ERDDAP request per ~day (erddap_guard), for every day after
    the newest one in web/sst_grid.json (up to WINDOW_DAYS back), as a single
    stride-4 (0.04 deg) subset of the Charts box;
  * web/sst_grid.json is written from the newest day (the workflow no longer
    fetches it);
  * the days are kept in memory for this process, and `point_series()` reads
    every SST point from them (the nearest valid cell, so land-masked coastal
    points still resolve).

After `refresh()` has run, src.sst._fetch_mur serves points from this cache
only and makes no request; it also never makes per-point requests under
GitHub Actions. Manual backfills from the owner's PC still request points.

Sources, in order. Only PFEG's CoastWatch West Coast node publishes the
global MUR v4.1 dataset on ERDDAP. Checked 2026-11-30: CoastWatch central
(coastwatch.noaa.gov) and PolarWatch have only an East Coast MUR set
(2003-2021); NCEI's GHRSST archive ends in 2023; the AWS mur-sst Zarr ends
around 2020; PO.DAAC needs an Earthdata login. Add a source here (same
griddap variable and grid) if an official one appears.
"""
from __future__ import annotations

import json
import logging
import math
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

from . import erddap_guard as G

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[1]
GRID_OUT = ROOT / "web" / "sst_grid.json"
GUARD_KEY = "mur"
SOURCES: list[tuple[str, str]] = [
    ("PFEG CoastWatch West Coast", "https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41.json"),
]
BBOX = {"lat_min": 30.0, "lat_max": 34.5, "lon_min": -121.5, "lon_max": -116.0}
STRIDE = 4            # every 4th 0.01-deg cell: 0.04 deg, ~15.6k cells a day
WINDOW_DAYS = 10      # never ask for more than this many days in one request
POINT_RADIUS = 0.07   # deg: search this far for a valid (unmasked) cell
UA = "thetunatracker.com/sst-ingest"

_CACHE: dict[date, dict] = {}
_refreshed = False


def point_requests_allowed() -> bool:
    """Per-point ERDDAP requests: only for manual backfills off GitHub Actions."""
    return not _refreshed and os.environ.get("GITHUB_ACTIONS") != "true"


def newest() -> date | None:
    """Newest MUR day in the in-process cache (None before refresh())."""
    return max(_CACHE) if _CACHE else None


def covers(start: date, end: date) -> bool:
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    return bool(days) and all(d in _CACHE for d in days)


# ── grid build (same output shape the workflow step used to write) ───────────

def build_grid(date_str: str, rows: list[tuple[float, float, float | None]]) -> dict:
    """rows: (lat, lon, sst_c or None). Raises ValueError if the grid is too small."""
    if len(rows) < 20:
        raise ValueError(f"too few rows: {len(rows)}")
    lat_set = {round(la, 4) for la, lo, v in rows if v is not None}
    lon_set = {round(lo, 4) for la, lo, v in rows if v is not None}
    lats, lons = sorted(lat_set), sorted(lon_set)
    ny, nx = len(lats), len(lons)
    if ny < 5 or nx < 5:
        raise ValueError(f"grid too small: {ny}x{nx}")
    li = {v: i for i, v in enumerate(lats)}
    oi = {v: i for i, v in enumerate(lons)}
    values = [None] * (ny * nx)
    for la, lo, v in rows:
        if v is None:
            continue
        a, b = li.get(round(la, 4)), oi.get(round(lo, 4))
        if a is not None and b is not None:
            values[a * nx + b] = round(v, 3)
    return {
        "date": date_str,
        "latMin": BBOX["lat_min"], "latMax": BBOX["lat_max"],
        "lonMin": BBOX["lon_min"], "lonMax": BBOX["lon_max"],
        "ny": ny, "nx": nx,
        "dlat": round(lats[1] - lats[0], 5) if ny > 1 else 0.04,
        "dlon": round(lons[1] - lons[0], 5) if nx > 1 else 0.04,
        "lats": lats, "lons": lons, "values_c": values,
    }


def parse_rows(payload: dict) -> dict[str, list[tuple[float, float, float | None]]]:
    """ERDDAP griddap .json table -> {YYYY-MM-DD: [(lat, lon, sst_c)]}."""
    tbl = payload.get("table", {})
    cols = tbl.get("columnNames", [])
    ti, la, lo, si = (cols.index(k) for k in ("time", "latitude", "longitude", "analysed_sst"))
    out: dict[str, list] = {}
    for r in tbl.get("rows", []):
        v = r[si]
        if v is not None:
            v = float(v)
            if v > 200:          # Kelvin guard
                v -= 273.15
        out.setdefault(str(r[ti])[:10], []).append((float(r[la]), float(r[lo]), v))
    return out


def subset_url(base: str, start: date) -> str:
    b, s = BBOX, STRIDE
    return (f"{base}?analysed_sst[({start.isoformat()}T09:00:00Z):1:(last)]"
            f"[({b['lat_min']}):{s}:({b['lat_max']})][({b['lon_min']}):{s}:({b['lon_max']})]")


# ── cache ─────────────────────────────────────────────────────────────────────

def _load_grid_file(path: Path) -> dict | None:
    try:
        g = json.loads(path.read_text(encoding="utf-8"))
        date.fromisoformat(g["date"])
        return g
    except Exception:  # noqa: BLE001
        return None


def point_value(grid: dict, lat: float, lon: float) -> float | None:
    """SST (C) at the nearest valid cell within POINT_RADIUS, else None."""
    lats, lons, nx, vals = grid["lats"], grid["lons"], grid["nx"], grid["values_c"]
    best, best_d = None, None
    for i, la in enumerate(lats):
        if abs(la - lat) > POINT_RADIUS:
            continue
        for j, lo in enumerate(lons):
            if abs(lo - lon) > POINT_RADIUS:
                continue
            v = vals[i * nx + j]
            if v is None:
                continue
            d = math.hypot(la - lat, (lo - lon) * math.cos(math.radians(lat)))
            if best_d is None or d < best_d:
                best, best_d = v, d
    return best


def point_series(lat: float, lon: float, start: date, end: date) -> list[tuple[date, float]]:
    out = []
    for d in sorted(_CACHE):
        if start <= d <= end:
            v = point_value(_CACHE[d], lat, lon)
            if v is not None:
                out.append((d, v))
    return out


def refresh(conn, today: date | None = None, now: datetime | None = None,
            grid_path: Path = GRID_OUT, session=None) -> str:
    """Load the newest MUR days (one request at most) and write web/sst_grid.json.

    Returns a one-line status for the run summary. Never raises.
    """
    global _refreshed
    _refreshed = True
    today = today or date.today()
    have = _load_grid_file(grid_path)
    if have:
        _CACHE[date.fromisoformat(have["date"])] = have
    newest = max(_CACHE) if _CACHE else None
    start = max(today - timedelta(days=WINDOW_DAYS), (newest + timedelta(days=1)) if newest else date.min)
    if start >= today:
        return f"MUR current ({newest})"
    if not G.due(conn, GUARD_KEY, now):
        s = G.state(conn, GUARD_KEY) or {}
        return f"MUR skipped: last {s.get('last_status')} at {s.get('last_try')}, next try {s.get('next_try')} (grid {newest})"

    http = session or requests
    status: int | str | None = None
    got: dict[str, list] = {}
    for name, base in SOURCES:
        try:
            r = http.get(subset_url(base, start), headers={"User-Agent": UA}, timeout=120)
            status = r.status_code
            if status == 200:
                got = parse_rows(r.json())
                if got:
                    break
            elif status == 403:
                log.warning("MUR %s: HTTP 403 (request blacklist). See src/erddap_guard.py.", name)
            else:  # 404 = nothing newer than `start` yet
                log.info("MUR %s: HTTP %s %s", name, status, r.text[:120].replace("\n", " "))
        except Exception as e:  # noqa: BLE001
            status = type(e).__name__
            log.warning("MUR %s: %s", name, e)

    added = []
    for ds, rows in sorted(got.items()):
        try:
            _CACHE[date.fromisoformat(ds)] = build_grid(ds, rows)
            added.append(ds)
        except ValueError as e:
            log.warning("MUR %s: %s", ds, e)
    G.record(conn, GUARD_KEY, status, bool(added), now)
    if not added:
        return f"MUR no new days (HTTP {status}, grid {newest})"
    latest = max(_CACHE)
    if newest is None or latest > newest:
        grid_path.write_text(json.dumps(_CACHE[latest], separators=(",", ":")), encoding="utf-8")
    return f"MUR +{len(added)} day(s) {added[0]}..{added[-1]}, sst_grid.json {latest}"
