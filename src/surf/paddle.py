"""Paddletracker training conditions: paddling conditions at spots in San Diego, Orange County,
Los Angeles and the Central Coast.

Writes web/api/v1/paddle_spots.json. For each paddle spot, hour by hour:
wind (speed, gust, direction; ECMWF via forecast.wind_hourly, unchanged), tide
(forecast.tides: San Diego Bay 9410170 for bay spots, La Jolla 9410230
elsewhere), NOAA tidal current predictions at the San Diego Bay Entrance
(forecast.currents, PCT0031) for the spots near it, the latest CDIP water
temperature (extras.water_temp), and for open-coast spots the surf at the
matching surf spot (surf.json / surf_spots.json, written earlier in the run).

The paddle rating is a transparent rule of thumb, not a fitted or verified
model: wind (sustained and gusts; offshore wind at an open beach is flagged
because it pushes paddlers out to sea), surf to launch through (coast spots),
predicted tidal current at the bay entrance (Shelter Island, La Playa), and a
falling tide near other harbour or lagoon mouths. Water temperature is comfort
and wetsuit advice on the page, not scored.

Run:  python -m src.surf.paddle
"""
from __future__ import annotations

import json
import logging
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import cdip as C

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web" / "api" / "v1" / "paddle_spots.json"
SURF = ROOT / "web" / "api" / "v1" / "surf.json"
SURF_SPOTS = ROOT / "web" / "api" / "v1" / "surf_spots.json"

LA_JOLLA, SD_BAY = "9410230", "9410170"
NEWPORT, LOS_ANGELES, SANTA_MONICA, SANTA_BARBARA, PORT_SAN_LUIS = "9410580", "9410660", "9410840", "9411340", "9412110"
TIDE_NAMES = {LA_JOLLA: "La Jolla", SD_BAY: "San Diego Bay", NEWPORT: "Newport Bay Entrance", LOS_ANGELES: "Los Angeles",
              SANTA_MONICA: "Santa Monica", SANTA_BARBARA: "Santa Barbara", PORT_SAN_LUIS: "Port San Luis"}

# Regions, south to north. Water temperature comes from the first CDIP buoy in each list that
# has a fresh reading (201 Scripps Nearshore, 220 Mission Bay West, 213 San Pedro South,
# 092 San Pedro, 028 Santa Monica Bay, 076 Diablo Canyon).
REGIONS = [("sd", "San Diego", ("201", "220")), ("oc", "Orange County", ("213", "092")),
           ("la", "Los Angeles", ("028", "092")), ("cc", "Central Coast", ("076",))]

