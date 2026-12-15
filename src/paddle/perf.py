"""Paddler performance and race predictions (prone only) -> web/api/v1/paddle_perf.json.

Model, on log pace (seconds per mile), fitted by backfitting:

    log pace = a[paddler] + c[board class] + e[race edition]
    e[edition] = beta * (log miles - log 6) + gamma * tailwind_kt + u[course] + noise

  * a: paddler ability; recent races weigh more (half-life HALF_LIFE_Y years), shrunk toward the
    average paddler (prior weight TAU results), so one race says little.
  * e: how slow that day's race was for everyone: distance, wind along the course, course length
    errors. Split by regression into distance (beta), along-course wind (gamma, from race-day
    conditions where we have them) and a per-course remainder (u, shrunk).
  * "Adj" pace on a paddler page = raw pace with the distance and wind parts taken out
    (pace at 6 mi in still air).

Prediction for an upcoming edition: a + c + beta*x + gamma*forecast wind (when the race forecast
covers it, else 0) + u[course] + pc[paddler, course] (how they have gone on this race before,
shrunk) + the course's out-of-sample bias. Ranges combine the paddler's spread within the field
(tighter for those who have raced the course) with how much that race swings year to year,
sized from the backtest to hold 80% of past results (see summarize). Place: where that time range falls among the likely field's
predicted times (recent finishers of the same race and distance).

Backtest: every past result is predicted from results before that race's date only, and
compared with the naive baseline (the paddler's last raw pace x this race's miles).

    python -m src.paddle.perf            # backtest + write paddle_perf.json
"""
from __future__ import annotations

import json
import math
import statistics
import sys
from collections import defaultdict
from datetime import date

from . import course as CO
from . import results as RS

OUT = CO.ROOT / "web" / "api" / "v1" / "paddle_perf.json"
COND = CO.ROOT / "web" / "api" / "v1" / "paddle_race_conditions.json"
FCST = CO.ROOT / "web" / "api" / "v1" / "paddle_race_forecast.json"
STARTLISTS = CO.ROOT / "data" / "paddle" / "startlists.json"
REF_MI = 6.0
HALF_LIFE_Y = 2.0
TAU = 1.5            # paddler prior weight (in results)
TAU_U = 1.0          # course prior weight (in editions)
TAU_PC = 1.0         # paddler-on-this-course prior weight (in results)
K_BIAS = 5.0         # prior weight (in editions) of "no bias" in a course's edition bias
RIDGE = 1e-3         # weight of the 0 prior on beta and gamma in _regress (see there)
K_SD = 3.0           # prior weight (in editions) of the all-courses spread in a course's own spread
COVER = 0.80         # ranges are sized to hold 80% of past results, out of sample
FIELD_EDITIONS = 2   # likely field: finishers of the last N editions of the race-distance
CLASS = {"Prone stock": "stock", "Prone 14'": "14", "Prone unlimited": "unlimited", "Prone": "stock"}


# ── inputs ─────────────────────────────────────────────────────────────────────────────
def tail_kt(entry: dict | None) -> float | None:
    """Mile-weighted wind component along the course (kt; + = tailwind) from scored legs."""
    if not entry or not entry.get("legs"):
        return None
    num = den = 0.0
    for l in entry["legs"]:
        if l.get("windKt") is None or l.get("windFrom") is None or not l.get("miles"):
            continue
        toward = (l["windFrom"] + 180) % 360
        num += l["miles"] * l["windKt"] * math.cos(math.radians(toward - l["bearing"]))
        den += l["miles"]
    return round(num / den, 2) if den else None


def observations(races: dict, results: list[dict], cond: dict) -> list[dict]:
    by = {r["id"]: r for r in races["races"]}
    obs = []
    for x in results:
        r = by.get(x["race"])
        if not r or not r.get("date") or x.get("craft") not in CLASS or not x.get("time"):
            continue
        d = next((d for d in r.get("distances", []) if d["id"] == x.get("distance")), None)
        if not d or not d.get("miles"):
            continue
        try:
            secs = RS.seconds(x["time"])
        except ValueError:
            continue
        mph = d["miles"] / (secs / 3600) if secs else 0
        if not 1.0 <= mph <= 9.0:
            continue
        k = r["id"] + "|" + d["id"]
        obs.append({"p": x["paddler"], "k": k, "course": r["series"] + "|" + d["id"], "date": r["date"],
                    "miles": float(d["miles"]), "secs": secs, "y": math.log(secs / d["miles"]),
                    "cls": CLASS[x["craft"]], "tail": tail_kt((cond.get(x["race"]) or {}).get(d["id"]))})
    return obs


