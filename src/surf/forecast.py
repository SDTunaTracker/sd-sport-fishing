"""San Diego surf forecast -> web/api/v1/surf.json (a MODEL forecast).

Per break (src/surf/breaks.py), every 3 h for ~6 days:
  1. MOP at the break's point: ECMWF-forced (primary) and WW3-forced, blended
     with per-site scale factors from calibration.json (experiment E3,
     verified on held-out buoy data; see surf-accuracy-log.md). Past the
     ECMWF horizon, WW3 alone (scaled), flagged low confidence.
     Then nudged toward the live buoy (round 12, F1): × exp(0.6·r0·e^(-lead/72 h)),
     r0 = recent ln(obs / blend) at the break's buoy. Not "high" confidence
     while |r0| >= 0.2.
  2. Smooth Hs/Tp over ~12 h (5 steps) before the breaking step.
  3. Breaking step: each band of the MOP spectrum shoaled + refracted with
     its own frequency and direction from the MOP depth (~10 m) until
     Hm0 >= γ·h (physics.break_spectrum, experiment E8); bulk Hs/Tp
     (physics.break_wave) only without a spectrum. Round 4: breaking height
     is the Battjes–Janssen random-wave max Hs (E12) × the spectral/bulk
     ratio (E8); face range 0.85–1.15 × that (no scale, round 6), in feet.
     Komar–Gaughan is reported as a cross-check.
  4. Wind: Open-Meteo hourly 10 m wind, ECMWF IFS 0.25° (round 7: best of four
     models against the Scripps Pier anemometer); `gfs_seamless` as fallback.
  5. Tide: NOAA CO-OPS 9410230 La Jolla, hourly predictions + highs/lows.
  6. Rating 0–5 (methods note §5), capped at the break's potential and at
     FAIR–GOOD (3.74): a model can't call GOOD or EPIC without an observation.
Plus NWS Surf Zone Forecast (SRFSGX, San Diego County CAZ043) verbatim: rip
current risk, surf height, headlines.

Never claim accuracy beyond the buoy-verified numbers in the payload's
"verification" block. Face height and rating are unverified model estimates
until surf observations exist.

    python -m src.surf.forecast            # write web/api/v1/surf.json
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

from . import cdip as C
from .breaks import BREAKS
from .extras import enrich
from .physics import (M_TO_FT, bj_profile, break_spectrum, break_wave, deep_water_height,
                      komar_gaughan, partition_swells, spectral_hs)

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web" / "api" / "v1" / "surf.json"
CAL = json.loads(Path(__file__).with_name("calibration.json").read_text(encoding="utf-8"))
UA = C.UA
TIDE_STATION = "9410230"
# Other NOAA CO-OPS tide stations a caller may pass to tides(station=...).
TIDE_STATIONS = {"9410230": "La Jolla (Scripps Pier)", "9410170": "San Diego (Broadway), San Diego Bay"}
# NOAA CO-OPS tidal current prediction stations (harmonic). There is none at the
# Mission Bay entrance, so callers must leave current out there, not guess.
CURRENT_STATIONS = {"PCT0031": "San Diego Bay Entrance"}
# Face range around the breaking-wave height H (E9: no 1.27 "sets" multiplier
# on the top; sets are mentioned in words instead).
RANGE = (0.85, 1.15)
SETS_RATIO = 1.27
# Breaking: Battjes–Janssen random-wave energy balance on a plane slope (E12),
# slope by break type [D], scaled by the E8 spectral/bulk ratio.
SLOPE = {"beach": 1 / 50, "reef": 1 / 30, "shores": 1 / 50}
# No height scale (round 6). Round 5 scaled small days down to the NWS Surf
# Zone Forecast scale; the Scripps Pier pressure sensor (CDIP 073, ~6.5 m,
# 1,538 small mornings) showed that scaled heights fell BELOW the measured
# pre-breaking Hs on 88% of days, so NWS's small-day numbers are conservative,
# not truth. Unscaled heights match lifeguard high-surf reports (0.99) and sit
# 1.13x the pier Hs on small days (rank correlation 0.94).
def nws_scale(h_ft: float) -> float:
    return 1.0
MODEL_CEILING = 3.74         # top of FAIR–GOOD
STEP_H = 3
SMOOTH_STEPS = 5             # ≈ 12 h centered at 3-hourly steps

# Held-out (TEST 2025-04..2025-11) Hs scores at the buoys, from surf-accuracy-log.md
# round 1. Short-lead only; lead-resolved scores come from src/surf/runs.py.
VERIFICATION = {
    # Standing rule: every height shown is breaking face height at the beach, and
    # accuracy is stated against observed breaking surf first. Buoy wave height
    # (Hs) is only a labelled secondary check of the swell model.
    "what": "Swell model (wave height offshore, not surf height) vs the CDIP buoys",
    "testPeriod": "2025-04-01 to 2026-11-26 (held out; never used for tuning)",
    "hsRmseM": {"rawEcmwf": 0.136, "blend": 0.126},
    "beats": ["24 h persistence at all 8 buoys", "plain shoaling without island sheltering (RMSE ~1 m)"],
    "notVerified": "Small-day surf height (under about 6 ft) against people's observations, and the "
                   "rating: no observations yet. Treat them as model estimates.",
    "scale": "On small days our surf heights run about 20% above NWS surf forecasts; the Scripps "
             "Pier wave sensor (wave height just outside the surf zone) supports ours.",
    "observed": "Breaking surf height, big days: 55 lifeguard and official high-surf reports (NWS storm reports, 2016–2026) "
                "matched our heights (median ratio 1.0; typical error 2.2 ft, within 1.5 ft on 62%). Small days: our heights track the Scripps Pier wave sensor (CDIP 073) "
                "closely over 1,538 small mornings (rank correlation 0.94). Small-day face heights "
                "are not yet checked against people's observations.",
    "leadNote": "Scores are short-lead. Skill by forecast day is being collected.",
    # Public scorecard (round 11). Breaking surf height only, vs people's observed
    # reports; NWS = the Surf Zone Forecast issued before each report, same days.
    "scorecard": {
        "truth": "55 observed breaking-surf reports: lifeguards and NWS storm reports, 2016–2026, "
                 "mostly 6 ft and bigger. Not used to fit the model.",
        "rows": [
            {"who": "Surftracker", "biasFt": -0.6, "rmseFt": 2.2, "within1_5": 0.62},
            {"who": "NWS Surf Zone Forecast (middle of its range)", "biasFt": -1.5, "rmseFt": 2.9,
             "within1_5": 0.47},
        ],
        "notYet": ["Small days (under 6 ft): only 4 observed reports so far",
                   "Rating (Poor to Good): no observed surf quality yet",
                   "Accuracy by forecast day for surf height: being collected since Nov 26, 2026"],
    },
    "wind": "Wind model chosen against the Scripps Pier anemometer (NOAA LJPC1): over 2026 "
            "mornings it got the wind type (glassy, offshore, cross or onshore) right about two "
            "times in three, with a typical speed error of 2.6 kt. Wind at other breaks is not "
            "checked.",
}

LABELS = ((0.5, "FLAT"), (1.5, "POOR"), (2.25, "POOR–FAIR"), (3.0, "FAIR"), (3.75, "FAIR–GOOD"),
          (4.5, "GOOD"), (99, "EPIC"))
HEIGHT_TRAP = {"beach": (1.5, 3, 6, 10), "reef": (2, 4, 8, 12), "shores": (1, 2, 4, 6)}
# Wind guardrail: clearly wind-compromised surf can't earn a top rating however
# good the swell. The score is a linear blend where wind is only 40%, so a
# blown-out day still scored FAIR–GOOD; this caps it (never raises) by the
# wind-quality score sw — so ANY degrading wind, onshore OR strong cross-shore,
# is caught, while strong offshore (also low sw, but it holds the face) is
# excluded. Caps round cleanly into their band (2.9, not 2.99 -> displays 3.0).
WIND_CLEAN = ("offshore", "glassy", "unknown")          # never capped
WIND_CAPS = ((0.20, 1.4), (0.35, 2.2), (0.65, 2.9))     # sw <= t -> ceiling: POOR / POOR–FAIR / FAIR
# Range widening by lead [D]: none for days 0–2, then ±10%, then ±20%.
LEAD_SI = ((48, 0.0), (120, 0.10), (10 ** 6, 0.20))

# Live-buoy correction (round 12, F1). MOP's island sheltering can block a swell
# the buoys already see (Sat 2026-11-28: a 17–18 s W swell reached Oceanside while
# MOP, even its buoy-driven nowcast, stayed flat). r0 = mean ln(obs / blend) at the
# break's validation buoy over [now-7 h, now-1 h]; forecast Hs × exp(α·r0·e^(-lead/τ)).
# α, τ fit on TRAIN (2022-04..2025-03, pooled over 8 buoys); TEST Hs RMSE 0.126 m ->
# 0.087 (0–6 h), 0.106 (6–24 h), 0.118 (24–48 h), better at 8/8 buoys in every bucket.
BUOY_ADJ_ALPHA = 0.6
BUOY_ADJ_TAU_H = 72.0
BUOY_ADJ_WINDOW_H = (7, 1)
BUOY_ADJ_CLIP = math.log(1.8)
# |ln r0| >= 0.2 (model off the buoy by 22%+): TEST 6–48 h median error 14–21% vs 7%
# otherwise, so such hours are never "high" confidence.
OFF_BUOY_LN = 0.2
# Round 13, F1b: lean harder on the buoy in the first hours. alpha(L) = 0.6·e^(-L/72) +
# 0.3·e^(-L/4), from per-lead fits on TRAIN (0.8 at 1–2 h, 0.7 at 3–5 h, 0.6 at 6–11 h,
# production's value beyond). TEST Hs RMSE 1–2 h 0.0846 -> 0.0791, 3–5 h 0.0928 -> 0.0905,
# 6–11 h 0.1013 -> 0.1007, 8/8 buoys each; identical beyond 12 h.
BUOY_ADJ_SHORT = (0.3, 4.0)

# Shelter safeguard (round 13, the Oceanside miss of Sat 2026-11-28). When MOP-ECMWF has
# long-period swell (T >= 15 s) at Torrey Pines Outer (BP100, unsheltered) but predicts
# the break's buoy site gets < 0.8x of it, MOP's island shadow is unreliable there: at
# Red Beach (264) TRAIN obs/model runs 1.06x higher in that regime and the 90th
# percentile 1.28 vs 1.18 outside; with normal bounds TEST covered only 68% of such
# hours vs 89% outside. So: Hs x bias, range top x top/1.15, never "high" confidence.
# Fit on TRAIN (2022-04..2025-03). Applied at 264 only: Leucadia, Del Mar and Scripps
# show no such regime error (262 would get x0.97, 153 x1.00, 201 x1.01).
SHELTER_REF = "100"
SHELTER_Q, SHELTER_RL_M, SHELTER_MIN_TP = 0.8, 0.5, 15.0
SHELTER = {"264": {"bias": 1.059, "top": 1.25}}

# Rolling calibration (round 13, F2). src/surf/daily.py refits the E3 blend per buoy on
# the last 30 days and marks a buoy `use` when half rolling + half static beat static on
# the last 14 held-out days. TEST (2025-04..) Hs RMSE on top of F1: -2% (0–24 h) to -4%
# (48–72 h), better at 7–8 of 8 buoys; on observed breaking surf (15 reports since
# 2022-10) neutral (RMSE 1.48 -> 1.43 ft, within 1.5 ft 67% -> 60%). Not shown to beat
# the current model on breaking height, so it is off until the owner decides.
ROLLING_CAL_APPLY = False
ROLLING_CAL_PATH = ROOT / "data" / "surf_calibration.json"
DEFAULT_CAL = {"a_ec": 1.0, "a_ww": 1.25, "w_ec": 1.0}
VERIFY_PATH = ROOT / "web" / "api" / "v1" / "surf_verify.json"


def _rolling_cal() -> dict:
    try:
        return json.loads(ROLLING_CAL_PATH.read_text(encoding="utf-8")).get("sites", {})
    except (OSError, ValueError):
        return {}


def site_cal(buoy: str, rolling: dict | None = None) -> dict:
    """Blend coefficients for a buoy: ce·Hs_ecmwf + cw·Hs_ww3 when both exist, a_ec·Hs_ecmwf
    or a_ww·Hs_ww3 when one is missing. Mixes in the rolling fit only when it is switched on
    and passed its held-out check."""
    parts = [(1.0, CAL["sites"].get(buoy, DEFAULT_CAL))]
    r = (rolling if rolling is not None else (_rolling_cal() if ROLLING_CAL_APPLY else {})).get(buoy)
    if r and r.get("use") and r.get("rolling"):
        k = float(r.get("shrink", 0.5))
        parts = [(1 - k, parts[0][1]), (k, r["rolling"])]
    return {"ce": sum(k * c["w_ec"] * c["a_ec"] for k, c in parts),
            "cw": sum(k * (1 - c["w_ec"]) * c["a_ww"] for k, c in parts),
            "a_ec": sum(k * c["a_ec"] for k, c in parts), "a_ww": sum(k * c["a_ww"] for k, c in parts)}


def blend_hs(e: float | None, w: float | None, c: dict) -> float | None:
    if "ce" not in c:                       # plain calibration.json entry
        c = {"ce": c["w_ec"] * c["a_ec"], "cw": (1 - c["w_ec"]) * c["a_ww"], "a_ec": c["a_ec"], "a_ww": c["a_ww"]}
    if e is not None and w is not None:
        return c["ce"] * e + c["cw"] * w
    if e is not None:
        return c["a_ec"] * e
    return None if w is None else c["a_ww"] * w


def verification() -> dict:
    """VERIFICATION, refreshed by the daily job's scorecard (surf_verify.json) when present."""
    v = json.loads(json.dumps(VERIFICATION))
    try:
        daily = json.loads(VERIFY_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return v
    card = daily.get("scorecard")
    if card and card.get("rows"):
        v["scorecard"] = card
        ours = card["rows"][0]
        v["observed"] = (f"{ours['n']} observed breaking-surf reports (lifeguards, NWS storm reports, owner): "
                         f"typical error {ours['rmseFt']:.1f} ft, within 1.5 ft on {round(ours['within1_5'] * 100)}%. "
                         "Small days: our heights track the Scripps Pier wave sensor (rank correlation 0.94).")
    lead = (daily.get("buoyLeadRmseM") or {}).get("e3_f1") or {}
    d1, d3 = lead.get("0-23h"), lead.get("48-71h")
    if d1 and d3 and min(d1["n"], d3["n"]) >= 500:
        v["leadNote"] = (f"Last 30 days, archived runs: day 1 {d1['rmseM'] * M_TO_FT:.1f} ft, "
                         f"day 3 {d3['rmseM'] * M_TO_FT:.1f} ft.")
    v["updated"] = daily.get("generatedAt")
    return v


RATE_LIMIT_WAIT_S = 60          # Open-Meteo's free tier limits per IP per minute


def _get_json(url, params=None, timeout=40, attempts=3):
    """GET JSON with retries. On HTTP 429 (rate limited; GitHub runners share
    IPs) wait for Retry-After, or a minute, before trying again."""
    import time
    last = None
    for i in range(attempts):
        try:
            r = requests.get(url, params=params, headers={"User-Agent": UA, "Accept": "application/json"},
                             timeout=timeout)
            if r.status_code == 429 and i < attempts - 1:
                try:
                    wait = float(r.headers.get("Retry-After", RATE_LIMIT_WAIT_S))
                except ValueError:
                    wait = RATE_LIMIT_WAIT_S
                log.info("rate limited by %s; waiting %.0f s", url.split("/")[2], wait)
                time.sleep(min(max(wait, 5.0), 120.0))
                continue
            r.raise_for_status()
            return r.json()
        except Exception as e:  # noqa: BLE001
            last = e
            if i < attempts - 1:
                time.sleep(4 * (i + 1))
    raise last


def _angdiff(a: float, b: float) -> float:
    return (a - b + 180) % 360 - 180


# ── inputs ──────────────────────────────────────────────────────────────────

def mop_meta(point: str) -> tuple[float, float]:
    txt = C._get(C.mop_url(point, "ecmwf_fc") + ".ascii?metaShoreNormal,metaWaterDepth", 7 * 86400)
    n = re.search(r"^metaShoreNormal, ([-\d.]+)", txt, re.M)
    d = re.search(r"^metaWaterDepth, ([-\d.]+)", txt, re.M)
    return float(n.group(1)), float(d.group(1))


def mop_series(point: str, kind: str, since: datetime) -> dict[int, tuple[float, float, float]]:
    d = C.series(C.mop_url(point, kind), ["waveHs", "waveTp", "waveDp", "waveFlagPrimary"],
                 since=since, max_age_s=1800)
    return {int(t): (hs, tp, dp) for t, hs, tp, dp, fl in
            zip(d["waveTime"], d["waveHs"], d["waveTp"], d["waveDp"], d["waveFlagPrimary"])
            if fl == 1 and 0 < hs < 20}


# Round 7 (B5-1): vs NDBC LJPC1, TEST 2026 dawn hours, ECMWF IFS 0.25° got the
# rating's wind category right 66% of the time vs 55% for gfs_seamless (chosen on
# 2025 TRAIN, better in 22 of 23 months). Fallback keeps the page up if it fails.
WIND_MODELS = ("ecmwf_ifs025", "gfs_seamless")

# EXPERIMENT (off by default): let the tide raise/lower the water column in the
# E12 breaking profile, so depth-limited surf height varies with tide stage —
# the one accuracy technique the competitor audit surfaced that we don't model.
# It shifts the calibrated mean, so it must be A/B'd on held-out observations
# (src/surf/daily.py scoring) and only enabled if it beats the current fit.
# Enable with SURF_TIDE_BREAKING=1. With it off, forecasts are byte-identical.
TIDE_BREAKING = os.environ.get("SURF_TIDE_BREAKING", "").strip().lower() in ("1", "true", "on", "yes")


def previous_wind(path: Path, key: str = "breaks") -> tuple[dict[str, dict[int, tuple]], str | None]:
    """Wind per break from the last published file: {id: {epoch hour: (kt, from, gust)}}.

    Used only when every live wind source fails, so the page shows the last
    good wind (labelled) instead of "unknown" everywhere."""
    try:
        old = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}, None
    out = {}
    for b in old.get(key) or []:
        m = {}
        for h in b.get("hours") or []:
            if h.get("windKt") is None or h.get("windFrom") is None:
                continue
            ep = int(datetime.fromisoformat(h["t"]).timestamp())
            m[ep - ep % 3600] = (float(h["windKt"]), float(h["windFrom"]),
                                 None if h.get("windGustKt") is None else float(h["windGustKt"]))
        if m:
            out[b["id"]] = m
    return out, old.get("generatedAt")


