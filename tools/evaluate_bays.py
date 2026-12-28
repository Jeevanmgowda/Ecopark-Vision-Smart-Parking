"""Measure parking-bay localisation against independent ground-truth polygons.

python tools/evaluate_bays.py             # clips + PKLot, writes reports/bay_detection/metrics.json
python tools/evaluate_bays.py --visuals   # also writes the step-by-step comparison sheets

Detections are matched to ground truth one-to-one (Hungarian assignment on polygon IoU). PKLot leaves
many real bays unannotated, so "precision" only counts false detections inside the hull of the annotated
bays (driving lanes included); "precision_all" counts every detection.
"""
import argparse
import glob
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ecopark import data_root  # noqa: E402
from ecopark.camera import parse_pklot_xml  # noqa: E402
from ecopark.layout import order_quad, poly_iou  # noqa: E402

OUT = ROOT / "reports/bay_detection"


def score(found, truth, min_iou=0.5):
    """One-to-one polygon matching. Returns raw counts so that scenes can be pooled."""
    M = np.zeros((len(found), len(truth)))
    for i, f in enumerate(found):
        cf = np.mean(f, axis=0)
        for j, t in enumerate(truth):
            if np.linalg.norm(cf - np.mean(t, axis=0)) < 2 * np.ptp(np.asarray(t), axis=0).max():
                M[i, j] = poly_iou(f, t)
    r, c = linear_sum_assignment(-M) if M.size else ([], [])
    hits = [(i, j) for i, j in zip(r, c) if M[i, j] >= min_iou]
    matched = {i for i, _ in hits}
    # The hull spans every annotated row and the lanes between them. Beyond it bays are merely unlabelled.
    hull = cv2.convexHull(np.float32(np.concatenate(truth)))
    stray = sum(cv2.pointPolygonTest(hull, tuple(map(float, np.mean(f, axis=0))), False) > 0
                for i, f in enumerate(found) if i not in matched)
    corner = [np.linalg.norm(order_quad(found[i]) - order_quad(truth[j]), axis=1).mean() for i, j in hits]
    return {"overlapping": int(sum(M[i, j] >= 0.3 for i, j in zip(r, c))), "tp": len(hits), "fp": len(found) - len(hits), "fp_annotated": stray, "fn": len(truth) - len(hits),
            "iou": [float(M[i, j]) for i, j in hits], "corner": [float(x) for x in corner]}


def pool(rows):
    s = {k: sum(r[k] for r in rows) for k in ("tp", "fp", "fp_annotated", "fn", "overlapping")}
    iou, corner = sum((r["iou"] for r in rows), []), sum((r["corner"] for r in rows), [])
    p, pa = s["tp"] / max(1, s["tp"] + s["fp_annotated"]), s["tp"] / max(1, s["tp"] + s["fp"])
    rec = s["tp"] / max(1, s["tp"] + s["fn"])
    return {**s, "scenes": len(rows), "precision": p, "precision_all": pa, "recall": rec, "recall_iou30": s["overlapping"] / max(1, s["tp"] + s["fn"]),
            "f1": 2 * p * rec / max(1e-9, p + rec), "mean_iou": float(np.mean(iou)) if iou else 0.0,
            "mean_corner_error_px": float(np.mean(corner)) if corner else None,
            "seconds": round(sum(r["seconds"] for r in rows) / len(rows), 2)}


def clip_frames(path, n=1):
    cap = cv2.VideoCapture(str(path))
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    out = []
    for i in np.linspace(0, total - 1, n).astype(int):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(i))
        ok, f = cap.read()
        if ok:
            out.append(f)
    return out


