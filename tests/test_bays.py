"""Bay localisation, cutouts, camera movement, layouts and datasets on scenes with known geometry."""
import io
import json
import time
import zipfile
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend import local
from ecopark import dataset, layout
from ecopark.calibrate import calibrate, calibrate_frames
from ecopark.crops import corrected, masked
from ecopark.detector import TemporalSmoother
from ecopark.layout import poly_iou, valid_quad
from ecopark.motion import SCENE_CHANGED, Guard

W, H = 1000, 640
JOB = SimpleNamespace(step=lambda p, m: None)


def ground(seed=0, level=95):
    rng = np.random.default_rng(seed)
    base = cv2.resize(rng.normal(level, 14, (40, 60)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
    base += rng.normal(0, 4, (H, W))
    img = np.repeat(np.clip(base, 0, 255).astype(np.uint8)[..., None], 3, 2)
    for _ in range(60):  # stains and drains give the camera guard something fixed to hold on to
        x, y, r = rng.integers(0, W), rng.integers(0, H), rng.integers(2, 7)
        cv2.circle(img, (int(x), int(y)), int(r), (int(rng.integers(30, 70)),) * 3, -1)
    return img


def row(x, y, n, w=80, d=150, slant=0, back=True):
    """Bays of one painted row: separators from the lane (y + d) up to the back line (y)."""
    seps = [((x + i * w + slant, y), (x + i * w, y + d)) for i in range(n + 1)]
    bays = [[a, c, e, b] for (a, b), (c, e) in zip(seps, seps[1:])]
    return seps + ([((x + slant, y), (x + n * w + slant, y))] if back else []), bays


def paint(img, lines, color=(225, 225, 225), H3=None, thick=4):
    for a, b in lines:
        p = np.float32([[a, b]])
        p = cv2.perspectiveTransform(p, H3) if H3 is not None else p
        cv2.line(img, *[tuple(int(round(v)) for v in q) for q in p[0]], color, thick, cv2.LINE_AA)
    return img


def car(img, bay, color, shrink=0.72):
    p = np.float32(bay)
    c = p.mean(0)
    cv2.fillConvexPoly(img, np.int32(c + (p - c) * shrink), color, cv2.LINE_AA)
    cv2.fillConvexPoly(img, np.int32(c + (p - c) * shrink * 0.55), tuple(int(v * 0.35) for v in color), cv2.LINE_AA)


def check(slots, bays, iou=0.8):
    """Every bay found exactly once and nothing else."""
    assert len(slots) == len(bays)
    best = [[poly_iou(s["poly"], b) for b in bays] for s in slots]
    assert sorted(int(np.argmax(r)) for r in best) == list(range(len(bays)))
    assert min(max(r) for r in best) >= iou
    assert len({s["id"] for s in slots}) == len(slots)
    assert all(valid_quad(s["poly"], (W, H)) for s in slots)


@pytest.mark.parametrize("name,slant,color,level", [
    ("straight", 0, (225, 225, 225), 95), ("angled", 70, (225, 225, 225), 95), ("yellow", 0, (60, 200, 235), 110),
    ("faded", 0, (140, 140, 140), 95), ("dark", 0, (90, 90, 90), 35)])
def test_painted_rows(name, slant, color, level):
    lines, bays = row(100, 120, 8, slant=slant)
    slots, info = calibrate(paint(ground(level=level), lines, color))
    check(slots, bays)
    assert info["slots"] == 8 and not any(s["inferred"] for s in slots)


def test_perspective_and_two_rows_with_stable_ids():
    a, bays_a = row(100, 60, 9, back=True)
    b, bays_b = row(100, 400, 9, back=True)
    P = cv2.getPerspectiveTransform(np.float32([[0, 0], [W, 0], [W, H], [0, H]]), np.float32([[220, 40], [780, 40], [990, 630], [10, 630]]))
    img = paint(ground(), a + b, H3=P)
    truth = [cv2.perspectiveTransform(np.float32([x]), P)[0].tolist() for x in bays_a + bays_b]
    slots, _ = calibrate(img)
    check(slots, truth)
    widths = [np.ptp(np.array(s["poly"])[:, 0]) for s in slots if s["id"][0] == "A"], [np.ptp(np.array(s["poly"])[:, 0]) for s in slots if s["id"][0] == "B"]
    assert np.mean(widths[0]) < 0.9 * np.mean(widths[1])  # far bays stay smaller
    assert [s["id"] for s in slots][:3] == ["A01", "A02", "A03"]
    assert calibrate(img)[0] == slots  # same picture, same bays, same IDs


def test_neighbours_share_corners_and_do_not_overlap():
    lines, _ = row(100, 120, 8)
    slots, _ = calibrate(paint(ground(), lines))
    for a, b in zip(slots, slots[1:]):
        assert np.allclose(np.array(a["poly"])[[1, 2]], np.array(b["poly"])[[0, 3]], atol=0.2)
        assert poly_iou(a["poly"], b["poly"]) < 0.03


def test_partly_and_fully_occupied():
    lines, bays = row(100, 120, 8)
    img = paint(ground(), lines)
    rng = np.random.default_rng(1)
    for i in (0, 3, 4, 7):
        car(img, bays[i], tuple(int(v) for v in rng.integers(60, 230, 3)))
    check(calibrate(img)[0], bays)
    for i in (1, 2, 5, 6):
        car(img, bays[i], tuple(int(v) for v in rng.integers(60, 230, 3)))
    check(calibrate(img)[0], bays)


def test_shadow_does_not_break_a_row():
    lines, bays = row(100, 120, 8)
    img = paint(ground(), lines).astype(np.float32)
    mask = np.ones((H, W), np.float32)
    cv2.fillConvexPoly(mask, np.int32([[0, 0], [420, 0], [620, H], [0, H]]), 0.45)
    check(calibrate((img * mask[..., None]).astype(np.uint8))[0], bays)


def test_hidden_separator_is_inferred_and_flagged():
    lines, bays = row(100, 120, 8)
    del lines[4]
    slots, _ = calibrate(paint(ground(), lines))
    check(slots, bays)
    assert sum(bool(s["inferred"]) for s in slots) == 2
    assert all(s["review"] for s in slots if s["inferred"])


def test_no_bays_without_evidence():
    assert calibrate(ground())[0] == []
    img = ground()
    for k in range(4):  # lane arrows, a crossing and parked cars are not bays
        cv2.arrowedLine(img, (100 + 220 * k, 320), (190 + 220 * k, 320), (230, 230, 230), 4)
        car(img, [[80 + 230 * k, 60], [150 + 230 * k, 60], [150 + 230 * k, 190], [80 + 230 * k, 190]], (40, 40, 200))
    assert calibrate(img)[0] == []


def test_zebra_crossing_is_not_a_row():
    lines, bays = row(100, 60, 8)
    img = paint(ground(), lines)
    for k in range(9):
        cv2.line(img, (300 + 26 * k, 480), (290 + 26 * k, 530), (225, 225, 225), 11)
    check(calibrate(img)[0], bays)


def test_several_frames_reveal_paint_behind_passing_cars():
    lines, bays = row(100, 120, 8)
    frames = []
    for k in range(6):
        img = paint(ground(), lines)
        cv2.rectangle(img, (120 + 110 * k, 90), (300 + 110 * k, 300), (30, 30, 160), -1)
        frames.append(img)
    check(calibrate_frames(frames)[0], bays)


def test_resolution_change_keeps_bays():
    lines, bays = row(100, 120, 8)
    img = paint(ground(), lines)
    big = cv2.resize(img, (W * 2, H * 2), interpolation=cv2.INTER_CUBIC)
    slots, _ = calibrate(big)
    assert len(slots) == 8
    assert min(max(poly_iou(np.array(s["poly"]) / 2, b) for b in bays) for s in slots) > 0.8


def test_invalid_polygons():
    assert valid_quad([[0, 0], [50, 0], [50, 90], [0, 90]], (100, 100))
    assert not valid_quad([[0, 0], [50, 90], [50, 0], [0, 90]])  # crossing itself
    assert not valid_quad([[0, 0], [50, 0], [50, 0], [0, 90]])
    assert not valid_quad([[0, 0], [50, 0], [500, 90], [0, 90]], (100, 100))
    assert not valid_quad([[0, 0], [float("nan"), 0], [50, 90], [0, 90]])


def test_cutout_is_upright_unmirrored_and_clean():
    img = np.zeros((H, W, 3), np.uint8)
    quad = np.float32([[300, 200], [420, 210], [470, 430], [280, 410]])
    # Known content: red, green, blue, white quarters clockwise from the top left.
    src = np.zeros((200, 100, 3), np.uint8)
    src[:100, :50], src[:100, 50:], src[100:, 50:], src[100:, :50] = (0, 0, 255), (0, 255, 0), (255, 0, 0), (255, 255, 255)
    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [100, 0], [100, 200], [0, 200]]), quad)
    img[:] = (0, 255, 255)
    warped = cv2.warpPerspective(src, M, (W, H))
    inside = cv2.warpPerspective(np.full((200, 100), 255, np.uint8), M, (W, H)) > 0
    img[inside] = warped[inside]
    for order in ([0, 1, 2, 3], [2, 3, 0, 1], [3, 2, 1, 0]):  # any click order gives the same picture
        out = corrected(img, quad[order], margin=0.05)
        h, w = out.shape[:2]
        assert h > w
        for (y, x), color in {(0.25, 0.25): (0, 0, 255), (0.25, 0.75): (0, 255, 0), (0.75, 0.75): (255, 0, 0), (0.75, 0.25): (255, 255, 255)}.items():
            assert np.abs(out[int(y * h), int(x * w)].astype(int) - color).max() < 12
        assert not (np.abs(out.astype(int) - (0, 255, 255)).max(2) < 40).any()  # nothing from outside the bay
    m = masked(img, quad)
    assert m.shape[2] == 4 and m[0, 0, 3] == 0 and m[m.shape[0] // 2, m.shape[1] // 2, 3] == 255


def test_guard_follows_shift_and_reports_new_scene():
    lines, bays = row(100, 120, 8)
    img = paint(ground(), lines)
    g = Guard(img, bays, confirm=3)
    noisy = np.clip(img.astype(int) + np.random.default_rng(3).normal(0, 6, img.shape), 0, 255).astype(np.uint8)
    assert not any(g.check(noisy) for _ in range(6))  # no jitter while nothing moved
    moved = cv2.warpAffine(img, np.float32([[1, 0, 14], [0, 1, -9]]), (W, H), borderMode=cv2.BORDER_REFLECT)
    assert [g.check(moved) for _ in range(5)] == [False, False, True, False, False]
    assert np.allclose(g.M[:, 2], [14, -9], atol=1)
    other = ground(seed=9)
    assert [g.check(other) for _ in range(3)][-1] and g.state == SCENE_CHANGED
    assert [g.check(img) for _ in range(3)][-1] and g.state != SCENE_CHANGED
    assert np.allclose(g.M, [[1, 0, 0], [0, 1, 0]], atol=0.05)


def test_passing_car_needs_confirmation():
    sm = TemporalSmoother(confirm=4)
    sm.update([0.05])
    assert [sm.update([0.95])[0] for _ in range(3)] == [0, 0, 0]
    assert sm.update([0.05]) == [0]
    assert [sm.update([0.95])[0] for _ in range(4)] == [0, 0, 0, 1]


@pytest.fixture
def layouts(monkeypatch, tmp_path):
    """Tests must never write into config/layouts."""
    real = layout.layout_file
    monkeypatch.setattr(layout, "layout_file", lambda key: str(tmp_path / "layouts" / (real(key).replace("\\", "/").split("/")[-1])))
    return tmp_path


def test_layout_round_trip_and_resolution(layouts):
    slots = layout.clean_slots([{"id": "A01", "poly": [[10, 10], [60, 10], [60, 90], [10, 90]], "confidence": 0.9, "approved": False, "junk": 1}])
    assert "junk" not in slots[0]
    assert layout.save_layout("cam", slots, [0, 50], (100, 200)) == 1
    assert layout.save_layout("cam", slots, [0, 50], (100, 200)) == 2
    assert layout.load_layout("cam", (100, 200))[0] == slots
    double, entrance = layout.load_layout("cam", (200, 400))
    assert double[0]["poly"][2] == [120, 180] and entrance == [0, 100]
    assert layout.load_layout("cam", (400, 200)) == (None, None)  # another picture
    saved = json.load(open(layout.layout_file("cam")))
    assert saved["frame_size"] == [100, 200] and saved["normalized"]["A01"][0] == [0.1, 0.05]


def clip(path, frames, fps=8):
    out = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (W, H))
    for f in frames:
        out.write(f)
    out.release()


