"""Desktop dashboards with offline SQLite or shared PostgreSQL state."""

import csv
import io
import json
import math
import os
import secrets
import shutil
import sqlite3
import subprocess
import threading
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import cv2
import joblib
import numpy as np
import psycopg
from fastapi import FastAPI, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ecopark import load_config, path
from ecopark.camera import BrowserSource
from ecopark.emissions import EmissionsModel
from ecopark.engine import Engine
from ecopark.layout import centroid
from ecopark.storage import Store

from . import environment, monitor, twofactor
from . import preferences as prefs
from .bays import Bay, Host, bay_routes, check_layout, classifier_for
from .shared import Shared
from .parking import ACTIVE, Parking, require
from .postgres import configured_url
from .security import browser_headers, cache_policy, camera_url, session_key, video_signature
from .training import Trainer

ROOT = Path(path())
DATA = Path(os.environ.get("ECOPARK_RUNTIME_DIR", ROOT / "data"))
MODELS = ROOT / "models/camera_real"
VIDEOS = ROOT / "uploads"
DIST = ROOT / "frontend/dist"
lock = threading.RLock()
attempts = defaultdict(deque)
# Seconds an entrance code still works after the display moved on: time to walk through
# scanning it, choosing a space and confirming.
GRACE = 120
# Requests a minute from one address, counted by each instance. Sign-in and password
# attempts are counted in the database instead, across all instances: see throttle.
LIMITS = {"scan": 120, "reserve": 30, "upload": 30, "report": 10}
# The hosting proxy rejects request bodies over 4.5 MB before they reach the app.
HOSTED = os.getenv("ECOPARK_CONTAINER") == "1"
UPLOAD_LIMIT = 4_000_000 if HOSTED else 250_000_000
PICTURE_LIMIT = 1_000_000
NO_HARDWARE = "The online server has no camera of its own. Choose “Webcam (this device)” instead."