def _years(a: str, b: str) -> float:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days / 365.25


# ── fit ────────────────────────────────────────────────────────────────────────────────
def fit(obs: list[dict], asof: str, iters: int = 25) -> dict:
    """Fit on `obs` (all strictly before `asof` when backtesting); abilities weighted to `asof`."""
    w = [0.5 ** (max(0.0, _years(o["date"], asof)) / HALF_LIFE_Y) for o in obs]
    a = defaultdict(float)
    c = {"stock": 0.0, "14": 0.0, "unlimited": 0.0}
    e: dict[str, float] = {}
    by_k, by_p, by_c = defaultdict(list), defaultdict(list), defaultdict(list)
    for i, o in enumerate(obs):
        by_k[o["k"]].append(i)
        by_p[o["p"]].append(i)
        by_c[o["cls"]].append(i)
    # race effects lean on paddlers we know (a one-race paddler's ability is mostly guesswork)
    rel = {p: len(ix) / (len(ix) + 2.0) for p, ix in by_p.items()}
    for _ in range(iters):
        for k, ix in by_k.items():
            ws = [rel[obs[i]["p"]] for i in ix]
            e[k] = sum(wi * (obs[i]["y"] - a[obs[i]["p"]] - c[obs[i]["cls"]]) for wi, i in zip(ws, ix)) / sum(ws)
        for cl, ix in by_c.items():
            if cl != "stock":
                c[cl] = statistics.fmean(obs[i]["y"] - a[obs[i]["p"]] - e[obs[i]["k"]] for i in ix)
        for p, ix in by_p.items():
            num = sum(w[i] * (obs[i]["y"] - e[obs[i]["k"]] - c[obs[i]["cls"]]) for i in ix)
            a[p] = num / (sum(w[i] for i in ix) + TAU)
    # edition effects → distance, wind, course remainder
    eds = {}
    for k, ix in by_k.items():
        o = obs[ix[0]]
        eds[k] = {"e": e[k], "x": math.log(o["miles"] / REF_MI), "tail": o["tail"], "course": o["course"], "date": o["date"]}
    beta, gamma, lvl = _regress(list(eds.values()))
    base = statistics.fmean(lvl.values()) if lvl else 0.0
    u = defaultdict(list)
    for v in eds.values():
        s_ = v["course"].split("|")[0]
        u[v["course"]].append(v["e"] - beta * v["x"] - gamma * (v["tail"] or 0.0) - lvl.get(s_, base))
    u = {k: sum(v) / (len(v) + TAU_U) for k, v in u.items()}
    n = {p: len(ix) for p, ix in by_p.items()}
    # paddler-on-this-course: how much faster or slower they have gone on this race-distance than
    # their general level says (a course that suits them, or their usual pacing there), shrunk.
    pcs, pcw, npc = defaultdict(float), defaultdict(float), defaultdict(int)
    for i, o in enumerate(obs):
        key = (o["p"], o["course"])
        pcs[key] += w[i] * (o["y"] - a[o["p"]] - c[o["cls"]] - e[o["k"]])
        pcw[key] += w[i]
        npc[key] += 1
    pc = {key: pcs[key] / (pcw[key] + TAU_PC) for key in pcs}
    # a first-timer's level: their first race's residual, averaged (newcomers are slower than average)
    first = [min(ix, key=lambda i: obs[i]["date"]) for ix in by_p.values()]
    a_new = statistics.fmean(obs[i]["y"] - e[obs[i]["k"]] - c[obs[i]["cls"]] for i in first) if first else 0.0
    last = {}
    for p, ix in by_p.items():
        j = max(ix, key=lambda i: obs[i]["date"])
        last[p] = {"pace": obs[j]["secs"] / obs[j]["miles"], "cls": obs[j]["cls"], "date": obs[j]["date"]}
    return {"pc": pc, "npc": dict(npc), "a": dict(a), "c": c, "e": e, "eds": eds, "beta": beta, "gamma": gamma, "lvl": lvl, "base": base, "u": u, "n": n, "last": last, "a_new": a_new}