def scenes(n_frames, split):
    """(group, name, frame paths or clip path, truth polygons)."""
    for truth in sorted(glob.glob(str(ROOT / "uploads/*.truth.json"))):
        name = os.path.basename(truth)[:-11]
        if name.startswith(("pklot_", "camera_")):
            continue  # the PKLot photos themselves are scored below
        yield "real_pucpr_20" if name.startswith("real_") else "synthetic", name, truth[:-11] + ".mp4", json.load(open(truth, encoding="utf8"))["polys"]
    # No truth file, but its hand-drawn layout follows the paint (checked by eye).
    aerial = "Car_parking_lot_viewed_from_above_timelapse__Aerial_view"
    drawn = json.load(open(ROOT / f"config/layouts/{aerial}.json", encoding="utf8"))["slots"]
    yield "aerial", aerial, str(ROOT / f"uploads/{aerial}.mp4"), [s["poly"] for s in drawn]
    for lot in ("PUCPR", "UFPR04", "UFPR05"):
        days = {}
        for x in glob.glob(os.path.join(data_root(), "PKLot", "**", lot, "*", "*", "*.xml"), recursive=True):
            if os.path.exists(x[:-4] + ".jpg"):
                days.setdefault((Path(x).parts[-3], Path(x).parts[-2]), []).append(x)
        days = [d for d in sorted(days.items(), key=lambda d: d[0][1]) if len(d[1]) >= 20]
        # "tune" days were looked at while writing the detector, "test" days were not.
        picks = np.linspace(0, len(days) - 1, 8).astype(int)
        for (weather, day), xmls in [days[i] for i in (picks if split == "tune" else (picks[:-1] + picks[1:]) // 2)]:
            xmls.sort()
            yield lot, f"{lot}_{weather}_{day}", [xmls[i] for i in np.linspace(0, len(xmls) - 1, n_frames).astype(int)], None


def load(source, n_frames):
    if isinstance(source, str):
        return clip_frames(source, n_frames), None
    return [cv2.imread(x[:-4] + ".jpg") for x in source], parse_pklot_xml(source[len(source) // 2])[0]


def job(args):
    group, name, source, truth, n = args
    cv2.setNumThreads(1)
    from ecopark.calibrate import calibrate, calibrate_frames
    frames, polys = load(source, n)
    truth = truth or polys
    t = time.perf_counter()
    slots, info = calibrate(frames[len(frames) // 2]) if n == 1 else calibrate_frames(frames)
    seconds = time.perf_counter() - t
    return group, name, {**score([s["poly"] for s in slots], truth), "seconds": seconds}


def run(n_frames, workers, split):
    with ProcessPoolExecutor(workers) as ex:
        rows = list(ex.map(job, [(*s, n_frames) for s in scenes(n_frames, split)]))
    groups = {g: pool([r for gg, _, r in rows if gg == g]) for g in dict.fromkeys(g for g, _, _ in rows)}
    return {"groups": groups, "scenes": {n: {k: v for k, v in pool([r]).items() if k != "scenes"} for _, n, r in rows}}


def visuals(args):
    """One sheet per scene: source, markings, junctions, rectified row, bays, cutouts, occupancy (and the old result)."""
    name, source, n, before = args
    from ecopark.calibrate import calibrate_frames
    from ecopark.crops import corrected
    from evaluate_occupancy import engine
    cv2.setNumThreads(1)
    frames, _ = load(source, n)
    f = frames[len(frames) // 2]
    slots, info = calibrate_frames(frames)
    W = 800
    fit = lambda im: cv2.resize(im, (W, round(im.shape[0] * W / im.shape[1])), interpolation=cv2.INTER_AREA)
    H = fit(f).shape[0]

    def title(im, text):
        im = im.copy()
        cv2.rectangle(im, (0, 0), (W, 26), (25, 25, 25), -1)
        cv2.putText(im, text, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
        return im

    def outline(im, polys, color):
        im = im.copy()
        for p, c in zip(polys, color):
            cv2.polylines(im, [np.int32(np.round(p))], True, c, 2, cv2.LINE_AA)
        return im
    lines, spots = f.copy(), f.copy()
    for a, b, c, d in info["markings"]:
        cv2.line(lines, (int(a), int(b)), (int(c), int(d)), (255, 0, 255), 2, cv2.LINE_AA)
    for x, y, t in info["junctions"]:
        cv2.circle(spots, (int(x), int(y)), 4, {"L": (0, 255, 255), "T": (255, 255, 0), "X": (0, 0, 255)}[t], -1)
    panels = [title(fit(f), "1 Source frame"), title(fit(lines), f"2 Markings ({info['lines']} stripes, {len(frames)} frames)"),
              title(fit(spots), "3 Junctions: L yellow, T cyan, X red")]
    blank = np.full((H, W, 3), 40, np.uint8)
    rows = {}
    for s in slots:
        rows.setdefault(s["id"].rstrip("0123456789"), []).append(s)
    bev = blank.copy()
    if rows:
        r = max(rows.values(), key=len)
        strip = np.hstack([cv2.resize(corrected(f, s["poly"]), (max(20, W // len(r)), 240)) for s in r])
        bev[60:300, :min(W, strip.shape[1])] = strip[:, :W]
    panels.append(title(bev, "4 Longest row, perspective corrected"))
    panels.append(title(fit(outline(f, [s["poly"] for s in slots], [(0, 140, 255) if s["review"] else (60, 200, 60) for s in slots])),
                        f"5 Bays: {len(slots)} (orange = needs review)"))
    tiles = blank.copy()
    for i, s in enumerate(slots[:60]):
        c = cv2.resize(corrected(f, s["poly"]), (58, 66))
        y, x = 34 + (i // 12) * 80, 8 + (i % 12) * 66
        if y + 66 < H:
            tiles[y:y + 66, x:x + 58] = c
            cv2.putText(tiles, s["id"], (x, y + 76), cv2.FONT_HERSHEY_SIMPLEX, 0.32, (255, 255, 255), 1, cv2.LINE_AA)
    panels.append(title(tiles, "6 Individual cutouts"))
    e = engine()
    e.slots = slots
    p = e.classify(f, slots).get("ensemble", [])
    cut, band = e.cfg["ensemble_threshold"], e.cfg["detector"]["uncertain_band"]
    color = [(0, 215, 255) if abs(v - cut) < band else (60, 60, 235) if v > cut else (80, 220, 80) for v in p]
    panels.append(title(fit(outline(f, [s["poly"] for s in slots], color)), "7 Occupancy: green free, red occupied, yellow uncertain"))
    if before:
        import importlib.util
        spec = importlib.util.spec_from_file_location("before", before)
        old = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(old)
        found = old.calibrate(f)[0]
        panels.append(title(fit(outline(f, [s["poly"] for s in found], [(60, 200, 60)] * len(found))), f"Before this change: {len(found)} bays"))
    else:
        panels.append(blank)
    sheet = np.vstack([np.hstack(panels[i:i + 2]) for i in range(0, 8, 2)])
    cv2.imwrite(str(OUT / f"{name}.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return name


SHEETS = {"aerial": "Car_parking", "synthetic_glare": "cam7", "synthetic_gate": "gate_day", "real_pucpr_20": "real_pucpr_20_sunny",
          "pklot_pucpr": "PUCPR", "pklot_ufpr04": "UFPR04", "pklot_ufpr05": "UFPR05"}


def show(title, res):
    print(title)
    for k, v in {**res["groups"], **(res["scenes"] if "-v" in sys.argv else {})}.items():
        print(f"  {k:36s} P {v['precision']:.3f} (all {v['precision_all']:.3f})  R {v['recall']:.3f} (iou.3 {v['recall_iou30']:.3f})  F1 {v['f1']:.3f}  "
              f"IoU {v['mean_iou']:.3f}  tp {v['tp']} fp {v['fp']} fn {v['fn']}  {v['seconds']}s")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("-v", action="store_true", help="print every scene")
    ap.add_argument("--single", action="store_true", help="only the single-frame run")
    ap.add_argument("--frames", type=int, default=12)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--split", choices=("tune", "test"), default="test", help="which PKLot days to score")
    ap.add_argument("--visuals", action="store_true", help="write the step-by-step sheets instead of metrics")
    ap.add_argument("--before", help="calibrate.py of an older version, for the before/after panel")
    a = ap.parse_args()
    if a.visuals:
        OUT.mkdir(parents=True, exist_ok=True)
        todo = list(scenes(8, a.split))
        first = {k: next((src for _, name, src, _ in todo if name.startswith(v)), None) for k, v in SHEETS.items()}
        jobs = [(k, src, 8, a.before) for k, src in first.items() if src]
        with ProcessPoolExecutor(a.workers) as ex:
            print("wrote", *ex.map(visuals, jobs))
        sys.exit()
    res = {"split": a.split, "min_iou": 0.5, "single_frame": run(1, a.workers, a.split)}
    show("single frame", res["single_frame"])
    if not a.single:
        res["multi_frame"] = run(a.frames, a.workers, a.split)
        show(f"{a.frames} frames", res["multi_frame"])
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "metrics.json").write_text(json.dumps(res, indent=1), encoding="utf8")