class Lot:
    def __init__(self):
        self.flags = environment.flags()
        DATA.mkdir(exist_ok=True)
        VIDEOS.mkdir(exist_ok=True)
        cv2.setNumThreads(3)
        self.pg = os.getenv("ECOPARK_STORAGE", "sqlite") == "postgres"
        self.cookie = "eco_pg" if self.pg else "eco"
        self.store = (
            Parking(postgres_url=configured_url())
            if self.pg
            else Parking(DATA / "local.sqlite")
        )
        self.holds = []
        self.config = prefs.initialize(self.store)
        self.db = self.store.db
        self.rows = self.store.rows
        with self.store.transaction():
            self.db.execute("DELETE FROM tokens WHERE expiry<=?", (time.time(),))
            for row in self.rows(
                "SELECT token FROM tokens WHERE token NOT LIKE ?", "sha256:%"
            ):
                self.db.execute(
                    "UPDATE tokens SET token=? WHERE token=?",
                    (session_key(row["token"]), row["token"]),
                )
        if self.pg and os.getenv("ECOPARK_CONTAINER") == "1":
            from .container import import_accounts, rotate_admin

            with self.db.transaction(schema=True):
                import_accounts(self.store)
                rotate_admin(self.store)
            self.config = prefs.initialize(self.store)
            self.cookie = "__Host-ecopark"
        else:
            password = secrets.token_urlsafe(12)
            with (
                self.db.transaction(schema=True)
                if self.pg
                else self.store.transaction()
            ):
                if not self.rows("SELECT 1 FROM accounts WHERE role='admin'"):
                    self.store.account("admin", password, "Lot manager", "admin")
                    (
                        DATA / ("postgres-admin.txt" if self.pg else "local-admin.txt")
                    ).write_text(password)
                if os.getenv("VERCEL_ENV") == "preview":
                    from .container import rotate_admin

                    rotate_admin(self.store)
        self.metrics = json.loads((MODELS / "metrics.json").read_text())
        self.demand = (
            joblib.load(MODELS / "demand.joblib")
            if (MODELS / "demand.joblib").exists()
            else {}
        )
        self.sim = None
        self.engine = self.picture = None
        self.camera = "replay"
        self.fresh_at = 0
        self.code = ""
        self.until = 0

        self.samples = {}
        self.spawn()
        self.running = True
        self.shared = Shared(self, open_engine, camera_lock, lock) if self.pg else None
        self.thread = None
        self.arrivals = {}
        self.changes = 0
        self.public = {}  # what signed-out visitors see: {(lot, display): (time, JSON)}
        if self.shared:
            self.db.lock_down()
            return
        with self.store.transaction():
            self.tick()
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def report(self, source, exc):
        """Log a failure and add it to the administrator's list, if the database answers."""
        kind, place = type(exc).__name__, monitor.where(exc)
        key = ""
        try:
            with lock:
                key = monitor.record(self.store, source, kind, place)
        except (psycopg.Error, sqlite3.Error, RuntimeError):
            pass  # still in the log below
        monitor.log("error", "error", source=source, kind=kind, place=place, ref=key)
        return key

    def spawn(self):
        self.worker = subprocess.Popen(
            ["node", str(ROOT / "frontend/src/parking/worker.mjs")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf8",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    def simulate(self, message):
        for attempt in (0, 1):
            try:
                self.worker.stdin.write(message)
                self.worker.stdin.flush()
                line = self.worker.stdout.readline()
                if line:
                    return json.loads(line)
            except (OSError, ValueError):
                if attempt:
                    raise
            if attempt:
                raise RuntimeError("Simulation worker stopped")
            # A crashed worker restarts from the shared checkpoint (or fresh offline).
            self.worker.kill()
            for pipe in (self.worker.stdin, self.worker.stdout):
                try:
                    pipe.close()
                except OSError:  # unflushed input to the dead worker
                    pass
            self.worker.wait()
            self.spawn()

    def transaction(self, write=False, animate=False):
        if self.shared:
            return self.shared.transaction(write, animate)
        return self.store.transaction()

    def loop(self):
        while self.running:
            with lock:
                if not self.running:
                    break
                if time.time() - self.last_sync >= 0.3:
                    with self.store.transaction():
                        self.tick(sync=True)
                else:
                    self.tick(sync=False)
            time.sleep(0.055)

    def accepts(self, code, now):
        """The code on the entrance display, or one it showed within the last GRACE seconds."""
        shown = [*self.samples.get("codes", []), [self.code, self.until]]
        return bool(code) and any(code == c and now < until + GRACE for c, until in shown)

    def tick(self, action="", value=None, sync=True):
        now = time.time()
        if now >= self.until:
            if self.code:
                # Kept in samples, which every replica shares and older releases ignore.
                past = [c for c in self.samples.get("codes", []) if now < c[1] + GRACE]
                self.samples["codes"] = [*past, [self.code, self.until or now]]
            self.code = f"{secrets.randbelow(1000000):06d}"
            self.until = now + self.config.rotation
        if sync:
            bookings = self.rows(
                f"SELECT * FROM bookings WHERE state IN {ACTIVE} ORDER BY id"
            )
            self.holds = [b["bay"] for b in bookings if b["lot"] == "demo"]
        self.sim = self.simulate(
            json.dumps(
                {
                    "action": action,
                    "value": value,
                    "holds": self.holds,
                    **(
                        {
                            "checkpoint": self.sim,
                            "elapsed": max(0, now - self.fresh_at) if self.sim else 0,
                        }
                        if self.shared
                        else {}
                    ),
                }
            )
            + "\n"
        )
        self.fresh_at = now
        if not sync:
            return
        self.last_sync = now
        for lot in ["demo", "live", "replay"]:
            bays, fresh = self.bays(lot)
            free = self.store.sync(
                lot, bays, now, fresh, [b for b in bookings if b["lot"] == lot]
            )
            if fresh and now - self.samples.get(lot, 0) >= 10:
                self.samples[lot] = now
                self.db.execute(
                    "INSERT INTO samples VALUES(?,?,?,?,?) ON CONFLICT(lot,ts) DO UPDATE SET used=excluded.used,capacity=excluded.capacity,free=excluded.free",
                    (
                        lot,
                        int(now),
                        sum(b["state"] == "occupied" for b in bays),
                        len(bays),
                        len(free),
                    ),
                )

    def bays(self, lot):
        if lot == "demo":
            result = []
            for s in self.sim["slots"]:
                state = (
                    "occupied"
                    if s["state"] == "occupied"
                    else (
                        "moving"
                        if s["state"] == "verifying"
                        or s["occupyingVehicleId"]
                        or s["reservedByVehicleId"] not in (None, "hold")
                        else "free"
                    )
                )
                result.append(
                    {
                        "id": s["id"],
                        "state": state,
                        "distance": s["distanceMeters"],
                        "x": s["cx"] / 960,
                        "y": s["cy"] / 580,
                        "aisle": s["aisleY"] / 580,
                    }
                )
            return sorted(
                result, key=lambda b: b["distance"]
            ), time.time() - self.fresh_at < 4
        e = self.engine
        if not e or lot != self.camera or not e.state:
            return [], False
        state = e.state
        if state["source"] != e.source or len(e.slots) != len(state["slots"]):
            return [], False
        w, h = state["frame_size"]
        result = []
        for obs, s in zip(state["slots"], e.slots):
            cx, cy = centroid(s["poly"])
            availability = (
                "uncertain"
                if obs.get("status") == "uncertain"
                else "occupied"
                if obs["occupied"]
                else "review"
                if not obs.get("approved", True)
                else (
                    "blocked"
                    if obs["type"] != "standard"
                    else "free"
                    if obs["id"] in state["eligible"]
                    else "moving"
                )
            )
            result.append(
                {
                    "id": obs["id"],
                    "x": cx / w,
                    "y": cy / h,
                    "state": availability,
                    "distance": math.dist([cx, cy], state["entrance"]),
                }
            )
        return sorted(result, key=lambda b: b["distance"]), bool(
            result
            and not e.paused
            and time.time() - state["observed"] < self.config.staleSeconds
        )

    def snapshot(self, lot, owner, role, now, readonly=False):
        bays, fresh = self.bays(lot)
        active = self.store.active(lot)
        if readonly and self.shared:
            taken = {b["bay"] for b in active}
            free = [
                b["id"]
                for b in bays
                if fresh and b["state"] == "free" and b["id"] not in taken
            ]
        else:
            free = self.store.sync(lot, bays, now, fresh, active)
        if lot == "demo":
            self.holds = [b["bay"] for b in active]
        reserved = {x["bay"] for x in active}
        for s in bays:
            if not fresh:
                s["state"] = "offline"
            elif s["id"] in reserved and s["state"] != "occupied":
                s["state"] = "held"
        mine = next((b for b in active if b["owner"] == owner), None)
        queries = {"settings": ("SELECT minutes FROM settings",)}
        if owner:
            queries["history"] = (
                "SELECT id,bay,state,created FROM bookings WHERE owner=? AND lot=? ORDER BY id DESC LIMIT 12",
                owner,
                lot,
            )
            queries["profile"] = (
                """SELECT name,email,vehicle,preference,(SELECT COUNT(*) FROM second_factor f
                WHERE f.email=accounts.email AND active=1) AS factor FROM accounts WHERE email=?""",
                owner,
            )
        if role in ("admin", "staff"):
            queries["stats"] = (
                "SELECT ts,used,capacity,free FROM samples WHERE lot=? ORDER BY ts DESC LIMIT 180",
                lot,
            )
            queries["events"] = (
                "SELECT ts,note FROM events WHERE lot=? ORDER BY id DESC LIMIT 40",
                lot,
            )
        if role == "admin":
            queries["staff"] = (
                "SELECT name,email,role FROM accounts WHERE role!='admin'",
            )
        if self.pg:
            # Send independent dashboard queries in one network round trip.
            with self.db.conn.pipeline():
                cursors = {
                    key: self.db.execute(sql, args)
                    for key, (sql, *args) in queries.items()
                }
            records = {key: cursor.fetchall() for key, cursor in cursors.items()}
        else:
            records = {key: self.rows(*args) for key, args in queries.items()}
        minutes = records["settings"][0]["minutes"]
        used = sum(s["state"] == "occupied" for s in bays)
        result = {
            "postgres": self.pg,
            "bays": bays,
            "free": free,
            "used": used,
            "now": now,
            "fresh": fresh,
            "booking": mine,
            "minutes": self.config.demoMinutes if lot == "demo" else minutes,
            "config": self.config.model_dump(),
            "defaultMinutes": minutes,
            "lot": lot,
            "role": role,
            "history": records.get("history", []),
            "flags": self.flags,
        }
        if role in ("admin", "staff"):
            result.update(
                active=[
                    {k: b[k] for k in ("id", "state", "bay", "expires", "checked")}
                    for b in active
                ],
                events=records["events"],
                stats=records["stats"][::-1],
            )
        if role == "admin":
            result.update(
                models=self.metrics["models"],
                videos=sorted(
                    p.name
                    for p in VIDEOS.iterdir()
                    if p.suffix.lower() in (".mp4", ".mov", ".mkv", ".webm", ".avi")
                ),
                camera=self.camera,
                staff=records["staff"],
                uploadLimit=UPLOAD_LIMIT,
            )
            if self.shared:
                result["videos"] = sorted(
                    set(result["videos"])
                    | {r["name"] for r in self.rows("SELECT name FROM camera_uploads")}
                )
            if self.engine and lot == self.camera:
                state = self.engine.state
                result["feed"] = {
                    k: state.get(k)
                    for k in (
                        "fps",
                        "accuracy",
                        "frame_size",
                        "method",
                        "clock",
                        "alerts",
                        "emissions",
                        "source",
                        "entrance",
                        "view",
                        "needs_review",
                    )
                }
                result["layout"] = self.engine.slots
        result["profile"] = next(iter(records.get("profile", [])), None)
        if fresh:
            # Persistence forecast until enough local evidence supports a learned model.
            result["forecast"] = [len(free)] * 3
            if lot == "replay" and self.engine:
                src = self.engine.state
                meta = src.get("meta", {})
                name = (
                    meta.get("lot")
                    or src["source"]["key"].removeprefix("pklot_").upper()
                )
                model = self.demand.get((name, 60))
                try:
                    ts = datetime.strptime(meta.get("file", ""), "%Y-%m-%d_%H_%M_%S")
                except ValueError:
                    ts = None
                if ts and model and len(bays) == {"PUCPR": 100, "UFPR05": 40}.get(name):
                    physical = len(bays) - used
                    predicted = round(
                        model.predict(
                            [[ts.hour + ts.minute / 60, ts.weekday(), physical]]
                        )[0]
                    )
                    result["forecast"][2] = max(
                        0, min(len(bays), predicted - physical + len(free))
                    )
                    result["forecastModel"] = name
        return result


@asynccontextmanager
async def lifespan(app):
    global site

    environment.validate()
    app.state.public_url = os.getenv("ECOPARK_PUBLIC_URL", "").rstrip("/")
    backend = (
        os.getenv("ECOPARK_BACKEND_URL", "").rstrip("/")
        if app.state.public_url.startswith("https://")
        else ""
    )
    app.state.hosts = {
        urlsplit(origin).netloc for origin in (app.state.public_url, backend) if origin
    }
    site = Lot()
    # The hosted container is short-lived and its models are baked in, so only the desktop app trains.
    site.trainer = None if os.getenv("ECOPARK_CONTAINER") == "1" else Trainer(ROOT, DATA)
    try:
        yield
    finally:
        if site.trainer:
            site.trainer.stop()
        site.running = False
        if site.thread:
            site.thread.join(timeout=3)
        with lock:
            try:
                # EOF lets the worker finish normally and drains both pipes.
                site.worker.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                site.worker.kill()
                site.worker.communicate(timeout=15)
            finally:
                site.db.close()
        if site.shared:
            with camera_lock:
                site.shared.close()
            site.shared.cam.close()
        elif site.engine:
            site.engine.stop()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)
site = None


def identity(request):
    token = session_key(request.cookies.get(site.cookie, ""))
    if site.cookie not in request.cookies:
        return "", "guest"
    rows = site.rows(
        "SELECT owner,role FROM tokens LEFT JOIN accounts ON owner=email WHERE token=? AND expiry>?",
        token,
        time.time(),
    )
    return (rows[0]["owner"], rows[0]["role"] or "guest") if rows else ("", "guest")


def gate(request, roles=("admin",)):
    owner, role = identity(request)
    require(role in roles, "Sign in with a permitted account.", 403)
    return owner, role


def issue(response, owner):
    token = secrets.token_urlsafe(32)
    site.db.execute(
        "INSERT INTO tokens VALUES(?,?,?)",
        (session_key(token), owner, time.time() + 86400 * 7),
    )
    response.set_cookie(
        site.cookie,
        token,
        secure=app.state.public_url.startswith("https://"),
        httponly=True,
        samesite="strict",
        max_age=86400 * 7,
    )


def client(request):
    # Behind Vercel every socket peer is the proxy; it overwrites x-real-ip with the visitor.
    if os.getenv("ECOPARK_CONTAINER") == "1":
        headers = request.headers
        forwarded = headers.get("x-vercel-forwarded-for") or headers.get("x-real-ip")
        return (forwarded or request.client.host).split(",")[0].strip()
    return request.client.host


def throttle(request, key):
    with lock:
        prefs.throttle(site.store, f"{key}|{client(request)}", 15, 60)


def limit(request, key):
    now = time.time()
    address = client(request)
    if len(attempts) >= 4096:
        for old in list(attempts):
            if not attempts[old] or now - attempts[old][-1] > 60:
                del attempts[old]
        require(
            (address, key) in attempts or len(attempts) < 4096,
            "Try again later.",
            429,
        )
    q = attempts[(address, key)]
    while q and now - q[0] > 60:
        q.popleft()
    require(len(q) < LIMITS.get(key, 15), "Try again in a minute.", 429)
    q.append(now)


@app.exception_handler(psycopg.Error)
async def database_unavailable(request, exc):
    return Response(
        '{"detail":"PostgreSQL unavailable. Check the connection and refresh before retrying."}',
        503,
        media_type="application/json",
        headers={"Retry-After": "2"},
    )


@app.middleware("http")
async def protect(request, call_next):
    expected = request.app.state.public_url.rstrip("/")
    if expected and request.headers.get("host") not in request.app.state.hosts:
        return Response(status_code=400)
    if request.method == "POST":
        origin = request.headers.get("origin")
        if request.headers.get("X-Eco") != "1" or (
            origin and origin != (expected or str(request.base_url).rstrip("/"))
        ):
            return Response(status_code=403)
        length = request.headers.get("content-length", "")
        if (
            not length.isdecimal()
            or len(length) > 10
            or "transfer-encoding" in request.headers
        ):
            return Response(status_code=411)
        upload_path = request.url.path in ("/local/upload", "/local/bays/collection")
        most = {
            "/local/upload": UPLOAD_LIMIT + 65_536,
            "/local/bays/collection": UPLOAD_LIMIT + 65_536,
            "/local/webcam": PICTURE_LIMIT + 4096,
        }
        if int(length) > most.get(request.url.path, 131072):
            return Response(status_code=413)
        if upload_path:

            def authorize_upload():
                with lock:
                    gate(request)
                    limit(request, "upload")

            from starlette.concurrency import run_in_threadpool

            try:
                await run_in_threadpool(authorize_upload)
            except HTTPException as exc:
                return Response(status_code=exc.status_code)
    started = time.perf_counter()
    try:
        result = await call_next(request)
    except Exception as exc:  # anything a route did not expect
        from starlette.concurrency import run_in_threadpool

        key = await run_in_threadpool(site.report, "server", exc)
        note = f" It was recorded as {key}." if key else ""
        result = Response(
            json.dumps({"detail": "Something went wrong on the server." + note}),
            500,
            media_type="application/json",
        )
    took = round(1000 * (time.perf_counter() - started))
    if result.status_code >= 500 or took > 5000:
        monitor.log(
            "request", "warning", method=request.method, path=request.url.path[:80],
            status=result.status_code, ms=took,
        )
    if request.method == "POST" and request.url.path not in ("/local/webcam", "/local/errors"):
        site.changes += 1
        site.public.clear()
    result.headers["Cache-Control"] = cache_policy(request.url.path, result.status_code)
    return browser_headers(result)


@app.get("/local/health")
def health():
    """The process answers. Touches nothing else, so a database outage never restarts it."""
    return {"status": "ok", "release": os.getenv("VERCEL_GIT_COMMIT_SHA", "")[:7]}


@app.get("/local/ready")
def ready():
    """Able to serve visitors: database, simulator and models."""
    checks = {"database": False, "simulator": False, "models": bool(site.metrics)}
    if lock.acquire(timeout=5):
        try:
            checks["simulator"] = site.worker.poll() is None
            checks["database"] = bool(site.rows("SELECT 1 AS ok"))
        except (psycopg.Error, sqlite3.Error):
            pass
        finally:
            lock.release()
    good = all(checks.values())
    return Response(
        json.dumps({"ready": good, **checks}), 200 if good else 503, media_type="application/json"
    )


class Report(BaseModel):
    model_config = {"extra": "forbid"}
    kind: str = Field(max_length=60)
    place: str = Field("", max_length=120)
    message: str = Field("", max_length=400)


@app.post("/local/errors")
def browser_error(request: Request, body: Report):
    require(site.flags["error_reports"], "Error reports are off.", 404)
    with lock:
        limit(request, "report")
        key = monitor.record(site.store, "browser", body.kind, body.place, body.message)
    monitor.log("error", "error", source="browser", kind=monitor.clean(body.kind, 60), ref=key)
    return {"ref": key}


@app.get("/local/errors")
def errors(request: Request):
    with lock:
        gate(request)
        return monitor.recent(site.store)


@app.get("/local/state")
def state(request: Request, lot: str = "demo", display: bool = False):
    require(lot in ("demo", "live", "replay"), "Unknown lot", 404)
    camera = site.shared and lot != "demo"
    if camera:
        site.shared.watch(lot)
    # Everyone without a session sees the same thing, so requests within a moment share it.
    anonymous = site.cookie not in request.cookies and not (
        display and not app.state.public_url.startswith("https://")
    )
    if anonymous:
        made, body = site.public.get((lot, display), (0, b""))
        if time.time() - made < 0.25:
            return Response(body, media_type="application/json")
    changes = site.changes

    def read():
        with lock, site.transaction():
            user = ("", "guest") if display else identity(request)
            data = site.snapshot(lot, *user, time.time(), readonly=True)
            waiting = camera and not site.shared.pushed and (
                site.shared.superseded
                or not site.engine
                or time.time() - site.engine.state["observed"] >= site.config.staleSeconds
            )
            return data, camera and site.shared.connected and site.camera == lot and waiting

    data, stale = read()
    deadline = time.time() + 10
    while stale and time.time() < deadline:
        # A camera runs but has no current frame (just started or just edited): wait for
        # one, computed here or by whichever instance holds the shared camera lock.
        with camera_lock:
            site.shared._capture(lot)
        data, stale = read()
        if stale:
            time.sleep(0.1)
    with lock:
        if display:
            data = {
                k: data[k]
                for k in ("bays", "free", "now", "fresh", "used", "lot", "config")
            }
            if (
                not app.state.public_url.startswith("https://")
                and request.client.host in ("127.0.0.1", "::1")
            ) or identity(request)[1] in (
                "admin",
                "staff",
            ):
                data.update(
                    code=site.code, until=site.until, base=request.app.state.public_url
                )
        if anonymous and not stale:
            body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
            if changes == site.changes:  # nobody changed anything meanwhile
                site.public[lot, display] = time.time(), body
            return Response(body, media_type="application/json")
        return data


class Action(BaseModel):
    model_config = {"extra": "forbid"}
    action: str = Field(max_length=40)
    lot: str = "demo"
    code: str = Field("", max_length=128)
    value: str = Field("", max_length=512)
    name: str = Field("", max_length=64)
    email: str = Field("", max_length=120)
    password: str = Field("", max_length=128)
    vehicle: str = Field("", max_length=32)
    preference: str = Field("Nearest", max_length=40)


def password_matches(email, password):
    """Hashing is slow on purpose, so it must not hold up everyone else's requests."""
    with lock:
        user = site.rows("SELECT salt,digest FROM accounts WHERE email=?", email)
    candidate = site.store.digest(password, user[0]["salt"] if user else "0" * 32)
    return user[0]["digest"] if user and secrets.compare_digest(user[0]["digest"], candidate) else ""


@app.post("/local/action")
def action(body: Action, request: Request, response: Response):
    proven = ""
    if body.action in ("login", "register", "joinAdmin"):
        throttle(request, "account")
        if body.action == "login":
            email = body.email.lower().strip()
            proven = password_matches(email, body.password)
            if proven and body.code:
                # Only someone with the password gets here, so this cannot lock others out.
                with lock:
                    prefs.throttle(site.store, "code|" + email, 10, 900)
            if not proven:
                monitor.log("sign_in_refused", "warning")
    with (
        lock,
        (
            site.store.transaction()
            if body.action
            in ("login", "logout", "profile", "register", "joinAdmin", "staff")
            else site.transaction(write=True)
        ),
    ):
        now = time.time()
        owner, role = identity(request)
        a, v, lot = body.action, body.value, body.lot
        require(lot in ("demo", "live", "replay"), "Invalid lot", 400)
        email = body.email.lower().strip()
        if a in ("login", "register", "joinAdmin"):
            if a == "joinAdmin":
                prefs.join_admin(
                    site.store, email, body.code, body.password, body.name.strip()
                )
            elif a == "register":
                require(site.flags["registration"], "New accounts are paused.", 403)
                site.store.account(email, body.password, body.name.strip())
            else:
                # The digest must still be the one that was checked, not a newer password's.
                require(
                    proven
                    and site.rows(
                        "SELECT 1 FROM accounts WHERE email=? AND digest=?", email, proven
                    ),
                    "Invalid account or password.",
                    401,
                )
                if twofactor.active(site.store, email):
                    require(body.code, "Enter the 6-digit code from your authenticator app.", 428)
                    twofactor.check(site.store, email, body.code)
            if role == "guest" and owner.startswith("guest-"):
                try:
                    site.db.execute(
                        "UPDATE bookings SET owner=? WHERE owner=?", (email, owner)
                    )
                except sqlite3.IntegrityError:
                    raise HTTPException(
                        409, "Finish your guest reservation before signing in."
                    )
            site.db.execute(
                "DELETE FROM tokens WHERE token=? OR expiry<=?",
                (session_key(request.cookies.get(site.cookie, "")), now),
            )
            issue(response, email)
        elif a == "logout":
            site.db.execute(
                "DELETE FROM tokens WHERE token=?",
                (session_key(request.cookies.get(site.cookie, "")),),
            )
            response.delete_cookie(
                site.cookie, secure=site.cookie.startswith("__Host-")
            )
        elif a == "profile":
            gate(request, ("driver", "staff", "admin"))
            site.db.execute(
                "UPDATE accounts SET name=?,vehicle=?,preference=? WHERE email=?",
                (body.name, body.vehicle, body.preference, owner),
            )
        elif a in (
            "reserve",
            "cancel",
            "replace",
            "accept",
            "check",
            "redeem",
            "release",
        ):
            if a == "reserve":
                limit(request, "reserve")
                require(
                    site.config.accepting,
                    "The administrator has paused new reservations.",
                )
                require(
                    role != "guest" or site.config.guests, "Sign in before reserving."
                )
            if a == "reserve" and not owner:
                owner = "guest-" + secrets.token_hex(18)
                issue(response, owner)
            require(owner, "This pass is no longer on this device.", 403)
            if a in ("redeem", "check"):
                limit(request, "scan")
            data = site.snapshot(lot, owner, role, now)
            if a == "redeem" and role in ("admin", "staff"):
                site.store.identify(lot, v)
            require(data["fresh"] or a in ("cancel", "release"), "Feed unavailable.")
            checked = site.store.act(
                lot,
                owner,
                a,
                v,
                now,
                data["free"],
                data["minutes"],
                role in ("admin", "staff"),
                site.accepts(v, now),
            )
            site.snapshot(lot, owner, role, now)
            if checked:
                return {"ok": True, "pass": checked}
        else:
            gate(request)
            if a == "minutes":
                require(
                    v.isascii() and v.isdigit() and 1 <= int(v[:4]) <= 120,
                    "Choose 1–120 minutes.",
                )
                site.db.execute("UPDATE settings SET minutes=?", (int(v),))
            elif a == "staff":
                require(v in ("driver", "staff"), "Invalid role")
                updated = site.db.execute(
                    "UPDATE accounts SET role=? WHERE email=? AND role!='admin' AND role<>?",
                    (v, email, v),
                )
                if updated.rowcount:
                    site.db.execute("DELETE FROM tokens WHERE owner=?", (email,))
                    site.db.execute("DELETE FROM recovery WHERE email=?", (email,))
            elif a == "method":
                require(
                    (site.shared.connected if site.shared else site.engine)
                    and v in ("ensemble", "cnn", "hog_svm", "threshold"),
                    "Start a camera first.",
                )
                if site.shared:
                    site.shared.edit(method=v)
                else:
                    site.engine.control({"method": v})
            else:
                require(lot == "demo", "Simulator only", 400)
                require(a != "speed" or v in ("0.5", "1", "2", "3"), "Unknown speed.", 400)
                if a == "reset":
                    for table in ("bookings", "samples", "events"):
                        site.db.execute(f"DELETE FROM {table} WHERE lot='demo'")
                    site.until = 0
                    site.samples.pop("demo", None)
                site.tick(a, float(v) if a == "speed" else v)
        return {"ok": True}


@app.post("/local/security")
def security(request: Request, response: Response, body: prefs.SecurityForm):
    throttle(request, "password")
    with lock, site.store.transaction():
        email = body.email.strip().lower()
        if body.action == "reset":
            prefs.redeem(site.store, email, body.code.strip(), body.password)
            return {"message": "Password reset. Sign in with your new password."}
        owner, role = gate(request, ("admin", "driver", "staff"))
        if body.action == "sessions":
            site.db.execute(
                "DELETE FROM tokens WHERE owner=? AND token<>?",
                (owner, session_key(request.cookies[site.cookie])),
            )
            return {"message": "Signed out other devices."}
        if body.action == "factorConfirm":
            twofactor.check(site.store, owner, body.code, confirm=True)
            site.db.execute(
                "DELETE FROM tokens WHERE owner=? AND token<>?",
                (owner, session_key(request.cookies[site.cookie])),
            )
            monitor.log("two_factor_on", role=role)
            return {"message": "Two-step sign-in is on. Other devices were signed out."}
        prefs.verify(site.store, owner, body.current)
        if body.action == "factorStart":
            require(site.flags["two_factor"], "Two-step sign-in is not available yet.", 403)
            return twofactor.start(site.store, owner)
        if body.action == "factorOff":
            twofactor.check(site.store, owner, body.code)
            twofactor.remove(site.store, owner)
            monitor.log("two_factor_off", "warning", role=role)
            return {"message": "Two-step sign-in is off."}
        if body.action in ("invite", "backup"):
            require(role == "admin", "Administrator required.", 403)
            return {"code": prefs.admin_code(site.store, owner, body.action, email)}
        if body.action == "issue":
            require(role == "admin", "Only the administrator can issue codes.", 403)
            return {"code": prefs.one_time_code(site.store, email)}
        require(body.action == "change", "Invalid action.", 400)
        require(body.current != body.password, "Choose a different password.", 400)
        prefs.replace_password(site.store, owner, body.password)
        issue(response, owner)
        monitor.log("password_changed", role=role)
        return {"message": "Password changed. Other devices were signed out."}


@app.post("/local/settings")
def settings(request: Request, body: prefs.SiteForm):
    with lock:
        with site.transaction(write=True):
            gate(request)
            new = prefs.Preferences.model_validate(body.model_dump(exclude={"minutes"}))
            site.db.execute("UPDATE settings SET minutes=?", (body.minutes,))
            site.db.execute(
                "INSERT INTO preferences VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
                (new.model_dump_json(),),
            )
            if new.rotation != site.config.rotation:
                site.until = 0
            site.config = new
        return {"saved": True}


@app.get("/local/database")
def database(request: Request):
    with lock:
        gate(request)
        if site.pg:
            totals = site.rows("""SELECT (SELECT COUNT(*) FROM accounts) AS accounts,
               (SELECT COUNT(*) FROM bookings) AS bookings, (SELECT COUNT(*) FROM samples) AS samples""")[
                0
            ]
            return dict(
                totals,
                engine="Neon PostgreSQL" if site.db.neon else "PostgreSQL",
                integrity="ok",
                checked=time.time(),
            )
        return {
            "engine": "SQLite",
            "integrity": site.db.execute("PRAGMA quick_check").fetchone()[0],
            "accounts": site.db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0],
            "bookings": site.db.execute("SELECT COUNT(*) FROM bookings").fetchone()[0],
            "samples": site.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0],
            "checked": time.time(),
        }


