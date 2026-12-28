"""Automatic bay calibration (stages C and D): from painted stripes to one polygon per bay.

1. `markings.find_markings` returns stripe centre lines and their junctions, from one or many frames.
2. Stripes that cross a shared back line are split there, so back-to-back rows stay separate.
3. Rows are grown stripe by stripe. The next separator is predicted from the last ones with a locally
   changing gap, so far bays may be smaller, rows may be angled or staggered, and every row has its own
   direction. A separator hidden by a car may be bridged only when real ones exist on both sides.
4. A homography from the bay grid to the image is fitted per row with RANSAC. It rejects stripes that
   break the row's perspective and places the hidden ones. Rows it cannot explain are not warped to fit.
5. Row ends are robust lines through the separator ends. Neighbouring bays share their corners.
6. Each bay gets a confidence built from what was actually seen, never from the classifier.
"""
import cv2
import numpy as np

from . import load_config
from .layout import order_quad, valid_quad
from .markings import coverage, find_junctions, find_markings, strength
from .motion import align

DEFAULTS = {"high": 0.8, "medium": 0.68, "max_hidden": 2, "min_bays": 2}


def settings():
    return {**DEFAULTS, **load_config().get("calibration", {})}


def _split_at_rails(segs, support, near):
    """Cut a separator where a line shared by several separators crosses it (back-to-back rows)."""
    crossings = {}
    for x, y, _, i, j in find_junctions(segs):
        crossings.setdefault(i, []).append((j, x, y))
        crossings.setdefault(j, []).append((i, x, y))
    length = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])
    rails = {i for i, c in crossings.items()
             if sum(length[j] > 0.15 * length[i] for j, _, _ in c) >= 3 and length[i] > 1.2 * np.median([length[j] for j, _, _ in c])}
    out, sup = [], []
    for i, s in enumerate(segs):
        d = (s[2:] - s[:2]) / length[i]
        cuts = [0.0, length[i]]
        for j, x, y in crossings.get(i, []):
            t = (np.array([x, y]) - s[:2]) @ d
            if j in rails and length[j] > length[i] and 0.2 * length[i] < t < 0.8 * length[i]:
                cuts.append(t)
        cuts = sorted(cuts)
        cuts = [cuts[0]] + [b for a, b in zip(cuts, cuts[1:]) if b - a > 6]
        for a, b in zip(cuts, cuts[1:]):
            p, q = s[:2] + d * a, s[:2] + d * b
            out.append(np.concatenate([p, q]))
            sup.append(support[i] if len(cuts) == 2 else strength(near, p, q))
    return np.array(out), np.array(sup), [segs[i] for i in rails]


def _homography(grid, img):
    H, ok = cv2.findHomography(np.float32(grid), np.float32(img), cv2.RANSAC, 4.0)
    return H, (ok.ravel() > 0 if ok is not None else None)


def _project(H, pts):
    return cv2.perspectiveTransform(np.float32(pts)[None], H)[0]


def _consensus_line(pts, tol):
    """RANSAC over every pair (rows are short): (point, unit normal) of the line most points agree on."""
    i, j = np.triu_indices(len(pts), 1)
    d = pts[j] - pts[i]
    n = np.stack([-d[:, 1], d[:, 0]], 1) / np.maximum(1e-6, np.hypot(d[:, 0], d[:, 1]))[:, None]
    off = np.abs(np.einsum("pk,qk->pq", n, pts) - np.sum(n * pts[i], 1)[:, None])
    best = np.minimum(off / tol, 1).sum(1).argmin()
    vx, vy, x0, y0 = cv2.fitLine(pts[off[best] <= tol].astype(np.float32), cv2.DIST_L2, 0, 0.01, 0.01).ravel()
    return np.array([x0, y0]), np.array([-vy, vx])


