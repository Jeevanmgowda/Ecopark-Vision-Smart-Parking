"""Train the generic network on real cameras. Run from project root: python -m tools.train_camera [--svm | --final]

Needs data/patches.npz (datasets/download.py, then datasets/prepare.py) and requirements-train.txt.
UFPR04 and CNR-EXT 8 choose the epoch and the blend; UFPR05 and CNR-EXT 9 are only scored.
"""

import hashlib
import json
import sys
from pathlib import Path

import cv2
import joblib
import numpy as np
import torch

from ecopark import data_root, parknet
from ecopark import training as t
from tools import retune_ensemble
from tools.make_recordings import training_patches

OUT = Path("models/camera_real")
VAL = ("UFPR04", "CNR-EXT-camera8")
TEST = ("UFPR05", "CNR-EXT-camera9")
EPOCHS = 14
SIM_VIEWS = 60


def prepare():
    with np.load(Path(data_root()) / "patches.npz", allow_pickle=False) as d:
        g, y, w = d["group"].astype(str), d["y"].astype(int), d["weather"].astype(str)
        X = d["X"]
        day = d["day"].astype(str)
    assert X.shape == (len(y), 64, 64, 3) and np.isin(y, [0, 1]).all()
    real = np.array(
        [
            s.startswith(("CNR-EXT-camera", "CNRPark-"))
            or s in ("PUCPR", "UFPR04", "UFPR05")
            for s in g
        ]
    )
    seen, conflicts = {}, set()
    for i in np.flatnonzero(real):
        key = hashlib.blake2b(X[i], digest_size=16).digest()
        prior = seen.setdefault(key, i)
        if y[prior] != y[i] or g[prior] != g[i]:
            conflicts.add(key)
    keep = np.array([v for k, v in seen.items() if k not in conflicts])
    # Days that test a camera's own model must not reach it through the generic one either.
    calibration = OUT / "calibration.json"
    for cam in json.loads(calibration.read_text())["cameras"] if calibration.exists() else []:
        if cam["camera"] not in VAL + TEST:
            keep = keep[~((g[keep] == cam["camera"]) & np.isin(day[keep], cam["test_days"]))]
    group = g[keep]
    split = {
        "train": keep[~np.isin(group, VAL + TEST)],
        "validation": keep[np.isin(group, VAL)],
        "test": keep[np.isin(group, TEST)],
    }
    assert set(VAL + TEST) <= set(group)
    audit = {
        "cache": len(y),
        "real": int(real.sum()),
        "left_out": int(real.sum() - len(keep)),
    }
    for name, idx in split.items():
        assert len(np.unique(y[idx])) == 2
        audit[name] = {s: int(sum(g[idx] == s)) for s in sorted(set(g[idx]))}
    np.savez(OUT / "split.npz", **split)
    print(audit, flush=True)
    return X, y, g, w, split, audit


def final():
    """Refit on every camera with the settings the normal run chose. This is the network the app ships.

    No camera is left to test it on, so quote the normal run's unseen-camera scores for it."""
    with np.load(Path(data_root()) / "patches.npz", allow_pickle=False) as d:
        X, y, g, day = d["X"], d["y"].astype(int), d["group"].astype(str), d["day"].astype(str)
    rows = np.concatenate(list(np.load(OUT / "split.npz").values()))
    for cam in json.loads((OUT / "calibration.json").read_text())["cameras"]:
        rows = rows[~((g[rows] == cam["camera"]) & np.isin(day[rows], cam["test_days"]))]
    sX, sy, _ = training_patches(SIM_VIEWS, seed=1)
    X, y, g = np.concatenate([X, sX]), np.concatenate([y, sy]), np.concatenate([g, ["SIM"] * len(sy)])
    rows = np.concatenate([rows, np.arange(len(y) - len(sy), len(y))])
    net, _ = parknet.fit(X, y, rows, None, EPOCHS, 0.004, weight=balanced(g[rows], y[rows]),
                         log=lambda m: print(m, flush=True))
    torch.save(net.state_dict(), OUT / "best.pt")
    parknet.export(net, OUT / "cnn.onnx", X[rows[:64]])
    path = OUT / "metrics.json"
    report = json.loads(path.read_text())
    report["shipped"] = {"trained_on": sorted(set(g[rows])), "crops": len(rows),
                         "note": "The scores in this file are from the run that left the test cameras out."}
    path.write_text(json.dumps(report, indent=2), encoding="utf8")


def balanced(group, y):
    """Every camera counts the same, and free and taken bays count the same within it."""
    _, which, count = np.unique(np.char.add(group.astype(str), y.astype(str)), return_inverse=True, return_counts=True)
    return 1 / count[which]


def main():
    if "--final" in sys.argv:
        return final()
    retrain_svm = "--svm" in sys.argv
    OUT.mkdir(parents=True, exist_ok=True)
    cv2.setNumThreads(4)
    X, y, g, w, split, audit = prepare()
    # Simulated night, fog and rain from cameras and seeds the bundled clips do not use.
    sX, sy, _ = training_patches(SIM_VIEWS, seed=1)
    vX, vy, _ = training_patches(SIM_VIEWS // 5, seed=2)
    n = len(y)
    allX, ally = np.concatenate([X, sX, vX]), np.concatenate([y, sy, vy])
    group = np.concatenate([g, ["SIM"] * len(sy), ["SIM-validation"] * len(vy)])
    audit["train"]["SIM"], audit["validation"]["SIM-validation"] = len(sy), len(vy)
    tr = np.concatenate([split["train"], np.arange(n, n + len(sy))])
    va = np.concatenate([split["validation"], np.arange(n + len(sy), len(ally))])
    net, history = parknet.fit(allX, ally, tr, va, EPOCHS, 0.004, weight=balanced(group[tr], ally[tr]),
                               log=lambda m: print(m, flush=True))
    torch.save(net.state_dict(), OUT / "best.pt")
    parknet.export(net, OUT / "cnn.onnx", allX[va[:64]])
    if retrain_svm:
        joblib.dump(t.train_hog_svm(X[split["train"]], y[split["train"]], max_train=20000,
                                    groups=g[split["train"]], seed=42), OUT / "hog_svm.joblib")
    path = OUT / "metrics.json"
    report = json.loads(path.read_text()) if path.exists() else {"models": {}}
    report.update(dataset=audit, seed=42, architecture="ParkNet", epochs=history)
    path.write_text(json.dumps(report, indent=2), encoding="utf8")
    retune_ensemble.main()  # picks the blend on validation cameras, then scores the unseen ones


if __name__ == "__main__":
    main()
