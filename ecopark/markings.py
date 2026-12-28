"""Stages A and B of bay calibration: find painted stripes and where they meet.

Paint is a thin line brighter (or yellower) than the ground on BOTH sides. A Hessian ridge filter on
log-lightness answers exactly that and ignores one-sided steps such as shadow borders, kerbs and most
building edges; working in log space cancels slow lighting changes. Several frames can be averaged
into one evidence map, which keeps paint and washes out passing or departing cars.
"""
from dataclasses import dataclass, field

import cv2
import numpy as np

WORK_SIZE = 1280  # long side used for detection; polygons are mapped back to source pixels


@dataclass
class Markings:
    scale: float                      # source pixels -> working pixels
    evidence: np.ndarray              # float32 0..1 ridge evidence at working size
    segments: np.ndarray              # N x 4 stripe centre lines, working pixels
    support: np.ndarray               # N, mean paint evidence along each stripe, 0..1
    junctions: list = field(default_factory=list)  # (x, y, "L" | "T" | "X", stripe, stripe), working pixels


def _ridge(channel, sigma):
    """Strength of bright lines about 2*sigma wide."""
    b = cv2.GaussianBlur(channel, (0, 0), sigma)
    xx, yy = cv2.Sobel(b, cv2.CV_32F, 2, 0, ksize=3), cv2.Sobel(b, cv2.CV_32F, 0, 2, ksize=3)
    xy = cv2.Sobel(b, cv2.CV_32F, 1, 1, ksize=3)
    mean, diff = (xx + yy) / 2, np.sqrt(((xx - yy) / 2) ** 2 + xy ** 2)
    low, high = mean - diff, mean + diff
    # A line curves strongly across and hardly along itself; a blob curves both ways.
    r = np.where((low < 0) & (np.abs(high) < 0.6 * -low), -low * sigma ** 2 / 4, 0).astype(np.float32)
    # The bright side of a step (car body, kerb, shadow border) curves too. Paint beats both its sides.
    angle = 0.5 * np.arctan2(2 * xy, xx - yy) + np.pi / 2  # across the line: direction of the lowest curvature
    dx, dy = (np.cos(angle) * (2.2 * sigma + 1)).astype(np.float32), (np.sin(angle) * (2.2 * sigma + 1)).astype(np.float32)
    gy, gx = np.indices(b.shape, dtype=np.float32)
    side = np.maximum(*(cv2.remap(b, gx + k * dx, gy + k * dy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) for k in (1, -1)))
    return r * np.clip((b - side) / np.maximum(r, 1e-6), 0, 1)


def paint_evidence(frame):
    """0..1 map of white or yellow stripes in one BGR frame."""
    lab = cv2.cvtColor(cv2.bilateralFilter(frame, 5, 25, 3), cv2.COLOR_BGR2LAB)
    clahe = cv2.createCLAHE(2.0, (8, 8))  # lifts faded paint in dark or foggy areas
    light = np.log1p(0.5 * lab[..., 0].astype(np.float32) + 0.5 * clahe.apply(lab[..., 0])).astype(np.float32)
    yellow = lab[..., 2].astype(np.float32) / 60
    k = max(frame.shape[:2]) / 1280
    r = np.maximum.reduce([_ridge(light, s * k) for s in (1.2, 2.0, 3.0)] +
                          [_ridge(yellow, s * k) for s in (1.5, 2.5)])
    # Local normalisation: the same stripe scores alike in sun and in shade.
    # Cars are full of strong ridges; capped, they do not drown the faint paint next to them.
    noise = cv2.blur(np.minimum(r, np.percentile(r[::4, ::4], 80)), (41, 41)) + 0.012
    return np.clip(r / (9 * noise), 0, 1).astype(np.float32)


def _sample(img, p, q, n):
    t = np.linspace(0, 1, n, dtype=np.float32)
    x, y = p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t
    return cv2.remap(img, x[None].astype(np.float32), y[None].astype(np.float32), cv2.INTER_LINEAR)[0]


