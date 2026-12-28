"""The automatic trainer: data checks, splitting, the install rule, and the desktop endpoint."""

import json
import sys
import time

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend import local
from tools import auto_train as a

POLYS = [[[20 + 70 * i, 20], [80 + 70 * i, 20], [80 + 70 * i, 120], [20 + 70 * i, 120]] for i in range(4)]


def photo(folder, day, n, truth, rng):
    img = rng.integers(90, 110, (140, 310, 3), dtype=np.uint8)
    for poly, t in zip(POLYS, truth):
        if t:
            cv2.rectangle(img, (int(poly[0][0]) + 10, 35), (int(poly[1][0]) - 10, 105), (20, 20, 160), -1)
    stem = folder / f"{day}_{n:02d}_00_00"
    cv2.imwrite(str(stem) + ".jpg", img)
    spaces = "".join(
        f'<space id="{i + 1}" {"" if t is None else f"""occupied="{t}" """}><contour>'
        + "".join(f'<point x="{x}" y="{y}"/>' for x, y in p) + "</contour></space>"
        for i, (p, t) in enumerate(zip(POLYS, truth))
    )
    (stem.with_name(stem.name + ".xml")).write_text(f'<parking id="t">{spaces}</parking>')


def camera(folder, days=6, photos=24):
    rng = np.random.default_rng(0)
    for d in range(days):
        for n in range(photos):
            photo(folder, f"2026-01-{d + 1:02d}", n, rng.integers(0, 2, 4).tolist(), rng)


def test_split_keeps_days_apart_and_reuses_a_cameras_test_days():
    day = np.repeat([f"d{i}" for i in range(8)], 100)
    y, order = np.tile([0, 1], 400), np.tile(np.repeat(np.arange(25), 4), 8)
    train, select, test, by_day = a.split(y, day, order)
    assert by_day and (train.astype(int) + select + test == 1).all()
    assert not set(day[train]) & set(day[select]) and not set(day[train] ) & set(day[test])
    *_, test, _ = a.split(y, day, order, keep_test=["d2", "d5"])
    assert set(day[test]) == {"d2", "d5"}


def test_one_day_is_split_by_time_and_never_inside_an_image():
    day, order = np.array(["d"] * 1200), np.repeat(np.arange(300), 4)
    train, select, test, by_day = a.split(np.tile([0, 1], 600), day, order)
    assert not by_day
    for part in (train, select, test):
        assert not set(order[part]) & set(order[~part])


def test_split_explains_missing_variety():
    day = np.repeat(["a", "b", "c", "d"], 100)
    with pytest.raises(a.BadData, match="Not enough variety"):
        a.split(np.ones(400, int), day, np.arange(400))


def test_reading_reports_bad_input(tmp_path):
    rng = np.random.default_rng(0)
    photo(tmp_path, "2026-01-01", 1, [0, 1, None, 1], rng)
    photo(tmp_path, "2026-01-02", 1, [0, 1, 0, 1], rng)
    (tmp_path / "2026-01-02_01_00_00.jpg").write_bytes(b"not an image")
    X, y, day, _, views, problems = a.read(tmp_path, lambda m: None)
    assert X.shape == (3, 64, 64, 3) and y.tolist() == [0, 1, 1] and set(day) == {"2026-01-01"}
    assert len(views) == 1 and problems == {
        "labels without a readable photo": 1, "unlabelled bays skipped": 1}
    empty = tmp_path / "empty"
    empty.mkdir()
    cv2.imwrite(str(empty / "x.jpg"), np.zeros((9, 9, 3), np.uint8))
    with pytest.raises(a.BadData, match="none has a label file"):
        a.read(empty, lambda m: None)


def test_reading_recordings(tmp_path):
    frames = np.random.default_rng(0).integers(0, 255, (6, 140, 310, 3), dtype=np.uint8)
    out = cv2.VideoWriter(str(tmp_path / "clip.mp4"), cv2.VideoWriter_fourcc(*"mp4v"), 5, (310, 140))
    for f in frames:
        out.write(f)
    out.release()
    side = tmp_path / "clip.truth.json"
    side.write_text(json.dumps({"polys": POLYS, "truth": [[0, 1, None, 1]] * 6}))
    _, y, day, order, _, _ = a.read(tmp_path, lambda m: None)
    assert y.tolist() == [0, 1, 1] * 6 and set(day) == {"clip"} and set(order) == set(range(6))
    side.write_text(json.dumps({"polys": POLYS, "truth": [[0, 1]] * 6}))
    with pytest.raises(a.BadData, match="one label per bay"):
        a.read(tmp_path, lambda m: None)


