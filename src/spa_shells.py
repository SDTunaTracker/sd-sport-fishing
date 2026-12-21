"""Per-route copies of the app shell for sitemap routes that aren't prerendered.

Routes like /sd/tripplanner, /sfbay/today and the /sd/paddle pages are served
by web/_redirects as the app shell. Until this module they all got web/index.html
as-is: the homepage's <title>, description and a canonical of "/", fixed up
by web/seo.js only after the page ran. Google saw 151 sitemap URLs whose HTML
says "I am the homepage", so it folds them into "/".

write_shells() writes web/shell/<route>/index.html for each of those routes:
index.html with that route's title, description, og/twitter tags and
canonical, and without the homepage-only JSON-LD. web/_redirects rewrites each
public route to its shell; seo.js still runs and sets the same values.

Titles mirror web/seo.js (CONFIG, updateSfbay), web/paddle.jsx (PaddleSpot)
and web/paddle-races.jsx (prSeo). Keep them in step.
"""
from __future__ import annotations

import html
import json
import re
import shutil
from datetime import date
from pathlib import Path

SITE_URL = "https://thetunatracker.com"
SFX = " | Tunatracker"
PT_SFX = " | Paddletracker"   # Paddletracker is set up as its own site
SHELL_DIR = "shell"

STATIC = {
    "/sd/tripplanner": (
        "Find the Best San Diego Sportfishing Trip — Trip Planner" + SFX,
        "Compare upcoming San Diego sportfishing trips by boat, price, trip length, and moon phase. "
        "Find the best value trip with the highest historical win rate."),
    "/sd/analytics/overview": (
        "San Diego Sportfishing Boat Analytics & Performance" + SFX,
        "Analytics on 100+ San Diego sportfishing boats: win rates, fish per angler, seasonality, "
        "and head-to-head comparisons from catch data back to 2015."),
    "/sfbay/today": (
        "SF Bay Area Fish Counts Today — Emeryville, Berkeley, Sausalito, SF, Half Moon Bay" + SFX,
        "Daily open-party fish counts from SF Bay Area sportfishing boats, scored by limit rate for "
        "rockfish, salmon, crab and halibut."),
    "/sfbay/boats": (
        "SF Bay Area Sportfishing Boat Leaderboard — Limit Rates by Target" + SFX,
        "Compare SF Bay Area party boats by how often they put anglers on limits of rockfish, salmon, "
        "crab and halibut."),
    "/sfbay/landings": (
        "SF Bay Area Sportfishing Landings" + SFX,
        "Every SF Bay Area sportfishing landing and boat: Emeryville, Berkeley, Sausalito, "
        "San Francisco and Half Moon Bay."),
    "/sd/paddle": (
        "Paddletracker: Prone Paddleboard Races, Results & Rankings",
        "Every Southern California prone paddleboard race: schedule, course maps, race-day forecasts, "
        "results back to 1955, season and power rankings, and paddler profiles. Free, no ads."),
    "/sd/paddle/conditions": (
        "SoCal Paddle Conditions: San Diego, Orange County, LA & Central Coast" + PT_SFX,
        "Wind, tide, surf and water temperature at paddleboard spots from San Diego to Morro Bay, "
        "rated Good / OK / Hard for right now and the next 7 days. Free, no ads."),
    "/sd/paddle/races": (
        "California Prone Paddleboard Races: Dates, Course Maps & Race-Day Forecasts" + PT_SFX,
        "Every California prone paddleboard race we track, from the Catalina Classic to the Hanohano, "
        "with dates, sign-up links, course maps and a race-day wind and swell forecast."),
    "/sd/paddle/paddlers": (
        "Prone Paddleboard Racers: Results & Race History" + PT_SFX,
        "Look up California prone paddleboard racers: finishes, divisions and race history across "
        "Southern California races."),
    "/sd/paddle/races/rankings": (
        "Prone Paddleboard Rankings: Season Leaderboard" + PT_SFX,
        "California prone paddleboard season rankings by board class (Unlimited, 14', Stock) and women, "
        "scored from every race result we track."),
    "/sd/paddle/races/power": (
        "Prone Paddleboard Power Rankings: Current Form" + PT_SFX,
        "Who is paddling best right now: California prone paddleboard power rankings over the last 12 "
        "months, with biggest movers and rookies to watch."),
    "/sd/paddle/map": (
        "Paddle Map: San Diego Paddle Spots & California Race Courses" + PT_SFX,
        "Map of Southern California paddle spots and paddleboard race courses. Tap any spot for wind, "
        "tide and a paddle rating, or press and hold anywhere for a forecast."),
}

PD_KIND = {"bay": "Bay", "harbour": "Harbour", "lagoon": "Lagoon", "coast": "Beach"}


def _fmt_day(iso: str, weekday: bool = True) -> str:
    d = date.fromisoformat(iso[:10])
    s = f"{d:%b} {d.day}, {d.year}"
    return f"{d:%a}, {s}" if weekday else s


def _miles(m) -> str:
    if m < 1:
        return f"{round(m * 1609 / 100) * 100} m"
    v = round(m * 10) / 10
    return f"{v:g} mi"