def coverage(near, p, q):
    """Share of the line p-q that has paint evidence within about a pixel."""
    n = max(4, int(np.hypot(q[0] - p[0], q[1] - p[1])))
    return float((_sample(near, p, q, n) > 0.35).mean())


def strength(near, p, q):
    """Mean paint evidence along p-q: about 1 for clean paint, about half for texture that merely lines up."""
    return float(_sample(near, p, q, max(4, int(np.hypot(q[0] - p[0], q[1] - p[1])))).mean())


def _refine(seg, pts, near, min_len):
    """RANSAC-like refit: Huber line through the ridge pixels around a rough segment, then walk both ends."""
    a, b = seg[:2], seg[2:]
    d = b - a
    length = np.hypot(*d)
    d = d / length
    rel = pts - a
    along, off = rel @ d, np.abs(rel @ np.array([-d[1], d[0]]))
    sel = pts[(off < 3) & (along > -4) & (along < length + 4)]
    if len(sel) < 0.4 * length:
        return None
    vx, vy, x0, y0 = cv2.fitLine(sel.astype(np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
    v, c = np.array([vx, vy]), np.array([x0, y0])
    if v @ d < 0:
        v = -v
    t = (sel - c) @ v
    lo, hi = t.min(), t.max()
    reach = max(30.0, hi - lo)
    n = int(hi - lo + 2 * reach)
    on = _sample(near, c + v * (lo - reach), c + v * (hi + reach), n) > 0.35
    mid, gap = int(reach + (hi - lo) / 2), max(5, int(0.08 * (hi - lo)))
    ends = []
    for step in (-1, 1):
        i = last = mid
        while 0 <= i < n and abs(i - last) <= gap:
            if on[i]:
                last = i
            i += step
        ends.append(last)
    p, q = c + v * (lo - reach + ends[0]), c + v * (lo - reach + ends[1])
    return np.concatenate([p, q]) if ends[1] - ends[0] >= min_len else None


def merge_collinear(segs, score, off_px=4.0, angle=5.0):
    """Keep the best of overlapping near-identical lines (both edges of one stripe, LSD and Hough twins)."""
    rest = np.argsort(-score)
    a, b = segs[:, :2], segs[:, 2:]
    length = np.hypot(*(b - a).T)
    u = (b - a) / length[:, None]
    n = np.stack([-u[:, 1], u[:, 0]], 1)
    keep = []
    while len(rest):
        i, rest = rest[0], rest[1:]
        keep.append(i)
        p, q, L = a[rest] - a[i], b[rest] - a[i], length[rest]
        ta, tb, na, nb = p @ u[i], q @ u[i], p @ n[i], q @ n[i]
        overlap = np.minimum(np.maximum(ta, tb), length[i]) - np.maximum(np.minimum(ta, tb), 0)
        rest = rest[~((np.abs(nb - na) <= np.sin(np.radians(angle)) * L + 2)
                      & (np.abs(na + nb) / 2 <= off_px) & (overlap > 0.5 * L))]
    return np.array(sorted(keep), int)


def find_junctions(segs, reach=6.0):
    """L, T and X meetings of stripes. An end within `reach` px of the crossing counts as stopping there."""
    out = []
    for i in range(len(segs)):
        a, b = segs[i, :2], segs[i, 2:]
        r = b - a
        rest = segs[i + 1:]
        if not len(rest):
            break
        c, s = rest[:, :2], rest[:, 2:] - rest[:, :2]
        cross = r[0] * s[:, 1] - r[1] * s[:, 0]
        la, lb = np.hypot(*r), np.hypot(s[:, 0], s[:, 1])
        ok = np.abs(cross) > np.sin(np.radians(25)) * la * lb
        w = c - a
        with np.errstate(divide="ignore", invalid="ignore"):
            t = (w[:, 0] * s[:, 1] - w[:, 1] * s[:, 0]) / cross
            u = (w[:, 0] * r[1] - w[:, 1] * r[0]) / cross
        ok &= (t * la > -reach) & (t * la < la + reach) & (u * lb > -reach) & (u * lb < lb + reach)
        for j in np.flatnonzero(ok):
            ends = int(min(t[j], 1 - t[j]) * la < reach) + int(min(u[j], 1 - u[j]) * lb[j] < reach)
            out.append((*(a + r * t[j]), "XTL"[ends], i, i + 1 + int(j)))
    return out


def find_markings(frames):
    """Combine one or more same-camera frames into stripes. Frames must share a size."""
    h, w = frames[0].shape[:2]
    scale = min(1.0, WORK_SIZE / max(h, w))
    size = (round(w * scale), round(h * scale))
    total = np.zeros(size[::-1], np.float32)
    for f in frames:
        total += paint_evidence(f if scale == 1 else cv2.resize(f, size, interpolation=cv2.INTER_AREA))
    ev = total / len(frames)
    if len(frames) > 1:
        # Texture and passing cars average into a floor. Paint hidden half of the time still stands clear of it.
        floor = 1.3 * cv2.blur(np.minimum(ev, np.percentile(ev[::4, ::4], 85)), (31, 31))
        ev = np.clip(1.8 * (ev - floor) / (1 - np.minimum(floor, 0.7)), 0, 1)
    near = cv2.dilate(ev, np.ones((3, 3), np.uint8))
    mask = ((ev > 0.35) * 255).astype(np.uint8)
    min_len = 0.028 * min(size)
    found = []
    lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD).detect((ev * 255).astype(np.uint8))[0]
    if lsd is not None:
        found.append(lsd.reshape(-1, 4))
    thin = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    hough = cv2.HoughLinesP(thin, 1, np.pi / 180, int(min_len * 0.8), None, min_len, max(4, min_len / 4))
    if hough is not None:
        found.append(hough.reshape(-1, 4))
    empty = Markings(scale, ev, np.zeros((0, 4)), np.zeros(0))
    if not found:
        return empty
    raw = np.concatenate(found).astype(np.float64)
    raw = raw[np.hypot(raw[:, 2] - raw[:, 0], raw[:, 3] - raw[:, 1]) >= 0.6 * min_len]
    raw = raw[np.argsort(-np.hypot(raw[:, 2] - raw[:, 0], raw[:, 3] - raw[:, 1]))[:3000]]  # bounded work
    raw = raw[merge_collinear(raw, np.hypot(raw[:, 2] - raw[:, 0], raw[:, 3] - raw[:, 1]), off_px=1.0, angle=2.0)]
    ys, xs = np.nonzero(mask)
    cells = {}
    pts = np.stack([xs, ys], 1).astype(np.float64)
    G = 32  # bucket ridge pixels so that every refit only looks at its surroundings
    keys = (ys // G) * 4096 + xs // G
    order = np.argsort(keys, kind="stable")
    uk, start = np.unique(keys[order], return_index=True)
    for k, idx in zip(uk, np.split(order, start[1:])):
        cells[int(k)] = idx
    segs = []
    for s in raw:
        n = int(np.hypot(s[2] - s[0], s[3] - s[1]) / (G / 2)) + 2
        gx, gy = np.linspace(s[0], s[2], n) // G, np.linspace(s[1], s[3], n) // G
        ks = {int((y + dy) * 4096 + x + dx) for x, y in zip(gx, gy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)}
        idx = [cells[k] for k in ks if k in cells]
        r = _refine(s, pts[np.concatenate(idx)], near, min_len) if idx else None
        if r is not None:
            segs.append(r)
    if not segs:
        return empty
    segs = np.array(segs)
    sup = np.array([strength(near, s[:2], s[2:]) for s in segs])
    length = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])
    keep = merge_collinear(segs, sup * length)
    return Markings(scale, ev, segs[keep], sup[keep], find_junctions(segs[keep]))
