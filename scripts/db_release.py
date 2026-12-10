"""Keep tracker.db out of git: CI stores it as a gzipped GitHub release asset.

Why: GitHub rejects any file over 100 MB. tracker.db reached 100.88 MB on
2026-12-04 and every scrape run after that failed to push, so the site froze
for six days. As a release asset (2 GB limit, ~15 MB gzipped) it has room for
years, and git history stops growing by ~100 MB a day.

The workflow (.github/workflows/daily-scrape.yml) calls:

    python scripts/db_release.py stats  tracker.db > before.json   # after download
    python scripts/db_release.py verify tracker.db before.json     # before upload
    python scripts/db_release.py pack   tracker.db tracker.db.gz   # consistent copy

`verify` is the guard that matters: it refuses to upload a database that fails
SQLite's integrity check, or that has lost rows in a core table. An empty or
damaged file therefore can never replace the good copy.

Locally (owner), to get the current database:

    gh release download db-latest -p tracker.db.gz -R SDTunaTracker/sd-sport-fishing
    gzip -d tracker.db.gz           # or: python -c "import gzip,shutil;..."
"""
from __future__ import annotations

import gzip
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

# Tables whose row count must never fall between download and upload. Scrape
# runs only add rows here; a drop means the file was replaced or truncated.
CORE_TABLES = ("trips", "norcal_trips")
# Allowed shrink for cleanup jobs that dedupe rows (fraction of the before count).
MAX_DROP = 0.02


def stats(db: Path) -> dict:
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        ok = con.execute("PRAGMA quick_check").fetchone()[0]
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        counts = {t: con.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
                  for t in CORE_TABLES if t in tables}
    finally:
        con.close()
    return {"integrity": ok, "counts": counts, "bytes": db.stat().st_size}


def verify(db: Path, before_path: Path) -> list[str]:
    before = json.loads(before_path.read_text())
    after = stats(db)
    problems = []
    if after["integrity"] != "ok":
        problems.append(f"integrity check failed: {after['integrity']}")
    for t, n0 in before["counts"].items():
        n1 = after["counts"].get(t)
        if n1 is None:
            problems.append(f"table {t} is missing")
        elif n1 < n0 * (1 - MAX_DROP):
            problems.append(f"table {t} shrank from {n0} to {n1} rows")
    print(json.dumps({"before": before, "after": after}))
    return problems


def pack(db: Path, out: Path) -> None:
    """Gzip a consistent copy (SQLite backup API folds in any WAL)."""
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / "tracker.db"
        src = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        dst = sqlite3.connect(copy)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        with open(copy, "rb") as f, gzip.open(out, "wb", compresslevel=6) as g:
            shutil.copyfileobj(f, g, length=1 << 20)


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[0] == "stats":
        print(json.dumps(stats(Path(argv[1]))))
        return 0
    if len(argv) >= 3 and argv[0] == "verify":
        problems = verify(Path(argv[1]), Path(argv[2]))
        for p in problems:
            print(f"::error::tracker.db not uploaded: {p}", file=sys.stderr)
        return 1 if problems else 0
    if len(argv) >= 3 and argv[0] == "pack":
        pack(Path(argv[1]), Path(argv[2]))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
