"""Ocean water quality for paddle races -> web/api/v1/paddle_water.json.

Why: The Loop starts in the ocean off Coronado Shores and runs past the Hotel del Coronado to
Zuniga Jetty. When the county posts that shoreline (Tijuana River sewage, mostly), the race runs
The Lap instead, bay only, out and back from Glorietta Bay. So the race page shows the county's
current posting for the Pacific side and the recent daily samples.

Source: San Diego County DEHQ Beach & Bay Water Quality Program (sdbeachinfo.com). It is an
OutSystems app with no documented API. Its screens fetch their data with POSTs to
/screenservices/<module>/<flow>/<block>/<action>, each with a per-action "apiVersion" hash that
changes when the county redeploys. Rather than hard-code those hashes, this reads them (and the
screen's variables) out of the app's own compiled scripts on every run, so a redeploy doesn't
break it. Statuses come from the map's per-site "PriorityMax" (1 open, 2 advisory, 3 warning,
4 closure): undocumented, so a run only trusts them when their counts match the county's own
closure/advisory/warning totals on the same page. Samples are the county's daily ddPCR
Enterococcus results (copies/100 mL; the county's advisory level is 1,413).

If anything fails, the last good file is left as it was (it carries its own "updated" time and
the page shows how old it is). Never raises.

Run:  python -m src.paddle.water
"""
from __future__ import annotations

import json
import logging
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web" / "api" / "v1" / "paddle_water.json"
HOST = "https://cosdapps.sandiegocounty.gov"
BASE = HOST + "/sdbeachinfo"
LINK = "https://www.sdbeachinfo.com/"
# OutSystems' anonymous-session CSRF token: the same for every visitor of this app.
CSRF = "T6C+9iB49TLra4jEsMeSckDMNhQ="
THRESHOLD = 1413
PRIORITY = {1: "open", 2: "advisory", 3: "warning", 4: "closure"}
RANK = {"open": 0, "advisory": 1, "warning": 2, "closure": 3}
TIMEOUT = 25
log = logging.getLogger("paddle.water")

# County sites on The Loop's ocean leg, south to north. SiteIds from the county map
# ("Find a site" -> View Sample Data); the StationID is checked against the samples.
SITES = {
    "avenida-lunar": {"name": "Avenida Lunar (Coronado Shores)", "short": "Coronado Shores",
                      "siteId": 121, "stationId": "IB-079"},
    "coronado-central": {"name": "Coronado Central Beach (Hotel del)", "short": "Hotel del",
                         "siteId": 7, "stationId": "EH-050"},
    "coronado-north": {"name": "Coronado North Beach", "short": "North Beach",
                       "siteId": 10, "stationId": "EH-060"},
}
# Race series -> the sites that decide whether it runs its ocean course.
GROUPS = {
    "the-loop": {
        "label": "Pacific side of Coronado",
        "sites": ["avenida-lunar", "coronado-central", "coronado-north"],
        "backup": "lap",          # distance id in paddle_races.json run when the ocean is posted
        "note": "When the Pacific side is posted, The Loop runs The Lap instead: bay only, "
                "out and back from Glorietta Bay.",
    },
}
KEEP_SAMPLES = 21

ACTION = re.compile(r'"((?:ScreenDataSet|DataAction)\w+)",\s*"(screenservices/[^"]+)",\s*"([^"]+)"')
VAR = re.compile(r'this\.attr\("(\w+)",\s*"\w+(?:Var|In)",\s*"\w+",\s*true,\s*false,\s*OS\.Types\.(\w+),'
                 r'\s*function \(\) \{ return ([^;]*); \}')


