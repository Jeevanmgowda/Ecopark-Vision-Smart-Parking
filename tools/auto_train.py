"""Train, test and install a model for one camera from your own labelled data.

    python -m tools.auto_train training_data/gate_camera --name gate_camera

The folder may hold either or both, at any depth:
- photos with PKLot-style labels: 2026-01-31_08_00_00.jpg beside 2026-01-31_08_00_00.xml
- recordings with labels: clip.mp4 beside clip.truth.json ({"polys": [...], "truth": [[0, 1, null, ...], ...]})

What it does: checks the data, splits it by day, fine-tunes the generic network, picks the
cutoff on days kept for that, and scores once on test days nothing was fitted to. The model
is installed only if it beats what the app uses now. Needs: pip install -r requirements-train.txt
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

import cv2
import numpy as np

from ecopark import data_root, path
from ecopark.ai_model import SlotClassifiers
from ecopark.camera import parse_pklot_xml
from ecopark.layout import warp_patch

MODELS = Path(path("models", "camera_real"))
GALLERY = Path(path("frontend", "public", "replays"))
VIDEO = (".mp4", ".avi", ".mov", ".mkv", ".webm")
GENERIC = 20000
MIN_CLASS = 30  # free and taken crops needed in each of the train, selection and test parts
MAX_FRAMES = 600


class BadData(ValueError):
    """The data cannot be used; the message says what to change."""


# ------------------------------------------------------------------ reading
def _photos(root, problems):
    for xml in sorted(root.rglob("*.xml")):
        img = cv2.imread(str(xml.with_suffix(".jpg"))) if xml.with_suffix(".jpg").exists() else None
        if img is None:
            problems["labels without a readable photo"] = problems.get("labels without a readable photo", 0) + 1
            continue
        polys, truth, _ = parse_pklot_xml(str(xml))
        day = re.search(r"\d{4}-\d{2}-\d{2}", xml.stem)
        yield (day.group() if day else xml.parent.name), img, polys, truth


def _recordings(root, problems):
    for side in sorted(root.rglob("*.truth.json")):
        stem = side.name[: -len(".truth.json")]
        video = next((side.with_name(stem + e) for e in VIDEO if side.with_name(stem + e).exists()), None)
        if video is None:
            problems["labels without a recording"] = problems.get("labels without a recording", 0) + 1
            continue
        d = json.loads(side.read_text(encoding="utf8"))
        polys, truth = d["polys"], d["truth"]
        if any(row is not None and len(row) != len(polys) for row in truth):
            raise BadData(f"{side.name}: every frame needs one label per bay ({len(polys)}).")
        cap, every = cv2.VideoCapture(str(video)), max(1, len(truth) // MAX_FRAMES)
        day = d.get("meta", {}).get("day") or stem
        try:
            for i, row in enumerate(truth):
                ok, img = cap.read()
                if not ok:
                    problems["labelled frames missing from a recording"] = len(truth) - i
                    break
                if i % every == 0 and row is not None:
                    yield day, img, polys, row
        finally:
            cap.release()


def read(root, log=print):
    """Crops, labels, day and time position of each crop, plus the camera's bay outlines."""
    root = Path(root)
    if not root.exists():
        raise BadData(f"{root} does not exist.")
    problems, seen, views = {}, set(), {}
    X, y, day, order = [], [], [], []
    for source in (_photos, _recordings):
        for n, (when, img, polys, truth) in enumerate(source(root, problems)):
            key = hashlib.blake2b(img.tobytes(), digest_size=16).digest()
            if key in seen:
                problems["identical images skipped"] = problems.get("identical images skipped", 0) + 1
                continue
            seen.add(key)
            if not polys:
                continue
            # The camera may have been moved between days: keep one outline set per view.
            view = (len(polys), *np.round(np.mean(polys[0], axis=0) / 10).astype(int))
            views.setdefault(view, [[[float(v) for v in pt] for pt in p] for p in polys])
            for poly, label in zip(polys, truth):
                if label is None:
                    problems["unlabelled bays skipped"] = problems.get("unlabelled bays skipped", 0) + 1
                elif int(label) not in (0, 1):
                    raise BadData("Labels must be 0 (free) or 1 (taken).")
                else:
                    X.append(warp_patch(img, poly, size=64, margin=0.12))
                    y.append(int(label))
                    day.append(when)
                    order.append(n)
    if not X:
        hint = ""
        if any(p.suffix.lower() in (*VIDEO, ".jpg", ".png") for p in root.rglob("*")):
            hint = " Images or videos were found, but none has a label file beside it."
        raise BadData("No labelled bays found." + hint)
    y = np.array(y)
    log(f"found {len(y)} labelled bays in {len(seen)} images over {len(set(day))} day(s): "
        f"{int((y == 0).sum())} free, {int((y == 1).sum())} taken")
    for what, count in problems.items():
        log(f"  note: {count} {what}")
    return np.array(X), y, np.array(day), np.array(order), list(views.values()), problems


