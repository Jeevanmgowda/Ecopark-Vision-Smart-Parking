"""AI layer: learned slot classifiers, occupancy forecaster and smart guidance."""
import math
import json
import os

import joblib
import numpy as np

from . import path
from .features import batch_features, cnn_blob
from .layout import centroid, poly_iou


class SlotClassifiers:
    """Loads Model A (HOG + calibrated linear SVM) and Model B (tiny CNN exported to ONNX, run via cv2.dnn)."""

    def __init__(self, directory=None):
        self.directory = directory or path("models")
        self.svm = None
        self.cnn = None
        self.reload()

    def reload(self):
        fp = os.path.join(self.directory, "hog_svm.joblib")
        self.svm = joblib.load(fp) if os.path.exists(fp) else None
        op = os.path.join(self.directory, "cnn.onnx")
        self.cnn = None
        if os.path.exists(op):
            try:
                import cv2
                self.cnn = cv2.dnn.readNetFromONNX(op)
            except Exception as e:  # pragma: no cover
                print("[ai] could not load CNN:", e)
        cp = os.path.join(self.directory, "calibration.json")
        # Per-bay corrections for known fixed cameras, fitted by tools/calibrate_camera.py.
        self.calibration = json.load(open(cp, encoding="utf8"))["cameras"] if os.path.exists(cp) else []
        for cam in self.calibration:
            if cam.get("cnn"):
                import cv2
                cam["net"] = cv2.dnn.readNetFromONNX(os.path.join(self.directory, cam["cnn"]))

    def match(self, polys):
        """The calibrated camera these bays belong to, and {bay index: that camera's bay index}, or (None, {})."""
        # A camera moved between days has several views; the first matching view wins.
        for cam in self.calibration:
            for view in cam.get("views") or [cam["polys"]]:
                hits = {}
                for i, p in enumerate(polys):
                    best = max(range(len(view)), key=lambda j: poly_iou(p, view[j]))
                    if poly_iou(p, view[best]) >= 0.5:
                        hits[i] = best
                # Only the same camera view: a few bays overlapping by chance must not count.
                if len(hits) >= max(3, len(polys) / 2):
                    return cam, hits
        return None, {}

    @property
    def available(self):
        out = []
        if self.svm is not None:
            out.append("hog_svm")
        if self.cnn is not None:
            out.append("cnn")
        return out

    def predict_svm(self, patches):
        if self.svm is None or not patches:
            return None
        return self.svm.predict_proba(batch_features(patches))[:, 1]

    def predict_cnn(self, patches, net=None):
        net = net or self.cnn
        if net is None or not patches:
            return None
        net.setInput(cnn_blob(patches))
        logits = net.forward()
        e = np.exp(logits - logits.max(1, keepdims=True))
        return (e / e.sum(1, keepdims=True))[:, 1]


# ------------------------------------------------------------------ forecasting
def _feat(hour, occ_now, occ_prev):
    a = 2 * math.pi * hour / 24.0
    return [math.sin(a), math.cos(a), math.sin(2 * a), math.cos(2 * a), occ_now, occ_now - occ_prev]


class OccupancyForecaster:
    """Gradient-boosted regressors predicting occupancy +15/+30/+60 min ahead.

    Pre-trained on several weeks of simulated demand, then used on any source
    (simulator clock, or wall clock for real video).
    """
    HORIZONS = (15, 30, 60)

    def __init__(self):
        self.models = None
        fp = path("models", "forecaster.joblib")
        if os.path.exists(fp):
            self.models = joblib.load(fp)

    def train_on_simulation(self, cfg, days=21, seed=3):
        from sklearn.ensemble import GradientBoostingRegressor
        from .simulator import ParkingSimulator
        sim = ParkingSimulator(cfg, seed=seed)
        step = 300.0  # 5-minute resolution
        series = []
        rng = np.random.default_rng(seed)
        for k in range(int(days * 86400 / step)):
            if k % 288 == 0:  # vary daily demand +-30 %
                sim.arrival_multiplier = float(rng.uniform(0.7, 1.3))
            sim.step(dt=step)
            series.append((sim.hour, sim.occupancy()))
        series = np.array(series)
        self.models = {}
        lag = 6  # 30 minutes
        for hz in self.HORIZONS:
            s = hz // 5
            X, y = [], []
            for i in range(lag, len(series) - s):
                X.append(_feat(series[i, 0], series[i, 1], series[i - lag, 1]))
                y.append(series[i + s, 1])
            m = GradientBoostingRegressor(n_estimators=150, max_depth=3, learning_rate=0.08, random_state=0)
            m.fit(np.array(X), np.array(y))
            self.models[hz] = m
        os.makedirs(path("models"), exist_ok=True)
        joblib.dump(self.models, path("models", "forecaster.joblib"))
        return self.models

    def predict(self, hour, occ_now, occ_30min_ago):
        if not self.models:
            return {}
        f = np.array([_feat(hour, occ_now, occ_30min_ago)])
        return {hz: float(np.clip(m.predict(f)[0], 0, 1)) for hz, m in self.models.items()}


# ------------------------------------------------------------------ guidance
def recommend_slot(slots, occupied, entrance, preferred_type="standard"):
    """Nearest detected-free slot to the entrance, respecting bay types (standard/accessible/ev/reserved)."""
    def _nearest(candidates):
        best, bi = None, None
        for i in candidates:
            cx, cy = centroid(slots[i]["poly"])
            d = math.hypot(cx - entrance[0], cy - entrance[1])
            if best is None or d < best:
                best, bi = d, i
        return bi, best

    free_idx = [i for i, o in enumerate(occupied) if not o]
    if not free_idx:
        return None, None
    pref = [i for i in free_idx if slots[i].get("type", "standard") == preferred_type]
    if pref:
        return _nearest(pref)
    if preferred_type == "standard":
        general = [i for i in free_idx if slots[i].get("type", "standard") not in ("accessible", "ev", "reserved")]
        if general:
            return _nearest(general)
    return None, None


def direction_hint(slot_poly, entrance, frame_h):
    cx, cy = centroid(slot_poly)
    side = "LEFT" if cy < entrance[1] - 20 else ("RIGHT" if cy > entrance[1] + 20 else "AHEAD")
    return side