def test_only_a_safer_and_more_accurate_model_is_installed():
    old = {"accuracy": 0.95, "missed_occupied_rate": 0.02}
    assert a.better({"accuracy": 0.97, "missed_occupied_rate": 0.02}, old)
    assert not a.better({"accuracy": 0.99, "missed_occupied_rate": 0.021}, old)
    assert not a.better(dict(old), old)


def test_training_end_to_end(tmp_path, monkeypatch):
    pytest.importorskip("torch")
    pytest.importorskip("onnx")
    import shutil

    from ecopark.ai_model import SlotClassifiers

    models = tmp_path / "models"
    shutil.copytree(a.MODELS, models, ignore=shutil.ignore_patterns("hog_svm.joblib", "demand.joblib"))
    monkeypatch.setattr(a, "MODELS", models)
    monkeypatch.setattr(a, "data_root", lambda: str(tmp_path / "data"))
    monkeypatch.setattr(a, "GENERIC", 512)
    # What the app uses now: pretend it calls every bay taken.
    monkeypatch.setattr(a, "current", lambda clf, X, polys: (np.ones(len(X), bool), None))
    before = (models / "calibration.json").read_bytes()
    source = tmp_path / "gate"
    source.mkdir()
    camera(source)
    tried = a.run(source, "gate", epochs=2, dry_run=True, log=lambda m: None)
    assert not tried["installed"] and (models / "calibration.json").read_bytes() == before
    report = a.run(source, "gate", epochs=2, log=lambda m: None)
    assert report["after"]["accuracy"] > report["before"]["accuracy"]
    assert report["installed"] == report["better"]
    if report["installed"]:
        cam, hits = SlotClassifiers(str(models)).match(POLYS)
        assert cam["camera"] == "gate" and len(hits) == 4 and cam["net"] is not None


def test_training_endpoint(monkeypatch, tmp_path):
    monkeypatch.setattr(local, "DATA", tmp_path)
    with TestClient(local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}) as c:
        assert c.get("/local/train").status_code == 403
        assert c.post("/local/train", json={"folder": "gate"}).status_code == 403
        password = next(tmp_path.glob("*-admin.txt")).read_text()
        c.post("/local/action", json=dict(action="login", email="admin", password=password))
        trainer = local.site.trainer
        trainer.folder = tmp_path / "training_data"
        (trainer.folder / "gate").mkdir(parents=True)
        assert c.get("/local/train").json()["folders"] == ["gate"]
        assert c.post("/local/train", json={"folder": "../x"}).status_code == 422
        assert c.post("/local/train", json={"folder": "missing"}).status_code == 404
        assert c.post("/local/train", json={"folder": "gate"}).is_success
        for _ in range(300):
            state = c.get("/local/train").json()
            if not state["running"]:
                break
            time.sleep(0.1)
        # An empty folder (or a machine without PyTorch) ends with a plain explanation.
        assert state["failed"] and "Cannot train" in state["log"][-1]
        local.site.trainer = None
        assert c.get("/local/train").json() == {"available": False}
        assert c.post("/local/train", json={"folder": "gate"}).status_code == 409


def test_trainer_hides_app_secrets(monkeypatch, tmp_path):
    from backend import training

    seen = {}

    class Job:
        stdout, returncode = [], 0

        def __init__(self, args, **kw):
            seen.update(kw, args=args)

        def poll(self):
            return 0

    monkeypatch.setenv("ECOPARK_DATABASE_URL", "postgresql://secret")
    monkeypatch.setattr(training.subprocess, "Popen", Job)
    (tmp_path / "training_data" / "gate").mkdir(parents=True)
    training.Trainer(tmp_path, tmp_path).start("gate")
    assert "ECOPARK_DATABASE_URL" not in seen["env"] and seen["args"][0] == sys.executable