class _Rows:
    def __init__(self, segs, support, cfg):
        self.s, self.sup, self.cfg = segs, support, cfg
        self.free = np.ones(len(segs), bool)
        self.len = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])

    def oriented(self, idx, ref):
        """Stripe ends ordered like the reference direction."""
        a, b = self.s[idx, :2], self.s[idx, 2:]
        flip = ((b - a) @ ref) < 0
        return np.where(flip[:, None], b, a), np.where(flip[:, None], a, b)

    def neighbours(self, i):
        """Possible next separators of stripe i: near-parallel, similar length, side by side."""
        a, b = self.s[i, :2], self.s[i, 2:]
        L = self.len[i]
        u = (b - a) / L
        n = np.array([-u[1], u[0]])
        p, q = self.oriented(np.arange(len(self.s)), u)
        off = ((p + q) / 2 - (a + b) / 2)
        gap, slide = off @ n, off @ u
        turn = np.abs((q - p) @ n) / self.len
        ratio = self.len / L
        ok = self.free & (turn < 0.22) & (ratio > 0.55) & (ratio < 1.8)
        ok &= (np.abs(gap) > max(12, 0.33 * L)) & (np.abs(gap) < 1.9 * L) & (np.abs(slide) < 0.9 * np.maximum(L, np.abs(gap)))
        idx = np.flatnonzero(ok)
        return idx[np.argsort(np.abs(gap[idx]))][:8]

    def grow(self, i, j):
        """Extend the pair i-j both ways. Returns [(grid index, stripe index)]."""
        u = self.s[i, 2:] - self.s[i, :2]
        chain = [(0, i), (1, j)]
        for direction in (1, -1):
            while True:
                (k1, s1), (k0, s0) = (chain[-1], chain[-2]) if direction == 1 else (chain[0], chain[1])
                p, q = self.oriented(np.array([s0, s1]), u)
                m = (p + q) / 2
                step = (m[1] - m[0]) / abs(k1 - k0)
                if len(chain) > 3:  # local perspective: gaps grow or shrink along the row
                    ks0 = chain[-3] if direction == 1 else chain[2]
                    pp, qq = self.oriented(np.array([ks0[1]]), u)
                    prev = (m[0] - (pp[0] + qq[0]) / 2) / abs(k0 - ks0[0])
                    r = np.clip(np.hypot(*step) / max(1e-6, np.hypot(*prev)), 0.85, 1.18)
                else:
                    r = 1.0
                # Half a bay on: is the stripe we would jump over there? (guards against doubled spacing)
                nxt = None
                reach, at = step.copy(), m[1].copy()
                for hidden in range(self.cfg["max_hidden"] + 1):
                    reach = reach * r
                    at = at + reach
                    nxt = self._match(at, reach, u, q[1] - p[1], [c for _, c in chain])
                    if nxt is not None:
                        break
                if nxt is None:
                    break
                item = (k1 + direction * (hidden + 1), nxt)
                chain = chain + [item] if direction == 1 else [item] + chain
        return chain

    def alignment(self, chain):
        """Share of stripe ends lying on the row's two end lines, or 0 when the row is impossibly skewed.
        Separators of a painted row start and stop together; car edges, branches and rain do not."""
        idx = np.array([i for _, i in chain])
        P, Q = self.oriented(idx, self.s[idx[0], 2:] - self.s[idx[0], :2])
        L = np.median(self.len[idx])
        axis, d = (P[-1] + Q[-1] - P[0] - Q[0]) / 2, np.mean(Q - P, axis=0)
        sin = abs(axis[0] * d[1] - axis[1] * d[0]) / max(1e-6, np.hypot(*axis) * np.hypot(*d))
        if sin < 0.45:
            return 0.0
        good = []
        for pts in (P, Q):
            c, n = _consensus_line(pts, 0.06 * L)
            slack = np.abs((pts - c) @ n) / (0.12 * L)
            good.append(np.clip(1.5 - slack, 0, 1))
        return float(np.mean(good))

    def _match(self, at, step, u, expect, used):
        gap = np.hypot(*step)
        near = np.flatnonzero(self.free & (np.abs(self.s[:, 0] + self.s[:, 2] - 2 * at[0]) < 2 * gap + 2 * np.hypot(*expect))
                              & (np.abs(self.s[:, 1] + self.s[:, 3] - 2 * at[1]) < 2 * gap + 2 * np.hypot(*expect)))
        if not len(near):
            return None
        p, q = self.oriented(near, u)
        L = np.hypot(*expect)
        e = expect / L
        n = np.array([-e[1], e[0]])
        d = (p + q) / 2 - at
        across = max(4.0, 0.22 * abs(step @ n))
        turn = np.abs((q - p) @ n) / self.len[near]
        ratio = self.len[near] / L
        cost = np.abs(d @ n) / across + np.abs(d @ e) / (0.35 * L) + turn / 0.12 + np.abs(np.log(ratio)) / 0.6
        ok = (np.abs(d @ n) < across) & (np.abs(d @ e) < 0.35 * L) & (turn < 0.12) & (ratio > 0.5) & (ratio < 1.6)
        ok &= ~np.isin(near, used)
        return int(near[np.where(ok, cost, np.inf).argmin()]) if ok.any() else None


