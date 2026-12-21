"""Reproducible real-camera training. Run from project root: python -m tools.train_camera"""

import hashlib
import json
import time
from pathlib import Path

import cv2
import joblib
import numpy as np
import torch
from torch import nn

from ecopark import data_root
from ecopark import training as t

OUT = Path("models/camera_real")
VAL = ("UFPR04", "CNR-EXT-camera8")
TEST = ("UFPR05", "CNR-EXT-camera9")


def prepare():
    with np.load(Path(data_root()) / "patches.npz", allow_pickle=False) as d:
        g, y, w = d["group"].astype(str), d["y"].astype(int), d["weather"].astype(str)
        X = d["X"]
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
        "duplicate_or_conflicting": int(real.sum() - len(keep)),
    }
    for name, idx in split.items():
        assert len(np.unique(y[idx])) == 2
        audit[name] = {s: int(sum(g[idx] == s)) for s in sorted(set(g[idx]))}
    np.savez(OUT / "split.npz", **split)
    print(audit, flush=True)
    return X, y, g, w, split, audit


def fit(X, y, tr, va, epochs=8, init=None, lr=0.004, out=OUT):
    # Downsample early to keep CPU training and multi-bay inference affordable.
    layers = []
    c = 3
    for width in [16, 32, 64, 96]:
        layers.extend(
            [
                nn.Conv2d(c, width, 3, stride=2, padding=1, bias=False),
                nn.BatchNorm2d(width),
                nn.ReLU(),
            ]
        )
        c = width
    net = nn.Sequential(
        *layers, nn.AvgPool2d(2), nn.Flatten(), nn.Dropout(0.25), nn.Linear(384, 2)
    ).to(memory_format=torch.channels_last)
    if init:
        net.load_state_dict(torch.load(init, weights_only=True))
    rng = np.random.default_rng(42)
    opt = torch.optim.AdamW(net.parameters(), weight_decay=0.001)
    bs = 256
    sched = torch.optim.lr_scheduler.OneCycleLR(
        opt, lr, epochs=epochs, steps_per_epoch=(len(tr) + bs - 1) // bs
    )
    loss = nn.CrossEntropyLoss(
        weight=torch.tensor(len(tr) / (2 * np.bincount(y[tr])), dtype=torch.float32),
        label_smoothing=0.01,
    )
    best = -1
    history = []
    start = time.time()

    def batch(idx):
        return torch.from_numpy(X[idx]).permute(0, 3, 1, 2).float().div_(255)

    for epoch in range(epochs):
        net.train()
        order = rng.permutation(tr)
        for i in range(0, len(order), bs):
            idx = order[i : i + bs]
            x = batch(idx)
            if rng.random() < 0.5:
                x = x.flip(3)
            x = (
                x * torch.empty(len(idx), 1, 1, 1).uniform_(0.72, 1.25)
                + torch.empty(len(idx), 3, 1, 1).uniform_(-0.06, 0.06)
            ).clamp_(0, 1)
            opt.zero_grad(set_to_none=True)
            cost = loss(net(x), torch.from_numpy(y[idx]).long())
            cost.backward()
            opt.step()
            sched.step()
        net.eval()
        with torch.no_grad():
            pred = torch.cat(
                [net(batch(va[i : i + bs])).argmax(1) for i in range(0, len(va), bs)]
            ).numpy()
        m = t.metrics(y[va], pred)
        history.append(m)
        score = (m["accuracy"] + m["f1"]) / 2
        print(epoch + 1, m, round(time.time() - start, 1), flush=True)
        if score > best:
            best = score
            torch.save(net.state_dict(), out / "best.pt")
    net.load_state_dict(torch.load(out / "best.pt", weights_only=True))
    t.export_onnx(net, str(out / "cnn.onnx"))
    with torch.no_grad():
        ref = net(batch(va[:64])).softmax(1)[:, 1].numpy()
    np.testing.assert_allclose(
        ref, t.predict_cnn_onnx(str(out / "cnn.onnx"), X[va[:64]]), atol=1e-4
    )
    return history


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(6)
    cv2.setNumThreads(4)
    torch.manual_seed(42)
    np.random.seed(42)
    X, y, g, w, split, audit = prepare()
    tr, va, te = split.values()
    history = fit(X, y, tr, va)
    clf = t.train_hog_svm(X[tr], y[tr], max_train=20000, groups=g[tr], seed=42)
    joblib.dump(clf, OUT / "hog_svm.joblib")

    def probabilities(idx):
        return t.predict_cnn_onnx(str(OUT / "cnn.onnx"), X[idx]), t.predict_hog_svm(
            clf, X[idx]
        )

    a, b = probabilities(va)

    def quality(weight, cutoff):
        p = weight * a + (1 - weight) * b > cutoff
        tp = np.sum(p & (y[va] == 1))
        f1 = 2 * tp / (p.sum() + y[va].sum())
        return 0.5 * (f1 + np.mean(p == y[va]))

    score, weight, cutoff = max(
        (quality(k / 20, c / 100), k / 20, c / 100)
        for k in range(21)
        for c in range(15, 86)
    )
    report = {
        "dataset": audit,
        "seed": 42,
        "epochs": history,
        "validation_score": score,
        "ensemble_weights": {"cnn": weight, "hog_svm": 1 - weight, "threshold": 0},
        "ensemble_threshold": cutoff,
        "models": {},
    }
    a, b = probabilities(te)
    for name, p in {
        "cnn": a > 0.5,
        "hog_svm": b > 0.5,
        "ensemble": weight * a + (1 - weight) * b > cutoff,
    }.items():
        report["models"][name] = t.metrics(y[te], p, g[te], w[te])
        print(name, report["models"][name], flush=True)
    (OUT / "metrics.json").write_text(json.dumps(report, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