@app.post("/local/backup")
def backup(request: Request):
    with lock:
        gate(request)
        require(not site.pg, "Use your PostgreSQL backup tools.", 400)
        prefs.throttle(site.store, "backup", 15, 60)
        location = DATA / "backups"
        location.mkdir(exist_ok=True)
        filename = location / (
            "ecopark-"
            + time.strftime("%Y%m%d-%H%M%S")
            + "-"
            + secrets.token_hex(3)
            + ".sqlite"
        )
        copy = sqlite3.connect(filename)
        try:
            site.db.backup(copy)
            with copy:
                copy.execute("PRAGMA secure_delete=ON")
                copy.execute("DELETE FROM tokens")
                copy.execute("DELETE FROM recovery")
                copy.execute("DELETE FROM invitations")
                copy.execute("DELETE FROM second_factor")
            require(
                copy.execute("PRAGMA quick_check").fetchone()[0] == "ok",
                "Backup check failed.",
            )
        finally:
            copy.close()
        return {"file": filename.relative_to(DATA.parent).as_posix()}


@app.get("/local/animation")
def animation(request: Request):
    with lock:
        gate(request)
        with site.transaction(animate=True):
            return site.sim


@app.get("/local/export")
def export(request: Request, lot: str):
    with lock:
        gate(request)
        stream = io.StringIO()
        writer = csv.writer(stream)
        writer.writerow(["unix_seconds", "occupied", "capacity", "available"])
        writer.writerows(
            r.values()
            for r in site.rows(
                "SELECT ts,used,capacity,free FROM samples WHERE lot=? ORDER BY ts", lot
            )
        )
        return Response(
            stream.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=occupancy.csv"},
        )