def with_wind_fallback(items: list[dict], winds: list[dict], path: Path, key: str = "breaks"):
    """winds unchanged if any live wind came through; else the previous file's wind."""
    if any(winds):
        return winds, None
    prev, when = previous_wind(path, key)
    if not prev:
        return winds, None
    log.warning("surf wind: all live sources failed; reusing wind from the run at %s", when)
    return [prev.get(b["id"], {}) for b in items], (
        f"Wind from the previous forecast run ({when}); the wind service was unavailable this run.")


def wind_hourly(breaks: list[dict]) -> list[dict[int, tuple[float, float, float]]]:
    """Per break {epoch hour: (speed kt, from deg, gust kt)} from Open-Meteo.
    ECMWF IFS primary, GFS a fallback only: ECMWF validated clearly better here
    (see WIND_MODELS note), so we do NOT blend — a blend would drag the better
    model toward the worse one."""
    last = None
    for model in WIND_MODELS:
        try:
            out = _wind_hourly(breaks, model)
            if any(out):
                return out
        except Exception as e:  # noqa: BLE001
            last = e
            log.warning("surf wind %s failed: %s", model, e)
    if last:
        raise last
    return [{} for _ in breaks]


def _wind_hourly(breaks: list[dict], model: str) -> list[dict[int, tuple[float, float, float]]]:
    js = _get_json("https://api.open-meteo.com/v1/forecast", {
        "latitude": ",".join(str(b["lat"]) for b in breaks),
        "longitude": ",".join(str(b["lon"]) for b in breaks),
        "hourly": "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
        "wind_speed_unit": "kn", "timezone": "GMT", "forecast_days": 7, "past_days": 1,
        "models": model,
    })
    js = js if isinstance(js, list) else [js]
    out = []
    for loc in js:
        h = loc.get("hourly", {})
        m = {}
        for t, s, d, g in zip(h.get("time", []), h.get("wind_speed_10m", []),
                              h.get("wind_direction_10m", []), h.get("wind_gusts_10m", [])):
            if s is None or d is None:
                continue
            ep = int(datetime.fromisoformat(t).replace(tzinfo=timezone.utc).timestamp())
            m[ep] = (float(s), float(d), float(g) if g is not None else None)
        out.append(m)
    return out


