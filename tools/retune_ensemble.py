"""Choose the generic blend's weights and cutoff on validation cameras, without retraining.

Run from project root: python -m tools.retune_ensemble
Updates models/camera_real/metrics.json, then rewrites reports/camera_evaluation.json.
"""

import json
import random
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

from ecopark import data_root
from ecopark.ai_model import SlotClassifiers
from ecopark.camera import parse_pklot_xml
from ecopark.layout import warp_patch
from tools.calibrate_camera import MISS_COST, OUT
from tools.make_recordings import training_patches

PER_CLASS = 3000


def _crops(xml):
    img = cv2.imread(str(xml.with_suffix(".jpg")))
    polys, truth, _ = parse_pklot_xml(str(xml))
    rng, out = random.Random(xml.name), []
    for label in (0, 1):
        bays = [i for i, t in enumerate(truth) if t == label]
        for i in rng.sample(bays, min(8, len(bays))):
            out.append((warp_patch(img, polys[i], size=64, margin=0.12), label, xml.parts[-3].lower()))
    return out


def validation(X, y, g, w):
    """The saved validation split, with UFPR04 cropped again from its photos.

    patches.npz holds UFPR04 crops made while order_quad collapsed diagonal bays."""
    keep = np.load(OUT / "split.npz")["validation"]
    keep = keep[g[keep] != "UFPR04"]
    root = next(Path(data_root()).glob("PKLot/**/PKLot/UFPR04"))
    xmls = [f for f in sorted(root.glob("*/*/*.xml")) if f.with_suffix(".jpg").exists()]
    with ThreadPoolExecutor(6) as pool:
        crops = [c for found in pool.map(_crops, xmls) for c in found]
    rng, pick = random.Random(42), []
    for label in (0, 1):
        pick += rng.sample([c for c in crops if c[1] == label], PER_CLASS)
    return (
        np.concatenate([X[keep], [c[0] for c in pick]]),
        np.concatenate([y[keep], [c[1] for c in pick]]),
        np.concatenate([g[keep], ["UFPR04"] * len(pick)]),
        np.concatenate([w[keep], [c[2] for c in pick]]),
    )


def choose(cnn, hog, y, g):
    """(cost, CNN weight, cutoff). Sending a driver to a taken bay costs MISS_COST hidden free bays.
    The cost is averaged over cameras, so no camera counts more for having more crops."""
    parts = [((g == k) & (y == 0), (g == k) & (y == 1)) for k in np.unique(g)]

    def cost(weight, cutoff):
        busy = weight * cnn + (1 - weight) * hog > cutoff
        return float(np.mean([np.mean(busy[free]) + MISS_COST * np.mean(~busy[taken]) for free, taken in parts]))

    grid = [(k / 20, c / 100) for k in range(21) for c in range(15, 86)]
    weight, cutoff = min(grid, key=lambda s: (cost(*s), abs(s[1] - 0.5)))
    return cost(weight, cutoff), weight, cutoff


def main():
    from tools import evaluate_camera

    with np.load(Path(data_root()) / "patches.npz") as d:
        X, y, g, _ = validation(
            d["X"], d["y"].astype(int), d["group"].astype(str), d["weather"].astype(str)
        )
    sX, sy, _ = training_patches(12, seed=2)  # simulated night, fog and rain, unlike the bundled clips
    X, y, g = np.concatenate([X, sX]), np.concatenate([y, sy]), np.concatenate([g, ["SIM"] * len(sy)])
    clf = SlotClassifiers(str(OUT))
    batches = [list(X[i : i + 512]) for i in range(0, len(X), 512)]
    cost, weight, cutoff = choose(
        np.concatenate([clf.predict_cnn(b) for b in batches]),
        np.concatenate([clf.predict_svm(b) for b in batches]),
        y,
        g,
    )
    path = OUT / "metrics.json"
    report = json.loads(path.read_text())
    report.pop("validation_score", None)
    report["validation_cost"] = cost
    report["ensemble_weights"] = {"cnn": weight, "hog_svm": round(1 - weight, 2), "threshold": 0}
    report["ensemble_threshold"] = cutoff
    path.write_text(json.dumps(report, indent=2), encoding="utf8")
    print("chosen", report["ensemble_weights"], cutoff, "validation cost", round(cost, 4), flush=True)
    # Test cameras are scored only after the choice is fixed.
    tested = evaluate_camera.main()["test"]
    report["models"] = {
        m: {k: v for k, v in r.items() if not k.endswith("_rate")} for m, r in tested.items()
    }
    path.write_text(json.dumps(report, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