@pytest.fixture
def lot(tmp_path, monkeypatch):
    """A 5 s clip in which the car in the first bay leaves half way through."""
    monkeypatch.setenv("ECOPARK_DATASETS", str(tmp_path / "generated"))
    lines, bays = row(100, 120, 8)
    empty = paint(ground(), lines)
    full = empty.copy()
    for i in (0, 2):
        car(full, bays[i], (60, 60, 210))
    left = empty.copy()
    car(left, bays[2], (60, 60, 210))
    clip(tmp_path / "lot.mp4", [full] * 20 + [left] * 20)
    return tmp_path, [{"id": f"A{i + 1:02d}", "poly": b} for i, b in enumerate(bays)]


def test_dataset_from_video_and_labels(lot):
    tmp, slots = lot
    made = dataset.from_video(tmp / "lot.mp4", slots, 1, JOB, classify=lambda f, s: np.linspace(0.02, 0.98, len(s)))
    m = dataset.read(made["id"])
    d = dataset.folder(made["id"])
    # Identical later frames are skipped; the bay that changed is kept twice.
    assert [s["bay_id"] for s in m["samples"]].count("A01") == 2 and len(m["samples"]) == 9 and made["skipped"] == 31
    assert not list((d / "available").iterdir()) and not list((d / "occupied").iterdir())  # predictions are not labels
    assert {s["label_source"] for s in m["samples"]} == {"predicted"} and len({s["split"] for s in m["samples"]}) == 1
    first = m["samples"][0]
    assert dataset.label(made["id"], [first["sample_id"]], "occupied") == 1
    after = dataset.read(made["id"])["samples"][0]
    assert after["human_verified"] and after["label_source"] == "human_verified" and (d / after["image"]).is_file()
    assert not (d / first["image"]).exists()
    from ecopark.training import load_generated
    X, y, g, split = load_generated()
    assert X.shape == (1, 64, 64, 3) and y.tolist() == [1]  # only the verified sample can train
    dataset.export(made["id"], tmp / "out.zip", ["coco", "yolo"])
    names = zipfile.ZipFile(tmp / "out.zip").namelist()
    for want in ("metadata.csv", "manifest.json", "layout.json", "coco.json", "yolo/data.yaml"):
        assert f"{made['id']}/{want}" in names
    with pytest.raises(ValueError):
        dataset.folder("../../config")


