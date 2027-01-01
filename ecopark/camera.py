"""Frame sources: video file / webcam / RTSP / Raspberry Pi camera / PKLot dataset replay.

(The simulator is driven directly by the engine because it needs the guidance callback.)
Every source returns (frame_bgr, truth_or_None, meta). `truth` is aligned with
`ref_polys` (the source's own ground-truth polygons), so accuracy can be measured
for any user-chosen layout via IoU matching.
"""
import glob
import hashlib
import json
import os
import time
import xml.etree.ElementTree as ET

import cv2
import numpy as np

from . import data_root


class VideoSource:
    kind = "video"

    def __init__(self, src, name=None, target_fps=8):
        self.src = src
        self.cap = cv2.VideoCapture(int(src) if str(src).isdigit() else src)
        if not self.cap.isOpened():
            raise RuntimeError(f"Cannot open video source: {src}")
        self.name = name or (os.path.basename(str(src)) if not str(src).isdigit() else f"Webcam {src}")
        self.key = os.path.splitext(os.path.basename(str(src)))[0] if not str(src).isdigit() else f"webcam{src}"
        if "://" in str(src):
            # Many cameras end in /stream: the whole address identifies one, or they would share a layout.
            self.key = f"{self.key or 'stream'}-{hashlib.sha256(str(src).encode()).hexdigest()[:10]}"
        self.live = str(src).isdigit() or str(src).startswith(("rtsp://", "http://", "https://"))
        fps = self.cap.get(cv2.CAP_PROP_FPS) or 0
        self.fps = target_fps
        self.skip = max(1, int(round(fps / target_fps))) if (fps and not self.live) else 1
        self.frame_idx = 0
        self.ref_polys, self.truth_frames = None, None
        self.metadata = {}
        side = os.path.splitext(str(src))[0] + ".truth.json"
        if os.path.exists(side):
            with open(side, "r", encoding="utf-8") as f:
                d = json.load(f)
            self.ref_polys = d["polys"]
            self.truth_frames = d["truth"]
            self.metadata = d.get("meta", {})

    def read(self):
        frame = None
        for _ in range(self.skip):
            ok, f = self.cap.read()
            if not ok:
                if self.live:
                    return None, None, {}
                self.cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                self.frame_idx = 0
                ok, f = self.cap.read()
                if not ok:
                    return None, None, {}
            frame = f
            self.frame_idx += 1
        truth = None
        if self.truth_frames is not None:
            i = min(self.frame_idx - 1, len(self.truth_frames) - 1)
            truth = self.truth_frames[i]
        info = {"frame": self.frame_idx}
        photos = self.metadata.get("source_photos", [])
        idx = (self.frame_idx - 1) // max(1, self.metadata.get("frames_per_photo", 1))
        if idx < len(photos):
            info.update(file=photos[idx], lot=self.metadata.get("lot"))
        return frame, truth, info

    def close(self):
        self.cap.release()


class BrowserSource:
    """Pictures sent by a signed-in browser. `newest(after)` returns (stamp, jpeg, ...) or None."""
    kind = "browser"
    fps = 8  # how often to look for a new picture
    rate = 3  # pictures a second the browser sends at best; slower links confirm a change later
    MAX_AGE = 5  # seconds; an older picture says nothing about the bays now

    def __init__(self, newest):
        self.newest, self.seen, self.opened = newest, 0.0, False
        self.name, self.key = "This device\u2019s camera", "browser"

    def read(self):
        found = self.newest(self.seen)
        if not found or time.time() - found[0] > self.MAX_AGE:
            return None, None, {}
        # The first read only opens the source, so the same picture is analysed next.
        if self.opened:
            self.seen = found[0]
        self.opened = True
        return cv2.imdecode(np.frombuffer(found[1], np.uint8), cv2.IMREAD_COLOR), None, {}

    def close(self):
        pass


class PiCameraSource:  # pragma: no cover - only on a Raspberry Pi
    kind = "picamera"

    def __init__(self, size=(960, 540)):
        from picamera2 import Picamera2
        self.cam = Picamera2()
        self.cam.configure(self.cam.create_preview_configuration(main={"size": size, "format": "RGB888"}))
        self.cam.start()
        self.name, self.key, self.fps = "Raspberry Pi Camera", "picamera", 4
        self.ref_polys = None

    def read(self):
        return self.cam.capture_array(), None, {}

    def close(self):
        self.cam.stop()


# ---------------------------------------------------------------- PKLot replay
def parse_pklot_xml(fp):
    root = ET.parse(fp).getroot()
    polys, truth, ids = [], [], []
    for sp in root.iter("space"):
        pts = [(float(p.get("x")), float(p.get("y"))) for p in sp.iter("point")]
        if len(pts) < 4:
            rr = sp.find("rotatedRect")
            if rr is None:
                continue
            c, s, a = rr.find("center"), rr.find("size"), rr.find("angle")
            box = cv2.boxPoints(((float(c.get("x")), float(c.get("y"))),
                                 (float(s.get("w")), float(s.get("h"))), float(a.get("d"))))
            pts = [tuple(map(float, p)) for p in box]
        occ = sp.get("occupied")
        polys.append([list(p) for p in pts[:4]])
        truth.append(int(occ) if occ in ("0", "1") else None)
        ids.append(sp.get("id"))
    return polys, truth, ids


def pklot_lots(root=None):
    """List replayable PKLot parking lots found under data/."""
    root = root or data_root()
    out = {}
    for xml in glob.glob(os.path.join(root, "**", "*.xml"), recursive=True):
        parts = os.path.normpath(xml).split(os.sep)
        lot = next((p for p in parts if p.upper() in ("PUCPR", "UFPR04", "UFPR05")), None)
        if lot and os.path.exists(xml[:-4] + ".jpg"):
            out.setdefault(lot.upper(), []).append(xml)
    return {k: sorted(v, key=os.path.basename) for k, v in out.items()}


class PKLotReplaySource:
    kind = "dataset"

    def __init__(self, lot, files=None, fps=2):
        files = files or pklot_lots().get(lot, [])
        if not files:
            raise RuntimeError(f"No PKLot images for {lot} under data/ - run datasets/download.py")
        self.files = files
        self.i = 0
        self.name = f"PKLot {lot} replay ({len(files)} images)"
        self.key = f"pklot_{lot.lower()}"
        self.fps = fps
        polys, _, ids = parse_pklot_xml(files[0])
        self.ref_polys = polys
        self.slots = [{"id": f"P{sid}", "poly": p} for sid, p in zip(ids, polys)]

    def read(self):
        for _ in range(len(self.files)):
            xml = self.files[self.i % len(self.files)]
            self.i += 1
            img = cv2.imread(xml[:-4] + ".jpg")
            if img is None:
                continue
            polys, truth, _ = parse_pklot_xml(xml)
            if len(polys) != len(self.ref_polys):
                truth = None  # annotation mismatch on this image
            parts = os.path.normpath(xml).split(os.sep)
            weather = next((p for p in parts if p.lower() in ("sunny", "cloudy", "rainy")), "")
            return img, truth, {"file": os.path.basename(xml)[:-4], "weather": weather}
        return None, None, {}

    def close(self):
        pass
