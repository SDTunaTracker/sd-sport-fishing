"""Fishing-grounds marine forecast for Surftracker/Tunatracker.

Writes web/api/v1/offshore.json: a multi-day open-water forecast (wind, swell,
combined seas and a plain-language "fishable" read) at the San Diego offshore
banks sportfishers actually run to — the 9 Mile, the Coronados, the 182, the
425, Hidden Bank, the 60 Mile, and the long-range Tanner/Cortes banks.

This is a MODEL forecast of open-water conditions at approximate bank centers,
from Open-Meteo (GFS Wave for seas/swell, ECMWF for wind). It is decision
support for watching a weather window, NOT a navigation or safety product and
not a substitute for the official NWS marine forecast / small-craft advisories.

Deliberately separate from the surf pipeline (src/surf/forecast.py): it touches
no break, no calibration and no scorecard, so it cannot affect the validated
surf forecast. The frontend shows an honest empty state until this first runs.

Run:  python -m src.surf.offshore
"""
from __future__ import annotations

import json
import logging
import math
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web" / "api" / "v1" / "offshore.json"

UA = "TunaTrackerBot/1.0 (+https://thetunatracker.com; offshore forecast)"
MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"
WIND_URL = "https://api.open-meteo.com/v1/forecast"
WIND_MODELS = ("ecmwf_ifs025", "gfs_seamless")   # ECMWF primary (see forecast.WIND_MODELS)
TZ = "America/Los_Angeles"
FORECAST_DAYS = 10
M_TO_FT = 3.28084

# Point Loma, the departure reference for distance + bearing.
PT_LOMA = (32.6720, -117.2410)

# San Diego offshore fishing grounds. Positions are APPROXIMATE bank centers (a
# few miles is immaterial to an open-water wind/sea field); they are for a
# conditions read, never for navigation. Ordered by distance in build().
#   id, name, lat, lon
GROUNDS = [
    ("nine-mile",   "9 Mile Bank",        32.730, -117.420),
    ("coronados",   "Coronado Islands",   32.420, -117.280),
    ("one-82",      "The 182 Spot",       32.370, -117.470),
    ("four-25",     "425 Bank",           32.350, -117.660),
    ("hidden",      "Hidden Bank",        32.440, -117.740),
    ("sixty-mile",  "60 Mile Bank",       32.420, -117.920),
    ("tanner",      "Tanner Bank",        32.700, -119.120),
    ("cortes",      "Cortes Bank",        32.450, -119.180),
]

# Compass bearing from Point Loma, for the "~32 nm SW" label.
_COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
            "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]


def _haversine_nm(a: tuple[float, float], b: tuple[float, float]) -> float:
    r_nm = 3440.065
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    d = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * r_nm * math.asin(min(1.0, math.sqrt(d)))


def _bearing(a: tuple[float, float], b: tuple[float, float]) -> str:
    lat1, lat2 = math.radians(a[0]), math.radians(b[0])
    dlon = math.radians(b[1] - a[1])
    y = math.sin(dlon) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return _COMPASS[round(math.degrees(math.atan2(y, x)) % 360 / 22.5) % 16]


# ── the "fishable" read (pure, unit-tested) ──────────────────────────────────
# Worse of wind and seas sets the rating. Thresholds are small-boat sportfishing
# comfort, anchored to the NWS Small Craft Advisory (sustained wind >= 21 kt, or
# seas that make a small boat uncomfortable). This is a rule of thumb, not a
# fitted model — it is transparent on the page.
#          key        label                 max wind kt   max sea ft
_BANDS = [("prime",   "Prime",              10,           3),
          ("good",    "Fishable",           15,           5),
          ("fair",    "Sloppy",             21,           7),
          ("rough",   "Rough — small craft", 28,          10),
          ("gale",    "Dangerous",          999,          999)]


