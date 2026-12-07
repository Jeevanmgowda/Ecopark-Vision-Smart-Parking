"""Training utilities: simulator patch generation, HOG-SVM, tiny CNN (-> ONNX), evaluation."""
import json
import os
import time

import joblib
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import LinearSVC

from . import data_root, load_config, path
from .detector import ThresholdDetector, slot_patches
from .features import batch_features, cnn_blob

MODELS = path("models")
REPORTS = path("reports")


# ---------------------------------------------------------------- data
def sim_patches(n_frames=400, seed=11, step_frames=6):
    """Labelled slot patches from the simulator across all lighting conditions."""
    from .simulator import ParkingSimulator
    cfg = load_config()
    sim = ParkingSimulator(cfg, seed=seed)
    X, y, g, w = [], [], [], []
    for k in range(n_frames * step_frames):
        sim.step()
        if k % step_frames:
            continue
        frame = sim.render()
        X += slot_patches(frame, sim.slots)
        y += sim.truth()
        h = sim.hour
        cond = "night" if (h < 6 or h > 19.5) else ("dusk" if (h < 7.5 or h > 18) else "day")
        g += ["SIM"] * len(sim.slots)
        w += [cond] * len(sim.slots)
    return np.stack(X), np.array(y, np.int64), np.array(g), np.array(w)


def load_dataset(include_sim=True, sim_frames=400):
    """Load data/patches.npz (built by datasets/prepare.py) and optionally add simulator patches."""
    parts = []
    npz = os.path.join(data_root(), "patches.npz")
    if os.path.exists(npz):
        d = np.load(npz, allow_pickle=True)
        parts.append((d["X"], d["y"], d["group"], d["weather"]))
    if include_sim or not parts:
        parts.append(sim_patches(sim_frames))
    X = np.concatenate([p[0] for p in parts])
    y = np.concatenate([p[1] for p in parts])
    g = np.concatenate([p[2] for p in parts])
    w = np.concatenate([p[3] for p in parts])
    return X, y, g, w


