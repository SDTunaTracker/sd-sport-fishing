#!/usr/bin/env bash
# Self-contained installer for the surfer-crowd counter on an Oracle Cloud
# Always Free Ampere (ARM64 Ubuntu) VM. Idempotent: safe to re-run.
#   bash setup_oracle.sh
set -euo pipefail

APP="$HOME/surf-crowd"
echo ">> installing system deps (sudo)…"
sudo apt-get update -y
sudo apt-get install -y python3-venv python3-pip ffmpeg libgl1 libglib2.0-0

echo ">> laying out $APP/tools/crowd…"
mkdir -p "$APP/tools/crowd" "$APP/data/crowd"
touch "$APP/tools/__init__.py"

cat > "$APP/tools/crowd/__init__.py" <<'CROWD_EOF'

CROWD_EOF

cat > "$APP/tools/crowd/config.py" <<'CROWD_EOF'
"""Per-camera config for the crowd counter.

ROI polygons are normalised (x, y in 0..1 of the frame), so they survive a
resolution change. The Oceanside "rooftop" cam is a FIXED wide view (YouTube
OYqo4dqYjh0) — the surf zone is the band of water between the beach and the
horizon, roughly the lower-middle third. These are a STARTING polygon; tune
them once against a real frame (see README: `python -m tools.crowd.run --calibrate`).
"""
from __future__ import annotations

CAMS = {
    "oceanside-pier": {
        "spot": "oceanside-pier",
        "youtube_id": "OYqo4dqYjh0",          # fixed wide west view (the rooftop cam)
        "label": "Oceanside Pier (rooftop, wide)",
        # Surf-zone polygon, normalised. Clockwise from top-left of the water band.
        # Excludes the pier deck (upper right), the dry beach (bottom), the sky.
        "roi": [(0.04, 0.46), (0.95, 0.40), (0.97, 0.62), (0.03, 0.70)],
        # light / moderate / crowded / packed lower bounds (headcount)
        "thresholds": (1, 6, 14, 26),
    },
}

# YOLO settings
MODEL = "yolov8s.pt"      # CPU-friendly "small"; swap for yolov8m on a GPU box
MIN_CONF = 0.25
BURST_FRAMES = 7          # frames per sample; median rejects transients
BURST_SPACING_S = 1.5     # seconds between burst frames

CROWD_EOF

