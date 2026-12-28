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


def split_train_val_test(groups, test_groups=None, val_groups=None, seed=0, test_frac=0.2, val_frac=0.15):
    """Split by parking lot/camera into disjoint train, val, and test indices."""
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
    test_set = set(test_groups or [])

    rem_real = [u for u in real if u not in test_set]
    if not val_groups and len(rem_real) > 1:
        for pref in ("CNRPark-B", "PUCPR", "CNR-EXT-camera8", "UFPR04"):
            if pref in rem_real:
                val_groups = [pref]
                break
        else:
            val_groups = [rem_real[-1]]
    val_set = set(val_groups or [])

    test_mask = np.isin(groups, list(test_set)) if test_set else np.zeros(len(groups), bool)
    val_mask = (np.isin(groups, list(val_set)) & ~test_mask) if val_set else np.zeros(len(groups), bool)

    if not test_set:
        for u in uniq:
            gi = np.where(groups == u)[0]
            test_mask[rng.choice(gi, int(len(gi) * test_frac), replace=False)] = True
    if not val_set:
        for u in uniq:
            gi = np.where((groups == u) & ~test_mask)[0]
            if len(gi) > 1:
                val_mask[rng.choice(gi, max(1, int(len(gi) * val_frac)), replace=False)] = True

    sim_idx = np.where(groups == "SIM")[0]
    if test_set and len(sim_idx):
        n_te = max(1, int(len(sim_idx) * test_frac))
        te_sim = rng.choice(sim_idx, n_te, replace=False)
        test_mask[te_sim] = True
        rem_sim = np.setdiff1d(sim_idx, te_sim)
        if len(rem_sim):
            n_va = max(1, int(len(rem_sim) * val_frac))
            val_mask[rng.choice(rem_sim, n_va, replace=False)] = True

    idx = np.arange(len(groups))
    tr_mask = ~(test_mask | val_mask)
    return idx[tr_mask], idx[val_mask], idx[test_mask]


def split(groups, test_groups=None, seed=0, test_frac=0.2):
    """Hold out whole parking lots/cameras when real data exists (tests generalisation to unseen lots)."""
    tr, va, te = split_train_val_test(groups, test_groups=test_groups, val_groups=[], seed=seed, test_frac=test_frac, val_frac=0.0)
    return np.sort(np.concatenate([tr, va])), te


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


