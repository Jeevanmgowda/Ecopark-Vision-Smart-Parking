"""Individual bay cutouts, always taken from the raw source frame.

`warp_patch` stays the classifier's view (64 px, long side vertical), because the shipped models were
trained on it. The cutouts here are for people and datasets: upright as seen by the camera, never
mirrored, in the bay's own proportions.
"""
from functools import lru_cache

import cv2
import numpy as np

from .layout import order_quad, warp_patch

SIZES = (64, 128, 224, 256)


@lru_cache(maxsize=2048)
def _matrix(quad, w, h):
    dst = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    return cv2.getPerspectiveTransform(np.float32(quad), dst)


def corrected(frame, poly, margin=0.0, long_side=None):
    """Front-facing rectangle of the bay. `margin` is trimmed after the perspective correction, so it
    takes the same share of the bay at its near and far end."""
    q = order_quad(poly)
    side = lambda a, b: float(np.linalg.norm(q[a] - q[b]))
    w, h = max(side(0, 1), side(3, 2)), max(side(0, 3), side(1, 2))
    k = (long_side / max(w, h)) if long_side else 1.0
    w, h = max(8, round(w * k)), max(8, round(h * k))
    M = _matrix(tuple(map(tuple, q.tolist())), w, h)
    out = cv2.warpPerspective(frame, M, (w, h), flags=cv2.INTER_CUBIC if k > 1 else cv2.INTER_LINEAR,
                              borderMode=cv2.BORDER_REPLICATE)
    mx, my = int(w * margin), int(h * margin)
    return out[my:h - my, mx:w - mx].copy() if margin else out


def masked(frame, poly):
    """Bounding crop of the source pixels with everything outside the bay transparent (BGRA)."""
    p = np.asarray(poly, np.float32)
    h, w = frame.shape[:2]
    x1, y1 = np.clip(np.floor(p.min(0)).astype(int), 0, [w - 1, h - 1])
    x2, y2 = np.clip(np.ceil(p.max(0)).astype(int) + 1, [x1 + 1, y1 + 1], [w, h])
    out = cv2.cvtColor(frame[y1:y2, x1:x2], cv2.COLOR_BGR2BGRA)
    alpha = np.zeros(out.shape[:2], np.uint8)
    cv2.fillPoly(alpha, [np.round(p - [x1, y1]).astype(np.int32)], 255)
    out[..., 3] = alpha
    out[alpha == 0, :3] = 0
    return out


def cutout(frame, poly, kind="corrected", size=None, margin=0.12):
    if kind == "masked":
        return masked(frame, poly)
    if kind == "model":
        return warp_patch(frame, poly, size=size or 64, margin=margin)
    return corrected(frame, poly, margin=0.0, long_side=size)