cat > "$APP/tools/crowd/aggregate.py" <<'CROWD_EOF'
"""Pure, dependency-free logic for the surfer-crowd counter.

Everything here is deterministic and unit-tested (no OpenCV, no network),
so the parts that decide "how many surfers" and "how crowded" can be trusted
and changed without a GPU in the loop. The heavy pieces (frame grab, YOLO
detection) live in frame.py / detect.py and call into these helpers.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from statistics import median
from typing import Iterable, Sequence

# ─── Region of interest ──────────────────────────────────────────────────────
# The Oceanside "rooftop" cam is a FIXED wide view, so the surf zone is a stable
# patch of the frame. We gate detections to a normalised polygon (x,y in 0..1)
# so beachgoers, the pier deck, and the parking lot never count as surfers.


def point_in_poly(x: float, y: float, poly: Sequence[tuple[float, float]]) -> bool:
    """Ray-casting point-in-polygon. poly is a list of (x, y) in any units;
    x/y must be in the same units (here: normalised 0..1 frame coords)."""
    n = len(poly)
    if n < 3:
        return False
    inside = False
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y):
            x_cross = (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi
            if x < x_cross:
                inside = not inside
        j = i
    return inside


def in_surf_zone(det: dict, roi: Sequence[tuple[float, float]]) -> bool:
    """det has normalised cx, cy (box centre). We test the box's *bottom
    centre* (cx, by) — a surfer's board/feet sit at the waterline, which is a
    more stable anchor than the box centre when the swell bobs them up/down."""
    cx = det["cx"]
    by = det.get("by", det["cy"])
    return point_in_poly(cx, by, roi)


# ─── Per-frame count ─────────────────────────────────────────────────────────


def count_in_frame(
    dets: Iterable[dict],
    roi: Sequence[tuple[float, float]],
    *,
    min_conf: float = 0.25,
    classes=("person", "surfboard"),
) -> int:
    """Count surf-zone detections in one frame.

    A detection is {cls, conf, cx, cy, by}. We keep person/surfboard class
    hits above min_conf whose waterline point is inside the ROI. Person and
    surfboard overlap heavily (a surfer is both), so we count *persons* and use
    surfboards only to rescue a person the detector missed but whose board it
    saw — handled by the caller via de-dup; here we simply count persons in-ROI,
    which is the lineup headcount.
    """
    persons = 0
    for d in dets:
        if d.get("conf", 0) < min_conf:
            continue
        if d.get("cls") != "person":
            continue
        if in_surf_zone(d, roi):
            persons += 1
    return persons


# ─── Temporal smoothing ──────────────────────────────────────────────────────
# A single frame is noisy: a duck-dive, whitewater, or a gull can drop or add a
# head. We sample a burst of frames and take the median, which rejects both the
# transient miss and the transient false-positive.


def smooth_count(frame_counts: Sequence[int]) -> int:
    counts = [c for c in frame_counts if c is not None]
    if not counts:
        return 0
    return int(round(median(counts)))


# ─── Crowd level ─────────────────────────────────────────────────────────────
# Headcount is the honest number; a bucket is what people actually want ("is it
# worth driving to?"). Thresholds are per-break because a wide beachbreak holds
# more bodies before it feels crowded than a single peak.

CROWD_LEVELS = ("empty", "light", "moderate", "crowded", "packed")


def crowd_level(count: int, thresholds=(1, 6, 14, 26)) -> str:
    """Map a headcount to a label. thresholds = (light, moderate, crowded,
    packed) lower bounds. Default tuned for a wide Oceanside beachbreak view."""
    lo_light, lo_mod, lo_crowd, lo_pack = thresholds
    if count < lo_light:
        return "empty"
    if count < lo_mod:
        return "light"
    if count < lo_crowd:
        return "moderate"
    if count < lo_pack:
        return "crowded"
    return "packed"


# ─── Time series storage ─────────────────────────────────────────────────────
# Append-only JSON Lines: one record per sample. Cheap, git-friendly, and easy
# to roll up into hourly/daily crowd curves (the "typical crowd by hour" feature
# that mirrors sum-surfers / Surfline's crowd graph).


def make_record(spot: str, ts_iso: str, count: int, *, frames: int, conf_mean: float,
                thresholds=(1, 6, 14, 26)) -> dict:
    return {
        "spot": spot,
        "t": ts_iso,
        "surfers": count,
        "level": crowd_level(count, thresholds),
        "frames": frames,
        "confMean": round(conf_mean, 3),
    }


def append_record(path: str | Path, record: dict) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, separators=(",", ":")) + "\n")


def hourly_profile(records: Iterable[dict]) -> dict[int, float]:
    """Average surfer count by local hour-of-day across all records — the
    'typical crowd' curve. Expects each record's 't' to be an ISO string whose
    hour field is already local (the runner writes local time)."""
    buckets: dict[int, list[int]] = {}
    for r in records:
        try:
            hh = int(str(r["t"])[11:13])
        except (ValueError, KeyError, IndexError):
            continue
        buckets.setdefault(hh, []).append(int(r.get("surfers", 0)))
    return {h: round(sum(v) / len(v), 1) for h, v in sorted(buckets.items()) if v}

CROWD_EOF

cat > "$APP/tools/crowd/frame.py" <<'CROWD_EOF'
"""Grab still frames from a YouTube live stream.

The Oceanside cams are YouTube live streams, so (unlike the Skyline/HDOnTap
still-image embeds) we can pull real video frames. This uses yt-dlp to resolve
the live HLS URL and OpenCV to decode a frame — both heavy deps, imported
lazily so the pure logic in aggregate.py stays importable without them.

