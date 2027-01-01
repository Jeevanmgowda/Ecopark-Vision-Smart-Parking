"""Processing engine: capture -> detect (threshold / HOG-SVM / CNN / ensemble) -> guide -> emissions -> store.

Runs in a background thread and publishes the latest annotated JPEG + JSON state
for the Flask dashboard.
"""
import collections
import math
import os
import threading
import time
import traceback

import cv2
import numpy as np

from . import load_config, path
from .ai_model import OccupancyForecaster, SlotClassifiers, direction_hint
from .calibrate import calibrate
from .camera import BrowserSource, PiCameraSource, PKLotReplaySource, VideoSource, pklot_lots
from .detector import TemporalSmoother, ThresholdDetector, slot_patches
from .display import EntryDisplay, sign_message
from .emissions import EmissionsModel
from .layout import centroid, clean_slots, default_layout, load_layout, poly_iou, save_layout
from .motion import SCENE_CHANGED, Guard
from .simulator import ParkingSimulator
from .storage import Store

METHODS = ["threshold", "hog_svm", "cnn", "ensemble"]
METHOD_LABELS = {"threshold": "Pixel-intensity threshold", "hog_svm": "AI: HOG + SVM",
                 "cnn": "AI: CNN (ONNX)", "ensemble": "AI Ensemble"}
COLORS = {"available": (80, 220, 80), "occupied": (60, 60, 235), "uncertain": (0, 215, 255)}  # BGR


