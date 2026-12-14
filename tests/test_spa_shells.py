"""Each SPA sitemap route gets a shell with its own head, and _redirects serves it."""
import re
from pathlib import Path

from src.spa_shells import routes, shell_html

WEB = Path(__file__).resolve().parents[1] / "web"


def test_shell_head_is_route_specific():
    index = (WEB / "index.html").read_text(encoding="utf-8")
    s = shell_html(index, "/sd/tripplanner", "Trip Planner & Co | Tunatracker", 'A "desc"')
    assert "<title>Trip Planner &amp; Co | Tunatracker</title>" in s
    assert '<link rel="canonical" href="https://thetunatracker.com/sd/tripplanner"' in s
    assert 'content="A &quot;desc&quot;"' in s
    assert 'id="jld-org"' not in s and 'id="jld-site"' not in s
    assert s.count("<title>") == 1


def test_every_static_shell_route_is_rewritten_to_its_shell():
    rules = [l.split() for l in (WEB / "_redirects").read_text().splitlines()
             if l.strip() and not l.startswith("#")]
    first = {}
    for r in rules:
        first.setdefault(r[0], r[1])
    for path in routes(WEB):
        if path.count("/") <= 3:     # spots/races go through the splat rules
            assert first.get(path) == f"/shell{path}/", path
    # The splat rules must precede the /sd/paddle/* catch-all.
    order = [r[0] for r in rules]
    assert order.index("/sd/paddle/spot/*") < order.index("/sd/paddle/*")
    assert order.index("/sd/paddle/races/*") < order.index("/sd/paddle/*")


def test_routes_cover_paddle_spots_and_races():
    r = routes(WEB)
    assert any(p.startswith("/sd/paddle/spot/") for p in r)
    assert any(p.startswith("/sd/paddle/races/") for p in r)
    assert all(re.fullmatch(r"/[a-z0-9/_-]+", p) for p in r), [p for p in r if not re.fullmatch(r"/[a-z0-9/_-]+", p)]


def test_paddle_shells_leave_out_the_fishing_scripts():
    import re
    from src import spa_shells as S
    web = Path(__file__).resolve().parents[1] / "web"
    index = (web / "index.html").read_text(encoding="utf-8")
    srcs = lambda s: {m.split("?")[0] for m in re.findall(r'<script[^>]*\ssrc="([^"]+)"', s)}
    assert set(S.PADDLE_SKIP) <= srcs(index)                       # every skipped script still exists
    paddle = S.shell_html(index, "/sd/paddle/map", "t", "d")
    other = S.shell_html(index, "/sd/tripplanner", "t", "d")
    assert not set(S.PADDLE_SKIP) & srcs(paddle) and "window.__PT_LITE = 1" in paddle
    for keep in ("dist/app.js", "dist/paddle.js", "dist/paddle-map.js", "dist/paddle-races.js", "dist/paddle-paddlers.js",
                 "dist/paddle-mode.js", "dist/filterbar.js", "dist/tweaks-panel.js", "dist/settings.js", "dist/spotview.js"):
        assert keep in srcs(paddle)
    assert srcs(other) == srcs(index) and "__PT_LITE = 1" not in other
    app = (web / "app.jsx").read_text(encoding="utf-8")
    assert "window.__PT_LITE && !/^\\/sd\\/paddle" in app            # leaving Paddletracker reloads the full app