Dependencies (install on the box that runs this, NOT in the web pipeline):
    pip install yt-dlp opencv-python-headless

Note on terms of use: this pulls frames from a third-party YouTube channel's
live stream for personal, non-commercial analytics. That is a grey area under
YouTube's ToS (which discourage downloading outside the API). Keep the sample
rate low (a burst every ~15 min is plenty for a crowd curve), cache nothing of
the video itself, and store only derived counts. If the operator objects, stop.
"""
from __future__ import annotations

import time
from typing import Iterator


def _hls_url(youtube_id: str) -> str:
    """Resolve the current live HLS manifest URL for a YouTube video id."""
    import yt_dlp  # lazy

    url = f"https://www.youtube.com/watch?v={youtube_id}"
    opts = {"quiet": True, "no_warnings": True, "format": "best[height<=720]"}
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info.get("is_live"):
        raise RuntimeError(f"{youtube_id} is not live right now")
    return info["url"]


def grab_burst(youtube_id: str, n: int, spacing_s: float):
    """Yield n decoded BGR frames (numpy arrays) spaced spacing_s apart.

    Opens the HLS stream once and reads frames over time so each sample sees a
    slightly different instant (surfers move, whitewater clears) — that temporal
    spread is what makes the median in smooth_count meaningful.
    """
    import cv2  # lazy

    manifest = _hls_url(youtube_id)
    cap = cv2.VideoCapture(manifest)
    try:
        got = 0
        while got < n:
            ok, frame = cap.read()
            if not ok:
                break
            yield frame
            got += 1
            if got < n:
                time.sleep(spacing_s)
                # drop buffered frames so the next read is "now", not backlog
                for _ in range(int(spacing_s * 15)):
                    cap.grab()
    finally:
        cap.release()

CROWD_EOF

cat > "$APP/tools/crowd/detect.py" <<'CROWD_EOF'
"""YOLO person/surfboard detection on a frame.

Lazy-imports ultralytics so aggregate.py (pure logic) stays dependency-free.
Returns normalised detections {cls, conf, cx, cy, by} that feed the ROI gate
and counter in aggregate.py.

Dependencies (install on the runner box, not the web pipeline):
    pip install ultralytics            # pulls torch; CPU is fine for yolov8s
"""
from __future__ import annotations

from functools import lru_cache
from typing import List

_WANTED = {0: "person", 37: "surfboard"}  # COCO class ids


@lru_cache(maxsize=2)
def _model(weights: str):
    from ultralytics import YOLO  # lazy

    return YOLO(weights)


def detect(frame, weights: str = "yolov8s.pt", min_conf: float = 0.25) -> List[dict]:
    """Run detection on one BGR frame; return normalised detections.

    cx, cy = box centre (0..1); by = box bottom (0..1), the waterline anchor.
    """
    model = _model(weights)
    h, w = frame.shape[:2]
    res = model.predict(frame, conf=min_conf, verbose=False)[0]
    out: list[dict] = []
    for b in res.boxes:
        cls_id = int(b.cls[0])
        if cls_id not in _WANTED:
            continue
        x1, y1, x2, y2 = (float(v) for v in b.xyxy[0])
        out.append({
            "cls": _WANTED[cls_id],
            "conf": float(b.conf[0]),
            "cx": (x1 + x2) / 2 / w,
            "cy": (y1 + y2) / 2 / h,
            "by": y2 / h,
        })
    return out

CROWD_EOF

cat > "$APP/tools/crowd/run.py" <<'CROWD_EOF'
"""Orchestrator: grab a burst → detect → gate to ROI → smooth → store.

Run this on a box that has the CV deps and can reach YouTube (a laptop, a small
VPS, a Raspberry Pi with a Coral, or Colab). It does NOT belong in the web
scrape pipeline. Schedule it every ~15 min during daylight via cron.

    python -m tools.crowd.run --spot oceanside-pier
    python -m tools.crowd.run --spot oceanside-pier --calibrate   # save a frame to tune the ROI