class County:
    def __init__(self) -> None:
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": "Mozilla/5.0 (Tunatracker Paddletracker; thetunatracker.com)",
                               "Accept": "application/json"})
        self.version = ""
        self.urls: dict = {}

    def start(self) -> None:
        r = self.s.get(f"{BASE}/moduleservices/moduleversioninfo?{int(time.time() * 1000)}", timeout=TIMEOUT)
        r.raise_for_status()
        self.version = r.json()["versionToken"]
        r = self.s.get(f"{BASE}/moduleservices/moduleinfo", timeout=TIMEOUT)
        r.raise_for_status()
        self.urls = r.json()["manifest"]["urlVersions"]
        log.info("county app version %s", self.version)

    def script(self, name: str) -> str:
        path = f"/sdbeachinfo/scripts/{name}"
        r = self.s.get(HOST + path + self.urls.get(path, ""), timeout=TIMEOUT, headers={"Accept": "*/*"})
        r.raise_for_status()
        return r.text

    def post(self, path: str, api: str, view: str, variables: dict, inputs: dict | None = None) -> dict:
        body = {"versionInfo": {"moduleVersion": self.version, "apiVersion": api},
                "viewName": view, "screenData": {"variables": variables}}
        if inputs is not None:
            body["inputParameters"] = inputs
        r = self.s.post(f"{BASE}/{path}", json=body, timeout=TIMEOUT,
                        headers={"Content-Type": "application/json; charset=UTF-8", "x-csrftoken": CSRF,
                                 "outsystems-request-token": str(int(time.time() * 1000))})
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:300]}")
        out = r.json()
        if out.get("exception"):
            raise RuntimeError(f"{path}: {str(out['exception'])[:200]}")
        if (out.get("versionInfo") or {}).get("hasApiVersionChanged"):
            log.warning("%s: county says apiVersion changed", path)
        return out.get("data") or {}


def actions(js: str) -> dict:
    return {n: (p, h) for n, p, h in ACTION.findall(js)}


def screen_defaults(js: str) -> dict:
    """The block's variables with their default values, read from its compiled model."""
    out = {}
    for name, typ, default in VAR.findall(js):
        d = default.strip()
        if typ in ("Text",):
            m = re.fullmatch(r'"(.*)"', d)
            out[name] = m.group(1) if m else ""
        elif typ == "Boolean":
            out[name] = d == "true"
        elif typ in ("Integer", "LongInteger", "Decimal"):
            out[name] = int(d) if re.fullmatch(r"-?\d+", d) else 0
    return out


def walk(o, hits: list) -> None:
    if isinstance(o, dict):
        if "PriorityMax" in o:
            hits.append(o)
        for v in o.values():
            walk(v, hits)
    elif isinstance(o, list):
        for v in o:
            walk(v, hits)


def _count(data: dict) -> int | None:
    try:
        rows = data["List"]["List"]
        return int(rows[0].get("Count", rows[0].get("count")))
    except Exception:
        return None


def statuses(c: County) -> tuple[dict, bool]:
    """{siteId: status} from the home map, and whether the totals agree with the county's own."""
    js = c.script("CoSD_Beach_Water_CW.MainFlow.HomeBlockNew.mvc.js")
    acts = actions(js)
    vars_ = screen_defaults(js)
    log.info("home actions: %s", ", ".join(sorted(acts)))
    for m in ACTION.finditer(js):                       # how the app builds each request (debug)
        if m.group(1).startswith("ScreenDataSet"):
            log.info("  call %s: %s", m.group(1), re.sub(r"\s+", " ", js[m.end():m.end() + 500]))
            break
    hits: list = []
    counts: dict = {}
    for name, (path, api) in sorted(acts.items()):
        if name == "DataActionGetStormDrains":
            continue
        try:
            data = c.post(path, api, "MainFlow.Home", vars_)
        except Exception as e:                       # one bad action shouldn't stop the rest
            log.info("  %s failed: %s", name, e)
            continue
        before = len(hits)
        walk(data, hits)
        low = name.lower()
        for frag, st in (("getclosures", "closure"), ("getadvisoriescount", "advisory"), ("getwarnings", "warning")):
            if frag in low:
                counts[st] = _count(data)
        log.info("  %s ok: %d site records", name, len(hits) - before)
    sites: dict = {}
    for o in hits:
        sid = o.get("Id") or (o.get("Site") or {}).get("Id")
        try:
            sites[int(sid)] = PRIORITY.get(int(o["PriorityMax"]), "unknown")
        except (TypeError, ValueError):
            continue
    tally = {k: sum(1 for v in sites.values() if v == k) for k in ("closure", "advisory", "warning")}
    trusted = bool(sites) and all(counts.get(k) is None or counts[k] == tally[k] for k in tally) \
        and any(v is not None for v in counts.values())
    log.info("statuses for %d sites; map tally %s, county totals %s -> %s",
             len(sites), tally, counts, "trusted" if trusted else "NOT trusted")
    return sites, trusted


