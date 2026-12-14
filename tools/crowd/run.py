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
