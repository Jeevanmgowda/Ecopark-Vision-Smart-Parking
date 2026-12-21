"""Build-time materialization of pinned public replay data. No host state is copied."""

import hashlib
from pathlib import Path
import sys
import tarfile
from urllib.request import urlopen


def photos():
    wanted = dict(
        line.split() for line in Path("pklot.sha256").read_text().splitlines()
    )
    with urlopen(
        "https://www.inf.ufpr.br/vri/databases/PKLot.tar.gz", timeout=120
    ) as response:
        with tarfile.open(fileobj=response, mode="r|gz", bufsize=1024 * 256) as tar:
            for entry in tar:
                name = entry.name.removeprefix("./")
                if name not in wanted or not entry.isfile():
                    continue
                blob = tar.extractfile(entry).read()
                if hashlib.sha256(blob).hexdigest() != wanted.pop(name):
                    raise ValueError(name)
                dest = Path("data/PKLot") / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(blob)
                if not wanted:
                    return
    raise ValueError(f"Missing {len(wanted)} PKLot files")


def models():
    base = "https://media.githubusercontent.com/media/Jeevanmgowda/Ecopark-Vision-Smart-Parking/a40bec3650974012d8eee0ff27f855f443eaa31c/"
    for folder in ("models", "models/camera_real", "uploads"):
        for p in Path(folder).iterdir():
            if p.suffix not in {".joblib", ".onnx", ".mp4"} or p.stat().st_size > 256:
                continue
            digest = p.read_text().split("oid sha256:")[1].split()[0]
            with urlopen(base + p.as_posix(), timeout=90) as response:
                blob = response.read()
            if hashlib.sha256(blob).hexdigest() != digest:
                raise ValueError(p)
            p.write_bytes(blob)


if __name__ == "__main__":
    (photos if sys.argv[1] == "photos" else models)()
