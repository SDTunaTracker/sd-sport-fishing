# Surfer-crowd counter (prototype)

Counts how many people are **surfing** at a break by running object detection on
the break's live cam, gating hits to the surf-zone, smoothing over a burst of
frames, and logging a headcount + crowd level over time. The logged series rolls
up into a "typical crowd by hour" curve (like sum-surfers / Surfline's crowd
graph).

**Status:** prototype. The pure counting/aggregation logic is unit-tested
(`tests/test_crowd.py`). The CV + frame-grab steps need a box with the deps and
YouTube access — they do **not** run in the web scrape pipeline or GitHub Actions.

## Why Oceanside works
The Oceanside "rooftop" cam (`oceanside-rooftop`, YouTube `OYqo4dqYjh0`) is a
**fixed, wide view** streamed on YouTube. Two things that matter:
- **YouTube = real video frames** (via yt-dlp + OpenCV), unlike the Skyline /
  HDOnTap still-image embeds on other breaks.
- **Fixed framing = a stable ROI** — the surf zone is always the same patch of
  pixels, so a single normalised polygon gates out the pier, beach, and lot.
  (The `oceanside-rooftop-rotating` cam pans, so it's a poor fit without
  per-position ROIs — stick to the fixed one.)

## Pipeline
```
run.py  ──grab_burst (frame.py, yt-dlp+cv2)──►  N frames
        ──detect (detect.py, ultralytics YOLOv8)──►  person/surfboard boxes
        ──in_surf_zone + count_in_frame (aggregate.py)──►  per-frame count
        ──smooth_count (median)──►  one headcount
        ──make_record + append_record──►  data/crowd/<spot>.jsonl
```

## Setup (on the runner box, not the web pipeline)
```bash
pip install yt-dlp opencv-python-headless ultralytics   # ultralytics pulls torch; CPU ok for yolov8s
python -m tools.crowd.run --spot oceanside-pier --calibrate   # saves a frame with the ROI drawn; tune config.CAMS[...]['roi']
python -m tools.crowd.run --spot oceanside-pier               # one sample -> data/crowd/oceanside-pier.jsonl
```
Then cron it, daylight only, e.g. every 15 min:
```
*/15 14-02 * * *  cd /path/to/repo && python -m tools.crowd.run --spot oceanside-pier
```
(14–02 UTC ≈ 6am–6pm Pacific.)

## Accuracy expectations (honest)
Open-source builds of this (sum-surfers, crowdfactor) and Surfline's own Smart
Cams show it's workable but noisy. Expect:
- **Good** at the relative/temporal signal — "busier at 8am than 2pm", "weekends
  vs weekdays" — which is what a crowd curve needs.
- **Rough** on exact counts: distant/small heads get missed, whitewater and
  glare cause misses, and a person *sitting* on a board vs paddling both count as
  "person" (fine for crowd, not for "actively riding"). The median-over-burst
  smoothing and the ROI gate cut the worst of it.
- Tuning levers: ROI polygon, `MIN_CONF`, `BURST_FRAMES`, model size
  (`yolov8s`→`yolov8m` on a GPU), and the per-break `thresholds`.

## Terms of use
Pulls frames from a third-party YouTube channel's live stream for personal,
non-commercial analytics — a grey area under YouTube's ToS. Keep the sample rate
low, store only derived counts (never the video), and stop if the operator
objects. The counts are an estimate, not a headcount of record.

## Wiring into the site (later)
`data/crowd/<spot>.jsonl` → a small exporter → `web/api/v1/crowd.json` (current
level + hourly profile per spot) → a "Crowd" tile on the break page next to the
surf-height graph. Not built yet — left until the counts prove reliable on a few
weeks of real frames.
