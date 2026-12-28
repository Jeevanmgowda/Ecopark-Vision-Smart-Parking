"""Turn recordings and photo collections into per-bay training datasets.

Label folders are what training reads, so only trusted labels enter available/ and occupied/: ground
truth shipped with the source, or a person's decision. Model predictions are recorded in the metadata
while the image waits in unlabelled/ (or uncertain/ when the model itself is unsure).
"""
import csv
import hashlib
import io
import json
import os
import re
import secrets
import shutil
import threading
import time
import zipfile
from collections import Counter
from pathlib import Path

import cv2
import numpy as np

from . import path
from .calibrate import calibrate
from .camera import parse_pklot_xml
from .crops import SIZES, corrected
from .layout import warp_patch
from .motion import MOVED, STEADY, Reference
from .video import frames_at, probe

FOLDERS = ("available", "occupied", "uncertain", "unlabelled")
TRUSTED = ("ground_truth", "human_verified")
IMAGES = (".jpg", ".jpeg", ".png", ".bmp", ".webp")
FIELDS = ("sample_id", "bay_id", "source", "camera_id", "frame", "timestamp", "polygon", "frame_width", "frame_height",
          "crop_width", "crop_height", "prediction", "prediction_confidence", "calibration_confidence", "label",
          "label_source", "human_verified", "image", "corrected_image", "original_frame", "split")
MAX_SAMPLES = 50000
_lock = threading.RLock()


def root():
    return Path(os.environ.get("ECOPARK_DATASETS") or path("datasets", "generated"))


def folder(dataset_id):
    if not re.fullmatch(r"ds_[0-9]{8}_[0-9]{6}_[0-9a-f]{6}", dataset_id or ""):
        raise ValueError("Unknown dataset.")
    d = root() / dataset_id
    if not (d / "manifest.json").is_file():
        raise ValueError("Unknown dataset.")
    return d


def read(dataset_id):
    return json.loads((folder(dataset_id) / "manifest.json").read_text(encoding="utf8"))


def listing():
    out = []
    for f in sorted(root().glob("ds_*/manifest.json"), reverse=True):
        m = json.loads(f.read_text(encoding="utf8"))
        out.append({**{k: m[k] for k in ("id", "created", "source", "crop_size")}, "counts": summary(m)})
    return out


def summary(m):
    c = Counter(s["label"] for s in m["samples"])
    return {**{f: c[f] for f in FOLDERS}, "total": len(m["samples"]),
            "trusted": sum(s["label_source"] in TRUSTED for s in m["samples"])}


def dhash(img):
    g = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (9, 8), interpolation=cv2.INTER_AREA).astype(int)
    return np.packbits(g[:, 1:] > g[:, :-1])


def split_of(source):
    """Whole recordings go to one split, so near-identical frames never straddle training and test."""
    n = int(hashlib.sha256(source.encode()).hexdigest(), 16) % 100
    return "train" if n < 70 else "val" if n < 85 else "test"


def _write(img, file):
    ok, buf = cv2.imencode(file.suffix, img, [cv2.IMWRITE_JPEG_QUALITY, 92] if file.suffix == ".jpg" else [])
    if not ok:
        raise OSError("Cannot encode image")
    file.write_bytes(buf.tobytes())  # cv2.imwrite cannot open non-ASCII Windows paths