def _regress(eds: list[dict]) -> tuple[float, float, dict[str, float]]:
    """Edition effect on log-distance and tailwind with one level per race series, so distance is
    learned within series (R10 2 vs 8 mi, Hanohano 4.5 vs 9, …) and not from which races are long.
    Unknown wind counts as 0. Returns beta, gamma, {series: level}."""
    import numpy as np
    series = sorted({v["course"].split("|")[0] for v in eds})
    if len(eds) < len(series) + 3:
        return 0.0, 0.0, {}
    ix = {s_: i for i, s_ in enumerate(series)}
    X = np.zeros((len(eds), 2 + len(series)))
    y = np.zeros(len(eds))
    for r, v in enumerate(eds):
        X[r, 0], X[r, 1], X[r, 2 + ix[v["course"].split("|")[0]]] = v["x"], v["tail"] or 0.0, 1.0
        y[r] = v["e"]
    # A tiny ridge on beta and gamma only: when every edition so far is one series at one distance
    # (the early backtest years are all Catalina Classics), distance is not identified from the
    # series level and plain least squares would hand beta an arbitrary value; this keeps it at 0
    # there and barely moves it once distance does vary within series.
    lam = np.sqrt(RIDGE)
    X = np.vstack([X, np.eye(2, X.shape[1]) * lam])
    y = np.concatenate([y, np.zeros(2)])
    coef, *_ = np.linalg.lstsq(X, y, rcond=None)
    return float(coef[0]), float(coef[1]), {s_: float(coef[2 + i]) for s_, i in ix.items()}


def predict_log(m: dict, p: str | None, cls: str, course: str, miles: float, tail: float | None) -> float | None:
    """p=None: a first-timer."""
    if p is not None and p not in m["a"]:
        return None
    lvl = m["lvl"].get(course.split("|")[0], m["base"])
    return ((m["a"][p] if p is not None else m["a_new"]) + m["c"].get(cls, 0.0) + lvl + m["beta"] * math.log(miles / REF_MI)
            + m["gamma"] * (tail or 0.0) + m["u"].get(course, 0.0) + m.get("pc", {}).get((p, course), 0.0))


# ── backtest ───────────────────────────────────────────────────────────────────────────
def backtest(obs: list[dict], use_wind: bool = True) -> dict:
    """use_wind=False: as if no race-day wind were known (the usual case more than 7 days out)."""
    dates = sorted({o["date"] for o in obs})
    out = []
    for dt in dates:
        prior = [o for o in obs if o["date"] < dt]
        today = [o for o in obs if o["date"] == dt]
        if len(prior) < 200:
            continue
        m = fit(prior, dt, iters=15)
        for k in {o["k"] for o in today}:
            field = [o for o in today if o["k"] == k]
            preds = []
            for o in field:
                lp = predict_log(m, o["p"], o["cls"], o["course"], o["miles"], o["tail"] if use_wind else None)
                base = m["last"].get(o["p"])
                preds.append((o, lp, base))
            known = [(o, lp, b) for o, lp, b in preds if lp is not None]
            actual_rank = {o["p"]: i + 1 for i, o in enumerate(sorted(field, key=lambda o: o["secs"]))}
            # everyone in the field gets a predicted time; first-timers at the newcomer level
            new = lambda o2: math.exp(predict_log(m, None, o2["cls"], o2["course"], o2["miles"], o2["tail"] if use_wind else None)) * o2["miles"]
            allp = [(o2, math.exp(l2) * o2["miles"] if l2 is not None else new(o2),
                     b2["pace"] * o2["miles"] if b2 else new(o2)) for o2, l2, b2 in preds]
            for o, lp, b in known:
                pred_secs = math.exp(lp) * o["miles"]
                base_secs = b["pace"] * o["miles"]
                out.append({"k": k, "date": dt, "p": o["p"], "n": m["n"][o["p"]], "nc": m["npc"].get((o["p"], o["course"]), 0),
                            "course": o["course"], "err": math.log(o["secs"]) - math.log(pred_secs),
                            "base_err": math.log(o["secs"]) - math.log(base_secs),
                            "rank": actual_rank[o["p"]], "field": len(field), "pred_secs": pred_secs,
                            "others": [t for o2, t, _ in allp if o2 is not o], "base_rank_secs": base_secs,
                            "base_others": [t for o2, _, t in allp if o2 is not o]})
    return summarize(out)


