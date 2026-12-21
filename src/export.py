"""Dump trips out of SQLite into web/data.js so the static front-end can render.

The output mirrors the shape the design's analytics.js expects (window.SD.TRIPS)
but extends it with yellowtail, dorado, trophyCount, and per-angler-per-day so
the trophy-focused dashboard works.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .analytics import (
    _OVERALL_BREAKS, _anomaly_boost, _breaks_from_weights, _load_weights, _score,
    build_forecast,
)
from .conditions import snapshot as conditions_snapshot
from .dates import pacific_today
from .forecast import build_forecast_payload, calculate_consensus
from .sixpack_boats import SIXPACK_BOATS
from .sst import LOCATIONS as SST_LOCATIONS

LANDINGS_META = [
    {"name": "H&M Landing",            "lat": 32.7235, "lng": -117.2276, "googleRating": 4.3, "googleCount": 850,  "region": "san_diego"},
    {"name": "Fisherman's Landing",     "lat": 32.7250, "lng": -117.2265, "googleRating": 4.5, "googleCount": 650,  "region": "san_diego"},
    {"name": "Point Loma Sportfishing", "lat": 32.7241, "lng": -117.2273, "googleRating": 4.4, "googleCount": 420,  "region": "san_diego"},
    {"name": "Seaforth Sportfishing",   "lat": 32.7631, "lng": -117.2355, "googleRating": 4.7, "googleCount": 310,  "region": "san_diego"},
    {"name": "Oceanside Sea Center",    "lat": 33.2052, "lng": -117.3891, "googleRating": 4.6, "googleCount": 180,  "region": "san_diego"},
]

LANDINGS = (
    "H&M Landing",
    "Fisherman's Landing",
    "Point Loma Sportfishing",
    "Seaforth Sportfishing",
    "Oceanside Sea Center",
    # OC/LA
    "22nd Street Landing",
    "Long Beach Sportfishing",
    "Marina Del Rey Sportfishing",
    "Redondo Beach Sportfishing",
    "LA Waterfront Sportfishing",
    "Pierpoint Landing",
    "Newport Landing",
    "Davey's Locker",
    "Dana Wharf Sportfishing",
    # Ventura
    "Channel Islands Sportfishing",
    "Hooks Landing",
    "Ventura Harbor Sportfishing",
)

TRIP_LENGTHS = (
    "Full Day", "Overnight",
    "1.5 Day", "2 Day", "2.5 Day", "3 Day", "3.5 Day", "4 Day", "5 Day",
    "6 Day", "7 Day", "Long Range",
)

SPECIES = ("Bluefin", "Yellowfin", "Yellowtail", "Dorado",
           "Skipjack", "Bigeye", "Albacore")

TROPHY_SPECIES = ("Bluefin", "Yellowfin", "Yellowtail", "Dorado")

MOON_PHASES = ("New", "Waxing Crescent", "First Quarter", "Waxing Gibbous",
               "Full", "Waning Gibbous", "Last Quarter", "Waning Crescent")


_FULL_CATCH_CUTOFF: str = (date.today() - timedelta(days=30)).isoformat()


def _round(v, n: int = 4):
    return round(v, n) if v is not None else None


def _trip_to_js(row: sqlite3.Row, include_full_catch: bool = False) -> dict:
    d = row["date"]
    year, month, day = (int(x) for x in d.split("-"))
    # Core fields always present
    t: dict = {
        "id": row["id"],
        "date": d,
        "year": year,
        "month": month,
        "day": day,
        "boat": row["boat"],
        "landing": row["landing"],
        "tripLength": row["trip_length"],
        "tripLengthDays": row["trip_length_days"],
        "anglers": row["anglers"],
        # Trophy species kept even when 0 — accessed directly in _today_summary
        "Bluefin": row["bluefin"] or 0,
        "Yellowfin": row["yellowfin"] or 0,
        "Yellowtail": row["yellowtail"] or 0,
        "Dorado": row["dorado"] or 0,
        "trophyCount": row["trophy_count"],
        # Round to 4 dp — frontend needs <0.001 precision but not 16 digits
        "trophyPerAngler": _round(row["trophy_per_angler"]),
        "trophyPerAnglerPerDay": _round(row["trophy_per_angler_per_day"]),
        # totalTuna omitted: analytics.js preprocessTrips() recomputes it from
        # trophy species, so shipping a duplicate wastes ~500 KB.
        "moonPhase": row["moon_phase"],
        "moonIllum": _round(row["moon_illum"], 1),
        "daysFromNew": _round(row["days_from_new"], 1),
        "daysFromFull": _round(row["days_from_full"], 1),
        "region": row["region"] or "san_diego",
    }

    # Secondary species: omit when 0 — frontend uses || 0 fallback
    _row_keys = row.keys()
    for key, col in (
        ("Skipjack",      "skipjack"),
        ("Bigeye",        "bigeye"),
        ("Albacore",      "albacore"),
        ("Rockfish",      "rockfish"),
        ("Sheephead",     "sheephead"),
        ("Calico Bass",   "calico_bass"),
        ("Sand Bass",     "sand_bass"),
        ("Halibut",       "halibut"),
        ("Lingcod",       "lingcod"),
        ("Whitefish",     "whitefish"),
        ("Bonito",        "bonito"),
        ("Barracuda",     "barracuda"),
        ("White Sea Bass","white_sea_bass"),
    ):
        v = (row[col] if col in _row_keys else 0) or 0
        if v:
            t[key] = v

    # Omit default/null metadata fields to reduce payload
    src = row["source"] or "fish_count_page"
    if src != "fish_count_page":
        t["source"] = src
    if row["is_preliminary"]:
        t["isPreliminary"] = True
    reported_at = row["reported_at"] if "reported_at" in _row_keys else None
    if reported_at:
        t["reportedAt"] = reported_at
    written_text = row["written_text"] if "written_text" in _row_keys else None
    if written_text:
        t["rawText"] = written_text[:300]

    if include_full_catch or d >= _FULL_CATCH_CUTOFF:
        fc = row["full_catch"] if "full_catch" in _row_keys else None
        if fc:
            t["fullCatch"] = json.loads(fc)
    return t


def _boats_from_trips(trips: list[dict]) -> list[dict]:
    """Distinct boat/landing pairs seen in the data, with the trip lengths each
    boat has actually run. Drives the boat-filter dropdown."""
    by_key: dict[tuple[str, str], dict] = {}
    for t in trips:
        key = (t["boat"], t["landing"])
        b = by_key.setdefault(key, {"name": t["boat"], "landing": t["landing"], "lengths": set()})
        b["lengths"].add(t["tripLength"])
    return [
        {"name": b["name"], "landing": b["landing"], "lengths": sorted(b["lengths"])}
        for b in sorted(by_key.values(), key=lambda x: (x["landing"], x["name"]))
    ]


def _scheduled_to_js(row: sqlite3.Row) -> dict:
    return {
        "landing": row["landing"],
        "boat": row["boat"],
        "tripTypeRaw": row["trip_type_raw"],
        "tripLength": row["trip_length"],
        "tripLengthDays": row["trip_length_days"],
        "departureAt": row["departure_at"],
        "returnAt": row["return_at"],
        "price": row["price"],
        "capacity": row["capacity"],
        "openSpots": row["open_spots"],
        "reservedSpots": row["reserved_spots"],
        "note": row["note"],
        "tripStatus": row["trip_status"],
        "targetSpecies": row["target_species"],
        "whatsIncluded": row["whats_included"],
        "mealsIncluded": bool(row["meals_included"]) if row["meals_included"] is not None else False,
        "mealValue": row["meals_value"] or 0,
        "effectivePrice": row["effective_price"],
        "sourceId": row["source_id"],
        "bookable": bool((row["open_spots"] or 0) > 0) and (row["trip_status"] or "").lower() != "cancelled",
    }


def _today_summary(trips: list[dict]) -> dict | None:
    """Summarise the most recent date's catch for the Today's Catch banner.

    Uses the latest date present in the data rather than calendar today,
    because landing sites typically post yesterday's results — the widget
    would otherwise always be empty until sites catch up.

    Splits boats into:
      - boats: returned/final trips (is_preliminary=False) — count toward totals
      - stillFishing: preliminary/called-in trips (is_preliminary=True) — shown separately
    """
    if not trips:
        return None
    # Filter by numeric length so novel trip-length labels (e.g. "3.5 Day") are
    # never silently dropped just because they're missing from the TRIP_LENGTHS list.
    qualifying = [t for t in trips if (t.get("tripLengthDays") or 0) >= 0.75]
    if not qualifying:
        return None
    today_str = max(t["date"] for t in qualifying)
    today = [t for t in qualifying if t["date"] == today_str]
    if not today:
        return None

    # Split into final (returned) and preliminary (still fishing).
    final_today = [t for t in today if not t.get("isPreliminary")]
    prelim_today = [t for t in today if t.get("isPreliminary")]

    # One row per boat for final: keep the trip with the highest trophyPerAnglerPerDay.
    by_boat: dict[str, dict] = {}
    for t in final_today:
        key = t["boat"]
        if key not in by_boat or (t["trophyPerAnglerPerDay"] or 0) > (by_boat[key]["trophyPerAnglerPerDay"] or 0):
            by_boat[key] = t
    boats = sorted(by_boat.values(), key=lambda t: t["trophyPerAnglerPerDay"] or 0, reverse=True)
    deduped = list(by_boat.values())

    # Preliminary trips: flat list, one entry per boat (dedup, keep first seen).
    seen_prelim: set[str] = set()
    still_fishing: list[dict] = []
    for t in prelim_today:
        key = t["boat"].lower()
        if key in seen_prelim:
            continue
        seen_prelim.add(key)
        catch: dict[str, int] = {}
        for sp in ("Bluefin", "Yellowfin", "Yellowtail", "Dorado", "Skipjack", "Bigeye", "Albacore"):
            v = t.get(sp, 0) or 0
            if v > 0:
                catch[sp] = v
        still_fishing.append({
            "boat": t["boat"],
            "landing": t["landing"],
            "tripLength": t["tripLength"],
            "anglers": t["anglers"],
            "catch": catch,
            "reportedAt": t.get("reportedAt"),
            "rawText": t.get("rawText"),
            "source": t.get("source"),
        })

    return {
        "date": today_str,
        "trophyCount": sum(t["trophyCount"] for t in deduped),
        "anglers": sum(t["anglers"] for t in deduped),
        "boatCount": len(deduped),
        "boats": [
            {
                "boat": t["boat"],
                "landing": t["landing"],
                "tripLength": t["tripLength"],
                "anglers": t["anglers"],
                "Bluefin": t["Bluefin"],
                "Yellowfin": t["Yellowfin"],
                "Yellowtail": t["Yellowtail"],
                "Dorado": t["Dorado"],
                "trophyPerAnglerPerDay": t["trophyPerAnglerPerDay"],
                **({"fullCatch": t["fullCatch"]} if "fullCatch" in t else {}),
            }
            for t in boats
        ],
        "stillFishing": still_fishing,
        "Bluefin":    sum(t["Bluefin"]    for t in deduped),
        "Yellowfin":  sum(t["Yellowfin"]  for t in deduped),
        "Yellowtail": sum(t["Yellowtail"] for t in deduped),
        "Dorado":     sum(t["Dorado"]     for t in deduped),
    }


def _sst_payload(conn: sqlite3.Connection) -> dict:
    """Build window.SD.SST: forecast + 90-day history per location."""
    history_rows = conn.execute(
        """SELECT date, location, sst_fahrenheit, anomaly
           FROM ocean_temps
           WHERE date >= date('now', '-90 days')
           ORDER BY date, location"""
    ).fetchall()
    history = [
        {
            "date": r["date"],
            "location": r["location"],
            "sst": r["sst_fahrenheit"],
            "anomaly": r["anomaly"],
        }
        for r in history_rows
    ]
    return {
        "forecast": build_forecast(conn),
        "history": history,
        "locations": list(SST_LOCATIONS.keys()),
    }


def _ocla_conditions_payload(conn: sqlite3.Connection, days: int = 60) -> dict:
    """OC/LA conditions for the OC/LA region file (not data.js, which is SD-only):
    daily SST + wind at the OC/LA points. Meant for split_by_region's
    per-region payload as "CONDITIONS".

    {"points": {name: {"lat", "lng"}}, "landingPoint": {landing: point},
     "daily": [{"date", "location", "sstF", "windKn", "windDeg"}, ...]}
    Empty "daily" if the table doesn't exist yet.
    """
    from .ocla_conditions import LANDING_POINT, POINTS
    out = {"points": {n: {"lat": la, "lng": lo} for n, (la, lo) in POINTS.items()},
           "landingPoint": dict(LANDING_POINT), "daily": []}
    try:
        rows = conn.execute(
            "SELECT date, location, sst_fahrenheit, wind_speed_kn, wind_dir_deg"
            " FROM ocla_conditions WHERE date >= ? ORDER BY date, location",
            ((date.today() - timedelta(days=days)).isoformat(),)).fetchall()
    except sqlite3.OperationalError:
        return out
    out["daily"] = [{"date": r[0], "location": r[1], "sstF": _round(r[2], 1),
                     "windKn": _round(r[3], 1), "windDeg": _round(r[4], 0)} for r in rows]
    return out


def _marine_payload(conn: sqlite3.Connection, region: str) -> dict:
    """window.SD.MARINE: NWS marine forecast/alerts, tides, buoys for one region."""
    try:
        from .marine import region_payload
        return region_payload(conn, region)
    except Exception:  # noqa: BLE001 — never fail the export over conditions
        return {}


def _recent_predictions(conn: sqlite3.Connection, days: int = 14) -> list[dict]:
    """Last `days` days of model-predicted score vs actual fishing quality."""
    cutoff = (date.today() - timedelta(days=days)).isoformat()
    all_tpa = [r[0] for r in conn.execute(
        "SELECT AVG(trophy_per_angler_per_day) FROM trips"
        " WHERE is_half_day=0 AND anglers>=5 GROUP BY date HAVING COUNT(*)>=2"
    ).fetchall() if r[0] is not None]
    if not all_tpa:
        return []
    w = _load_weights()
    overall_breaks = _breaks_from_weights(w, "overall_breaks", _OVERALL_BREAKS)

    def _pct_rating(tpa: float) -> float:
        rank = sum(1 for v in all_tpa if v <= tpa) / len(all_tpa)
        return round(max(1.0, min(10.0, 1.0 + rank * 9.0)), 1)

    try:
        rows = conn.execute(
            """SELECT hc.date, hc.sst_offshore, hc.sst_anomaly,
                      AVG(t.trophy_per_angler_per_day) AS avg_tpa,
                      COUNT(DISTINCT t.id) AS n_boats
               FROM historical_conditions hc
               JOIN trips t ON t.date = hc.date
               WHERE hc.date >= ? AND t.is_half_day=0 AND t.anglers>=5
               GROUP BY hc.date
               HAVING COUNT(DISTINCT t.id) >= 2
               ORDER BY hc.date DESC LIMIT ?""",
            (cutoff, days),
        ).fetchall()
    except Exception:
        return []

    result = []
    for r in rows:
        if r["sst_offshore"] is None:
            continue
        boost = _anomaly_boost(r["sst_anomaly"])
        predicted = round(min(10.0, max(1.0, _score(r["sst_offshore"], overall_breaks) + boost)), 1)
        actual_rating = _pct_rating(r["avg_tpa"])
        result.append({
            "date": r["date"],
            "predicted": predicted,
            "actualTpa": round(r["avg_tpa"], 3),
            "actualRating": actual_rating,
            "error": round(abs(predicted - actual_rating), 2),
            "nBoats": r["n_boats"],
        })
    return result


def _consensus_accuracy_correlation(conn: sqlite3.Connection) -> list[dict]:
    """Retroactively compute offshore consensus for logged accuracy days and group by label."""
    try:
        from .forecast import _wind_direction_score, _sst_gradient_score
        from .chlorophyll import score_chlorophyll

        rows = conn.execute(
            """SELECT al.date, al.error, al.correct_direction,
                      hc.sst_offshore,
                      hc.wind_is_offshore, hc.wind_is_upwelling,
                      hc.sst_gradient,
                      hc.chlorophyll_nearshore, hc.chlorophyll_offshore
               FROM forecast_accuracy_log al
               LEFT JOIN historical_conditions hc ON hc.date = al.date
               WHERE al.error IS NOT NULL AND hc.sst_offshore IS NOT NULL
               ORDER BY al.date DESC LIMIT 365"""
        ).fetchall()
        if not rows:
            return []

        bw = _load_weights()
        ob = _breaks_from_weights(bw, "overall_breaks", _OVERALL_BREAKS)

        by_label: dict[str, list] = {"Strong": [], "Moderate": [], "Mixed": [], "Conflicted": []}
        for r in rows:
            fs = {
                "sst":          round(_score(r["sst_offshore"], ob), 1),
                "wind_dir":     round(_wind_direction_score(r["wind_is_offshore"], r["wind_is_upwelling"], "offshore"), 1),
                "sst_gradient": round(_sst_gradient_score(r["sst_gradient"], "offshore"), 1),
                "chlorophyll":  round(score_chlorophyll(r["chlorophyll_nearshore"], r["chlorophyll_offshore"], "offshore"), 1),
            }
            lbl = calculate_consensus(fs, "offshore")["consensus_label"]
            if lbl in by_label:
                by_label[lbl].append({"error": r["error"], "dir": r["correct_direction"]})

        result = []
        for lbl in ["Strong", "Moderate", "Mixed", "Conflicted"]:
            entries = by_label[lbl]
            if not entries:
                continue
            avg_err = sum(e["error"] for e in entries) / len(entries)
            dir_acc = sum(e["dir"] for e in entries) / len(entries) * 100
            result.append({
                "label":        lbl,
                "n":            len(entries),
                "avg_error":    round(avg_err, 2),
                "direction_acc": round(dir_acc, 1),
            })
        return result
    except Exception as e:
        import logging
        logging.getLogger(__name__).debug("consensus_correlation failed: %s", e)
        return []


def _reviews_payload(conn: sqlite3.Connection) -> dict:
    try:
        from .reviews import reviews_for_export
        return reviews_for_export(conn)
    except Exception:
        return {'byBoat': {}, 'summary': {}}


def _reviews_admin_stats(conn: sqlite3.Connection) -> dict:
    try:
        from .reviews import reviews_admin_stats
        return reviews_admin_stats(conn)
    except Exception:
        return {'total': 0, 'pending': 0, 'approved': 0, 'rejected': 0, 'pendingReviews': []}


_WEB_DIR = Path(__file__).resolve().parent.parent / "web"


def _local_photo(url):
    """Keep a site-relative photo path only if the file exists in web/.

    A stored path can go stale (the file was renamed, e.g. .png -> .jpg, or
    never saved), and the boat page then shows a broken image. Try the
    other common extensions before giving up; remote URLs pass through.
    """
    if not url or "://" in url or url.startswith("//"):
        return url
    rel = url.lstrip("/")
    # A PNG photo with a JPEG copy beside it: serve the (much smaller) JPEG.
    if rel.lower().endswith(".png"):
        jpg = Path(rel).with_suffix(".jpg")
        if (_WEB_DIR / jpg).is_file():
            return ("/" if url.startswith("/") else "") + jpg.as_posix()
    if (_WEB_DIR / rel).is_file():
        return url
    stem = Path(rel).with_suffix("")
    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        cand = stem.with_suffix(ext)
        if (_WEB_DIR / cand).is_file():
            return ("/" if url.startswith("/") else "") + cand.as_posix()
    return None


def _boat_profiles_payload(conn: sqlite3.Connection) -> dict:
    """Build window.SD.BOAT_PROFILES: keyed by boat name for O(1) lookup."""
    try:
        rows = conn.execute(
            "SELECT boat, landing, photo_url, description, captains,"
            "       year_built, length_ft, passenger_capacity, source_url"
            " FROM boat_profiles"
        ).fetchall()
    except Exception:
        return {}
    result = {}
    for r in rows:
        captains = []
        if r["captains"]:
            try:
                captains = json.loads(r["captains"])
            except Exception:
                captains = [r["captains"]]
        result[r["boat"]] = {
            "landing":           r["landing"],
            "photoUrl":          _local_photo(r["photo_url"]),
            "description":       r["description"],
            "captains":          captains,
            "yearBuilt":         r["year_built"],
            "lengthFt":          r["length_ft"],
            "passengerCapacity": r["passenger_capacity"],
            "sourceUrl":         r["source_url"],
        }
    return result


def _admin_payload(conn: sqlite3.Connection) -> dict:
    """Build window.SD.ADMIN: data for the internal admin dashboard."""
    # Scrape log — last 10 runs per source
    log_rows = conn.execute(
        "SELECT started_at, landing, trips_seen, trips_kept, status, error"
        " FROM scrape_log ORDER BY started_at DESC LIMIT 200"
    ).fetchall()
    by_source: dict = {}
    for r in log_rows:
        src = r["landing"]
        if src not in by_source:
            by_source[src] = []
        if len(by_source[src]) < 10:
            by_source[src].append({
                "at": r["started_at"], "seen": r["trips_seen"],
                "kept": r["trips_kept"], "status": r["status"],
                "error": r["error"],
            })

    # SST — latest date + value per location
    sst_recent = conn.execute(
        "SELECT location, MAX(date) AS last_date, sst_fahrenheit, anomaly"
        " FROM ocean_temps GROUP BY location"
    ).fetchall()
    sst_log = [{"location": r["location"], "date": r["last_date"],
                 "sstF": r["sst_fahrenheit"], "anomaly": r["anomaly"]}
               for r in sst_recent]

    # DB stats
    ts = conn.execute(
        """SELECT COUNT(*) AS total,
                  SUM(CASE WHEN is_half_day=1 THEN 1 ELSE 0 END) AS half_day,
                  MIN(date) AS earliest, MAX(date) AS latest,
                  SUM(anglers) AS total_anglers,
                  SUM(trophy_count) AS total_tuna
           FROM trips"""
    ).fetchone()
    by_landing = [{"landing": r["landing"], "count": r["n"]} for r in conn.execute(
        "SELECT landing, COUNT(*) AS n FROM trips WHERE is_half_day=0"
        " GROUP BY landing ORDER BY n DESC"
    ).fetchall()]
    by_year = [{"year": r["yr"], "count": r["n"]} for r in conn.execute(
        "SELECT strftime('%Y',date) AS yr, COUNT(*) AS n"
        " FROM trips WHERE is_half_day=0 GROUP BY yr ORDER BY yr"
    ).fetchall()]
    unknowns = [{"species": r["species_name"], "total": r["n"], "lastSeen": r["last_seen"]}
                for r in conn.execute(
                    "SELECT species_name, SUM(count) AS n, MAX(date) AS last_seen"
                    " FROM unknown_species GROUP BY species_name ORDER BY n DESC LIMIT 50"
                ).fetchall()]
    new_species_week = conn.execute(
        "SELECT COUNT(DISTINCT species_name) FROM unknown_species"
        " WHERE date >= date('now','-7 days')"
        "   AND species_name NOT IN ("
        "     SELECT DISTINCT species_name FROM unknown_species"
        "     WHERE date < date('now','-7 days'))"
    ).fetchone()[0]

    # Backtest results — latest run + history for weight changelog
    backtest = None
    backtest_history: list = []
    try:
        rows = conn.execute(
            "SELECT * FROM backtest_results ORDER BY run_date DESC LIMIT 12"
        ).fetchall()
        for i, bt in enumerate(rows):
            entry = dict(bt)
            for field in ("by_month", "weights", "by_species"):
                if entry.get(field):
                    try:
                        entry[field] = json.loads(entry[field])
                    except Exception:
                        pass
            if i == 0:
                backtest = entry
            backtest_history.append(entry)
    except Exception:
        pass

    # Current weights (scalar keys only — skip calibrated break arrays)
    weights_path = Path(__file__).resolve().parents[1] / "backtest_weights.json"
    weights: dict = {}
    if weights_path.exists():
        try:
            raw = json.loads(weights_path.read_text())
            weights = {k: v for k, v in raw.items() if not k.endswith("_breaks")}
        except Exception:
            pass

    return {
        "scrapeLog":         by_source,
        "sstLog":            sst_log,
        "dbStats": {
            "totalTrips":        ts["total"],
            "halfDayTrips":      ts["half_day"],
            "earliestDate":      ts["earliest"],
            "latestDate":        ts["latest"],
            "totalAnglers":      ts["total_anglers"],
            "totalTuna":         ts["total_tuna"],
            "byLanding":         by_landing,
            "byYear":            by_year,
            "unknownSpecies":    unknowns,
            "newSpeciesThisWeek": new_species_week,
        },
        "backtestResults":      backtest,
        "backtestHistory":      backtest_history,
        "recentPredictions":    _recent_predictions(conn),
        "weights":              weights,
        "consensusCorrelation": _consensus_accuracy_correlation(conn),
        "reviews":              _reviews_admin_stats(conn),
        "forecastScores":       _forecast_scores_history(conn),
    }


def _forecast_scores_history(conn: sqlite3.Connection) -> list:
    """Last 30 days of ensemble model scores per segment for admin monitoring."""
    try:
        rows = conn.execute(
            """SELECT date, segment, model_a, model_b, model_c, ensemble, std_dev, confidence, n_days_b
               FROM forecast_scores
               ORDER BY date DESC, segment
               LIMIT 60"""
        ).fetchall()
        return [dict(r) for r in rows]
    except Exception:
        return []


def _scrape_status_payload(conn: sqlite3.Connection) -> dict:
    """Build per-landing freshness from the last 24h of scrape_log."""
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)

    rows = conn.execute("""
        SELECT
            landing,
            MAX(CASE WHEN status='ok' THEN started_at END) AS last_success,
            MAX(started_at)                                  AS last_attempt,
            MAX(CASE WHEN status='ok' THEN trips_kept END)   AS trips_today
        FROM scrape_log
        WHERE started_at >= datetime('now', '-24 hours')
        GROUP BY landing
    """).fetchall()

    landings: dict = {}
    last_full: str | None = None

    for row in rows:
        ls = row["last_success"]
        status = "failed"
        if ls:
            try:
                dt = datetime.fromisoformat(ls)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                age_min = (now - dt).total_seconds() / 60
                status = "fresh" if age_min < 90 else "stale" if age_min < 240 else "failed"
            except Exception:
                pass
        landings[row["landing"]] = {
            "lastSuccess": ls,
            "lastAttempt": row["last_attempt"],
            "status": status,
            "tripsToday": row["trips_today"] or 0,
        }
        if ls and (last_full is None or ls > last_full):
            last_full = ls

    return {"lastFullScrape": last_full, "landings": landings}


# ── Slim mobile-app export: web/api/v1/app.json ────────────────────────────
# Same keys and row shapes as window.SD, cut to what the Expo app reads.
# Spec: tuna-tracker docs/ux/APP_DATA_ENDPOINT.md. Bump APP_SCHEMA_VERSION on
# any breaking change to the shape.
APP_SCHEMA_VERSION = 1
APP_JSON_REL = Path("api") / "v1" / "app.json"
APP_JSON_GZ_BUDGET = 250 * 1024
_TOP_SPECIES = frozenset({
    "Bluefin", "Yellowfin", "Yellowtail", "Dorado", "Skipjack", "Bigeye", "Albacore",
    "Rockfish", "Sheephead", "Calico Bass", "Sand Bass", "Halibut", "Lingcod",
    "Whitefish", "Bonito", "Barracuda", "White Sea Bass",
})


def _app_trip(t: dict, recent_cutoff: str, scraped_at: dict) -> dict:
    """Copy of a TRIPS row for app.json: fullCatch keeps only species with no
    top-level column, and every trip in the last 7 days carries reportedAt
    (landing-reported time, else when we first scraped it)."""
    t = dict(t)
    fc = t.get("fullCatch")
    if fc is not None:
        extra = {k: v for k, v in fc.items() if k not in _TOP_SPECIES}
        if extra:
            t["fullCatch"] = extra
        else:
            del t["fullCatch"]
    if t["date"] >= recent_cutoff and not t.get("reportedAt"):
        t["reportedAt"] = scraped_at.get(t["id"])
    return t


def _monthly_rollup(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """SELECT CAST(substr(date,1,4) AS INTEGER) y, CAST(substr(date,6,2) AS INTEGER) m,
                  COUNT(*), SUM(COALESCE(anglers,0) * COALESCE(trip_length_days,0)),
                  SUM(COALESCE(trophy_count,0)), SUM(COALESCE(bluefin,0)), SUM(COALESCE(yellowfin,0))
             FROM trips
            WHERE is_half_day = 0 AND COALESCE(is_preliminary,0) = 0
              AND COALESCE(region,'san_diego') = 'san_diego' AND date >= '2015-01-01'
            GROUP BY y, m ORDER BY y, m"""
    ).fetchall()
    return [
        {"year": y, "month": m, "trips": n, "anglerDays": _round(ad, 1),
         "trophy": tr, "bluefin": bf, "yellowfin": yf}
        for y, m, n, ad, tr, bf, yf in rows
    ]


def build_app_payload(conn: sqlite3.Connection, full: dict, today: date | None = None,
                      now: datetime | None = None) -> dict:
    """Derive the app.json payload from the full window.SD payload."""
    today = today or pacific_today()
    now = now or datetime.now(timezone.utc)
    recent_cutoff = (today - timedelta(days=7)).isoformat()
    scraped_at = {
        r[0]: r[1] for r in conn.execute(
            "SELECT id, scraped_at FROM trips WHERE date >= ?", (recent_cutoff,))
    }
    sd = lambda t: (t.get("region") or "san_diego") == "san_diego"
    yr = today.year
    trips = [_app_trip(t, recent_cutoff, scraped_at)
             for t in full["TRIPS"] if sd(t) and t["year"] >= yr - 1]
    half = [_app_trip(t, recent_cutoff, scraped_at)
            for t in full["HALF_DAY_TRIPS"] if sd(t) and t["year"] == yr]
    sd_landings = {m["name"] for m in LANDINGS_META if m.get("region") == "san_diego"}
    today_s = today.isoformat()
    schedule = [s for s in full["SCHEDULE"]
                if (s.get("departureAt") or "")[:10] >= today_s
                and s["landing"] in sd_landings]
    return {
        "schemaVersion": APP_SCHEMA_VERSION,
        "generatedAt": now.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "META": {**{k: v for k, v in full["META"].items() if k not in ("REGION_FILES", "BASE_REGION")},
                 "tripCount": len(trips), "scheduleCount": len(schedule)},
        "LANDINGS_META": full["LANDINGS_META"],
        "TODAY": full["TODAY"],
        "SCHEDULE": schedule,
        "TRIPS": trips,
        "HALF_DAY_TRIPS": half,
        # Additive (no schemaVersion bump): San Diego marine conditions as-is.
        "MARINE": full.get("MARINE") or {},
        "MONTHLY": _monthly_rollup(conn),
        # San Diego only, like TRIPS and SCHEDULE (the app only links SD boats).
        "BOAT_PROFILES": {k: v for k, v in full["BOAT_PROFILES"].items()
                          if v.get("landing") in sd_landings},
    }


def write_app_json(conn: sqlite3.Connection, full: dict, web_dir: Path) -> Path:
    import gzip
    import logging as _logging
    path = web_dir / APP_JSON_REL
    path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(build_app_payload(conn, full), separators=(",", ":"), default=str)
    path.write_text(body, encoding="utf-8")
    gz = len(gzip.compress(body.encode("utf-8"), 9))
    log = _logging.getLogger(__name__)
    log.info("app.json: %.0f KB raw, %.0f KB gzipped", len(body) / 1024, gz / 1024)
    if gz > APP_JSON_GZ_BUDGET:
        log.warning("app.json is %.0f KB gzipped, over the %d KB budget",
                    gz / 1024, APP_JSON_GZ_BUDGET // 1024)
    return path


def write_admin_json(conn: sqlite3.Connection, meta: dict, path: Path) -> Path:
    """Write the owner admin payload (scrape health, backtests, review queue).

    Kept out of web/ and out of git: the repo is public. The daily scrape
    workflow POSTs this file to /a/admin on the analytics Worker.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    body = {"ADMIN": _admin_payload(conn), "META": meta}
    path.write_text(json.dumps(body, separators=(",", ":"), default=str), encoding="utf-8")
    return path


