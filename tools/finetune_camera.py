"""Camera-specific CNN for a fixed PKLot camera, fine-tuned offline from the generic CNN.

Run from project root after tools.calibrate_camera: python -m tools.finetune_camera [UFPR05]
Trains on half of the camera's fit days plus generic training patches, picks the
epoch and cutoff on the other half, and reports once on the held-out test days.
The generic model and its unseen-camera metrics are untouched.
"""

import json
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np
import torch

from ecopark import data_root
from ecopark import training as t
from tools.calibrate_camera import OUT, MISS_COST, logit, patches, scores
from tools.train_camera import fit

GENERIC = 20000


def main(lot="UFPR05"):
    torch.manual_seed(42)
    rng = np.random.default_rng(42)
    path = OUT / "calibration.json"
    cameras = json.loads(path.read_text())["cameras"]
    cam = next(c for c in cameras if c["camera"] == lot)
    X, y, day, weather, bay, _ = patches(lot)
    fit_days = sorted(cam["fit_days"])
    A, B = np.isin(day, fit_days[0::2]), np.isin(day, fit_days[1::2])
    T, R = np.isin(day, cam["test_days"]), np.isin(day, cam["recording_days"])

    with np.load(Path(data_root()) / "patches.npz", allow_pickle=False) as d:
        train = np.load(OUT / "split.npz")["train"]
        # Patches of this camera carry no day, so they could come from its test days: leave them out.
        train = train[d["group"][train].astype(str) != lot]
        pick = np.sort(rng.choice(train, GENERIC, replace=False))
        gX, gy = d["X"][pick], d["y"][pick].astype(int)
    allX = np.concatenate([gX, X])
    ally = np.concatenate([gy, y])
    tr = np.concatenate([np.arange(GENERIC), GENERIC + np.flatnonzero(A)])
    va = GENERIC + np.flatnonzero(B)

    with tempfile.TemporaryDirectory() as tmp:
        fit(allX, ally, tr, va, epochs=6, init=OUT / "best.pt", lr=0.001, out=Path(tmp))
        dest = OUT / "cameras" / f"{lot.lower()}_cnn.onnx"
        dest.parent.mkdir(exist_ok=True)
        shutil.copy(Path(tmp) / "cnn.onnx", dest)
    p = t.predict_cnn_onnx(str(dest), X)

    def cost(m, c):
        pred = p[m] > c
        return np.mean(pred[y[m] == 0]) + MISS_COST * np.mean(~pred[y[m] == 1])

    cutoff = float(min(np.arange(0.05, 0.96, 0.01), key=lambda c: (cost(B, c), abs(c - 0.5))))
    # Previous pipeline: generic ensemble plus the per-bay offsets.
    metrics = json.loads((OUT / "metrics.json").read_text())
    w, base_cut = metrics["ensemble_weights"], metrics["ensemble_threshold"]
    from ecopark.ai_model import SlotClassifiers

    clf = SlotClassifiers(str(OUT))
    batch = range(0, len(X), 512)
    ens = (
        w["cnn"] * np.concatenate([clf.predict_cnn(list(X[k : k + 512])) for k in batch])
        + w["hog_svm"] * np.concatenate([clf.predict_svm(list(X[k : k + 512])) for k in batch])
    ) / (w["cnn"] + w["hog_svm"])
    before = logit(ens) - logit(base_cut) + np.array(cam["offsets"])[bay] > 0
    after = p > cutoff
    report = {}
    for name, m in {"test": T, "recording_days": R}.items():
        for wx in ("all", "sunny", "cloudy", "rainy"):
            k = m if wx == "all" else m & (weather == wx)
            if k.any():
                report[f"{name}_{wx}"] = {
                    "per_bay_offsets": scores(y[k], before[k]),
                    "camera_cnn": scores(y[k], after[k]),
                }
    cam.update(
        cnn=dest.relative_to(OUT).as_posix(),
        cnn_cutoff=cutoff,
        cnn_train_days=fit_days[0::2],
        cnn_select_days=fit_days[1::2],
        cnn_report=report,
    )
    path.write_text(json.dumps({"cameras": cameras}, indent=1), encoding="utf8")
    for k, v in report.items():
        print(k, {m: {s: round(x, 3) for s, x in r.items() if s != "n"} for m, r in v.items()})


if __name__ == "__main__":
    main(*sys.argv[1:])