# id, name, lat, lon, kind (bay|harbour|lagoon|coast), tide station, surf spot id (coast), mouth?, note
# Positions: © OpenStreetMap contributors (ODbL), via Nominatim.
PADDLE_SPOTS = [
    ("oceanside-harbor-inside", "Oceanside Harbor (inside)", 33.2078, -117.3950, "harbour", LA_JOLLA, None, True,
     "Paddle inside the breakwater; boat traffic in the channel."),
    ("agua-hedionda", "Agua Hedionda Lagoon", 33.1429, -117.3277, "lagoon", LA_JOLLA, None, True,
     "Outer lagoon by the inlet runs fast on a falling tide; the inner lagoon is calmer."),
    ("swamis-paddle", "Swamis to Seaside (Encinitas)", 33.0345, -117.2923, "coast", LA_JOLLA, "swamis", False,
     "Launch at Swamis; the usual run is south past Cardiff Reef to Seaside Reef and back, about 4 miles round trip. "
     "Surf size is shown but not in the rating here."),
    ("carlsbad-paddle", "Carlsbad State Beach", 33.1508, -117.3485, "coast", LA_JOLLA, "carlsbad-state-beach", False, None),
    ("la-jolla-shores-paddle", "La Jolla Shores", 32.8577, -117.2564, "coast", LA_JOLLA, "la-jolla-shores", False,
     "Launch at Kellogg Park; the caves and Cove are a common out-and-back."),
    ("la-jolla-cove-paddle", "La Jolla Cove", 32.8504, -117.2730, "coast", LA_JOLLA, "la-jolla-cove", False,
     "Ecological reserve; stay clear of the cliffs when there is swell."),
    ("crown-point", "Crown Point Shores (Mission Bay)", 32.7853, -117.2320, "bay", SD_BAY, None, False, None),
    ("de-anza-cove", "De Anza Cove (Mission Bay)", 32.7953, -117.2125, "bay", SD_BAY, None, False, None),
    ("fiesta-island", "Fiesta Island (Mission Bay)", 32.7785, -117.2213, "bay", SD_BAY, None, False, None),
    ("bonita-cove", "Bonita Cove (Mission Bay)", 32.7689, -117.2481, "bay", SD_BAY, None, True,
     "Near the Mission Bay entrance channel: outgoing tide and boat wakes."),
    ("shelter-island-paddle", "Shelter Island", 32.7113, -117.2300, "bay", SD_BAY, None, True,
     "Busy boat channel; stay on the shore side."),
    ("la-playa", "La Playa (bay side of Point Loma)", 32.7111, -117.2370, "bay", SD_BAY, None, True,
     "Near the bay entrance: outgoing tide and boat traffic."),
    ("glorietta-bay", "Glorietta Bay (Coronado)", 32.6753, -117.1691, "bay", SD_BAY, None, False, None),
    # Orange County, Los Angeles and the Central Coast (added 2026-12-15): the harbours, bays and beaches
    # local paddle guides and race calendars point to. Positions are approximate launch points.
    ("dana-point-harbor", "Dana Point Harbor (Baby Beach)", 33.4612, -117.7046, "harbour", NEWPORT, None, False,
     "Calm water inside the breakwater; home of the Tom Davis and Green Buoy races."),
    ("doheny", "Doheny State Beach", 33.4606, -117.6862, "coast", NEWPORT, None, False,
     "Small, slow waves most days; a common run is out of Dana Point Harbor and along the beach."),
    ("crystal-cove", "Crystal Cove / El Morro", 33.5718, -117.8396, "coast", NEWPORT, None, False,
     "Open coast in a marine protected area; the El Morro Classic turns here."),
    ("newport-back-bay", "Newport Back Bay (NAC)", 33.6203, -117.8920, "bay", NEWPORT, None, False,
     "Flat water by the Newport Aquatic Center; quiet early, breezier in the afternoon."),
    ("newport-harbor", "Newport Harbor (Balboa Island)", 33.6060, -117.8915, "harbour", NEWPORT, None, False,
     "Miles of protected harbour; boat traffic in the main channel."),
    ("huntington-harbour", "Huntington Harbour", 33.7228, -118.0711, "harbour", LOS_ANGELES, None, False,
     "Calm channels; paddlecraft can't go out to the ocean from the harbour."),
    ("alamitos-bay", "Alamitos Bay (Long Beach)", 33.7598, -118.1254, "bay", LOS_ANGELES, None, False,
     "Flat water around Naples Island; home of the Adler Paddler."),
    ("cabrillo-beach", "Cabrillo Beach (San Pedro)", 33.7108, -118.2795, "harbour", LOS_ANGELES, None, False,
     "Inside the breakwater; the Rock 2 Rock finish."),
    ("king-harbor", "King Harbor (Redondo Beach)", 33.8468, -118.3982, "harbour", SANTA_MONICA, None, False,
     "Short paddle out to the open ocean; sea lions on the buoys."),
    ("manhattan-beach", "Manhattan Beach Pier", 33.8843, -118.4108, "coast", SANTA_MONICA, None, False,
     "Open South Bay coast; the Catalina Classic finish."),
    ("marina-del-rey", "Marina del Rey (Mother's Beach)", 33.9799, -118.4553, "harbour", SANTA_MONICA, None, False,
     "Big, sheltered marina; about 2 miles to the harbour mouth."),
    ("malibu-surfrider", "Malibu (Surfrider Beach)", 34.0353, -118.6788, "coast", SANTA_MONICA, None, False,
     "Open coast facing south; the Malibu Downwinder runs this stretch."),
    ("ventura-harbor", "Ventura Harbor", 34.2460, -119.2640, "harbour", SANTA_BARBARA, None, False,
     "Sheltered harbour; boat traffic near the entrance."),
    ("santa-barbara-harbor", "Santa Barbara Harbor (West Beach)", 34.4085, -119.6915, "harbour", SANTA_BARBARA, None, False,
     "Calm launch by the harbour and Stearns Wharf; Return to the Pier starts here."),
    ("avila-beach", "Avila Beach / Port San Luis", 35.1795, -120.7325, "coast", PORT_SAN_LUIS, None, False,
     "Sheltered by Point San Luis; usually small surf. The Lifeguard Lap is raced here."),
    ("morro-bay", "Morro Bay (Embarcadero)", 35.3665, -120.8505, "bay", PORT_SAN_LUIS, None, True,
     "Back-bay flat water; the harbour mouth by Morro Rock is dangerous on a big swell or strong ebb."),
]

