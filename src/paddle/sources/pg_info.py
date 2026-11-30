"""Race info from each race's PaddleGuru pages (main, /schedule, /registration, /info) and,
for the Catalina Classic, its own site -> `info` on races in web/api/v1/paddle_races.json.

Two parts:
  * read from the page state, per edition: race date, registration window, the organiser's
    map pin, contact links, title (exact values, no interpretation);
  * read by hand from the same pages' text, in data/paddle/race_info.json: start times per
    distance, check-in, briefing, start/finish place, parking, fees and price deadlines, prone
    craft classes, age groups, awards, required gear, rules, bad-weather policy, race-day
    schedule. Each group carries the URL it came from. Nothing is filled where the page is
    silent.

Fetching is polite (src.paddle.sources.polite_get: ~4 s apart, cached 30 days, stops on a
block). /register needs a login and is never fetched. Owner's decision 2026-11-28: PaddleGuru
may be read for personal use.

    python -m src.paddle.sources.pg_info            # merge into paddle_races.json
    python -m src.paddle.sources.pg_info --fetch    # refresh the page-state part first
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from .. import course as CO
from .. import races as RA
from . import paddleguru as PG
from . import polite_get

PGR = "https://paddleguru.com/races/"
CURATED = CO.ROOT / "data" / "paddle" / "race_info.json"
TZ = ZoneInfo("America/Los_Angeles")
INFO_KEYS = ("starts", "checkIn", "briefing", "startPlace", "finishPlace", "parking", "contact", "fees", "feeNote",
             "registration", "crafts", "ageGroups", "awards", "gear", "rules", "weather", "schedule", "sources")


def _day(ms, tz=TZ) -> str | None:
    if ms is None:
        return None
    return datetime.fromtimestamp(int(ms) / 1000, tz).date().isoformat()


def page_facts(slug: str) -> dict | None:
    """Exact values from a PaddleGuru race page's embedded state (None if there is no race)."""
    ps = PG.state(polite_get(PGR + slug)).get("page-state") or {}
    if not ps.get("title"):
        return None
    d = ps.get("dates") or {}
    reg = (ps.get("registration") or {}).get("dates") or {}
    pos = (((ps.get("location") or {}).get("loc") or {}).get("position") or {})
    return {
        "slug": slug, "title": " ".join(str(ps["title"]).split()),
        # race dates are stored as midnight UTC of the race day; registration times are real instants
        "date": _day(d.get("start"), timezone.utc), "dateEnd": _day(d.get("end"), timezone.utc),
        "regOpens": _day(reg.get("start")), "regCloses": _day(reg.get("end")),
        "pin": {"lat": pos.get("latitude"), "lon": pos.get("longitude")} if pos.get("latitude") is not None else None,
        "place": (ps.get("location") or {}).get("display-str"),
    }


def merge(doc: dict, curated: dict, facts: dict[str, dict]) -> dict:
    """Put `info` (and registration links, organiser) on races. Returns counts.

    curated: {race id: {info fields..., "organiser"?, "registration"?, "startLocal"?, "date"?}}
    facts:   {race id: page_facts(...)}
    """
    n = {"races": 0, "fields": 0}
    by_id = {r["id"]: r for r in doc["races"]}
    for rid in sorted(set(curated) | set(facts)):
        r = by_id.get(rid)
        if not r:
            continue
        c = dict(curated.get(rid) or {})
        f = facts.get(rid) or {}
        info = {k: c[k] for k in INFO_KEYS if c.get(k) not in (None, [], {}, "")}
        reg = dict(info.get("registration") or {})
        if f.get("regOpens") and "opens" not in reg:
            reg["opens"] = f["regOpens"]
        if f.get("regCloses") and "closes" not in reg:
            reg["closes"] = f["regCloses"]
        if reg:
            info["registration"] = reg
            if f.get("slug"):
                info.setdefault("sources", {}).setdefault("registration", PGR + f["slug"] + "/registration")
        top = c.get("top") or {}
        day = top.get("date") or (f.get("date") if not r.get("date") and c.get("acceptDate", True) else None)
        if day or top.get("paddleguru"):
            RA.set_fields(doc, rid, day=day, url=top.get("paddleguru"))
            if day:
                r.pop("dateEst", None)
        for k in ("organiser", "registration", "website"):
            if top.get(k):
                r[k] = top[k]
        # distances the page states: fill missing miles / add a missing distance (never overwrite miles)
        # (replace: the page's figure wins over an earlier estimate; courseId given → set, e.g. None for a new course)
        for dd in top.get("distances") or []:
            have = next((x for x in r.setdefault("distances", []) if x["id"] == dd["id"]), None)
            if have is None:
                r["distances"].append({"id": dd["id"], "label": dd["label"], "miles": dd.get("miles"), "courseId": dd.get("courseId")})
                continue
            if dd.get("miles") is not None and (have.get("miles") is None or dd.get("replace")):
                have["miles"] = dd["miles"]
                if dd.get("replace"):
                    have["label"] = dd["label"]
            if "courseId" in dd:
                have["courseId"] = dd["courseId"]
        # start times per distance (the forecast and race-day conditions read distance.startLocal first)
        times = []
        for st in c.get("starts") or []:
            d = next((x for x in r.get("distances", []) if x["id"] == st.get("distance")), None)
            if d is not None and st.get("time"):
                d["startLocal"] = st["time"]
                times.append(st["time"])
        # one race-wide start only when every mapped distance has its own (else a distance would inherit the wrong one)
        if times and all(x.get("startLocal") for x in r.get("distances", []) if x.get("courseId")):
            r["startLocal"] = min(times)
            r["startNote"] = None
        if info:
            r["info"] = info
            n["races"] += 1
            n["fields"] += len([k for k in info if k != "sources"])
    return n


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--fetch", action="store_true", help="re-read registration windows from the pages")
    a = ap.parse_args(argv)
    doc = json.loads(CO.RACES.read_text(encoding="utf-8"))
    cur = json.loads(CURATED.read_text(encoding="utf-8"))
    curated = {k: v for k, v in cur.items() if not k.startswith("_")}
    facts = {}
    if a.fetch:
        for r in doc["races"]:
            slug = (curated.get(r["id"]) or {}).get("slug") or ((r.get("paddleguru") or "").rsplit("/", 1)[-1] or None)
            if slug and r["id"] in curated:
                f = page_facts(slug)          # Blocked (403/429/5xx/captcha) propagates: stop the run
                if f:
                    facts[r["id"]] = f
    n = merge(doc, curated, facts)
    CO.RACES.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