def _q(xs, p):
    xs = sorted(xs)
    if not xs:
        return None
    k = (len(xs) - 1) * p
    lo = int(k)
    return xs[lo] + (xs[min(lo + 1, len(xs) - 1)] - xs[lo]) * (k - lo)


def _ed_stats(v: list[float], pool: float) -> tuple[float, float]:
    """A race-distance's past edition errors -> (bias, spread), both shrunk."""
    bias = sum(v) / (len(v) + K_BIAS)
    sd = math.sqrt((sum((x - bias) ** 2 for x in v) + K_SD * pool * pool) / (len(v) + K_SD))
    return bias, sd


def _band(bias, sd, il, ih, z):
    """Log-error range: this paddler's spread within the field and the race's own spread, combined."""
    return bias - math.sqrt(il * il + (z * sd) ** 2), bias + math.sqrt(ih * ih + (z * sd) ** 2)


def summarize(rows: list[dict]) -> dict:
    """Errors in % of time. Two parts, both learned out of sample (each race only from earlier ones):
      * the edition: how far the whole field ran from the model (conditions, course changes). Per
        race-distance this has a bias (some races always run faster than the model says) and a
        spread (some are steady year to year, some swing), shrunk toward all races.
      * the paddler within the field: their error less the field's median error, by what we know
        of them (raced this course before / few races <= 2 / more).
    The predicted time is corrected by the course bias; the range combines both spreads, scaled so
    80% of past results fell inside."""
    rows = sorted(rows, key=lambda r: r["date"])
    bin_ = lambda r: "course" if r.get("nc") else "few" if r["n"] <= 2 else "more"
    def place(secs, others):
        return 1 + sum(1 for s_ in others if s_ < secs)

    by_k = defaultdict(list)
    for r in rows:
        by_k[r["k"]].append(r["err"])
    med = {k: statistics.median(v) for k, v in by_k.items()}
    ed, alled = defaultdict(list), []
    PB = (0.2, 0.5, 0.8)                          # place bands by predicted position (share of field ahead)
    pband = lambda r: sum(1 for b in PB if (place(r["pred_secs"], r["others"]) - 1) / max(1, r["field"] - 1) >= b)
    hist = {"few": [], "more": [], "course": []}
    phist = {(i, c): [] for i in range(len(PB) + 1) for c in (0, 1)}   # (actual - predicted place) / field, per band and course history
    pkey = lambda r: (pband(r), 1 if r.get("nc") else 0)
    cand, pscored = [], []
    for dt in sorted({r["date"] for r in rows}):
        today = [r for r in rows if r["date"] == dt]
        pool = 1.4826 * statistics.median(abs(x) for x in alled) if len(alled) >= 20 else None
        for r in today:
            v = ed[r["course"]]
            bias, sd = _ed_stats(v, pool or 0.1)
            r["err_adj"] = r["err"] - bias
            h = hist[bin_(r)]
            if len(h) >= 150 and pool:
                cand.append((r, bias, sd, _q(h, 0.1), _q(h, 0.9)))
            ph = phist[pkey(r)]
            if len(ph) >= 100 and r["field"] >= 5:
                pscored.append((r, _q(ph, 0.1), _q(ph, 0.9)))
        for r in today:
            hist[bin_(r)].append(r["err"] - med[r["k"]])
            if r["field"] >= 5:
                phist[pkey(r)].append((r["rank"] - place(r["pred_secs"], r["others"])) / r["field"])
        for k in {r["k"] for r in today}:
            ed[today[[r["k"] for r in today].index(k)]["course"]].append(med[k])
            alled.append(med[k])
    # race-spread scale, sized separately for paddlers who have raced the course and those who have not
    def cover(z, c=cand):
        return sum(lo <= r["err"] <= hi for r, b, sd, il, ih in c for lo, hi in [_band(b, sd, il, ih, z)]) / max(1, len(c))
    grp = {g: [x for x in cand if bool(x[0].get("nc")) == (g == "course")] for g in ("course", "other")}
    zs = {g: next((z / 20 for z in range(0, 61) if cover(z / 20, c) >= COVER), 3.0) for g, c in grp.items()}
    zof = lambda r: zs["course" if r.get("nc") else "other"]
    pool = 1.4826 * statistics.median(abs(x) for x in alled)
    q = {b: {"lo": _q(v, 0.1), "hi": _q(v, 0.9)} for b, v in hist.items() if v}
    q["z"] = zs["other"]
    q["zCourse"] = zs["course"]
    q["place"] = [{"from": ([0.0] + list(PB))[i], "lo": _q(phist[i, 0] + phist[i, 1], 0.1), "hi": _q(phist[i, 0] + phist[i, 1], 0.9)}
                  for i in range(len(PB) + 1)]
    q["placeCourse"] = [{"from": ([0.0] + list(PB))[i], "lo": _q(phist[i, 1], 0.1), "hi": _q(phist[i, 1], 0.9)}
                        for i in range(len(PB) + 1) if phist[i, 1]]
    eds_out = {c: [round(x, 4) for x in _ed_stats(v, pool)] for c, v in ed.items()}
    scored_w = [_band(b, sd, il, ih, zof(r)) for r, b, sd, il, ih in cand]
    scored_c = [(r, lo, hi) for (r, *_), (lo, hi) in zip(cand, scored_w) if r.get("nc")]

    def place_range(r, lo, hi):
        p0 = place(r["pred_secs"], r["others"])
        a_ = max(1, math.floor(p0 + lo * r["field"]))
        b_ = min(r["field"], math.ceil(p0 + hi * r["field"]))
        return a_ <= r["rank"] <= b_, b_ - a_

    pct = lambda e: 100 * (math.exp(abs(e)) - 1)
    pr = [place_range(r, lo, hi) for r, lo, hi in pscored]
    rel = [abs(place(r["pred_secs"], r["others"]) - r["rank"]) / r["field"] for r in rows if r["field"] >= 5]
    rel_b = [abs(place(r["base_rank_secs"], r["base_others"]) - r["rank"]) / r["field"] for r in rows if r["field"] >= 5]
    return {
        "n": len(rows), "races": len({r["k"] for r in rows}),
        "timeErrPct": {"model": round(statistics.median(pct(r["err_adj"]) for r in rows), 1),
                       "baseline": round(statistics.median(pct(r["base_err"]) for r in rows), 1)},
        "timeErrPctMean": {"model": round(statistics.fmean(pct(r["err_adj"]) for r in rows), 1),
                           "baseline": round(statistics.fmean(pct(r["base_err"]) for r in rows), 1)},
        "coverage80": round(100 * sum(lo <= r["err"] <= hi for (r, *_), (lo, hi) in zip(cand, scored_w)) / len(cand), 1),
        "coverageN": len(cand),
        "rangePct": round(100 * (math.exp(statistics.median(hi - lo for lo, hi in scored_w)) - 1), 1),
        "courseHistory": {"n": len(scored_c),
                          "coverage80": round(100 * sum(lo <= r["err"] <= hi for r, lo, hi in scored_c) / max(1, len(scored_c)), 1),
                          "timeErrPct": round(statistics.median(pct(r["err_adj"]) for r in rows if r.get("nc")), 1)},
        "placeErr": {"model": statistics.median(abs(place(r["pred_secs"], r["others"]) - r["rank"]) for r in rows),
                     "baseline": statistics.median(abs(place(r["base_rank_secs"], r["base_others"]) - r["rank"]) for r in rows)},
        "placeErrPctField": {"model": round(100 * statistics.median(rel), 1), "baseline": round(100 * statistics.median(rel_b), 1)},
        "placeCoverage": round(100 * sum(c for c, _ in pr) / len(pr), 1),
        "placeWidth": statistics.median(w for _, w in pr),
        "q": {b: (qq if not isinstance(qq, (list, dict)) else [{k: round(v, 4) for k, v in x.items()} for x in qq] if isinstance(qq, list) else {k: round(v, 4) for k, v in qq.items()}) for b, qq in q.items()},
        "eds": eds_out, "edPool": round(pool, 4),
    }


