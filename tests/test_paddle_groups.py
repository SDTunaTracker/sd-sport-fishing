"""src/paddle/groups.py + the group page wiring."""
from __future__ import annotations

import json

from src.paddle import course as CO
from src.paddle import groups as GR

PEOPLE = json.loads(GR.PEOPLE.read_text(encoding="utf-8"))
IDS = {p["id"] for p in PEOPLE["paddlers"]}


def test_low_ballers_roster_as_confirmed():
    g = next(x for x in json.loads(GR.SRC.read_text(encoding="utf-8"))["groups"] if x["id"] == "low-ballers")
    assert g["name"] == "The Low Ballers" and len(g["members"]) == 16
    assert all(m in IDS for m in g["members"])
    assert [n["name"] for n in g["noProfile"]] == ["Jon Rickwald"]
    assert "matthew-allen" in g["members"]                       # "Matt Allen"
    assert not any("marshall" in m or "augie" in m for m in g["members"])   # SUP only / no prone results


def test_check_rejects_unknown_or_duplicate_members():
    doc = {"groups": [{"id": "x", "name": "X", "members": ["nobody", "jacob-melendez", "jacob-melendez"]}]}
    errs = GR.check(doc, IDS)
    assert any("no profile 'nobody'" in e for e in errs) and any("duplicate member" in e for e in errs)
    assert GR.check({"groups": [{"id": "Bad Id", "name": "", "members": []}]}, IDS) == ["bad group id 'Bad Id'"]


def test_published_groups_match_the_source():
    pub = json.loads(GR.OUT.read_text(encoding="utf-8"))
    assert pub == GR.build()


def test_group_route_and_page():
    app = (CO.ROOT / "web/app.jsx").read_text(encoding="utf-8")
    mode = (CO.ROOT / "web/paddle-mode.jsx").read_text(encoding="utf-8")
    pp = (CO.ROOT / "web/paddle-paddlers.jsx").read_text(encoding="utf-8")
    assert "['races', 'paddlers', 'group', 'map']" in app
    assert "if (id.startsWith('group-')) return { sub: 'group', spot: id.slice(6) };" in mode
    assert "sub === 'group' ? 'paddlers'" in mode                     # Paddlers tab stays lit
    for k in ("function PpGroup(", "'Fastest'", "'Most races'", "'Most improved, ' + season + ' vs ' + prev", "No one registered yet", "'group-' + g.id"):
        assert k in pp
    # readability pass: roster = name, best race, one trend word; leaderboard and results behind taps
    assert "<span>Paddler</span><span>Best race" in pp and "<PpTrendTag yoy={s.yoy}/>" in pp
    # plain place first; "top X%" only for the front half of a field
    assert "top <= 50 ? 'top ' + top + '%' : ''" in pp and "{ppOrd(r.place)} of {r.field}<small>" in pp
    assert "<summary>Leaderboard {label}</summary>" in pp and "<summary id=\"pg-res\">Results {label} (" in pp