def _fit_row(rows, chain):
    """Separators of a grown chain on one bay grid: {k: (front, rear, support, seen)} or None."""
    u = rows.s[chain[0][1], 2:] - rows.s[chain[0][1], :2]
    ks = np.array([k for k, _ in chain])
    idx = np.array([i for _, i in chain])
    P, Q = rows.oriented(idx, u)
    seps = {}
    H = None
    if len(chain) >= 4:
        grid = np.concatenate([np.stack([ks, 0 * ks], 1), np.stack([ks, 0 * ks + 1], 1)])
        H, ok = _homography(grid, np.concatenate([P, Q]))
        if H is not None and ok.mean() < 0.4:
            H = None  # the row does not follow one plane: keep measured stripes only
    # Ends cut short by a car or tree, or running on into a kerb, snap onto the row's end line.
    L = np.median(rows.len[idx])
    lines = [_consensus_line(pts, 0.06 * L) if len(pts) > 2 else None for pts in (P, Q)]
    for m, (k, i) in enumerate(chain):
        pq = [P[m], Q[m]]
        d = Q[m] - P[m]
        for e, fit in enumerate(lines):
            if fit is None:
                continue
            c, n = fit
            t = ((c - pq[e]) @ n) / (d @ n) if abs(d @ n) > 1e-6 else 9
            if abs(t) * rows.len[i] < 0.35 * L:
                pq[e] = pq[e] + d * t
        seps[int(k)] = (pq[0], pq[1], float(rows.sup[i]), True)
    for k in range(int(ks.min()), int(ks.max())):
        if k in seps:
            continue
        lo, hi = max(j for j in seps if j < k), min(j for j in seps if j > k)
        if H is not None:
            p, q = _project(H, [[k, 0], [k, 1]])
        else:
            w = (k - lo) / (hi - lo)
            p, q = (seps[lo][e] * (1 - w) + seps[hi][e] * w for e in (0, 1))
        seps[k] = (p, q, 0.0, False)
    return dict(sorted(seps.items())), H


