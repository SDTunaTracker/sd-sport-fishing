"""Coastal HRRR wind grid for the Paddletracker map -> web/api/v1/hrrr_wind.json.

NOAA's HRRR (3 km, hourly runs, ~48 h ahead) via Open-Meteo (`models=gfs_hrrr`; free, no
key, non-commercial use). 0.1° grid from Oceanside to the border and out past Catalina and
San Clemente Island (32.5–33.6°N, 118.7–117.0°W, 12 × 18 = 216 points). The map blends it
into met_grid.json's 0.5° wind at the grid's edges and past HRRR's horizon (web/paddle-map.jsx).

Why 0.1°: checked 2026-11-30 against 9 coastal stations (NWS KOKB KCRQ KSAN KNZY KNRS KNUC
KAVX, NOAA La Jolla pier, NDBC 46086), 7 days. Interpolated like the map:
                       speed MAE  vector RMSE  dir MAE (>=5 kt)
  short range  0.5° grid  2.15 kt   4.05 kt     33°
               HRRR 0.1°  1.85      3.24        21°     (0.05°: 1.84 / 3.28 / 22°)
  24–48 h      0.5° grid  2.50      4.97        42°
               HRRR 0.1°  2.26      4.25        28°     (0.05°: 2.29 / 4.28 / 28°)
0.05° was no sharper than 0.1° (HRRR's effective resolution is coarser than its 3 km cells),
so 0.1° keeps the request count and file small.

Politeness: 216 points = 3 batched requests, retried with backoff (429: wait for
Retry-After). The hourly scrape refreshes the file only when it is REFRESH_H or more hours
old; the map picks frames by time, so an older file still lines up.

    python -m src.hrrr_grid            # refresh when stale
    python -m src.hrrr_grid --force    # refresh now
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

log = logging.getLogger(__name__)

GRID = {"nx": 18, "ny": 12, "lo1": -118.7, "la1": 33.6, "dx": 0.1, "dy": 0.1}
HOURS = 48
BATCH = 72              # points per request (URL stays short)
REFRESH_H = 3
OUT = Path(__file__).resolve().parents[1] / "web" / "api" / "v1" / "hrrr_wind.json"
URL = "https://api.open-meteo.com/v1/forecast"
UA = {"User-Agent": "thetunatracker.com/hrrr-grid"}
RATE_LIMIT_WAIT_S = 60.0


def grid_points() -> list[tuple[float, float]]:
    """Row-major, north to south, west to east (the met_grid / leaflet-velocity order)."""
    g = GRID
    return [(round(g["la1"] - j * g["dy"], 2), round(g["lo1"] + i * g["dx"], 2))
            for j in range(g["ny"]) for i in range(g["nx"])]


def _get(params: dict, attempts: int = 4, sleep=time.sleep) -> list[dict]:
    last: Exception | None = None
    for i in range(attempts):
        try:
            r = requests.get(URL, params=params, headers=UA, timeout=60)
            if r.status_code == 429 and i < attempts - 1:
                try:
                    wait = float(r.headers.get("Retry-After", RATE_LIMIT_WAIT_S))
                except ValueError:
                    wait = RATE_LIMIT_WAIT_S
                log.info("hrrr: rate limited; waiting %.0f s", wait)
                sleep(min(max(wait, 5.0), 120.0))
                continue
            r.raise_for_status()
            j = r.json()
            return j if isinstance(j, list) else [j]
        except Exception as e:  # noqa: BLE001
            last = e
            if i < attempts - 1:
                sleep(5 * 2 ** i)
    raise last if last else RuntimeError("hrrr: no response")


def fetch(sleep=time.sleep) -> list[dict]:
    pts = grid_points()
    out: list[dict] = []
    for k in range(0, len(pts), BATCH):
        ch = pts[k:k + BATCH]
        out += _get({"latitude": ",".join(f"{p[0]:.2f}" for p in ch),
                     "longitude": ",".join(f"{p[1]:.2f}" for p in ch),
                     "hourly": "wind_speed_10m,wind_direction_10m", "models": "gfs_hrrr",
                     "wind_speed_unit": "ms", "forecast_hours": HOURS + 2, "timezone": "UTC"}, sleep=sleep)
        if k + BATCH < len(pts):
            sleep(1.5)
    return out


def _r(v, nd):
    return None if v is None else round(float(v), nd)


def build(locs: list[dict], now: datetime) -> dict:
    """Pure: Open-Meteo responses -> payload. Hour 0 is now's UTC hour; frames stop at the
    first hour where most points have no HRRR value (its horizon)."""
    n = GRID["nx"] * GRID["ny"]
    if len(locs) != n:
        raise ValueError(f"expected {n} points, got {len(locs)}")
    start = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    key = start.strftime("%Y-%m-%dT%H:%M")
    times = (locs[0].get("hourly") or {}).get("time") or []
    if key not in times:
        raise ValueError(f"{key} not in the forecast times")
    i0 = times.index(key)
    sp, dr = [], []
    for h in range(i0, min(i0 + HOURS, len(times))):
        s = [_r(((l.get("hourly") or {}).get("wind_speed_10m") or [None] * len(times))[h], 1) for l in locs]
        d = [_r(((l.get("hourly") or {}).get("wind_direction_10m") or [None] * len(times))[h], 0) for l in locs]
        if sum(v is None for v in s) > n // 10:
            break
        sp.append(s)
        dr.append(d)
    if not sp:
        raise ValueError("no HRRR hours")
    return {
        "generated": now.astimezone(timezone.utc).isoformat(timespec="seconds"),
        "start": start.isoformat().replace("+00:00", "Z"),
        "stepHours": 1,
        "model": "HRRR",
        "grid": GRID,
        # m/s and degrees the wind comes FROM (as met_grid.json)
        "wind": {"speed": sp, "dir": dr},
    }


def stale(path: Path = OUT, now: datetime | None = None, hours: float = REFRESH_H) -> bool:
    now = now or datetime.now(timezone.utc)
    try:
        g = datetime.fromisoformat(json.loads(path.read_text(encoding="utf-8"))["generated"])
    except Exception:  # noqa: BLE001
        return True
    return now - g >= timedelta(hours=hours) - timedelta(minutes=10)


def run(out: Path = OUT, now: datetime | None = None, force: bool = False) -> dict | None:
    now = now or datetime.now(timezone.utc)
    if not force and not stale(out, now):
        log.info("hrrr: %s is fresh; skipping", out.name)
        return None
    payload = build(fetch(), now)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    log.info("hrrr: %d hours from %s -> %s", len(payload["wind"]["speed"]), payload["start"], out)
    return payload


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    try:
        run(force=a.force)
    except Exception as e:  # keep the last good file; the map falls back to met_grid.json
        log.warning("hrrr grid failed, keeping the existing file: %s", e)
        sys.exit(1)