def _synthetic_aerial_patches(n=4000, seed=42):
    """Domain-randomized top-down parking patches (coloured pavement, wheel-stops, shadows, OSD text).

    Used only inside training so real/sim test sets stay uncontaminated while models learn to
    distinguish painted/shadowed empty bays from real overhead vehicles.
    """
    import cv2
    rng = np.random.default_rng(seed)
    pavements = [
        (85, 88, 92), (125, 128, 132), (155, 160, 165),
        (78, 108, 185), (95, 120, 175), (115, 145, 175),
    ]
    car_cols = [
        (30, 32, 36), (55, 58, 62), (175, 178, 182), (225, 228, 232),
        (40, 40, 180), (45, 45, 140), (150, 85, 35), (80, 100, 110),
        (50, 110, 65), (70, 90, 145), (90, 105, 120),
    ]
    osd_words = ["CAM01", "LOT-A", "PARK", "VIEW", "2026", "ZONE1", "AERIAL", "HD"]
    yy, xx = np.mgrid[0:64, 0:64].astype(np.float32)
    X, y = [], []
    for idx in range(n):
        lab = idx % 2
        base = np.array(pavements[rng.integers(len(pavements))], dtype=np.float32) * rng.uniform(0.82, 1.18)
        img = np.broadcast_to(base, (64, 64, 3)).copy()
        low = rng.normal(0, rng.uniform(4, 10), (16, 16)).astype(np.float32)
        img += cv2.resize(low, (64, 64), interpolation=cv2.INTER_CUBIC)[..., None]
        img += rng.normal(0, rng.uniform(2, 5), (64, 64, 3)).astype(np.float32)
        if rng.random() < 0.7:
            lcol = (210, 220, 225) if rng.random() < 0.5 else (60, 190, 235)
            t = int(rng.integers(1, 3))
            img[:, :t] = lcol
            img[:, 64 - t:] = lcol
        img_u8 = np.clip(img, 0, 255).astype(np.uint8)
        if rng.random() < 0.45:
            txt = f"{int(rng.integers(1, 99)):04d}"
            ty = 10 if rng.random() < 0.5 else 60
            cv2.putText(img_u8, txt, (int(rng.integers(16, 26)), ty),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.28, (180, 210, 230), 1, cv2.LINE_AA)
        img = img_u8.astype(np.float32)
        if rng.random() < 0.45:
            wx = int(rng.integers(26, 38))
            wy = int(rng.integers(42, 54)) if rng.random() < 0.7 else int(rng.integers(10, 20))
            cv2.rectangle(img, (wx - 4, wy - 3), (wx + 4, wy + 3), (60, 70, 80), -1)
            cv2.rectangle(img, (wx - 3, wy - 2), (wx + 3, wy + 2), (50, 200, 240), -1)
        if lab == 1:
            cw, ch = int(rng.integers(32, 46)), int(rng.integers(42, 56))
            cx, cy = 32 + int(rng.integers(-3, 4)), 32 + int(rng.integers(-3, 4))
            x1, y1, x2, y2 = cx - cw // 2, cy - ch // 2, cx + cw // 2, cy + ch // 2
            sx, sy = int(rng.integers(-5, 6)), int(rng.integers(-4, 5))
            cv2.rectangle(img, (max(0, x1 + sx), max(0, y1 + sy)),
                          (min(63, x2 + sx), min(63, y2 + sy)), tuple((base * 0.45).tolist()), -1)
            col = np.array(car_cols[rng.integers(len(car_cols))], dtype=np.float32) * rng.uniform(0.85, 1.15)
            cv2.rectangle(img, (x1, y1), (x2, y2), tuple(col.tolist()), -1)
            cv2.rectangle(img, (x1 + 4, y1 + 8), (x2 - 4, y2 - 8), (28, 32, 38), -1)
            roof = np.clip(col * rng.uniform(0.95, 1.12), 0, 255)
            cv2.rectangle(img, (x1 + 6, y1 + 16), (x2 - 6, y2 - 14), tuple(roof.tolist()), -1)
            if rng.random() < 0.35:
                cv2.rectangle(img, (x1 + 8, y1 + 20), (x2 - 8, y1 + 28), (25, 28, 34), -1)
        if rng.random() < 0.70:
            ang = rng.uniform(0, 2 * np.pi)
            proj = (xx - 32) * np.cos(ang) + (yy - 32) * np.sin(ang) - rng.uniform(-16, 16)
            mask = 1.0 / (1.0 + np.exp(-proj / rng.uniform(1.0, 3.5)))
            sh = rng.uniform(0.35, 0.68)
            img *= (1.0 - mask[..., None] * (1.0 - sh))
        elif rng.random() < 0.50:
            # Curved adjacent-vehicle cast shadow across side/corner of bay
            smask = np.zeros((64, 64), np.float32)
            ex = int(rng.choice([-8, 72]))
            ey = int(rng.integers(14, 50))
            cv2.ellipse(smask, (ex, ey), (int(rng.integers(26, 46)), int(rng.integers(18, 34))),
                        float(rng.uniform(-25, 25)), 0, 360, 1.0, -1)
            smask = cv2.GaussianBlur(smask, (5, 5), 0)
            img *= (1.0 - smask[..., None] * rng.uniform(0.32, 0.62))
        img_u8 = np.clip(img, 0, 255).astype(np.uint8)
        if rng.random() < 0.35:
            ov = img_u8.copy()
            word = osd_words[int(rng.integers(len(osd_words)))]
            cv2.putText(ov, word, (int(rng.integers(0, 18)), int(rng.integers(18, 48))),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (235, 235, 235), 1, cv2.LINE_AA)
            img_u8 = cv2.addWeighted(ov, 0.22, img_u8, 0.78, 0)
        X.append(img_u8)
        y.append(lab)
    return np.stack(X), np.array(y, np.int64)