REGION = {**{s[0]: "sd" for s in PADDLE_SPOTS[:13]},
          **{sid: "oc" for sid in ("dana-point-harbor", "doheny", "crystal-cove", "newport-back-bay", "newport-harbor", "huntington-harbour")},
          **{sid: "la" for sid in ("alamitos-bay", "cabrillo-beach", "king-harbor", "manhattan-beach", "marina-del-rey", "malibu-surfrider")},
          **{sid: "cc" for sid in ("ventura-harbor", "santa-barbara-harbor", "avila-beach", "morro-bay")}}

# Beaches outside San Diego have no Surftracker surf model: their surf is a rough estimate from
# the Open-Meteo marine forecast at the nearest sea cell, with the direction the beach faces
# (degrees, toward the sea) for the offshore-wind check.
SWELL_NORMAL = {"doheny": 200, "crystal-cove": 225, "manhattan-beach": 255, "malibu-surfrider": 175, "avila-beach": 190}
# How much of the offshore swell reaches the beach: Doheny sits behind Dana Point, Avila behind
# Point San Luis, Surfrider mostly takes south swell. A judgement call, not a fitted number.
SWELL_SHELTER = {"doheny": 0.6, "crystal-cove": 0.9, "manhattan-beach": 1.0, "malibu-surfrider": 0.75, "avila-beach": 0.5}

# NOAA tidal current predictions, San Diego Bay Entrance: scored where it matters,
# shown as indicative at Glorietta Bay; none exists for Mission Bay.
# Lagoons that empty through a surf-zone inlet: paddling out (or back in) means
# crossing the surf at the mouth, so big surf there downgrades the lagoon.
EXIT_SURF = {"agua-hedionda": "carlsbad-state-beach"}
EXIT_OK_FT, EXIT_HARD_FT = 4, 6   # top of the face-height range at the inlet

# Surf to launch through at a beach, by the top of the face-height range. Tuned for prone
# paddlers (owner, 2026-12-13: "anything over 5 or 6 ft is hard"): up to 3 ft Good, 4-5 OK, 6+ Hard.
SURF_OK_FT, SURF_HARD_FT = 4, 6

CURRENT_STATION = "PCT0031"

# Beach spots rated on wind and tide only: the surf is shown but left out of the rating
# (owner, 2026-12-14: Swamis to Seaside is a regular paddle; don't factor in surf size there for now).
SURF_UNSCORED = {"swamis-paddle"}
CURRENT_SCORED = {"shelter-island-paddle", "la-playa"}
CURRENT_SHOWN = CURRENT_SCORED | {"glorietta-bay"}

GOOD, OK, HARD = 2, 1, 0
LEVEL = {GOOD: "Good", OK: "OK", HARD: "Hard"}
COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]


def _dir(d: float | None) -> str:
    return "" if d is None else COMPASS[round((d % 360) / 22.5) % 16]


def _angdiff(a: float, b: float) -> float:
    return (a - b + 540) % 360 - 180


