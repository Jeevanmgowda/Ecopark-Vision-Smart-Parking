"""Register frames of a fixed camera: align frames before calibration, notice when the camera moves."""
import copy

import cv2
import numpy as np

MOVED, STEADY, SCENE_CHANGED, UNSURE = "moved", "steady", "changed", "unsure"
_SIDE = 960


class Reference:
    """Features of the view that a layout was drawn on. Parked cars are masked out: they come and go."""

    def __init__(self, frame, polys=()):
        self.size = frame.shape[1], frame.shape[0]
        self.scale = min(1.0, _SIDE / max(self.size))
        self.orb = cv2.ORB_create(5000, fastThreshold=8)
        self.points, self.desc = self._features(frame, polys)

    def _features(self, frame, polys=()):
        small = cv2.resize(frame, None, fx=self.scale, fy=self.scale, interpolation=cv2.INTER_AREA)
        gray = cv2.createCLAHE(2.0, (8, 8)).apply(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY))
        mask = np.full(gray.shape, 255, np.uint8)
        for p in polys:
            cv2.fillPoly(mask, [np.int32(np.asarray(p) * self.scale)], 0)
        # Spread features over the image so one busy corner cannot outvote the rest.
        h, w = gray.shape
        keys, cells = [], {}
        for k in sorted(self.orb.detect(gray, mask), key=lambda k: -k.response):
            cell = int(k.pt[1] * 6 / h), int(k.pt[0] * 6 / w)
            cells[cell] = cells.get(cell, 0) + 1
            if cells[cell] <= 45:
                keys.append(k)
        keys, desc = self.orb.compute(gray, keys)
        return np.float32([k.pt for k in keys]).reshape(-1, 2) / self.scale, desc

    def compare(self, frame, features=None):
        """(verdict, 2x3 transform reference -> frame, shift in source pixels)."""
        if (frame.shape[1], frame.shape[0]) != self.size:
            return SCENE_CHANGED, None, None
        points, desc = self._features(frame) if features is None else features
        self.seen = points, desc
        if self.desc is None or desc is None or min(len(self.points), len(points)) < 60:
            return UNSURE, None, None  # dark, blurred or blank: says nothing about the camera
        pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(self.desc, desc, k=2)
        good = [m[0] for m in pairs if len(m) == 2 and m[0].distance < 0.8 * m[1].distance]
        if len(good) < 12:
            return SCENE_CHANGED, None, None
        a, b = self.points[[m.queryIdx for m in good]], points[[m.trainIdx for m in good]]
        M, inliers = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=2.5 / self.scale)
        n = int(inliers.sum()) if inliers is not None else 0
        if M is None or n < 12 or n < 0.25 * len(good):
            return SCENE_CHANGED, None, None
        w, h = self.size
        corners = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
        shift = float(np.linalg.norm(cv2.transform(corners[None], M)[0] - corners, axis=1).max())
        zoom = float(np.hypot(M[0, 0], M[1, 0]))
        if shift > 0.12 * max(w, h) or not 0.9 < zoom < 1.1:
            return SCENE_CHANGED, M, shift
        return (MOVED if shift > max(2.0, 0.003 * max(w, h)) else STEADY), M, shift


def align(frames, anchor):
    """Warp frames onto frames[anchor]; frames that do not show the same view are dropped."""
    ref, out = Reference(frames[anchor]), []
    for i, f in enumerate(frames):
        if i == anchor:
            out.append(f)
            continue
        verdict, M, _ = ref.compare(f)
        if verdict in (STEADY, MOVED):
            out.append(cv2.warpAffine(f, M, ref.size, flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                                      borderMode=cv2.BORDER_REPLICATE))
        elif verdict == UNSURE:
            out.append(f)
    return out


class Guard:
    """Watch a running camera. A verdict only counts after it repeats, so a gust or a passing truck does
    not move bays. Offsets are always measured from the original view, so they cannot drift."""

    def __init__(self, frame, polys, confirm=3):
        self.ref, self.confirm = Reference(frame, polys), confirm
        self.pending, self.count = STEADY, 0
        self.state, self.M = STEADY, np.float32([[1, 0, 0], [0, 1, 0]])
        self.recent = None  # last trusted view and its offset: dusk and rain slowly outgrow the first one

    def check(self, frame):
        """Returns True when the confirmed state or position changed."""
        verdict, M, _ = self.ref.compare(frame)
        if verdict == SCENE_CHANGED and self.recent and frame.shape[1::-1] == self.ref.size:
            view, offset = self.recent
            again, step, _ = view.compare(frame, self.ref.seen)
            if again in (STEADY, MOVED):
                full = lambda m: np.vstack([m, [0, 0, 1]])
                # Within the noise of one comparison the camera did not move; do not add it up.
                verdict, M = again, offset if again == STEADY else (full(step) @ full(offset))[:2].astype(np.float32)
            elif again == UNSURE:
                verdict = UNSURE
        if verdict == UNSURE:
            return False
        if verdict in (STEADY, MOVED):
            view = copy.copy(self.ref)
            view.points, view.desc = self.ref.seen
            self.recent = view, np.float32(M)
        # Compare with the applied position, not with zero: a camera that stays shifted is steady there.
        if M is not None and verdict != SCENE_CHANGED:
            w, h = self.ref.size
            c = np.float32([[0, 0], [w, 0], [w, h], [0, h]])[None]
            verdict = MOVED if np.linalg.norm(cv2.transform(c, M) - cv2.transform(c, self.M), axis=2).max() \
                > max(2.0, 0.003 * max(w, h)) else STEADY
        if verdict == STEADY and self.state != SCENE_CHANGED:
            self.pending, self.count = STEADY, 0
            return False
        self.count = self.count + 1 if verdict == self.pending else 1
        self.pending = verdict
        if self.count < self.confirm or (verdict == SCENE_CHANGED == self.state):
            return False
        self.count = 0
        self.state = SCENE_CHANGED if verdict == SCENE_CHANGED else STEADY
        if verdict != SCENE_CHANGED:
            self.M = np.float32(M)
        return True
