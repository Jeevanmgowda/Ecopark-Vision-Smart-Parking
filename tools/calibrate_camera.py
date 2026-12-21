"""Per-bay calibration for a fixed PKLot camera, fitted offline on labelled days.

Run from project root: python -m tools.calibrate_camera [UFPR05]
Writes models/camera_real/calibration.json. The runtime applies it to any layout
whose bays overlap this camera's bays; other cameras are unaffected.

Days are split, never images: recording days and every other remaining day per
weather are held out, so the reported numbers are "same camera, unseen days".
"""

import glob
import json
import os
import sys
from pathlib import Path

import cv2
import numpy as np

from ecopark import data_root
from ecopark.ai_model import SlotClassifiers
from ecopark.camera import parse_pklot_xml
from ecopark.layout import warp_patch

OUT = Path("models/camera_real")
# Days the bundled recordings were made from: never used for fitting.
RECORDINGS = {
    "UFPR05": {"2013-02-23", "2013-03-14", "2013-03-15", "2013-04-09"},
    "UFPR04": {"2012-12-24", "2013-01-16", "2013-01-19"},
    "PUCPR": {"2012-09-15", "2012-09-16", "2012-10-11", "2012-10-29", "2012-11-08", "2012-11-09"},
}
GRID = np.arange(-6, 6.01, 0.25)
MISS_COST = 2.0


def logit(p):
    p = np.clip(p, 1e-4, 1 - 1e-4)
    return np.log(p / (1 - p))


def patches(lot):
    root = next(Path(data_root()).glob(f"PKLot/**/PKLot/{lot}"))
    X, y, day, weather, bay, views = [], [], [], [], [], {}
    for xml in sorted(glob.glob(str(root / "*" / "*" / "*.xml"))):
        img = cv2.imread(xml[:-4] + ".jpg")
        if img is None:
            continue
        ps, truth, ids = parse_pklot_xml(xml)
        # The camera may have been moved between days: keep one outline set per view.
        view = tuple(np.round(np.mean(ps[0], axis=0) / 10).astype(int))
        views.setdefault(view, [[[float(v) for v in pt] for pt in p] for p in ps])
        parts = os.path.normpath(xml).split(os.sep)
        for p, t, i in zip(ps, truth, ids):
            if t is not None:
                X.append(warp_patch(img, p, size=64, margin=0.12))
                y.append(int(t))
                day.append(parts[-2])
                weather.append(parts[-3].lower())
                bay.append(int(i) - 1)
    return np.array(X), np.array(y), np.array(day), np.array(weather), np.array(bay), list(views.values())


def scores(y, pred):
    free, busy = y == 0, y == 1
    return {
        "n": int(len(y)),
        "accuracy": float(np.mean(pred == y)),
        "false_occupied_rate": float(np.mean(pred[free])),
        "missed_occupied_rate": float(np.mean(~pred[busy])),
    }


def main(lot="UFPR05"):
    metrics = json.loads((OUT / "metrics.json").read_text())
    w, cutoff = metrics["ensemble_weights"], metrics["ensemble_threshold"]
    X, y, day, weather, bay, views = patches(lot)
    polys = views[0]
    clf = SlotClassifiers(str(OUT))
    batch = range(0, len(X), 512)
    cnn = np.concatenate([clf.predict_cnn(list(X[k : k + 512])) for k in batch])
    hog = np.concatenate([clf.predict_svm(list(X[k : k + 512])) for k in batch])
    p = (w["cnn"] * cnn + w["hog_svm"] * hog) / (w["cnn"] + w["hog_svm"])
    # Offsets act on the logit around the ensemble cutoff the engine already uses.
    z = logit(p) - logit(cutoff)

    held = RECORDINGS.get(lot, set())
    fit = set()
    for wx in sorted(set(weather)):
        fit |= set(sorted(set(day[weather == wx]) - held)[0::2])
    F = np.isin(day, sorted(fit))

    def cost(m, o):
        free, busy = m & (y == 0), m & (y == 1)
        wrong_free = np.mean(z[busy] + o <= 0) if busy.any() else 0.0
        wrong_busy = np.mean(z[free] + o > 0) if free.any() else 0.0
        # Sending a driver to a taken bay is worse than hiding a free one.
        return wrong_busy + MISS_COST * wrong_free

    offsets = []
    for b in range(len(polys)):
        m = F & (bay == b)
        # ties prefer the smallest correction
        offsets.append(float(min(GRID, key=lambda o: (cost(m, o), abs(o)))) if m.any() else 0.0)
    calibrated = z + np.array(offsets)[bay] > 0
    T, R = ~F, np.isin(day, sorted(held))
    report = {
        "camera": lot,
        "polys": polys,
        "views": views,
        "offsets": offsets,
        "miss_cost": MISS_COST,
        "fit_days": sorted(fit),
        "test_days": sorted(set(day[T])),
        "recording_days": sorted(held & set(day)),
        "test_before": scores(y[T], z[T] > 0),
        "test_after": scores(y[T], calibrated[T]),
        "recording_days_before": scores(y[R], z[R] > 0),
        "recording_days_after": scores(y[R], calibrated[R]),
    }
    path = OUT / "calibration.json"
    cameras = json.loads(path.read_text())["cameras"] if path.exists() else []
    cameras = [c for c in cameras if c["camera"] != lot] + [report]
    path.write_text(json.dumps({"cameras": cameras}, indent=1), encoding="utf8")
    for k in ("test_before", "test_after", "recording_days_before", "recording_days_after"):
        print(k, report[k])


if __name__ == "__main__":
    main(*sys.argv[1:])