# ── Compact (columnar) trip arrays ───────────────────────────────────────────
# TRIPS is ~37k rows of the same ~22 keys. Written as row objects it is 15 MB
# of JS (1.3 MB brotli from Cloudflare) that a phone must download and parse
# before any page renders. Written as columns it is under 3 MB raw and about a
# third of the wire size. Lossless: every row comes back with the same keys and
# values. The decoder (_COLS_DECODER_JS) runs at the end of data.js, and
# web/region-data.js runs it on region files, so window.SD.TRIPS is the same
# array of row objects every page already reads.
#
# Format v1: {"$c":1, "n":rows, "k":[keys in first-seen order], "v":{key: col}}
#   col = [v0, v1, ...]          dense column
#       | {"d":[dict], "i":[..]} dense strings as indexes into a dictionary
#       | {"z":[..]}             dense ints as deltas (ids, sorted by date)
#       | {"s":[[row, v], ..]}   sparse: only rows that carry the key
COLUMNAR_KEYS = ("TRIPS", "HALF_DAY_TRIPS")


def encode_columnar(rows: list[dict]) -> dict:
    n = len(rows)
    keys: list[str] = []
    seen: set[str] = set()
    for r in rows:
        for k in r:
            if k not in seen:
                seen.add(k)
                keys.append(k)
    cols: dict[str, object] = {}
    for k in keys:
        if all(k in r for r in rows):
            vals = [r[k] for r in rows]
            if all(isinstance(x, str) for x in vals):
                uniq = list(dict.fromkeys(vals))
                if len(uniq) * 4 < n:
                    ix = {u: i for i, u in enumerate(uniq)}
                    cols[k] = {"d": uniq, "i": [ix[x] for x in vals]}
                    continue
            if k == "id" and all(type(x) is int for x in vals):
                cols[k] = {"z": [vals[0]] + [vals[i] - vals[i - 1] for i in range(1, n)]}
                continue
            cols[k] = vals
        else:
            cols[k] = {"s": [[i, r[k]] for i, r in enumerate(rows) if k in r]}
    return {"$c": 1, "n": n, "k": keys, "v": cols}