def samples(c: County, js: str, site_id: int, n: int = 30) -> tuple[list, str]:
    path, api = actions(js)["ScreenDataSetGetSamples"]
    variables = {"TableSort": "Sample.SampleDate DESC", "StartIndex": 0, "MaxRecords": n,
                 "StationIdFilter": str(site_id), "SampleDataFrom": "1900-01-01", "SampleDataTo": "1900-01-01",
                 "isPublic": True, "SiteId": str(site_id)}
    data = c.post(path, api, "MainFlow.SamplesReport", variables, {"StartIndex": 0, "MaxRecords": n})
    rows, station = [], ""
    for rec in (data.get("List") or {}).get("List") or []:
        site = rec.get("Site") or {}
        station = station or site.get("StationID", "")
        if (rec.get("Parameter") or {}).get("Label", "Enterococcus") != "Enterococcus":
            continue
        s = rec.get("Sample") or {}
        day = str(s.get("SampleDate", ""))[:10]
        val = str(s.get("Result", "")).replace(",", "").strip()
        try:
            rows.append([day, int(float(val))])
        except ValueError:
            continue
    rows = sorted({d: v for d, v in rows if len(d) == 10}.items())
    return [list(x) for x in rows][-KEEP_SAMPLES:], station


def build(prev: dict | None = None) -> dict | None:
    prev = prev or {}
    c = County()
    try:
        c.start()
    except Exception as e:
        log.warning("county app unreachable: %s", e)
        return None
    try:
        st, trusted = statuses(c)
    except Exception as e:
        log.warning("statuses failed: %s", e)
        st, trusted = {}, False
    try:
        sample_js = c.script("CoSD_Beach_Water_CW.MainFlow.SampleBlock.mvc.js")
    except Exception as e:
        log.warning("samples script failed: %s", e)
        sample_js = ""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out_sites, got = {}, 0
    for key, cfg in SITES.items():
        old = (prev.get("sites") or {}).get(key) or {}
        site = {k: cfg[k] for k in ("name", "short", "siteId", "stationId")}
        status = st.get(cfg["siteId"]) if trusted else None
        site["status"] = status or old.get("status") or "unknown"
        site["statusChecked"] = now if status else old.get("statusChecked")
        rows = old.get("samples") or []
        if sample_js:
            try:
                fresh, station = samples(c, sample_js, cfg["siteId"])
                if station and station != cfg["stationId"]:
                    log.warning("%s: SiteId %s now returns station %s, not %s; skipping its samples",
                                key, cfg["siteId"], station, cfg["stationId"])
                elif fresh:
                    merged = dict(map(tuple, rows))
                    merged.update(dict(map(tuple, fresh)))
                    rows = [[d, merged[d]] for d in sorted(merged)][-KEEP_SAMPLES:]
                    got += 1
            except Exception as e:
                log.warning("%s samples failed: %s", key, e)
        site["samples"] = rows
        out_sites[key] = site
        log.info("%s: %s, %d samples, last %s", key, site["status"], len(rows), rows[-1] if rows else None)
    if not st and not got:
        return None
    groups = {}
    for gid, g in GROUPS.items():
        worst = max((out_sites[k]["status"] for k in g["sites"]), key=lambda s: RANK.get(s, -1))
        groups[gid] = {**g, "status": worst}
    return {"updated": now, "source": "San Diego County Beach & Bay Water Quality Program", "link": LINK,
            "threshold": THRESHOLD, "units": "Enterococcus, copies/100 mL (ddPCR)",
            "sites": out_sites, "groups": groups}


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    prev = None
    if OUT.exists():
        try:
            prev = json.loads(OUT.read_text(encoding="utf-8"))
        except Exception:
            prev = None
    data = build(prev)
    if data is None:
        log.warning("water quality: nothing fetched; keeping the last file")
        return 0
    OUT.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
    log.info("wrote %s", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
