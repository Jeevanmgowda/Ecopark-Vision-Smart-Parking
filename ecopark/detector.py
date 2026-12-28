"""Classic (non-learning) slot occupancy detection - the Raspberry Pi baseline.

Per slot:  perspective-crop -> grayscale -> Gaussian blur -> adaptive threshold
(local pixel-intensity thresholding) -> median filter -> dilate -> foreground
pixel ratio. A parked car introduces strong local intensity structure
(outline, windscreen, roof, shadow) that empty asphalt lacks, so the ratio of
"foreground" pixels separates occupied from free. Canny edge density and the
intensity standard deviation are computed as auxiliary features.
"""
import math

import cv2
import numpy as np

from .layout import warp_patch

PATCH = 64


def slot_patches(frame, slots, margin=0.12, size=PATCH):
    return [warp_patch(frame, s["poly"], size=size, margin=margin) for s in slots]


def classic_features(patch_bgr, block=25, c=5):
    gray = cv2.cvtColor(patch_bgr, cv2.COLOR_BGR2GRAY) if patch_bgr.ndim == 3 else patch_bgr
    blur = cv2.GaussianBlur(gray, (3, 3), 1)
    thr = cv2.adaptiveThreshold(blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                cv2.THRESH_BINARY_INV, block | 1, c)
    thr = cv2.medianBlur(thr, 5)
    thr = cv2.dilate(thr, np.ones((3, 3), np.uint8), iterations=1)
    fg = float(np.count_nonzero(thr)) / thr.size
    edges = cv2.Canny(blur, 50, 150)
    ed = float(np.count_nonzero(edges)) / edges.size
    std = float(gray.std()) / 64.0
    return fg, ed, std


class ThresholdDetector:
    """Pixel-intensity thresholding detector with a tunable sensitivity."""

    def __init__(self, cfg):
        d = cfg["detector"]
        self.block = d["adaptive_block"]
        self.c = d["adaptive_c"]
        self.base_threshold = d["fg_threshold"]
        self.sensitivity = 1.0  # >1 = more eager to call "occupied"

    @property
    def threshold(self):
        return self.base_threshold / max(0.2, self.sensitivity)

    def predict_proba(self, patches):
        out, feats = [], []
        thr = self.threshold
        for p in patches:
            fg, ed, sd = classic_features(p, self.block, self.c)
            z = (fg - thr) / (0.3 * thr)
            out.append(1.0 / (1.0 + math.exp(-max(-30, min(30, z)))))
            feats.append((fg, ed, sd))
        return np.array(out), feats


class Debouncer:
    """Only flip a slot's displayed state after N consecutive agreeing frames."""

    def __init__(self, n=3):
        self.n = n
        self.state = None
        self.count = None

    def reset(self, size):
        self.state = [None] * size
        self.count = [0] * size

    def update(self, preds):
        if self.state is None or len(self.state) != len(preds):
            self.reset(len(preds))
            self.state = list(preds)
            return list(preds)
        for i, p in enumerate(preds):
            if p == self.state[i]:
                self.count[i] = 0
            else:
                self.count[i] += 1
                if self.count[i] >= self.n:
                    self.state[i] = p
                    self.count[i] = 0
        return list(self.state)


class TemporalSmoother:
    """Per-bay flicker filter. A confident reading (at or past low/high_thresh) shows after `confirm`
    frames in a row (1 = at once); an unsure one must stay on the same side of 0.5 for `frames` frames.
    `confirm` is raised on video so that a car driving past does not occupy the bays it covers.

    It replaced an exponential average with hysteresis, which held a bay that scored just under the
    cutoff as occupied indefinitely and delayed every change, including confident ones."""

    def __init__(self, low_thresh=0.35, high_thresh=0.65, frames=3, confirm=1):
        self.low_thresh = low_thresh
        self.high_thresh = high_thresh
        self.frames = frames
        self.confirm = confirm
        self.state = None
        self.count = None
        self.prev_raw = None
        self.raw_flips = 0
        self.smooth_flips = 0
        self.updates = 0

    def reset(self, size):
        self.state = None
        self.count = None
        self.prev_raw = None
        self.raw_flips = 0
        self.smooth_flips = 0
        self.updates = 0

    def update(self, probs):
        probs = [float(p) for p in probs]
        raw = [int(p > 0.5) for p in probs]
        if self.state is None or len(self.state) != len(probs):
            self.state = list(raw)
            self.count = [0] * len(probs)
            self.prev_raw = list(raw)
            return list(self.state)

        self.updates += len(probs)
        for i, p in enumerate(probs):
            if raw[i] != self.prev_raw[i]:
                self.raw_flips += 1
            self.prev_raw[i] = raw[i]
            if raw[i] == self.state[i]:
                self.count[i] = 0
                continue
            self.count[i] += 1
            sure = p >= self.high_thresh or p <= self.low_thresh
            if self.count[i] >= (self.confirm if sure else max(self.frames, self.confirm)):
                self.state[i] = raw[i]
                self.count[i] = 0
                self.smooth_flips += 1
        return list(self.state)

    @property
    def flicker_rate(self):
        """Return {'raw': flips_per_100, 'smoothed': flips_per_100}."""
        denom = max(1, self.updates) / 100.0
        return {
            "raw": round(self.raw_flips / denom, 3),
            "smoothed": round(self.smooth_flips / denom, 3),
        }
