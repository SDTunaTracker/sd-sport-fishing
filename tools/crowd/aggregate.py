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
