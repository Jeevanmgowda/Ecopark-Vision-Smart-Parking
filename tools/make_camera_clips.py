"""Build clean labeled PKLot time lapses. Requires imageio-ffmpeg."""

import json
from pathlib import Path

import cv2
import imageio_ffmpeg

from ecopark import data_root
from ecopark.camera import VideoSource, parse_pklot_xml
from ecopark.layout import save_layout

DAYS = [
    ("train", "PUCPR", "Sunny", "2012-10-29"),
    ("train", "PUCPR", "Rainy", "2012-11-09"),
    ("train", "PUCPR", "Cloudy", "2012-09-16"),
    ("validation", "UFPR04", "Cloudy", "2013-01-16"),
    ("demo", "UFPR05", "Cloudy", "2013-03-14"),
    ("demo", "UFPR05", "Sunny", "2013-04-09"),
]
FPS, REPEAT = 8, 4


def build(role, lot, weather, day):
    root = Path(data_root()) / "PKLot" / "PKLot" / "PKLot" / lot / weather / day
    files = sorted(x for x in root.glob("*.xml") if x.with_suffix(".jpg").is_file())
    name = f"camera_{role}_{lot.lower()}_{weather.lower()}_{day}"
    video = Path("uploads") / (name + ".mp4")
    video.parent.mkdir(exist_ok=True)
    polys, _, ids = parse_pklot_xml(files[0])
    assert len(ids) == len(set(ids)) > 0
    h, w = cv2.imread(str(files[0].with_suffix(".jpg"))).shape[:2]
    writer = imageio_ffmpeg.write_frames(
        str(video),
        (w, h),
        pix_fmt_in="bgr24",
        fps=FPS,
        codec="libx264",
        macro_block_size=1,
        quality=None,
        output_params=[
            "-crf",
            "17",
            "-preset",
            "veryfast",
            "-threads",
            "3",
            "-movflags",
            "+faststart",
        ],
    )
    writer.send(None)
    truth = []
    try:
        for xml in files:
            p, t, keys = parse_pklot_xml(xml)
            assert keys == ids and p == polys, xml
            img = cv2.imread(str(xml.with_suffix(".jpg")))
            assert img.shape == (h, w, 3)
            for _ in range(REPEAT):
                writer.send(img)
                truth.append(t)
    finally:
        writer.close()
    meta = {
        "kind": "pklot",
        "lot": lot,
        "weather": weather,
        "day": day,
        "role": role,
        "fps": FPS,
        "frames_per_photo": REPEAT,
        "source_photos": [x.stem for x in files],
        "space_ids": ids,
    }
    video.with_suffix(".truth.json").write_text(
        json.dumps({"polys": polys, "truth": truth, "meta": meta})
    )
    save_layout(
        name, [{"id": f"P{i}", "poly": p} for i, p in zip(ids, polys)], [0, h // 2]
    )
    source = VideoSource(str(video))
    assert int(source.cap.get(cv2.CAP_PROP_FRAME_COUNT)) == len(truth)
    for i, expected in enumerate(truth):
        frame, labels, info = source.read()
        assert (
            frame.shape[:2] == (h, w) and labels == expected and info["frame"] == i + 1
        )
    source.close()
    print(video, w, h, len(files), len(truth) / FPS, len(ids), flush=True)


if __name__ == "__main__":
    for args in DAYS:
        build(*args)