def rate_conditions(sea_ft: float | None, wind_kt: float | None) -> tuple[str, str]:
    """(key, label) for the worse of seas and wind. Unknowns are ignored; if both
    are unknown the read is ('unknown', 'No data')."""
    if sea_ft is None and wind_kt is None:
        return "unknown", "No data"
    idx = 0
    for i, (_k, _l, wmax, smax) in enumerate(_BANDS):
        ok = True
        if wind_kt is not None and wind_kt > wmax:
            ok = False
        if sea_ft is not None and sea_ft > smax:
            ok = False
        if ok:
            idx = i
            break
    else:
        idx = len(_BANDS) - 1
    return _BANDS[idx][0], _BANDS[idx][1]


def _rng(vals: list[float]) -> tuple[float | None, float | None]:
    vals = [v for v in vals if v is not None]
    if not vals:
        return None, None
    return min(vals), max(vals)


def summarize_day(hours: list[dict], dawn=(5, 9)) -> dict:
    """One day's offshore read from its hourly rows. Each row:
    {hour(0-23 local), seaFt, swellFt, swellS, swellDir, windKt, windDir, gustKt}.
    Rating uses the day's peak seas and peak sustained wind (the honest worst a
    boat would see in daylight), with a separate calmer dawn-window wind."""
    day = [h for h in hours if 5 <= h["hour"] <= 18] or hours     # daylight if we have it
    sea_lo, sea_hi = _rng([h.get("seaFt") for h in day])
    wind_lo, wind_hi = _rng([h.get("windKt") for h in day])
    _, gust_hi = _rng([h.get("gustKt") for h in day])
    # dominant swell at the hour of peak swell height
    sw = [h for h in day if h.get("swellFt") is not None]
    peak = max(sw, key=lambda h: h["swellFt"]) if sw else {}
    # a representative wind direction at the windiest daylight hour
    wh = [h for h in day if h.get("windKt") is not None]
    wdir = max(wh, key=lambda h: h["windKt"]).get("windDir") if wh else None
    dawn_rows = [h for h in day if dawn[0] <= h["hour"] <= dawn[1] and h.get("windKt") is not None]
    dawn_kt = min((h["windKt"] for h in dawn_rows), default=None)
    dawn_gust = None
    if dawn_rows:
        dawn_gust = next((h.get("gustKt") for h in dawn_rows
                          if h.get("windKt") == dawn_kt), None)
    key, label = rate_conditions(sea_hi, wind_hi)
    return {
        "seaLo": _r(sea_lo), "seaHi": _r(sea_hi),
        "swellFt": _r(peak.get("swellFt")), "swellS": _r(peak.get("swellS"), 0),
        "swellDir": _r(peak.get("swellDir"), 0),
        "windLo": _r(wind_lo, 0), "windHi": _r(wind_hi, 0), "windDir": _r(wdir, 0),
        "gustKt": _r(gust_hi, 0),
        "dawnWindKt": _r(dawn_kt, 0), "dawnGustKt": _r(dawn_gust, 0),
        "rate": key, "label": label,
    }


def _r(x, nd=1):
    if x is None:
        return None
    return round(x, nd) if nd else int(round(x))


# ── fetch ────────────────────────────────────────────────────────────────────

def _get_json(url, params, timeout=40, attempts=3):
    last = None
    for i in range(attempts):
        try:
            r = requests.get(url, params=params,
                             headers={"User-Agent": UA, "Accept": "application/json"}, timeout=timeout)
            if r.status_code == 429 and i < attempts - 1:
                try:
                    wait = float(r.headers.get("Retry-After", 60))
                except ValueError:
                    wait = 60.0
                time.sleep(min(max(wait, 5.0), 120.0))
                continue
            r.raise_for_status()
            return r.json()
        except Exception as e:  # noqa: BLE001
            last = e
            if i < attempts - 1:
                time.sleep(4 * (i + 1))
    raise last


def _marine(points):
    js = _get_json(MARINE_URL, {
        "latitude": ",".join(str(p[2]) for p in points),
        "longitude": ",".join(str(p[3]) for p in points),
        "hourly": "wave_height,swell_wave_height,swell_wave_period,swell_wave_direction",
        "timezone": TZ, "forecast_days": FORECAST_DAYS,
    })
    return js if isinstance(js, list) else [js]


