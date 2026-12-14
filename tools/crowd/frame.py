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
