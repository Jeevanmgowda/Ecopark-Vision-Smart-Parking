"""Score the shipped camera models through the runtime path. Run: python -m tools.evaluate_camera

Uses the saved camera-disjoint split (models/camera_real/split.npz) and the same
SlotClassifiers + ensemble rule the Engine runs, so preprocessing and class order
are checked too. UFPR04 is cropped again from its photos. Writes reports/camera_evaluation.json.
"""

import json
import time
from pathlib import Path

import cv2
import numpy as np

from ecopark import data_root
from ecopark.ai_model import SlotClassifiers
from ecopark.training import metrics
from tools.retune_ensemble import validation

MODELS = Path("models/camera_real")


def main():
    cv2.setNumThreads(1)  # a 1-vCPU hosted instance
    shipped = json.loads((MODELS / "metrics.json").read_text())
    weights, cutoff = shipped["ensemble_weights"], shipped["ensemble_threshold"]
    test = np.load(MODELS / "split.npz")["test"]
    with np.load(Path(data_root()) / "patches.npz") as d:
        X, y, g, w = d["X"], d["y"].astype(int), d["group"].astype(str), d["weather"].astype(str)
    sets = {"validation": validation(X, y, g, w), "test": (X[test], y[test], g[test], w[test])}
    clf = SlotClassifiers(str(MODELS))
    report = {"ensemble_weights": weights, "ensemble_threshold": cutoff}
    for name, (X, y, g, w) in sets.items():
        probs = {"hog_svm": [], "cnn": []}
        for i in range(0, len(X), 512):
            patches = list(X[i : i + 512])
            probs["hog_svm"].append(clf.predict_svm(patches))
            probs["cnn"].append(clf.predict_cnn(patches))
        probs = {k: np.concatenate(v) for k, v in probs.items()}
        den = sum(weights[k] for k in probs)
        probs["ensemble"] = sum(weights[k] * probs[k] for k in probs) / den
        report[name] = {
            m: metrics(y, (p > (cutoff if m == "ensemble" else 0.5)).astype(int), g, w)
            for m, p in probs.items()
        }
        # Fraction of truly empty bays shown as occupied: what a driver experiences.
        for m, r in report[name].items():
            (tn, fp), (fn, tp) = r["confusion"]
            r["false_occupied_rate"] = fp / (tn + fp)
            r["missed_occupied_rate"] = fn / (fn + tp)
    # Latency for one 100-bay frame (PUCPR size), median of 20 runs.
    patches = list(sets["test"][0][:100])
    for m, fn in (("hog_svm", clf.predict_svm), ("cnn", clf.predict_cnn)):
        runs = []
        for _ in range(20):
            t = time.perf_counter()
            fn(patches)
            runs.append(time.perf_counter() - t)
        report.setdefault("latency_ms_per_100_bays", {})[m] = round(1000 * float(np.median(runs)), 1)
    out = Path("reports/camera_evaluation.json")
    out.write_text(json.dumps(report, indent=1, default=float))
    for name in ("validation", "test"):
        for m, r in report[name].items():
            print(name, m, {k: round(r[k], 4) for k in ("accuracy", "precision", "recall", "f1", "false_occupied_rate")},
                  "per_group", {k: round(v, 4) for k, v in r.get("per_group", {}).items()})
    print("latency", report["latency_ms_per_100_bays"])
    return report


if __name__ == "__main__":
    main()
