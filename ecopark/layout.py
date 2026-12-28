"""Slot layouts: polygons (4 points each) + labels, persistence and geometry helpers."""
import json
import os
import time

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


KEEP = ("id", "type", "poly", "confidence", "inferred", "review", "approved")


def clean_slots(slots):
    """The stored fields of each bay. Bays saved before reviews existed count as approved."""
    out = []
    for i, s in enumerate(slots):
        if len(s.get("poly", [])) < 4:
            continue
        bay = {k: s[k] for k in KEEP if s.get(k) is not None}
        bay.update(id=str(s.get("id") or f"S{i + 1}"), type=s.get("type") or "standard",
                   poly=[[float(x), float(y)] for x, y in s["poly"]])
        out.append(bay)
    return out


def save_layout(key, slots, entrance=None, frame_size=None):
    """Write one source's layout. With the frame size, coordinates are also stored as 0..1 fractions."""
    os.makedirs(os.path.dirname(layout_file(key)), exist_ok=True)
    data = {"slots": slots, "entrance": entrance, "source": key, "version": (_read(key) or {}).get("version", 0) + 1,
            "saved": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    if frame_size:
        w, h = frame_size
        data["frame_size"] = [int(w), int(h)]
        data["normalized"] = {s["id"]: [[round(x / w, 6), round(y / h, 6)] for x, y in s["poly"]] for s in slots}
    fp = layout_file(key)
    with open(fp + ".tmp", "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    os.replace(fp + ".tmp", fp)
    return data["version"]


def _read(key):
    fp = layout_file(key)
    if not os.path.exists(fp):
        return None
    with open(fp, "r", encoding="utf-8") as f:
        return json.load(f)


def load_layout(key, frame_size=None):
    """(slots, entrance), rescaled when the source now delivers another resolution. A saved layout with
    another aspect ratio belongs to a different picture and is not used."""
    d = _read(key)
    if d is None:
        return None, None
    slots, entrance, saved = d.get("slots") or [], d.get("entrance"), d.get("frame_size")
    if frame_size and saved and list(saved) != list(frame_size):
        kx, ky = frame_size[0] / saved[0], frame_size[1] / saved[1]
        if abs(kx / ky - 1) > 0.02:
            return None, None
        slots = [{**s, "poly": [[x * kx, y * ky] for x, y in s["poly"]]} for s in slots]
        entrance = entrance and [entrance[0] * kx, entrance[1] * ky]
    return slots, entrance


def layout_version(key):
    return (_read(key) or {}).get("version", 0)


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


def valid_quad(poly, size=None, min_area=60.0):
    """A bay outline must be four distinct corners of a convex, non-degenerate shape inside the image."""
    p = np.asarray(poly, dtype=np.float32)
    if p.shape != (4, 2) or not np.isfinite(p).all():
        return False
    if size is not None and ((p < -2).any() or (p > np.asarray(size, np.float32) + 2).any()):
        return False
    sides = np.linalg.norm(p - np.roll(p, 1, axis=0), axis=1)
    return bool(cv2.isContourConvex(p) and cv2.contourArea(p) >= min_area
                and sides.min() >= 5 and sides.max() / sides.min() < 12)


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
