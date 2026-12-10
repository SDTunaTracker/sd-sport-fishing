"""Delete archive rows that copy an earlier day's trips (see src/deep_backfill.py, "Echo pages").

    python scripts/purge_archive_echoes.py --dry-run          # whole history, report only
    python scripts/purge_archive_echoes.py --start 2026-11-01  # delete from a date on

Only rows from the fishreports date archives are touched, and only on pages where
at least half the rows repeat a trip from the 7 days before. Safe to re-run.
"""
from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src import db  # noqa: E402
from src.deep_backfill import purge_echo_rows  # noqa: E402
from src.main import DB_PATH  # noqa: E402


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--start", type=date.fromisoformat, default=None)
    p.add_argument("--end", type=date.fromisoformat, default=None)
    p.add_argument("--db", type=Path, default=DB_PATH)
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args()
    with db.connect(a.db) as conn:
        r = purge_echo_rows(conn, a.start, a.end, dry_run=a.dry_run)
    verb = "would delete" if a.dry_run else "deleted"
    print(f"Archive echo cleanup: {verb} {r['deleted']} copied trips on {r['pages']} pages")
    for ds, n in sorted(r["by_date"].items()):
        print(f"  {ds}  {n}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