@app.get("/local/emissions")
def emissions(
    request: Request,
    lot: str = "demo",
    days: int = Query(1, ge=1, le=90),
    offset: int = Query(0, ge=-840, le=840),
):
    """Modeled search emissions of observed arrivals. offset: viewer's minutes ahead of UTC."""
    require(lot in ("demo", "live", "replay"), "Unknown lot", 404)
    model = EmissionsModel(load_config())
    since = int(time.time()) - days * 86400
    with lock:
        gate(request)
        # A long history takes a second to read and barely changes, so reuse it briefly.
        kept = site.arrivals.get((lot, days, offset))
        fresh = kept and time.time() - kept[0] < 300
        # Each rise in occupied bays is an arrival. Readings pause when nobody uses the
        # hosted app, so a change across a gap says nothing about when cars arrived.
        rows = kept[1] if fresh else site.rows(
            """SELECT hour,before,capacity,SUM(CASE WHEN used>before THEN used-before ELSE 0 END) AS arrivals,
                 SUM(ts-earlier) AS observed
               FROM (SELECT ts,used,capacity,(ts+?)/3600 AS hour,LAG(used) OVER w AS before,
                 LAG(capacity) OVER w AS size,LAG(ts) OVER w AS earlier
                 FROM samples WHERE lot=? AND ts>=? WINDOW w AS (ORDER BY ts)) AS readings
               WHERE capacity>0 AND size=capacity AND ts-earlier<=60
               GROUP BY hour,before,capacity""",
            offset * 60,
            lot,
            since,
        )
        if not fresh and days > 1:
            if len(site.arrivals) >= 32:
                site.arrivals.clear()
            site.arrivals[lot, days, offset] = time.time(), rows
        with site.transaction():
            bays, _ = site.bays(lot)
    distances = [b["distance"] for b in bays]
    scale = 1 if lot == "demo" else model.e["metres_per_pixel"]
    metres = scale * sum(distances) / len(distances) if distances else 30.0
    return {
        **model.history(rows, metres),
        "metres": metres,
        "litresPerSecond": model.litres(1),
        "kgPerSecond": model.co2_kg(model.litres(1)),
        "assumptions": {k: v for k, v in model.e.items() if not k.startswith("_")},
    }


