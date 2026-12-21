"""Package PKLot time-lapses and frozen camera predictions for browser playback."""

import json
import subprocess
from pathlib import Path

import cv2
import imageio_ffmpeg
import joblib
import numpy as np

from ecopark.detector import slot_patches
from ecopark.training import predict_cnn_onnx, predict_hog_svm
from tools.train_camera import OUT


def export():
    cv2.setNumThreads(3)
    dest = Path("frontend/public/replays")
    dest.mkdir(parents=True, exist_ok=True)
    model = json.loads((OUT / "metrics.json").read_text())
    clf = joblib.load(OUT / "hog_svm.joblib")
    weights = model["ensemble_weights"]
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
        cnn = predict_cnn_onnx(str(OUT / "cnn.onnx"), crops)
        svm = predict_hog_svm(clf, crops)
        pred = (
            (
                weights["cnn"] * cnn + weights["hog_svm"] * svm
                > model["ensemble_threshold"]
            )
            .astype(int)
            .reshape(-1, len(slots))
        )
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
    (dest / "index.json").write_text(json.dumps(catalog, indent=2) + "\n")


if __name__ == "__main__":
    export()
