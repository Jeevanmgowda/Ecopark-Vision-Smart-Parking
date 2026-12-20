"""Run the frozen camera ensemble on demo clips and render real predictions."""

import json
from pathlib import Path

import cv2
import imageio_ffmpeg
import joblib
import numpy as np

from ecopark.detector import slot_patches
from ecopark.training import metrics, predict_cnn_onnx, predict_hog_svm
from tools.train_camera import OUT


def render():
    cv2.setNumThreads(4)
    model = json.loads((OUT / "metrics.json").read_text())
    clf = joblib.load(OUT / "hog_svm.joblib")
    weights = model["ensemble_weights"]
    dest = Path("reports/camera_demo.mp4")
    writer = imageio_ffmpeg.write_frames(
        str(dest),
        (1280, 832),
        pix_fmt_in="bgr24",
        fps=8,
        codec="libx264",
        quality=None,
        output_params=["-crf", "17", "-threads", "3", "-movflags", "+faststart"],
    )
    writer.send(None)
    report = {}
    total = 0
    try:
        for path in sorted(Path("uploads").glob("camera_demo_ufpr05_*.mp4")):
            data = json.loads(path.with_suffix(".truth.json").read_text())
            meta = data["meta"]
            slots = [{"poly": p} for p in data["polys"]]
            repeats = meta["frames_per_photo"]
            cap = cv2.VideoCapture(str(path))
            frames = []
            for i in range(len(data["truth"])):
                ok, frame = cap.read()
                assert ok
                if i % repeats == 0:
                    frames.append(frame)
            cap.release()
            crops = np.stack([p for f in frames for p in slot_patches(f, slots)])
            a = predict_cnn_onnx(str(OUT / "cnn.onnx"), crops)
            b = predict_hog_svm(clf, crops)
            pred = (
                weights["cnn"] * a + weights["hog_svm"] * b
                > model["ensemble_threshold"]
            ).reshape(len(frames), -1)
            y = np.array(data["truth"][::repeats], dtype=float)
            valid = np.isfinite(y)
            report[path.name] = metrics(y[valid], pred[valid])
            for idx, (frame, row) in enumerate(zip(frames, pred)):
                result = np.full((832, 1280, 3), (32, 23, 16), np.uint8)
                view = result[60:780]
                view[:] = frame
                for p, occ in zip(data["polys"], row):
                    poly = np.array(p, np.int32)
                    col = (75, 102, 255) if occ else (167, 237, 45)
                    cv2.polylines(view, [poly], True, (20, 20, 20), 4, cv2.LINE_AA)
                    cv2.polylines(view, [poly], True, col, 2, cv2.LINE_AA)

                def label(txt, x, y, scale=0.62, col=(245, 245, 245), result=result):
                    cv2.putText(
                        result,
                        txt,
                        (x, y),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        scale,
                        col,
                        2,
                        cv2.LINE_AA,
                    )

                label("EcoPark  /  CAMERA REPLAY", 22, 38, 0.78)
                label(
                    "UFPR05   /   "
                    + meta["weather"].upper()
                    + "   /   "
                    + meta["source_photos"][idx].replace("_", " ", 1).replace("_", ":"),
                    735,
                    37,
                )
                label(
                    "PREDICTED   /   " + str(sum(~row)) + " FREE",
                    22,
                    814,
                    0.72,
                    (167, 237, 45),
                )
                label(str(sum(row)) + " OCCUPIED", 365, 814, 0.72, (75, 102, 255))
                label("PKLot time-lapse    /    CNN + HOG-SVM", 815, 814, 0.61)
                for _ in range(repeats):
                    writer.send(result)
                    total += 1
    finally:
        writer.close()
    cap = cv2.VideoCapture(str(dest))
    count = 0
    while cap.grab():
        count += 1
    cap.release()
    assert count == total > 0
    print(count, report)
    dest.with_suffix(".json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    render()
