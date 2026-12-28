"""Build a library of labelled CCTV recordings for playback and training.

Synthetic recordings - simulator rendered through different camera mounts
(perspective / rotation) with weather & sensor effects (rain, fog, overcast,
night, glare, JPEG artefacts).
Real recordings - PKLot time-lapse days (one image every 5 min) stitched into
MP4 per lot and weather, with the XML annotations as ground truth.

Every video gets  <name>.truth.json  (bay polygons + per-frame occupancy) and a
bay layout in config/layouts/, so it plays in the dashboard with live accuracy
and can be used by datasets/prepare.py --videos for training.

    python tools/make_recordings.py               # all
    python tools/make_recordings.py --only synthetic --frames 480
"""
import argparse
import glob
import json
import os
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from ecopark import data_root, load_config, path  # noqa: E402
from ecopark.camera import parse_pklot_xml  # noqa: E402
from ecopark.layout import save_layout  # noqa: E402
from ecopark.simulator import ParkingSimulator  # noqa: E402

W, H = 960, 540
CAMERAS = {  # destination quad of the full frame -> camera mount
    "overhead": [[30, 20], [930, 15], [945, 525], [15, 530]],
    "left": [[110, 40], [890, 10], [950, 535], [10, 510]],
    "right": [[70, 10], [850, 40], [950, 510], [10, 535]],
    "high-oblique": [[200, 70], [760, 70], [955, 535], [5, 535]],
    "rotated": None,  # handled as rotation
}
SCENARIOS = [
    # name, camera, start hour, weather, arrival multiplier, seed
    ("cam1_overhead_sunny", "overhead", 7.0, "clear", 1.0, 31),
    ("cam2_left_overcast", "left", 9.0, "overcast", 1.1, 32),
    ("cam3_right_rain", "right", 12.0, "rain", 1.0, 33),
    ("cam4_oblique_dusk_night", "high-oblique", 16.0, "clear", 1.2, 34),
    ("cam5_rotated_morning_fog", "rotated", 5.5, "fog", 0.9, 35),
    ("cam6_overhead_night_rain", "overhead", 18.5, "rain", 1.0, 36),
    ("cam7_oblique_midday_glare", "high-oblique", 11.0, "glare", 1.0, 37),
    ("cam8_right_peak_traffic", "right", 8.0, "overcast", 1.8, 38),
]


def camera_matrix(cam):
    if cam == "rotated":
        R = cv2.getRotationMatrix2D((W / 2, H / 2), 8, 0.9)
        return np.vstack([R, [0, 0, 1]]).astype(np.float32)
    src = np.float32([[0, 0], [W, 0], [W, H], [0, H]])
    return cv2.getPerspectiveTransform(src, np.float32(CAMERAS[cam]))


def weather(img, kind, rng):
    f = img.astype(np.float32)
    if kind == "rain":
        f = cv2.GaussianBlur(f * 0.8, (3, 3), 0)
        streak = np.zeros((H, W), np.float32)
        for _ in range(420):
            x, y = int(rng.integers(0, W)), int(rng.integers(0, H))
            ln = int(rng.integers(10, 24))
            cv2.line(streak, (x, y), (x + 3, y + ln), 1.0, 1)
        f += streak[..., None] * 60
    elif kind == "fog":
        a = np.linspace(0.55, 0.25, H, dtype=np.float32)[:, None, None]
        f = f * (1 - a) + 185 * a
    elif kind == "overcast":
        m = f.mean()
        f = (f - m) * 0.72 + m * 0.92
    elif kind == "glare":
        g = np.zeros((H, W), np.float32)
        cv2.circle(g, (int(W * 0.72), int(H * 0.3)), 160, 1.0, -1)
        g = cv2.GaussianBlur(g, (0, 0), 70)
        f += g[..., None] * 110
    out = np.clip(f, 0, 255).astype(np.uint8)
    ok, buf = cv2.imencode(".jpg", out, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(35, 80))])
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)


