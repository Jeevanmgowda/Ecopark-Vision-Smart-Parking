"""Convert downloaded datasets (and labelled recordings) into one uniform patch set: data/patches.npz

Each sample: 64x64 BGR uint8 patch, label (0 free / 1 occupied), group (parking
lot or camera - used for leave-one-lot-out testing) and weather condition.

Sources handled (whatever is present under the data folder):
- PKLot full images + XML -> slots perspective-cropped exactly like the live pipeline
- PKLotSegmented/<lot>/<weather>/<date>/{Empty,Occupied}/*.jpg
- CNRPark  <A|B>/{free,busy}/*.jpg
- CNR-EXT  PATCHES/<WEATHER>/<date>/camera<N>/*.jpg with labels from LABELS/*.txt
- Recordings in uploads/ with a <name>.truth.json sidecar (tools/make_recordings.py)

    python datasets/prepare.py --per-group 8000
"""
import argparse
import glob
import json
import os
import random
import sys
from collections import defaultdict

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from ecopark import data_root, path  # noqa: E402
from ecopark.camera import parse_pklot_xml  # noqa: E402
from ecopark.layout import warp_patch  # noqa: E402

WEATHERS = {"sunny": "sunny", "cloudy": "cloudy", "overcast": "cloudy", "rainy": "rainy", "rain": "rainy"}
LOTS = ("PUCPR", "UFPR04", "UFPR05")


def upright64(img):
    h, w = img.shape[:2]
    if w > h * 1.15:
        img = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    return cv2.resize(img, (64, 64), interpolation=cv2.INTER_AREA)


def weather_of(parts):
    for p in parts:
        if p.lower() in WEATHERS:
            return WEATHERS[p.lower()]
    return "mixed"


def collect_pklot_full(root, rng):
    """yield (loader, label, group, weather) - loader returns a patch."""
    items = []
    for xml in glob.glob(os.path.join(root, "**", "*.xml"), recursive=True):
        parts = os.path.normpath(xml).split(os.sep)
        if any("segmented" in p.lower() for p in parts):
            continue
        lot = next((p.upper() for p in parts if p.upper() in LOTS), None)
        if lot and os.path.exists(xml[:-4] + ".jpg"):
            items.append((xml, lot, weather_of(parts)))
    rng.shuffle(items)
    return items


