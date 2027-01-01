import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ecopark import load_config  # noqa: E402
from ecopark.ai_model import SlotClassifiers  # noqa: E402
from ecopark.calibrate import calibrate  # noqa: E402
from ecopark.detector import Debouncer, ThresholdDetector, slot_patches  # noqa: E402
from ecopark.layout import map_truth, poly_iou  # noqa: E402
from ecopark.simulator import ParkingSimulator  # noqa: E402


def _frames(n=60, seed=99):
    cfg = load_config()
    sim = ParkingSimulator(cfg, seed=seed)
    out = []
    for k in range(n * 8):
        sim.step()
        if k % 8 == 0:
            out.append((sim.render(), sim.truth()))
    return cfg, sim, out


def test_threshold_detector_reasonable():
    cfg, sim, frames = _frames()
    det = ThresholdDetector(cfg)
    correct = total = 0
    for f, t in frames:
        p, _ = det.predict_proba(slot_patches(f, sim.slots, margin=cfg["detector"]["roi_margin"]))
        correct += int(((p > 0.5).astype(int) == np.array(t)).sum())
        total += len(t)
    assert correct / total >= 0.90


def test_ai_ensemble_accuracy_at_least_95pct():
    cfg, sim, frames = _frames(seed=123)
    clf = SlotClassifiers()
    assert clf.available, "train models first: python train.py"
    det = ThresholdDetector(cfg)
    w = cfg["ensemble_weights"]
    correct = total = 0
    for f, t in frames:
        P = slot_patches(f, sim.slots, margin=cfg["detector"]["roi_margin"])
        probs = {"threshold": det.predict_proba(P)[0]}
        if "hog_svm" in clf.available:
            probs["hog_svm"] = clf.predict_svm(P)
        if "cnn" in clf.available:
            probs["cnn"] = clf.predict_cnn(P)
        ens = sum(w[k] * v for k, v in probs.items()) / sum(w[k] for k in probs)
        correct += int(((ens > 0.5).astype(int) == np.array(t)).sum())
        total += len(t)
    assert correct / total >= 0.95


def test_hough_calibration_recovers_layout():
    cfg = load_config()
    sim = ParkingSimulator(cfg)
    slots, info = calibrate(sim.render(empty=True))
    assert len(slots) == len(sim.slots)
    ious = [max(poly_iou(s["poly"], p) for p in sim.polys) for s in slots]
    assert np.mean(ious) > 0.85


def test_truth_mapping_by_iou():
    cfg = load_config()
    sim = ParkingSimulator(cfg)
    truth = list(range(len(sim.slots)))
    mapped = map_truth(sim.slots[::-1], sim.polys, truth)
    assert mapped == truth[::-1]


def test_debouncer_needs_consecutive_frames():
    d = Debouncer(3)
    assert d.update([0, 0]) == [0, 0]
    assert d.update([1, 0]) == [0, 0]
    assert d.update([1, 0]) == [0, 0]
    assert d.update([1, 0]) == [1, 0]


def test_camera_calibration_applies_only_to_its_own_view():
    import json

    import numpy as np

    from ecopark.ai_model import SlotClassifiers
    from ecopark.engine import Engine
    from tools.calibrate_camera import RECORDINGS

    sq = lambda x: [[x, 0], [x + 10, 0], [x + 10, 10], [x, 10]]
    cam = {"polys": [sq(0), sq(20), sq(40), sq(60)], "offsets": [-2.0, -1.0, 0.0, 1.5]}
    e = Engine.__new__(Engine)
    e.clf = SlotClassifiers.__new__(SlotClassifiers)
    e.clf.calibration = [cam]
    e.slots = [{"poly": sq(x)} for x in (0, 20, 40, 60, 200)]
    assert e._offsets().tolist() == [-2.0, -1.0, 0.0, 1.5, 0.0]
    assert e._camera == (cam, [0, 1, 2, 3])
    e.slots = [{"poly": sq(0)}] + [{"poly": sq(x)} for x in (300, 320, 340)]
    assert not e._offsets().any()  # one bay overlapping by chance is another camera
    shipped = json.load(open("models/camera_real/calibration.json"))["cameras"]
    assert {c["camera"] for c in shipped} == {"PUCPR", "UFPR04", "UFPR05"}
    for c in shipped:
        assert len(c["polys"]) == len(c["offsets"]) and np.isfinite(c["offsets"]).all()
        assert not set(c.get("fit_days", [])) & set(c["test_days"])
        # The days the bundled recordings show are never trained on.
        assert RECORDINGS[c["camera"]] <= set(c["test_days"])
    for c in shipped:
        if c.get("cnn"):  # shipped as a plain git file, not an LFS pointer
            onnx = open("models/camera_real/" + c["cnn"], "rb").read()
            assert len(onnx) > 10000 and not onnx.startswith(b"version https://git-lfs")
            assert 0 < c["cnn_cutoff"] < 1
            assert not set(c["cnn_train_days"] + c["cnn_select_days"]) & set(c["test_days"])