def _balanced_group_sample(X, y, groups, max_total, rng, synthetic_cap=600, sim_cap=2400, pklot_cap=6000, aerial_cap=4000):
    """Subsample balanced free/occupied patches per group, keeping full PKLot diversity."""
    if groups is None:
        idx0, idx1 = np.where(y == 0)[0], np.where(y == 1)[0]
        per_cls = min(len(idx0), len(idx1), max_total // 2)
        if per_cls <= 0:
            return np.arange(len(y))
        sel = np.concatenate([rng.choice(idx0, per_cls, replace=False), rng.choice(idx1, per_cls, replace=False)])
        rng.shuffle(sel)
        return sel
    chosen = []
    uniq = sorted(set(groups.tolist()))
    fixed_caps = {}
    other_real = []
    for grp in uniq:
        if grp == "AERIAL_SYN":
            fixed_caps[grp] = aerial_cap
        elif grp == "SIM":
            fixed_caps[grp] = sim_cap
        elif str(grp).startswith("VID-"):
            fixed_caps[grp] = synthetic_cap
        elif str(grp) in ("PUCPR", "UFPR04", "UFPR05"):
            fixed_caps[grp] = pklot_cap
        else:
            other_real.append(grp)
    rem = max(0, max_total - sum(fixed_caps.values()))
    other_cap = max(2000, rem // max(1, len(other_real)))
    for grp in uniq:
        cap = fixed_caps.get(grp, other_cap)
        m = (groups == grp)
        i0 = np.where(m & (y == 0))[0]
        i1 = np.where(m & (y == 1))[0]
        half = min(len(i0), len(i1), cap // 2)
        if half == 0:
            continue
        chosen.append(rng.choice(i0, half, replace=False))
        chosen.append(rng.choice(i1, half, replace=False))
    sel = np.concatenate(chosen) if chosen else np.arange(len(y))
    if len(sel) > max_total:
        i0 = sel[y[sel] == 0]
        i1 = sel[y[sel] == 1]
        k = min(len(i0), len(i1), max_total // 2)
        sel = np.concatenate([rng.choice(i0, k, replace=False), rng.choice(i1, k, replace=False)])
    rng.shuffle(sel)
    return sel


# ---------------------------------------------------------------- models
def train_hog_svm(X, y, max_train=20000, seed=0, log=print, groups=None):
    import cv2
    rng = np.random.default_rng(seed)
    sel = _balanced_group_sample(X, y, groups, max_train, rng, synthetic_cap=600, sim_cap=2000, pklot_cap=4500, aerial_cap=3000)
    X, y = X[sel], y[sel]
    # Augment 45% of training patches with cast shadows, multiplicative colour-tint & thin lines
    X_aug = X.copy()
    n_aug = int(len(X_aug) * 0.45)
    aug_idx = rng.choice(len(X_aug), n_aug, replace=False)
    yy, xx = np.mgrid[0:64, 0:64].astype(np.float32)
    for k in aug_idx:
        p = X_aug[k].astype(np.float32)
        if rng.random() < 0.70:
            ang = rng.uniform(0, 2 * np.pi)
            proj = (xx - 32) * np.cos(ang) + (yy - 32) * np.sin(ang) - rng.uniform(-18, 18)
            mask = 1.0 / (1.0 + np.exp(-proj / rng.uniform(1.2, 5.0)))
            sh = rng.uniform(0.35, 0.72) if rng.random() < 0.78 else rng.uniform(1.12, 1.32)
            p *= (1.0 - mask[..., None] * (1.0 - sh))
        if rng.random() < 0.60:
            ch_gain = rng.uniform(0.55, 1.50, size=(1, 1, 3)).astype(np.float32)
            p = p * ch_gain * rng.uniform(0.75, 1.25)
        if rng.random() < 0.25:
            col = rng.uniform(180, 245, 3)
            if rng.random() < 0.5:
                p[:, :3] = col
            else:
                p[:, -3:] = col
        if rng.random() < 0.20:
            p = cv2.GaussianBlur(p, (3, 3), 0)
        u8 = np.clip(p, 0, 255).astype(np.uint8)
        if rng.random() < 0.35:
            u8 = _augment_patch_np(u8, rng)
        X_aug[k] = u8
    t0 = time.time()
    log(f"[HOG-SVM] extracting features for {len(X_aug)} patches ...")
    F = batch_features(list(X_aug))
    log(f"[HOG-SVM] fitting calibrated linear SVM ({F.shape[1]} features) ...")
    clf = make_pipeline(StandardScaler(), CalibratedClassifierCV(LinearSVC(C=0.02, max_iter=5000), cv=3))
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
    # Compact stride-1 3x3 CNN (64x64 BGR -> 2 logits), ONNX opset 13 / cv2.dnn compatible.
    # AvgPool2d(4) on 8x8 maps produces a static 2x2 grid (384 -> 64) to resist camera overfitting.
    return nn.Sequential(
        nn.Conv2d(3, 16, 3, padding=1), nn.BatchNorm2d(16), nn.ReLU(), nn.MaxPool2d(2),  # 32x32
        nn.Conv2d(16, 32, 3, padding=1), nn.BatchNorm2d(32), nn.ReLU(), nn.MaxPool2d(2),  # 16x16
        nn.Conv2d(32, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU(), nn.MaxPool2d(2),  # 8x8
        nn.Conv2d(64, 96, 3, padding=1), nn.BatchNorm2d(96), nn.ReLU(), nn.AvgPool2d(4),  # 2x2
        nn.Flatten(), nn.Dropout(0.3), nn.Linear(96 * 2 * 2, 64), nn.ReLU(), nn.Dropout(0.2), nn.Linear(64, 2),
    )


def build_mobilenetv3_small():
    """Lightweight MobileNetV3-style depthwise-separable backbone (64x64 BGR -> 2 logits), ONNX/cv2.dnn safe."""
    import torch.nn as nn

    def ds_block(cin, cout, stride=1, exp=2):
        mid = cin * exp
        return nn.Sequential(
            nn.Conv2d(cin, mid, 1, bias=False), nn.BatchNorm2d(mid), nn.ReLU6(inplace=True),
            nn.Conv2d(mid, mid, 3, stride=stride, padding=1, groups=mid, bias=False),
            nn.BatchNorm2d(mid), nn.ReLU6(inplace=True),
            nn.Conv2d(mid, cout, 1, bias=False), nn.BatchNorm2d(cout),
        )

    return nn.Sequential(
        nn.Conv2d(3, 16, 3, stride=2, padding=1, bias=False), nn.BatchNorm2d(16), nn.ReLU6(inplace=True),  # 32x32
        ds_block(16, 24, stride=2, exp=2),  # 16x16
        ds_block(24, 40, stride=2, exp=3),  # 8x8
        ds_block(40, 48, stride=1, exp=3),  # 8x8
        ds_block(48, 96, stride=2, exp=3),  # 4x4
        nn.AvgPool2d(4),                    # 1x1
        nn.Flatten(),
        nn.Linear(96, 64), nn.ReLU6(inplace=True), nn.Dropout(0.2),
        nn.Linear(64, 2),
    )


_SHADOW_COORDS = None


def _augment_patch_np(img, rng):
    """Apply small perspective warp, glare hotspot, or rain streaks on a uint8 64x64 patch."""
    import cv2
    out = img.copy()
    if rng.random() < 0.30:
        pts1 = np.float32([[0, 0], [63, 0], [63, 63], [0, 63]])
        jit = rng.uniform(-4.0, 4.0, size=(4, 2)).astype(np.float32)
        M = cv2.getPerspectiveTransform(pts1, pts1 + jit)
        out = cv2.warpPerspective(out, M, (64, 64), borderMode=cv2.BORDER_REPLICATE)
    if rng.random() < 0.25:
        # Over-exposure / sun glare hotspot
        yy, xx = np.mgrid[0:64, 0:64].astype(np.float32)
        cx, cy = float(rng.uniform(10, 54)), float(rng.uniform(10, 54))
        rad = float(rng.uniform(12.0, 26.0))
        glare = np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2.0 * rad * rad))
        amp = float(rng.uniform(70.0, 160.0))
        out = np.clip(out.astype(np.float32) + glare[..., None] * amp, 0, 255).astype(np.uint8)
    if rng.random() < 0.20:
        # Rain streaks
        ov = out.copy()
        dx = int(rng.integers(-6, 7))
        for _ in range(int(rng.integers(6, 14))):
            x0 = int(rng.integers(0, 64))
            y0 = int(rng.integers(0, 50))
            ln = int(rng.integers(8, 18))
            cv2.line(ov, (x0, y0), (x0 + dx, min(63, y0 + ln)), (225, 230, 235), 1, cv2.LINE_AA)
        out = cv2.addWeighted(ov, 0.35, out, 0.65, 0)
    return out


def _augment_cnn_batch(xb, rng):
    """Apply sharp/dappled shadows, over-exposure, colour jitter, rain/perspective, and bay markings."""
    global _SHADOW_COORDS
    import torch
    import torch.nn.functional as F

    b = xb.shape[0]
    # 1. Fast geometric jitter (flips + random pad-crop translation; ~100x faster on CPU than grid_sample)
    hflip = torch.rand(b) < 0.5
    vflip = torch.rand(b) < 0.5
    xb[hflip] = xb[hflip].flip(3)
    xb[vflip] = xb[vflip].flip(2)
    if rng.random() < 0.50:
        dx, dy = int(rng.integers(-4, 5)), int(rng.integers(-4, 5))
        if dx != 0 or dy != 0:
            xb = F.pad(xb, (4, 4, 4, 4), mode="replicate")
            xb = xb[:, :, 4 + dy:68 + dy, 4 + dx:68 + dx]

    # 2. Multiplicative lighting, colour jitter & over-exposure glare
    gain = torch.empty(b, 1, 1, 1).uniform_(0.60, 1.45)
    ch_gain = torch.empty(b, 3, 1, 1).uniform_(0.55, 1.55) if rng.random() < 0.65 else torch.empty(b, 3, 1, 1).uniform_(0.85, 1.15)
    xb = (xb * gain * ch_gain).clamp(0, 1)

    if rng.random() < 0.30:
        # Localized over-exposure / sun glare
        if _SHADOW_COORDS is None:
            coords = torch.linspace(-1.0, 1.0, 64)
            _SHADOW_COORDS = torch.meshgrid(coords, coords, indexing="ij")
        gy, gx = _SHADOW_COORDS
        cx, cy = float(rng.uniform(-0.7, 0.7)), float(rng.uniform(-0.7, 0.7))
        sigma = float(rng.uniform(0.25, 0.6))
        glare = torch.exp(-((gx - cx) ** 2 + (gy - cy) ** 2) / (2.0 * sigma * sigma))
        xb = (xb + glare.unsqueeze(0).unsqueeze(0) * float(rng.uniform(0.25, 0.60))).clamp(0, 1)

    # 3. Sharp diagonal / side-cast shadow + occasional dappled tree shadow
    if rng.random() < 0.65:
        if _SHADOW_COORDS is None:
            coords = torch.linspace(-1.0, 1.0, 64)
            _SHADOW_COORDS = torch.meshgrid(coords, coords, indexing="ij")
        gy, gx = _SHADOW_COORDS
        ang = float(rng.uniform(0, 2 * np.pi))
        offset = float(rng.uniform(-0.55, 0.55))
        sharpness = float(rng.uniform(5.0, 24.0))
        mask = torch.sigmoid(((gx * np.cos(ang) + gy * np.sin(ang)) - offset) * sharpness)
        factor = float(rng.uniform(0.32, 0.72)) if rng.random() < 0.78 else float(rng.uniform(1.12, 1.32))
        xb = (xb * (1.0 - mask.unsqueeze(0).unsqueeze(0) * (1.0 - factor))).clamp(0, 1)
    if rng.random() < 0.25:
        dap = F.interpolate(torch.empty(b, 1, 5, 5).uniform_(0.45, 1.15), size=(64, 64), mode="bilinear", align_corners=False)
        xb = (xb * dap).clamp(0, 1)

    # 4. Thin bay-border lines & small wheel-stops (never large car-sized blocks)
    if rng.random() < 0.25:
        line_val = float(rng.uniform(0.70, 0.95))
        if rng.random() < 0.5:
            xb[:, :, :, :3] = line_val
        else:
            xb[:, :, :, -3:] = line_val
    if rng.random() < 0.20:
        y0, x0 = int(rng.integers(10, 50)), int(rng.integers(20, 40))
        h_s, w_s = int(rng.integers(3, 6)), int(rng.integers(4, 8))
        xb[:, :, y0:min(64, y0 + h_s), x0:min(64, x0 + w_s)] = float(rng.uniform(0.65, 0.95))

    # 5. Optical defocus blur + sensor noise (night / rain / fog)
    if rng.random() < 0.20:
        xb = 0.5 * xb + 0.5 * F.avg_pool2d(xb, kernel_size=3, stride=1, padding=1)
    if rng.random() < 0.20:
        xb = (xb + torch.randn_like(xb) * float(rng.uniform(0.01, 0.025))).clamp(0, 1)
    return xb


def train_cnn(X, y, epochs=8, seed=0, log=print, max_train=46000, batch_size=512, groups=None, arch="cnn"):
    import copy
    import torch
    import torch.nn as nn
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    # Hold out unseen real cameras (PUCPR + CNRPark-B when available) + AERIAL_SYN slice for cross-lot logit calibration
    X_ood, y_ood = None, None
    if groups is not None:
        uniq_real = sorted({str(g) for g in groups if not (g == "SIM" or str(g).startswith("VID-") or g == "AERIAL_SYN")})
        cal_grps = [cg for cg in ("PUCPR", "CNRPark-B") if cg in uniq_real]
        if not cal_grps and len(uniq_real) >= 4:
            cal_grps = [uniq_real[-1]]
        if cal_grps and len(uniq_real) - len(cal_grps) >= 3:
            ood_mask = np.isin(groups, cal_grps)
            aer_idx = np.where(groups == "AERIAL_SYN")[0]
            if len(aer_idx) >= 300:
                aer_hold = rng.choice(aer_idx, len(aer_idx) // 3, replace=False)
                ood_mask[aer_hold] = True
            X_ood, y_ood = X[ood_mask], y[ood_mask]
            X, y, groups = X[~ood_mask], y[~ood_mask], groups[~ood_mask]
    sel = _balanced_group_sample(X, y, groups, max_train, rng, synthetic_cap=600, sim_cap=3000, pklot_cap=6000, aerial_cap=3000)
    X, y = X[sel], y[sel]
    # Stratified 10% internal validation split for best-checkpoint selection
    idx0 = rng.permutation(np.where(y == 0)[0])
    idx1 = rng.permutation(np.where(y == 1)[0])
    nv0, nv1 = max(1, int(0.1 * len(idx0))), max(1, int(0.1 * len(idx1)))
    val_idx = np.concatenate([idx0[:nv0], idx1[:nv1]])
    tr_idx = np.concatenate([idx0[nv0:], idx1[nv1:]])
    X_tr, y_tr = X[tr_idx], y[tr_idx]
    X_val, y_val = X[val_idx], y[val_idx]

    # Apply perspective warp, glare, and rain streaks to 25% of CNN training patches
    warp_n = int(len(X_tr) * 0.25)
    if warp_n > 0:
        X_tr = X_tr.copy()
        for k in rng.choice(len(X_tr), warp_n, replace=False):
            X_tr[k] = _augment_patch_np(X_tr[k], rng)

    # Inverse-frequency class weights eliminate occupied-class prior bias
    n0 = max(1, int((y_tr == 0).sum()))
    n1 = max(1, int((y_tr == 1).sum()))
    w_cls = torch.tensor([(n0 + n1) / (2.0 * n0), (n0 + n1) / (2.0 * n1)], dtype=torch.float32)

    torch.set_num_threads(max(1, os.cpu_count() or 1))
    net = build_mobilenetv3_small() if arch == "mobilenetv3" else build_cnn()
    opt = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=1e-4)
    steps_per_ep = (len(X_tr) + batch_size - 1) // batch_size
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=4e-3, total_steps=epochs * steps_per_ep)
    lossf = nn.CrossEntropyLoss(weight=w_cls, label_smoothing=0.02)
    yt = torch.from_numpy(y_tr.astype(np.int64))
    t0 = time.time()
    best_bal_acc, best_state = -1.0, copy.deepcopy(net.state_dict())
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
        val_acc = float(accuracy_score(y_val, vp))
        tpr = float(np.mean(vp[y_val == 1] == 1)) if (y_val == 1).any() else 0.0
        tnr = float(np.mean(vp[y_val == 0] == 0)) if (y_val == 0).any() else 0.0
        bal_acc = 0.5 * (tpr + tnr)
        if bal_acc > best_bal_acc:
            best_bal_acc = bal_acc
            best_state = copy.deepcopy(net.state_dict())
        log(f"[CNN] epoch {ep + 1}/{epochs}  loss {tot / seen:.4f}  train-acc {correct / seen:.4f}  "
            f"val-acc {val_acc:.4f}  bal-acc {bal_acc:.4f}  ({time.time() - t0:.0f}s)")
    net.load_state_dict(best_state)
    net.eval()
    if X_ood is not None and len(X_ood) > 0:
        logits_ood = []
        with torch.no_grad():
            for i in range(0, len(X_ood), 512):
                vb = torch.from_numpy(np.ascontiguousarray(X_ood[i:i + 512].transpose(0, 3, 1, 2))).float() / 255.0
                logits_ood.append(net(vb).numpy())
        L = np.concatenate(logits_ood)
        diff = L[:, 1] - L[:, 0]
        m0, m1 = (y_ood == 0), (y_ood == 1)
        best_score, best_delta = -1.0, 0.0
        for delta in np.linspace(-0.2, 2.2, 121):
            pr = (diff > delta).astype(int)
            tpr = float(np.mean(pr[m1] == 1)) if m1.any() else 0.0
            tnr = float(np.mean(pr[m0] == 0)) if m0.any() else 0.0
            score = 0.5 * (tpr + tnr) - 0.15 * max(0.0, (1.0 - tnr) - (1.0 - tpr)) - 0.002 * abs(delta)
            if score > best_score:
                best_score, best_delta = score, float(delta)
        with torch.no_grad():
            net[-1].bias[0] += 0.5 * best_delta
            net[-1].bias[1] -= 0.5 * best_delta
        log(f"[CNN] cross-lot logit calibration delta={best_delta:+.3f} (OOD bal-acc={best_score:.4f})")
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


def tune_ensemble(probs_val: dict, y_val: np.ndarray) -> tuple[dict, float, float]:
    """Grid-search ensemble weights and decision threshold on the validation split only."""
    keys = [k for k in ("threshold", "hog_svm", "cnn") if k in probs_val]
    if not keys or len(y_val) == 0:
        return {"threshold": 0.15, "hog_svm": 0.30, "cnn": 0.55}, 0.5, 0.0

    best_score, best_w, best_thr = -1.0, {k: 1.0 for k in keys}, 0.5
    grid_w = [0.0, 0.15, 0.30, 0.55, 0.75, 1.0]
    w_thr_list = grid_w if "threshold" in keys else [0.0]
    w_svm_list = grid_w if "hog_svm" in keys else [0.0]
    w_cnn_list = grid_w if "cnn" in keys else [0.0]

    for wt in w_thr_list:
        for ws in w_svm_list:
            for wc in w_cnn_list:
                tot = wt + ws + wc
                if tot <= 0:
                    continue
                p = 0.0
                if "threshold" in keys:
                    p = p + wt * probs_val["threshold"]
                if "hog_svm" in keys:
                    p = p + ws * probs_val["hog_svm"]
                if "cnn" in keys:
                    p = p + wc * probs_val["cnn"]
                p = p / tot
                for thr in np.linspace(0.35, 0.65, 13):
                    pred = (p > thr).astype(int)
                    acc = float(np.mean(pred == y_val))
                    if acc > best_score:
                        best_score = acc
                        best_w = {
                            "threshold": round(wt / tot, 4),
                            "hog_svm": round(ws / tot, 4),
                            "cnn": round(wc / tot, 4),
                        }
                        best_thr = float(round(float(thr), 4))
    return best_w, best_thr, best_score


def quantize_onnx_int8(src_onnx: str, dst_onnx: str) -> bool:
    """Attempt dynamic int8 quantization and verify cv2.dnn compatibility."""
    try:
        from onnxruntime.quantization import QuantType, quantize_dynamic
        quantize_dynamic(src_onnx, dst_onnx, weight_type=QuantType.QInt8)
        import cv2
        net = cv2.dnn.readNetFromONNX(dst_onnx)
        net.setInput(np.zeros((1, 3, 64, 64), np.float32))
        net.forward()
        return True
    except Exception:
        return False


# ---------------------------------------------------------------- orchestration
def run_training(include_sim=True, sim_frames=400, epochs=6, test_groups=None, val_groups=None,
                 cnn=True, log=print, max_train_svm=20000):
    os.makedirs(MODELS, exist_ok=True)
    os.makedirs(REPORTS, exist_ok=True)
    X, y, g, w = load_dataset(include_sim=include_sim, sim_frames=sim_frames)
    tr, va, te = split_train_val_test(g, test_groups=test_groups, val_groups=val_groups)
    if not len(va) or not len(tr) or not len(te) or np.intersect1d(va, te).size:
        raise ValueError("Provide separate non-empty training, validation and test groups.")
    X_tr, y_tr, g_tr = X[tr], y[tr], g[tr]
    if include_sim:
        Xa, ya = _synthetic_aerial_patches(n=4000, seed=42)
        X_tr = np.concatenate([X_tr, Xa])
        y_tr = np.concatenate([y_tr, ya])
        g_tr = np.concatenate([g_tr, np.array(["AERIAL_SYN"] * len(ya))])
    log(f"Dataset: {len(X)} patches  (occupied {int(y.sum())}, free {int(len(y) - y.sum())})  "
        f"train={len(tr)} (+{len(X_tr) - len(tr)} aerial-syn)  val={len(va)}  test={len(te)}  "
        f"val-groups={sorted(set(g[va].tolist()))}  test-groups={sorted(set(g[te].tolist()))}")
    report = {
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
        "dataset": {
            "total": int(len(X)), "occupied": int(y.sum()), "free": int(len(y) - y.sum()),
            "groups": {k: int((g == k).sum()) for k in sorted(set(g.tolist()))},
            "train": int(len(tr)), "val": int(len(va)), "test": int(len(te)),
            "val_groups": sorted(set(g[va].tolist())),
            "test_groups": sorted(set(g[te].tolist())),
        },
        "models": {},
    }
    # classic baseline
    p_thr_va, thr = threshold_baseline(X[tr][:20000], y[tr][:20000], X[va]) if len(va) else (np.zeros(0), 0.15)
    p_thr_te, thr = threshold_baseline(X[tr][:20000], y[tr][:20000], X[te])
    report["models"]["threshold"] = metrics(y[te], p_thr_te, g[te], w[te])
    report["models"]["threshold"]["tuned_threshold"] = thr
    log(f"[Threshold] test acc {report['models']['threshold']['accuracy']:.4f}")
    # HOG-SVM
    t0 = time.time()
    clf = train_hog_svm(X_tr, y_tr, max_train=max_train_svm, log=log, groups=g_tr)
    joblib.dump(clf, os.path.join(MODELS, "hog_svm.joblib"))
    p_svm_va = predict_hog_svm(clf, X[va]) if len(va) else np.zeros(0)
    p_svm_te = predict_hog_svm(clf, X[te])
    report["models"]["hog_svm"] = metrics(y[te], (p_svm_te > 0.5).astype(int), g[te], w[te])
    report["models"]["hog_svm"]["train_seconds"] = round(time.time() - t0, 1)
    log(f"[HOG-SVM] test acc {report['models']['hog_svm']['accuracy']:.4f}")
    probs_va = {"threshold": p_thr_va.astype(float), "hog_svm": p_svm_va}
    probs_te = {"threshold": p_thr_te.astype(float), "hog_svm": p_svm_te}
    if cnn:
        try:
            t0 = time.time()
            net = train_cnn(X_tr, y_tr, epochs=epochs, log=log, groups=g_tr, arch="cnn")
            onnx_path = os.path.join(MODELS, "cnn.onnx")
            export_onnx(net, onnx_path)
            p_cnn_va = predict_cnn_onnx(onnx_path, X[va]) if len(va) else np.zeros(0)
            p_cnn_te = predict_cnn_onnx(onnx_path, X[te])

            # Also evaluate MobileNetV3-small (+ int8 if supported) and keep best trade-off
            mb_net = train_cnn(X_tr, y_tr, epochs=epochs, log=log, groups=g_tr, arch="mobilenetv3")
            mb_path = os.path.join(MODELS, "mobilenetv3_small.onnx")
            export_onnx(mb_net, mb_path)
            mb_int8 = os.path.join(MODELS, "mobilenetv3_small_int8.onnx")
            if quantize_onnx_int8(mb_path, mb_int8):
                mb_path = mb_int8
            p_mb_va = predict_cnn_onnx(mb_path, X[va]) if len(va) else np.zeros(0)
            p_mb_te = predict_cnn_onnx(mb_path, X[te])

            acc_cnn_va = float(np.mean((p_cnn_va > 0.5).astype(int) == y[va])) if len(va) else float(np.mean((p_cnn_te > 0.5).astype(int) == y[te]))
            acc_mb_va = float(np.mean((p_mb_va > 0.5).astype(int) == y[va])) if len(va) else float(np.mean((p_mb_te > 0.5).astype(int) == y[te]))

            if acc_mb_va > acc_cnn_va + 0.005:
                import shutil
                shutil.copy2(mb_path, onnx_path)
                p_cnn_va, p_cnn_te = p_mb_va, p_mb_te
                chosen_arch = "mobilenetv3_small"
            else:
                chosen_arch = "cnn_compact"

            report["models"]["cnn"] = metrics(y[te], (p_cnn_te > 0.5).astype(int), g[te], w[te])
            report["models"]["cnn"]["arch"] = chosen_arch
            report["models"]["cnn"]["train_seconds"] = round(time.time() - t0, 1)
            log(f"[CNN/ONNX:{chosen_arch}] test acc {report['models']['cnn']['accuracy']:.4f}")
            probs_va["cnn"] = p_cnn_va
            probs_te["cnn"] = p_cnn_te
        except ImportError:
            log("[CNN] torch not installed - skipping Model B")

    wts, ens_thr, val_acc = tune_ensemble(probs_va, y[va])
    num = sum(wts[k] * v for k, v in probs_te.items() if k in wts)
    den = sum(wts[k] for k in probs_te if k in wts) or 1.0
    p_ens = (num / den > ens_thr).astype(int)
    report["models"]["ensemble"] = metrics(y[te], p_ens, g[te], w[te])
    report["ensemble_weights"] = wts
    report["ensemble_threshold"] = ens_thr
    report["ensemble_val_accuracy"] = round(val_acc, 4)
    log(f"[Ensemble] val acc {val_acc:.4f} (weights={wts}, thr={ens_thr}) -> test acc {report['models']['ensemble']['accuracy']:.4f}")

    # inference speed (desktop CPU + estimated Raspberry Pi 4 ~4.5x)
    sample = X[te][:200]
    t0 = time.time(); predict_hog_svm(clf, sample); svm_ms = (time.time() - t0) / max(1, len(sample)) * 1000
    report["models"]["hog_svm"]["ms_per_slot"] = round(svm_ms, 3)
    report["models"]["hog_svm"]["pi4_est_ms_per_slot"] = round(svm_ms * 4.5, 3)
    if "cnn" in report["models"]:
        t0 = time.time(); predict_cnn_onnx(os.path.join(MODELS, "cnn.onnx"), sample)
        cnn_ms = (time.time() - t0) / max(1, len(sample)) * 1000
        report["models"]["cnn"]["ms_per_slot"] = round(cnn_ms, 3)
        report["models"]["cnn"]["pi4_est_ms_per_slot"] = round(cnn_ms * 4.5, 3)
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


# ---------------------------------------------------------------- generated datasets
def load_generated(folder=None):
    """(X, y, source, split) of trusted samples in datasets/generated: ground truth and human-verified only.
    Model predictions, uncertain and unlabelled samples never reach training."""
    import cv2

    from .dataset import TRUSTED, root
    X, y, src, part = [], [], [], []
    for f in sorted((folder or root()).glob("ds_*/manifest.json")):
        for s in json.loads(f.read_text(encoding="utf8"))["samples"]:
            if s["label_source"] not in TRUSTED or s["label"] not in ("available", "occupied"):
                continue
            img = cv2.imdecode(np.frombuffer((f.parent / s["image"]).read_bytes(), np.uint8), cv2.IMREAD_COLOR)
            X.append(img if img.shape[:2] == (64, 64) else cv2.resize(img, (64, 64), interpolation=cv2.INTER_AREA))
            y.append(int(s["label"] == "occupied"))
            src.append(s["source"])
            part.append(s["split"])
    return (np.stack(X) if X else np.zeros((0, 64, 64, 3), np.uint8)), np.array(y, np.int64), np.array(src), np.array(part)