@app.post("/local/upload")
def upload(request: Request, video: UploadFile):
    with lock:
        gate(request)
    suffix = Path(video.filename or "").suffix.lower()
    require(
        suffix in (".mp4", ".mov", ".avi", ".webm", ".mkv")
        and 0 < (video.size or 0) <= UPLOAD_LIMIT,
        f"Select a video up to {UPLOAD_LIMIT // 1_000_000} MB.",
        400,
    )
    require(
        video_signature(video.file.read(12), suffix),
        "Unsupported video container.",
        400,
    )
    video.file.seek(0)
    dest = VIDEOS / ("upload_" + secrets.token_hex(6) + suffix)
    with dest.open("xb") as out:
        shutil.copyfileobj(video.file, out)
    cap = cv2.VideoCapture(str(dest))
    ok, _ = cap.read()
    cap.release()
    if not ok:
        dest.unlink()
        raise HTTPException(400, "Cannot decode video.")
    if site.shared:
        with lock:
            site.db.execute(
                "INSERT INTO camera_uploads VALUES(?,?)", (dest.name, dest.read_bytes())
            )
    return {"name": dest.name}


@app.post("/local/webcam")
def webcam(request: Request, picture: UploadFile, taken: float = Form(0, ge=0, allow_inf_nan=False)):
    """The newest picture from the administrator's own camera, sent by their browser."""
    require(site.flags["webcam"], "The webcam is switched off for now.", 403)
    with lock:
        gate(request)
    require(0 < (picture.size or 0) <= PICTURE_LIMIT, "The picture is too large.", 400)
    jpeg = picture.file.read()
    image = (
        cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
        if jpeg.startswith(b"\xff\xd8")
        else None
    )
    require(image is not None and max(image.shape) <= 1920, "Cannot read the picture.", 400)
    if site.shared:
        with lock:
            used = site.shared.push(jpeg, taken)
    else:
        with lock:
            now, old = time.time(), site.picture
            # Same rule as Shared.push: ignore a picture that a newer one overtook.
            if not old or taken >= old[2] or now - old[0] > BrowserSource.MAX_AGE:
                site.picture = (now, jpeg, taken)
        used = bool(site.engine) and site.engine.source["kind"] == "browser"
    return {"used": used}  # false once another source is connected, so the browser can stop