# ------------------------------------------------------------------ splitting
def split(y, day, order, keep_test=()):
    """(train, select, test, by_day). Whole days are kept together. With under three days, blocks of
    time are used instead: a parked car can then appear in two parts, so scores are optimistic."""
    unit, by_day = day, True
    if len(set(day)) < 3:
        ranks = np.argsort(np.argsort(np.array([f"{d}|{o:08d}" for d, o in zip(day, order)]), kind="stable"))
        unit, by_day = np.array([f"block {10 * r // len(y)}" for r in ranks]), False
        # All bays of one image belong together.
        for image in set(zip(day, order)):
            same = (day == image[0]) & (order == image[1])
            unit[same] = unit[np.flatnonzero(same)[0]]
    names = sorted(set(unit))
    counts = {u: np.bincount(y[unit == u], minlength=2) for u in names}
    fixed = [u for u in names if u in set(keep_test)] if by_day else []
    rest = [u for u in names if u not in fixed]

    def smallest(units):
        return min(sum((counts[u] for u in units), np.zeros(2, int)))

    best = None
    for seed in range(400):
        order_ = np.random.default_rng(seed).permutation(rest).tolist()
        n = len(order_)
        test = fixed or order_[: max(1, round(0.25 * n))]
        left = [u for u in order_ if u not in test]
        select = left[: max(1, round(0.3 * len(left)))]
        train = left[len(select) :]
        if train:
            score = min(smallest(train), 2 * smallest(select), 2 * smallest(test))
            if best is None or score > best[0]:
                best = score, train, select, test
    if best is None or min(smallest(p) for p in best[1:]) < MIN_CLASS:
        raise BadData(
            f"Not enough variety: training, selection and test each need at least {MIN_CLASS} free and "
            f"{MIN_CLASS} taken bays. Add photos from more times of day, when the lot is emptier and fuller."
        )
    return (*(np.isin(unit, p) for p in best[1:]), by_day)


# ------------------------------------------------------------------ comparing
def scores(y, busy):
    free, taken = y == 0, y == 1
    return {
        "n": int(len(y)),
        "accuracy": float(np.mean(busy == y)),
        "false_occupied_rate": float(np.mean(busy[free])) if free.any() else 0.0,
        "missed_occupied_rate": float(np.mean(~busy[taken])) if taken.any() else 0.0,
    }


def current(clf, X, polys):
    """What the app decides today for these crops: the matching camera model, else the generic blend."""
    cam, _ = clf.match(polys)
    step = range(0, len(X), 512)
    if cam and cam.get("net") is not None:
        return np.concatenate([clf.predict_cnn(list(X[i : i + 512]), cam["net"]) for i in step]) > cam["cnn_cutoff"], cam
    m = json.loads((MODELS / "metrics.json").read_text())
    w = m["ensemble_weights"]
    p = (
        w["cnn"] * np.concatenate([clf.predict_cnn(list(X[i : i + 512])) for i in step])
        + w["hog_svm"] * np.concatenate([clf.predict_svm(list(X[i : i + 512])) for i in step])
    ) / (w["cnn"] + w["hog_svm"])
    return p > m["ensemble_threshold"], None


def better(new, old):
    """Install only a model that is more accurate without showing more taken bays as free."""
    return new["accuracy"] > old["accuracy"] and new["missed_occupied_rate"] <= old["missed_occupied_rate"]