def _bays_of(seps, H, near, junctions, aligned):
    size = near.shape[1], near.shape[0]
    out = []
    ks = list(seps)
    widths = {k: np.hypot(*((seps[k + 1][0] + seps[k + 1][1]) / 2 - (seps[k][0] + seps[k][1]) / 2)) for k in ks[:-1]}
    for k in ks[:-1]:
        (a, b, sa, va), (d, c, sb, vb) = seps[k], seps[k + 1]
        poly = np.array([a, d, c, b])
        if not valid_quad(poly, size):
            continue
        local = np.median([widths[j] for j in widths if abs(j - k) <= 3])
        spacing = max(0.0, 1 - abs(widths[k] - local) / (0.4 * local))
        grid = 1.0
        if H is not None:
            err = np.linalg.norm(_project(H, [[k, 0], [k + 1, 0], [k + 1, 1], [k, 1]]) - poly, axis=1).mean()
            grid = max(0.0, 1 - err / (0.25 * local))
        rail = max(coverage(near, a, d), coverage(near, b, c))
        corner = np.mean(np.linalg.norm(junctions[None] - poly[:, None], axis=2).min(1, initial=99) < 8)
        n = len(ks) - 1
        parts = {"boundary": (sa + sb) / 2, "row_line": rail, "corners": float(corner), "spacing": spacing,
                 "perspective": grid, "alignment": aligned, "neighbours": min(1.0, (n - 1) / 4)}
        conf = (0.34 * parts["boundary"] + 0.10 * max(rail, corner) + 0.14 * spacing + 0.10 * grid
                + 0.16 * aligned + 0.16 * parts["neighbours"])
        inferred = [side for side, seen in (("left", va), ("right", vb)) if not seen]
        conf -= 0.08 * len(inferred)
        out.append({"quad": poly, "confidence": float(np.clip(conf, 0, 1)), "inferred": inferred, "evidence": parts})
    return out


