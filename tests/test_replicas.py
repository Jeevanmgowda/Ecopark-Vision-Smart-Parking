"""Run independent FastAPI instances with separate locks, workers and DB connections."""

import importlib.util
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from threading import Barrier

from fastapi.testclient import TestClient
from backend import local
from backend.shared import decode, encode
from test_postgres import pg  # noqa: F401


def replica(folder):
    spec = importlib.util.spec_from_file_location("backend.replica", local.__file__)
    app = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(app)
    app.DATA = folder
    return app


def test_replicas(pg):
    headers = {"X-Eco": "1"}
    a, b = replica(pg / "a"), replica(pg / "b")
    with ExitStack() as stack, ThreadPoolExecutor(12) as workers:

        def start(app):
            return TestClient(app.app, headers=headers).__enter__()

        ca, cb = workers.map(start, (a, b))
        stack.push(ca)
        stack.push(cb)

        def post(client, action, **args):
            return client.post("/local/action", json={"action": action, **args})

        admin = next(pg.glob("*/postgres-admin.txt")).read_text()
        assert post(ca, "login", email="admin", password=admin).is_success
        cb.cookies.update(ca.cookies)
        assert cb.get("/local/state").json()["role"] == "admin"
        assert post(ca, "weather", value="rain").is_success
        assert cb.get("/local/animation").json()["weather"] == "rain"
        assert post(cb, "paused").is_success
        assert ca.get("/local/animation").json()["paused"]
        assert ca.post(
            "/local/settings", json={"name": "Replicas", "minutes": 21}
        ).is_success
        assert cb.get("/local/state").json()["defaultMinutes"] == 21
        qr = "/local/state?display=true"
        assert cb.get(qr).json()["code"] == ca.get(qr).json()["code"]
        drivers = [TestClient(x.app, headers=headers) for x in [a, b] * 5]
        for user in drivers:
            stack.callback(user.close)
        for path in ("/admin", "/display", "/staff", "/driver", "/driver/login"):
            assert ca.get(path).is_success
        bay = ca.get("/local/state").json()["free"][0]
        barrier = Barrier(len(drivers))

        def compete(client):
            barrier.wait(timeout=10)
            return post(client, "reserve", value=bay).status_code

        codes = list(workers.map(compete, drivers))
        assert sorted(codes) == [200] + [409] * 9
        assert bay not in cb.get(qr).json()["free"]
        winner = drivers[codes.index(200)]
        scanned = ca.get(qr).json()["code"]
        # The display rotates on one replica; the other still accepts the code just scanned.
        with a.lock:
            row = a.site.db.execute("SELECT checkpoint FROM traffic WHERE id=1").fetchone()
            sim, code, _, samples = decode(row["checkpoint"])
            a.site.db.execute("UPDATE traffic SET checkpoint=? WHERE id=1",
                              (encode([sim, code, time.time() - 1, samples]),))
        assert cb.get(qr).json()["code"] != scanned
        assert post(winner, "check", value=scanned).is_success
        assert cb.get("/local/state").json()["active"][0]["state"] == "checked"
        assert ca.post(
            "/local/source",
            json={
                "action": "video",
                "value": "camera_demo_ufpr05_cloudy_2013-03-14.mp4",
            },
        ).is_success
        replay = "/local/state?lot=replay"
        assert len(cb.get(replay).json()["bays"]) == 40
        assert ca.get("/local/frame").content.startswith(b"\xff\xd8")
        assert drivers[0].get("/local/frame").status_code == 403
        assert post(cb, "method", lot="replay", value="threshold").is_success
        assert ca.get(replay).json()["feed"]["method"] == "threshold"
        assert cb.get(replay).json()["fresh"]
        assert cb.post("/local/source", json={"action": "disconnect"}).is_success
        assert not ca.get(replay).json()["fresh"]
        assert ca.get("/local/frame").status_code == 404
        if (local.ROOT / "data/PKLot").exists():
            assert ca.post(
                "/local/source", json={"action": "dataset", "value": "UFPR04"}
            ).is_success
            first = cb.get(replay).json()["feed"]["clock"]
            # The background camera advances the shared replay for both instances.
            deadline = time.time() + 5
            while ca.get(replay).json()["feed"]["clock"] == first and time.time() < deadline:
                time.sleep(0.2)
            assert ca.get(replay).json()["feed"]["clock"] != first
            assert cb.get("/local/frame").content.startswith(b"\xff\xd8")
        assert post(cb, "logout").is_success
        assert ca.get("/local/state").json()["role"] == "guest"