def generic_crops(name, n, rng):
    """Crops of other cameras, so fine-tuning does not forget them: data/patches.npz, or the bundled gallery."""
    cache = Path(data_root()) / "patches.npz"
    if cache.exists() and (MODELS / "split.npz").exists():
        with np.load(cache, allow_pickle=False) as d:
            rows = np.load(MODELS / "split.npz")["train"]
            if rows.max() < len(d["y"]):
                rows = rows[np.char.lower(d["group"][rows].astype(str)) != name.lower()]
                rows = np.sort(rng.choice(rows, min(n, len(rows)), replace=False))
                return d["X"][rows], d["y"][rows].astype(int)
    X, y = [], []
    groups = [g for g in json.loads((GALLERY / "gallery.json").read_text())
              if g["kind"] == "crop" and g["split"] == "train" and g["name"].lower() != name.lower()]
    pages = [p for g in groups for p in g["pages"]]
    for page in rng.permutation(pages)[: n // 256 + 1]:
        sheet = cv2.imread(str(GALLERY / (page + ".webp")))
        for k, row in enumerate(json.loads((GALLERY / (page + ".json")).read_text())):
            r, c = 64 * (k // 16), 64 * (k % 16)
            X.append(sheet[r : r + 64, c : c + 64])
            y.append(row[1])
    return np.array(X[:n]), np.array(y[:n], int)


# ------------------------------------------------------------------ installing
def install(name, entry, onnx, log=print):
    target = MODELS / "cameras" / f"{name.lower()}_cnn.onnx"
    calibration = MODELS / "calibration.json"
    backup = Path(data_root()) / "model_backups" / time.strftime("%Y%m%d-%H%M%S")
    backup.mkdir(parents=True, exist_ok=True)
    for old in (target, calibration):
        if old.exists():
            shutil.copy(old, backup)
    target.parent.mkdir(parents=True, exist_ok=True)
    fresh = target.with_suffix(".new")
    shutil.copy(onnx, fresh)
    os.replace(fresh, target)
    cameras = json.loads(calibration.read_text(encoding="utf8"))["cameras"] if calibration.exists() else []
    entry["cnn"] = target.relative_to(MODELS).as_posix()
    cameras = [c for c in cameras if c["camera"].lower() != name.lower()] + [entry]
    fresh = calibration.with_suffix(".new")
    fresh.write_text(json.dumps({"cameras": cameras}, indent=1), encoding="utf8")
    os.replace(fresh, calibration)
    log(f"installed {target.name}; the previous files are in {backup}")


def run(source, name, epochs=8, dry_run=False, log=print):
    """Returns the report. report["installed"] says whether the app now uses the new model."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name):
        raise BadData("Use letters, digits, - and _ for the camera name.")
    try:
        import torch  # noqa: F401

        from ecopark import parknet
    except ImportError:
        raise BadData("Training needs PyTorch: pip install -r requirements-train.txt") from None
    X, y, day, order, views, problems = read(source, log)
    clf = SlotClassifiers(str(MODELS))
    # A camera keeps its test days between runs, so scores stay comparable and honest.
    known = next((c for c in clf.calibration if c["camera"].lower() == name.lower()), {})
    train, select, test, by_day = split(y, day, order, known.get("test_days", ()))
    if not by_day:
        log("  note: under three days of data, so the test is weaker. Add more days for a reliable score.")
    log(f"split: {train.sum()} bays to train, {select.sum()} to select, {test.sum()} to test")
    gX, gy = generic_crops(name, GENERIC, np.random.default_rng(42))
    allX, ally = np.concatenate([gX, X]), np.concatenate([gy, y])
    rows = np.concatenate([np.arange(len(gy)), len(gy) + np.flatnonzero(train)])
    # Half of every batch comes from this camera, and each half is balanced between free and taken.
    share = np.concatenate([1 / np.bincount(gy, minlength=2)[gy], 1 / np.bincount(y[train], minlength=2)[y[train]]])
    init = torch.load(MODELS / "best.pt", weights_only=True)
    net, history = parknet.fit(allX, ally, rows, len(gy) + np.flatnonzero(select), epochs, 0.002, init, share, log=log)
    cutoff = parknet.best_cutoff(y[select], parknet.predict(net, X[select]))
    old, cam = current(clf, X[test], views[0])
    before, after = scores(y[test], old), scores(y[test], parknet.predict(net, X[test]) > cutoff)
    ok = better(after, before)
    for label, r in (("now", before), ("new", after)):
        log(f"{label}: accuracy {100 * r['accuracy']:.2f}%  free shown taken {100 * r['false_occupied_rate']:.2f}%  "
            f"taken shown free {100 * r['missed_occupied_rate']:.2f}%")
    report = {"camera": name, "installed": False, "better": ok, "tested_on_unseen_days": by_day, "before": before,
              "after": after, "compared_with": cam["camera"] if cam else "generic", "cutoff": cutoff,
              "problems": problems, "epochs": history}
    if ok and not dry_run:
        out = Path(data_root()) / "training" / name
        out.mkdir(parents=True, exist_ok=True)
        parknet.export(net, out / "cnn.onnx", X[select][:64])
        days = lambda m: sorted(set(day[m])) if by_day else []  # noqa: E731
        install(name, {
            "camera": name, "polys": views[0], "views": views, "offsets": [0.0] * max(map(len, views)),
            "cnn_cutoff": cutoff, "cnn_train_days": days(train), "cnn_select_days": days(select),
            "test_days": days(test), "tested_on_unseen_days": by_day,
            "cnn_report": {"test_all": {"previous": before, "camera_cnn": after}},
        }, out / "cnn.onnx", log)
        report["installed"] = True
        log("Reconnect the camera in the app to use the new model.")
    elif not ok:
        log("Not installed: the new model is not better than the one in use, so nothing changed.")
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("source", help="folder with labelled photos or recordings")
    ap.add_argument("--name", help="camera name (default: the folder's name)")
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--dry-run", action="store_true", help="train and score, but install nothing")
    ap.add_argument("--report", help="also write the result to this JSON file")
    a = ap.parse_args()
    cv2.setNumThreads(1)
    try:
        report = run(a.source, a.name or Path(a.source).resolve().name, a.epochs, a.dry_run,
                     lambda m: print(m, flush=True))
    except BadData as e:
        sys.exit(f"Cannot train: {e}")
    if a.report:
        Path(a.report).write_text(json.dumps(report, indent=1), encoding="utf8")


if __name__ == "__main__":
    main()
