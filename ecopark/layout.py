"""Slot layouts: polygons (4 points each) + labels, persistence and geometry helpers."""
import json
import os

import cv2
import numpy as np

from . import path


def default_layout(cfg):
    """Build the simulated lot's slot polygons from config/lot.json."""
    lay = cfg["layout"]
    slots = []
    for row in lay["rows"]:
        for i in range(lay["slots_per_row"]):
            x1 = lay["x_start"] + i * lay["slot_width"]
            x2 = x1 + lay["slot_width"]
            y1, y2 = row["y_top"], row["y_bottom"]
            slots.append({
                "id": f"{row['name']}{i + 1}",
                "poly": [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
            })
    return slots


def layout_file(key):
    safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in key)
    return path("config", "layouts", safe + ".json")


def save_layout(key, slots, entrance=None):
    os.makedirs(path("config", "layouts"), exist_ok=True)
    with open(layout_file(key), "w", encoding="utf-8") as f:
        json.dump({"slots": slots, "entrance": entrance}, f, indent=1)


def load_layout(key):
    fp = layout_file(key)
    if not os.path.exists(fp):
        return None, None
    with open(fp, "r", encoding="utf-8") as f:
        d = json.load(f)
    return d.get("slots") or [], d.get("entrance")


def centroid(poly):
    p = np.asarray(poly, dtype=np.float32)
    return float(p[:, 0].mean()), float(p[:, 1].mean())


def order_quad(poly):
    """Order 4 points as top-left, top-right, bottom-right, bottom-left."""
    p = np.asarray(poly, dtype=np.float32)
    if len(p) != 4:
        rect = cv2.minAreaRect(p)
        p = cv2.boxPoints(rect)
    # Walk the corners clockwise (image y points down) from the top-left one. Picking each
    # corner by coordinate sum/difference collapsed bays turned about 45 degrees.
    c = p.mean(axis=0)
    first = int(np.argmin(p.sum(axis=1)))  # ties keep the earliest point, as before
    order = np.argsort(np.arctan2(p[:, 1] - c[1], p[:, 0] - c[0]), kind="stable")
    order = np.roll(order, -int(np.flatnonzero(order == first)[0]))
    return p[order].astype(np.float32)


def warp_patch(img, poly, size=64, margin=0.0):
    """Perspective-crop a slot polygon into a size x size patch (upright)."""
    q = order_quad(poly)
    if margin > 0:
        c = q.mean(axis=0)
        q = c + (q - c) * (1.0 - margin)
    w = np.linalg.norm(q[0] - q[1])
    h = np.linalg.norm(q[0] - q[3])
    # keep the long side vertical so patches from all sources look alike
    dst = np.array([[0, 0], [size - 1, 0], [size - 1, size - 1], [0, size - 1]], dtype=np.float32)
    if w > h:
        q = np.array([q[1], q[2], q[3], q[0]], dtype=np.float32)
    m = cv2.getPerspectiveTransform(q, dst)
    return cv2.warpPerspective(img, m, (size, size), flags=cv2.INTER_AREA)


def poly_iou(a, b):
    a = np.asarray(a, dtype=np.float32)
    b = np.asarray(b, dtype=np.float32)
    x1 = int(min(a[:, 0].min(), b[:, 0].min())) - 1
    y1 = int(min(a[:, 1].min(), b[:, 1].min())) - 1
    x2 = int(max(a[:, 0].max(), b[:, 0].max())) + 2
    y2 = int(max(a[:, 1].max(), b[:, 1].max())) + 2
    w, h = x2 - x1, y2 - y1
    if w <= 0 or h <= 0 or w * h > 4_000_000:
        return 0.0
    ma = np.zeros((h, w), np.uint8)
    mb = np.zeros((h, w), np.uint8)
    off = np.array([x1, y1], dtype=np.float32)
    cv2.fillPoly(ma, [np.round(a - off).astype(np.int32)], 1)
    cv2.fillPoly(mb, [np.round(b - off).astype(np.int32)], 1)
    inter = np.logical_and(ma, mb).sum()
    union = np.logical_or(ma, mb).sum()
    return float(inter / union) if union else 0.0


def map_truth(slots, ref_polys, ref_truth, min_iou=0.3):
    """Ground truth for an arbitrary layout by IoU-matching against reference polygons."""
    if ref_truth is None:
        return None
    out = []
    for s in slots:
        best, bi = 0.0, -1
        for j, rp in enumerate(ref_polys):
            iou = poly_iou(s["poly"], rp)
            if iou > best:
                best, bi = iou, j
        out.append(ref_truth[bi] if best >= min_iou and ref_truth[bi] is not None else None)
    return out
