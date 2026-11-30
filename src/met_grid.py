"""Wind and swell grids for /charts -> web/api/v1/met_grid.json.

Charts animates 10 m wind and swell over a 9x9 grid at 0.5° (35°N..31°N,
121°W..117°W, the same grid as web/charts.jsx _WIND_*). Every browser used to
ask Open-Meteo for both grids the first time a layer was switched on (0.4-1.1 s
on a phone, one call per visitor per hour). The hourly scrape now makes the
two batched requests once and Pages serves the result from the CDN;
web/charts.jsx still calls Open-Meteo itself when this file is missing, fails,
or doesn't cover the current hour.

Open-Meteo's free API is for non-commercial use, which this site is.

    python -m src.met_grid            # write web/api/v1/met_grid.json
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
import time

log = logging.getLogger(__name__)

# Must match web/charts.jsx (_WIND_NX/_NY/_LO1/_LA1/_DX/_DY).
GRID = {"nx": 9, "ny": 9, "lo1": -121.0, "la1": 35.0, "dx": 0.5, "dy": 0.5}
HOURS = 72            # from the current UTC hour on; the file is rebuilt hourly. 72 h so the
                      # Paddletracker map has wind past HRRR's ~48 h (src/hrrr_grid.py)
OUT = Path(__file__).resolve().parents[1] / "web" / "api" / "v1" / "met_grid.json"
UA = {"User-Agent": "thetunatracker.com/met-grid"}

WIND_URL = "https://api.open-meteo.com/v1/forecast"
MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"


def grid_points() -> tuple[list[str], list[str]]:
    """Row-major (north to south, west to east), as charts.jsx builds them."""
    lats, lons = [], []
    for j in range(GRID["ny"]):
        for i in range(GRID["nx"]):
            lats.append(f"{GRID['la1'] - j * GRID['dy']:.2f}")
            lons.append(f"{GRID['lo1'] + i * GRID['dx']:.2f}")
    return lats, lons


BATCH = 27                  # points per request (3 rows of the grid)
TIMEOUT = (10, 45)          # connect, read seconds per try
TRIES = 3
BUDGET_S = 240              # whole fetch (wind + marine) stays well inside the scrape step


def _get(url: str, params: dict, deadline: float, sleep=time.sleep) -> list[dict]:
    """One batch with retries: backoff on timeouts/5xx, Retry-After on 429; never past `deadline`."""
    last: Exception | None = None
    for i in range(TRIES):
        if time.monotonic() > deadline:
            break
        try:
            r = requests.get(url, params=params, headers=UA, timeout=TIMEOUT)
            if r.status_code == 429 or r.status_code >= 500:
                wait = float(r.headers.get("Retry-After") or 0) if r.status_code == 429 else 0.0
                raise requests.HTTPError(f"HTTP {r.status_code}", response=r) if not wait else _RateLimited(wait)
            r.raise_for_status()
            data = r.json()
            return data if isinstance(data, list) else [data]
        except _RateLimited as e:
            last = e
            pause = min(max(e.wait, 5.0), 60.0)
        except (requests.Timeout, requests.ConnectionError, requests.HTTPError) as e:
            last = e
            pause = 5.0 * 3 ** i            # 5, 15 s
        if i < TRIES - 1:
            log.info("met_grid: %s try %d failed (%s); retrying in %.0f s", url.split("/")[2], i + 1, last, pause)
            sleep(min(pause, max(0.0, deadline - time.monotonic())))
    raise last or TimeoutError("met_grid: out of time")


class _RateLimited(Exception):
    def __init__(self, wait: float):
        super().__init__(f"HTTP 429, retry after {wait:.0f} s")
        self.wait = wait


def _fetch(url: str, hourly: str, extra: dict | None = None, deadline: float | None = None, sleep=time.sleep) -> list[dict]:
    """All grid points in batches of BATCH, in grid order."""
    lats, lons = grid_points()
    deadline = deadline or time.monotonic() + BUDGET_S
    out: list[dict] = []
    for k in range(0, len(lats), BATCH):
        params = {"latitude": ",".join(lats[k:k + BATCH]), "longitude": ",".join(lons[k:k + BATCH]),
                  "hourly": hourly, "forecast_days": 4, "timezone": "UTC", **(extra or {})}
        out += _get(url, params, deadline, sleep)
    return out


def _round(v, nd):
    return None if v is None else round(float(v), nd)


def build(wind_locs: list[dict], marine_locs: list[dict], now: datetime) -> dict:
    """Pure: Open-Meteo responses -> payload. Hour 0 is now's UTC hour."""
    n = GRID["nx"] * GRID["ny"]
    if len(wind_locs) != n or len(marine_locs) != n:
        raise ValueError(f"expected {n} grid points, got {len(wind_locs)} wind / {len(marine_locs)} marine")
    start = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    key = start.strftime("%Y-%m-%dT%H:%M")

    def frames(locs, field, nd):
        times = (locs[0].get("hourly") or {}).get("time") or []
        if key not in times:
            raise ValueError(f"{key} not in the forecast times ({times[:1]}..{times[-1:]})")
        i0 = times.index(key)
        out = []
        for h in range(i0, min(i0 + HOURS, len(times))):
            out.append([_round(((loc.get("hourly") or {}).get(field) or [None] * len(times))[h], nd)
                        for loc in locs])
        return out

    return {
        "generated": now.astimezone(timezone.utc).isoformat(timespec="seconds"),
        "start": start.isoformat().replace("+00:00", "Z"),
        "stepHours": 1,
        "grid": GRID,
        # m/s and degrees the wind comes FROM (Open-Meteo convention)
        "wind": {"speed": frames(wind_locs, "windspeed_10m", 1),
                 "dir": frames(wind_locs, "winddirection_10m", 0)},
        # metres, degrees FROM, seconds; null over land
        "swell": {"height": frames(marine_locs, "swell_wave_height", 2),
                  "dir": frames(marine_locs, "swell_wave_direction", 0),
                  "period": frames(marine_locs, "swell_wave_period", 1)},
    }