def decode_columnar(c):
    """Python twin of the JS decoder (tests and scripts that read data.js)."""
    if not isinstance(c, dict) or c.get("$c") != 1:
        return c
    n, keys, cols = c["n"], c["k"], c["v"]
    out: list[dict] = [{} for _ in range(n)]
    for k in keys:
        col = cols[k]
        if isinstance(col, list):
            for i in range(n):
                out[i][k] = col[i]
        elif "d" in col:
            d = col["d"]
            for i, x in enumerate(col["i"]):
                out[i][k] = d[x]
        elif "z" in col:
            acc = 0
            for i, x in enumerate(col["z"]):
                acc += x
                out[i][k] = acc
        else:
            for i, v in col["s"]:
                out[i][k] = v
    return out


def _compact(payload: dict) -> dict:
    """Copy of payload with the big trip arrays written as columns."""
    out = dict(payload)
    for k in COLUMNAR_KEYS:
        if isinstance(out.get(k), list) and out[k]:
            out[k] = encode_columnar(out[k])
    return out


# Appended to data.js: defines window.__ttRows (once) and decodes window.SD in
# place. A row's sparse keys come back after its dense keys.
# Rows are built by a generated loop with one object literal for the dense
# keys: V8 then gives every row the same compact shape. Measured in Node on
# the 37k San Diego trips: 13 ms and 13 MB, against 86 ms / 13 MB for the old
# row-object data.js and 107 ms / 67 MB for a plain key-by-key loop (kept
# below as the fallback if a Content-Security-Policy ever blocks Function).
_COLS_DECODER_JS = (
    "window.__ttRows=window.__ttRows||function(c){"
    "if(!c||c.$c!==1)return c;var n=c.n,k=c.k,v=c.v,K=k.length,i,j,out=new Array(n),"
    "a=[],f=[],h=[],sp=[];"
    "for(j=0;j<K;j++){var x=v[k[j]],q=JSON.stringify(k[j]);"
    "if(Array.isArray(x)){a.push(x);f.push(q+':c'+(a.length-1)+'[i]');}"
    "else if(x.d){a.push(x.d,x.i);f.push(q+':c'+(a.length-2)+'[c'+(a.length-1)+'[i]]');}"
    "else if(x.z){var z=new Array(n),p=0;for(i=0;i<n;i++){p+=x.z[i];z[i]=p;}a.push(z);f.push(q+':c'+(a.length-1)+'[i]');}"
    "else{sp.push([k[j],x.s]);continue;}}"
    "for(j=0;j<a.length;j++)h.push('c'+j+'=a['+j+']');"
    "try{new Function('a','n','out','var '+h.join(',')+';for(var i=0;i<n;i++)out[i]={'+f.join(',')+'};')(a,n,out);}"
    "catch(e){var dk=k.filter(function(key){return !v[key].s;});"
    "for(i=0;i<n;i++){var r={};for(j=0;j<dk.length;j++){var y=v[dk[j]];"
    "r[dk[j]]=Array.isArray(y)?y[i]:y.d?y.d[y.i[i]]:null;}out[i]=r;}"
    "for(j=0;j<dk.length;j++){var w=v[dk[j]];if(w.z){var s=0;for(i=0;i<n;i++){s+=w.z[i];out[i][dk[j]]=s;}}}}"
    "for(j=0;j<sp.length;j++){var key=sp[j][0],e=sp[j][1];for(i=0;i<e.length;i++)out[e[i][0]][key]=e[i][1];}"
    "return out;};\n"
    "(function(S){if(!S)return;"
    + "".join(f"S.{k}=window.__ttRows(S.{k});" for k in COLUMNAR_KEYS)
    + "})(window.SD);\n"
)


