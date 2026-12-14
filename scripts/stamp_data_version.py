"""Stamp web/data.js's content hash into every page that loads it.

    python scripts/stamp_data_version.py          # rewrite pages, print the stamp

Pages load data.js as `data.js?v=<stamp>`. The hourly scrape rewrites data.js
but used to leave the stamp alone, so a browser holding the old URL kept
showing old counts: Cloudflare sends `max-age=14400` (4 h) for it, overriding
web/_headers. With the content hash in the URL, a phone fetches the new file
as soon as the data changes, and nothing is re-downloaded when it hasn't.

Only `data.js?v=` is touched (not region-data.js or data-history.js).
Run by .github/workflows/daily-scrape.yml before the commit. Idempotent.
"""
from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

WEB = Path(__file__).resolve().parents[1] / "web"
# "data.js?v=" not preceded by a name character: skips region-data.js?v=.
STAMP_RE = re.compile(r'(?<![\w.-])data\.js\?v=[^"\'\s>&]*')


def stamp(web: Path = WEB) -> tuple[str, int]:
    v = hashlib.md5((web / "data.js").read_bytes()).hexdigest()[:12]
    changed = 0
    pages = [web / "index.html", web / "404.html", *sorted((web / "sd").rglob("*.html")),
             *sorted((web / "shell").rglob("*.html"))]
    for page in pages:
        if not page.is_file():
            continue
        html = page.read_text(encoding="utf-8")
        new = STAMP_RE.sub(f"data.js?v={v}", html)
        if new != html:
            page.write_text(new, encoding="utf-8")
            changed += 1
    return v, changed


if __name__ == "__main__":
    v, n = stamp()
    print(f"data.js?v={v} stamped into {n} pages")
    sys.exit(0)
