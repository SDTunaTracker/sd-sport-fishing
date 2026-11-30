"""Paddler groups -> web/api/v1/paddle_groups.json (data/paddle/groups.json, checked against profiles).

A group is an id, a name and member profile ids; `noProfile` lists people with no prone result yet
(shown on the roster as "no results"). Every member id must exist in paddle_people.json.

    python -m src.paddle.groups
"""
from __future__ import annotations

import json
import re
import sys

from . import course as CO

SRC = CO.ROOT / "data" / "paddle" / "groups.json"
OUT = CO.ROOT / "web" / "api" / "v1" / "paddle_groups.json"
PEOPLE = CO.ROOT / "web" / "api" / "v1" / "paddle_people.json"


def check(doc: dict, ids: set[str]) -> list[str]:
    errs, seen = [], set()
    for g in doc.get("groups", []):
        if not re.fullmatch(r"[a-z0-9-]+", g.get("id") or ""):
            errs.append(f"bad group id {g.get('id')!r}")
        if g["id"] in seen:
            errs.append(f"duplicate group {g['id']}")
        seen.add(g["id"])
        for m in g.get("members", []):
            if m not in ids:
                errs.append(f"{g['id']}: no profile {m!r}")
        if len(set(g.get("members", []))) != len(g.get("members", [])):
            errs.append(f"{g['id']}: duplicate member")
    return errs


def build() -> dict:
    doc = json.loads(SRC.read_text(encoding="utf-8"))
    ids = {p["id"] for p in json.loads(PEOPLE.read_text(encoding="utf-8"))["paddlers"]}
    errs = check(doc, ids)
    if errs:
        raise SystemExit("groups: " + "; ".join(errs))
    return {"groups": [{k: g[k] for k in ("id", "name", "members", "noProfile") if k in g} for g in doc["groups"]]}


def main(argv: list[str] | None = None) -> int:
    out = build()
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print({g["id"]: len(g["members"]) for g in out["groups"]})
    return 0


if __name__ == "__main__":
    sys.exit(main())
