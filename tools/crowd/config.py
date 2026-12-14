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