def current_at(events: list[dict], ep: int) -> dict | None:
    """Predicted current at an hour, eased between NOAA max/slack events.
    {"kt", "type": flood|ebb|slack, "towardDeg"}; None outside the events."""
    ev = sorted(((datetime.fromisoformat(e["t"]).timestamp(), e) for e in events), key=lambda x: x[0])
    signed = lambda e: e["kt"] if e["type"] == "flood" else -e["kt"] if e["type"] == "ebb" else 0.0
    for (t0, e0), (t1, e1) in zip(ev, ev[1:]):
        if t0 <= ep <= t1:
            f = (ep - t0) / max(1.0, t1 - t0)
            v = signed(e0) + (signed(e1) - signed(e0)) * (1 - math.cos(math.pi * f)) / 2
            kind = "slack" if abs(v) < 0.2 else "flood" if v > 0 else "ebb"
            src = next((e for e in (e1, e0) if e["type"] == kind), None)
            return {"kt": round(abs(v), 1), "type": kind, "towardDeg": src.get("towardDeg") if src else None}
    return None


def _chop(eff: float, gusty: bool) -> str:
    """Plain words for the water surface at an effective wind speed (kt)."""
    if eff > 13:
        return "rough, hard going"
    base = "some chop" if eff <= 10 else "choppy"
    return f"{base} in the gusts" if gusty else base


# ── the rule of thumb ────────────────────────────────────────────────────
def rate_hour(kind: str, wind: tuple | None, tide_ft: float | None, tide_next: float | None,
              surf: dict | None, normal: float | None, mouth: bool, current: dict | None = None,
              exit_surf: dict | None = None) -> dict:
    """One hour's paddle rating: {"level": 0-2 | None, "label", "reason"}."""
    if not wind or wind[0] is None or wind[1] is None:
        return {"level": None, "label": None, "reason": "No wind forecast for this hour."}
    kt, wfrom, gust = wind
    eff = max(kt, 0.7 * gust) if gust is not None else kt
    coast = kind == "coast"
    good_max, ok_max = (6, 11) if coast else (8, 13)
    wl = GOOD if eff <= good_max else OK if eff <= ok_max else HARD
    gtxt = f", gusts {round(gust)}" if gust is not None and gust >= kt + 4 else ""
    wtxt = f"{_dir(wfrom)} {round(kt)} kt{gtxt}"
    issues = []   # (level, text)
    gusty = gust is not None and gust >= kt + 6 and 0.7 * gust > kt
    if coast and normal is not None:
        off = abs(_angdiff(wfrom, normal + 180))   # 0 = straight offshore
        on = abs(_angdiff(wfrom, normal))          # 0 = straight onshore
        side = ("offshore" if off <= 45 else "cross-offshore" if off <= 80
                else "onshore" if on <= 45 else "cross-onshore" if on <= 80 else "cross-shore")
        if off <= 80 and eff > 8:
            wl = HARD
            issues.append((HARD, f"{wtxt} {side}: it can push you out to sea"))
        elif wl < GOOD and off <= 80:
            issues.append((wl, f"{wtxt} {side}: stay close to shore"))
        elif wl < GOOD:
            issues.append((wl, f"{wtxt} {side}, {_chop(eff, gusty)}"))
    elif wl < GOOD:
        issues.append((wl, f"{wtxt}, {_chop(eff, gusty)}"))
    level = wl
    if coast and surf and surf.get("faceFt"):
        hi = surf["faceFt"][1]
        sl = GOOD if hi < SURF_OK_FT else OK if hi < SURF_HARD_FT else HARD
        if sl < GOOD:
            est = surf.get("est")
            issues.append((sl, f"{'about ' if est else ''}{surf['faceFt'][0]}–{hi} ft surf to launch through{' (estimate)' if est else ''}"))
        level = min(level, sl)
    if exit_surf and exit_surf.get("faceFt"):
        lo_ft, hi_ft = exit_surf["faceFt"]
        if hi_ft >= EXIT_OK_FT:
            el = HARD if hi_ft >= EXIT_HARD_FT else OK
            level = min(level, el)
            issues.append((el, f"{lo_ft}–{hi_ft} ft surf at the inlet: hard to paddle out of the lagoon"))
    if current is not None:
        kt = current["kt"]
        if current["type"] == "ebb" and kt >= 2.0:
            level = HARD
            issues.append((HARD, f"ebb current about {kt} kt"))
        elif (current["type"] == "ebb" and kt >= 1.0) or (current["type"] == "flood" and kt >= 1.5):
            level = min(level, OK)
            issues.append((OK, f"{current['type']} current about {kt} kt"))
    elif mouth and tide_ft is not None and tide_next is not None and tide_next - tide_ft <= -0.6:
        level = min(level, OK)   # an ebb alone makes it harder going, not "Hard"
        issues.append((OK, "strong outgoing tide near the mouth"))
    if issues:
        issues.sort(key=lambda x: x[0])
        reason = "; ".join(t for _, t in issues)
    else:
        calm = "flat water" if not coast else "small surf" if surf else "light conditions"
        reason = f"Light wind ({wtxt}), {calm}"
    return {"level": level, "label": LEVEL[level], "reason": reason[0].upper() + reason[1:] + "."}