# ── Trip history file ────────────────────────────────────────────────────────
# data.js carries San Diego trips from January 1 of last year on: everything
# Home, Today, Charts, Surf and the trip picker read (30-120 day windows and
# the current season). Older trips go to web/data-history.js, which
# web/region-data.js starts loading right after data.js. Views that need every
# year (Boats, boat/landing pages, Analytics, ...) wait for it; app.jsx lists
# the ones that don't. index.html starts the download in parallel with data.js
# on pages that need it. It's revalidated by ETag (a 304 on repeat visits);
# SD.META.HISTORY.v tells the loader when a cached copy is out of date. app.json and the generated pages still get
# every trip: only the data.js text is split.
HISTORY_FILE = "data-history.js"


def history_cutoff(today: date | None = None) -> str:
    """First date kept in data.js: January 1 of last year (Pacific)."""
    t = today or pacific_today()
    return f"{t.year - 1}-01-01"


def history_js(rows: list[dict], cutoff: str, half_day: list[dict] | None = None) -> tuple[str, dict]:
    """(file text, SD.META.HISTORY entry) for the trips before cutoff.

    half_day: every San Diego half-day trip. They only feed the Analytics Half Day
    tab (a history-gated view), so they ride in this deferred file instead of
    data.js, which every page must download and parse before it can paint.
    """
    import hashlib
    body = json.dumps(encode_columnar(rows) if rows else [], separators=(",", ":"), default=str)
    hd_body = json.dumps(encode_columnar(half_day) if half_day else [], separators=(",", ":"), default=str)
    v = hashlib.sha1((cutoff + body + hd_body).encode("utf-8")).hexdigest()[:12]
    meta = {"file": HISTORY_FILE, "v": v, "before": cutoff, "tripCount": len(rows),
            "halfDayCount": len(half_day or [])}
    text = ("// Auto-generated by src/export.py — do not edit. Loaded by web/region-data.js.\n"
            "window.SD_HISTORY = {\"v\":" + json.dumps(v) + ",\"before\":" + json.dumps(cutoff)
            + ",\"TRIPS\":" + body + ",\"HALF_DAY_TRIPS\":" + hd_body + "};\n")
    return text, meta