"""
from __future__ import annotations

import argparse
import datetime as dt
from pathlib import Path
from statistics import mean

from . import config
from .aggregate import count_in_frame, smooth_count, make_record, append_record

OUT = Path(__file__).resolve().parents[2] / "data" / "crowd"


def sample(spot: str) -> dict:
    from . import frame as framer      # lazy (heavy deps)
    from . import detect as detector

    cam = config.CAMS[spot]
    counts, confs = [], []
    for fr in framer.grab_burst(cam["youtube_id"], config.BURST_FRAMES, config.BURST_SPACING_S):
        dets = detector.detect(fr, config.MODEL, config.MIN_CONF)
        counts.append(count_in_frame(dets, cam["roi"], min_conf=config.MIN_CONF))
        confs += [d["conf"] for d in dets if d["cls"] == "person"]
    n = smooth_count(counts)
    ts = dt.datetime.now().astimezone().replace(microsecond=0).isoformat()
    return make_record(spot, ts, n, frames=len(counts),
                       conf_mean=(mean(confs) if confs else 0.0),
                       thresholds=cam["thresholds"])


def calibrate(spot: str) -> None:
    """Save one frame with the current ROI drawn on it, to tune the polygon."""
    import cv2  # lazy
    import numpy as np
    from . import frame as framer

    cam = config.CAMS[spot]
    fr = next(framer.grab_burst(cam["youtube_id"], 1, 0))
    h, w = fr.shape[:2]
    pts = np.array([[int(x * w), int(y * h)] for x, y in cam["roi"]], dtype="int32")
    cv2.polylines(fr, [pts], True, (0, 255, 255), 2)
    out = OUT / f"{spot}-calibrate.jpg"
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), fr)
    print(f"wrote {out} — adjust config.CAMS['{spot}']['roi'] until the polygon hugs the surf zone")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--spot", default="oceanside-pier", choices=list(config.CAMS))
    ap.add_argument("--calibrate", action="store_true")
    a = ap.parse_args()
    if a.calibrate:
        calibrate(a.spot)
        return
    rec = sample(a.spot)
    append_record(OUT / f"{a.spot}.jsonl", rec)
    print(rec)


if __name__ == "__main__":
    main()

CROWD_EOF


echo ">> python venv + deps (this pulls torch; a few minutes on first run)…"
python3 -m venv "$APP/venv"
"$APP/venv/bin/pip" install --quiet --upgrade pip
"$APP/venv/bin/pip" install --quiet yt-dlp opencv-python-headless ultralytics

echo ">> wrapper…"
cat > "$APP/sample.sh" <<WRAP
#!/usr/bin/env bash
cd "$APP"
exec "$APP/venv/bin/python" -m tools.crowd.run --spot oceanside-pier
WRAP
chmod +x "$APP/sample.sh"

echo ">> cron: every 15 min, 14:00–02:00 UTC (~6am–6pm Pacific)…"
LINE="*/15 14-23,0-2 * * * $APP/sample.sh >> $APP/data/crowd/run.log 2>&1"
( crontab -l 2>/dev/null | grep -v "$APP/sample.sh" ; echo "$LINE" ) | crontab -

echo ""
echo "DONE. Next:"
echo "  1) Calibrate the surf-zone box once:"
echo "       $APP/venv/bin/python -m tools.crowd.run --spot oceanside-pier --calibrate"
echo "     then scp \$APP/data/crowd/oceanside-pier-calibrate.jpg to your laptop, look at it,"
echo "     and edit the roi polygon in $APP/tools/crowd/config.py until the yellow box hugs the water."
echo "  2) One manual sample to check it works:"
echo "       $APP/sample.sh"
echo "  3) Data accumulates in $APP/data/crowd/oceanside-pier.jsonl"
