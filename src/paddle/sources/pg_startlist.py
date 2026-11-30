"""Who's registered: prone entries on PaddleGuru's public start lists -> data/paddle/startlists.json.

For upcoming races whose PaddleGuru start list is public (`private-startlist?` false), count the
prone entries per course and keep only the ids of registrants who already have a paddler profile
here (matched by name slug). Registrant names are never stored. src/paddle/perf.py uses this as the
likely field for "Predict my race"; without a start list it falls back to recent finishers.

Polite like the other PaddleGuru readers (4 s apart, cached, stops on a block). Owner's decision
2026-11-28: PaddleGuru may be read for personal use.

    python -m src.paddle.sources.pg_startlist
"""
from __future__ import annotations

import json
import re
import sys
from datetime import date

from .. import course as CO
from .. import results as RS
from . import paddleguru as PG
from . import polite_get

OUT = CO.ROOT / "data" / "paddle" / "startlists.json"
PEOPLE = CO.ROOT / "web" / "api" / "v1" / "paddle_people.json"


def is_prone(category: str | None) -> bool:
    return bool(category) and bool(re.match(r"(prone|paddleboard)", category, re.I))


def course_to_distance(course: str, distances: list[dict]) -> str | None:
    """'Long Course' → the distance labelled long, etc.; a single-distance race takes it all."""
    mapped = [d for d in distances if d.get("courseId") or d.get("miles")]
    if len(mapped) == 1:
        return mapped[0]["id"]
    c = course.lower()
    for d in mapped:
        if d["id"] in c or (d.get("label") or "").lower().split(" ")[0] in c:
            return d["id"]
    return None


def read(race: dict, known: set[str]) -> dict[str, dict]:
    url = race["paddleguru"].rstrip("/") + "/startlist"
    ps = PG.state(polite_get(url, max_age_s=86400)).get("page-state") or {}
    if ps.get("private-startlist?") or not ps.get("startlist"):
        return {}
    out = {}
    for course, v in ps["startlist"].items():
        did = course_to_distance(course, race.get("distances", []))
        if not did:
            continue
        ids, others = set(), 0
        for e in v.get("entries") or []:
            if not is_prone(((e.get("division") or {}).get("category") or {}).get("name")):
                continue
            for a in e.get("athletes") or []:
                pid = RS.slug(a.get("full-name") or "")
                if pid in known:
                    ids.add(pid)
                else:
                    others += 1
        if ids or others:
            out[race["id"] + "|" + did] = {"known": sorted(ids), "others": others,
                                           "checked": date.today().isoformat(), "source": url}
    return out


def main(argv: list[str] | None = None) -> int:
    races = json.loads(CO.RACES.read_text(encoding="utf-8"))["races"]
    known = {p["id"] for p in json.loads(PEOPLE.read_text(encoding="utf-8"))["paddlers"]}
    today = date.today().isoformat()
    out = {"_about": __doc__.splitlines()[0]}
    for r in races:
        if r.get("paddleguru") and r.get("date") and r["date"] >= today:
            got = read(r, known)
            out.update(got)
            print(r["id"], {k: (len(v["known"]), v["others"]) for k, v in got.items()})
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