def data_js_texts(payload: dict, today: date | None = None) -> tuple[str, str]:
    """(data.js text, data-history.js text) for the full window.SD payload.

    data.js gets TRIPS from history_cutoff() on and SD.META.HISTORY; every
    other key is written as-is, except HALF_DAY_TRIPS, which all go to
    data-history.js. META.tripCount stays the full count.
    """
    cutoff = history_cutoff(today)
    trips = payload.get("TRIPS") or []
    half_day = payload.get("HALF_DAY_TRIPS") or []
    hist_text, hist_meta = history_js([t for t in trips if (t.get("date") or "") < cutoff], cutoff, half_day)
    core = dict(payload)
    core["TRIPS"] = [t for t in trips if (t.get("date") or "") >= cutoff]
    core["HALF_DAY_TRIPS"] = []  # in data-history.js (see history_js)
    core["META"] = dict(payload.get("META") or {}, HISTORY=hist_meta)
    js = "// Auto-generated by src/export.py — do not edit.\n"
    js += "window.SD = " + json.dumps(_compact(core), separators=(",", ":"), default=str) + ";\n"
    js += _COLS_DECODER_JS
    return js, hist_text


# ── Per-region data files ────────────────────────────────────────────────────
# data.js carries the base region (San Diego) only. Every other region's rows
# (TRIPS, HALF_DAY_TRIPS, BOATS, SCHEDULE, TODAY) go to web/data-region-<id>.js,
# which web/region-data.js loads the first time a visitor selects that region.
# Adding a region (e.g. SF Bay) needs no change here: any trips.region value
# other than BASE_REGION gets its own file.
BASE_REGION = "san_diego"
REGION_FILE = "data-region-{region}.js"
MAX_FILE_MIB = 24.0      # Cloudflare Pages hard limit is 25 MiB per file
WARN_FILE_MIB = 20.0


