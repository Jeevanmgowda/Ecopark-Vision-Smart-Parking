"""Generate a demo CCTV-style video of the lot from an angled camera (perspective view).

Writes uploads/sample_parking_lot.mp4, a ground-truth sidecar (.truth.json) so the
dashboard can score detection on the video, and a matching slot layout.

    python tools/make_sample_video.py --frames 720
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from ecopark import load_config, path  # noqa: E402
from ecopark.layout import save_layout  # noqa: E402
from ecopark.simulator import ParkingSimulator  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", type=int, default=720)
    ap.add_argument("--fps", type=int, default=8)
    ap.add_argument("--start-hour", type=float, default=11.0)
    ap.add_argument("--seconds-per-frame", type=float, default=60.0)
    a = ap.parse_args()
    cfg = load_config()
    cfg["simulation"]["start_hour"] = a.start_hour
    sim = ParkingSimulator(cfg, seed=21)
    sim.seconds_per_frame = a.seconds_per_frame
    W, H = sim.W, sim.H
    # angled camera mounted above the entrance side: top edge recedes
    src = np.float32([[0, 0], [W, 0], [W, H], [0, H]])
    dst = np.float32([[110, 40], [W - 70, 10], [W - 10, H - 5], [10, H - 30]])
    M = cv2.getPerspectiveTransform(src, dst)
    polys = [cv2.perspectiveTransform(np.float32(p)[None], M)[0].round(1).tolist() for p in sim.polys]
    out_dir = path("uploads")
    os.makedirs(out_dir, exist_ok=True)
    vp = os.path.join(out_dir, "sample_parking_lot.mp4")
    vw = cv2.VideoWriter(vp, cv2.VideoWriter_fourcc(*"mp4v"), a.fps, (W, H))
    truth = []
    for i in range(a.frames):
        sim.step()
        f = cv2.warpPerspective(sim.render(), M, (W, H), borderMode=cv2.BORDER_CONSTANT, borderValue=(38, 40, 42))
        cv2.putText(f, f"CAM-01  {sim.clock_str()}", (W - 300, H - 14), cv2.FONT_HERSHEY_SIMPLEX, 0.55,
                    (255, 255, 255), 1, cv2.LINE_AA)
        vw.write(f)
        truth.append(sim.truth())
    vw.release()
    with open(os.path.join(out_dir, "sample_parking_lot.truth.json"), "w", encoding="utf-8") as fh:
        json.dump({"polys": polys, "truth": truth}, fh)
    ent = cv2.perspectiveTransform(np.float32([[sim.entrance]]), M)[0][0].tolist()
    save_layout("sample_parking_lot", [{"id": s["id"], "poly": p} for s, p in zip(sim.slots, polys)], ent)
    print(f"wrote {vp} ({a.frames} frames) + truth sidecar + layout")


if __name__ == "__main__":
    main()