def make_synthetic(frames, fps, out_dir):
    for name, cam, start, wx, mult, seed in SCENARIOS:
        cfg = load_config()
        cfg["simulation"]["start_hour"] = start
        sim = ParkingSimulator(cfg, seed=seed)
        sim.arrival_multiplier = mult
        sim.seconds_per_frame = 60.0
        M = camera_matrix(cam)
        polys = [cv2.perspectiveTransform(np.float32(p)[None], M)[0].round(1).tolist() for p in sim.polys]
        ent = cv2.perspectiveTransform(np.float32([[sim.entrance]]), M)[0][0].tolist()
        rng = np.random.default_rng(seed)
        vp = os.path.join(out_dir, name + ".mp4")
        vw = cv2.VideoWriter(vp, cv2.VideoWriter_fourcc(*"mp4v"), fps, (W, H))
        truth = []
        for _ in range(frames):
            sim.step()
            f = cv2.warpPerspective(sim.render(), M, (W, H), borderMode=cv2.BORDER_CONSTANT, borderValue=(38, 40, 42))
            f = weather(f, wx, rng)
            cv2.putText(f, f"{name.split('_')[0].upper()}  {sim.clock_str()}", (W - 290, H - 14),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
            vw.write(f)
            truth.append(sim.truth())
        vw.release()
        _sidecar(out_dir, name, polys, truth, {"kind": "synthetic", "camera": cam, "weather": wx, "start_hour": start})
        save_layout(name, [{"id": s["id"], "poly": p} for s, p in zip(sim.slots, polys)], ent)
        print(f"  synthetic  {name:<28} {frames} frames  ({cam}, {wx})")


def _training_view(seed, frames=40):
    from ecopark.layout import warp_patch

    cv2.setNumThreads(1)
    rng = np.random.default_rng(seed)
    X, y, w = [], [], []
    cfg = load_config()
    cfg["simulation"]["start_hour"] = float(rng.uniform(0, 24))
    sim = ParkingSimulator(cfg, seed=seed)
    sim.arrival_multiplier = float(rng.uniform(0.7, 1.8))
    sim.seconds_per_frame = 60.0
    src = np.float32([[0, 0], [W, 0], [W, H], [0, H]])
    jitter = rng.uniform(0, 0.2, (4, 2)) * (W, H) * [[1, 1], [-1, 1], [-1, -1], [1, -1]]
    M = cv2.getPerspectiveTransform(src, np.float32(src + jitter))
    polys = [cv2.perspectiveTransform(np.float32(p)[None], M)[0] for p in sim.polys]
    kind = str(rng.choice(["clear", "rain", "fog", "overcast", "glare"]))
    for i in range(frames * 4):
        sim.step()
        if i % 4:
            continue
        f = cv2.warpPerspective(sim.render(), M, (W, H), borderMode=cv2.BORDER_CONSTANT, borderValue=(38, 40, 42))
        f = weather(f, kind, rng)
        truth = np.array(sim.truth())
        for label in (0, 1):
            bays = np.flatnonzero(truth == label)
            for b in rng.choice(bays, min(3, len(bays)), replace=False):
                X.append(warp_patch(f, polys[b], size=64, margin=0.12))
                y.append(label)
                w.append(kind)
    return X, y, w


def training_patches(views, seed):
    """Labelled bay crops from random simulated cameras, times and weather, for training and tuning.

    Never reuses the seeds or camera mounts of the bundled clips, which stay a test."""
    # Fresh processes: a fork taken after PyTorch or OpenCV started threads can deadlock.
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1), mp_context=get_context("spawn")) as pool:
        found = list(pool.map(_training_view, [100_000 + 1000 * seed + v for v in range(views)]))
    return tuple(np.array([row for part in found for row in part[k]]) for k in range(3))


def make_pklot(out_dir, fps, max_days_per=1, max_frames=300):
    root = data_root()
    days = defaultdict(list)
    for xml in glob.glob(os.path.join(root, "**", "*.xml"), recursive=True):
        parts = os.path.normpath(xml).split(os.sep)
        if any("segmented" in p.lower() for p in parts) or not os.path.exists(xml[:-4] + ".jpg"):
            continue
        lot = next((p.upper() for p in parts if p.upper() in ("PUCPR", "UFPR04", "UFPR05")), None)
        wx = next((p.lower() for p in parts if p.lower() in ("sunny", "cloudy", "rainy")), None)
        if lot and wx:
            days[(lot, wx, parts[-2])].append(xml)
    if not days:
        print("  (no PKLot images found - skip real recordings)")
        return
    by_lw = defaultdict(list)
    for (lot, wx, day), files in days.items():
        by_lw[(lot, wx)].append((len(files), day, sorted(files)))
    for (lot, wx), lst in sorted(by_lw.items()):
        for n, day, files in sorted(lst, reverse=True)[:max_days_per]:
            if n < 20:
                continue
            files = files[:max_frames]
            name = f"pklot_{lot.lower()}_{wx}_{day}"
            ref_polys, _, ids = parse_pklot_xml(files[0])
            first = cv2.imread(files[0][:-4] + ".jpg")
            h, w = first.shape[:2]
            vw = cv2.VideoWriter(os.path.join(out_dir, name + ".mp4"), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
            truth = []
            for xml in files:
                img = cv2.imread(xml[:-4] + ".jpg")
                if img is None or img.shape[:2] != (h, w):
                    continue
                polys, t, _ = parse_pklot_xml(xml)
                stamp = os.path.basename(xml)[:-4].replace("_", " ", 1).replace("_", ":")
                cv2.rectangle(img, (w - 330, h - 34), (w - 6, h - 6), (0, 0, 0), -1)
                cv2.putText(img, f"{lot}  {stamp}", (w - 322, h - 14), cv2.FONT_HERSHEY_SIMPLEX, 0.55,
                            (255, 255, 255), 1, cv2.LINE_AA)
                vw.write(img)
                truth.append(t if len(polys) == len(ref_polys) else None)
            vw.release()
            _sidecar(out_dir, name, ref_polys, truth, {"kind": "pklot", "lot": lot, "weather": wx, "day": day})
            save_layout(name, [{"id": f"P{i}", "poly": p} for i, p in zip(ids, ref_polys)], [0, h // 2])
            print(f"  real       {name:<28} {len(truth)} frames  ({len(ref_polys)} bays)")


def _sidecar(out_dir, name, polys, truth, meta):
    with open(os.path.join(out_dir, name + ".truth.json"), "w", encoding="utf-8") as f:
        json.dump({"polys": polys, "truth": truth, "meta": meta}, f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", choices=["synthetic", "pklot"])
    ap.add_argument("--frames", type=int, default=480)
    ap.add_argument("--fps", type=int, default=8)
    a = ap.parse_args()
    out = path("uploads")
    os.makedirs(out, exist_ok=True)
    if a.only in (None, "synthetic"):
        make_synthetic(a.frames, a.fps, out)
    if a.only in (None, "pklot"):
        make_pklot(out, fps=4)


if __name__ == "__main__":
    main()