SUNSET_MARGIN_MIN = 30   # windows end this long before sunset: no paddling into dusk


def _summary(run: list[dict]) -> dict:
    """The same fields for every window: wind range, top gust, main direction, surf, tide."""
    kts = [h["windKt"] for h in run if h.get("windKt") is not None]
    gusts = [h["windGustKt"] for h in run if h.get("windGustKt") is not None]
    dirs = [h["windFrom"] for h in run if h.get("windFrom") is not None]
    faces = [h.get("faceFt") or h.get("exitFaceFt") for h in run if h.get("faceFt") or h.get("exitFaceFt")]
    tides = [h["tideFt"] for h in run if h.get("tideFt") is not None]
    out = {}
    if kts:
        out["windKt"] = [min(kts), max(kts)]
    if gusts:
        out["gustKt"] = max(gusts)
    peak = max((h for h in run if h.get("windKt") is not None and h.get("windFrom") is not None),
               key=lambda h: h["windKt"], default=None)
    if peak:
        out["windFrom"] = peak["windFrom"]   # direction when it blows hardest, not an average of light airs
    if faces:
        out["faceFt"] = [min(f[0] for f in faces), max(f[1] for f in faces)]
    if tides:
        out["tideFt"] = [round(min(tides), 1), round(max(tides), 1)]
        out["tideTrend"] = "rising" if tides[-1] > tides[0] + 0.2 else "falling" if tides[-1] < tides[0] - 0.2 else "steady"
    return out


def best_windows(hours: list[dict], sun: list[dict]) -> list[dict]:
    """Per local day (sun entries): the longest daylight run at that day's best level."""
    out = []
    for d in sun:
        a, b = d.get("sunrise"), d.get("sunset")
        if not a or not b:
            continue
        lo, hi = datetime.fromisoformat(a), datetime.fromisoformat(b)
        day = [h for h in hours if h.get("level") is not None and lo <= datetime.fromisoformat(h["t"]) <= hi]
        if not day:
            continue
        top = max(h["level"] for h in day)
        runs, cur = [], []
        for h in day:
            if h["level"] == top:
                cur.append(h)
            elif cur:
                runs.append(cur); cur = []
        if cur:
            runs.append(cur)
        run = max(runs, key=len)
        end = datetime.fromisoformat(run[-1]["t"]) + timedelta(hours=1)
        last = hi - timedelta(minutes=SUNSET_MARGIN_MIN)
        stop = min(end, last)
        stop = stop.replace(minute=stop.minute - stop.minute % 15, second=0, microsecond=0)
        if stop <= datetime.fromisoformat(run[0]["t"]):
            stop = min(end, hi)
        w = {"date": d["date"], "from": run[0]["t"], "to": C.to_iso(stop.timestamp()),
             "level": top, "label": LEVEL[top], "reason": run[0]["reason"],
             "summary": _summary(run)}
        later = [h for h in day if datetime.fromisoformat(h["t"]) > end]
        if later and min(h["level"] for h in later) < top:
            w["worseAfter"] = run[-1]["t"]
        out.append(w)
    return out