def test_dataset_truth_is_ground_truth(lot):
    tmp, slots = lot
    made = dataset.from_video(tmp / "lot.mp4", slots, 2, JOB, truth=lambda i: [1, 0, 1, 0, 0, 0, 0, None])
    c = made["counts"]
    assert c["occupied"] >= 2 and c["available"] >= 5 and c["unlabelled"] == 1 and c["trusted"] == c["occupied"] + c["available"]


def test_collection_formats_and_safe_zip(lot):
    tmp, _ = lot
    small = cv2.imencode(".jpg", np.random.default_rng(0).integers(0, 255, (120, 80, 3), np.uint8))[1].tobytes()
    lines, bays = row(100, 120, 8)
    scene = cv2.imencode(".jpg", paint(ground(), lines))[1].tobytes()
    xml = "<parking>" + "".join(
        f'<space id="{i}" occupied="{i % 2}"><contour>' + "".join(f'<point x="{x}" y="{y}"/>' for x, y in b) + "</contour></space>"
        for i, b in enumerate(bays[:3])) + "</parking>"
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as z:
        for name, body in {"free/a.jpg": small, "../../evil.jpg": small, "C:\\x\\b.png": small, "run.exe": b"MZ", "day/1.jpg": scene,
                           "day/1.xml": xml, "plain.jpg": scene}.items():
            z.writestr(name, body)
    target = tmp / "in" / "set"
    assert dataset.unpack(data.getvalue(), target) == 6
    assert not (tmp / "evil.jpg").exists() and not (tmp / "in/evil.jpg").exists() and not list(target.rglob("*.exe"))
    m = dataset.read(dataset.from_images(target, [], JOB)["id"])["samples"]
    truth = [s for s in m if s["label_source"] == "ground_truth"]
    assert len([s for s in truth if s["bay_id"].startswith("P")]) == 3 and any(s["label"] == "available" and s["bay_id"] == "" for s in truth)
    assert sum(s["source"] == "plain.jpg" for s in m) == 8  # no annotation: calibrated automatically


