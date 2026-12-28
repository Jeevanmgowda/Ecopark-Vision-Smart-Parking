"""Bay calibration, cutouts and dataset routes, mounted by both dashboards (/local/bays, /api/bays)."""

import base64
import json
import os
import queue
import shutil
import tempfile
from pathlib import Path

import cv2
import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from ecopark import dataset
from ecopark.calibrate import calibrate_frames, settings
from ecopark.crops import cutout
from ecopark.jobs import Jobs
from ecopark.layout import layout_version, map_truth, valid_quad
from ecopark.markings import find_markings
from ecopark.video import gather, probe


class Bay(BaseModel):
    """One bay as stored and exchanged. Unknown fields sent by newer clients are ignored."""

    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,24}$")
    poly: list[tuple[float, float]] = Field(min_length=4, max_length=4)
    type: str = Field("standard", max_length=24)
    confidence: float | None = Field(None, ge=0, le=1)
    inferred: list[str] = Field([], max_length=4)
    review: bool = False
    approved: bool = True


def check_layout(bays, size):
    """Shared by every route that stores or uses polygons sent by a browser."""
    w, h = size
    if not 0 < len(bays) <= 300 or len({b.id for b in bays}) != len(bays):
        raise HTTPException(400, "Provide unique space IDs.")
    for b in bays:
        if not all(0 <= x <= w and 0 <= y <= h for x, y in b.poly):
            raise HTTPException(400, "Points outside image.")
        if not valid_quad(b.poly, size):
            raise HTTPException(400, f"Bay {b.id} must be four corners in order around one convex area.")


class Drafts(BaseModel):
    bays: list[Bay] | None = Field(None, max_length=300)
    size: int = Field(160, ge=32, le=640)


class Calibration(BaseModel):
    frames: int = Field(0, ge=0, le=40)


class DatasetRequest(BaseModel):
    every: float = Field(2, ge=0.1, le=3600)
    size: int = 64
    collection: str = Field("", pattern=r"^([a-f0-9]{12})?$")


class Labels(BaseModel):
    samples: list[str] = Field(min_length=1, max_length=5000)
    label: str


class Host:
    """What a dashboard provides. `view(camera)` returns frame, slots, state, spec, key and photo."""

    hosted = False  # serverless instances have no durable disk or background work

    def view(self, camera):
        raise NotImplementedError

    def classifier(self):
        """(function(frame, slots) -> occupied probabilities, cutoff)."""
        raise NotImplementedError


def data_url(img, ext=".jpg"):
    ok, buf = cv2.imencode(ext, img, [cv2.IMWRITE_JPEG_QUALITY, 82] if ext == ".jpg" else [])
    kind = "jpeg" if ext == ".jpg" else "png"
    return f"data:image/{kind};base64,{base64.b64encode(buf).decode()}"


def plain(call, *args, **kw):
    """Library errors that a person can act on become 400 instead of 500."""
    try:
        return call(*args, **kw)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


