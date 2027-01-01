import time

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import local
from backend.parking import Parking
from test_postgres import pg  # noqa: F401


def test_priority():
    store = Parking(":memory:")
    bays = [{"id": "A", "state": "free"}, {"id": "B", "state": "occupied"}]
    store.act("live", "one", "reserve", "A", 1, ["A"], 15)
    bays[0]["state"] = "occupied"
    assert not store.sync("live", bays, 2)
    assert store.active("live")[0]["state"] == "conflict"
    store.act("live", "one", "replace", "", 3, [], 15)
    assert not store.sync("live", bays, 4)
    bays[1]["state"] = "free"
    assert not store.sync("live", bays, 5)
    assert store.active("live")[0]["state"] == "offer"
    store.act("live", "one", "accept", "B", 6, [], 15)
    assert store.active("live")[0]["expires"] == 901
    assert store.sync("live", bays, 901) == ["B"]
    assert not store.sync("live", bays, 902, False)
    with pytest.raises(HTTPException):
        store.act("live", "one", "check", "", 903, [], 15, valid_code=True)


def test_overtaken_webcam_picture_is_ignored(monkeypatch, tmp_path):
    import cv2
    import numpy as np

    monkeypatch.setattr(local, "DATA", tmp_path)
    jpeg = cv2.imencode(".jpg", np.zeros((90, 160, 3), np.uint8))[1].tobytes()
    with TestClient(local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}) as c:
        password = (tmp_path / "local-admin.txt").read_text()
        assert c.post(
            "/local/action", json=dict(action="login", email="admin", password=password)
        ).is_success

        def send(taken):
            return c.post(
                "/local/webcam",
                files={"picture": ("a.jpg", jpeg, "image/jpeg")},
                data={"taken": taken},
            )

        kept = []
        for taken in (20, 10, 30):
            assert send(taken).is_success
            kept.append(local.site.picture[2])
        assert kept == [20, 20, 30]
        assert send("nan").status_code == 422
        local.site.picture = (local.site.picture[0] - 6, *local.site.picture[1:])
        assert send(10).is_success and local.site.picture[2] == 10


def test_local_service(monkeypatch, tmp_path):
    monkeypatch.setattr(local, "DATA", tmp_path)
    with TestClient(
        local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}
    ) as c:

        def act(a, v="", **kw):
            return c.post("/local/action", json=dict(action=a, value=v, **kw))

        def snapshot():
            return c.get("/local/state").json()

        first = snapshot()["free"][0]
        assert act("reserve", first).is_success
        guest = c.cookies.get("eco")
        assert first not in snapshot()["free"]
        assert act("reset").status_code == 403
        c.cookies.clear()
        assert act("reserve", first).status_code == 409
        assert act(
            "register", email="test@test.org", name="Test", password="Testing123"
        ).is_success
        assert not snapshot()["booking"]
        assert act("reserve", snapshot()["free"][0]).is_success
        booking = snapshot()["booking"]
        key = booking["pass"]
        assert act("redeem", key).status_code == 403
        assert act("logout").is_success
        c.cookies.set("eco", guest)
        assert act("check", "wrong").status_code == 400
        code = c.get("/local/state?display=true").json()["code"]
        # The display moves on while the driver is still confirming: the scanned code holds.
        with local.lock:
            local.site.until = 0
            with local.site.store.transaction():
                local.site.tick()
            assert local.site.code != code and local.site.accepts(code, time.time())
            assert not local.site.accepts(code, time.time() + local.GRACE + 1)
            assert not local.site.accepts("", time.time())
        assert act("check", code).is_success
        assert act("check", code).status_code == 409
        c.cookies.clear()
        assert act(
            "login", email="admin", password=(tmp_path / "local-admin.txt").read_text()
        ).is_success
        wrong = act("redeem", key, lot="replay")
        assert wrong.status_code == 409 and "Demo lot" in wrong.json()["detail"]
        assert "not an EcoPark pass" in act("redeem", "nonsense").json()["detail"]
        redeemed = act("redeem", key)
        assert redeemed.is_success
        assert redeemed.json()["pass"] == {"id": booking["id"], "bay": booking["bay"]}
        assert act("redeem", key).status_code == 409
        assert act("weather", "rain").is_success
        assert c.get("/local/animation").json()["weather"] == "rain"
        assert act("reset").is_success
        assert not snapshot()["active"]
        assert c.post(
            "/local/source",
            json={
                "action": "video",
                "value": "camera_demo_ufpr05_sunny_2013-04-09.mp4",
            },
        ).is_success
        for _ in range(100):
            data = c.get("/local/state?lot=replay").json()
            if data["fresh"]:
                break
            time.sleep(0.2)
        assert data["fresh"] and len(data["bays"]) == 40
        assert data["feed"]["method"] == "ensemble"
        assert c.get("/local/frame").content[:2] == bytes([255, 216])


def test_simulated_conflict_and_departure(monkeypatch, tmp_path):
    monkeypatch.setattr(local, "DATA", tmp_path)
    with TestClient(
        local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}
    ) as c:

        def act(a, v="", **kw):
            r = c.post("/local/action", json=dict(action=a, value=v, **kw))
            assert r.is_success, r.text

        def snap():
            return c.get("/local/state").json()

        def watch(expected):
            for i in range(140):
                p = snap()["booking"]
                if (p or {}).get("state") == expected:
                    return p
                time.sleep(0.15)
            pytest.fail(f"Expected {expected}, got {p}")

        act("login", email="admin", password=(tmp_path / "local-admin.txt").read_text())
        act("speed", "3")
        time.sleep(3)
        first = snap()["free"][0]
        act("reserve", first)
        time.sleep(0.25)
        assert c.get("/local/animation").json()["metrics"]["availableSlots"] == len(
            snap()["free"]
        )
        act("bay", first)
        watch("conflict")
        act("replace")
        other = watch("offer")["bay"]
        assert other != first
        act("accept", other)
        act("check", c.get("/local/state?display=true").json()["code"])
        act("bay", other)
        watch("parked")
        act("bay", other)
        watch(None)
        assert snap()["history"][0]["state"] == "completed"