def tides(start: datetime, days: int = 7, station: str = TIDE_STATION) -> tuple[dict[int, float], list[dict]]:
    """NOAA CO-OPS tide predictions (ft MLLW, UTC): ({epoch hour: ft}, [high/low events])."""
    base = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
    common = {"product": "predictions", "application": "Tunatracker", "station": station,
              "begin_date": start.strftime("%Y%m%d"), "range": 24 * (days + 1), "datum": "MLLW",
              "time_zone": "gmt", "units": "english", "format": "json"}
    hourly = {}
    for p in _get_json(base, {**common, "interval": "h"}).get("predictions", []):
        ep = int(datetime.strptime(p["t"], "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc).timestamp())
        hourly[ep] = float(p["v"])
    hilo = [{"t": datetime.strptime(p["t"], "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)
             .isoformat(timespec="minutes"), "ft": round(float(p["v"]), 1), "type": p.get("type")}
            for p in _get_json(base, {**common, "interval": "hilo"}).get("predictions", [])]
    return hourly, hilo


def currents(start: datetime, days: int = 7, station: str = "PCT0031") -> list[dict]:
    """NOAA CO-OPS tidal current predictions: max flood, max ebb and slack events.

    [{"t": iso UTC, "type": "flood"|"ebb"|"slack", "kt": speed (>= 0),
      "towardDeg": direction the water flows TOWARD (flood or ebb mean), or None at slack}]
    Predictions, not observations. Station PCT0031 = San Diego Bay Entrance.
    """
    js = _get_json("https://api.tidesandcurrents.noaa.gov/api/prod/datagetter", {
        "product": "currents_predictions", "application": "Tunatracker", "station": station,
        "begin_date": start.strftime("%Y%m%d"), "range": 24 * (days + 1), "interval": "MAX_SLACK",
        "units": "english", "time_zone": "gmt", "format": "json"})
    out = []
    for p in (js.get("current_predictions") or {}).get("cp", []):
        kind = (p.get("Type") or "").lower()
        if kind not in ("flood", "ebb", "slack"):
            continue
        toward = p.get("meanFloodDir") if kind == "flood" else p.get("meanEbbDir") if kind == "ebb" else None
        out.append({"t": datetime.strptime(p["Time"], "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)
                    .isoformat(timespec="minutes"), "type": kind,
                    "kt": round(abs(float(p.get("Velocity_Major") or 0.0)), 2),
                    "towardDeg": None if toward is None else int(toward)})
    return out


def nws_surf_zone() -> dict | None:
    """Latest NWS Surf Zone Forecast, San Diego County Coastal Areas (CAZ043)."""
    lst = _get_json("https://api.weather.gov/products/types/SRF/locations/SGX")
    pid = (lst.get("@graph") or [{}])[0].get("id")
    if not pid:
        return None
    p = _get_json(f"https://api.weather.gov/products/{pid}")
    return parse_srf(p.get("productText", ""), p.get("issuanceTime"))


def parse_srf(text: str, issued: str | None = None) -> dict | None:
    i = text.find("San Diego County Coastal Areas")
    if i < 0:
        return None
    block = text[i:text.find("$$", i) if "$$" in text[i:] else len(text)]
    heads = [h.strip(". ").capitalize() for h in re.findall(r"^\.\.\.(.+?)\.\.\.\s*$", block, re.M)]
    periods = []
    for m in re.finditer(r"^\.([A-Z][A-Z ]+?)\.\.\.\s*$(.*?)(?=^\.[A-Z][A-Z ]+?\.\.\.\s*$|^&&|\Z)",
                         block, re.M | re.S):
        body = m.group(2)

        def field(name):
            f = re.search(rf"^{name}[^.]*\.+\s*(.+?)(?=^\S[^\n]*\.{{3,}}|\Z)", body, re.M | re.S)
            return re.sub(r"\s+", " ", f.group(1)).strip().rstrip(".") if f else None
        periods.append({"name": m.group(1).title(), "ripRisk": field("Rip Current Risk"),
                        "surf": field("Surf Height"), "water": field("Water Temperature"),
                        "remarks": field("Remarks")})
    return {"source": "NWS San Diego Surf Zone Forecast", "zone": "CAZ043", "issued": issued,
            "headlines": heads, "periods": periods}


def _hourly_hs(url: str, since: datetime, until: datetime) -> dict[int, float]:
    """{epoch hour: mean Hs} from flag-1 records of a CDIP file."""
    d = C.series(url, ["waveHs", "waveFlagPrimary"], since=since, until=until, max_age_s=1200)
    acc: dict[int, list[float]] = {}
    for t, hs, fl in zip(d["waveTime"], d["waveHs"], d["waveFlagPrimary"]):
        if fl == 1 and 0 < hs < 20:
            acc.setdefault(int(t) - int(t) % 3600, []).append(hs)
    return {h: sum(v) / len(v) for h, v in acc.items()}


def buoy_log_ratio(buoy: str, now: datetime, shelter: set[int] | None = None) -> float | None:
    """Mean ln(observed / blended MOP) at the buoy over the last hours, or None."""
    since = now - timedelta(hours=BUOY_ADJ_WINDOW_H[0])
    until = now - timedelta(hours=BUOY_ADJ_WINDOW_H[1])
    obs = _hourly_hs(C.buoy_urls(buoy)[-1], since, until)
    ec = _hourly_hs(C.validation_url(buoy, "ecmwf_fc"), since, until)
    ww = _hourly_hs(C.validation_url(buoy, "forecast"), since, until)
    bias = SHELTER.get(buoy, {}).get("bias", 1.0)
    return log_ratio(obs, ec, ww, site_cal(buoy), {h: bias for h in (shelter or ())})


def log_ratio(obs: dict, ec: dict, ww: dict, cal: dict | None, mult: dict | None = None) -> float | None:
    """mult: {hour: factor} already applied to the model at that hour (shelter bias)."""
    cal = cal or DEFAULT_CAL
    mult = mult or {}
    lr = []
    for h, o in obs.items():
        e, w = ec.get(h), ww.get(h)
        if e is None:
            continue
        p = blend_hs(e, w, cal) * mult.get(h, 1.0)
        if p > 0.05:
            lr.append(math.log(o / p))
    if len(lr) < 3:
        return None
    return max(-BUOY_ADJ_CLIP, min(BUOY_ADJ_CLIP, sum(lr) / len(lr)))


def buoy_factor(r0: float | None, lead_h: float) -> float:
    if not r0:
        return 1.0
    L = max(0.0, lead_h)
    a = BUOY_ADJ_ALPHA * math.exp(-L / BUOY_ADJ_TAU_H) + BUOY_ADJ_SHORT[0] * math.exp(-L / BUOY_ADJ_SHORT[1])
    return math.exp(a * r0)


def long_band_hs(url: str, since: datetime) -> dict[int, float]:
    """{epoch hour: Hs (m) of periods >= SHELTER_MIN_TP} from a MOP spectral file."""
    d = C.spectra(url, since, max_age_s=1800)
    f, df = d.get("waveFrequency") or [], d.get("waveBandwidth") or []
    out = {}
    for t, E in zip(d.get("waveTime", []), d.get("waveEnergyDensity") or []):
        e = sum(max(0.0, x) * w for x, w, fr in zip(E, df, f) if 0 < x < 1e4 and fr < 1 / SHELTER_MIN_TP)
        out[int(t) - int(t) % 3600] = 4 * math.sqrt(e)
    return out


def shelter_flags(site: dict[int, float], ref: dict[int, float]) -> set[int]:
    """Hours where MOP has long-period swell offshore but blocks most of it at the site."""
    return {h for h, v in site.items() if ref.get(h, 0.0) >= SHELTER_RL_M and v < SHELTER_Q * ref[h]}


def shelter_hours(buoy: str, since: datetime) -> set[int]:
    if buoy not in SHELTER:
        return set()
    return shelter_flags(long_band_hs(C.validation_url(buoy, "ecmwf_fc"), since),
                         long_band_hs(C.validation_url(SHELTER_REF, "ecmwf_fc"), since))


def buoy_now(station: str) -> dict | None:
    d = C.series(C.buoy_urls(station)[-1], ["waveHs", "waveTp", "waveDp", "waveFlagPrimary"],
                 since=datetime.now(timezone.utc) - timedelta(hours=3), max_age_s=1200)
    ok = [(t, h, p, dd) for t, h, p, dd, f in zip(d["waveTime"], d["waveHs"], d["waveTp"],
                                                   d["waveDp"], d["waveFlagPrimary"]) if f == 1]
    if not ok:
        return None
    t, h, p, dd = ok[-1]
    return {"station": station, "t": C.to_iso(t), "hsFt": round(h * M_TO_FT, 1),
            "tpS": round(p, 1), "dpDeg": round(dd)}


# ── rating ──────────────────────────────────────────────────────────────────

def _trap(x, a, b, c, d):
    if x <= a or x >= d:
        return 0.0
    if x < b:
        return (x - a) / (b - a)
    if x <= c:
        return 1.0
    return (d - x) / (d - c)


# Height preference curve. Like _trap, but the oversized side (beyond d) holds a
# floor instead of collapsing to 0 — a genuinely huge day is challenging/closed
# out (POOR-ish), NOT flat. Tiny surf below a still reads 0 (that really is flat).
# floor only takes effect above the per-break ceiling d, which no current forecast
# reaches, so this changes no rating being produced today; it fixes a latent
# "big surf mislabelled FLAT" bug.
def _height_score(x, a, b, c, d, floor=0.2):
    if x <= a:
        return 0.0
    if x < b:
        return (x - a) / (b - a)
    if x <= c:
        return 1.0
    if x < d:
        return max(floor, (d - x) / (d - c))   # identical to _trap, but never below floor
    return floor


def wind_score(speed: float | None, wfrom: float | None, normal: float) -> tuple[float, str]:
    if speed is None or wfrom is None:
        return 0.7, "unknown"
    if speed < 4:
        return 1.0, "glassy"
    rel = abs(_angdiff(wfrom, normal + 180))     # 0 = straight offshore
    if rel <= 45:
        return (1.0 if speed <= 15 else 0.7 if speed <= 25 else 0.4), "offshore"
    if rel < 135:
        return max(0.1, 1.0 - 0.08 * max(0.0, speed - 8)), "cross"
    on = speed * math.cos(math.radians(180 - rel))
    if on < 6:
        return 0.8, "light onshore"
    if on < 8:
        return 0.6, "bumpy"
    if on < 12:
        return 0.3, "onshore"
    return 0.1, "blown out"


def tide_score(ft: float | None, window: tuple[float, float]) -> float:
    if ft is None:
        return 0.7
    lo, hi = window
    if lo <= ft <= hi:
        return 1.0
    off = lo - ft if ft < lo else ft - hi
    return max(0.0, 1 - off / 1.5)


def rate(face_mid_ft: float, tp: float, dp: float, wind: tuple, tide_ft: float | None, b: dict,
         normal: float) -> dict:
    sh = _height_score(face_mid_ft, *HEIGHT_TRAP[b["type"]])
    sw, wtype = wind_score(wind[0], wind[1], normal)
    st = tide_score(tide_ft, b["tide"])
    sp = min(1.0, max(0.0, (tp - 6) / 7)) if tp else 0.0
    lo, hi = b["swell"]
    c, half = (lo + hi) / 2, (hi - lo) / 2
    dd = abs(_angdiff(dp, c)) if dp is not None else 999
    sd = math.cos(math.pi / 2 * dd / half) if dd < half else 0.0
    score = 5 * math.sqrt(sh) * (0.4 * sw + 0.2 * st + 0.2 * sp + 0.2 * sd) if sh > 0 else 0.0
    score = min(score, b.get("potential", 5.0), MODEL_CEILING)
    if wtype not in WIND_CLEAN:
        for cap_t, cap in WIND_CAPS:
            if sw <= cap_t:
                score = min(score, cap)
                break
    label = next(l for t, l in LABELS if score < t)
    out = {"score": round(score, 1), "label": label, "windType": wtype}
    if sw <= 0.3 and sh > 0:
        out["faded"] = True
    return out


def body_band(ft: float) -> str:
    for lim, band in ((1, "flat"), (2, "ankle–knee"), (3, "knee–waist"), (4, "waist–chest"),
                      (5, "chest–shoulder"), (6, "head high"), (8, "overhead")):
        if ft < lim:
            return band
    return "well overhead"


# ── assembly ────────────────────────────────────────────────────────────────

def _smooth(vals: list[float | None], n: int) -> list[float | None]:
    out, k = [], n // 2
    for i in range(len(vals)):
        w = [v for v in vals[max(0, i - k):i + k + 1] if v is not None]
        out.append(sum(w) / len(w) if w else None)
    return out


def breaking_ratios(point: str, kind: str, since: datetime, normal: float, h1: float,
                    gamma: float) -> dict[int, float]:
    """{time: Hb / Hm0} from the MOP spectrum (E8: each band shoaled and
    refracted with its own frequency and direction). Applied to the
    bias-corrected Hs, so the correction and the breaking step stay separate."""
    s = C.spectra(C.mop_url(point, kind), since=since)
    out = {}
    for i, t in enumerate(s.get("waveTime", [])):
        if i >= len(s["waveEnergyDensity"]) or (s["waveFlagPrimary"] and s["waveFlagPrimary"][i] != 1):
            continue
        E, D = s["waveEnergyDensity"][i], s["waveMeanDirection"][i]
        m = spectral_hs(s["waveFrequency"], s["waveBandwidth"], E)
        if m <= 0.05:
            continue
        hb, _ = break_spectrum(s["waveFrequency"], s["waveBandwidth"], E, D, normal, h1, gamma)
        out[int(t)] = hb / m
    return out


def swell_partitions(point: str, kind: str, since: datetime) -> dict[int, list[dict]]:
    """{time: [ {hsM, tpS, dpDeg, share}, ... ]} — the offshore MOP spectrum at
    the break split into separate swell trains (primary + secondary + windsea),
    so the UI can show a Surfline-style breakdown instead of one blended swell.
    Keyed by the same spectrum times as breaking_ratios, so it aligns with the
    forecast steps. Heights are offshore Hm0 at the MOP 10 m point (m)."""
    s = C.spectra(C.mop_url(point, kind), since=since)
    out: dict[int, list[dict]] = {}
    for i, t in enumerate(s.get("waveTime", [])):
        if i >= len(s["waveEnergyDensity"]) or (s["waveFlagPrimary"] and s["waveFlagPrimary"][i] != 1):
            continue
        trains = partition_swells(s["waveFrequency"], s["waveBandwidth"],
                                  s["waveEnergyDensity"][i], s["waveMeanDirection"][i])
        if trains:
            out[int(t)] = [{"hsM": round(w["hsM"], 2), "tpS": round(w["tpS"], 1),
                            "dpDeg": round(w["dpDeg"]) if not math.isnan(w["dpDeg"]) else None,
                            "share": round(w["share"], 2)} for w in trains]
    return out


def break_forecast(b: dict, wind: dict, tide_h: dict, now: datetime, r0: float | None = None,
                   shelter: set[int] | None = None) -> dict:
    """r0: live-buoy log ratio at b["buoy"] (buoy_log_ratio); None = no correction.
    shelter: hours flagged by shelter_hours() for b["buoy"] (safeguard; empty = none)."""
    sh_cfg = SHELTER.get(b["buoy"])
    shelter = (shelter or set()) if sh_cfg else set()
    normal, h1 = mop_meta(b["mop"])
    since = now - timedelta(hours=3)
    ec, ww = mop_series(b["mop"], "ecmwf_fc", since), mop_series(b["mop"], "forecast", since)
    cal = site_cal(b["buoy"])
    ratios: dict[int, float] = {}
    for kind in ("forecast", "ecmwf_fc"):            # ECMWF wins where both exist
        try:
            ratios.update(breaking_ratios(b["mop"], kind, since, normal, h1, b["gamma"]))
        except Exception as e:  # noqa: BLE001 — fall back to the bulk step
            log.info("surf spectrum %s %s failed: %s", b["mop"], kind, e)
    parts: dict[int, list[dict]] = {}
    for kind in ("forecast", "ecmwf_fc"):            # ECMWF wins where both exist
        try:
            parts.update(swell_partitions(b["mop"], kind, since))
        except Exception as e:  # noqa: BLE001 — swell breakdown is optional, never fatal
            log.info("surf partitions %s %s failed: %s", b["mop"], kind, e)
    steps = sorted(set(ec) | set(ww))
    hs_l, tp_l, dp_l, src_l, dis_l = [], [], [], [], []
    for t in steps:
        e, w = ec.get(t), ww.get(t)
        if e and w:
            hs = blend_hs(e[0], w[0], cal)
            tp, dp, src = e[1], e[2], "blend"
            dis = abs(cal["a_ec"] * e[0] - cal["a_ww"] * w[0]) / max(0.1, hs) > 0.3
        elif e:
            hs, tp, dp, src, dis = blend_hs(e[0], None, cal), e[1], e[2], "ecmwf", False
        else:
            hs, tp, dp, src, dis = blend_hs(None, w[0], cal), w[1], w[2], "ww3", False
        if t - t % 3600 in shelter:
            hs *= sh_cfg["bias"]
        hs *= buoy_factor(r0, (t - now.timestamp()) / 3600)
        hs_l.append(hs), tp_l.append(tp), dp_l.append(dp), src_l.append(src), dis_l.append(dis)
    hs_s, tp_s = _smooth(hs_l, SMOOTH_STEPS), _smooth(tp_l, SMOOTH_STEPS)
    off_buoy = r0 is not None and abs(r0) >= OFF_BUOY_LN
    hours = []
    for i, t in enumerate(steps):
        hs, tp, dp = hs_s[i], tp_s[i], dp_l[i]
        hour = t - t % 3600
        tide_ft = tide_h.get(hour)
        # EXPERIMENT (off by default): tide raises/lowers the breaking water depth.
        tide_m = (tide_ft / M_TO_FT) if (TIDE_BREAKING and tide_ft is not None) else 0.0
        mono, _, _ = break_wave(hs, tp, dp, normal, h1, b["gamma"])
        r = ratios.get(t)
        e8 = (hs * r / mono) if (r is not None and mono > 0 and hs < b["gamma"] * h1) else 1.0
        hb = bj_profile(hs, tp, h1, SLOPE[b["type"]], dp, normal, tide=tide_m)[0] * e8   # E12 × E8
        lead = (t - now.timestamp()) / 3600
        si = next(v for lim, v in LEAD_SI if lead < lim)
        h_ft = hb * b["cal"] * M_TO_FT
        h_ft *= nws_scale(h_ft)
        lo_ft = h_ft * RANGE[0] * (1 - si)
        sheltered = t - t % 3600 in shelter
        hi_ft = h_ft * (sh_cfg["top"] if sheltered else RANGE[1]) * (1 + si)
        wnd = wind.get(hour, (None, None, None))
        r = rate((lo_ft + hi_ft) / 2, tp, dp, wnd, tide_ft, b, normal)
        kg = komar_gaughan(deep_water_height(hs, tp, h1), tp) if hb > 0 else 0.0
        # Displayed band: a tight "most waves" range around the validated mid
        # (h_ft / faceMidFt) — round(0.85x)..round(1.15x), min 1 ft wide. The
        # shelter + forecast uncertainty (si, floor/ceil) stays in rate() above
        # and in the confidence flag; the bigger waves are "sets to X". The old
        # floor(0.85(1-si)x)..ceil(1.15(1+si)x) band read as no forecast at all
        # (e.g. 2-7 ft) — it double-counted uncertainty the badge already shows.
        disp_lo = max(0, round(h_ft * RANGE[0]))
        disp_hi = max(round(h_ft * RANGE[1]), disp_lo + 1)
        row = {
            "t": C.to_iso(t),
            "faceFt": [disp_lo, disp_hi],
            # Unrounded mid face height: whole-foot bands hide day-to-day changes
            # (round 8: a +7% Saturday rise drew the same 3–5 ft bar as Friday).
            "faceMidFt": round(max(0.0, h_ft), 1),
            # "Sets to X" (round 11): the bigger waves, H1/10 = 1.27 x the breaking
            # height (Rayleigh). Matches NWS San Diego's own "sets to" numbers on the
            # 55 observed big days (bias -0.1 ft); show it when above the band top.
            "setsFt": int(round(max(0.0, h_ft) * SETS_RATIO)),
            "hsM": round(hs, 2), "tpS": round(tp, 1), "dpDeg": round(dp),
            "hbM": round(hb, 2), "kgM": round(kg, 2),
            "windKt": None if wnd[0] is None else round(wnd[0]),
            "windFrom": None if wnd[1] is None else round(wnd[1]),
            "windGustKt": None if len(wnd) < 3 or wnd[2] is None else round(wnd[2]),
            "tideFt": None if tide_ft is None else round(tide_ft, 1),
            "conf": conf(lead, r0, sheltered), **r,
        }
        if sheltered:
            row["shelterRisk"] = True
        if lead < 48 and off_buoy:
            row["offBuoy"] = True
        if src_l[i] != "blend":
            row["src"] = src_l[i]
        if dis_l[i]:
            row["modelsDisagree"] = True
        sw = parts.get(t)
        if sw:
            row["swells"] = sw
        hours.append(row)
    return {"id": b["id"], "name": b["name"], "lat": b["lat"], "lon": b["lon"], "type": b["type"],
            "mop": b["mop"], "shoreNormal": round(normal, 1), "mopDepthM": round(h1, 1),
            "buoy": b["buoy"],
            "buoyAdj": None if r0 is None else round(math.exp(r0), 2),   # live obs / model at the buoy
            "hours": hours}


def conf(lead_h: float, r0: float | None, sheltered: bool = False) -> str:
    """By lead; never "high" while the model is off the live buoy (|ln r0| >= 0.2) or in the
    shelter regime (MOP blocking a long-period swell it often under-calls)."""
    if lead_h < 48:
        return "medium" if sheltered or (r0 is not None and abs(r0) >= OFF_BUOY_LN) else "high"
    return "medium" if lead_h < 120 else "low"


def build(now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    try:
        winds = wind_hourly(BREAKS)
    except Exception as e:  # noqa: BLE001
        log.warning("surf wind failed: %s", e)
        winds = [{} for _ in BREAKS]
    winds, wind_note = with_wind_fallback(BREAKS, winds, OUT)
    try:
        tide_h, hilo = tides(now - timedelta(days=1))
    except Exception as e:  # noqa: BLE001
        log.warning("surf tides failed: %s", e)
        tide_h, hilo = {}, []
    ratios, shelter = {}, {}
    for s in sorted({b["buoy"] for b in BREAKS}):
        try:
            shelter[s] = shelter_hours(s, now - timedelta(hours=BUOY_ADJ_WINDOW_H[0] + 1))
        except Exception as e:  # noqa: BLE001 — no safeguard, never no forecast
            log.warning("surf shelter check %s failed: %s", s, e)
            shelter[s] = set()
        try:
            ratios[s] = buoy_log_ratio(s, now, shelter[s])
        except Exception as e:  # noqa: BLE001 — no correction, never no forecast
            log.warning("surf buoy correction %s failed: %s", s, e)
            ratios[s] = None
    breaks = []
    for b, w in zip(BREAKS, winds):
        try:
            breaks.append(break_forecast(b, w, tide_h, now, ratios.get(b["buoy"]), shelter.get(b["buoy"])))
        except Exception as e:  # noqa: BLE001
            log.warning("surf break %s failed: %s", b["id"], e)
    try:
        srf = nws_surf_zone()
    except Exception as e:  # noqa: BLE001
        log.warning("NWS SRF failed: %s", e)
        srf = None
    # NWS forecaster notes (AFD .BEACHES) and surf alerts: each guarded so a
    # fetch failure never stops surf.json being written.
    try:
        from .nws import forecaster_notes
        nws_notes = forecaster_notes()
    except Exception as e:  # noqa: BLE001
        log.warning("NWS AFD failed: %s", e)
        nws_notes = None
    try:
        from .nws import surf_alerts
        nws_alerts = surf_alerts()
    except Exception as e:  # noqa: BLE001
        log.warning("NWS alerts failed: %s", e)
        nws_alerts = None
    buoys = {}
    for s in sorted({b["buoy"] for b in BREAKS}):
        try:
            buoys[s] = buoy_now(s)
        except Exception:  # noqa: BLE001
            buoys[s] = None
    return enrich({
        "generatedAt": now.isoformat(timespec="minutes"), "staleAfterHours": 12,
        "label": "Model forecast",
        "method": "CDIP MOP nearshore wave model (ECMWF and WW3 forced, blended and bias-corrected at the "
                  "buoys, then nudged toward the live buoy reading), then a random-wave shoaling and breaking model (Battjes–Janssen) from the "
                  "model's 10 m point to the beach, using each swell's own period and direction. "
                  "Wind: ECMWF IFS via Open-Meteo. "
                  "Tide: NOAA La Jolla 9410230.",
        "credits": [C.CREDIT, "Wind: Open-Meteo.com (CC BY 4.0), ECMWF IFS open data (CC BY 4.0)",
                    "Tides: NOAA CO-OPS",
                    "Surf Zone Forecast, forecaster notes and alerts: National Weather Service San Diego"],
        "verification": verification(), "breaks": breaks,
        "tides": {"station": TIDE_STATION, "name": "La Jolla", "hilo": hilo},
        "windNote": wind_note,
        "nws": srf, "nwsNotes": nws_notes, "nwsAlerts": nws_alerts, "buoys": buoys,
    }, tide_h, now)   # extras.py: display-only fields


def write(path: Path = OUT) -> int:
    payload = build()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return len(payload["breaks"])


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    print(f"surf.json: {write()} breaks")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