class Engine:
    def __init__(self, cfg=None, hardware_display=False, store=None, layout_store=None,
                 camera_id=None, camera_name=None):
        self.cfg = cfg or load_config()
        self.camera_id = camera_id
        self.camera_name = camera_name
        self.lock = threading.Lock()
        self.store = store or Store()
        self.layout_store = layout_store  # optional remote layout persistence (Supabase)
        self.display = EntryDisplay(use_hardware=hardware_display)
        self.thr = ThresholdDetector(self.cfg)
        self.clf = None
        self.forecaster = None
        self.emissions = EmissionsModel(self.cfg)
        self.debouncer = TemporalSmoother()
        self.sim = ParkingSimulator(self.cfg)
        self.src = None
        self.source = {"kind": "sim", "name": "Simulation", "key": "sim"}
        self.method = "ensemble"
        self.layout_mode = "config"  # sim: config | hough ; others: saved | hough | dataset | none
        self.slots = default_layout(self.cfg)
        self.entrance = (self.cfg["entrance"]["x"], self.cfg["entrance"]["y"])
        self.paused = False
        self.status = "initializing"
        self.status_msg = "Loading AI models ..."
        self.running = False
        self.worker = None
        self.jpeg = None
        self.raw = None
        self.frame_size = (self.cfg["frame"]["width"], self.cfg["frame"]["height"])
        self._map = None
        self._map_key = None
        self.reco_order = []
        self.events = collections.deque(maxlen=60)
        self.history = collections.deque(maxlen=1500)
        self.occ_hist = collections.deque(maxlen=400)  # (abs_hours, occ)
        self.frame_no = 0
        self.fps_meas = 0.0
        self.last_frame_ts = time.time()
        self._alert_cd = {}
        self.state = {}
        self.training = None
        self.guard = self.home = self.home_moved = None
        self.next_check = 0
        self._reset_metrics()

    # ================================================================ lifecycle
    def start(self):
        self.running = True
        self.worker = threading.Thread(target=self._run, daemon=True)
        self.worker.start()

    def stop(self):
        self.running = False
        if self.worker and self.worker is not threading.current_thread():
            self.worker.join(timeout=3)
        with self.lock:
            self._close_src()
            if self.cfg.get("local") and isinstance(self.store, Store):
                self.store.close()

    def _select_default_source(self):
        if self.source.get("kind") != "sim":
            return
        spec = None
        env_src = os.getenv("ECOPARK_DEFAULT_SOURCE", "").strip()
        if env_src:
            if env_src == "sim":
                return
            if env_src.startswith("dataset:"):
                spec = {"kind": "dataset", "lot": env_src.split(":", 1)[1]}
            elif env_src.startswith("video:"):
                spec = {"kind": "video", "path": env_src.split(":", 1)[1]}
            elif env_src.startswith(("rtsp://", "http://", "https://")):
                spec = {"kind": "url", "url": env_src}
        if spec is None:
            lots = pklot_lots()
            for pref in ("UFPR04", "PUCPR", "UFPR05"):
                if lots.get(pref):
                    spec = {"kind": "dataset", "lot": pref}
                    break
            if spec is None and lots:
                spec = {"kind": "dataset", "lot": next(iter(lots))}
        if spec is None:
            ud = uploads_dir()
            vids = sorted(f for f in os.listdir(ud) if f.lower().endswith((".mp4", ".avi", ".mov", ".mkv")))
            if vids:
                spec = {"kind": "video", "path": os.path.join(ud, vids[0])}
        if spec is not None:
            try:
                ok, msg = self.set_source(spec)
                if ok:
                    print(f"[engine] default source: {msg}")
            except Exception as e:
                print(f"[engine] default source fallback to sim: {e}")

    def _init_models(self):
        from .training import ensure_models
        try:
            if not self.cfg.get("model_directory"):
                ensure_models(log=lambda m: self._set_status("initializing", m))
        except Exception as e:
            traceback.print_exc()
            self._set_status("initializing", f"Model training failed: {e}")
        self.clf = SlotClassifiers(self.cfg.get("model_directory"))
        self.forecaster = OccupancyForecaster()
        if not self.forecaster.models:
            self._set_status("initializing", "Training occupancy forecaster on 21 simulated days ...")
            self.forecaster.train_on_simulation(self.cfg)
        self._select_default_source()
        self._set_status("running", "")

    def _set_status(self, s, msg):
        self.status, self.status_msg = s, msg
        print(f"[engine] {msg}" if msg else f"[engine] {s}")

    def _run(self):
        self._init_models()
        while self.running:
            t0 = time.time()
            fps = self.cfg["simulation"]["fps"] if self.source["kind"] == "sim" else getattr(self.src, "fps", 8)
            try:
                if not self.paused:
                    self._tick()
                elif self.raw is not None and self.jpeg is None:
                    self._tick()
            except Exception as e:
                traceback.print_exc()
                self.status_msg = f"Error: {e}"
                time.sleep(0.5)
            dt = time.time() - t0
            self.fps_meas = 0.9 * self.fps_meas + 0.1 / max(dt, 1.0 / fps)
            time.sleep(max(0.0, 1.0 / fps - dt))

    # ================================================================ controls
    def _reset_metrics(self):
        self.conf = {m: {"tp": 0, "fp": 0, "tn": 0, "fn": 0} for m in METHODS}
        self.sessions = collections.deque(maxlen=20000)
        self.park_start = {}
        self.entries = collections.Counter()
        self.peak = {}
        self.emissions.reset()
        self.history.clear()
        self.occ_hist.clear()
        self.events.clear()
        self.debouncer.state = None
        self.prev_shown = None
        self.frame_no = 0

    def _is_demo(self) -> bool:
        return self.source.get("kind") == "sim"

    def set_source(self, spec):
        kind = spec.get("kind", "sim")
        with self.lock:
            new_src, slots, mode, ent = None, None, None, None
            if kind == "sim":
                self._close_src()
                self.source = {"kind": "sim", "name": "Simulation", "key": "sim"}
                self.sim.reset()
                self.slots = default_layout(self.cfg) if self.layout_mode != "hough" else self._hough_sim()
                self.entrance = (self.cfg["entrance"]["x"], self.cfg["entrance"]["y"])
                self.frame_size = (self.cfg["frame"]["width"], self.cfg["frame"]["height"])
                self._reset_metrics()
                self.store.event("sim", "", "source", "", "Simulation", is_demo=True)
                return True, "Simulation started"
            if kind in ("video", "webcam", "url"):
                src = spec.get("path") if kind == "video" else (str(spec.get("index", 0)) if kind == "webcam" else spec.get("url"))
                new_src = VideoSource(src)
            elif kind == "dataset":
                new_src = PKLotReplaySource(spec.get("lot", "UFPR04"))
            elif kind == "browser":
                new_src = BrowserSource(self.pictures)
            elif kind == "picamera":
                new_src = PiCameraSource()
            else:
                return False, f"unknown source {kind}"
            frame, _, _ = new_src.read()
            if frame is None:
                return False, "source returned no frames"
            self.last_frame_ts = time.time()
            self._close_src()
            self.src = new_src
            self.source = {"kind": new_src.kind, "name": new_src.name, "key": new_src.key}
            self.frame_size = (frame.shape[1], frame.shape[0])
            ent = (0, frame.shape[0] // 2)
            saved, saved_ent = load_layout(new_src.key, self.frame_size)
            if not saved and self.layout_store is not None:
                saved, saved_ent = self.layout_store.get(new_src.key)
            if saved:
                slots, mode, ent = saved, "saved", tuple(saved_ent) if saved_ent else ent
            elif kind == "dataset":
                slots, mode = new_src.slots, "dataset"
            else:
                slots, _ = calibrate(frame)
                # Shown for review at once, but no driver is sent to a bay nobody has approved.
                slots = [{**s, "approved": False} for s in slots]
                mode = "hough" if slots else "none"
            self.slots, self.layout_mode, self.entrance = slots, mode, ent
            self.raw = frame
            self._reset_metrics()
            self.watch_view()
            self.store.event(self.source["key"], "", "source", "", self.source["name"], is_demo=self._is_demo())
            msg = f"{self.source['name']}: {len(slots)} slots ({mode})"
            if mode == "none":
                msg += " - open the Slot Editor to draw bays"
            return True, msg

    def _close_src(self):
        if self.src is not None:
            try:
                self.src.close()
            except Exception:
                pass
        self.src = None

    def watch_view(self):
        """Start watching for camera movement against the frame on screen. Photo sets are exempt: their
        cameras were moved between days and every photo carries its own annotation."""
        photos = self.src is None or self.src.kind == "dataset" or getattr(self.src, "metadata", {}).get("kind") == "pklot"
        self.guard = None
        if not photos and self.raw is not None:
            self.guard = Guard(self.raw, [s["poly"] for s in self.slots])
            self.home = self.slots
        self.next_check = 0

    def _check_view(self, frame):
        """Follow small camera shifts; report whether the bays still fit the picture."""
        if self.guard is None:
            return True
        if self.slots is not self.home and self.slots is not self.home_moved:
            self.watch_view()  # the layout was replaced
        self.next_check -= 1
        if self.next_check <= 0:
            every = self.cfg["detector"].get("camera_check_seconds", 2) * getattr(self.src, "fps", 8)
            # Look again sooner while a change is being confirmed.
            changed = self.guard.check(frame)
            self.next_check = max(1, int(every if not self.guard.count else every / 4))
            if changed and self.guard.state != SCENE_CHANGED:
                moved = [{**s, "poly": cv2.transform(np.float32([s["poly"]]), self.guard.M)[0].tolist()} for s in self.home]
                self.slots = self.home_moved = moved
        return self.guard.state != SCENE_CHANGED

    def _hough_sim(self):
        slots, _ = calibrate(self.sim.render(empty=True))
        return slots or default_layout(self.cfg)

    def control(self, c):
        msg = "ok"
        with self.lock:
            if "method" in c and c["method"] in METHODS:
                self.method = c["method"]
                self.debouncer.state = None
            if "sensitivity" in c:
                self.thr.sensitivity = float(c["sensitivity"])
            if "arrival_multiplier" in c:
                self.sim.arrival_multiplier = float(c["arrival_multiplier"])
            if "seconds_per_frame" in c:
                self.sim.seconds_per_frame = float(c["seconds_per_frame"])
            if "hour_override" in c:
                v = c["hour_override"]
                self.sim.hour_override = None if v in (None, "", "auto") else float(v)
            if isinstance(c.get("tariff"), dict):
                for k, v in c["tariff"].items():
                    if k in self.cfg["tariff"] and k != "currency_symbol":
                        self.cfg["tariff"][k] = float(v)
            if "paused" in c:
                self.paused = bool(c["paused"])
            if c.get("reset"):
                if self.source["kind"] == "sim":
                    self.sim.reset()
                self._reset_metrics()
                msg = "reset"
            if c.get("recalibrate"):
                frame = self.sim.render(empty=True) if self.source["kind"] == "sim" else self.raw
                if frame is not None:
                    slots, info = calibrate(frame)
                    if slots:
                        if self.source["kind"] != "sim":
                            slots = [{**s, "approved": False} for s in slots]
                        self.slots, self.layout_mode = slots, "hough"
                        self._reset_metrics()
                        self.watch_view()
                        msg = f"Hough calibration: {info['slots']} bays from {info['lines']} line segments"
                    else:
                        msg = f"Hough calibration found no bays ({info})"
            if c.get("layout_mode") == "config" and self.source["kind"] == "sim":
                self.slots, self.layout_mode = default_layout(self.cfg), "config"
                self._reset_metrics()
        return msg

    def save_layout(self, slots, entrance=None):
        with self.lock:
            clean = clean_slots(slots)
            self.slots = clean
            if entrance:
                self.entrance = (float(entrance[0]), float(entrance[1]))
            self.layout_mode = "saved"
            save_layout(self.source["key"], clean, list(self.entrance), self.frame_size)
            if self.layout_store is not None:
                self.layout_store.put(self.source["key"], clean, list(self.entrance))
            self._reset_metrics()
            self.watch_view()
        return len(clean)

    def hough_preview(self):
        frame = self.sim.render(empty=True) if self.source["kind"] == "sim" else self.raw
        if frame is None:
            return [], {}
        return calibrate(frame)

    def snapshot_jpeg(self):
        frame = self.raw if self.raw is not None else self.sim.render()
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
        return buf.tobytes() if ok else b""

    # ================================================================ processing
    def _choose_slot(self, free_truth):
        """Simulator callback: where does the display send the next arriving driver?"""
        while self.reco_order:
            li = self.reco_order.pop(0)
            ri = self._map[li] if self._map else li
            if ri is not None and ri >= 0:
                self._last_choice_layout = li
                return ri
        return None

    def _offsets(self):
        """Logit corrections for bays that sit on a calibrated camera's bays, else 0.
        Also remembers that camera, so its own network can replace the generic ensemble."""
        key = (id(self.slots), len(self.slots), id(self.clf))
        if key != getattr(self, "_offsets_key", None):
            out = np.zeros(len(self.slots))
            self._camera = None
            cam, hits = self.clf.match([s["poly"] for s in self.slots]) if self.clf else (None, {})
            if cam:
                self._camera = cam, sorted(hits)
                for i, j in hits.items():
                    out[i] = cam["offsets"][j]
            self._offsets_cache, self._offsets_key = out, key
        return self._offsets_cache

    def _mapping(self, ref_polys):
        key = (id(self.slots), len(self.slots), None if ref_polys is None else len(ref_polys))
        if ref_polys is None:
            self._map, self._map_key = None, key
            return None
        if key != self._map_key:
            m = []
            for s in self.slots:
                best, bi = 0.0, -1
                for j, rp in enumerate(ref_polys):
                    iou = poly_iou(s["poly"], rp)
                    if iou > best:
                        best, bi = iou, j
                m.append(bi if best >= 0.3 else -1)
            self._map, self._map_key = m, key
        return self._map

    def classify(self, frame, slots):
        """Occupied probability of every bay, per method."""
        probs = {}
        n = len(slots)
        if n:
            patches = slot_patches(frame, slots, margin=self.cfg["detector"]["roi_margin"])
            w = self.cfg["ensemble_weights"]
            shift = self._offsets()
            cam, own = self._camera or (None, [])
            if not cam or cam.get("net") is None:
                own = []
            # The web app shows one method, so skip whatever cannot change its answer. The
            # comparison dashboard still runs every method on every bay.
            lean = (self.cfg.get("local") and self.method == "ensemble" and self.clf is not None
                    and sum(w[k] for k in self.clf.available) > 0)
            rest = np.setdiff1d(np.arange(n), own) if lean else np.arange(n)
            general = {}
            if not lean or w["threshold"]:
                probs["threshold"], _ = self.thr.predict_proba(patches)
                general["threshold"] = probs["threshold"][rest]
            if self.clf is not None and len(rest):
                some = [patches[i] for i in rest]
                for name, predict in (("hog_svm", self.clf.predict_svm), ("cnn", self.clf.predict_cnn)):
                    p = predict(some)
                    if p is not None:
                        general[name] = p
                        if len(rest) == n:
                            probs[name] = p
            den = sum(w[k] for k in general)
            if den or lean:
                z = np.zeros(n)
                if len(rest):
                    q = np.clip(sum(w[k] * general[k] for k in general) / den, 1e-4, 1 - 1e-4)
                    z[rest] = np.log(q / (1 - q)) + shift[rest]
                if own:
                    # This camera has its own network: use it on its bays, at its own cutoff.
                    q = np.clip(self.clf.predict_cnn([patches[i] for i in own], cam["net"]), 1e-4, 1 - 1e-4)
                    c, k = cam["cnn_cutoff"], self.cfg.get("ensemble_threshold", 0.5)
                    z[own] = np.log(q / (1 - q)) - math.log(c / (1 - c)) + math.log(k / (1 - k))
                probs["ensemble"] = 1 / (1 + np.exp(-z))
        return probs

    def _tick(self):
        with self.lock:
            sim_events = []
            meta = {}
            if self.source["kind"] == "sim":
                ref_polys = self.sim.polys
                self._mapping(ref_polys)
                sim_events = self.sim.step(choose_slot=self._choose_slot)
                frame = self.sim.render()
                ref_truth = self.sim.truth()
                clock = self.sim.clock_str()
                hour = self.sim.hour_override if self.sim.hour_override is not None else self.sim.hour
                abs_h = self.sim.t / 3600.0
                day_key = f"Day {self.sim.day + 1}"
            else:
                frame, ref_truth, meta = self.src.read()
                if frame is None:
                    if time.time() - self.last_frame_ts > 60:
                        self._emit_alert("camera_offline", "critical", f"Camera {self.camera_name or 'primary'} offline > 60s")
                    return
                self.last_frame_ts = time.time()
                ref_polys = getattr(self.src, "ref_polys", None)
                self._mapping(ref_polys)
                lt = time.localtime()
                clock = time.strftime("%Y-%m-%d %H:%M:%S", lt)
                if meta.get("file"):
                    clock = meta["file"].replace("_", " ", 1).replace("_", ":")
                hour = lt.tm_hour + lt.tm_min / 60.0
                abs_h = time.time() / 3600.0
                day_key = time.strftime("%Y-%m-%d", lt)
            self.raw = frame
            self.frame_no += 1
            view_ok = self._check_view(frame)
            slots = self.slots
            n = len(slots)

            # ---------------- detection (all methods, so they can be compared live)
            probs = self.classify(frame, slots)
            method = self.method if self.method in probs else "threshold"
            p_active = probs.get(method, np.zeros(0))
            cutoff = self.cfg.get("ensemble_threshold", 0.5)
            decision = cutoff if method == "ensemble" else 0.5
            raw_pred = [int(v > decision) for v in p_active]
            src = self.src
            self.debouncer.confirm = 1 if src is None else max(1, round(self.cfg["detector"].get("confirm_seconds", 0) * getattr(src, "rate", src.fps)))
            if not view_ok and self.prev_shown is not None and len(self.prev_shown) == n:
                shown = list(self.prev_shown)  # the bays no longer fit the picture: hold the last trusted reading
            else:
                shown = self.debouncer.update(np.clip(p_active - decision + 0.5, 0, 1)) if n else []
            if src is not None and (src.kind == "dataset" or getattr(src, "metadata", {}).get("kind") == "pklot"):
                # Each new frame is a different photo taken minutes later: smoothing across photos only
                # kept departed cars on screen (and hid arrivals) for a photo or two.
                shown = raw_pred
            band = self.cfg["detector"].get("uncertain_band", 0)
            unsure = [not view_ok or abs(float(p) - decision) < band for p in p_active]
            status = ["uncertain" if u else "occupied" if o else "available" for u, o in zip(unsure, shown)]

            # ---------------- ground truth & live accuracy
            truth = None
            if ref_truth is not None and self._map is not None:
                truth = [ref_truth[j] if j >= 0 else None for j in self._map]
                for m, pv in probs.items():
                    c = self.conf[m]
                    for pr, t in zip(pv, truth):
                        if t is None:
                            continue
                        pr = int(pr > (cutoff if m == "ensemble" else 0.5))
                        c["tp" if pr and t else "fp" if pr else "fn" if t else "tn"] += 1

            # The sign and dashboards only promise bays a person has approved.
            free = sum(st == "available" and b.get("approved", True) for st, b in zip(status, slots))
            occ = (sum(shown) / n) if n else 0.0

            # ---------------- guidance
            # guide only to bays that are free in the debounced AND the instantaneous prediction
            order = sorted([i for i in range(n) if status[i] == "available" and not raw_pred[i]
                            and slots[i].get("approved", True)
                            and slots[i].get("type", "standard") == "standard"],
                           key=lambda i: math.dist(centroid(slots[i]["poly"]), self.entrance))
            self.reco_order = list(order)
            rec = order[0] if order else None
            rec_info = None
            if rec is not None:
                rec_info = {"index": rec, "id": slots[rec]["id"],
                            "direction": direction_hint(slots[rec]["poly"], self.entrance, frame.shape[0]),
                            "distance_m": round(math.dist(centroid(slots[rec]["poly"]), self.entrance)
                                                * self.cfg["emissions"]["metres_per_pixel"], 1)}
            sign = sign_message(free, n, rec_info and rec_info["id"], rec_info and rec_info["direction"])
            self.display.show(sign)

            # ---------------- emissions accounting
            src_key = self.source["key"]
            if self.source["kind"] == "sim":
                for ev in sim_events:
                    if ev["type"] == "arrive":
                        dpx = math.dist(centroid(self.sim.polys[ev["slot"]]), self.entrance)
                        u, g = self.emissions.record_arrival(ev["occ_before"], dpx, ev["guidance_correct"])
                        self._log_arrival(src_key, clock, self.sim.slots[ev["slot"]]["id"], u, g,
                                          "" if ev["guidance_correct"] else "detector error -> re-search")
                    elif ev["type"] == "turned_away":
                        u, g = self.emissions.record_turned_away()
                        self._log_arrival(src_key, clock, "", u, g, "lot full - sign prevented entry")
                    elif ev["type"] == "depart":
                        self._event(clock, "depart", self.sim.slots[ev["slot"]]["id"], "")
            elif self.prev_shown is not None and len(self.prev_shown) == n:
                occ_before = sum(self.prev_shown) / n if n else 0
                for i in range(n):
                    if shown[i] and not self.prev_shown[i]:
                        dpx = math.dist(centroid(slots[i]["poly"]), self.entrance)
                        u, g = self.emissions.record_arrival(occ_before, dpx, True)
                        self._log_arrival(src_key, clock, slots[i]["id"], u, g, "")
                    elif self.prev_shown[i] and not shown[i]:
                        self._event(clock, "depart", slots[i]["id"], "")
            # ---------------- parking sessions & revenue (from detected occupancy, any source)
            if self.prev_shown is None or len(self.prev_shown) != n:
                self.park_start = {i: abs_h for i in range(n) if shown[i]}
            else:
                for i in range(n):
                    if shown[i] and not self.prev_shown[i]:
                        self.park_start[i] = abs_h
                        self.entries[day_key] += 1
                    elif self.prev_shown[i] and not shown[i] and i in self.park_start:
                        self._close_session(slots[i]["id"], self.park_start.pop(i), abs_h, day_key)
            self.peak[day_key] = max(self.peak.get(day_key, 0.0), occ)
            self.prev_shown = list(shown)
            em = self.emissions.summary()
            biz = self._business(day_key, abs_h, n)

            # ---------------- forecasting
            self.occ_hist.append((abs_h, occ))
            prev = next((o for (h, o) in self.occ_hist if abs_h - h <= 0.5), occ)
            fc = self.forecaster.predict(hour, occ, prev) if self.forecaster else {}

            # ---------------- accuracy summary
            acc = {}
            for m, c in self.conf.items():
                tot = sum(c.values())
                if tot:
                    acc[m] = {**c, "n": tot, "accuracy": (c["tp"] + c["tn"]) / tot,
                              "precision": c["tp"] / max(1, c["tp"] + c["fp"]),
                              "recall": c["tp"] / max(1, c["tp"] + c["fn"])}
            active_acc = acc.get(method, {}).get("accuracy")

            # ---------------- history (every ~5 simulated minutes / every 2 s for video)
            every = max(1, int(300 / self.sim.seconds_per_frame)) if self.source["kind"] == "sim" else max(1, int(2 * getattr(self.src, "fps", 4)))
            if self.frame_no % every == 0 or self.frame_no == 1:
                hrec = {"x": abs_h, "label": clock, "occ": occ, "free": free,
                        "co2_saved": em["co2_kg_saved"], "co2_unguided": em["co2_kg_unguided"],
                        "co2_guided": em["co2_kg_guided"], "acc": active_acc,
                        "f30": fc.get(30), "f30_x": abs_h + 0.5, "revenue": biz["revenue_today"],
                        "entries": biz["entries_today"]}
                self.history.append(hrec)
                self.store.snapshot(src_key, clock, method, free, n, occ, active_acc,
                                    em["co2_kg_saved"], em["fuel_l_saved"], fc.get(30),
                                    is_demo=self._is_demo(),
                                    x_hours=abs_h, co2_unguided_kg=em["co2_kg_unguided"],
                                    co2_guided_kg=em["co2_kg_guided"], revenue=biz["revenue_today"],
                                    entries=biz["entries_today"])

            # ---------------- annotate
            vis = self._annotate(frame, slots, status, p_active, truth, rec, clock, free, n, method, meta)
            ok, buf = cv2.imencode(".jpg", vis, [cv2.IMWRITE_JPEG_QUALITY, 80])
            if ok:
                self.jpeg = buf.tobytes()

            self.state = {
                "status": self.status, "status_msg": self.status_msg,
                "observed": self.last_frame_ts, "eligible": [slots[i]["id"] for i in order],
                "source": dict(self.source), "clock": clock, "paused": self.paused,
                "method": method, "method_labels": METHOD_LABELS,
                "methods_available": [m for m in METHODS if m in probs] or ["threshold"],
                "sensitivity": self.thr.sensitivity, "threshold": self.thr.threshold,
                "layout_mode": self.layout_mode, "needs_layout": n == 0,
                "frame_size": list(self.frame_size), "entrance": list(self.entrance),
                "slots": [{"id": s["id"], "type": s.get("type", "standard"), "occupied": int(shown[i]), "status": status[i],
                           "approved": bool(slots[i].get("approved", True)), "prob": round(float(p_active[i]), 3),
                           "truth": None if truth is None else truth[i],
                           "probs": {m: round(float(probs[m][i]), 3) for m in probs}}
                          for i, s in enumerate(slots)],
                "free": free, "total": n, "occupancy": occ,
                "recommended": rec_info, "sign": sign, "forecast": fc,
                "accuracy": acc, "emissions": em, "business": biz,
                "alerts": self._alerts(free, n, occ, fc, acc.get(method), truth is not None, view_ok, full=all(st == "occupied" for st in status)),
                "view": "changed" if not view_ok else "steady",
                "needs_review": sum(not s.get("approved", True) for s in slots),
                "lot": {"name": self.cfg.get("name"), **self.cfg.get("site", {})},
                "sim": {"arrivals": self.sim.arrivals, "turned_away": self.sim.turned_away,
                        "arrival_rate_per_hour": round(self.sim.arrival_rate_per_hour(), 2),
                        "arrival_multiplier": self.sim.arrival_multiplier,
                        "seconds_per_frame": self.sim.seconds_per_frame,
                        "hour_override": self.sim.hour_override,
                        "hour": round(self.sim.hour, 2)} if self.source["kind"] == "sim" else None,
                "events": list(self.events)[-25:],
                "fps": round(self.fps_meas, 1), "frame_no": self.frame_no,
                "meta": meta, "training": self.training,
                "flicker_rate": self.debouncer.flicker_rate,
                "camera_id": self.camera_id, "camera_name": self.camera_name,
            }

    # ================================================================ business
    def fee(self, stay_h):
        t = self.cfg["tariff"]
        if stay_h * 60 <= t["grace_minutes"]:
            return 0.0
        hours = max(1, math.ceil(stay_h - 1e-9))
        return float(min(t["daily_max"], t["first_hour"] + (hours - 1) * t["per_additional_hour"]))

    def _close_session(self, slot_id, start_h, end_h, day_key):
        stay = max(0.0, end_h - start_h)
        rec = {"day": day_key, "slot": slot_id, "stay_min": stay * 60, "fee": self.fee(stay)}
        self.sessions.append(rec)
        if hasattr(self.store, "session"):
            self.store.session(self.source["key"], day_key, slot_id, rec["stay_min"], rec["fee"], is_demo=self._is_demo())

    def _business(self, day_key, abs_h, n):
        today = [s for s in self.sessions if s["day"] == day_key]
        rev = sum(s["fee"] for s in today)
        accrued = sum(self.fee(abs_h - st) for st in self.park_start.values())
        return {
            "day": day_key,
            "revenue_today": rev,
            "revenue_accrued": accrued,
            "sessions_today": len(today),
            "entries_today": self.entries.get(day_key, 0),
            "avg_stay_min": (sum(s["stay_min"] for s in today) / len(today)) if today else 0.0,
            "peak_occupancy": self.peak.get(day_key, 0.0),
            "turnover": (len(today) / n) if n else 0.0,
            "parked_now": len(self.park_start),
            "tariff": self.cfg["tariff"],
            "recent": [dict(s) for s in list(self.sessions)[-12:]][::-1],
        }

    def _emit_alert(self, kind, level, message, cooldown=300.0):
        now = time.time()
        if now - self._alert_cd.get(kind, 0.0) < cooldown:
            return
        self._alert_cd[kind] = now
        if hasattr(self.store, "alert"):
            self.store.alert(self.camera_id, kind, level, message)

    def _alerts(self, free, n, occ, fc, acc, has_truth, view_ok=True, full=True):
        out = []
        if not view_ok:
            out.append({"level": "critical", "text": "Camera view changed - occupancy paused, recalibrate the bays"})
            self._emit_alert("camera_moved", "critical", "Camera view changed - recalibrate the bays")
            return out
        if n == 0:
            out.append({"level": "warning", "text": "No bays configured for this camera"})
            return out
        if full:
            out.append({"level": "critical", "text": "Lot full - entry sign showing FULL"})
            self._emit_alert("lot_full", "critical", "Lot full - entry sign showing FULL")
        elif occ >= 0.85:
            out.append({"level": "warning", "text": f"Near capacity - {free} bays left"})
        if fc.get(30, 0) >= 0.95 and free > 0:
            out.append({"level": "warning", "text": "Forecast: lot full within 30 min"})
        if has_truth and acc and acc["n"] > 500 and acc["accuracy"] < 0.9:
            msg = f"Detection accuracy low ({acc['accuracy'] * 100:.0f}%)"
            out.append({"level": "serious", "text": msg})
            self._emit_alert("low_accuracy", "warning", msg)
        if self.frame_no > 50 and self.fps_meas < 1.5:
            out.append({"level": "serious", "text": "Camera processing rate low"})
        return out

    def _event(self, clock, kind, slot, detail):
        self.events.append({"clock": clock, "kind": kind, "slot": slot, "detail": detail})
        self.store.event(self.source["key"], clock, kind, slot, detail, is_demo=self._is_demo())

    def _log_arrival(self, src_key, clock, slot, u, g, note):
        fuel = self.emissions.litres(max(0, u - g))
        co2 = self.emissions.co2_kg(fuel)
        kind = "arrive" if slot else "turned_away"
        self._event(clock, kind, slot, f"saved {u - g:.0f}s / {co2 * 1000:.0f} g CO2 " + note)
        self.store.saving(src_key, clock, slot, u, g, fuel, co2, is_demo=self._is_demo())

    def _annotate(self, frame, slots, status, probs, truth, rec, clock, free, n, method, meta):
        vis = frame.copy()
        overlay = vis.copy()
        for i, s in enumerate(slots):
            pts = np.round(np.asarray(s["poly"], np.float32)).astype(np.int32)
            col = COLORS[status[i]]
            cv2.fillPoly(overlay, [pts], col)
        cv2.addWeighted(overlay, 0.28, vis, 0.72, 0, vis)
        scale = max(0.35, min(0.6, vis.shape[1] / 1900))
        for i, s in enumerate(slots):
            pts = np.round(np.asarray(s["poly"], np.float32)).astype(np.int32)
            col = COLORS[status[i]]
            thick = 2
            if i == rec and not self.cfg.get("local"):
                col, thick = (0, 220, 255), 4
            cv2.polylines(vis, [pts], True, col, thick, cv2.LINE_AA)
            cx, cy = map(int, centroid(s["poly"]))
            label = f"{s['id']} {int(probs[i] * 100)}%"
            cv2.putText(vis, label, (cx - 28, cy), cv2.FONT_HERSHEY_SIMPLEX, scale, (0, 0, 0), 3, cv2.LINE_AA)
            cv2.putText(vis, label, (cx - 28, cy), cv2.FONT_HERSHEY_SIMPLEX, scale, (255, 255, 255), 1, cv2.LINE_AA)
            if truth is not None and truth[i] is not None and status[i] != "uncertain" and truth[i] != (status[i] == "occupied"):
                cv2.drawMarker(vis, (cx, cy + 16), (0, 0, 255), cv2.MARKER_TILTED_CROSS, 14, 2)
        if rec is not None and not self.cfg.get("local"):
            ex, ey = map(int, self.entrance)
            cx, cy = map(int, centroid(slots[rec]["poly"]))
            cv2.arrowedLine(vis, (ex + 10, ey), (cx, cy), (0, 220, 255), 3, cv2.LINE_AA, tipLength=0.04)
        label = "EMPTY" if self.cfg.get("local") else "FREE"
        bar = f"{clock}  |  {label} {free}/{n}  |  {METHOD_LABELS.get(method, method)}"
        if meta.get("weather"):
            bar += f"  |  {meta['weather']}"
        cv2.rectangle(vis, (0, 0), (vis.shape[1], 26), (20, 20, 20), -1)
        cv2.putText(vis, bar, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
        return vis

    # ================================================================ background training
    def retrain_sim(self):
        if self.training and self.training.get("running"):
            return False
        self.training = {"running": True, "log": []}

        def job():
            from .training import run_training
            try:
                run_training(include_sim=True, sim_frames=300, epochs=5,
                             log=lambda m: (self.training["log"].append(m), print(m)))
                self.clf.reload() if self.clf else None
                self.training["log"].append("Models reloaded.")
            except Exception as e:
                self.training["log"].append(f"Training failed: {e}")
            self.training["running"] = False
        threading.Thread(target=job, daemon=True).start()
        return True

    def history_list(self):
        with self.lock:
            return list(self.history)


def uploads_dir():
    d = path("uploads")
    os.makedirs(d, exist_ok=True)
    return d
