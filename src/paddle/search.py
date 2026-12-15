"""Site search index for Paddletracker: web/api/v1/paddle_search.json.

Small on purpose (the header search loads it on first use instead of the 2.7 MB
paddle_people.json): paddlers, race series and paddle spots, names only plus what a
result row shows. Rewritten whenever the public results are (results.build).

    python -m src.paddle.search
"""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

from . import course as CO

OUT = CO.ROOT / "web" / "api" / "v1" / "paddle_search.json"
PEOPLE = CO.ROOT / "web" / "api" / "v1" / "paddle_people.json"
SPOTS = CO.ROOT / "web" / "api" / "v1" / "paddle_spots.json"


def build(pub: dict | None = None, races: dict | None = None, out: Path = OUT, today: str | None = None) -> dict:
    pub = pub if pub is not None else json.loads(PEOPLE.read_text(encoding="utf-8"))
    races = races if races is not None else json.loads(CO.RACES.read_text(encoding="utf-8"))
    today = today or date.today().isoformat()
    by_id = {r["id"]: r for r in races.get("races", [])}

    # paddlers: [id, name, results, last year raced]
    n, last = Counter(), {}
    for x in pub.get("results", []):
        n[x["paddler"]] += 1
        y = (by_id.get(x["race"]) or {}).get("year") or 0
        last[x["paddler"]] = max(last.get(x["paddler"], 0), y)
    paddlers = sorted(([p["id"], p["name"], n[p["id"]], last.get(p["id"], 0)] for p in pub.get("paddlers", []) if n[p["id"]]),
                      key=lambda r: (-r[2], r[1].lower()))

    # race series: the next edition if one is coming, else the latest
    series = defaultdict(list)
    for r in races.get("races", []):
        series[r.get("series") or r["id"]].append(r)
    out_races = []
    for sid, rs in series.items():
        when = lambda r: r.get("date") or r.get("dateEst") or f"{r.get('year') or 0}-12-31"
        nxt = sorted((r for r in rs if when(r) >= today), key=when)
        pick = nxt[0] if nxt else max(rs, key=when)
        loc = (pick.get("location") or {}).get("name") or ""
        years = sorted({r.get("year") for r in rs if r.get("year")})
        out_races.append([pick["id"], pick["name"], loc, len(years), years[0] if years else None])
    out_races.sort(key=lambda r: r[1].lower())

    spots = []
    if SPOTS.exists():
        sd = json.loads(SPOTS.read_text(encoding="utf-8"))
        spots = [[s["id"], s["name"], s.get("kind") or ""] for s in sd.get("spots", [])]

    doc = {"about": "Paddletracker search index (src/paddle/search.py). paddlers: [id, name, results, last year]; "
                    "races: [race id, name, place, seasons, first year]; spots: [id, name, kind].",
           "paddlers": paddlers, "races": out_races, "spots": spots}
    out.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return doc


if __name__ == "__main__":
    d = build()
    print(f"paddle_search.json: {len(d['paddlers'])} paddlers, {len(d['races'])} series, {len(d['spots'])} spots")