def collect_files(root):
    out = []  # (file, label, group, weather)
    labels = {}
    for txt in glob.glob(os.path.join(root, "**", "*.txt"), recursive=True):
        try:
            with open(txt, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    sp = line.strip().split()
                    if len(sp) == 2 and sp[1] in ("0", "1") and sp[0].lower().endswith(".jpg"):
                        labels[sp[0].replace("\\", "/").lower()] = int(sp[1])
        except OSError:
            pass
    for fp in glob.glob(os.path.join(root, "**", "*.jpg"), recursive=True):
        parts = os.path.normpath(fp).split(os.sep)
        low = [p.lower() for p in parts]
        if os.path.exists(fp[:-4] + ".xml"):
            continue  # full PKLot image, handled separately
        label = None
        if "empty" in low or "free" in low:
            label = 0
        elif "occupied" in low or "busy" in low:
            label = 1
        else:
            rel = "/".join(parts).lower()
            for k in range(len(parts)):
                key = "/".join(parts[k:]).lower()
                if key in labels:
                    label = labels[key]
                    break
            if label is None and rel:
                continue
        if label is None:
            continue
        if any("segmented" in p for p in low):
            lot = next((p.upper() for p in parts if p.upper() in LOTS), "PKLOT")
            group = lot
        elif any(p.startswith("camera") for p in low) and ("patches" in low or "cnr-ext" in "/".join(low)):
            cam = next(p for p in low if p.startswith("camera"))
            group = f"CNR-EXT-{cam}"
        elif "cnrpark" in "/".join(low):
            ab = next((p for p in parts if p in ("A", "B")), "A")
            group = f"CNRPark-{ab}"
        else:
            group = "OTHER"
        out.append((fp, label, group, weather_of(parts)))
    return out


def collect_videos(video_dir, every, per_video, include_real=False):
    """Labelled bay patches from recordings that have a <name>.truth.json sidecar.

    PKLot recordings are skipped by default: their frames are already in the
    image dataset, and adding them twice would leak test lots into training.
    """
    out = []  # (patch, label, group, weather)
    for side in sorted(glob.glob(os.path.join(video_dir, "*.truth.json"))):
        with open(side, "r", encoding="utf-8") as f:
            d = json.load(f)
        meta = d.get("meta", {})
        if meta.get("kind") == "pklot" and not include_real:
            continue
        name = os.path.basename(side)[:-len(".truth.json")]
        vp = next((side[:-len(".truth.json")] + e for e in (".mp4", ".avi", ".mov", ".mkv") if
                   os.path.exists(side[:-len(".truth.json")] + e)), None)
        if not vp:
            continue
        cap = cv2.VideoCapture(vp)
        polys, truth = d["polys"], d["truth"]
        wx = meta.get("weather", "mixed")
        wx = {"clear": "sunny", "rain": "rainy", "overcast": "cloudy"}.get(wx, wx)
        got, i = [], 0
        while True:
            ok, frame = cap.read()
            if not ok or i >= len(truth):
                break
            if i % every == 0 and truth[i] is not None:
                for poly, t in zip(polys, truth[i]):
                    if t is not None:
                        got.append((warp_patch(frame, poly, size=64, margin=0.12), int(t), f"VID-{name}", wx))
            i += 1
        cap.release()
        random.Random(0).shuffle(got)
        # balance classes inside each video
        free = [g for g in got if g[1] == 0][:per_video // 2]
        occ = [g for g in got if g[1] == 1][:per_video // 2]
        out += free + occ
        print(f"  VID-{name:<34} free {len(free):>6}  occupied {len(occ):>6}")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-group", type=int, default=8000, help="max patches per lot/camera (balanced by class)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--no-videos", action="store_true", help="skip labelled recordings in uploads/")
    ap.add_argument("--video-every", type=int, default=3, help="use every N-th frame of each recording")
    ap.add_argument("--per-video", type=int, default=3000, help="max patches per recording")
    ap.add_argument("--include-real-videos", action="store_true",
                    help="also use PKLot recordings (duplicates PKLot images - avoid for fair tests)")
    a = ap.parse_args()
    rng = random.Random(a.seed)
    root = data_root()
    buckets = defaultdict(list)  # (group, label) -> list of (kind, payload, weather)
    for fp, lab, grp, w in collect_files(root):
        buckets[(grp, lab)].append(("file", fp, w))
    full = collect_pklot_full(root, rng)
    print(f"found {len(full)} PKLot full images, "
          f"{sum(len(v) for v in buckets.values())} labelled patch files")
    # sample slots from full images until each lot has enough of both classes
    half = a.per_group // 2
    for xml, lot, w in full:
        if len(buckets[(lot, 0)]) >= half * 2 and len(buckets[(lot, 1)]) >= half * 2:
            continue
        polys, truth, _ = parse_pklot_xml(xml)
        for poly, t in zip(polys, truth):
            if t is not None and len(buckets[(lot, t)]) < half * 2:
                buckets[(lot, t)].append(("slot", (xml, poly), w))
    X, y, g, wt, days = [], [], [], [], []
    img_cache = {}
    groups = sorted({k[0] for k in buckets})
    for grp in groups:
        for lab in (0, 1):
            items = buckets.get((grp, lab), [])
            rng.shuffle(items)
            items = items[:half]
            for kind, payload, w in items:
                if kind == "file":
                    img = cv2.imread(payload)
                    if img is None:
                        continue
                    patch, day = upright64(img), ""
                else:
                    xml, poly = payload
                    jp = xml[:-4] + ".jpg"
                    if jp not in img_cache:
                        if len(img_cache) > 64:
                            img_cache.clear()
                        img_cache[jp] = cv2.imread(jp)
                    img = img_cache[jp]
                    if img is None:
                        continue
                    patch = warp_patch(img, poly, size=64, margin=0.12)
                    day = os.path.basename(os.path.dirname(xml))
                X.append(patch); y.append(lab); g.append(grp); wt.append(w); days.append(day)
        n0 = sum(1 for gg, yy in zip(g, y) if gg == grp and yy == 0)
        n1 = sum(1 for gg, yy in zip(g, y) if gg == grp and yy == 1)
        print(f"  {grp:<20} free {n0:>6}  occupied {n1:>6}")
    if not a.no_videos:
        print("recordings:")
        for patch, lab, grp, w in collect_videos(path("uploads"), a.video_every, a.per_video, a.include_real_videos):
            X.append(patch); y.append(lab); g.append(grp); wt.append(w); days.append("")
    if not X:
        sys.exit("No labelled data found. Run datasets/download.py first.")
    out = os.path.join(root, "patches.npz")
    np.savez_compressed(out, X=np.stack(X).astype(np.uint8), y=np.array(y, np.int64),
                        group=np.array(g), weather=np.array(wt),
                        day=np.array(days))  # PKLot day folder, so a camera's test days can be left out
    print(f"saved {len(X)} patches -> {out}")


if __name__ == "__main__":
    main()
