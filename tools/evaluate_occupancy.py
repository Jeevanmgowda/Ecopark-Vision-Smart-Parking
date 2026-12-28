"""Replay every labelled clip through the live engine: occupancy metrics, flicker, camera-view verdicts, speed.

python tools/evaluate_occupancy.py     # writes reports/bay_detection/occupancy.json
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

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ecopark import load_config  # noqa: E402

MODELS = ROOT / "models/camera_real"


class NoStore:
    """The replay must not write into the dashboard's database."""

    def __getattr__(self, name):
        return lambda *a, **k: None


def engine():
    from ecopark.ai_model import SlotClassifiers
    from ecopark.engine import Engine
    cfg = load_config()
    m = json.loads((MODELS / "metrics.json").read_text())
    cfg.update(model_directory=str(MODELS), ensemble_weights=m["ensemble_weights"],
               ensemble_threshold=m["ensemble_threshold"], local=True)
    e = Engine(cfg=cfg, store=NoStore())
    e.clf = SlotClassifiers(str(MODELS))
    return e


def replay(args):
    path, ticks, confirm = args
    cv2.setNumThreads(1)
    e = engine()
    if confirm is not None:
        e.cfg["detector"]["confirm_seconds"] = confirm
    e.display.show = lambda *a: None
    e.set_source({"kind": "video", "path": path})
    tp = fp = tn = fn = unsure = flips = truth_flips = 0
    changed, before, before_t = 0, None, None
    start = time.perf_counter()
    for _ in range(ticks):
        e._tick()
        st = e.state
        changed += st["view"] == "changed"
        now = [s["status"] for s in st["slots"]]
        t = [s["truth"] for s in st["slots"]]
        for s, truth in zip(now, t):
            if truth is None:
                continue
            if s == "uncertain":
                unsure += 1
            elif s == "occupied":
                tp, fp = tp + (truth == 1), fp + (truth == 0)
            else:
                tn, fn = tn + (truth == 0), fn + (truth == 1)
        if before:
            flips += sum(a != b and "uncertain" not in (a, b) for a, b in zip(before, now))
            truth_flips += sum(a != b for a, b in zip(before_t, t))
        before, before_t = now, t
    n = tp + fp + tn + fn
    return os.path.basename(path)[:-4], {
        "accuracy": (tp + tn) / max(1, n), "precision": tp / max(1, tp + fp), "recall": tp / max(1, tp + fn),
        "f1": 2 * tp / max(1, 2 * tp + fp + fn), "confusion": [[int(tn), int(fp)], [int(fn), int(tp)]],
        "uncertain_share": unsure / max(1, n + unsure), "shown_changes": flips, "true_changes": int(truth_flips),
        "view_changed_frames": changed, "bays": len(e.slots), "layout": e.layout_mode,
        "ms_per_frame": round(1000 * (time.perf_counter() - start) / ticks, 1)}


def run(ticks, confirm=None, only="", workers=8):
    paths = [p[:-11] + ".mp4" for p in sorted(glob.glob(str(ROOT / f"uploads/*{only}*.truth.json")))]
    with ProcessPoolExecutor(workers) as ex:
        rows = dict(ex.map(replay, [(p, ticks, confirm) for p in paths]))
    c = np.sum([r["confusion"] for r in rows.values()], axis=0)
    rows["all"] = {"accuracy": float(np.trace(c) / c.sum()), "confusion": c.tolist(),
                   "uncertain_share": float(np.mean([r["uncertain_share"] for r in rows.values()]))}
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--ticks", type=int, default=120)
    ap.add_argument("--confirm", type=float, help="override detector.confirm_seconds")
    ap.add_argument("--only", default="", help="only clips whose name contains this")
    ap.add_argument("--no-write", action="store_true")
    a = ap.parse_args()
    res = run(a.ticks, a.confirm, a.only)
    for k, r in res.items():
        print(f"{k[:44]:44s} acc {r['accuracy']:.3f} unsure {r['uncertain_share']:.3f} "
              + (f"changes {r['shown_changes']}/{r['true_changes']} moved {r['view_changed_frames']} {r['ms_per_frame']} ms" if "bays" in r else ""))
    if not a.no_write:
        out = ROOT / "reports/bay_detection/occupancy.json"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(res, indent=1), encoding="utf8")