def newest_picture(after):
    if site.shared:
        return site.shared.newest(after)
    return site.picture if site.picture and site.picture[0] > after else None


def materialize(name, db=None):
    dest = VIDEOS / name
    if not dest.exists():
        rows = (db or site.db).execute(
            "SELECT content FROM camera_uploads WHERE name=?", (name,)
        ).fetchall()
        require(rows, "Video missing.", 404)
        temp = dest.with_suffix(".part")
        temp.write_bytes(rows[0]["content"])
        temp.replace(dest)


def engine_config():
    cfg = load_config()
    cfg.update(
        model_directory=str(MODELS),
        ensemble_weights=site.metrics["ensemble_weights"],
        ensemble_threshold=site.metrics["ensemble_threshold"],
        local=True,
    )
    return cfg


def open_engine(spec, lot, db=None):
    kind = spec["kind"]
    if kind == "url":
        camera_url(spec["url"])
    if kind == "video" and Path(spec["path"]).name.startswith("upload_"):
        materialize(Path(spec["path"]).name, db)
    engine = Engine(cfg=engine_config(), store=Store(str(DATA / f"observations-{lot}.db")))
    engine.pictures = newest_picture
    try:
        ok, _ = engine.set_source(spec)
        require(ok, "Camera returned no frames.")
    except (
        HTTPException,
        OSError,
        ImportError,
        RuntimeError,
        ValueError,
        cv2.error,
    ):
        engine.stop()
        raise HTTPException(
            400, "Cannot open source. Check the file, camera or stream address."
        )
    if kind in ("webcam", "url"):
        engine.source["name"] = "Camera" if kind == "webcam" else "Network camera"
    return engine