def _region_of(item: dict, landing_region: dict[str, str]) -> str:
    return item.get("region") or landing_region.get(item.get("landing")) or BASE_REGION


def _split_regions(items: list[dict], landing_region: dict[str, str]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for it in items:
        out.setdefault(_region_of(it, landing_region), []).append(it)
    return out


def _check_file_size(path: Path) -> float:
    """Raise past MAX_FILE_MIB, warn past WARN_FILE_MIB. Returns MiB."""
    import logging
    log = logging.getLogger(__name__)
    mib = path.stat().st_size / (1024 * 1024)
    log.info("%s size: %.2f MiB", path.name, mib)
    if mib > MAX_FILE_MIB:
        raise RuntimeError(
            f"{path.name} is {mib:.1f} MiB — exceeds {MAX_FILE_MIB:.0f} MiB safety threshold "
            f"(Cloudflare Pages limit: 25 MiB). Reduce exports before committing."
        )
    if mib > WARN_FILE_MIB:
        log.warning("%s is %.1f MiB — approaching 25 MiB Cloudflare Pages limit.", path.name, mib)
    return mib


def _region_js(region: str, payload: dict) -> str:
    return ("// Auto-generated by src/export.py — do not edit. Loaded by web/region-data.js.\n"
            "(window.SD_REGIONS = window.SD_REGIONS || {})[" + json.dumps(region) + "] = "
            + json.dumps(_compact(payload), separators=(",", ":"), default=str) + ";\n")


def split_by_region(all_rows: list[dict], trips: list[dict], half_day_trips: list[dict],
                    schedule: list[dict], landing_region: dict[str, str] | None = None,
                    extras: dict[str, dict] | None = None,
                    ) -> tuple[dict, dict[str, str], dict[str, dict]]:
    """Split the per-region arrays.

    Returns (base, region_js, region_files):
      base         — BASE_REGION's ALL_ROWS / TRIPS / HALF_DAY_TRIPS / SCHEDULE (for data.js)
      region_js    — {region: file text} for every other region
      region_files — {region: {file, v (content hash), tripCount}} for SD.META.REGION_FILES
    extras: {region: {KEY: value}} added to that region's file as-is (e.g. CONDITIONS).
    """
    import hashlib
    # Schedule rows carry no region: map them through their landing. Callers
    # pass the DB's landing -> region map; trips and LANDINGS_META fill gaps.
    landing_region = dict(landing_region or {})
    for m in LANDINGS_META:
        landing_region.setdefault(m["name"], m.get("region") or BASE_REGION)
    for t in all_rows + half_day_trips:
        landing_region.setdefault(t["landing"], t.get("region") or BASE_REGION)
    all_by = _split_regions(all_rows, landing_region)
    trips_by = _split_regions(trips, landing_region)
    hd_by = _split_regions(half_day_trips, landing_region)
    sched_by = _split_regions(schedule, landing_region)
    others = sorted((set(all_by) | set(hd_by) | set(sched_by)) - {BASE_REGION})
    region_js: dict[str, str] = {}
    region_files: dict[str, dict] = {}
    for reg in others:
        reg_trips = trips_by.get(reg, [])
        text = _region_js(reg, {
            "TRIPS": reg_trips,
            "HALF_DAY_TRIPS": hd_by.get(reg, []),
            "BOATS": _boats_from_trips(reg_trips),
            "SCHEDULE": sched_by.get(reg, []),
            "TODAY": _today_summary(all_by.get(reg, [])),
            "META": {"tripCount": len(reg_trips)},
            **((extras or {}).get(reg) or {}),
        })
        region_js[reg] = text
        region_files[reg] = {"file": REGION_FILE.format(region=reg),
                             "v": hashlib.sha1(text.encode("utf-8")).hexdigest()[:12],
                             "tripCount": len(reg_trips)}
    base = {"ALL_ROWS": all_by.get(BASE_REGION, []), "TRIPS": trips_by.get(BASE_REGION, []),
            "HALF_DAY_TRIPS": hd_by.get(BASE_REGION, []), "SCHEDULE": sched_by.get(BASE_REGION, [])}
    return base, region_js, region_files


def export(conn: sqlite3.Connection, out_path: Path, weather_forecast: list | None = None) -> int:
    """Write data.js. Returns trip count written.

    weather_forecast: optional output of weather.fetch_marine_forecast() — passed
    through to build_forecast_payload() for wind/swell scoring in the 7-day strip.
    """
    rows = conn.execute(
        "SELECT * FROM trips WHERE is_half_day = 0 ORDER BY date, id"
    ).fetchall()
    # all_rows includes is_preliminary=1 (still-fishing) for the Today widget.
    # analytics TRIPS strip them — anglers unknown, TPA meaningless until confirmed.
    # Non-base regions (OC/LA, ...) keep fullCatch for their whole history:
    # their headline metric is all-species fish/angler/day (web/analytics.js
    # metricSpeciesFor), and it adds well under 1 MiB to the region file.
    # data.js (BASE_REGION) keeps the 30-day cutoff.
    all_rows = [_trip_to_js(r, include_full_catch=(r["region"] or BASE_REGION) != BASE_REGION)
                for r in rows]
    trips    = [t for t in all_rows if not t.get('isPreliminary')]
    boats    = _boats_from_trips(trips)

    # Half-day trips ship in a separate payload — the main TRIPS array is trophy
    # tuna-focused (is_half_day=0), but the Analytics "Half Day" subtab needs
    # its own dataset. Preliminary rows dropped for the same anglers-unknown
    # reason as the main trips array. include_full_catch=True so the AM/PM/
    # rare-catch analytics can drill into any landed species regardless of date.
    hd_rows = conn.execute(
        "SELECT * FROM trips WHERE is_half_day = 1 ORDER BY date, id"
    ).fetchall()
    half_day_trips = [
        _trip_to_js(r, include_full_catch=True)
        for r in hd_rows
    ]
    half_day_trips = [t for t in half_day_trips if not t.get('isPreliminary')]
    schedule_rows = conn.execute(
        "SELECT * FROM scheduled_trips ORDER BY departure_at, landing, boat"
    ).fetchall()
    schedule = [_scheduled_to_js(r) for r in schedule_rows]

    # Split every per-region array: data.js keeps BASE_REGION, the rest go to
    # data-region-<id>.js (see BASE_REGION above).
    db_landing_region = {r[0]: r[1] or BASE_REGION for r in conn.execute(
        "SELECT landing, MAX(region) FROM trips GROUP BY landing")}
    # Region-only payloads that must not bloat data.js. OC/LA conditions come
    # from _ocla_conditions_payload (data-gaps branch); skipped until it exists.
    region_extras: dict[str, dict] = {}
    _ocla_cond = globals().get("_ocla_conditions_payload")
    if _ocla_cond:
        try:
            region_extras["oc_la"] = {"CONDITIONS": _ocla_cond(conn)}
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning("OC/LA conditions payload failed: %s", e)
    # Marine forecast / alerts / tides / buoys per region (src/marine.py on the
    # claude/ais-conditions branch); data.js carries San Diego's as SD.MARINE.
    try:
        from . import marine as _marine
    except ImportError:
        _marine = None
    if _marine is not None and hasattr(_marine, "region_payload"):
        for reg in sorted(set(db_landing_region.values()) - {BASE_REGION}):
            try:
                region_extras.setdefault(reg, {})["MARINE"] = _marine.region_payload(conn, reg)
            except Exception as e:
                import logging
                logging.getLogger(__name__).warning("marine payload for %s failed: %s", reg, e)
    base, region_js, region_files = split_by_region(all_rows, trips, half_day_trips, schedule,
                                                    db_landing_region, region_extras)
    all_rows, trips = base["ALL_ROWS"], base["TRIPS"]
    half_day_trips, schedule = base["HALF_DAY_TRIPS"], base["SCHEDULE"]
    boats = _boats_from_trips(trips)

    last_scrape = conn.execute(
        "SELECT MAX(finished_at) AS t FROM scrape_log WHERE status='ok'"
    ).fetchone()

    # Build forecast payload — non-fatal if something goes wrong
    forecast_payload: dict | None = None
    try:
        forecast_payload = build_forecast_payload(conn, weather_forecast)
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning("Forecast payload failed: %s", e)

    payload = {
        "LANDINGS": list(LANDINGS),
        "LANDINGS_META": LANDINGS_META,
        "TRIP_LENGTHS": list(TRIP_LENGTHS),
        "SPECIES": list(SPECIES),
        "TROPHY_SPECIES": list(TROPHY_SPECIES),
        "MOON_PHASES": list(MOON_PHASES),
        "BOATS": boats,
        "TRIPS": trips,
        "HALF_DAY_TRIPS": half_day_trips,
        "TODAY": _today_summary(all_rows),
        "SCHEDULE": schedule,
        "SST": _sst_payload(conn),
        # San Diego only; OC/LA and SF Bay go in their region files via
        # src.marine.region_payload(conn, region).
        "MARINE": _marine_payload(conn, "san_diego"),
        "FORECAST": forecast_payload,
        "REVIEWS": _reviews_payload(conn),
        "BOAT_PROFILES": _boat_profiles_payload(conn),
        "SCRAPE_STATUS": _scrape_status_payload(conn),
        "SIXPACK_BOATS": list(SIXPACK_BOATS),
        "META": {
            "lastScrape": last_scrape["t"] if last_scrape and last_scrape["t"] else None,
            "tripCount": len(trips),
            "scheduleCount": len(schedule),
            "BASE_REGION": BASE_REGION,
            "REGION_FILES": region_files,
            **conditions_snapshot(),  # sstF / moonPhase / moonIllum / sources
        },
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    # Minified JSON — drops indentation and inter-token whitespace. Cuts the
    # on-disk size roughly in half versus indent=2, which matters because the
    # browser has to download + parse this file synchronously at page load.
    js, hist_js = data_js_texts(payload)
    out_path.write_text(js, encoding="utf-8")
    (out_path.parent / HISTORY_FILE).write_text(hist_js, encoding="utf-8")
    for reg, js_text in region_js.items():
        (out_path.parent / region_files[reg]["file"]).write_text(js_text, encoding="utf-8")

    # Owner admin data never goes into the public data.js. It's written to a
    # gitignored file and pushed to the owner Worker (behind Cloudflare Access)
    # by the scrape workflow. See docs/analytics/SETUP.md.
    try:
        write_admin_json(conn, payload["META"], out_path.parent.parent / "build" / "admin.json")
    except Exception as e:  # never block the public export on admin data
        import logging
        logging.getLogger(__name__).warning("admin.json export failed: %s", e)

    # Size guard — Cloudflare Pages hard limit is 25 MiB per file, for data.js
    # and every region file.
    import logging as _logging
    _log = _logging.getLogger(__name__)
    _check_file_size(out_path)
    _check_file_size(out_path.parent / HISTORY_FILE)
    for reg in region_files:
        _check_file_size(out_path.parent / region_files[reg]["file"])

    # Slim JSON for the mobile app — never fails the main export.
    try:
        write_app_json(conn, payload, out_path.parent)
    except Exception as e:
        _log.warning("app.json generation failed: %s", e)

    # Generate pre-rendered static HTML pages for boats, landings, and species,
    # then build sitemap.xml from the pages actually written.
    pages: list[dict] = []
    try:
        from .generate_pages import generate_all_pages
        pages = generate_all_pages(conn, out_path.parent, out_path.parent / "index.html")
    except Exception as e:
        _log.warning("Page generation failed: %s", e)

    try:
        from .spa_shells import write_shells
        write_shells(out_path.parent)
    except Exception as e:
        _log.warning("SPA shell generation failed: %s", e)

    try:
        latest = max((t.get("date") or "" for t in trips), default="") or date.today().isoformat()
        _write_sitemap(out_path, pages, latest[:10])
    except Exception as e:
        _log.warning("Sitemap generation failed: %s", e)

    return len(trips)


def _paddle_paths() -> list[str]:
    """Paddletracker (SPA, served by the /sd/paddle rewrites in web/_redirects): the section
    pages, every paddle spot and every race page. Never raises: a missing file drops its part."""
    import logging
    paths = ["/sd/paddle", "/sd/paddle/conditions", "/sd/paddle/races", "/sd/paddle/races/rankings", "/sd/paddle/races/power", "/sd/paddle/map"]   # paddler profiles stay out of the sitemap
    try:
        from .surf.paddle import PADDLE_SPOTS
        paths += [f"/sd/paddle/spot/{s[0]}" for s in PADDLE_SPOTS]
    except Exception as e:  # noqa: BLE001
        logging.getLogger(__name__).warning("sitemap: paddle spots skipped: %s", e)
    try:
        races = json.loads((Path(__file__).resolve().parents[1] / "web" / "api" / "v1" / "paddle_races.json")
                           .read_text(encoding="utf-8"))["races"]
        paths += [f"/sd/paddle/races/{r['id']}" for r in races]
    except Exception as e:  # noqa: BLE001
        logging.getLogger(__name__).warning("sitemap: paddle races skipped: %s", e)
    return paths


def _write_sitemap(data_js_path: Path, pages: list[dict], latest: str) -> None:
    """Write sitemap.xml to the same directory as data.js.

    pages: generate_pages.generate_all_pages() output. Only indexable pages go
    in, at their canonical (trailing-slash) URLs, with lastmod = the date of
    the newest trip behind the page. Google ignores <changefreq>/<priority>,
    and ignores <lastmod> when it's always "today", so neither is faked.
    """
    from xml.sax.saxutils import escape
    from .generate_pages import SITE_URL
    # SPA routes, served as index.html by the 200 rewrites in web/_redirects.
    # /sd/forecast removed 2026-09-06 (soft-retire); web/_redirects 301s it to /sd/charts.
    # /sd/today and /sd/boats are prerendered (web/sd/today.html, boats.html) and
    # come in through `pages` with their own lastmod; listed here as a fallback.
    generated = {p["url"] for p in pages}
    entries = [(path, latest) for path in (
        "/", "/sd/today", "/sd/boats", "/sd/analytics/overview", "/sd/tripplanner",
        # SF Bay Area (web/sfbay.jsx), public since 2026-11-26 (SFBAY_PUBLIC).
        "/sfbay/today", "/sfbay/boats", "/sfbay/landings",
    ) if path not in generated]
    entries += [(p["url"], p["lastmod"] or latest) for p in pages if p.get("index")]
    entries += [(path, latest) for path in _paddle_paths() if path not in generated]

    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for path, lastmod in entries:
        lines += [
            "  <url>",
            f"    <loc>{escape(SITE_URL + path)}</loc>",
            f"    <lastmod>{lastmod[:10]}</lastmod>",
            "  </url>",
        ]
    lines.append("</urlset>")
    (data_js_path.parent / "sitemap.xml").write_text("\n".join(lines) + "\n", encoding="utf-8")