def _paddle_spots() -> dict[str, tuple[str, str]]:
    from .surf.paddle import PADDLE_SPOTS
    out = {}
    for s in PADDLE_SPOTS:
        sid, name, kind = s[0], s[1], s[4]
        out[f"/sd/paddle/spot/{sid}"] = (
            f"{name} Paddle Conditions: Wind, Tide & 7-Day Paddle Forecast{PT_SFX}",
            f"Paddleboard conditions at {name} ({PD_KIND.get(kind, 'Spot').lower()}) right now and for the "
            f"next 7 days: wind and gusts, tide, water temperature{', surf' if kind == 'coast' else ''} "
            f"and a Good / OK / Hard rating for each day and hour.")
    return out


def _race_results(web: Path) -> dict[str, tuple[int, str, str]]:
    """Race id -> (finishers, fastest name, fastest time) from paddle_people.json; {} if missing."""
    try:
        pub = json.loads((web / "api" / "v1" / "paddle_people.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    names = {p["id"]: p["name"] for p in pub.get("paddlers", [])}
    secs = lambda t: sum(int(x) * m for x, m in zip(reversed(t.split(":")), (1, 60, 3600)))
    by: dict[str, list] = {}
    for x in pub.get("results", []):
        if x.get("time") and re.match(r"^\d{1,2}(:\d{2}){1,2}$", x["time"]) and x.get("paddler") in names:
            by.setdefault(x["race"], []).append((secs(x["time"]), names[x["paddler"]], x["time"]))
    return {k: (len(v), min(v)[1], min(v)[2]) for k, v in by.items()}


def race_ld(r: dict, desc: str) -> dict:
    """SportsEvent JSON-LD for a race page; mirrors prSeo in web/paddle-races.jsx (id jld-entity).
    A start date only when the race posted it (no estimates), so search never shows a guessed date."""
    loc = r.get("location") or {}
    ld = {"@context": "https://schema.org", "@type": "SportsEvent",
          "name": r["name"] + (f" {r['year']}" if r.get("year") else ""), "sport": "Paddleboarding",
          "description": desc, "url": f"{SITE_URL}/sd/paddle/races/{r['id']}",
          "eventAttendanceMode": "https://schema.org/OfflineEventAttendanceMode",
          "location": {"@type": "Place", "name": loc.get("name") or "California",
                       "address": {"@type": "PostalAddress", "addressLocality": loc.get("name") or "California",
                                   "addressRegion": "CA", "addressCountry": "US"}}}
    if loc.get("lat") is not None:
        ld["location"]["geo"] = {"@type": "GeoCoordinates", "latitude": loc["lat"], "longitude": loc["lon"]}
    if r.get("date") and not r.get("dateAssumed"):
        ld["startDate"] = r["date"] + (f"T{r['startLocal']}" if r.get("startLocal") else "")
        ld["endDate"] = r["date"]
        ld["eventStatus"] = "https://schema.org/EventScheduled"
    if r.get("organiser"):
        ld["organizer"] = {"@type": "Organization", "name": r["organiser"]}
    if (r.get("logo") or {}).get("src"):
        ld["image"] = SITE_URL + r["logo"]["src"]
    if r.get("paddleguru"):
        ld["sameAs"] = r["paddleguru"]
    return ld


def _paddle_races(web: Path) -> dict[str, tuple]:
    races = json.loads((web / "api" / "v1" / "paddle_races.json").read_text(encoding="utf-8"))["races"]
    done = _race_results(web)
    out = {}
    for r in races:
        yr = f" {r['year']}" if r.get("year") else ""
        if r["id"] in done:       # a past race with results: the page is mostly its results
            n, who, t = done[r["id"]]
            loc = (r.get("location") or {}).get("name") or "California"
            d = (f"{r['name']}{yr} results: {n} prone finisher{'s' if n != 1 else ''}, {loc}. "
                 f"Fastest: {who} in {t}. Every finisher's time and place, plus the course map.")
            out[f"/sd/paddle/races/{r['id']}"] = (f"{r['name']}{yr} Results: Finish Times & Course Map{PT_SFX}", d, race_ld(r, d))
            continue
        if r.get("date") and r.get("dateAssumed"):
            when = "around " + _fmt_day(r["date"], weekday=False)
        elif r.get("date"):
            when = _fmt_day(r["date"])
        elif r.get("dateEst"):
            when = "around " + _fmt_day(r["dateEst"], weekday=False)
        else:
            when = "date to be announced"
        miles = [_miles(d["miles"]) for d in (r.get("distances") or []) if d.get("miles")]
        loc = (r.get("location") or {}).get("name") or "California"
        d = (f"{r['name']}{yr}, {when} at {loc}" + (f" ({' / '.join(miles)})" if miles else "")
             + ". Paddleboard race course map, start time, sign-up link and race-day wind and swell forecast.")
        out[f"/sd/paddle/races/{r['id']}"] = (f"{r['name']}{yr}: Course Map, Date & Race-Day Forecast{PT_SFX}", d, race_ld(r, d))
    return out


def routes(web: Path) -> dict[str, tuple]:
    """Route -> (title, description). A missing paddle source drops only its part."""
    out = dict(STATIC)
    for part in (_paddle_spots, lambda: _paddle_races(web)):
        try:
            out.update(part())
        except Exception:  # noqa: BLE001
            pass
    return out


def _sub(pattern: str, repl: str, s: str) -> str:
    new, n = re.subn(pattern, lambda m: repl, s, count=1)
    if n != 1:
        raise ValueError(f"index.html: no match for {pattern!r}")
    return new


# Paddletracker pages never run the fishing and Surftracker views: their shells leave these
# scripts out (~200 KB gzipped, ~60% of the page's JS), so a paddle page and its maps load
# sooner. window.__PT_LITE tells app.jsx (navigate) and index.html (popstate) to reload the
# page when you leave Paddletracker, so the full app loads for any other view. Every other
# script stays: app.jsx needs filterbar (DEFAULT_FILTERS), tweaks-panel (useTweaks) and
# settings (loadSettings) even here. tests/test_spa_shells.py checks the list; the paddle pages
# were checked in a browser with exactly this list missing.
PADDLE_SKIP = (
    "region-data.js", "regulations.js", "chat-api.js", "marine.js", "trip-picker.js", "pack-list.js",
    "metric-definitions.js",
    "dist/metric-label.js", "dist/components.js", "dist/dashboard.js", "dist/home.js", "dist/picker.js",
    "dist/boats.js", "dist/drilldown.js", "dist/boat-reviews.js", "dist/forum-reports.js",
    "dist/google-reviews.js", "dist/boat-videos.js", "dist/bait-now.js", "dist/charts.js",
    "dist/tripplanner.js", "dist/headtohead.js", "dist/seasonality.js", "dist/moon.js", "dist/account.js",
    "dist/analytics.js", "dist/forecast.js", "dist/chatbot.js", "dist/sfbay.js", "dist/surf-nws.js",
    "dist/surf-scorecard.js", "dist/surf-report.js", "dist/surf.js",
)


def paddle_lite(s: str) -> str:
    """A Paddletracker shell: without PADDLE_SKIP's scripts, flagged window.__PT_LITE."""
    for src in PADDLE_SKIP:
        s = re.sub(r'<script[^>]*\ssrc="' + re.escape(src) + r'(\?[^"]*)?"[^>]*></script>\n?', "", s)
    return s.replace("<div id=\"root\"></div>", "<div id=\"root\"></div>\n<script>window.__PT_LITE = 1;</script>", 1)


def shell_html(index_html: str, path: str, title: str, desc: str, ld: dict | None = None) -> str:
    t, d, u = html.escape(title), html.escape(desc), html.escape(SITE_URL + path)
    s = index_html
    s = _sub(r"<title>[^<]*</title>", f"<title>{t}</title>", s)
    s = _sub(r'<meta name="description" content="[^"]*"', f'<meta name="description" content="{d}"', s)
    s = _sub(r'<meta property="og:title"(\s+)content="[^"]*"', f'<meta property="og:title" content="{t}"', s)
    s = _sub(r'<meta property="og:description"(\s+)content="[^"]*"', f'<meta property="og:description" content="{d}"', s)
    s = _sub(r'<meta property="og:url"(\s+)content="[^"]*"', f'<meta property="og:url" content="{u}"', s)
    s = _sub(r'<meta name="twitter:title"(\s+)content="[^"]*"', f'<meta name="twitter:title" content="{t}"', s)
    s = _sub(r'<meta name="twitter:description"(\s+)content="[^"]*"', f'<meta name="twitter:description" content="{d}"', s)
    s = _sub(r'<link rel="canonical" href="[^"]*"', f'<link rel="canonical" href="{u}"', s)
    # Homepage-only structured data (seo.js removes these off the homepage too).
    s = re.sub(r'<script type="application/ld\+json" id="jld-(site|org)">.*?</script>\n?', "", s, flags=re.S)
    if ld:   # same id seo.js uses, so the page's own update replaces it rather than adding a second
        j = json.dumps(ld, ensure_ascii=False).replace("</", "<\\/")
        s = s.replace("</head>", f'<script type="application/ld+json" id="jld-entity">{j}</script>\n</head>', 1)
    if path == "/sd/paddle" or path.startswith("/sd/paddle/"):
        s = paddle_lite(s)
    return s


def write_shells(web: Path) -> list[str]:
    """Rewrite web/shell/ from web/index.html. Returns the routes written."""
    index_html = (web / "index.html").read_text(encoding="utf-8")
    out_dir = web / SHELL_DIR
    if out_dir.exists():
        shutil.rmtree(out_dir)
    written = []
    for path, (title, desc, *ld) in routes(web).items():
        f = out_dir / path.lstrip("/") / "index.html"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(shell_html(index_html, path, title, desc, ld[0] if ld else None), encoding="utf-8")
        written.append(path)
    return written


if __name__ == "__main__":
    w = Path(__file__).resolve().parents[1] / "web"
    print(len(write_shells(w)), "shells written")
