"""Stormsurf second opinion for the written surf report: facts only, never prose.

Owner-approved (personal, non-commercial). Rules:
  - At most two requests a day: robots.txt, then the free Pacific forecast page.
    Fetched once per Pacific-time day; the result is carried in surf_report.json.
  - robots.txt disallows us -> stop for good ("disallowed"). Any 4xx/429 -> stop
    for good ("blocked"). Both need a person to clear (delete the "stormsurf"
    block from web/api/v1/surf_report.json). 5xx / timeouts -> try again tomorrow.
  - Only numbers, weekdays, parts of day and directions for Southern CA are kept
    (swell arrival/size/period/direction, nearshore wind). Their text is not
    stored or shown; the report stays in our own words with a "Cross-checked
    with Stormsurf" credit.
  - Any failure -> None, and the report runs exactly as without it.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import date, datetime, timedelta, timezone
from html import unescape
from urllib import robotparser
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
LA = ZoneInfo("America/Los_Angeles")
NAME = "Stormsurf"
URL = "https://www.stormsurf.com/page2/forecast/forecast/current.shtml"
ROBOTS = "https://www.stormsurf.com/robots.txt"
MAX_AGE_DAYS = 4            # their forecast is updated every few days; older is ignored
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
_DAY = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}
COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
_WORD_DIR = {"north": "N", "northeast": "NE", "east": "E", "southeast": "SE", "south": "S",
             "southwest": "SW", "west": "W", "northwest": "NW", "north-northeast": "NNE",
             "east-northeast": "ENE", "east-southeast": "ESE", "south-southeast": "SSE",
             "south-southwest": "SSW", "west-southwest": "WSW", "west-northwest": "WNW",
             "north-northwest": "NNW"}
STOPPED = ("blocked", "disallowed")


def _ua() -> str:
    from src.surf import cdip
    return cdip.UA


# ── parsing (pure, tested) ──────────────────────────────────────────────────

def page_text(html: str) -> str:
    s = re.sub(r"(?is)<(script|style).*?</\1>", " ", html)
    s = re.sub(r"\s+", " ", s)                       # source line wraps are not breaks
    s = re.sub(r"(?i)<br\s*/?>|<li\b[^>]*>|</p>|</div>|</tr>|</h\d>|</td>|</li>", "\n", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = unescape(s).replace("\xa0", " ")
    s = re.sub(r"[ \t]+", " ", s)
    return re.sub(r"\n\s*\n+", "\n", s)


def _updated(text: str) -> datetime | None:
    m = re.search(r"Updated:\s*\w+day,\s+(\w+ \d{1,2}, \d{4})\s+(\d{1,2}:\d{2}\s*[AP]M)", text)
    if not m:
        return None
    try:
        d = datetime.strptime(f"{m.group(1)} {m.group(2).replace(' ', '')}", "%B %d, %Y %I:%M%p")
    except ValueError:
        return None
    return d.replace(tzinfo=LA)


def _date(dayword: str, mm: str, dd: str, ref: date) -> date | None:
    """'Wed', '12', '2' -> the date nearest ref with that month/day (year wrap)."""
    best = None
    for y in (ref.year - 1, ref.year, ref.year + 1):
        try:
            d = date(y, int(mm), int(dd))
        except ValueError:
            continue
        if best is None or abs((d - ref).days) < abs((best - ref).days):
            best = d
    if best is None:
        return None
    wd = _DAY.get(dayword[:3].lower())
    return best if wd is None or best.weekday() == wd else None


DATE_RE = re.compile(r"\b(Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)[a-z]*\.?\s*(AM|PM)?\s*\((\d{1,2})/(\d{1,2})\)")
SIZE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*ft\s*@\s*(\d+)(?:\s*-\s*(\d+))?\s*secs?", re.I)
PARTS = (("evening", "evening"), ("overnight", "overnight"), ("afternoon", "afternoon"),
         ("morning", "morning"), ("sunset", "evening"), ("early", "morning"), ("late", "evening"))


def _part(ampm: str | None, around: str) -> str | None:
    a = around.lower()
    for w, p in PARTS:
        if re.search(rf"\b{w}\b", a):
            return p
    if ampm:
        return "morning" if ampm.upper() == "AM" else "afternoon"
    return None


def _compass(deg: float) -> str:
    return COMPASS[round((deg % 360) / 22.5) % 16]


def swells(text: str, ref: date) -> list[dict]:
    """Every 'Southern CA: ...' swell line -> arrival, size, period, direction."""
    out = []
    # One swell = "Southern CA: ..." up to its "Swell Direction: N degrees", never
    # running into another region's line.
    for m in re.finditer(r"Southern CA:\s*((?:(?!(?:North|Central|Southern) CA:|Hawaii:)[^\n])+?"
                         r"Swell Direction:[^\n]*?degrees)", text):
        line = m.group(1)
        ev: dict = {}
        events = []
        for sent in re.split(r"(?<=\.)\s+(?=[A-Z])", line):
            d = DATE_RE.search(sent)
            sz = SIZE_RE.search(sent)
            if not d:
                continue
            dd = _date(d.group(1), d.group(3), d.group(4), ref)
            if not dd:
                continue
            kind = ("arrives" if re.search(r"arriv", sent, re.I) else
                    "fading" if re.search(r"fad", sent, re.I) else
                    "peaks" if re.search(r"peak", sent, re.I) else "building")
            e = {"event": kind, "date": dd.isoformat(), "day": WEEKDAYS[dd.weekday()],
                 "part": _part(d.group(2), sent[max(0, d.start() - 12):d.end() + 30]
                               if kind == "arrives" else sent)}
            if sz:
                e["swellFt"] = float(sz.group(1))
                p = [int(sz.group(2))] + ([int(sz.group(3))] if sz.group(3) else [])
                e["periodS"] = p
                if kind == "arrives" and sz.start() > d.end():
                    # "arrival on Wed building to 4.7 ft @ 12-13 secs in the afternoon"
                    e["part"] = _part(None, sent[sz.end():sz.end() + 25]) or e["part"]
            if e["part"] is None:
                e.pop("part")
            events.append(e)
        dirm = re.search(r"Swell Direction:\s*(\d{2,3})(?:\s*(?:moving to|-)\s*(\d{2,3}))?", line)
        if not events or not dirm:
            continue
        degs = [int(dirm.group(1))] + ([int(dirm.group(2))] if dirm.group(2) else [])
        ev = {"fromDeg": degs, "fromDir": list(dict.fromkeys(_compass(x) for x in degs)), "events": events}
        sized = [e for e in events if "swellFt" in e]
        if sized:
            top = max(sized, key=lambda e: e["swellFt"])
            ev["peakSwellFt"], ev["peakPeriodS"] = top["swellFt"], top["periodS"]
        out.append(ev)
    return out


def winds(text: str, ref: date) -> list[dict]:
    """Nearshore wind for Southern CA from the 'California Nearshore Forecast' day lines."""
    out = []
    i = text.find("California Nearshore Forecast")
    if i < 0:
        return out
    block = text[i:i + 6000]
    for stop in ("Sierra Snow", "South Pacific", "S outh P acific"):
        j = block.find(stop)
        block = block[:j] if j > 0 else block
    # One entry per "Mon AM (11/30) ..." start, whatever the markup between them.
    for line in re.split(r"(?=\b(?:Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)[a-z]*\.?\s*AM\s*\(\d{1,2}/\d{1,2}\))", block):
        d = DATE_RE.match(line.strip())
        if not d:
            continue
        dd = _date(d.group(1), d.group(3), d.group(4), ref)
        if not dd:
            continue
        halves = re.split(r"\bIn the afternoon\b", line, maxsplit=1)
        for part, h in zip(("morning", "afternoon"), halves):
            for m in re.finditer(r"(\d+)(?:\s*-\s*(\d+))?\s*kts?\s+for\s+((?:(?!kts?\b)[^.;])*?)Southern CA", h):
                if re.search(r"\d", m.group(3)):
                    continue
                before = h[:m.start()]
                dm = None
                for dm in re.finditer(r"\b(north-northeast|east-northeast|east-southeast|south-southeast|"
                                      r"south-southwest|west-southwest|west-northwest|north-northwest|"
                                      r"northeast|northwest|southeast|southwest|north|south|east|west)\b"
                                      r"(?!\s+CA\b|\s+of\b)",       # not "North CA", "south of ..."
                                      before, re.I):
                    pass
                kt = [int(m.group(1)), int(m.group(2) or m.group(1))]
                e = {"date": dd.isoformat(), "day": WEEKDAYS[dd.weekday()], "part": part, "kt": kt}
                if dm:
                    e["from"] = _WORD_DIR[dm.group(1).lower()]
                out.append(e)
    return out


def extract(html: str, now: datetime) -> dict | None:
    text = page_text(html)
    upd = _updated(text)
    if not upd:
        return None
    ref = upd.date()
    return {"updated": upd.isoformat(timespec="minutes"), "swells": swells(text, ref), "wind": winds(text, ref)}


# ── fetch (polite, cached in the previous report) ───────────────────────────

def get(now: datetime, prev: dict | None) -> dict:
    """Status block carried in surf_report.json:
    {"status": ok|failed|blocked|disallowed|off, "fetchedOn": "YYYY-MM-DD", "data": {...}}"""
    old = (prev or {}).get("stormsurf") or {}
    today = now.astimezone(LA).date().isoformat()
    if os.environ.get("SURF_STORMSURF", "1") == "0":
        return {"status": "off"}
    if old.get("status") in STOPPED:
        log.warning("stormsurf: stopped (%s) since %s; not fetching", old["status"], old.get("fetchedOn"))
        return old
    if old.get("fetchedOn") == today:
        return old                                   # once a day
    import requests
    ua = _ua()

    def failed(**kw) -> dict:                    # keep the last good facts (age-limited in facts())
        return {"status": "failed", "fetchedOn": today, **kw,
                **({"data": old["data"]} if old.get("data") else {})}
    try:
        r = requests.get(ROBOTS, headers={"User-Agent": ua}, timeout=20)
        if 400 <= r.status_code < 500 and r.status_code != 404:
            return {"status": "blocked", "fetchedOn": today, "http": r.status_code}
        if r.status_code == 200:
            rp = robotparser.RobotFileParser()
            rp.parse(r.text.splitlines())
            if not rp.can_fetch(ua, URL):
                log.warning("stormsurf: robots.txt disallows %s; stopping", URL)
                return {"status": "disallowed", "fetchedOn": today}
        elif r.status_code >= 500:
            return failed(http=r.status_code)
        r = requests.get(URL, headers={"User-Agent": ua}, timeout=30)
    except requests.RequestException as e:
        log.warning("stormsurf: fetch failed: %s", e)
        return failed()
    if 400 <= r.status_code < 500:
        log.warning("stormsurf: HTTP %s; stopping", r.status_code)
        return {"status": "blocked", "fetchedOn": today, "http": r.status_code}
    if r.status_code != 200:
        return failed(http=r.status_code)
    try:
        data = extract(r.text, now)
    except Exception as e:  # noqa: BLE001 — a page change must never break the report
        log.warning("stormsurf: parse failed: %s", e)
        data = None
    if not data:
        return failed(why="no data parsed")
    return {"status": "ok", "fetchedOn": today, "data": data}


# ── facts for the writer ────────────────────────────────────────────────────

def facts(block: dict | None, now: datetime, report_day: str, outlook: list[dict]) -> dict | None:
    """The FACTS.stormsurf section: upcoming Southern CA swells and wind, plus how the
    swell timing compares with our model. None when there is nothing usable."""
    if not block or block.get("status") not in ("ok", "failed") or not block.get("data"):
        return None
    d = block["data"]
    try:
        upd = datetime.fromisoformat(d["updated"])
    except (KeyError, ValueError):
        return None
    if now - upd > timedelta(days=MAX_AGE_DAYS):
        return None
    loc = now.astimezone(LA).date()
    last = loc + timedelta(days=6)
    # Our model's next new or building swell: the first outlook day flagged newSwell
    # or building (index 0 = the report day).
    days = [report_day] + [e["day"] for e in outlook]
    ours = next((i + 1 for i, e in enumerate(outlook) if e.get("newSwell") or e.get("trend") == "building"), None)
    out_sw = []
    for s in d.get("swells", []):
        evs = [e for e in s.get("events", []) if loc <= date.fromisoformat(e["date"]) <= last]
        if not evs:
            continue
        e2 = {"fromDir": s["fromDir"], "fromDeg": s["fromDeg"],
              "events": [{k: v for k, v in e.items() if k != "date"} for e in evs]}
        if "peakSwellFt" in s and any(e.get("swellFt") == s["peakSwellFt"] for e in evs):
            e2["peakSwellFt"], e2["peakPeriodS"] = s["peakSwellFt"], s["peakPeriodS"]
        arr = next((e for e in evs if e["event"] == "arrives"), None)
        if arr and arr["day"] in days:
            i = days.index(arr["day"])
            if ours is None:
                e2["vsOurModel"] = "our model shows no clear new swell by then"
            elif i == ours:
                e2["vsOurModel"] = "same day as our model"
            else:
                n = abs(i - ours)
                e2["vsOurModel"] = (f"{'a day' if n == 1 else f'{n} days'} "
                                    f"{'later' if i > ours else 'earlier'} than our model")
        out_sw.append(e2)
    out_w = [{k: v for k, v in w.items() if k != "date"} for w in d.get("wind", [])
             if loc <= date.fromisoformat(w["date"]) <= last]
    if not out_sw and not out_w:
        return None
    ui = upd.astimezone(LA)
    return {"updated": f"{WEEKDAYS[ui.weekday()]} {ui.hour % 12 or 12}:{ui.minute:02d} "
                       f"{'AM' if ui.hour < 12 else 'PM'}",
            "area": "Southern CA as a whole (not San Diego spot by spot)",
            "swells": out_sw, "wind": out_w}
