"""web/app.jsx must map every prerendered landing slug back to its landing name."""
import re
from pathlib import Path

from src.generate_pages import SD_LANDINGS

APP = (Path(__file__).resolve().parents[1] / "web" / "app.jsx").read_text(encoding="utf-8")


def test_app_landing_slugs_match_generated_pages():
    block = re.search(r"const LANDING_SLUGS = \{(.*?)\};", APP, re.S).group(1)
    pairs = {a or b: slug for a, b, slug in re.findall(r"""(?:'([^']+)'|\"([^\"]+)\")\s*:\s*'([^']+)'""", block)}
    assert pairs == SD_LANDINGS