def test_bay_api(lot, layouts, monkeypatch):
    tmp, slots = lot
    monkeypatch.setattr(local, "DATA", tmp / "data")
    monkeypatch.setattr(local, "VIDEOS", tmp)
    with TestClient(local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}) as c:
        for method, url in (("get", "/local/bays"), ("post", "/local/bays/calibrate"), ("get", "/local/bays/datasets")):
            assert getattr(c, method)(url, **({"json": {}} if method == "post" else {})).status_code == 403
        c.post("/local/action", json=dict(action="login", email="admin", password=(tmp / "data/local-admin.txt").read_text()))
        assert c.get("/local/bays").status_code == 404
        assert c.post("/local/source", json=dict(action="video", value="lot.mp4")).is_success

        def job(url, body):
            j = c.post(url, json=body).json()
            for _ in range(240):
                j = c.get("/local/bays/jobs/" + j["id"]).json()
                if j["state"] not in ("queued", "running"):
                    return j
                time.sleep(0.25)
            pytest.fail(str(j))

        for _ in range(60):
            live = c.get("/local/bays").json()
            if live["slots"] and live["slots"][0]["prob"] is not None:
                break
            time.sleep(0.25)
        assert len(live["slots"]) == 8 and not any(s["approved"] for s in live["slots"])
        assert not c.get("/local/state?lot=replay").json()["free"]  # nobody is sent to unapproved bays
        assert local.site.engine.state["free"] == 0  # nor does the entry sign promise them, or call the lot full
        assert not any("full" in a["text"].lower() for a in local.site.engine.state["alerts"])
        assert c.post("/local/bays/datasets", json={"every": 1}).status_code == 400
        found = job("/local/bays/calibrate", {"frames": 4})
        assert found["state"] == "done" and len(found["result"]["slots"]) == 8 and found["result"]["source"]["fps"] == 8
        draft = [{**s, "approved": True} for s in found["result"]["slots"]]
        crossed = [{**draft[0], "poly": [draft[0]["poly"][i] for i in (0, 2, 1, 3)]}]
        assert c.post("/local/layout", json=crossed).status_code == 400
        assert c.post("/local/bays/crops", json={"bays": draft[:2]}).json()[1]["image"].startswith("data:image/jpeg")
        assert c.post("/local/layout", json=draft).is_success
        for _ in range(60):
            free = c.get("/local/state?lot=replay").json()["free"]
            if free:
                break
            time.sleep(0.25)
        assert free
        live = c.get("/local/bays").json()
        assert live["layout_version"] == 1 and all(s["approved"] for s in live["slots"])
        assert c.get("/local/bays/crop/A01?kind=masked").headers["content-type"] == "image/png"
        assert c.get("/local/bays/crop/nope").status_code == 404
        made = job("/local/bays/datasets", {"every": 1, "size": 128})
        assert made["state"] == "done", made
        name = made["result"]["id"]
        rows = c.get(f"/local/bays/datasets/{name}").json()["samples"]
        assert rows[0]["crop_width"] == 128
        assert c.post(f"/local/bays/datasets/{name}/labels", json={"samples": [rows[0]["sample_id"]], "label": "occupied"}).json() == {"changed": 1}
        assert c.get(f"/local/bays/datasets/{name}/images/{rows[0]['sample_id']}").headers["content-type"] == "image/png"
        assert zipfile.ZipFile(io.BytesIO(c.get(f"/local/bays/datasets/{name}/export?formats=coco").content)).testzip() is None
        assert c.get("/local/bays/datasets/..%2f..%2fconfig").status_code in (400, 404)
        img = cv2.imencode(".png", np.zeros((50, 50, 3), np.uint8))[1].tobytes()
        up = c.post("/local/bays/collection", files=[("files", ("a.png", img, "image/png"))])
        assert up.is_success and up.json()["files"] == 1
        assert c.post("/local/bays/collection", files=[("files", ("a.png", b"not an image", "image/png"))]).status_code == 400
        with local.lock:
            local.site.engine._tick()


