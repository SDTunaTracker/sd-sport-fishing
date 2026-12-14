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