def swell_face(hs_m: float | None, tp_s: float | None, shelter: float = 1.0) -> list[int] | None:
    """Rough breaking-face range (ft) at a beach from the offshore significant wave height and
    peak period: longer-period swell stands up taller at the shore. A rule of thumb, shown as an
    estimate; the San Diego beaches use the Surftracker surf model instead."""
    if hs_m is None:
        return None
    k = 1.0 if not tp_s or tp_s < 10 else 1.25 if tp_s < 13 else 1.5
    hi = hs_m * 3.281 * k * shelter
    return [max(0, int(round(hi * 0.65))), max(1, int(round(hi)))]


def swell_refs(cfgs: list[dict]) -> dict[str, dict]:
    """{spot id: {"hours": [{t, faceFt, hsM, tpS, dpDeg, est}]}} from the Open-Meteo marine forecast
    (nearest sea cell), for beaches with no Surftracker surf model."""
    from . import forecast as F
    if not cfgs:
        return {}
    js = F._get_json("https://marine-api.open-meteo.com/v1/marine", {
        "latitude": ",".join(str(c["lat"]) for c in cfgs), "longitude": ",".join(str(c["lon"]) for c in cfgs),
        "hourly": "wave_height,wave_period,wave_direction", "timezone": "GMT", "forecast_days": 7, "past_days": 1,
        "cell_selection": "sea",
    })
    js = js if isinstance(js, list) else [js]
    out = {}
    for c, loc in zip(cfgs, js):
        h = loc.get("hourly", {})
        hours = []
        for t, hs, tp, dp in zip(h.get("time", []), h.get("wave_height", []), h.get("wave_period", []), h.get("wave_direction", [])):
            face = swell_face(hs, tp, SWELL_SHELTER.get(c["id"], 1.0))
            if face is None:
                continue
            ep = int(datetime.fromisoformat(t).replace(tzinfo=timezone.utc).timestamp())
            hours.append({"t": C.to_iso(ep), "faceFt": face, "hsM": round(hs, 2), "tpS": round(tp, 1) if tp else None,
                          "dpDeg": round(dp) if dp is not None else None, "est": True})
        if hours:
            out[c["id"]] = {"hours": hours}
    return out


def _surf_refs() -> dict[str, dict]:
    refs = {}
    for path, key in ((SURF, "breaks"), (SURF_SPOTS, "spots")):
        try:
            for b in json.loads(path.read_text(encoding="utf-8")).get(key, []):
                refs[b["id"]] = b
        except (OSError, ValueError) as e:
            log.warning("paddle: could not read %s: %s", path.name, e)
    return refs


def _nearest_surf(ref: dict | None, ep: int) -> dict | None:
    if not ref:
        return None
    best = min(ref["hours"], key=lambda h: abs(datetime.fromisoformat(h["t"]).timestamp() - ep), default=None)
    if best and abs(datetime.fromisoformat(best["t"]).timestamp() - ep) <= 2 * 3600:
        return best
    return None