def test_generic_model_ships_in_git_and_matches_the_browser_copy():
    model = open("models/camera_real/cnn.onnx", "rb").read()
    assert len(model) > 10000 and not model.startswith(b"version https://git-lfs")
    assert model == open("frontend/public/replays/cnn.onnx", "rb").read()  # the phone capture page


def test_diagonal_bays_crop_the_whole_bay():
    import numpy as np

    from ecopark.layout import order_quad, warp_patch

    # A UFPR04 bay turned about 45 degrees: the old corner rule picked one corner twice.
    poly = [[806, 399], [879, 466], [823, 499], [747, 425]]
    q = order_quad(poly)
    assert len({tuple(p) for p in q.tolist()}) == 4
    assert q[0].tolist() == [747, 425]  # top-left: smallest x + y
    img = np.zeros((600, 1000, 3), np.uint8)
    img[::8] = 255  # stripes, so a collapsed crop would come out flat
    assert warp_patch(img, poly, size=64, margin=0.12).std() > 50
    # Upright rectangles keep their previous order.
    assert order_quad([[10, 10], [50, 10], [50, 90], [10, 90]]).tolist() == [[10, 10], [50, 10], [50, 90], [10, 90]]


def test_web_app_skips_general_models_on_bays_with_their_own():
    import numpy as np

    from ecopark import load_config
    from ecopark.ai_model import SlotClassifiers
    from ecopark.engine import Engine
    from ecopark.storage import Store

    def engine(tmp, local, method="ensemble"):
        cfg = load_config()
        cfg.update(local=local, ensemble_threshold=0.61)
        cfg["ensemble_weights"] = {"cnn": 0.65, "hog_svm": 0.35, "threshold": 0}
        e = Engine(cfg=cfg, store=Store(str(tmp)))
        ok, msg = e.set_source({"kind": "video", "path": "uploads/pklot_ufpr05_cloudy_2013-03-15.mp4"})
        assert ok, msg
        # One bay the camera model does not know.
        e.slots = [*e.slots, {**e.slots[0], "id": "NEW", "poly": [[5, 5], [70, 5], [70, 90], [5, 90]]}]
        e.clf, e.method, e.sizes = SlotClassifiers("models/camera_real"), method, []
        for name in ("predict_svm", "predict_cnn"):
            def spy(patches, *net, real=getattr(e.clf, name), name=name):
                e.sizes.append((name, len(patches), bool(net)))
                return real(patches, *net)
            setattr(e.clf, name, spy)
        return e

    import tempfile
    from pathlib import Path

    with tempfile.TemporaryDirectory() as d:
        full, lean = engine(Path(d) / "a.db", False), engine(Path(d) / "b.db", True)
        for _ in range(4):
            full._tick()
            lean._tick()
            a, b = ([(s["occupied"], s["probs"]["ensemble"]) for s in e.state["slots"]] for e in (full, lean))
            assert [x[0] for x in a] == [x[0] for x in b]
            np.testing.assert_allclose([x[1] for x in a], [x[1] for x in b], atol=2e-3)
        n = len(lean.slots)
        assert set(lean.sizes) == {("predict_svm", 1, False), ("predict_cnn", 1, False), ("predict_cnn", n - 1, True)}
        assert set(full.sizes) == {("predict_svm", n, False), ("predict_cnn", n, False), ("predict_cnn", n - 1, True)}
        # Choosing another method runs it on every bay again.
        one = engine(Path(d) / "c.db", True, "hog_svm")
        one._tick()
        assert one.state["method"] == "hog_svm" and ("predict_svm", n, False) in one.sizes
        for e in (full, lean, one):
            e.store.close()  # Windows cannot delete an open database


def test_browser_camera_changes_a_bay_on_the_second_picture(tmp_path):
    """Browsers send about 3 pictures a second at best: waiting for 4 took seconds on a slow link."""
    import time

    import cv2
    import numpy as np

    from ecopark import load_config
    from ecopark.camera import BrowserSource
    from ecopark.engine import Engine
    from ecopark.storage import Store

    shot = [0.0, cv2.imencode(".jpg", np.zeros((90, 160, 3), np.uint8))[1].tobytes()]
    e = Engine(cfg=load_config(), store=Store(str(tmp_path / "a.db")))
    e.src = BrowserSource(lambda after: shot if shot[0] > after else None)
    e.source = {"kind": "browser", "name": "", "key": "browser"}
    e.slots = [{"id": "A1", "poly": [[5, 5], [50, 5], [50, 80], [5, 80]]}]
    seen = []
    shot[0] = time.time()
    e.src.read()  # opens the source
    for p in (0.1, 0.9, 0.1, 0.9, 0.9, 0.9):
        shot[0] += 0.001
        e.classify = lambda frame, slots, p=p: {"ensemble": np.array([p])}
        e._tick()
        seen.append(e.state["slots"][0]["occupied"])
    e.store.close()
    assert seen == [0, 0, 0, 0, 1, 1]  # one picture, such as a passing hand, changes nothing