def _is_crossing(bays, gray):
    """Zebra crossings repeat evenly too, but their stripes are thick compared with the gap between them."""
    shares = []
    for b in bays:
        a, d, c, e = b["quad"]
        left, right = (a + e) / 2, (d + c) / 2
        gap = np.hypot(*(right - left))
        if gap > 0.06 * max(gray.shape):
            return False
        t = np.arange(-0.5, 0.5, 0.5 / gap)[:, None]  # half-pixel steps around the left separator
        x, y = (left + (right - left) * t).round().astype(int).T
        line = gray[y.clip(0, gray.shape[0] - 1), x.clip(0, gray.shape[1] - 1)].astype(float)
        dark = np.flatnonzero(line < (np.percentile(line, 20) + line[len(line) // 2 - 3:len(line) // 2 + 4].max()) / 2)
        before, after = dark[dark < len(line) // 2], dark[dark >= len(line) // 2]
        shares.append((after[0] - before[-1] - 1) / len(line) if len(before) and len(after) else 0)
    return np.median(shares) > 0.17


def _inter(a, b):
    area = cv2.intersectConvexConvex(np.float32(a), np.float32(b))[0]
    return area / max(1e-6, min(cv2.contourArea(np.float32(a)), cv2.contourArea(np.float32(b))))


def _row_name(i):
    return (_row_name(i // 26 - 1) if i >= 26 else "") + chr(65 + i % 26)


def calibrate_frames(frames, min_slots=2):
    """Find bays using all frames of one fixed camera. See `calibrate` for the result.
    Polygons refer to the middle frame."""
    cfg = settings()
    if len(frames) > 1:
        frames = align(frames, len(frames) // 2)
    h, w = frames[0].shape[:2]
    m = find_markings(frames)
    info = {"lines": len(m.segments), "frames": len(frames), "rows": 0, "slots": 0, "rejected": 0,
            "markings": (m.segments / m.scale).round(1).tolist(),
            "junctions": [[round(x / m.scale, 1), round(y / m.scale, 1), t] for x, y, t, *_ in m.junctions]}
    if len(m.segments) < 3:
        return [], info
    near = cv2.dilate(m.evidence, np.ones((3, 3), np.uint8))
    segs, sup, _ = _split_at_rails(m.segments, m.support, near)
    corners = np.array([j[:2] for j in m.junctions], float).reshape(-1, 2)
    rows = _Rows(segs, sup, cfg)
    gray = cv2.cvtColor(cv2.resize(frames[len(frames) // 2], near.shape[::-1], interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    found = []
    proposals = {}
    for i in range(len(segs)):
        for j in rows.neighbours(i):
            if j > i:
                chain = rows.grow(i, int(j))
                if len(chain) > min_slots:
                    proposals.setdefault(tuple(sorted(s for _, s in chain)), chain)
    def value(chain):
        idx = [i for _, i in chain]
        mid = (segs[idx, :2] + segs[idx, 2:]) / 2
        gaps = np.log(np.hypot(*np.diff(mid, axis=0).T) / np.diff([k for k, _ in chain]))
        # Paint repeats evenly, the gap changing only slowly with distance.
        even = np.exp(-4 * np.abs(np.diff(gaps)).mean()) if len(gaps) > 1 else 0.5
        holes = chain[-1][0] - chain[0][0] + 1 - len(chain)
        return (rows.sup[idx] ** 2).sum() * rows.alignment(chain) * even - 0.5 * holes
    taken = []
    for chain in sorted(proposals.values(), key=value, reverse=True):
        if not all(rows.free[i] for _, i in chain):
            continue
        aligned = rows.alignment(chain)
        if aligned < 0.5:
            continue
        seps, H = _fit_row(rows, chain)
        bays = [b for b in _bays_of(seps, H, near, corners, aligned)
                if all(_inter(b["quad"], t) < 0.25 for t in taken)]
        if bays and _is_crossing(bays, gray):
            continue
        # Two or three stripes prove a row only when a painted line also closes it.
        closed = np.mean([b["evidence"]["row_line"] for b in bays]) if bays else 0
        if len(bays) < min_slots or (len(bays) < 3 and closed < 0.8):
            continue
        for _, i in chain:
            rows.free[i] = False
        taken += [b["quad"] for b in bays]
        found.append(bays)
    # Zebra crossings, vents and roof bars also repeat evenly, but far smaller than the lot's bays.
    areas = [np.median([cv2.contourArea(np.float32(b["quad"])) for b in bays]) for bays in found]
    usual = np.median(np.repeat(areas, [len(b) for b in found])) if found else 0
    found = [b for b, a in zip(found, areas) if a > 0.15 * usual]
    kept = []
    for bays in found:
        good = [b for b in bays if b["confidence"] >= cfg["medium"]]
        info["rejected"] += len(bays) - len(good)
        if len(good) >= min_slots:
            kept.append(good)
        else:
            info["rejected"] += len(good)
    kept.sort(key=lambda r: np.mean([b["quad"][:, 1].mean() for b in r]))
    slots = []
    for ri, row in enumerate(kept):
        c = np.array([b["quad"].mean(0) for b in row])
        axis = 0 if np.ptp(c[:, 0]) >= np.ptp(c[:, 1]) else 1
        for n, k in enumerate(np.argsort(c[:, axis]), 1):
            b = row[k]
            quad = np.clip(order_quad(b["quad"]) / m.scale, 0, [w, h])
            conf = b["confidence"]
            slots.append({"id": f"{_row_name(ri)}{n:02d}", "poly": quad.round(1).tolist(), "confidence": round(conf, 3),
                          "inferred": b["inferred"], "review": bool(conf < cfg["high"] or b["inferred"]),
                          "evidence": {k: round(float(v), 2) for k, v in b["evidence"].items()}})
    info.update(rows=len(kept), slots=len(slots))
    return slots, info


def calibrate(frame, min_slots=2):
    """Return (slots, info). Each slot has id, poly (clockwise source pixels), confidence, inferred, review
    and the evidence behind the confidence. The list is empty when the markings do not show any bays."""
    return calibrate_frames([frame], min_slots)


def draw_lines(frame, lines):
    out = frame.copy()
    for x1, y1, x2, y2 in lines:
        cv2.line(out, (int(x1), int(y1)), (int(x2), int(y2)), (255, 0, 255), 2)
    return out