def _save(d, m):
    tmp = d / "manifest.json.tmp"
    tmp.write_text(json.dumps(m, indent=1), encoding="utf8")
    tmp.replace(d / "manifest.json")
    with open(d / "metadata.csv", "w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, FIELDS)
        w.writeheader()
        for s in m["samples"]:
            w.writerow({**s, "polygon": json.dumps(s["polygon"])})


class Builder:
    def __init__(self, source, camera_id="", crop_size=64, classify=None, cutoff=0.5, band=0.08, similar=4):
        if crop_size not in SIZES:
            raise ValueError("Choose a crop size of " + ", ".join(map(str, SIZES)) + ".")
        self.id = time.strftime("ds_%Y%m%d_%H%M%S_", time.gmtime()) + secrets.token_hex(3)
        self.dir = root() / self.id
        for f in (*FOLDERS, "annotations", "original_frames", "corrected_crops"):
            (self.dir / f).mkdir(parents=True)
        self.classify, self.cutoff, self.band, self.similar = classify, cutoff, band, similar
        self.size, self.camera, self.hashes, self.skipped = crop_size, camera_id, {}, 0
        self.m = {"id": self.id, "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "source": source,
                  "crop_size": crop_size, "samples": [], "frames": 0, "near_duplicates_skipped": 0}

    def _sample(self, model, bay, source, frame, stamp, p, truth, **extra):
        """Store one bay image unless it repeats the previous ones of the same bay."""
        guess = None if p is None else "uncertain" if abs(p - self.cutoff) < self.band else "occupied" if p > self.cutoff else "available"
        label = {0: "available", 1: "occupied"}.get(truth) or ("uncertain" if guess == "uncertain" else "unlabelled")
        h = dhash(model)
        # A changed label or prediction is always worth a sample, however alike the images look.
        seen = self.hashes.setdefault((source, bay, label, guess), [])
        if any(np.unpackbits(h ^ o).sum() <= self.similar for o in seen):
            self.skipped += 1
            return
        seen.append(h)
        if len(self.m["samples"]) >= MAX_SAMPLES:
            raise ValueError(f"The dataset reached its limit of {MAX_SAMPLES} samples. Use a longer interval.")
        sid = f"{len(self.m['samples']) + 1:06d}"
        rel = f"{label}/{sid}.png"
        _write(model, self.dir / rel)
        self.m["samples"].append({
            "sample_id": sid, "bay_id": bay, "source": source, "camera_id": self.camera, "frame": frame, "timestamp": stamp,
            "polygon": [], "frame_width": None, "frame_height": None, "crop_width": model.shape[1], "crop_height": model.shape[0],
            "prediction": guess, "prediction_confidence": None if p is None else round(float(max(p, 1 - p)), 4),
            "calibration_confidence": None, "label": label,
            "label_source": "ground_truth" if truth in (0, 1) else "predicted" if guess else "unlabelled",
            "human_verified": False, "image": rel, "corrected_image": "", "original_frame": "", "split": split_of(source), **extra})

    def scene(self, frame, slots, source, number, stamp, truth=None):
        """Crop every bay of one raw frame."""
        probs = self.classify(frame, slots) if self.classify and slots else [None] * len(slots)
        before = len(self.m["samples"])
        name = f"{self.m['frames'] + 1:06d}"
        h, w = frame.shape[:2]
        for s, p, t in zip(slots, probs, truth or [None] * len(slots)):
            n = len(self.m["samples"])
            self._sample(warp_patch(frame, s["poly"], self.size, 0.12), s["id"], source, number, stamp, p, t,
                         polygon=[[round(float(x), 2), round(float(y), 2)] for x, y in s["poly"]], frame_width=w, frame_height=h,
                         calibration_confidence=s.get("confidence"), original_frame=f"original_frames/{name}.jpg")
            if len(self.m["samples"]) > n:
                rel = f"corrected_crops/{self.m['samples'][-1]['sample_id']}.jpg"
                _write(corrected(frame, s["poly"]), self.dir / rel)
                self.m["samples"][-1]["corrected_image"] = rel
        if len(self.m["samples"]) == before:
            return
        self.m["frames"] += 1
        _write(frame, self.dir / f"original_frames/{name}.jpg")
        (self.dir / f"annotations/{name}.json").write_text(json.dumps(
            {"image": f"original_frames/{name}.jpg", "source": source, "frame": number, "timestamp": stamp, "size": [w, h],
             "bays": [{"id": s["id"], "poly": s["poly"], "approved": s.get("approved", True)} for s in slots]}), encoding="utf8")

    def cut(self, img, name, truth):
        """An image that already shows a single bay: no scene calibration."""
        model = cv2.resize(img, (self.size, self.size), interpolation=cv2.INTER_AREA)
        self._sample(model, "", name, 0, None, None, truth)

    def finish(self, slots):
        if not self.m["samples"]:
            shutil.rmtree(self.dir)
            raise ValueError("No bay images were found in this source.")
        self.m["near_duplicates_skipped"] = self.skipped
        (self.dir / "layout.json").write_text(json.dumps({"slots": slots}, indent=1), encoding="utf8")
        with _lock:
            _save(self.dir, self.m)
        return {"id": self.id, "frames": self.m["frames"], "skipped": self.skipped, "counts": summary(self.m)}

    def discard(self):
        shutil.rmtree(self.dir, ignore_errors=True)


def from_video(video, slots, every, job, truth=None, **kw):
    """`truth(frame number)` returns a list aligned with slots when the clip has reference labels."""
    info = probe(video)
    if not 0.1 <= every <= 3600:
        raise ValueError("Choose an interval between 0.1 and 3600 seconds.")
    name = os.path.basename(str(video))
    b = Builder(name, **kw)
    b.m["video"] = info
    ref = None
    try:
        for number, stamp, frame in frames_at(video, every, job.step):
            ref = ref or Reference(frame, [s["poly"] for s in slots])
            verdict, M, _ = ref.compare(frame)
            here = slots
            if verdict == MOVED:
                here = [{**s, "poly": cv2.transform(np.float32([s["poly"]]), M)[0].tolist()} for s in slots]
            b.scene(frame, here, name, number, round(stamp, 3), truth and truth(number))
        return b.finish(slots)
    except BaseException:
        b.discard()
        raise


def _word(p):
    """Label given by a folder name of a pre-cropped set (PKLot, CNRPark and common spellings)."""
    for part in reversed([x.lower() for x in Path(p).parts[:-1]]):
        if part in ("busy", "occupied", "full"):
            return 1
        if part in ("free", "empty", "available", "vacant"):
            return 0
    return None


def from_images(directory, slots, job, view=None, **kw):
    """Photos: PKLot-style XML beside a photo is ground truth, small images are single bays, and other
    scenes use the current layout when they show the same view as `view`, else automatic calibration."""
    directory = Path(directory)
    files = sorted(p for p in directory.rglob("*") if p.suffix.lower() in IMAGES)
    if not files:
        raise ValueError("The collection has no images.")
    b = Builder(directory.name, **kw)
    ref = Reference(view, [s["poly"] for s in slots]) if slots and view is not None else None
    try:
        for k, f in enumerate(files):
            job.step(k / len(files), f"Image {k + 1} of {len(files)}")
            img = cv2.imdecode(np.frombuffer(f.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
            if img is None:
                continue
            name = f.relative_to(directory).as_posix()
            xml = f.with_suffix(".xml")
            if xml.is_file():
                polys, truth, ids = parse_pklot_xml(xml)
                b.scene(img, [{"id": f"P{i}", "poly": p} for i, p in zip(ids, polys)], str(Path(name).parent), k, None, truth)
                continue
            if max(img.shape[:2]) < 320:
                b.cut(img, name, _word(name))
                continue
            verdict, M, _ = ref.compare(img) if ref else (None, None, None)
            if verdict in (STEADY, MOVED):
                here = [{**s, "poly": cv2.transform(np.float32([s["poly"]]), M)[0].tolist()} for s in slots]
            else:
                here = [{**s, "approved": False} for s in calibrate(img)[0]]
            b.scene(img, here, name, k, None)
        return b.finish(slots or [])
    except BaseException:
        b.discard()
        raise


def label(dataset_id, sample_ids, value):
    """A person's decision. Moves the image into its label folder."""
    if value not in FOLDERS:
        raise ValueError("Unknown label.")
    with _lock:
        d, m = folder(dataset_id), read(dataset_id)
        wanted = set(sample_ids)
        n = 0
        for s in m["samples"]:
            if s["sample_id"] not in wanted:
                continue
            new = f"{value}/{s['sample_id']}.png"
            if new != s["image"]:
                os.replace(d / s["image"], d / new)
            sure = value in ("available", "occupied")
            s.update(label=value, image=new, human_verified=sure,
                     label_source="human_verified" if sure else "predicted" if s["prediction"] else "unlabelled")
            n += 1
        _save(d, m)
    return n


def image(dataset_id, sample_id, kind="image"):
    s = next((s for s in read(dataset_id)["samples"] if s["sample_id"] == sample_id), None)
    if s is None or not s.get(kind):
        raise ValueError("Unknown sample.")
    return folder(dataset_id) / s[kind]


def coco(m, d):
    """Polygon annotations of whole frames, for training a bay segmentation model."""
    out = {"images": [], "annotations": [], "categories": [{"id": 1, "name": "parking_bay"}]}
    for i, f in enumerate(sorted((d / "annotations").glob("*.json")), 1):
        a = json.loads(f.read_text(encoding="utf8"))
        out["images"].append({"id": i, "file_name": a["image"], "width": a["size"][0], "height": a["size"][1]})
        for b in a["bays"]:
            if not b["approved"]:
                continue  # automatic outlines nobody approved are not annotations
            p = np.float32(b["poly"])
            x, y, w, h = cv2.boundingRect(p)
            out["annotations"].append({"id": len(out["annotations"]) + 1, "image_id": i, "category_id": 1, "iscrowd": 0,
                                       "segmentation": [p.ravel().round(2).tolist()], "bbox": [x, y, w, h],
                                       "area": float(cv2.contourArea(p))})
    return out


def yolo(m, d):
    """(archive name, text or file) pairs in the YOLO segmentation layout."""
    splits = {s["original_frame"]: s["split"] for s in m["samples"] if s["original_frame"]}
    yield "yolo/data.yaml", "path: .\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: parking_bay\n"
    for f in sorted((d / "annotations").glob("*.json")):
        a = json.loads(f.read_text(encoding="utf8"))
        w, h = a["size"]
        part = splits.get(a["image"], "train")
        rows = ["0 " + " ".join(f"{min(1, max(0, x / w)):.6f} {min(1, max(0, y / h)):.6f}" for x, y in b["poly"])
                for b in a["bays"] if b["approved"]]
        if rows:
            yield f"yolo/labels/{part}/{f.stem}.txt", "\n".join(rows) + "\n"
            yield f"yolo/images/{part}/{f.stem}.jpg", d / a["image"]


def export(dataset_id, target, extra=()):
    """Zip the dataset (images, metadata.csv, manifest.json, layout.json, annotations) into file `target`."""
    with _lock, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        d, m = folder(dataset_id), read(dataset_id)
        for f in sorted(d.rglob("*")):
            if f.is_file() and f.suffix != ".tmp":
                z.write(f, f"{dataset_id}/{f.relative_to(d).as_posix()}",
                        zipfile.ZIP_STORED if f.suffix in (".jpg", ".png") else zipfile.ZIP_DEFLATED)
        if "coco" in extra:
            z.writestr(f"{dataset_id}/coco.json", json.dumps(coco(m, d)))
        if "yolo" in extra:
            for name, data in yolo(m, d):
                z.write(data, f"{dataset_id}/{name}") if isinstance(data, Path) else z.writestr(f"{dataset_id}/{name}", data)


def unpack(data, target, limit=2_000_000_000, files=20000):
    """Extract only images and XML annotations from an uploaded zip, never outside `target`."""
    target = Path(target).resolve()
    total = 0
    with zipfile.ZipFile(io.BytesIO(data) if isinstance(data, bytes) else data) as z:
        members = [i for i in z.infolist() if not i.is_dir() and Path(i.filename).suffix.lower() in (*IMAGES, ".xml")]
        if len(members) > files:
            raise ValueError(f"The archive has more than {files} files.")
        for i in members:
            parts = [re.sub(r"[^\w.\- ]", "_", p).strip(". ") for p in re.split(r"[\\/]+", i.filename)]
            dest = target.joinpath(*[p for p in parts if p]).resolve()
            if not dest.is_relative_to(target) or dest == target:
                continue
            total += i.file_size
            if total > limit:
                raise ValueError("The archive is too large when unpacked.")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(i) as src, open(dest, "wb") as out:
                left = i.file_size  # trust the bytes read, not the header
                while chunk := src.read(min(1 << 20, left + 1)):
                    left -= len(chunk)
                    if left < 0:
                        raise ValueError("The archive is damaged.")
                    out.write(chunk)
    return len(members)
