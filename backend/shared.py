"""Committed checkpoints for dashboard replicas. No connection owns a lot."""

import json
import secrets
import threading
import time
import zlib
from contextlib import contextmanager
from types import SimpleNamespace

import cv2
import numpy as np

from ecopark.camera import BrowserSource

from .preferences import Preferences
from .parking import require

# Transactions updating bookings and simulation must see the latest committed state.
# Camera inference has its own lock, so it never holds up bookings on other workers.
LOT = 728155931
CAMERA = 728155932
# Seconds per frame. Recordings play at the 8 frames per second the desktop engine uses.
PACE = {"dataset": 0.5}
VIDEO_PACE = 0.125


def encode(value):
    return zlib.compress(
        json.dumps(
            value, separators=(",", ":"), allow_nan=False, default=lambda x: x.item()
        ).encode(),
        1,
    )


def decode(blob):
    return json.loads(zlib.decompress(blob))


class Shared:
    def __init__(self, site, open_engine, camera_lock, request_lock):
        self.site, self.db, self.open_engine = site, site.db, open_engine
        self.request_lock, self.viewed, self.pump = request_lock, 0, None
        # Inference gets its own connection so it never waits on, or blocks, bookings.
        from .postgres import Postgres

        self.cam, self.camera_lock = Postgres(site.db.url), camera_lock
        self.detector = self.version = None
        self.due, self.period, self.shots = 0, None, {}
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS traffic (
                id int PRIMARY KEY, stamp float8 DEFAULT 0, checkpoint bytea);
            INSERT INTO traffic(id) VALUES (1) ON CONFLICT DO NOTHING;
            CREATE TABLE IF NOT EXISTS camera_control (
                id int PRIMARY KEY, lot text DEFAULT 'replay', version text,
                spec text, method text DEFAULT 'ensemble', layout text);
            INSERT INTO camera_control(id) VALUES (1) ON CONFLICT DO NOTHING;
            CREATE UNLOGGED TABLE IF NOT EXISTS latest_frame (
                id int PRIMARY KEY, version text, stamp float8, observation bytea,
                jpeg bytea, raw bytea, cursor_data bytea);
            CREATE UNLOGGED TABLE IF NOT EXISTS browser_picture (
                id int PRIMARY KEY, stamp float8, jpeg bytea);
            ALTER TABLE browser_picture ADD COLUMN IF NOT EXISTS taken float8 DEFAULT 0;
            CREATE TABLE IF NOT EXISTS camera_uploads (name text PRIMARY KEY, content bytea);
            CREATE TABLE IF NOT EXISTS camera_layouts (name text PRIMARY KEY, layout text);
        """)

    def acquire(self, key, wait, db=None):
        db = db or self.db
        if wait:
            db.execute("SELECT pg_advisory_xact_lock(?)", (key,))
            return True
        return db.execute(
            "SELECT pg_try_advisory_xact_lock(?) AS ok", (key,)
        ).fetchone()["ok"]

    def restore(self):
        row = self.db.execute("""
            SELECT t.stamp,t.checkpoint,p.value,c.lot,c.version,c.spec,f.observation,f.stamp AS shot
            FROM traffic t CROSS JOIN camera_control c
            LEFT JOIN preferences p ON p.id=1
            LEFT JOIN latest_frame f ON c.version=f.version AND f.id=1
            WHERE t.id=1 AND c.id=1""").fetchone()
        s = self.site
        s.config = (
            Preferences.model_validate_json(row["value"])
            if row["value"]
            else Preferences()
        )
        s.camera = row["lot"]
        s.engine = (
            SimpleNamespace(**decode(row["observation"]))
            if row["observation"]
            else None
        )
        self.connected = bool(row["version"])
        # Only the sending browser can make a newer frame, so requests must not wait for one.
        self.pushed = bool(row["spec"]) and json.loads(row["spec"])["kind"] == "browser"
        # An edit keeps the last frame visible but marks it superseded with stamp 0.
        self.superseded = row["shot"] == 0
        if row["checkpoint"]:
            state = decode(row["checkpoint"])
            s.sim, s.code, s.until, s.samples = state
        else:
            s.sim, s.code, s.until, s.samples = None, "", 0, {}
        s.fresh_at = row["stamp"]

    @contextmanager
    def transaction(self, write=False, animate=False):
        s = self.site
        with self.db.transaction():
            if write:
                self.acquire(LOT, True)
            self.restore()
            interval = 0.12 if animate else 0.55

            def due():
                return time.time() - s.fresh_at >= interval or time.time() >= s.until

            if not write and due():
                # Followers can use the previous complete frame while one request advances it.
                write = self.acquire(LOT, not s.sim or time.time() >= s.until)
                if write:
                    self.restore()
            old = s.fresh_at, s.until
            if write and due():
                s.tick()
            yield
            if write and (s.fresh_at, s.until) != old:
                self.db.execute(
                    "UPDATE traffic SET stamp=?,checkpoint=? WHERE id=1",
                    (s.fresh_at, encode([s.sim, s.code, s.until, s.samples])),
                )

    def close(self):
        # Callers hold camera_lock.
        if self.detector:
            self.detector.stop()
            self.detector = self.version = None

    def select(self, lot, spec, engine):
        version = secrets.token_hex(16) if spec else None
        name = engine.source["key"] if engine else ""
        self.db.execute(
            """UPDATE camera_control SET lot=?,version=?,spec=?,method='ensemble',
            layout=(SELECT layout FROM camera_layouts WHERE name=?) WHERE id=1""",
            (lot, version, json.dumps(spec) if spec else None, name),
        )
        self.db.execute("DELETE FROM latest_frame")
        if not spec or spec["kind"] != "browser":
            self.db.execute("DELETE FROM browser_picture")
        self.close()
        self.detector, self.version = engine, version

    def push(self, jpeg, taken):
        # Pictures can overtake each other. After a pause any picture counts: another device's clock may differ.
        self.db.execute(
            """INSERT INTO browser_picture(id,stamp,jpeg,taken) VALUES(1,?,?,?) ON CONFLICT(id)
            DO UPDATE SET stamp=excluded.stamp,jpeg=excluded.jpeg,taken=excluded.taken
            WHERE excluded.taken>=browser_picture.taken OR excluded.stamp-browser_picture.stamp>?""",
            (time.time(), jpeg, taken, BrowserSource.MAX_AGE),
        )
        row = self.db.execute("SELECT spec FROM camera_control WHERE id=1").fetchone()
        return bool(row["spec"]) and json.loads(row["spec"])["kind"] == "browser"

    def newest(self, after):
        # Callers hold camera_lock, which guards this connection.
        row = self.cam.execute(
            "SELECT stamp,jpeg FROM browser_picture WHERE id=1 AND stamp>?", (after,)
        ).fetchone()
        return row and (row["stamp"], bytes(row["jpeg"]))

    def edit(self, method=None, layout=None):
        require(self.connected, "Start a camera first.")
        version = secrets.token_hex(16)
        if layout is not None:
            name = self.site.engine.source["key"]
            self.db.execute(
                """INSERT INTO camera_layouts VALUES(?,?) ON CONFLICT(name)
                DO UPDATE SET layout=excluded.layout""",
                (name, json.dumps(layout)),
            )
        self.db.execute(
            """UPDATE camera_control SET version=?,method=COALESCE(?,method),
            layout=COALESCE(?,layout) WHERE id=1""",
            (version, method, json.dumps(layout) if layout is not None else None),
        )
        # Keep showing the last frame and replay position under the new version, due at once.
        # Smoothing and per-method counters belong to the old settings, so only the index stays.
        row = self.db.execute("SELECT cursor_data FROM latest_frame WHERE id=1").fetchone()
        if row:
            cursor = row["cursor_data"] and encode({"index": decode(row["cursor_data"])["index"]})
            self.db.execute(
                "UPDATE latest_frame SET version=?,stamp=0,cursor_data=? WHERE id=1",
                (version, cursor),
            )


    def watch(self, lot=None):
        """Keep inferring in the background while anyone views the camera, like the desktop engine."""
        self.viewed = time.time()
        if self.pump and self.pump.is_alive():
            return
        self.capture(lot)  # the first viewer after idle gets a current frame
        self.pump = threading.Thread(target=self._pump, daemon=True)
        self.pump.start()

    def _pump(self):
        # Stops 5 s after the last view; other instances skip frames this one holds the lock for.
        while self.site.running and time.time() - self.viewed < 5:
            try:
                self.due = time.time() + 0.1  # unless capture learns when the next one is due
                self.capture()
                time.sleep(max(0.005, self.due - time.time()))
            except Exception as exc:  # keep serving the last frame; retry shortly
                self.site.report("camera", exc)
                time.sleep(1)

    def capture(self, lot=None):
        # A busy local inference already produces the next frame: skip, do not queue.
        if not self.camera_lock.acquire(blocking=False):
            return
        try:
            self._capture(lot)
        finally:
            self.camera_lock.release()

    def _capture(self, lot):
        # Only one contender computes a new observation. Raw and annotated JPEGs
        # are kept with the same frame, never fetched for public dashboard reads.
        with self.cam.transaction():
            if not self.acquire(CAMERA, False, self.cam):
                return
            row = self.cam.execute("""SELECT c.*, f.stamp,f.cursor_data FROM camera_control c
                LEFT JOIN latest_frame f ON f.version=c.version AND f.id=1 WHERE c.id=1""").fetchone()
            if row["version"] != self.version:
                self.close()
            if not row["version"] or (lot and lot != row["lot"]):
                return
            spec = json.loads(row["spec"])
            interval = PACE.get(spec["kind"], VIDEO_PACE)
            started, last = time.time(), row["stamp"] or 0
            if started - last < interval:
                self.due = last + interval
                return
            if spec["kind"] == "browser" and not self.cam.execute(
                "SELECT 1 FROM browser_picture WHERE stamp>?", (started - BrowserSource.MAX_AGE,)
            ).fetchone():
                return  # nobody is sending; opening the source would fail
            if not self.detector:
                self.detector = self.open_engine(spec, row["lot"], self.cam)
                self.version = row["version"]
            e = self.detector
            if not e.clf:
                e._init_models()
                e.control({"method": row["method"]})
                if row["layout"]:
                    e.slots = json.loads(row["layout"])
                    e.layout_mode = "saved"
                    e._reset_metrics()
            cursor = decode(row["cursor_data"]) if row["cursor_data"] else {}
            if cursor:
                if "conf" in cursor:
                    e.conf = cursor["conf"]
                    # A frame saved by another release may hold a different filter's state.
                    if cursor["smoother"].keys() == vars(e.debouncer).keys():
                        vars(e.debouncer).update(cursor["smoother"])
                if spec["kind"] == "dataset":
                    e.src.i = cursor["index"]
                elif spec["kind"] == "video" and e.src.frame_idx != cursor["index"]:
                    e.src.cap.set(cv2.CAP_PROP_POS_FRAMES, cursor["index"])
                    e.src.frame_idx = cursor["index"]
            previous = e.frame_no
            e._tick()
            if e.frame_no == previous or not e.jpeg:
                return
            state = {
                key: e.state.get(key)
                for key in (
                    "fps",
                    "accuracy",
                    "frame_size",
                    "method",
                    "clock",
                    "alerts",
                    "emissions",
                    "source",
                    "entrance",
                    "meta",
                    "eligible",
                    "observed",
                    "slots",
                    "view",
                    "needs_review",
                )
            }
            # The rate achieved, not the target. A pause between viewers is not a slow frame.
            if started - last < 2:
                self.period = 0.8 * (self.period or interval) + 0.2 * (started - last)
            else:
                self.period = None
            state["fps"] = round(1 / (self.period or interval), 1)
            view = dict(
                slots=e.slots,
                source=e.source,
                paused=False,
                state=state,
                frame_size=e.frame_size,
            )
            cursor = dict(
                index=getattr(e.src, "i", getattr(e.src, "frame_idx", 0)),
                conf=e.conf,
                smoother=vars(e.debouncer),
            )
            # An operator can switch sources mid-inference. Never publish an old revision.
            raw = e.snapshot_jpeg()
            saved = self.cam.execute(
                """INSERT INTO latest_frame SELECT 1,version,?,?,?,?,?
                FROM camera_control WHERE id=1 AND version=?
                ON CONFLICT(id) DO UPDATE SET version=excluded.version,stamp=excluded.stamp,
                observation=excluded.observation,jpeg=excluded.jpeg,raw=excluded.raw,
                cursor_data=excluded.cursor_data""",
                (
                    started,
                    encode(view),
                    e.jpeg,
                    raw,
                    encode(cursor),
                    self.version,
                ),
            )
            shots = {
                False: (self.version, started, e.jpeg),
                True: (self.version, started, raw),
            }
            self.due = started + interval
        if saved.rowcount:
            self.shots = shots

    def frame(self, raw, after=0.0):
        """The newest picture and its stamp; no picture when the viewer already has it."""
        self.watch()
        version, stamp, image = self.shots.get(raw, ("", 0.0, None))
        # Read on the request connection so a running inference never delays the image.
        with self.request_lock:
            row = self.db.execute(
                """SELECT version, f.stamp, CASE
                    WHEN f.stamp=? OR (version=? AND f.stamp=?) THEN NULL
                    WHEN ? THEN f.raw ELSE f.jpeg END AS image
                FROM camera_control c JOIN latest_frame f USING(version) WHERE c.id=1""",
                (after or -1.0, version, stamp, raw),
            ).fetchone()
        require(row, "Camera loading", 404)
        if after and row["stamp"] == after:
            return after, None
        # Pictures made or already fetched here are not read from the database again.
        if row["image"]:
            image = row["image"]
            self.shots = {**self.shots, raw: (row["version"], row["stamp"], image)}
        require(image, "Camera loading", 404)
        return row["stamp"], image

    def detect(self):
        from ecopark.calibrate import calibrate

        image = cv2.imdecode(
            np.frombuffer(self.frame(True)[1], np.uint8), cv2.IMREAD_COLOR
        )
        return calibrate(image)[0]
