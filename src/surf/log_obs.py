"""Log an observed surf height — the ground truth the forecast is scored against.

Breaking-face height observed by a person (or read off a cam / an NWS report) is
the gold standard for surf accuracy — it's what Surfline trains on, and what
src/surf/daily.py scores the forecast against. The more observations we log, the
more we can validate model tweaks (e.g. the tide-stage breaking experiment) on
held-out days before switching them on.

This appends one row to data/surf_obs/observations.csv in the obscheck format
(date,time,location,surf_lo_ft,surf_hi_ft,surf_form,source). daily.py picks it
up automatically on its next run; commit the CSV so CI sees it.

Examples:
    python -m src.surf.log_obs --spot blacks --lo 4 --hi 6
    python -m src.surf.log_obs --spot "ocean beach" --lo 8 --hi 10 --when "2026-12-21 08:00" --form good
    python -m src.surf.log_obs --list
"""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone, timedelta
from pathlib import Path

from .obscheck import break_for, FORMS, BY_ID

ROOT = Path(__file__).resolve().parents[2]
OBS = ROOT / "data" / "surf_obs" / "observations.csv"
HEADER = ["date", "time", "location", "surf_lo_ft", "surf_hi_ft", "surf_form", "source"]
PT = timezone(timedelta(hours=-8))   # Pacific standard; a logged clock time is local, offset is cosmetic


def parse_when(s: str | None) -> tuple[str, str]:
    """-> (YYYY-MM-DD, HH:MM). None/'' -> now (Pacific). Date-only -> empty time."""
    if not s or not s.strip():
        now = datetime.now(PT)
        return now.strftime("%Y-%m-%d"), now.strftime("%H:%M")
    s = s.strip()
    for fmt, has_time in (("%Y-%m-%d %H:%M", True), ("%Y-%m-%dT%H:%M", True),
                          ("%Y-%m-%d %I:%M %p", True), ("%Y-%m-%d", False)):
        try:
            dt = datetime.strptime(s, fmt)
            return dt.strftime("%Y-%m-%d"), (dt.strftime("%H:%M") if has_time else "")
        except ValueError:
            continue
    raise SystemExit(f"Could not read --when '{s}'. Use 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM'.")


def recent(n: int = 12) -> list[dict]:
    if not OBS.exists():
        return []
    with OBS.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    return rows[-n:]


def add(spot: str, lo: float, hi: float | None, when: str | None,
        form: str | None, source: str, dry: bool = False) -> dict:
    brk = break_for(spot)
    if not brk:
        ids = ", ".join(sorted(BY_ID))
        raise SystemExit(f"Unknown spot '{spot}'. Use a break id or beach name.\nKnown breaks: {ids}")
    hi = hi if hi is not None else lo
    if not (0 < lo <= hi <= 60):
        raise SystemExit(f"Heights look off (lo={lo}, hi={hi} ft). Expected 0 < lo <= hi <= 60.")
    if form:
        form = form.strip().lower()
        if form not in FORMS:
            raise SystemExit(f"--form must be one of: {', '.join(FORMS)} (or omit).")
    date, time = parse_when(when)
    row = {"date": date, "time": time, "location": brk,
           "surf_lo_ft": _fmt(lo), "surf_hi_ft": _fmt(hi),
           "surf_form": form or "", "source": source}
    if dry:
        return row
    new = not OBS.exists()
    OBS.parent.mkdir(parents=True, exist_ok=True)
    with OBS.open("a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=HEADER)
        if new:
            w.writeheader()
        w.writerow(row)
    return row


def _fmt(x: float) -> str:
    return str(int(x)) if float(x).is_integer() else str(x)


def main() -> int:
    ap = argparse.ArgumentParser(description="Log an observed surf height for forecast validation.")
    ap.add_argument("--spot", help="break id (e.g. blacks) or beach name (e.g. 'ocean beach')")
    ap.add_argument("--lo", type=float, help="observed surf height, low end (ft, face)")
    ap.add_argument("--hi", type=float, default=None, help="observed surf height, high end (ft); defaults to --lo")
    ap.add_argument("--when", default=None, help="'YYYY-MM-DD HH:MM' or 'YYYY-MM-DD'; defaults to now (Pacific)")
    ap.add_argument("--form", default=None, help="observed quality: poor | fair | good (optional)")
    ap.add_argument("--source", default="owner", help="who/what observed it (default: owner)")
    ap.add_argument("--list", action="store_true", help="show the most recent logged observations")
    ap.add_argument("--dry-run", action="store_true", help="print the row without writing")
    a = ap.parse_args()

    if a.list:
        rows = recent()
        if not rows:
            print("No observations logged yet.")
            return 0
        print(f"Last {len(rows)} observations ({OBS}):")
        for r in rows:
            print(f"  {r['date']} {r.get('time',''):5} {r['location']:16} "
                  f"{r['surf_lo_ft']}-{r['surf_hi_ft']} ft "
                  f"{r.get('surf_form') or ''} [{r.get('source','')}]")
        return 0

    if not a.spot or a.lo is None:
        ap.error("--spot and --lo are required (or use --list).")
    row = add(a.spot, a.lo, a.hi, a.when, a.form, a.source, dry=a.dry_run)
    verb = "Would log" if a.dry_run else "Logged"
    print(f"{verb}: {row['date']} {row['time']} · {row['location']} · "
          f"{row['surf_lo_ft']}-{row['surf_hi_ft']} ft"
          f"{' · ' + row['surf_form'] if row['surf_form'] else ''}")
    if not a.dry_run:
        print("Next: `python -m src.surf.daily --steps observed` to re-score, then commit "
              "data/surf_obs/observations.csv.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
