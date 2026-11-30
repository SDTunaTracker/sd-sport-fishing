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
             "registration", "crafts", "ageGroups", "awards", "gear", "rules", "weather", "schedule", "extras", "sources")
LOGOS = CO.ROOT / "data" / "paddle" / "race_logos.json"
# carried into an unposted edition from the latest posted one; date, fees and registration stay TBA / est.
CARRY = ("starts", "checkIn", "briefing", "startPlace", "finishPlace", "parking", "contact", "fees", "feeNote", "crafts",
         "ageGroups", "awards", "gear", "rules", "weather", "schedule", "extras", "sources")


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


def carry_forward(doc: dict) -> int:
    """A 'date TBA' edition gets the latest posted edition's details (what it had last time), marked
    `carried`; its own fields win. Fees become estimates; registration says TBA. Returns how many."""
    by_series: dict[str, list[dict]] = {}
    for r in doc["races"]:
        by_series.setdefault(r["series"], []).append(r)
    n = 0
    for rs in by_series.values():
        rs.sort(key=lambda r: r.get("year") or 0)
        for r in rs:
            if r.get("status") != RA.TBA or r.get("date"):
                continue
            src = next((x for x in reversed(rs) if (x.get("year") or 0) < (r.get("year") or 0)
                        and x.get("info") and not x["info"].get("carried") and x["info"].get("schedule")), None)
            if not src:
                continue
            info = dict(r.get("info") or {})
            for k in CARRY:
                if k not in info and src["info"].get(k):
                    info[k] = json.loads(json.dumps(src["info"][k]))
            for f in info.get("fees") or []:
                f["est"] = True
                f.pop("until", None)
            if "registration" not in info:
                info["registration"] = {"note": f"Dates and fees TBA until the {r.get('year')} race is posted."}
            info["carried"] = {"from": src["id"], "year": src.get("year"), "page": src.get("paddleguru") or src.get("website")}
            for d in r.get("distances", []):
                sd = next((x for x in src.get("distances", []) if x["id"] == d["id"]), None)
                if sd and sd.get("startLocal") and not d.get("startLocal"):
                    d["startLocal"] = sd["startLocal"]
                if sd and sd.get("miles") is not None and sd.get("courseId") == d.get("courseId"):
                    d["miles"], d["label"] = sd["miles"], sd["label"]
            have = {d["id"] for d in r.get("distances", [])}
            for sd in src.get("distances", []):
                if sd["id"] not in have and sd.get("courseId"):
                    r["distances"].append({k: sd.get(k) for k in ("id", "label", "miles", "courseId", "startLocal")})
            for k in ("organiser", "website"):
                if not r.get(k) and src.get(k):
                    r[k] = src[k]
            mapped = [d for d in r.get("distances", []) if d.get("courseId")]
            if mapped and all(d.get("startLocal") for d in mapped):
                r["startLocal"] = min(d["startLocal"] for d in mapped)
            r["info"] = info
            n += 1
    return n


def add_logos(doc: dict) -> int:
    logos = {k: v for k, v in json.loads(LOGOS.read_text(encoding="utf-8")).items() if not k.startswith("_")}
    n = 0
    for r in doc["races"]:
        lg = logos.get(r["series"])
        if lg:
            r["logo"] = {"src": lg["src"], "source": lg["source"]}
            n += 1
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
    n["carried"] = carry_forward(doc)
    RA.estimate_dates(doc)
    n["logos"] = add_logos(doc)
    CO.RACES.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
