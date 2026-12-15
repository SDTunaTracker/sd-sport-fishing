"""Paddletracker search index (src/paddle/search.py)."""
from src.paddle import search


def test_index_ranks_paddlers_and_picks_next_edition(tmp_path):
    pub = {"paddlers": [{"id": "a", "name": "Amy A"}, {"id": "b", "name": "Bob B"}, {"id": "c", "name": "No Results"}],
           "results": [{"paddler": "a", "race": "loop-2025"}, {"paddler": "b", "race": "loop-2025"},
                       {"paddler": "b", "race": "loop-2026"}]}
    races = {"races": [
        {"id": "loop-2025", "series": "loop", "name": "The Loop", "year": 2025, "date": "2025-05-10", "location": {"name": "Coronado"}},
        {"id": "loop-2026", "series": "loop", "name": "The Loop", "year": 2026, "date": "2026-05-16", "location": {"name": "Coronado"}},
        {"id": "loop-2027", "series": "loop", "name": "The Loop", "year": 2027, "dateEst": "2027-05-15", "location": {"name": "Coronado"}},
    ]}
    d = search.build(pub, races, out=tmp_path / "s.json", today="2026-12-14")
    assert [p[0] for p in d["paddlers"]] == ["b", "a"]          # most results first; no-result paddlers left out
    assert d["paddlers"][0][3] == 2026
    assert d["races"] == [["loop-2027", "The Loop", "Coronado", 3, 2025]]
    assert (tmp_path / "s.json").exists()
