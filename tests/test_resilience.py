"""Failure paths a single healthy replica never exercises."""

import hashlib
import os
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import psycopg
import pytest
from fastapi.testclient import TestClient

from backend import container
from backend.postgres import Postgres
from backend.shared import decode, encode
from test_postgres import pg  # noqa: F401
from test_replicas import replica

H = {"X-Eco": "1"}
# Bundled with the repository, unlike the PKLot photographs.
RECORDING = {"action": "video", "value": "camera_demo_ufpr05_cloudy_2013-03-14.mp4"}


def admin_client(app, folder):
    c = TestClient(app.app, headers=H).__enter__()
    password = next(folder.glob("*/postgres-admin.txt")).read_text()
    assert c.post(
        "/local/action", json={"action": "login", "email": "admin", "password": password}
    ).is_success
    return c


def drop_connections():
    """Neon suspends idle compute and drops sockets."""
    with psycopg.connect(os.environ["ECOPARK_DATABASE_URL"], autocommit=True) as db:
        return db.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE application_name='EcoPark' AND datname=current_database()"
        ).fetchall()


def test_worker_and_connection_recovery(pg):
    a = replica(pg / "a")
    c = admin_client(a, pg)
    try:
        a.site.worker.kill()
        a.site.worker.wait()
        assert c.post("/local/action", json={"action": "weather", "value": "night"}).is_success
        assert c.get("/local/animation").json()["weather"] == "night"
        assert c.post("/local/source", json=RECORDING).is_success
        assert c.get("/local/state?lot=replay").json()["feed"]["clock"]

        # The app must reconnect itself, without failing the first visitor's request.
        for url in ("/local/state", "/local/state?lot=replay", "/local/frame", "/local/database"):
            assert drop_connections()
            assert c.get(url).status_code == 200, url
        # The background camera reconnects its own connection and keeps advancing.
        first = c.get("/local/state?lot=replay").json()["feed"]["clock"]
        deadline = time.time() + 8
        while c.get("/local/state?lot=replay").json()["feed"]["clock"] == first:
            assert time.time() < deadline, "camera feed froze after the connection dropped"
            time.sleep(0.3)
    finally:
        c.__exit__(None, None, None)


def test_connection_lost_mid_transaction_is_not_retried(pg):
    db = Postgres(os.environ["ECOPARK_DATABASE_URL"])
    try:
        db.executescript("CREATE TABLE t(n int)")
        with pytest.raises(psycopg.OperationalError):
            with db.transaction():
                db.execute("INSERT INTO t VALUES(1)")
                drop_connections()
                # Reconnecting here would commit the second half without the first.
                try:
                    db.execute("SELECT 1")
                except psycopg.OperationalError:
                    pass
                db.execute("INSERT INTO t VALUES(2)")
        assert db.execute("SELECT n FROM t").fetchall() == []
        with db.transaction():
            db.execute("INSERT INTO t VALUES(3)")
        assert db.execute("SELECT n FROM t").fetchall() == [{"n": 3}]
    finally:
        db.close()


def test_smoother_state_from_another_version_is_ignored(pg):
    a = replica(pg / "a")
    c = admin_client(a, pg)
    try:
        assert c.post("/local/source", json=RECORDING).is_success
        assert c.get("/local/state?lot=replay").json()["fresh"]
        with a.camera_lock, a.lock:  # as if the previous release had saved the last frame
            row = a.site.db.execute("SELECT cursor_data FROM latest_frame").fetchone()
            cursor = decode(row["cursor_data"])
            cursor["smoother"]["ema"] = cursor["smoother"].pop("count")
            a.site.db.execute("UPDATE latest_frame SET stamp=0,cursor_data=?", (encode(cursor),))
            a.site.shared.close()
        data = c.get("/local/state?lot=replay")
        assert data.status_code == 200 and data.json()["fresh"]
    finally:
        c.__exit__(None, None, None)