camera_lock = threading.Lock()


def may_switch(lot, spec=None):
    """Active passes block a feed change, except reopening the feed they were made on."""
    saved = site.rows("SELECT value FROM preferences WHERE id=2")
    same = saved and json.loads(saved[0]["value"]) == [lot, spec]
    require(
        (same or not site.store.active(lot))
        and (lot == site.camera or not site.store.active(site.camera)),
        "Finish active passes before switching feeds.",
    )


@app.post("/local/source")
def source(request: Request, body: Action):
    with camera_lock:
        kind, v = body.action, body.value
        lot = "replay" if kind in ("video", "dataset") else "live"
        with lock, site.transaction(write=True):
            gate(request)
            if kind == "disconnect":
                may_switch(lot)
                if site.shared:
                    site.shared.select(site.camera, None, None)
                    return {"lot": site.camera}
                previous = site.engine
                site.engine = site.picture = None
        if kind == "disconnect":
            if previous:
                previous.stop()
            return {"lot": site.camera}
        spec = {"kind": kind}
        if kind == "video":
            require(
                Path(v).name == v
                and Path(v).suffix.lower() in (".mp4", ".mov", ".mkv", ".webm", ".avi"),
                "Invalid video.",
            )
            if site.shared and v.startswith("upload_"):
                with lock:
                    materialize(v)
            require(
                (VIDEOS / v).is_file()
                and (VIDEOS / v).resolve().parent == VIDEOS.resolve(),
                "Video missing.",
            )
            spec["path"] = str(VIDEOS / v)
        elif kind == "webcam":
            require(v in map(str, range(20)), "Invalid camera number.")
            require(not HOSTED, NO_HARDWARE)
            spec["index"] = int(v)
        elif kind == "url":
            spec["url"] = camera_url(v)
        elif kind == "dataset":
            require(v in ("UFPR04", "UFPR05", "PUCPR"), "Invalid camera.")
            spec["lot"] = v
        else:
            require(kind in ("picamera", "browser"), "Unknown camera type.")
            require(kind == "browser" or not HOSTED, NO_HARDWARE)
            require(kind != "browser" or site.flags["webcam"], "The webcam is switched off for now.")
        with lock, site.transaction(write=True):
            may_switch(lot, spec)
        engine = open_engine(spec, lot)
        with lock, site.transaction(write=True):
            old = site.engine
            try:
                may_switch(lot, spec)
            except HTTPException:
                engine.stop()
                raise
            site.db.execute(
                "INSERT INTO preferences VALUES(2,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
                (json.dumps([lot, spec]),),
            )
            if site.shared:
                site.shared.select(lot, spec, engine)
                return {"lot": lot}
            site.camera = lot
            site.engine = engine
            if kind != "browser":
                site.picture = None
            engine.start()
        if old:
            old.stop()
        return {"lot": lot}


