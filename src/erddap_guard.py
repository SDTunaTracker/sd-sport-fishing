"""Once-a-day throttle for NOAA ERDDAP requests from the scheduled scrape.

Why: from about 2026-11-25, NOAA CoastWatch West Coast ERDDAP
(coastwatch.pfeg.noaa.gov) answered our GitHub Actions scrape with HTTP 403
"Your IP address is on this ERDDAP's request blacklist", while the same URLs
worked from the owner's PC. We were the likely cause: about 15 small per-point
MUR requests per run, 24 runs a day, plus upwelling and chlorophyll every
hour, and while SST was stale every hourly run switched to full mode and
asked again.

Every scheduled ERDDAP source now goes through `due()` / `record()`:
  * at most one attempt per source per ~day (WAIT_OK_H) after data arrived
    or after a 403 (WAIT_BLOCKED_H); a shorter wait (WAIT_RETRY_H) after a
    transient error or "nothing new yet";
  * state lives in tracker.db (table erddap_state), which the workflow
    commits every run, so the throttle survives fresh GitHub runners.

Manual backfills (python -m src.main --backfill-*, src.ocla_conditions --start,
scripts/recover_gaps.py) are not throttled; run those from the owner's PC.

Asking NOAA to lift the block (for the owner; nobody has contacted them):
  The contact for this ERDDAP installation is erd.data@noaa.gov (NOAA
  SWFSC Environmental Research Division), per
  https://coastwatch.pfeg.noaa.gov/erddap/legal.html#contact (read
  2026-11-30). Include the ERDDAP URL the note is about. A
  short, polite note works best: who we are (thetunatracker.com, a free,
  non-commercial personal site), what we fetch (jplMURSST41 once a day as one
  small regional subset, erdUI456hr and nesdisVHNnoaa20chlaDaily once a day),
  that the earlier per-point hourly volume was our mistake and is fixed, and
  ask whether GitHub Actions IP ranges can be removed from the blacklist.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

WAIT_OK_H = 20        # data arrived: next attempt tomorrow
WAIT_BLOCKED_H = 20   # 403 blacklist: don't keep knocking
WAIT_RETRY_H = 6      # timeout / 5xx / nothing new published yet

DDL = """CREATE TABLE IF NOT EXISTS erddap_state (
    source      TEXT PRIMARY KEY,
    next_try    TEXT,
    last_try    TEXT,
    last_status TEXT,
    last_ok     TEXT
)"""


def _now(now: datetime | None) -> datetime:
    return now or datetime.now(timezone.utc)


def state(conn: sqlite3.Connection, source: str) -> dict | None:
    conn.execute(DDL)
    r = conn.execute("SELECT source, next_try, last_try, last_status, last_ok FROM erddap_state"
                     " WHERE source=?", (source,)).fetchone()
    return None if r is None else dict(zip(("source", "next_try", "last_try", "last_status", "last_ok"), r))


def due(conn: sqlite3.Connection, source: str, now: datetime | None = None) -> bool:
    """True when the scheduled scrape may ask ERDDAP for `source` now."""
    s = state(conn, source)
    if not s or not s["next_try"]:
        return True
    try:
        nxt = datetime.fromisoformat(s["next_try"])
    except ValueError:
        return True
    return _now(now) >= nxt


def record(conn: sqlite3.Connection, source: str, status: int | str | None, got_data: bool,
           now: datetime | None = None) -> str:
    """Store the outcome of one attempt and schedule the next. Returns the status label."""
    t = _now(now)
    blocked = str(status) == "403"
    label = "ok" if got_data else "blocked-403" if blocked else f"no-data-{status}" if status else "error"
    wait = WAIT_OK_H if got_data else WAIT_BLOCKED_H if blocked else WAIT_RETRY_H
    conn.execute(DDL)
    prev = state(conn, source) or {}
    conn.execute(
        "INSERT OR REPLACE INTO erddap_state (source, next_try, last_try, last_status, last_ok)"
        " VALUES (?,?,?,?,?)",
        (source, (t + timedelta(hours=wait)).isoformat(timespec="minutes"),
         t.isoformat(timespec="minutes"), label,
         t.isoformat(timespec="minutes") if got_data else prev.get("last_ok")))
    return label
