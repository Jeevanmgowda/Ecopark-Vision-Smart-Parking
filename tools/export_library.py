"""Publish compact, paged copies of the local training and demonstration collections."""

from pathlib import Path
import json
import subprocess
from xml.etree import ElementTree

import cv2
import imageio_ffmpeg
import numpy as np

ROOT = Path("frontend/public/replays")


def write(name, data):
    (ROOT / name).write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))


def sheets():
    root = ROOT / "gallery"
    root.mkdir(exist_ok=True)
    catalog = []

    def save(group, rows, tiles, w, h, columns):
        pages = []
        size = columns * (5 if w > 64 else 16)
        for i in range(0, len(rows), size):
            part = rows[i : i + size]
            canvas = np.zeros(
                (h * ((len(part) + columns - 1) // columns), columns * w, 3), np.uint8
            )
            for n, image in enumerate(tiles(i, i + len(part))):
                x, y = n % columns * w, n // columns * h
                canvas[y : y + h, x : x + w] = image
            name = f"gallery/{len(catalog)}-{len(pages)}"
            if not cv2.imwrite(
                str(ROOT / (name + ".webp")), canvas, [cv2.IMWRITE_WEBP_QUALITY, 68]
            ):
                raise IOError(name)
            write(name + ".json", part)
            pages.append(name)
        catalog.append(
            {
                **group,
                "count": len(rows),
                "width": w,
                "height": h,
                "columns": columns,
                "pageSize": size,
                "pages": pages,
            }
        )
        print(group, len(rows), flush=True)

    cache = np.load("data/patches.npz", allow_pickle=False)
    splits = np.load("models/camera_real/split.npz")
    images, groups, labels, weather = (
        cache["X"],
        cache["group"].astype(str),
        cache["y"],
        cache["weather"].astype(str),
    )
    assignment = np.full(len(groups), "excluded", dtype="<U12")
    for k in splits.files:
        assignment[splits[k]] = k
    for name in sorted(set(groups)):
        for split in sorted(set(assignment[groups == name])):
            ids = np.flatnonzero((groups == name) & (assignment == split))
            rows = [[int(n), int(labels[n]), weather[n]] for n in ids]
            save(
                dict(kind="crop", name=name, split=split),
                rows,
                lambda a, b: images[ids[a:b]],
                64,
                64,
                16,
            )
    del images
    for lot in sorted(Path("data/PKLot/PKLot/PKLot").iterdir()):
        files = sorted(lot.glob("*/*/*.jpg"), key=lambda f: f.stem)
        if not files:
            continue
        rows = []
        for f in files:
            xml = f.with_suffix(".xml")
            spaces = (
                [s.get("occupied") for s in ElementTree.parse(xml).iter("space")]
                if xml.exists()
                else []
            )
            rows.append(
                [
                    f.stem,
                    spaces.count("1"),
                    f.parents[1].name,
                    len(spaces),
                    spaces.count("0"),
                ]
            )

        def photos(a, b):
            for f in files[a:b]:
                yield cv2.resize(
                    cv2.imread(str(f), cv2.IMREAD_REDUCED_COLOR_2),
                    (448, 252),
                    interpolation=cv2.INTER_AREA,
                )

        save(
            dict(kind="photo", name=lot.name, split="PKLot"), rows, photos, 448, 252, 4
        )
    write("gallery.json", catalog)


def videos():
    catalog = [
        s
        for s in json.loads((ROOT / "index.json").read_text())
        if s["role"] in ("train", "validation", "demo")
    ]
    for path in sorted(Path("uploads").glob("*.mp4")) + [
        Path("reports/camera_demo.mp4")
    ]:
        if path.stem.startswith("camera_") and path.parent.name == "uploads":
            continue
        cap = cv2.VideoCapture(str(path))
        w, h, fps, count = [cap.get(i) for i in (3, 4, 5, 7)]
        cap.release()
        sidecar = path.with_suffix(".truth.json")
        d = json.loads(sidecar.read_text()) if sidecar.exists() else {}
        m = d.get("meta", {})
        item = dict(
            id=path.stem,
            lot=m.get("lot", path.stem.replace("_", " ").strip()),
            weather=m.get("weather", "").title(),
            day=m.get("day", ""),
            role="recording" if not d else "archive" if m.get("lot") else "synthetic",
            spaces=len(d.get("polys", [])),
            photos=int(count),
            step=1 / fps,
        )
        write(
            path.stem + ".json",
            {
                **item,
                "polys": [
                    [[round(x * 1280 / w, 1), round(y * 720 / h, 1)] for x, y in poly]
                    for poly in d.get("polys", [])
                ],
                "labels": d.get("truth", []),
                "timestamps": [],
            },
        )
        target = ROOT / path.name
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
                "scale=960:-2",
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
                str(target),
            ],
            check=True,
        )
        cap = cv2.VideoCapture(str(target))
        assert cap.read()[0] and (not d or cap.get(7)==count)
        if not d:
            item.update(photos=int(cap.get(7)),step=1/cap.get(5))
            write(path.stem+".json",{**item,"polys":[],"timestamps":[],"labels":[]})
        cap.release()
        catalog.append(item)
        print(target.name, flush=True)
    write("index.json", catalog)


if __name__ == "__main__":
    cv2.setNumThreads(2)
    ROOT.mkdir(parents=True, exist_ok=True)
    import sys

    if "videos" in sys.argv:
        videos()
    else:
        sheets()
