"""The observed-surf logger: spot resolution, height validation, time parsing,
and the row shape daily.py/obscheck expects. (src/surf/log_obs)"""
import pytest
from src.surf.log_obs import add, parse_when, HEADER


def test_resolves_break_id():
    row = add("blacks", 4, 6, "2026-12-21 08:00", "good", "owner", dry=True)
    assert row["location"] == "blacks"
    assert row["date"] == "2026-12-21" and row["time"] == "08:00"
    assert row["surf_lo_ft"] == "4" and row["surf_hi_ft"] == "6"
    assert row["surf_form"] == "good" and row["source"] == "owner"
    assert list(row.keys()) == HEADER            # exact obscheck column order


def test_resolves_beach_name():
    assert add("ocean beach", 8, 10, None, None, "owner", dry=True)["location"] == "ocean-beach"
    assert add("Torrey Pines", 3, None, None, None, "x", dry=True)["location"] == "blacks"


def test_hi_defaults_to_lo():
    r = add("swamis", 5, None, "2026-12-21", None, "owner", dry=True)
    assert r["surf_lo_ft"] == "5" and r["surf_hi_ft"] == "5"
    assert r["time"] == ""                        # date-only -> empty time


def test_unknown_spot_rejected():
    with pytest.raises(SystemExit):
        add("narnia", 3, None, None, None, "owner", dry=True)


def test_bad_heights_rejected():
    for lo, hi in ((0, None), (-2, None), (6, 4), (80, 90)):
        with pytest.raises(SystemExit):
            add("blacks", lo, hi, None, None, "owner", dry=True)


def test_bad_form_rejected():
    with pytest.raises(SystemExit):
        add("blacks", 4, 6, None, "epic", "owner", dry=True)   # not poor/fair/good


def test_decimal_height_preserved():
    assert add("blacks", 4.5, 6, None, None, "owner", dry=True)["surf_lo_ft"] == "4.5"


def test_parse_when_forms():
    assert parse_when("2026-12-21 08:00") == ("2026-12-21", "08:00")
    assert parse_when("2026-12-21") == ("2026-12-21", "")
    d, t = parse_when(None)                       # now -> both present
    assert len(d) == 10 and len(t) == 5
    with pytest.raises(SystemExit):
        parse_when("last tuesday")
