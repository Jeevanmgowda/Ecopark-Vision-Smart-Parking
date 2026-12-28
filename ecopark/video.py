"""Read what calibration and dataset jobs need from a recording, one frame at a time."""
import os
import time

import cv2
import numpy as np

from .camera import pklot_lots


def probe(path):
    cap = cv2.VideoCapture(str(path))
    try:
        ok, frame = cap.read()
        if not ok:
            raise ValueError("Cannot decode this video.")
        fps = cap.get(cv2.CAP_PROP_FPS) or 0
        fps = fps if 0 < fps < 1000 else 25.0
        n = int(max(0, cap.get(cv2.CAP_PROP_FRAME_COUNT)))
        return {"width": frame.shape[1], "height": frame.shape[0], "fps": round(fps, 3), "frames": n,
                "duration": round(n / fps, 2)}
    finally:
        cap.release()


def quality(frame):
    """Higher is better: sharp, and neither black nor burnt out."""
    small = cv2.cvtColor(cv2.resize(frame, (480, 270), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    clipped = float(((small < 8) | (small > 247)).mean())
    contrast = float(small.std())
    return float(np.log1p(cv2.Laplacian(small, cv2.CV_32F).var())) * (1 - clipped) * min(1.0, contrast / 25)


def frames_at(path, every, step=lambda p, m: None, limit=100000):
    """Yield (frame number, seconds, frame) every `every` seconds. Skipped frames are not decoded to BGR."""
    info = probe(path)
    cap = cv2.VideoCapture(str(path))
    gap = max(1, round(every * info["fps"]))
    try:
        i = given = 0
        while given < limit and cap.grab():
            if i % gap == 0:
                ok, frame = cap.retrieve()
                if ok:
                    given += 1
                    yield i, i / info["fps"], frame
            if i % 25 == 0:
                step(min(0.99, i / max(1, info["frames"])), f"Reading frame {i} of {info['frames'] or '?'}")
            i += 1
    finally:
        cap.release()


def sample(path, n, step=lambda p, m: None):
    """The best of three candidates from each of n equal parts of the video."""
    info = probe(path)
    cap = cv2.VideoCapture(str(path))
    out = []
    total = info["frames"]
    try:
        wanted = np.unique(np.linspace(0, max(0, total - 2), n * 3).astype(int)) if total > 1 else np.arange(n * 3)
        best = {}
        for k, i in enumerate(wanted):
            step(k / len(wanted), "Choosing sharp, well-lit frames")
            if total > 1:
                cap.set(cv2.CAP_PROP_POS_FRAMES, int(i))
            ok, frame = cap.read()
            if ok:
                q = quality(frame)
                part = k * n // len(wanted)
                if part not in best or q > best[part][0]:
                    best[part] = (q, frame)
        out = [best[p] for p in sorted(best)]
    finally:
        cap.release()
    if not out:
        raise ValueError("No readable frames in this video.")
    floor = 0.4 * np.median([q for q, _ in out])
    return [f for q, f in out if q >= floor] or [out[0][1]]


def gather(spec, live_frame, n, step=lambda p, m: None, photo=""):
    """Frames of the connected source. `live_frame()` returns the newest frame of a running
    camera; `photo` names the dataset photo on screen."""
    kind = (spec or {}).get("kind")
    if kind == "video" and os.path.isfile(spec.get("path", "")):
        return sample(spec["path"], n, step)
    current = live_frame()
    if kind == "dataset":
        # Photos of the day on screen: the PKLot cameras were moved between days.
        files = [x[:-4] + ".jpg" for x in pklot_lots().get(spec.get("lot"), []) if photo and os.path.basename(x)[:10] == photo[:10]]
        picks = [files[i] for i in np.linspace(0, len(files) - 1, min(n, len(files))).astype(int)] if files else []
        return [f for f in map(cv2.imread, picks) if f is not None and f.shape == current.shape] or [current]
    if kind not in ("webcam", "url", "picamera", "browser"):
        return [current]
    out = [current]
    for k in range(1, n):  # a live camera: watch it for a few seconds
        step(k / n, "Watching the live camera")
        time.sleep(0.5)
        frame = live_frame()
        if frame is not None and frame.shape == current.shape:
            out.append(frame)
    return out