@app.get("/local/frame")
def frame(request: Request, raw: bool = False, after: float = 0.0):
    with lock:
        gate(request)
        e = site.engine
    if site.shared:
        stamp, image = site.shared.frame(raw, after)
    else:
        require(e and e.raw is not None, "Camera loading", 404)
        stamp, image = e.state.get("observed", 0.0), None
        if stamp != after:
            image = e.snapshot_jpeg() if raw else e.jpeg
    headers = {"X-Frame": repr(float(stamp))}
    if image is None:
        return Response(status_code=204, headers=headers)
    return Response(image, media_type="image/jpeg", headers=headers)


@app.get("/local/detect")
def detect(request: Request):
    with lock:
        gate(request)
        e = site.engine
    if site.shared:
        return site.shared.detect()
    require(e and e.raw is not None, "No image.")
    slots, _ = e.hough_preview()
    return slots


@app.get("/local/train")
def training(request: Request):
    with lock:
        gate(request)
    return {"available": True, **site.trainer.status()} if site.trainer else {"available": False}


class Training(BaseModel):
    model_config = {"extra": "forbid"}
    folder: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")


@app.post("/local/train")
def train(request: Request, body: Training):
    with lock:
        gate(request)
    require(site.trainer, "Train on the desktop app, then deploy the new model.", 409)
    site.trainer.start(body.folder)
    return {"ok": True}


@app.post("/local/layout")
def save(request: Request, bays: list[Bay]):
    with lock, site.transaction(write=True):
        gate(request)
        e = site.engine
        require(e and not site.store.active(site.camera), "Finish active passes first.")
        check_layout(bays, e.frame_size)
        if site.shared:
            site.shared.edit(layout=[s.model_dump() for s in bays])
        else:
            e.save_layout([s.model_dump() for s in bays])
        return {"ok": True}


class Desk(Host):
    hosted = os.getenv("ECOPARK_CONTAINER") == "1"

    def view(self, camera):
        with lock, site.transaction():
            e = site.engine
            saved = site.rows("SELECT value FROM preferences WHERE id=2")
        require(e, "Start a camera first.", 404)
        if site.shared:
            frame = cv2.imdecode(
                np.frombuffer(site.shared.frame(True), np.uint8), cv2.IMREAD_COLOR
            )
        else:
            frame = e.raw
        return {
            "frame": frame,
            "slots": e.slots,
            "state": e.state,
            "spec": json.loads(saved[0]["value"])[1] if saved else None,
            "key": e.source["key"],
            "photo": (e.state.get("meta") or {}).get("file", ""),
        }

    def classifier(self):
        return classifier_for(engine_config(), str(MODELS))


def administrator(request: Request):
    with lock:
        gate(request)


app.include_router(
    bay_routes("/local/bays", administrator, Desk(), lambda: DATA / "collections")
)


if (DIST / "replays").exists():
    app.mount("/replays", StaticFiles(directory=DIST / "replays"), name="replays")


if (DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")


@app.get("/{route:path}")
def index(route: str):
    require(route in ("", "driver", "driver/login", "display", "admin", "staff"), "Unknown page", 404)
    return Response(page((DIST / "index.html").stat().st_mtime_ns), media_type="text/html")


@lru_cache(1)
def page(built):
    # The dashboards load right after the entry script. Naming them here saves a round trip.
    links = "".join(
        f'<link rel="modulepreload" href="/assets/{f.name}">'
        for f in (DIST / "assets").glob("Local-*.js")
    )
    return (
        (DIST / "index.html")
        .read_text(encoding="utf8")
        .replace('<html lang="en">', '<html lang="en" data-local="true">')
        .replace("</head>", links + "</head>")
    )
