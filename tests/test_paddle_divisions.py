"""src/paddle/divisions.py: division strings → gender, board, age; never guess."""
from __future__ import annotations

import json

import pytest

from src.paddle import divisions as DV
from src.paddle import results as RS


@pytest.mark.parametrize("division,craft,gender,board,age", [
    ("Unlimited Men", "Prone unlimited", "men", "unlimited", None),
    ("Prone 14' Men", "Prone 14'", "men", "14", None),
    ("12' Prone \"stock\" Men", "Prone stock", "men", "stock", None),
    ("Women 12' Prone \"stock\"", "Prone stock", "women", "stock", None),
    ("Stock Men's", "Prone stock", "men", "stock", None),
    ("Prone UL Men", "Prone unlimited", "men", "unlimited", None),
    ("Prone Unlimited 14+ Men", "Prone unlimited", "men", "unlimited", None),
    ("Prone 12'6\" Women", "Prone stock", "women", "stock", None),
    ("Rescue Board/Stock Men", "Prone stock", "men", "stock", None),
    ("Prone 14ft Division Men", "Prone 14'", "men", "14", None),
    ("14 prone Men", "Prone 14'", "men", "14", None),
    ("Men 14' 40-49", "Prone 14'", "men", "14", "40-49"),
    ("Stock 40+ Masters", "Prone stock", None, "stock", "40+"),
    ("Prone Open Men", "Prone", "men", None, "open"),              # class not given: board unknown
    ("Kapuna Men", "Prone", "men", None, "kapuna"),
    ("Women", "Prone", "women", None, None),
    ("Unlimited Prone", "Prone unlimited", None, "unlimited", None),   # no gender in the name: unknown
    ("Open", "Prone", None, None, "open"),
])
def test_parse(division, craft, gender, board, age):
    assert DV.parse(division, craft) == {"gender": gender, "board": board, "age": age}


def test_women_is_not_read_as_men():
    assert DV.parse("Women Prone", "Prone")["gender"] == "women"
    assert DV.parse("Men's", "Prone")["gender"] == "men"


def test_age_key_from_paddleguru_age_group():
    assert DV._age_key({"name": "Under 50", "min-age": 19, "max-age": 49}) == "19-49"
    assert DV._age_key({"name": "Over 50", "min-age": 50, "max-age": 100}) == "50+"
    assert DV._age_key(None) is None


def test_every_prone_result_has_div_and_unknowns_are_left_unknown():
    rows = [r for r in json.loads(RS.RESULTS.read_text(encoding="utf-8"))["results"] if r.get("craft") in RS.PRONE]
    assert rows and all("div" in r for r in rows)
    for r in rows:
        d = r["div"]
        assert d["gender"] in ("men", "women", None) and d["board"] in ("stock", "14", "unlimited", None)
        if r["craft"] == "Prone" and not any(w in (r.get("division") or "").lower() for w in ("stock", "14", "unlimited", "12'", " ul")):
            assert d["board"] is None                                   # never guessed from nothing
