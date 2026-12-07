"""Download public parking-occupancy datasets.

    python datasets/download.py                  # list datasets + sizes (downloads nothing)
    python datasets/download.py cnrpark --yes    # 37 MB  - quickest real-data start
    python datasets/download.py cnrpark-ext --yes
    python datasets/download.py pklot --yes --pklot-max-mb 1500

Datasets
- CNRPark (Amato et al., 2016) and CNRPark+EXT (Amato et al., 2017), ~150k labelled
  150x150 slot patches from 9 cameras, sunny/overcast/rainy. https://cnrpark.it
- PKLot (de Almeida et al., 2015, Expert Systems with Applications 42(11)),
  12,416 lot images with XML slot polygons + occupancy, lots PUCPR/UFPR04/UFPR05,
  sunny/cloudy/rainy. CC BY 4.0.  https://web.inf.ufpr.br/vri/databases/parking-lot-database/
  The 4.9 GB archive is STREAMED and extraction stops at --pklot-max-mb, so a
  partial download still gives usable lot images for replay and training.

Data goes to ./data or to the folder in the ECOPARK_DATA environment variable.
"""
import argparse
import os
import sys
import tarfile
import zipfile

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from ecopark import data_root  # noqa: E402

DATASETS = {
    "cnrpark": {
        "url": "https://github.com/fabiocarrara/deep-parking/releases/download/archive/CNRPark-Patches-150x150.zip",
        "desc": "CNRPark A+B patches (free/busy folders), ~12k patches",
        "kind": "zip", "dest": "CNRPark",
    },
    "cnrpark-ext": {
        "url": "https://github.com/fabiocarrara/deep-parking/releases/download/archive/CNR-EXT-Patches-150x150.zip",
        "desc": "CNRPark+EXT patches, 9 cameras, 3 weather conditions, ~145k patches + labels",
        "kind": "zip", "dest": "CNR-EXT",
    },
    "cnr-splits": {
        "url": "https://github.com/fabiocarrara/deep-parking/releases/download/archive/splits.zip",
        "desc": "Official CNRPark/CNR-EXT train/val/test label lists",
        "kind": "zip", "dest": "splits",
    },
    "pklot": {
        "url": "https://www.inf.ufpr.br/vri/databases/PKLot.tar.gz",
        "desc": "PKLot full lot images + XML slot polygons (streamed, partial download supported)",
        "kind": "targz", "dest": "PKLot",
    },
}


def remote_size(url):
    try:
        r = requests.head(url, allow_redirects=True, timeout=20)
        return int(r.headers.get("Content-Length", 0))
    except Exception:
        return 0


def _safe_target(root, name):
    target = os.path.realpath(os.path.join(root, name))
    if not target.startswith(os.path.realpath(root) + os.sep):
        raise RuntimeError(f"unsafe path in archive: {name}")
    return target


def download_zip(url, dest_dir):
    from tqdm import tqdm
    os.makedirs(dest_dir, exist_ok=True)
    tmp = dest_dir.rstrip("/\\") + ".zip.part"
    with requests.get(url, stream=True, timeout=60) as r:
        r.raise_for_status()
        total = int(r.headers.get("Content-Length", 0))
        with open(tmp, "wb") as f, tqdm(total=total, unit="B", unit_scale=True, desc=os.path.basename(url)) as bar:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
                bar.update(len(chunk))
    print("extracting ...")
    with zipfile.ZipFile(tmp) as z:
        for m in z.infolist():
            _safe_target(dest_dir, m.filename)
        z.extractall(dest_dir)
    os.remove(tmp)


class _Counter:
    def __init__(self, raw, bar):
        self.raw, self.bar, self.n = raw, bar, 0

    def read(self, size=-1):
        b = self.raw.read(size)
        self.n += len(b)
        self.bar.update(len(b))
        return b


def download_pklot(url, dest_dir, max_mb, lots, keep_every):
    """Stream the tar.gz; keep full images+XML of chosen lots and every k-th segmented patch."""
    from tqdm import tqdm
    os.makedirs(dest_dir, exist_ok=True)
    limit = max_mb * 1024 * 1024
    kept = {"full": 0, "seg": 0}
    seg_seen = 0
    with requests.get(url, stream=True, timeout=60) as r:
        r.raise_for_status()
        r.raw.decode_content = True
        with tqdm(total=min(limit, int(r.headers.get("Content-Length", 0)) or limit), unit="B",
                  unit_scale=True, desc="PKLot.tar.gz (stream)") as bar:
            cr = _Counter(r.raw, bar)
            with tarfile.open(fileobj=cr, mode="r|gz") as tar:
                for m in tar:
                    if cr.n > limit:
                        print(f"\nreached --pklot-max-mb {max_mb}; stopping (partial dataset is fine)")
                        break
                    if not m.isfile():
                        continue
                    parts = m.name.replace("\\", "/").split("/")
                    lot = next((p for p in parts if p.upper() in lots), None)
                    if lot is None:
                        continue
                    segmented = any("segmented" in p.lower() for p in parts)
                    if segmented:
                        seg_seen += 1
                        if seg_seen % keep_every:
                            continue
                    elif not m.name.lower().endswith((".jpg", ".xml")):
                        continue
                    target = _safe_target(dest_dir, m.name)
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    src = tar.extractfile(m)
                    if src is None:
                        continue
                    with open(target, "wb") as f:
                        f.write(src.read())
                    kept["seg" if segmented else "full"] += 1
    print(f"PKLot: kept {kept['full']} full-image files (jpg+xml) and {kept['seg']} segmented patches")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("names", nargs="*", help="datasets to download: " + ", ".join(DATASETS))
    ap.add_argument("--yes", action="store_true", help="actually download (otherwise only list sizes)")
    ap.add_argument("--pklot-max-mb", type=int, default=1500, help="stop streaming PKLot after this many MB")
    ap.add_argument("--pklot-lots", default="UFPR04,UFPR05,PUCPR")
    ap.add_argument("--segmented-keep-every", type=int, default=15,
                    help="keep 1 of every N PKLotSegmented patches (there are ~695k)")
    a = ap.parse_args()
    root = data_root()
    print(f"Data folder: {root}\n")
    names = a.names or list(DATASETS)
    for n in names:
        if n not in DATASETS:
            sys.exit(f"unknown dataset {n}; choose from {list(DATASETS)}")
    if not a.yes:
        print(f"{'name':<13}{'size':>10}  description / source")
        for n in names:
            d = DATASETS[n]
            sz = remote_size(d["url"])
            print(f"{n:<13}{sz / 1e6:>8.0f}MB  {d['desc']}\n{'':<25}{d['url']}")
        print("\nNothing downloaded. Re-run with the dataset name(s) and --yes to download.")
        return
    for n in names:
        d = DATASETS[n]
        dest = os.path.join(root, d["dest"])
        print(f"\n=== {n} -> {dest}")
        if d["kind"] == "zip":
            download_zip(d["url"], dest)
        else:
            download_pklot(d["url"], dest, a.pklot_max_mb, [x.strip().upper() for x in a.pklot_lots.split(",")],
                           max(1, a.segmented_keep_every))
    print("\nDone. Next: python datasets/prepare.py  then  python train.py")


if __name__ == "__main__":
    main()
