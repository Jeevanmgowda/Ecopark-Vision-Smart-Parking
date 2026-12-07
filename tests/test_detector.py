import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ecopark import load_config  # noqa: E402
from ecopark.ai_model import SlotClassifiers  # noqa: E402
from ecopark.calibrate import calibrate  # noqa: E402
from ecopark.detector import Debouncer, ThresholdDetector, slot_patches  # noqa: E402
from ecopark.layout import map_truth, poly_iou  # noqa: E402
from ecopark.simulator import ParkingSimulator  # noqa: E402


def _frames(n=60, seed=99):
    cfg = load_config()
    sim = ParkingSimulator(cfg, seed=seed)
    out = []
    for k in range(n * 8):
        sim.step()
        if k % 8 == 0:
            out.append((sim.render(), sim.truth()))
    return cfg, sim, out


def test_threshold_detector_reasonable():
    cfg, sim, frames = _frames()
    det = ThresholdDetector(cfg)
    correct = total = 0
    for f, t in frames:
        p, _ = det.predict_proba(slot_patches(f, sim.slots, margin=cfg["detector"]["roi_margin"]))
        correct += int(((p > 0.5).astype(int) == np.array(t)).sum())
        total += len(t)
    assert correct / total >= 0.90


def test_ai_ensemble_accuracy_at_least_95pct():
    cfg, sim, frames = _frames(seed=123)
    clf = SlotClassifiers()
    assert clf.available, "train models first: python train.py"
    det = ThresholdDetector(cfg)
    w = cfg["ensemble_weights"]
    correct = total = 0
    for f, t in frames:
        P = slot_patches(f, sim.slots, margin=cfg["detector"]["roi_margin"])
        probs = {"threshold": det.predict_proba(P)[0]}
        if "hog_svm" in clf.available:
            probs["hog_svm"] = clf.predict_svm(P)
        if "cnn" in clf.available:
            probs["cnn"] = clf.predict_cnn(P)
        ens = sum(w[k] * v for k, v in probs.items()) / sum(w[k] for k in probs)
        correct += int(((ens > 0.5).astype(int) == np.array(t)).sum())
        total += len(t)
    assert correct / total >= 0.95


def test_hough_calibration_recovers_layout():
    cfg = load_config()
    sim = ParkingSimulator(cfg)
    slots, info = calibrate(sim.render(empty=True))
    assert len(slots) == len(sim.slots)
    ious = [max(poly_iou(s["poly"], p) for p in sim.polys) for s in slots]
    assert np.mean(ious) > 0.85


def test_truth_mapping_by_iou():
    cfg = load_config()
    sim = ParkingSimulator(cfg)
    truth = list(range(len(sim.slots)))
    mapped = map_truth(sim.slots[::-1], sim.polys, truth)
    assert mapped == truth[::-1]


def test_debouncer_needs_consecutive_frames():
    d = Debouncer(3)
    assert d.update([0, 0]) == [0, 0]
    assert d.update([1, 0]) == [0, 0]
    assert d.update([1, 0]) == [0, 0]
    assert d.update([1, 0]) == [1, 0]
