"""Package PKLot time-lapses and stored predictions for browser playback.

Run again after any model change: python -m tools.export_web_replays
Predictions come from the same models the app uses for each camera. Existing videos are kept.
"""

import json
import subprocess
from pathlib import Path

import cv2
import numpy as np

from ecopark.ai_model import SlotClassifiers
from ecopark.detector import slot_patches
from tools.auto_train import MODELS, current


def export():
    cv2.setNumThreads(3)
    dest = Path("frontend/public/replays")
    dest.mkdir(parents=True, exist_ok=True)
    clf = SlotClassifiers(str(MODELS))
    catalog = []
    for path in sorted(Path("uploads").glob("camera_*.mp4")):
        sidecar = path.with_suffix(".truth.json")
        if not sidecar.exists():
            continue
        data = json.loads(sidecar.read_text())
        meta = data["meta"]
        if meta.get("kind") != "pklot":
            continue
        slots = [{"poly": p} for p in data["polys"]]
        repeats = meta["frames_per_photo"]
        cap = cv2.VideoCapture(str(path))
        rows = []
        try:
            for i in range(len(data["truth"])):
                ok, frame = cap.read()
                assert ok and frame.shape[:2] == (720, 1280)
                if i % repeats == 0:
                    rows.extend(slot_patches(frame, slots))
        finally:
            cap.release()
        crops = np.stack(rows)
        busy, _ = current(clf, crops, data["polys"])
        pred = busy.astype(int).reshape(-1, len(slots))
        labels = data["truth"][::repeats]
        assert len(labels) == len(pred) == len(meta["source_photos"])
        assert all(len(row) == len(slots) for row in labels)
        item = {k: meta[k] for k in ("lot", "weather", "day", "role")}
        item.update(
            id=path.stem,
            spaces=len(slots),
            photos=len(labels),
            step=repeats / meta["fps"],
        )
        detail = {
            **item,
            "polys": data["polys"],
            "spaceIds": meta["space_ids"],
            "timestamps": meta["source_photos"],
            "labels": labels,
            "predictions": pred.tolist(),
        }
        (dest / (path.stem + ".json")).write_text(
            json.dumps(detail, allow_nan=False, separators=(",", ":"))
        )
        video = dest / path.name
        if not video.exists():
            import imageio_ffmpeg

            subprocess.run(
                [
                    imageio_ffmpeg.get_ffmpeg_exe(),
                    "-loglevel",
                    "error",
                    "-y",
                    "-i",
                    str(path),
                    "-an",
                    "-vf",
                    "scale=960:540",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-threads",
                    "3",
                    "-preset",
                    "fast",
                    "-crf",
                    "26",
                    "-movflags",
                    "+faststart",
                    str(video),
                ],
                check=True,
            )
        cap = cv2.VideoCapture(str(video))
        assert (
            cap.get(cv2.CAP_PROP_FRAME_COUNT) == len(data["truth"])
            and cap.get(cv2.CAP_PROP_FPS) == meta["fps"]
        )
        cap.release()
        catalog.append(item)
        print(item, video.stat().st_size, flush=True)
    assert len(catalog) == 6
    # Keep the library's other clips.
    index = dest / "index.json"
    fresh = {item["id"]: item for item in catalog}
    known = json.loads(index.read_text()) if index.exists() else []
    known = [fresh.pop(item["id"], item) for item in known] + list(fresh.values())
    index.write_text(json.dumps(known, indent=2) + "\n")


if __name__ == "__main__":
    export()