def test_inference_does_not_block_bookings(pg, monkeypatch):
    from ecopark.engine import Engine

    tick = Engine._tick

    def slow(self):
        time.sleep(1.5)  # CPU inference on a 1-vCPU instance with a large lot
        tick(self)

    monkeypatch.setattr(Engine, "_tick", slow)
    a = replica(pg / "a")
    c = admin_client(a, pg)
    try:
        video = "camera_demo_ufpr05_cloudy_2013-03-14.mp4"
        assert c.post("/local/source", json={"action": "video", "value": video}).is_success
        stop = threading.Event()

        codes = []

        def hammer():
            while not stop.is_set():
                codes.append(c.get("/local/frame").status_code)

        with ThreadPoolExecutor(4) as pool:
            for _ in range(4):
                pool.submit(hammer)
            time.sleep(1)
            driver = TestClient(a.app, headers=H)
            slowest = 0
            for _ in range(5):
                start = time.perf_counter()
                assert driver.get("/local/state").is_success
                slowest = max(slowest, time.perf_counter() - start)
            bay = driver.get("/local/state").json()["free"][0]
            start = time.perf_counter()
            assert driver.post("/local/action", json={"action": "reserve", "value": bay}).is_success
            slowest = max(slowest, time.perf_counter() - start)
            stop.set()
        assert slowest < 1.0, slowest
        assert codes and max(codes) < 500, sorted(set(codes))
        # Viewers get the latest finished frame without waiting for the next inference.
        start = time.perf_counter()
        assert c.get("/local/frame").content.startswith(b"\xff\xd8")
        assert time.perf_counter() - start < 1.0
        assert c.get("/local/frame").content.startswith(b"\xff\xd8")
    finally:
        c.__exit__(None, None, None)


def test_concurrent_container_startup(pg, monkeypatch):
    """Two production-mode instances migrate and rotate the admin at the same time."""
    password = secrets.token_hex(12)
    salt = secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1).hex()
    with psycopg.connect(os.environ["ECOPARK_DATABASE_URL"], autocommit=True) as db:
        db.execute("""
            CREATE SCHEMA eco_web;
            CREATE TABLE eco_web.accounts(email text,digest text,role text,name text,
              vehicle text,preference text,backup text);""")
        db.execute(
            "INSERT INTO eco_web.accounts VALUES('admin',%s,'admin','Op','','Nearest',NULL)",
            (salt + "." + digest,),
        )
    rotated = secrets.token_hex(12)
    new_salt = secrets.token_hex(16)
    verifier = hashlib.pbkdf2_hmac("sha256", rotated.encode(), new_salt.encode(), 600000).hex()
    for key in ("ECOPARK_CONTAINER", "ECOPARK_PUBLIC_URL", "ECOPARK_BACKEND_URL"):
        monkeypatch.setenv(key, "")
    monkeypatch.setenv("ECOPARK_ADMIN_ROTATION", new_salt + "." + verifier)
    container.configure()
    origin = os.environ["ECOPARK_PUBLIC_URL"]
    apps = [replica(pg / n) for n in "ab"]

    def start(app):
        return TestClient(app.app, base_url=origin, headers={**H, "Origin": origin}).__enter__()

    with ThreadPoolExecutor(2) as pool:
        clients = list(pool.map(start, apps))
    try:
        def login(c, pw):
            return c.post("/local/action", json={"action": "login", "email": "admin", "password": pw})

        assert login(clients[0], password).status_code == 401
        assert login(clients[1], rotated).is_success
        assert login(clients[0], rotated).is_success
        with psycopg.connect(os.environ["ECOPARK_DATABASE_URL"]) as db:
            assert db.execute(
                "SELECT count(*) FROM ecopark.migrations WHERE name LIKE 'admin_rotation:%%'"
            ).fetchone()[0] == 1
    finally:
        for c in clients:
            c.__exit__(None, None, None)