def test_separate_dashboards(monkeypatch, tmp_path):
    monkeypatch.setattr(local, "DATA", tmp_path)
    with TestClient(
        local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}
    ) as c:

        def post(a, value="", **values):
            return c.post("/local/action", json=dict(action=a, value=value, **values))

        def state():
            return c.get("/local/state").json()

        email = "attendant@example.org"
        credentials = {"email": email, "password": "Shift-user-12"}
        assert post("register", name="Attendant", **credentials).is_success
        assert "active" not in state()
        assert post("staff", "staff", email=email).status_code == 403
        assert post("logout").is_success
        assert post(
            "login", email="admin", password=(tmp_path / "local-admin.txt").read_text()
        ).is_success
        assert post("staff", "staff", email=email).is_success
        assert post("reserve", state()["free"][0]).is_success
        code = state()["booking"]["pass"]
        assert post("logout").is_success
        assert post("login", **credentials).is_success
        s = state()
        assert s["role"] == "staff" and s["active"] and "staff" not in s
        assert "pass" not in s["active"][0]
        assert c.get("/local/animation").status_code == 403
        assert c.get("/local/frame").status_code == 403
        assert post("minutes", "90").status_code == 403
        assert post("reset").status_code == 403
        assert post("redeem", code).is_success
        assert "active" not in c.get("/local/state?display=true").json()
        assert post("logout").is_success
        assert "active" not in state()


@pytest.mark.parametrize("storage", ["sqlite", "postgres"])
def test_parked_pass_survives_restart_without_locking_camera(storage, monkeypatch, tmp_path, request):
    if storage == "postgres":
        request.getfixturevalue("pg")
    monkeypatch.setattr(local, "DATA", tmp_path)

    def start():
        return TestClient(local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"})

    def source(c, action, value=""):
        return c.post("/local/source", json=dict(action=action, value=value)).status_code

    def login(c):
        password = next(tmp_path.glob("*-admin.txt")).read_text()
        c.post("/local/action", json=dict(action="login", email="admin", password=password))

    recording = ("video", "camera_demo_ufpr05_sunny_2013-04-09.mp4")
    other = ("video", "camera_demo_ufpr05_cloudy_2013-03-14.mp4")
    with start() as c:
        login(c)
        assert source(c, *recording) == 200
        with local.lock, local.site.store.transaction():
            # A bay the camera never reports, so the pass stays parked.
            local.site.db.execute(
                "INSERT INTO bookings(lot,owner,bay,state,created,expires,pass,checked) "
                "VALUES('replay','driver','gone','parked',1,2,'p',1)"
            )
    with start() as c:
        login(c)
        assert source(c, *other) == 409
        assert source(c, "disconnect") == 409
        assert source(c, *recording) == 200
        parked = c.get("/local/state?lot=replay").json()["active"]
        assert [b["state"] for b in parked] == ["parked"]
        assert c.post(
            "/local/action",
            json=dict(action="release", lot="replay", value=str(parked[0]["id"])),
        ).is_success
        assert source(c, *other) == 200


@pytest.mark.parametrize("storage", ["sqlite", "postgres"])
def test_emissions_history(storage, monkeypatch, tmp_path, request):
    if storage == "postgres":
        request.getfixturevalue("pg")
    monkeypatch.setattr(local, "DATA", tmp_path)
    with TestClient(local.app, client=("127.0.0.1", 51000), headers={"X-Eco": "1"}) as c:
        url = "/local/emissions?lot=live"
        assert c.get(url).status_code == 403
        password = next(tmp_path.glob("*-admin.txt")).read_text()
        c.post("/local/action", json=dict(action="login", email="admin", password=password))
        assert c.get(url).json()["hours"] == []
        start = (int(time.time()) // 3600 - 3) * 3600
        readings = [
            (0, 5, 10),
            (10, 7, 10),  # two arrivals at 50%
            (20, 6, 10),  # a departure
            (3000, 9, 10),  # after a gap: unknown arrival times
            (3010, 10, 10),  # one arrival at 90%
            (3020, 15, 40),  # another camera
            (-5 * 86400, 1, 10),
            (-5 * 86400 + 10, 2, 10),  # outside the default day
        ]
        with local.lock, local.site.store.transaction():
            for at, used, capacity in readings:
                local.site.db.execute(
                    "INSERT INTO samples VALUES('live',?,?,?,0)", (start + at, used, capacity)
                )
        data = c.get(url).json()
        assert [h["hour"] for h in data["hours"]] == [start // 3600]
        assert data["hours"][0]["arrivals"] == 3 and data["hours"][0]["observed"] == 30
        assert data["hours"][0]["unguided"] == pytest.approx(2 * 90 + 450)
        assert data["kgPerSecond"] > 0 and data["metres"] == 30
        shifted = c.get(url + "&offset=330").json()["hours"]
        assert [h["hour"] for h in shifted] == [start // 3600 + 5, start // 3600 + 6]
        assert sum(h["arrivals"] for h in c.get(url + "&days=7").json()["hours"]) == 4
        assert c.get(url + "&days=0").status_code == 422
        assert c.get("/local/emissions?lot=demo").json()["metres"] != 30