def build(now: datetime | None = None) -> dict:
    from . import forecast as F
    from .extras import sun_days, water_temp

    now = now or datetime.now(timezone.utc)
    cfgs = [{"id": s[0], "name": s[1], "lat": s[2], "lon": s[3]} for s in PADDLE_SPOTS]
    try:
        winds = F.wind_hourly(cfgs)
    except Exception as e:  # noqa: BLE001
        log.warning("paddle wind failed: %s", e)
        winds = [{} for _ in cfgs]
    winds, wind_note = F.with_wind_fallback(cfgs, winds, OUT, key="spots")
    start = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
    tides = {}
    for st in dict.fromkeys(s[5] for s in PADDLE_SPOTS):
        try:
            tides[st] = F.tides(start, station=st)
        except Exception as e:  # noqa: BLE001
            log.warning("paddle tides %s failed: %s", st, e)
            tides[st] = ({}, [])
    try:
        cur_events = F.currents(start, station=CURRENT_STATION)
    except Exception as e:  # noqa: BLE001
        log.warning("paddle currents failed: %s", e)
        cur_events = []
    wts = {}
    for rid, _, sst in REGIONS:
        try:
            wts[rid] = water_temp(now, sst)
        except Exception as e:  # noqa: BLE001
            log.warning("paddle water temp %s failed: %s", rid, e)
            wts[rid] = None
    wt = wts.get("sd")
    refs = _surf_refs()
    try:
        swell = swell_refs([c for c in cfgs if c["id"] in SWELL_NORMAL])
    except Exception as e:  # noqa: BLE001
        log.warning("paddle swell failed: %s", e)
        swell = {}
    sun = sun_days(now - timedelta(days=1))
    t0 = int(now.replace(minute=0, second=0, microsecond=0).timestamp()) - 3600
    t1 = t0 + 7 * 24 * 3600
    spots = []
    for (sid, name, lat, lon, kind, st, ref_id, mouth, note), w in zip(PADDLE_SPOTS, winds):
        ref = refs.get(ref_id) if ref_id else swell.get(sid)
        exit_ref = refs.get(EXIT_SURF[sid]) if sid in EXIT_SURF else None
        normal = (ref.get("shoreNormal") if ref else None) if ref_id else SWELL_NORMAL.get(sid)
        th = tides.get(st, ({}, []))[0]
        hours = []
        for ep in range(t0, t1, 3600):
            wind = w.get(ep)
            surf = _nearest_surf(ref, ep)
            cur = current_at(cur_events, ep) if sid in CURRENT_SHOWN else None
            xs = _nearest_surf(exit_ref, ep)
            r = rate_hour(kind, wind, th.get(ep), th.get(ep + 3600), None if sid in SURF_UNSCORED else surf, normal, mouth,
                          cur if sid in CURRENT_SCORED else None, xs)
            h = {"t": C.to_iso(ep), "windKt": round(wind[0]) if wind else None,
                 "windFrom": round(wind[1]) if wind else None,
                 "windGustKt": round(wind[2]) if wind and wind[2] is not None else None,
                 "tideFt": round(th[ep], 2) if ep in th else None, **r}
            if cur:
                h["current"] = cur
            if xs and xs.get("faceFt"):
                h["exitFaceFt"] = xs["faceFt"]
            if surf:
                h.update(faceFt=surf["faceFt"], hsM=surf.get("hsM"), tpS=surf.get("tpS"), dpDeg=surf.get("dpDeg"))
                if surf.get("est"):
                    h["surfEst"] = True
            hours.append(h)
        spot = {"id": sid, "name": name, "region": REGION.get(sid, "sd"), "lat": lat, "lon": lon, "kind": kind, "mouth": mouth,
                "tideStation": st, "surfRef": ref_id if ref_id and ref else None, "shoreNormal": normal,
                "surfEst": bool(not ref_id and ref),
                "currentStation": CURRENT_STATION if sid in CURRENT_SHOWN else None,
                "currentScored": sid in CURRENT_SCORED,
                "exitSurf": EXIT_SURF[sid] if exit_ref else None,
                "surfScored": sid not in SURF_UNSCORED,
                "hours": hours, "best": best_windows(hours, sun)}
        if note:
            spot["note"] = note
        spots.append(spot)
    return {
        "generatedAt": now.isoformat(timespec="minutes"), "staleAfterHours": 30, "label": "Rule of thumb",
        "windNote": wind_note, "waterTemp": wt,
        "regions": [{"id": rid, "name": nm, "waterTemp": wts.get(rid)} for rid, nm, _ in REGIONS],
        "sources": "Wind: ECMWF via Open-Meteo. Tides and currents: NOAA CO-OPS predictions. Water: CDIP. "
                   "Surf: Surftracker model (San Diego); elsewhere a rough estimate from the Open-Meteo marine forecast. "
                   "Spot positions: © OpenStreetMap contributors.",
        "currentStationName": "San Diego Bay Entrance",
        "tides": {st: {"name": TIDE_NAMES[st], "hourly": [[C.to_iso(t), round(v, 2)] for t, v in sorted(tides[st][0].items())],
                       "hilo": tides[st][1]} for st in tides},
        "sun": sun,
        "spots": spots,
    }


def write(path: Path = OUT) -> int:
    data = build()
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return len(data["spots"])


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        n = write()
        log.info("paddle_spots.json: %d spots", n)
    except Exception as e:  # noqa: BLE001
        log.warning("paddle build failed: %s", e)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