def _wind(points):
    last = None
    for model in WIND_MODELS:
        try:
            js = _get_json(WIND_URL, {
                "latitude": ",".join(str(p[2]) for p in points),
                "longitude": ",".join(str(p[3]) for p in points),
                "hourly": "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
                "wind_speed_unit": "kn", "timezone": TZ, "forecast_days": FORECAST_DAYS,
                "models": model,
            })
            js = js if isinstance(js, list) else [js]
            if any(loc.get("hourly", {}).get("wind_speed_10m") for loc in js):
                return js
        except Exception as e:  # noqa: BLE001
            last = e
            log.warning("offshore wind %s failed: %s", model, e)
    if last:
        raise last
    return [{} for _ in points]


_WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]


def _rows_by_day(marine_loc, wind_loc):
    """Merge one ground's marine + wind hourly into {date: [hourly rows]}."""
    mh, wh = marine_loc.get("hourly", {}), wind_loc.get("hourly", {})
    wind_by_t = {}
    for t, s, d, g in zip(wh.get("time", []), wh.get("wind_speed_10m", []),
                          wh.get("wind_direction_10m", []), wh.get("wind_gusts_10m", [])):
        wind_by_t[t] = (s, d, g)
    out: dict[str, list[dict]] = {}
    for i, t in enumerate(mh.get("time", [])):
        date = t[:10]
        hour = int(t[11:13])
        hs = mh.get("wave_height", [None] * (i + 1))[i]
        sh = mh.get("swell_wave_height", [None] * (i + 1))[i]
        sp = mh.get("swell_wave_period", [None] * (i + 1))[i]
        sd = mh.get("swell_wave_direction", [None] * (i + 1))[i]
        ws, wdir, wg = wind_by_t.get(t, (None, None, None))
        out.setdefault(date, []).append({
            "hour": hour,
            "seaFt": None if hs is None else hs * M_TO_FT,
            "swellFt": None if sh is None else sh * M_TO_FT,
            "swellS": sp, "swellDir": sd,
            "windKt": ws, "windDir": wdir, "gustKt": wg,
        })
    return out


def build(points, marine, wind, now=None) -> dict:
    now = now or datetime.now(timezone.utc)
    ordered = sorted(range(len(points)),
                     key=lambda i: _haversine_nm(PT_LOMA, (points[i][2], points[i][3])))
    grounds = []
    for i in ordered:
        gid, name, lat, lon = points[i]
        by_day = _rows_by_day(marine[i] if i < len(marine) else {},
                              wind[i] if i < len(wind) else {})
        days = []
        for date in sorted(by_day)[:FORECAST_DAYS]:
            wd = _WD[(datetime.strptime(date, "%Y-%m-%d").weekday() + 1) % 7]   # py Mon=0 -> _WD Sun=0
            s = summarize_day(by_day[date])
            s["date"] = date
            s["wd"] = wd
            days.append(s)
        nm = _haversine_nm(PT_LOMA, (lat, lon))
        grounds.append({
            "id": gid, "name": name, "lat": lat, "lon": lon,
            "nm": int(round(nm)), "bearing": _bearing(PT_LOMA, (lat, lon)),
            "days": days,
        })
    return {
        "generatedAt": now.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "source": "Open-Meteo — GFS Wave (seas/swell) + ECMWF (wind)",
        "note": ("Model forecast of open-water conditions at approximate bank centers. "
                 "Decision support only — not for navigation, and not a substitute for the "
                 "NWS marine forecast or small-craft advisories."),
        "grounds": grounds,
    }


def write(path: Path = OUT) -> int:
    payload = build(GROUNDS, _marine(GROUNDS), _wind(GROUNDS))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    n = sum(len(g["days"]) for g in payload["grounds"])
    log.info("offshore.json: %d grounds, %d ground-days -> %s", len(payload["grounds"]), n, path)
    return n


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    write()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
