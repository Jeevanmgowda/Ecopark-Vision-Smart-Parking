"""Automatic slot-layout calibration with the probabilistic Hough transform.

1. Top-hat filter isolates thin bright paint markings from asphalt.
2. Otsu threshold -> binary paint mask.
3. HoughLinesP finds straight line segments.
4. The dominant orientation (length-weighted angle histogram) gives the bay
   separator direction; lines are rotated so separators become vertical.
5. Separators are grouped into rows (overlapping vertical extents), merged when
   closer than a few pixels, and consecutive separators with a regular spacing
   become one parking bay. Polygons are rotated back to image coordinates.
"""
import cv2
import numpy as np


def _paint_mask(frame):
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
    h, w = gray.shape
    k = max(9, (min(h, w) // 40) | 1)
    top = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_RECT, (k, k)))
    top = cv2.GaussianBlur(top, (3, 3), 0)
    _, mask = cv2.threshold(top, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    return mask


def detect_lines(frame):
    mask = _paint_mask(frame)
    h, w = mask.shape
    lines = cv2.HoughLinesP(mask, 1, np.pi / 180, threshold=40,
                            minLineLength=int(0.07 * min(h, w)), maxLineGap=12)
    return (lines.reshape(-1, 4) if lines is not None else np.zeros((0, 4), int)), mask


def calibrate(frame, min_slots=2):
    """Return (slots, info). slots: list of {id, poly}. Empty list if nothing found."""
    lines, _ = detect_lines(frame)
    info = {"lines": int(len(lines))}
    if len(lines) < 3:
        return [], info
    h, w = frame.shape[:2]
    ang = np.degrees(np.arctan2(lines[:, 3] - lines[:, 1], lines[:, 2] - lines[:, 0])) % 180
    length = np.hypot(lines[:, 2] - lines[:, 0], lines[:, 3] - lines[:, 1])
    hist, edges = np.histogram(ang, bins=36, range=(0, 180), weights=length)
    # count by number of lines rather than length so many short separators beat a long back line
    cnt, _ = np.histogram(ang, bins=36, range=(0, 180))
    score = cnt * np.sqrt(hist + 1)
    b = int(np.argmax(score))
    dom = float(np.average(ang[(ang >= edges[b]) & (ang < edges[b + 1])]))
    sel = np.abs(((ang - dom) + 90) % 180 - 90) < 8
    info["dominant_angle"] = round(dom, 1)
    L = lines[sel].astype(np.float32)
    if len(L) < 3:
        return [], info
    # rotate so separators are vertical
    rot = 90.0 - dom
    c = (w / 2.0, h / 2.0)
    M = cv2.getRotationMatrix2D(c, -rot, 1.0)  # rotate points by +rot degrees (image coords)
    pts = np.concatenate([L[:, :2], L[:, 2:]])
    pr = cv2.transform(pts[None], M)[0]
    n = len(L)
    p1, p2 = pr[:n], pr[n:]
    xs = (p1[:, 0] + p2[:, 0]) / 2
    y1 = np.minimum(p1[:, 1], p2[:, 1])
    y2 = np.maximum(p1[:, 1], p2[:, 1])
    # group into rows by vertical overlap
    order = np.argsort((y1 + y2) / 2)
    rows = []
    for i in order:
        placed = False
        for r in rows:
            ov = min(y2[i], r["y2"]) - max(y1[i], r["y1"])
            if ov > 0.5 * min(y2[i] - y1[i], r["y2"] - r["y1"]):
                r["idx"].append(i)
                r["y1"] = min(r["y1"], y1[i]); r["y2"] = max(r["y2"], y2[i])
                placed = True
                break
        if not placed:
            rows.append({"idx": [i], "y1": y1[i], "y2": y2[i]})
    Minv = cv2.invertAffineTransform(M)
    slots = []
    row_names = "ABCDEFGHIJKLMNOP"
    rows = [r for r in rows if len(r["idx"]) >= min_slots + 1]
    rows.sort(key=lambda r: r["y1"])
    for ri, r in enumerate(rows):
        idx = np.array(r["idx"])
        xr = np.sort(xs[idx])
        merged = []
        for x in xr:
            if merged and x - merged[-1][-1] < 10:
                merged[-1].append(x)
            else:
                merged.append([x])
        cx = [float(np.mean(m)) for m in merged]
        if len(cx) < 2:
            continue
        gaps = np.diff(cx)
        g = float(np.median(gaps))
        top = float(np.percentile(y1[idx], 25))
        bot = float(np.percentile(y2[idx], 75))
        k = 0
        for a, b2 in zip(cx[:-1], cx[1:]):
            if 0.6 * g <= b2 - a <= 1.5 * g and g > 15:
                k += 1
                quad = np.array([[a, top], [b2, top], [b2, bot], [a, bot]], np.float32)
                back = cv2.transform(quad[None], Minv)[0]
                slots.append({"id": f"{row_names[ri % len(row_names)]}{k}",
                              "poly": [[round(float(x), 1), round(float(y), 1)] for x, y in back]})
    info["rows"] = len(rows)
    info["slots"] = len(slots)
    return slots, info


def draw_lines(frame, lines):
    out = frame.copy()
    for x1, y1, x2, y2 in lines:
        cv2.line(out, (int(x1), int(y1)), (int(x2), int(y2)), (255, 0, 255), 2)
    return out

