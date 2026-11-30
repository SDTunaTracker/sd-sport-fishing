"""Division strings -> {gender, board, age} on every prone result (data/paddle/paddle_results.json `div`).

Races name divisions differently ("Unlimited Men", "Prone 14' Men", "12' Prone \"stock\" Men",
"Kapuna Men", "Women", "Unlimited Prone"). This reads three things and never guesses:

  gender  "men" | "women" | None   words men/men's/male/boys vs women/women's/female/girls/ladies;
                                   for PaddleGuru results, the entry's own gender field
  board   "stock" | "14" | "unlimited" | None
                                   stock/12'/12'6"/rescue board → stock; 14'/14ft/14 prone → 14;
                                   unlimited/UL/14+ → unlimited; else the result's craft class;
                                   "Prone" alone (class not given) → None
  age     the race's own age group: PaddleGuru's age-group for that entry ("19-49", "50+"), a band
          named in the division ("40-49", "Masters", "Kapuna"), "open" when the division says Open,
          or "none" when the race had no age split (Catalina Classic, Waterman site, PaddleGuru
          entries without an age group)

Rival rule (web/paddle-paddlers.jsx ppComparable): two results at the same race and distance are
comparable only when gender, board AND age are all known and equal. So an age-group entry never
meets an open entry, and nothing is compared across genders or boards. Results with unknown gender
or board are left out of rival comparisons and best-race percentiles.

    python -m src.paddle.divisions            # (re)write div on every result, print the audit table
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter

from . import results as RS
from .sources import CACHE, paddleguru as PG

BOARDS = {"Prone stock": "stock", "Prone 14'": "14", "Prone unlimited": "unlimited"}


def parse(division: str | None, craft: str | None = None) -> dict:
    s = (division or "").lower().replace("’", "'")
    g = None
    if re.search(r"\b(women|women's|womens|female|girls|ladies|wahine)\b", s):
        g = "women"
    elif re.search(r"\b(men|men's|mens|male|boys|kane)\b", s):
        g = "men"
    b = None
    if re.search(r"\bunlimited\b|\bul\b|14\s*\+|over 14", s):
        b = "unlimited"
    elif re.search(r"\b14\s*('|ft|foot|feet)|\b14 prone\b|\bfourteen\b", s):
        b = "14"
    elif re.search(r"\bstock\b|\b12\s*('|ft)|12'6|rescue board", s):
        b = "stock"
    else:
        b = BOARDS.get(craft or "")
    a = None
    m = re.search(r"\b(\d{2})\s*[-–]\s*(\d{2})\b", s)
    if m:
        a = f"{int(m.group(1))}-{int(m.group(2))}"
    elif [x for x in re.findall(r"\b(\d{2})\s*\+", s) if int(x) >= 18]:      # "14+" is a board size, not an age
        a = [x for x in re.findall(r"\b(\d{2})\s*\+", s) if int(x) >= 18][0] + "+"
    elif re.search(r"\bkapuna|kupuna\b", s):
        a = "kapuna"
    elif re.search(r"\bmasters?\b", s):
        a = "masters"
    elif re.search(r"\bopen\b", s):
        a = "open"
    return {"gender": g, "board": b, "age": a}


def _age_key(ag: dict | None) -> str | None:
    if not ag:
        return None
    lo, hi = ag.get("min-age"), ag.get("max-age")
    if lo is not None and hi is not None:
        return f"{lo}+" if hi >= 99 else f"{lo}-{hi}"
    return (ag.get("name") or "").strip().lower() or None


def pg_entries(url: str) -> dict[str, dict]:
    """slug(name) → {gender, age} from a cached PaddleGuru results page (no network)."""
    import hashlib
    f = CACHE / (hashlib.sha1(url.encode()).hexdigest()[:20] + ".html")
    if not f.exists():
        return {}
    ps = PG.state(f.read_text(encoding="utf-8")).get("page-state") or {}
    out = {}
    for block in (ps.get("startlist") or {}).values():
        for e in (block or {}).get("entries") or []:
            names = [a.get("full-name") for a in e.get("athletes") or [] if a.get("full-name")]
            if len(names) != 1:
                continue
            dv = e.get("division") or {}
            g = {"male": "men", "female": "women"}.get((dv.get("gender") or "").lower())
            out.setdefault(RS.slug(" ".join(names[0].split())), []).append(
                {"gender": g, "age": _age_key(dv.get("age-group")), "cat": (dv.get("category") or {}).get("name")})
    return out


def classify(rows: list[dict]) -> Counter:
    """Set row['div'] on prone rows. Returns counts of what was filled from where."""
    n = Counter()
    pages: dict[str, dict] = {}
    for x in rows:
        if x.get("craft") not in RS.PRONE:
            continue
        d = parse(x.get("division"), x.get("craft"))
        src = x.get("source") or ""
        if "paddleguru.com" in src:
            if src not in pages:
                pages[src] = pg_entries(src)
            hits = pages[src].get(x["paddler"]) or []
            # several entries under one name at one race (two distances): take the one whose gender/board fits
            hit = next((h for h in hits if parse(h["cat"], x.get("craft"))["board"] == d["board"]), hits[0] if hits else None)
            if hit:
                if d["gender"] is None and hit["gender"]:
                    d["gender"] = hit["gender"]; n["gender from PaddleGuru"] += 1
                elif d["gender"] and hit["gender"] and d["gender"] != hit["gender"]:
                    d["gender"] = None; n["gender conflict → unknown"] += 1
                if d["age"] is None:
                    d["age"] = hit["age"] or "none"
                    n["age from PaddleGuru" if hit["age"] else "age none (PaddleGuru, no age group)"] += 1
            else:
                n["PaddleGuru entry not found"] += 1
                if d["age"] is None:
                    d["age"] = None                    # can't tell: excluded from age matching
        elif d["age"] is None:
            d["age"] = "none"; n["age none (race has no age groups)"] += 1
        x["div"] = d
        n["unknown gender/board"] += d["gender"] is None or d["board"] is None
        n["unknown age"] += d["age"] is None
        n["prone results"] += 1
    return n


def audit(rows: list[dict]) -> list[tuple]:
    c = Counter((x.get("division") or "", x.get("craft"), (x.get("div") or {}).get("gender"), (x.get("div") or {}).get("board"))
                for x in rows if x.get("craft") in RS.PRONE)
    return sorted(((n,) + k for k, n in c.items()), key=lambda t: -t[0])


def main(argv: list[str] | None = None) -> int:
    doc = json.loads(RS.RESULTS.read_text(encoding="utf-8"))
    n = classify(doc["results"])
    RS._save(RS.RESULTS, doc)
    print("| n | division | craft | gender | board |\n|---|---|---|---|---|")
    for cnt, dv, cr, g, b in audit(doc["results"]):
        print(f"| {cnt} | {dv} | {cr} | {g or '—'} | {b or '—'} |")
    print(dict(n))
    return 0


if __name__ == "__main__":
    sys.exit(main())