def split(groups, test_groups=None, seed=0, test_frac=0.2):
    """Hold out whole parking lots/cameras when real data exists (tests generalisation to unseen lots)."""
    rng = np.random.default_rng(seed)
    uniq = sorted(set(groups.tolist()))
    real = [u for u in uniq if u != "SIM"]
    if not test_groups and real:
        for pref in ("UFPR05", "CNRPark-B", "CNR-EXT-camera9"):
            if pref in real and len(real) > 1:
                test_groups = [pref]
                break
        else:
            test_groups = [real[len(real) // 2]] if len(real) > 1 else None
    if test_groups:
        test_mask = np.isin(groups, test_groups)
    else:
        test_mask = np.zeros(len(groups), bool)
        for u in uniq:  # random split inside each group
            gi = np.where(groups == u)[0]
            test_mask[rng.choice(gi, int(len(gi) * test_frac), replace=False)] = True
    sim_idx = np.where(groups == "SIM")[0]
    if test_groups and len(sim_idx):  # keep simulator represented in the test set too
        test_mask[rng.choice(sim_idx, int(len(sim_idx) * test_frac), replace=False)] = True
    idx = np.arange(len(groups))
    return idx[~test_mask], idx[test_mask]


# ---------------------------------------------------------------- metrics
def metrics(y, p, groups=None, weather=None):
    m = {
        "accuracy": float(accuracy_score(y, p)),
        "precision": float(precision_score(y, p, zero_division=0)),
        "recall": float(recall_score(y, p, zero_division=0)),
        "f1": float(f1_score(y, p, zero_division=0)),
        "confusion": confusion_matrix(y, p, labels=[0, 1]).tolist(),
        "n": int(len(y)),
    }
    for name, arr in (("per_group", groups), ("per_weather", weather)):
        if arr is not None:
            m[name] = {str(k): float(np.mean(p[arr == k] == y[arr == k])) for k in sorted(set(arr.tolist()))}
    return m


# ---------------------------------------------------------------- models
def train_hog_svm(X, y, max_train=40000, seed=0, log=print):
    import cv2
    rng = np.random.default_rng(seed)
    if len(X) > max_train:
        sel = rng.choice(len(X), max_train, replace=False)
        X, y = X[sel], y[sel]
    # Augment 30% of training patches with cast shadows & lighting shifts so HOG+SVM resists sunny shadows
    X_aug = X.copy()
    n_aug = int(len(X_aug) * 0.30)
    aug_idx = rng.choice(len(X_aug), n_aug, replace=False)
    yy, xx = np.mgrid[0:64, 0:64].astype(np.float32)
    for k in aug_idx:
        p = X_aug[k].astype(np.float32)
        if rng.random() < 0.7:
            ang = rng.uniform(0, 2 * np.pi)
            proj = (xx - 32) * np.cos(ang) + (yy - 32) * np.sin(ang) - rng.uniform(-16, 16)
            mask = 1.0 / (1.0 + np.exp(-proj / rng.uniform(2.0, 6.0)))
            sh = rng.uniform(0.42, 0.72) if rng.random() < 0.75 else rng.uniform(1.15, 1.35)
            p *= (1.0 - mask[..., None] * (1.0 - sh))
        else:
            p = p * rng.uniform(0.65, 1.35) + rng.uniform(-12, 12)
        if rng.random() < 0.25:
            p = cv2.GaussianBlur(p, (3, 3), 0)
        X_aug[k] = np.clip(p, 0, 255).astype(np.uint8)
    t0 = time.time()
    log(f"[HOG-SVM] extracting features for {len(X_aug)} patches ...")
    F = batch_features(list(X_aug))
    log(f"[HOG-SVM] fitting calibrated linear SVM ({F.shape[1]} features) ...")
    clf = make_pipeline(StandardScaler(), CalibratedClassifierCV(LinearSVC(C=0.01, max_iter=4000), cv=3))
    clf.fit(F, y)
    log(f"[HOG-SVM] done in {time.time() - t0:.1f}s")
    return clf


def predict_hog_svm(clf, X, batch=4000):
    out = []
    for i in range(0, len(X), batch):
        out.append(clf.predict_proba(batch_features(list(X[i:i + batch])))[:, 1])
    return np.concatenate(out) if out else np.zeros(0)


def build_cnn():
    import torch.nn as nn
    # Compact mAlexNet-inspired CNN (64x64 BGR -> 2 logits), ONNX opset 13 / cv2.dnn compatible
    return nn.Sequential(
        nn.Conv2d(3, 16, 5, padding=2), nn.BatchNorm2d(16), nn.ReLU(), nn.MaxPool2d(2),   # 32x32
        nn.Conv2d(16, 32, 3, padding=1), nn.BatchNorm2d(32), nn.ReLU(), nn.MaxPool2d(2),  # 16x16
        nn.Conv2d(32, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU(), nn.MaxPool2d(2),  # 8x8
        nn.Conv2d(64, 96, 3, padding=1), nn.BatchNorm2d(96), nn.ReLU(), nn.AdaptiveAvgPool2d(2),
        nn.Flatten(), nn.Dropout(0.3), nn.Linear(384, 64), nn.ReLU(), nn.Dropout(0.2), nn.Linear(64, 2),
    )


def _augment_cnn_batch(xb, rng):
    """Apply shadow, optical/perspective jitter, blur/noise, and partial occlusion in-batch."""
    import torch
    import torch.nn.functional as F

    b = xb.shape[0]
    # 1. Geometric / optical alignment jitter (flips + small rotation/scale/shift)
    hflip = torch.rand(b) < 0.5
    vflip = torch.rand(b) < 0.5
    xb[hflip] = xb[hflip].flip(3)
    xb[vflip] = xb[vflip].flip(2)
    if rng.random() < 0.6:
        angles = torch.empty(b).uniform_(-0.12, 0.12)  # ~ +/-7 deg
        scales = torch.empty(b).uniform_(0.92, 1.08)
        tx = torch.empty(b).uniform_(-0.07, 0.07)
        ty = torch.empty(b).uniform_(-0.07, 0.07)
        cos_a, sin_a = torch.cos(angles) / scales, torch.sin(angles) / scales
        theta = torch.zeros(b, 2, 3, dtype=xb.dtype)
        theta[:, 0, 0], theta[:, 0, 1], theta[:, 0, 2] = cos_a, -sin_a, tx
        theta[:, 1, 0], theta[:, 1, 1], theta[:, 1, 2] = sin_a, cos_a, ty
        grid = F.affine_grid(theta, xb.size(), align_corners=False)
        xb = F.grid_sample(xb, grid, mode="bilinear", padding_mode="border", align_corners=False)

    # 2. Lighting, color-temperature & contrast jitter
    gain = torch.empty(b, 1, 1, 1).uniform_(0.55, 1.40)
    ch_gain = torch.empty(b, 3, 1, 1).uniform_(0.88, 1.12)
    bias = torch.empty(b, 1, 1, 1).uniform_(-0.08, 0.08)
    xb = (xb * gain * ch_gain + bias).clamp(0, 1)

    # 3. Diagonal / cast shadow & sun-glare gradient (mimics tree/pole/adjacent-car shadows)
    if rng.random() < 0.65:
        coords = torch.linspace(-1.0, 1.0, 64)
        gy, gx = torch.meshgrid(coords, coords, indexing="ij")
        ang = float(rng.uniform(0, 2 * np.pi))
        offset = float(rng.uniform(-0.5, 0.5))
        sharpness = float(rng.uniform(4.0, 14.0))
        mask = torch.sigmoid(((gx * np.cos(ang) + gy * np.sin(ang)) - offset) * sharpness)
        factor = float(rng.uniform(0.38, 0.72)) if rng.random() < 0.75 else float(rng.uniform(1.15, 1.38))
        xb = (xb * (1.0 - mask.unsqueeze(0).unsqueeze(0) * (1.0 - factor))).clamp(0, 1)

    # 4. Partial obstacle / occlusion patch (tree branch, pole, bumper edge)
    if rng.random() < 0.35:
        y0, x0 = int(rng.integers(0, 44)), int(rng.integers(0, 44))
        h_s, w_s = int(rng.integers(10, 26)), int(rng.integers(10, 26))
        occ_val = float(rng.uniform(0.05, 0.35))
        xb[:, :, y0:min(64, y0 + h_s), x0:min(64, x0 + w_s)] *= occ_val

    # 5. Optical defocus blur + sensor noise (night / rain / fog)
    if rng.random() < 0.25:
        xb = 0.5 * xb + 0.5 * F.avg_pool2d(xb, kernel_size=3, stride=1, padding=1)
    if rng.random() < 0.25:
        xb = (xb + torch.randn_like(xb) * float(rng.uniform(0.01, 0.03))).clamp(0, 1)
    return xb


def train_cnn(X, y, epochs=8, seed=0, log=print, max_train=150000, batch_size=256):
    import copy
    import torch
    import torch.nn as nn
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    if len(X) > max_train:
        sel = rng.choice(len(X), max_train, replace=False)
        X, y = X[sel], y[sel]
    # 10% internal validation split for best-checkpoint selection
    perm_all = rng.permutation(len(X))
    n_val = max(1, int(0.1 * len(X)))
    val_idx, tr_idx = perm_all[:n_val], perm_all[n_val:]
    X_tr, y_tr = X[tr_idx], y[tr_idx]
    X_val, y_val = X[val_idx], y[val_idx]

    torch.set_num_threads(max(1, os.cpu_count() or 1))
    net = build_cnn()
    opt = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=1e-4)
    steps_per_ep = (len(X_tr) + batch_size - 1) // batch_size
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=3e-3, total_steps=epochs * steps_per_ep)
    lossf = nn.CrossEntropyLoss(label_smoothing=0.05)
    yt = torch.from_numpy(y_tr.astype(np.int64))
    t0 = time.time()
    best_f1, best_state = -1.0, copy.deepcopy(net.state_dict())
    for ep in range(epochs):
        net.train()
        perm = rng.permutation(len(X_tr))
        tot, correct, seen = 0.0, 0, 0
        for i in range(0, len(X_tr), batch_size):
            idx = perm[i:i + batch_size]
            xb = torch.from_numpy(np.ascontiguousarray(X_tr[idx].transpose(0, 3, 1, 2))).float() / 255.0
            xb = _augment_cnn_batch(xb, rng)
            yb = yt[idx]
            opt.zero_grad()
            out = net(xb)
            loss = lossf(out, yb)
            loss.backward()
            opt.step()
            sched.step()
            tot += loss.item() * len(idx)
            correct += (out.argmax(1) == yb).sum().item()
            seen += len(idx)
        net.eval()
        vp = []
        with torch.no_grad():
            for i in range(0, len(X_val), 512):
                vb = torch.from_numpy(np.ascontiguousarray(X_val[i:i + 512].transpose(0, 3, 1, 2))).float() / 255.0
                vp.append(net(vb).argmax(1).numpy())
        vp = np.concatenate(vp)
        val_f1 = float(f1_score(y_val, vp, zero_division=0))
        val_acc = float(accuracy_score(y_val, vp))
        if val_f1 > best_f1:
            best_f1 = val_f1
            best_state = copy.deepcopy(net.state_dict())
        log(f"[CNN] epoch {ep + 1}/{epochs}  loss {tot / seen:.4f}  train-acc {correct / seen:.4f}  "
            f"val-acc {val_acc:.4f}  val-f1 {val_f1:.4f}  ({time.time() - t0:.0f}s)")
    net.load_state_dict(best_state)
    net.eval()
    return net


def export_onnx(net, out_path):
    import torch
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    dummy = torch.zeros(1, 3, 64, 64)
    torch.onnx.export(net, dummy, out_path, input_names=["input"], output_names=["logits"],
                      opset_version=13, dynamo=False)
    return out_path


def predict_cnn_onnx(onnx_path, X, batch=512):
    """Run the exported network through OpenCV DNN - the same path used on the Raspberry Pi."""
    import cv2
    net = cv2.dnn.readNetFromONNX(onnx_path)
    out = []
    for i in range(0, len(X), batch):
        blob = cnn_blob(list(X[i:i + batch]))
        net.setInput(blob)
        logits = net.forward()
        e = np.exp(logits - logits.max(1, keepdims=True))
        out.append((e / e.sum(1, keepdims=True))[:, 1])
    return np.concatenate(out) if out else np.zeros(0)


def threshold_baseline(X_train, y_train, X_test):
    """Classic thresholding with the threshold tuned on the training set."""
    from .detector import classic_features
    ftr = np.array([classic_features(p)[0] for p in X_train])
    fte = np.array([classic_features(p)[0] for p in X_test])
    grid = np.linspace(0.005, 0.5, 120)
    best = max(grid, key=lambda t: np.mean((ftr > t) == y_train))
    return (fte > best).astype(int), float(best)


# ---------------------------------------------------------------- orchestration
def run_training(include_sim=True, sim_frames=400, epochs=6, test_groups=None, cnn=True, log=print,
                 max_train_svm=40000):
    os.makedirs(MODELS, exist_ok=True)
    os.makedirs(REPORTS, exist_ok=True)
    X, y, g, w = load_dataset(include_sim=include_sim, sim_frames=sim_frames)
    tr, te = split(g, test_groups)
    log(f"Dataset: {len(X)} patches  (occupied {int(y.sum())}, free {int(len(y) - y.sum())})  "
        f"groups={sorted(set(g.tolist()))}  train={len(tr)} test={len(te)}  test-groups={sorted(set(g[te].tolist()))}")
    report = {
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
        "dataset": {
            "total": int(len(X)), "occupied": int(y.sum()), "free": int(len(y) - y.sum()),
            "groups": {k: int((g == k).sum()) for k in sorted(set(g.tolist()))},
            "train": int(len(tr)), "test": int(len(te)),
            "test_groups": sorted(set(g[te].tolist())),
        },
        "models": {},
    }
    # classic baseline
    p_thr, thr = threshold_baseline(X[tr][:20000], y[tr][:20000], X[te])
    report["models"]["threshold"] = metrics(y[te], p_thr, g[te], w[te])
    report["models"]["threshold"]["tuned_threshold"] = thr
    log(f"[Threshold] test acc {report['models']['threshold']['accuracy']:.4f}")
    # HOG-SVM
    t0 = time.time()
    clf = train_hog_svm(X[tr], y[tr], max_train=max_train_svm, log=log)
    joblib.dump(clf, os.path.join(MODELS, "hog_svm.joblib"))
    p_svm = predict_hog_svm(clf, X[te])
    report["models"]["hog_svm"] = metrics(y[te], (p_svm > 0.5).astype(int), g[te], w[te])
    report["models"]["hog_svm"]["train_seconds"] = round(time.time() - t0, 1)
    log(f"[HOG-SVM] test acc {report['models']['hog_svm']['accuracy']:.4f}")
    probs = {"threshold": p_thr.astype(float), "hog_svm": p_svm}
    if cnn:
        try:
            t0 = time.time()
            net = train_cnn(X[tr], y[tr], epochs=epochs, log=log)
            onnx_path = export_onnx(net, os.path.join(MODELS, "cnn.onnx"))
            p_cnn = predict_cnn_onnx(onnx_path, X[te])
            report["models"]["cnn"] = metrics(y[te], (p_cnn > 0.5).astype(int), g[te], w[te])
            report["models"]["cnn"]["train_seconds"] = round(time.time() - t0, 1)
            log(f"[CNN/ONNX] test acc {report['models']['cnn']['accuracy']:.4f}")
            probs["cnn"] = p_cnn
        except ImportError:
            log("[CNN] torch not installed - skipping Model B")
    cfg = load_config()
    wts = cfg["ensemble_weights"]
    num = sum(wts[k] * v for k, v in probs.items())
    den = sum(wts[k] for k in probs)
    p_ens = (num / den > 0.5).astype(int)
    report["models"]["ensemble"] = metrics(y[te], p_ens, g[te], w[te])
    log(f"[Ensemble] test acc {report['models']['ensemble']['accuracy']:.4f}")
    # inference speed
    import cv2  # noqa
    sample = X[te][:200]
    t0 = time.time(); predict_hog_svm(clf, sample); svm_ms = (time.time() - t0) / max(1, len(sample)) * 1000
    report["models"]["hog_svm"]["ms_per_slot"] = round(svm_ms, 3)
    if "cnn" in report["models"]:
        t0 = time.time(); predict_cnn_onnx(os.path.join(MODELS, "cnn.onnx"), sample)
        report["models"]["cnn"]["ms_per_slot"] = round((time.time() - t0) / max(1, len(sample)) * 1000, 3)
    with open(os.path.join(REPORTS, "metrics.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=1)
    log("Saved models/ and reports/metrics.json")
    return report


def ensure_models(log=print):
    """Quick simulator-only training on first run so the app works out of the box."""
    if os.path.exists(os.path.join(MODELS, "hog_svm.joblib")):
        return False
    log("No trained models found - running quick simulator training (first run only) ...")
    run_training(include_sim=True, sim_frames=250, epochs=4, log=log)
    return True