def test_rate_limit_keys_on_visitor_behind_proxy(monkeypatch):
    from types import SimpleNamespace

    from fastapi import HTTPException

    from backend import local

    monkeypatch.setenv("ECOPARK_CONTAINER", "1")
    local.attempts.clear()

    def request(ip):
        return SimpleNamespace(
            client=SimpleNamespace(host="10.0.0.1"), headers={"x-vercel-forwarded-for": ip}
        )

    for _ in range(15):
        local.limit(request("203.0.113.5"), "account")
    with pytest.raises(HTTPException):
        local.limit(request("203.0.113.5"), "account")
    local.limit(request("198.51.100.7"), "account")  # another visitor is unaffected

    # A full table is pruned without counting the visitor under someone else's key.
    local.attempts.clear()
    for i in range(4096):
        local.attempts[(f"stale-{i}", "account")].append(0)
    local.limit(request("203.0.113.5"), "account")
    assert list(local.attempts) == [("203.0.113.5", "account")]
    # A visitor already being tracked is still served while the table is full.
    now = time.time()
    for i in range(4095):
        local.attempts[(f"busy-{i}", "account")].append(now)
    local.limit(request("203.0.113.5"), "account")
    with pytest.raises(HTTPException):
        local.limit(request("198.51.100.7"), "account")
    local.attempts.clear()


def test_method_change_keeps_replay_position(pg):
    a = replica(pg / "a")
    c = admin_client(a, pg)
    try:
        video = "camera_demo_ufpr05_cloudy_2013-03-14.mp4"
        assert c.post("/local/source", json={"action": "video", "value": video}).is_success
        for _ in range(8):
            c.get("/local/frame")
            time.sleep(0.35)
        replay = "/local/state?lot=replay"
        before = c.get(replay).json()["feed"]["clock"]
        assert c.post(
            "/local/action", json={"action": "method", "lot": "replay", "value": "cnn"}
        ).is_success
        time.sleep(0.35)
        c.get("/local/frame")
        after = c.get(replay).json()["feed"]
        assert after["method"] == "cnn" and after["clock"] >= before, (before, after["clock"])
    finally:
        c.__exit__(None, None, None)


def test_video_swap_while_camera_runs(pg):
    # Switching recordings releases a VideoCapture the background camera may be reading.
    a = replica(pg / "a")
    c = admin_client(a, pg)
    stop, codes = threading.Event(), []

    def poll():
        while not stop.is_set():
            codes.append(c.get("/local/frame").status_code)

    t = threading.Thread(target=poll)
    t.start()
    try:
        for i in range(8):
            v = ("cam1_overhead_sunny.mp4", "cam2_left_overcast.mp4")[i % 2]
            assert c.post("/local/source", json={"action": "video", "value": v}).is_success
            time.sleep(0.7)
    finally:
        stop.set()
        t.join()
        c.__exit__(None, None, None)
    assert codes and max(codes) < 500 and codes.count(200) > 5, sorted(set(codes))


@pytest.mark.parametrize("key,allowed", [("account", 15), ("password", 15), ("backup", 15), ("scan", 120), ("reserve", 30), ("upload", 30)])
def test_everyday_actions_allow_more_than_password_attempts(key, allowed):
    from types import SimpleNamespace

    from fastapi import HTTPException

    from backend import local

    visitor = SimpleNamespace(headers={}, client=SimpleNamespace(host="203.0.113.9"))
    local.attempts.clear()
    for _ in range(allowed):
        local.limit(visitor, key)
    with pytest.raises(HTTPException) as refused:
        local.limit(visitor, key)
    assert refused.value.status_code == 429
    local.attempts.clear()