def carry(prev: dict | None, part: str, start: str, n: int) -> dict | None:
    """`prev`'s frames for wind or swell, shifted to `start`; missing hours are null frames."""
    if not prev or part not in prev or not prev.get("start"):
        return None
    off = int((datetime.fromisoformat(start.replace("Z", "+00:00")) -
               datetime.fromisoformat(prev["start"].replace("Z", "+00:00"))).total_seconds() // 3600)
    if off < 0:
        return None
    pts = GRID["nx"] * GRID["ny"]
    out = {}
    for k, frames in prev[part].items():
        kept = frames[off:off + n]
        if not kept:
            return None
        out[k] = kept + [[None] * pts for _ in range(n - len(kept))]
    return out


def run(out: Path = OUT, now: datetime | None = None, sleep=time.sleep) -> dict:
    """Wind and swell are fetched separately; if one fails, its last good frames are kept (shifted
    to this hour) and the file says so in `stale`. Raises only when neither can be had."""
    now = now or datetime.now(timezone.utc)
    deadline = time.monotonic() + BUDGET_S
    try:
        prev = json.loads(out.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        prev = None
    got, errs = {}, {}
    for part, url, hourly, extra in (("wind", WIND_URL, "windspeed_10m,winddirection_10m", {"wind_speed_unit": "ms"}),
                                     ("swell", MARINE_URL, "swell_wave_height,swell_wave_direction,swell_wave_period", None)):
        try:
            got[part] = _fetch(url, hourly, extra, deadline, sleep)
        except Exception as e:  # noqa: BLE001
            errs[part] = e
            log.warning("met_grid: %s failed: %s", part, e)
    if not got:
        raise RuntimeError("; ".join(f"{k}: {v}" for k, v in errs.items()))
    payload = build(got.get("wind") or _stub(got["swell"]), got.get("swell") or _stub(got["wind"]), now)
    stale = {}
    for part in errs:
        old = carry(prev, part, payload["start"], len(payload["wind"]["speed"]))   # both parts share the hours
        if old is None:
            raise RuntimeError(f"{part} failed and no earlier frames to keep: {errs[part]}")
        payload[part] = old
        stale[part] = prev.get("generated")
    if stale:
        payload["stale"] = stale              # which part is from an earlier run, and when that ran
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    log.info("met_grid: %d hours from %s -> %s%s", len(payload["wind"]["speed"]), payload["start"], out,
             f" (kept earlier {', '.join(stale)})" if stale else "")
    return payload


def _stub(like: list[dict]) -> list[dict]:
    """Stand-in responses (same times, all null) for the part that failed; replaced by carry()."""
    t = (like[0].get("hourly") or {}).get("time") or []
    return [{"hourly": {"time": t}} for _ in like]


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    try:
        run()
    except Exception as e:  # keep the last good file; charts.jsx falls back to Open-Meteo
        log.warning("met_grid failed, keeping the existing file: %s", e)
        sys.exit(1)
