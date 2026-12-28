"""Fine-tune the occupancy CNN on verified generated datasets, as a candidate that never replaces the live model.

    python -m tools.train_generated                      # train + compare, writes models/candidates/<time>/
    python -m tools.train_generated --promote <folder>   # make a candidate live (the old model is kept)

Only ground-truth and human-verified samples are used, split by recording. The candidate is compared with
the live model on recordings it never saw and on the original held-out cameras, so that gains on a new lot
cannot hide a loss elsewhere.
"""
import argparse
import json
import shutil
import time
from pathlib import Path

import numpy as np

from ecopark import data_root
from ecopark import training as t

LIVE = Path("models/camera_real")
OUT = Path("models/candidates")


def compare(X, y, models):
    return {name: t.metrics(y, (t.predict_cnn_onnx(str(p), X) > 0.5).astype(int)) for name, p in models.items()}


def train(folder=None, epochs=6, generic=12000):
    import torch

    from tools.train_camera import fit
    X, y, source, part = t.load_generated(folder)
    counts = {p: np.bincount(y[part == p], minlength=2).tolist() for p in ("train", "val", "test")}
    print("verified samples [available, occupied]:", counts, "recordings:", len(set(source)))
    if min(counts["train"]) < 20 or min(counts["test"]) < 5:
        raise SystemExit("Not enough verified data: 20 of each label are needed for training and 5 of each for testing. "
                         "Whole recordings go to one split, so label bays from several different recordings.")
    torch.manual_seed(42)
    rng = np.random.default_rng(42)
    with np.load(Path(data_root()) / "patches.npz", allow_pickle=False) as d:
        split = np.load(LIVE / "split.npz")
        pick = np.sort(rng.choice(split["train"], generic, replace=False))
        held = np.sort(rng.choice(split["test"], 4000, replace=False))
        allx, ally = d["X"], d["y"].astype(int)
        check = np.sort(rng.choice(split["validation"], 3000, replace=False))
        gX, gy, hX, hy, vX, vy = (a[i] for i in (pick, held, check) for a in (allx, ally))
        del allx
    tr, va, te = (part == p for p in ("train", "val", "test"))
    # The best epoch is picked on new validation recordings plus the original validation cameras.
    # Repeat the new samples until they weigh about as much as the generic ones.
    again = max(1, min(20, generic // (2 * tr.sum())))
    data = np.concatenate([gX, np.repeat(X[tr], again, 0), X[va], vX])
    labels = np.concatenate([gy, np.repeat(y[tr], again), y[va], vy])
    n = len(gX) + tr.sum() * again
    out = OUT / time.strftime("%Y%m%d_%H%M%S")
    out.mkdir(parents=True)
    fit(data, labels, np.arange(n), np.arange(n, len(data)), epochs=epochs, init=LIVE / "best.pt", lr=0.001, out=out)
    models = {"live": LIVE / "cnn.onnx", "candidate": out / "cnn.onnx"}
    report = {"created": out.name, "samples": counts, "recordings": {p: sorted(set(source[part == p])) for p in counts},
              "unseen_recordings": compare(X[te], y[te], models), "original_held_out_cameras": compare(hX, hy, models)}
    a, b = (report[k] for k in ("unseen_recordings", "original_held_out_cameras"))
    report["recommended"] = bool(a["live"]["n"] >= 100 and a["candidate"]["accuracy"] > a["live"]["accuracy"]
                                 and b["candidate"]["accuracy"] >= b["live"]["accuracy"] - 0.005)
    (out / "report.json").write_text(json.dumps(report, indent=1), encoding="utf8")
    for k in ("unseen_recordings", "original_held_out_cameras"):
        print(k, {m: round(r["accuracy"], 4) for m, r in report[k].items()}, "n =", report[k]["live"]["n"])
    print("candidate:", out, "| recommended" if report["recommended"] else "| keep the live model (needs 100+ unseen samples, a gain there and no loss elsewhere)")
    return report


def promote(folder):
    src = Path(folder) / "cnn.onnx"
    if not src.is_file():
        raise SystemExit("That folder has no cnn.onnx.")
    backup = LIVE / f"cnn.before_{time.strftime('%Y%m%d_%H%M%S')}.onnx"
    shutil.copy2(LIVE / "cnn.onnx", backup)
    shutil.copy2(src, LIVE / "cnn.onnx")
    print("Live model replaced. Restart the app. To go back, copy", backup, "over", LIVE / "cnn.onnx")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, help="folder with ds_* datasets (default: datasets/generated)")
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--promote", help="candidate folder to make live")
    a = ap.parse_args()
    promote(a.promote) if a.promote else train(a.data, a.epochs)