# ── publish ────────────────────────────────────────────────────────────────────────────
def build(today: str | None = None) -> dict:
    today = today or date.today().isoformat()
    races = json.loads(CO.RACES.read_text(encoding="utf-8"))
    results = json.loads(RS.RESULTS.read_text(encoding="utf-8"))["results"]
    cond = json.loads(COND.read_text(encoding="utf-8")).get("races", {})
    try:
        fc = json.loads(FCST.read_text(encoding="utf-8")).get("races", {})
    except Exception:  # noqa: BLE001
        fc = {}
    try:
        sl = json.loads(STARTLISTS.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        sl = {}
    obs = observations(races, results, cond)
    bt = backtest(obs, use_wind=False)            # what a prediction made ahead of time knows
    btw = backtest(obs, use_wind=True)            # with race-day wind (forecast-range races)
    bt["withWind"] = {k: btw[k] for k in ("timeErrPct", "coverage80", "placeErr")}
    bt["qWind"] = btw["q"]
    m = fit(obs, today)
    ship = bt["timeErrPct"]["model"] < bt["timeErrPct"]["baseline"] and bt["placeErr"]["model"] <= bt["placeErr"]["baseline"]
    # per-result adjustment factor: raw pace / adj pace = exp(beta*x + gamma*tail)
    e_ref = statistics.fmean(v["e"] for v in m["eds"].values())
    adj = {k: round(math.exp(v["e"] - e_ref), 4) for k, v in m["eds"].items()}
    tails = {k: v["tail"] for k, v in m["eds"].items() if v["tail"] is not None}
    # upcoming editions: expected effect and likely field
    upcoming = {}
    by_course = defaultdict(list)
    for o in obs:
        by_course[o["course"]].append(o)
    for r in races["races"]:
        rd = r.get("date") or r.get("dateEst")
        if not rd or rd < today:
            continue
        for d in r.get("distances", []):
            if not d.get("miles"):
                continue
            course = r["series"] + "|" + d["id"]
            past = by_course.get(course, [])
            key = r["id"] + "|" + d["id"]
            tail = tail_kt(((fc.get(r["id"]) or {}).get(d["id"])))
            if key in sl:                         # registered (public PaddleGuru start list)
                field, extra, src = [p for p in sl[key]["known"] if p in m["a"]], sl[key]["others"], "registered"
                extra += len([p for p in sl[key]["known"] if p not in m["a"]])
                size = len(field) + extra
            else:                                 # recent finishers, scaled to a typical field
                eds = sorted({o["date"] for o in past}, reverse=True)[:FIELD_EDITIONS]
                field, extra, src = sorted({o["p"] for o in past if o["date"] in eds}), 0, "recent"
                size = round(statistics.fmean(sum(1 for o in past if o["date"] == e) for e in eds)) if eds else 0
            if not size:
                continue
            bias, sd = bt["eds"].get(course, [0.0, bt["edPool"]])
            # the latest edition of this race-distance, as it actually ran: "if it runs like <year>"
            lk = max((k for k, v in m["eds"].items() if v["course"] == course), key=lambda k: m["eds"][k]["date"], default=None)
            last = {"year": int(m["eds"][lk]["date"][:4]), "e": round(m["e"][lk], 4)} if lk else None
            hist = {p: [round(v, 4), m["npc"][(p, c_)]] for (p, c_), v in m["pc"].items() if c_ == course and p in m["a"]}
            upcoming[key] = {
                "bias": bias, "sd": sd, "hist": hist, "last": last,
                "miles": d["miles"], "base": round(m["lvl"].get(r["series"], m["base"]) + m["beta"] * math.log(d["miles"] / REF_MI) + m["u"].get(course, 0.0), 4),
                "tail": tail, "wind": round(m["gamma"] * (tail or 0.0), 4), "field": field, "newcomers": extra,
                "size": size, "fieldFrom": src}
    return {
        "about": "Prone pace model (src/paddle/perf.py). a = paddler ability (log s/mi, 0 = average), "
                 "c = board class, adj = raw/adjusted pace factor per race|distance, q = log-error 10th/90th "
                 "percentiles from the backtest, by races known (few <= 2).",
        "asof": today, "refMiles": REF_MI, "beta": round(m["beta"], 4), "gamma": round(m["gamma"], 4),

        "c": {k: round(v, 4) for k, v in m["c"].items()}, "aNew": round(m["a_new"], 4),
        "a": {p: [round(v, 4), m["n"][p], m["last"][p]["cls"]] for p, v in m["a"].items()},
        "adj": adj, "tail": tails, "upcoming": upcoming, "backtest": {k: v for k, v in bt.items() if k != "eds"}, "ship": ship,
    }


def main(argv: list[str] | None = None) -> int:
    p = build()
    OUT.write_text(json.dumps(p, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    bt = p["backtest"]
    print(json.dumps({k: bt[k] for k in bt if k != "q"}, indent=1), "\nship:", p["ship"], "beta", p["beta"], "gamma", p["gamma"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
