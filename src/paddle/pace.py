"""Prone pace per race distance, from past results: sets `paceMph` on each distance in
web/api/v1/paddle_races.json (the forecast and race-day conditions time each leg with it).

    paceMph = 25th percentile of prone finishing speeds (distance / finish time) for that race and distance
    fallback  → median of the series' own values for the same distance id across years
              → median of all the series' values
              → defaults.paceMph (4.5)

    python -m src.paddle.pace          # recompute and save
"""
from __future__ import annotations

import json
import statistics
import sys

from . import course as CO
from . import results as RS

MIN_FINISHERS = 3


def p25(xs: list[float]) -> float:
    xs = sorted(xs)
    if len(xs) == 1:
        return xs[0]
    k = (len(xs) - 1) * 0.25
    lo = int(k)
    hi = min(lo + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)


def speeds(races: dict, results: list[dict]) -> dict[tuple[str, str], list[float]]:
    """(race id, distance id) → prone finishing speeds in mph."""
    miles = {(r["id"], d["id"]): d.get("miles") for r in races["races"] for d in r.get("distances", [])}
    out: dict[tuple[str, str], list[float]] = {}
    for x in results:
        if x.get("craft") not in RS.PRONE or not x.get("time"):
            continue
        mi = miles.get((x["race"], x.get("distance")))
        if not mi:
            continue
        try:
            h = RS.seconds(x["time"]) / 3600
        except ValueError:
            continue
        if h <= 0:
            continue
        mph = mi / h
        if 1.0 <= mph <= 9.0:   # drops typos and wrong-distance rows
            out.setdefault((x["race"], x["distance"]), []).append(mph)
    return out


def apply(races: dict, results: list[dict]) -> dict:
    """Set paceMph on every distance; returns counts by where the value came from."""
    sp = speeds(races, results)
    own = {k: round(p25(v), 2) for k, v in sp.items() if len(v) >= MIN_FINISHERS}
    by_sd: dict[tuple[str, str], list[float]] = {}
    by_s: dict[str, list[float]] = {}
    series = {r["id"]: r["series"] for r in races["races"]}
    for (rid, did), v in own.items():
        by_sd.setdefault((series[rid], did), []).append(v)
        by_s.setdefault(series[rid], []).append(v)
    default = float((races.get("defaults") or {}).get("paceMph") or 4.5)
    n = {"race": 0, "series": 0, "default": 0}
    for r in races["races"]:
        for d in r.get("distances", []):
            k = (r["id"], d["id"])
            if k in own:
                d["paceMph"], src = own[k], "race"
            elif (r["series"], d["id"]) in by_sd:
                d["paceMph"], src = round(statistics.median(by_sd[(r["series"], d["id"])]), 2), "series"
            elif r["series"] in by_s:
                d["paceMph"], src = round(statistics.median(by_s[r["series"]]), 2), "series"
            else:
                d["paceMph"], src = default, "default"
            n[src] += 1
    return n


def main(argv: list[str] | None = None) -> int:
    races = json.loads(CO.RACES.read_text(encoding="utf-8"))
    results = json.loads(RS.RESULTS.read_text(encoding="utf-8"))["results"]
    n = apply(races, results)
    CO.RACES.write_text(json.dumps(races, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