def test_cloud_dashboard_has_the_same_routes(layouts, monkeypatch):
    from backend import main, settings
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    people = {"o": "owner", "s": "staff"}
    monkeypatch.setattr("backend.auth.member_for", lambda t: t in people and {
        "id": t, "email": t + "@example.com", "name": t, "role": people[t], "site_id": "s1", "token": t} or None)
    monkeypatch.setattr(main.Engine, "start", lambda self: None)
    with TestClient(main.app) as c:
        owner, staff = ({"Authorization": "Bearer " + t} for t in "os")
        assert c.get("/api/bays", headers=staff).status_code == 403
        eng = main.engine
        eng.raw = eng.sim.render(empty=True)
        live = c.get("/api/bays", headers=owner).json()
        assert len(live["slots"]) == 20 and live["frame_size"] == [960, 540]
        assert len(c.post("/api/bays/crops", headers=owner, json={}).json()) == 20
        assert c.get("/api/bays/markings", headers=owner).json()["markings"]
        good = {"id": "A01", "poly": [[10, 10], [60, 10], [60, 90], [10, 90]]}
        bad = {"id": "A02", "poly": [[10, 10], [60, 90], [60, 10], [10, 90]]}
        assert c.post("/api/layout", headers=owner, json={"slots": [good, bad]}).status_code == 400
        assert c.post("/api/layout", headers=owner, json={"slots": [good]}).is_success