def bay_routes(prefix, owner, host, collections):
    api, jobs = APIRouter(prefix=prefix, dependencies=[Depends(owner)]), Jobs()

    def view(camera):
        v = host.view(camera)
        if v["frame"] is None:
            raise HTTPException(404, "Camera loading")
        return v

    def start(kind, work):
        if host.hosted:
            raise HTTPException(501, "Video calibration and datasets run in the desktop app.")
        try:
            return jobs.submit(kind, work).view()
        except queue.Full:
            raise HTTPException(429, "Several jobs are already waiting. Try again when one has finished.")

    @api.get("")
    def bays(camera_id: str | None = Query(None)):
        """Current layout with occupancy, calibration confidence and review state."""
        v = view(camera_id)
        now = {s["id"]: s for s in v["state"].get("slots") or []}
        h, w = v["frame"].shape[:2]
        cfg = settings()
        return {"frame_size": [w, h], "view": v["state"].get("view", "steady"), "layout_version": layout_version(v["key"]),
                "thresholds": {k: cfg[k] for k in ("high", "medium")}, "hosted": host.hosted,
                "slots": [{**s, "status": now.get(s["id"], {}).get("status", "uncertain"), "prob": now.get(s["id"], {}).get("prob"),
                           "approved": s.get("approved", True)} for s in v["slots"]]}

    @api.post("/crops")
    def crops(body: Drafts, camera_id: str | None = Query(None)):
        """Perspective-corrected cutouts of the live layout, or of unsaved edits when `bays` is sent."""
        v = view(camera_id)
        size = v["frame"].shape[1], v["frame"].shape[0]
        slots = [b.model_dump() for b in body.bays] if body.bays is not None else v["slots"]
        return [{"id": s["id"], "image": data_url(cutout(v["frame"], s["poly"], size=body.size))}
                for s in slots if valid_quad(s["poly"], size)]

    @api.get("/crop/{bay}")
    def crop(bay: str, kind: str = Query("corrected", pattern="^(corrected|masked|model)$"),
             size: int | None = Query(None), camera_id: str | None = Query(None)):
        """One full-quality cutout. `model` is exactly what the classifier sees."""
        if size is not None and size not in dataset.SIZES:
            raise HTTPException(400, "Unsupported crop size.")
        v = view(camera_id)
        s = next((s for s in v["slots"] if s["id"] == bay), None)
        if s is None:
            raise HTTPException(404, "Unknown bay.")
        ok, buf = cv2.imencode(".png", cutout(v["frame"], s["poly"], kind, size))
        return Response(buf.tobytes(), media_type="image/png",
                        headers={"Content-Disposition": f'attachment; filename="{s["id"]}_{kind}.png"'})

    @api.get("/markings")
    def markings(camera_id: str | None = Query(None)):
        """Painted stripes and corners of the frame on screen, for snapping and inspection."""
        m = find_markings([view(camera_id)["frame"]])
        return {"markings": (m.segments / m.scale).round(1).tolist(),
                "junctions": [[round(x / m.scale, 1), round(y / m.scale, 1), t] for x, y, t, *_ in m.junctions]}

    @api.post("/calibrate")
    def calibrate_video(body: Calibration, camera_id: str | None = Query(None)):
        """Detect bays from several frames of the connected source. The result is a draft for review."""
        first = view(camera_id)

        def work(job):
            n = body.frames or settings().get("frames", 12)
            frames = gather(first["spec"], lambda: host.view(camera_id)["frame"], n, lambda p, m: job.step(0.6 * p, m), first["photo"])
            job.step(0.65, f"Reading paint in {len(frames)} frames")
            slots, info = calibrate_frames(frames)
            job.step(0.95, "Checking bay outlines")
            spec = first["spec"] or {}
            source = plain_probe(spec["path"]) if spec.get("kind") == "video" else {}
            h, w = first["frame"].shape[:2]
            fh, fw = frames[0].shape[:2]
            if (fw, fh) != (w, h):
                raise ValueError("The source changed while it was being calibrated.")
            return {**info, "slots": [{**s, "type": "standard", "approved": not s["review"]} for s in slots],
                    "frame_size": [w, h], "source": source}

        return start("calibrate", work)

    def plain_probe(path):
        try:
            return probe(path)
        except ValueError:
            return {}

    @api.get("/jobs/{job}")
    def job_state(job: str):
        if job not in jobs.all:
            raise HTTPException(404, "Unknown job. The app may have restarted.")
        return jobs.all[job].view()

    @api.post("/jobs/{job}/cancel")
    def job_cancel(job: str):
        if job not in jobs.all:
            raise HTTPException(404, "Unknown job.")
        jobs.all[job].stop.set()
        return {"ok": True}

    # ------------------------------------------------------------------ datasets
    @api.post("/collection")
    def collection(files: list[UploadFile]):
        """Images, or one zip of images with optional PKLot XML files."""
        if host.hosted:
            raise HTTPException(501, "Datasets run in the desktop app.")
        if not 0 < len(files) <= 2000:
            raise HTTPException(400, "Choose up to 2000 images or one zip file.")
        if sum(f.size or 0 for f in files) > 1_000_000_000:
            raise HTTPException(413, "Upload up to 1 GB at a time.")
        name = os.urandom(6).hex()
        target = Path(collections()) / name
        target.mkdir(parents=True)
        try:
            n = 0
            for i, f in enumerate(files):
                suffix = Path(f.filename or "").suffix.lower()
                if suffix == ".zip":
                    n += plain(dataset.unpack, f.file, target)
                elif suffix in dataset.IMAGES:
                    data = f.file.read()
                    if cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE) is None:
                        raise HTTPException(400, "One of the images cannot be decoded.")
                    (target / f"{i:05d}{suffix}").write_bytes(data)
                    n += 1
                else:
                    raise HTTPException(400, "Choose images or one zip file.")
            if not n:
                raise HTTPException(400, "The upload has no images.")
        except Exception as exc:
            shutil.rmtree(target, ignore_errors=True)
            if isinstance(exc, HTTPException):
                raise
            raise HTTPException(400, "The upload cannot be read.")
        return {"collection": name, "files": n}

    @api.post("/datasets")
    def generate(body: DatasetRequest, camera_id: str | None = Query(None)):
        """Crop approved bays from the connected video every few seconds, or from an uploaded collection."""
        if body.size not in dataset.SIZES:
            raise HTTPException(400, "Unsupported crop size.")
        photos = Path(collections()) / body.collection if body.collection else None
        if photos and not photos.is_dir():
            raise HTTPException(404, "Unknown collection.")
        try:
            v = view(camera_id)
        except HTTPException:
            if not photos:
                raise
            v = {"frame": None, "slots": [], "spec": None, "key": ""}
        slots = [s for s in v["slots"] if s.get("approved", True)]
        spec = v["spec"] or {}
        if not photos:
            if spec.get("kind") != "video":
                raise HTTPException(400, "Connect a recording first, or upload an image collection.")
            if not slots:
                raise HTTPException(400, "Approve and save the bay layout first.")

        def work(job):
            job.step(0.0, "Loading the classifier")
            classify, cutoff = host.classifier()
            common = dict(classify=classify, cutoff=cutoff, crop_size=body.size, camera_id=v["key"])
            if photos:
                return dataset.from_images(photos, slots, job, view=v["frame"], **common)
            return dataset.from_video(spec["path"], slots, body.every, job, truth=reference(spec["path"], slots), **common)

        return start("dataset", work)

    def reference(video, slots):
        """Labels shipped beside a clip, matched to the current bays by overlap."""
        side = Path(os.path.splitext(video)[0] + ".truth.json")
        if not side.is_file():
            return None
        d = json.loads(side.read_text(encoding="utf8"))
        return lambda i: map_truth(slots, d["polys"], d["truth"][min(i, len(d["truth"]) - 1)], 0.5)

    @api.get("/datasets")
    def datasets():
        return dataset.listing()

    @api.get("/datasets/{name}")
    def samples(name: str, label: str = "", offset: int = Query(0, ge=0), limit: int = Query(60, ge=1, le=200)):
        m = plain(dataset.read, name)
        rows = [s for s in m["samples"] if not label or s["label"] == label]
        return {"id": name, "counts": dataset.summary(m), "total": len(rows), "samples": rows[offset:offset + limit]}

    @api.get("/datasets/{name}/images/{sample}")
    def sample_image(name: str, sample: str, corrected: bool = False):
        return FileResponse(plain(dataset.image, name, sample, "corrected_image" if corrected else "image"))

    @api.post("/datasets/{name}/labels")
    def relabel(name: str, body: Labels):
        return {"changed": plain(dataset.label, name, body.samples, body.label)}

    @api.get("/datasets/{name}/export")
    def export(name: str, formats: str = Query("", pattern="^(|coco|yolo|coco,yolo)$")):
        plain(dataset.folder, name)
        fd, tmp = tempfile.mkstemp(suffix=".zip")
        os.close(fd)
        try:
            dataset.export(name, tmp, formats.split(","))
        except BaseException:
            os.unlink(tmp)
            raise
        return FileResponse(tmp, media_type="application/zip", filename=f"{name}.zip", background=BackgroundTask(os.unlink, tmp))

    return api


def classifier_for(cfg, models):
    """A separate classifier instance: OpenCV networks must not be shared with the live engine's thread."""
    from ecopark.ai_model import SlotClassifiers
    from ecopark.engine import Engine

    engine = Engine(cfg=cfg, store=object())
    engine.clf = SlotClassifiers(models)

    def classify(frame, slots):
        engine.slots = slots
        return engine.classify(frame, slots)["ensemble"]

    return classify, cfg.get("ensemble_threshold", 0.5)