def test_replay_pace_and_unchanged_frames(pg):
    """The replay runs at about 8 fps, and a frame the viewer has is not sent or fetched again."""
    a = replica(pg / "a")
    c = admin_client(a, pg)
    try:
        assert c.post("/local/source", json=RECORDING).is_success
        first = c.get("/local/frame")
        assert first.content.startswith(b"\xff\xd8")

        seen, repeats, stamp = set(), 0, first.headers["X-Frame"]
        end = time.time() + 3
        while time.time() < end:
            r = c.get("/local/frame?after=" + stamp)
            assert r.status_code in (200, 204)
            if r.status_code == 200:
                assert r.content.startswith(b"\xff\xd8") and r.headers["X-Frame"] != stamp
                stamp = r.headers["X-Frame"]
                seen.add(stamp)
            else:
                assert not r.content and r.headers["X-Frame"] == stamp
                repeats += 1
            time.sleep(0.02)
        assert repeats and 10 < len(seen) <= 25  # 3.3 fps would give 10 at most

        # Pictures this instance made are served from memory, for both views.
        shared = a.site.shared
        assert {k: v[2][:2] for k, v in shared.shots.items()} == {False: b"\xff\xd8", True: b"\xff\xd8"}
        assert c.get("/local/frame?raw=true").content != c.get("/local/frame").content
    finally:
        c.__exit__(None, None, None)


def picture(value):
    ok, jpeg = cv2.imencode(".jpg", np.full((360, 640, 3), value, np.uint8))
    assert ok
    return {"picture": ("picture.jpg", jpeg.tobytes(), "image/jpeg")}


def test_browser_webcam(pg):
    """The browser sends pictures; no request waits on a camera only the browser can advance."""
    a = replica(pg / "a")
    c = admin_client(a, pg)
    browser = {"action": "browser", "value": ""}
    try:
        with TestClient(a.app, headers=H) as guest:
            assert guest.post("/local/webcam", files=picture(90)).status_code == 403
        assert c.post("/local/webcam", files={"picture": ("a.jpg", b"\xff\xd8no", "image/jpeg")}).status_code == 400
        assert c.post("/local/source", json=browser).status_code == 400  # nothing sent yet

        assert c.post("/local/webcam", files=picture(90)).is_success
        assert c.post("/local/source", json=browser).json() == {"lot": "live"}
        began = time.time()
        feed = c.get("/local/state?lot=live").json()["feed"]
        assert time.time() - began < 5  # used to wait 10 s for spaces nobody had marked yet
        assert feed["source"]["kind"] == "browser" and feed["frame_size"] == [640, 360]

        first = c.get("/local/frame").headers["X-Frame"]
        time.sleep(0.5)
        assert c.get("/local/frame?after=" + first).status_code == 204  # no new picture, no new frame
        assert c.post("/local/webcam", files=picture(200)).json() == {"used": True}
        end = time.time() + 5
        while (r := c.get("/local/frame?after=" + first)).status_code == 204 and time.time() < end:
            time.sleep(0.05)
        assert r.status_code == 200

        # A picture that a newer one overtook is ignored, until nothing newer has come for a while.
        def stored(value, taken):
            assert c.post("/local/webcam", files=picture(value), data={"taken": taken}).json() == {"used": True}
            return a.site.db.execute("SELECT taken FROM browser_picture").fetchone()["taken"]

        assert [stored(90, 20), stored(200, 10), stored(90, 30)] == [20, 20, 30]
        a.site.db.execute("UPDATE browser_picture SET stamp=stamp-6")
        assert stored(200, 10) == 10

        # Neon empties unlogged tables when it restarts: the admin page must still open.
        a.site.db.execute("DELETE FROM browser_picture")
        a.site.db.execute("DELETE FROM latest_frame")
        a.site.shared.close()
        assert c.get("/local/state?lot=live").is_success

        # Leaving the webcam removes its last picture.
        assert c.post("/local/webcam", files=picture(90)).is_success
        assert c.post("/local/source", json=RECORDING).is_success
        assert not a.site.db.execute("SELECT 1 FROM browser_picture").fetchall()
        assert c.post("/local/webcam", files=picture(90)).json() == {"used": False}
    finally:
        c.__exit__(None, None, None)
