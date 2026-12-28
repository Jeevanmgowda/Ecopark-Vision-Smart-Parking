"""ParkSense AI API (FastAPI) - CV engine + Supabase.

    .venv\\Scripts\\python -m uvicorn backend.main:app --port 8010
"""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import logging
import os
import re
import secrets
import threading
import time
from typing import Any, Literal

import cv2
import httpx
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ecopark import load_config, path
from ecopark.camera import pklot_lots
from ecopark.engine import Engine, uploads_dir
from .bays import Bay, Host, bay_routes, check_layout, classifier_for
from . import settings
from .security import camera_url, video_signature
from .auth import member_cache_invalidate, member_for, require_member, require_owner, user_headers
from .supa import Supabase, SupabaseLayouts, SupabaseStore, UserAlreadyExistsError

VIDEO_EXT = (".mp4", ".avi", ".mov", ".mkv", ".m4v", ".webm")


class _RedactTokens(logging.Filter):
    """Keep access tokens and stream tickets out of the server logs."""
    pat = re.compile(r"((?:token|ticket)=)[^&\s\"]+")

    def filter(self, record):
        if isinstance(record.args, tuple):
            record.args = tuple(self.pat.sub(r"\1[redacted]", a) if isinstance(a, str) else a for a in record.args)
        record.msg = self.pat.sub(r"\1[redacted]", str(record.msg))
        return True


for _name in ("uvicorn.access", "uvicorn.error"):
    logging.getLogger(_name).addFilter(_RedactTokens())
def _apply_site_cfg(cfg: dict, site_row: dict):
    if not site_row:
        return
    if site_row.get("name"):
        cfg["name"] = site_row["name"]
    site_meta = cfg.setdefault("site", {})
    if site_row.get("address") is not None:
        site_meta["address"] = site_row["address"]
    if site_row.get("camera") is not None:
        site_meta["camera"] = site_row["camera"]
    if site_row.get("tariff"):
        cfg["tariff"].update({k: v for k, v in site_row["tariff"].items() if k in cfg["tariff"]})


def _get_engine(camera_id: str | None = None) -> Engine:
    if not camera_id:
        return engine
    eng = engines.get(camera_id)
    if eng is None:
        raise HTTPException(404, "camera not found")
    return eng


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global engine, site, sb, engines, cameras_meta
    store = layouts = None
    engines = {}
    cameras_meta = {}
    if settings.SUPABASE_SECRET_KEY:
        sb = Supabase()
        rows = sb.select("sites", {"code": f"eq.{settings.SITE_CODE}", "select": "*"})
        if not rows:
            raise RuntimeError(f"site {settings.SITE_CODE} not found in Supabase")
        site = rows[0]
        store, layouts = SupabaseStore(sb, site["id"]), SupabaseLayouts(sb, site["id"])
        print(f"[supabase] connected - site {site['code']} ({site['name']})")
    else:
        print("[supabase] SUPABASE_SECRET_KEY not set - logging to local SQLite only")

    cam_rows = []
    if sb and site:
        try:
            cam_rows = sb.select("cameras", {"site_id": f"eq.{site['id']}", "active": "eq.true", "order": "created_at"})
        except Exception:
            cam_rows = []

    if cam_rows:
        for cam in cam_rows:
            eng = Engine(store=store, layout_store=layouts, camera_id=cam["id"], camera_name=cam["name"])
            _apply_site_cfg(eng.cfg, site)
            spec = cam.get("source_spec")
            if isinstance(spec, dict) and spec.get("kind") and spec.get("kind") != "sim":
                try:
                    saved = {k: v for k, v in spec.items() if k != "path"}
                    eng.set_source(camera_spec(SourceSpec.model_validate(saved)))
                except Exception:
                    print("[camera] source unavailable or outside configured policy")
            eng.start()
            engines[cam["id"]] = eng
            cameras_meta[cam["id"]] = cam
        engine = next(iter(engines.values()))
    else:
        engine = Engine(store=store, layout_store=layouts, camera_id="default", camera_name="Primary Camera")
        _apply_site_cfg(engine.cfg, site)
        engine.start()
        engines["default"] = engine
        cameras_meta["default"] = {"id": "default", "name": "Primary Camera", "source_spec": {"kind": "sim"}, "active": True}

    try:
        yield
    finally:
        for eng in engines.values():
            eng.stop()


app = FastAPI(title="ParkSense AI API", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=[o for o in settings.CORS_ORIGINS if o not in ("*", "null")], allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])

engine: Engine = None
engines: dict[str, Engine] = {}
cameras_meta: dict[str, dict] = {}
site = {}
sb = None


def _clean(o):
    return json.loads(json.dumps(o, default=float))


# ------------------------------------------------------------------ session / account
@app.get("/api/health")
def health():
    s = engine.store
    return {"ok": True, "engine": engine.status, "supabase": bool(sb),
            "write_errors": getattr(s, "errors", 0), "pending_writes": getattr(s, "pending", 0),
            "last_error": "Storage unavailable" if getattr(s, "last_error", None) else None}


@app.get("/api/me")
def me(m=Depends(require_member)):
    return {k: m[k] for k in ("id", "email", "name", "role", "site_id")}


# ------------------------------------------------------------------ request schemas
class RegisterRequest(BaseModel):
    email: str
    password: str
    name: str = ""


class TeamRoleUpdate(BaseModel):
    role: Literal["owner", "staff"]


class ControlRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    method: str | None = None
    paused: bool | None = None
    speed: float | None = None
    demand: float | None = None
    threshold: float | None = None
    daylight: float | None = None


class TariffUpdate(BaseModel):
    first_hour: float | None = Field(default=None, ge=0)
    per_additional_hour: float | None = Field(default=None, ge=0)
    daily_max: float | None = Field(default=None, ge=0)
    grace_minutes: float | None = Field(default=None, ge=0)


class SourceSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: int | None = Field(default=None, ge=0, le=19)
    kind: Literal["sim","webcam","url","video","picamera","dataset"]
    file: str | None = None
    lot: str | None = None
    weather: str | None = None
    camera_index: int | None = None
    url: str | None = None


def camera_spec(spec):
    payload = spec.model_dump(exclude_none=True)
    kind = payload["kind"]
    if kind == "url":
        return {"kind": kind, "url": camera_url(spec.url)}
    if kind == "video":
        name = spec.file or ""
        root = os.path.realpath(uploads_dir())
        dest = os.path.realpath(os.path.join(root, name))
        if (name != os.path.basename(name) or not name.lower().endswith(VIDEO_EXT)
                or os.path.dirname(dest) != root or not os.path.isfile(dest)):
            raise HTTPException(404, "video not found")
        return {"kind": kind, "file": name, "path": dest}
    if kind == "webcam":
        return {"kind": kind, "index": spec.index if spec.index is not None else 0}
    return {k: v for k, v in payload.items() if k in ("kind", "lot", "weather")}


class LayoutSaveRequest(BaseModel):
    slots: list[dict[str, Any]]
    entrance: list[float] | tuple[float, float] | None = None


class CameraCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    source_spec: SourceSpec | None = None
    active: bool = True


class SiteUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    address: str | None = Field(default=None, max_length=250)
    camera: str | None = Field(default=None, max_length=120)


class AlertPrefsUpdate(BaseModel):
    lot_full: bool | None = None
    camera_offline: bool | None = None
    low_accuracy: bool | None = None
    email_enabled: bool | None = None


_local_alerts: list[dict] = []
_local_audit: list[dict] = []


def _audit(m: dict, action: str, detail: dict | None = None):
    entry = {
        "actor_id": m.get("id"),
        "actor_email": m.get("email"),
        "action": action,
        "detail": detail or {},
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    if sb and site:
        try:
            sb.insert("audit_logs", [{"site_id": site["id"], "actor_id": m.get("id"),
                                      "actor_email": m.get("email"), "action": action, "detail": detail or {}}])
        except Exception:
            pass
    _local_audit.insert(0, entry)
    del _local_audit[200:]


def _client_ip(request: Request) -> str:
    if settings.TRUSTED_PROXY:
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            first = xff.split(",")[0].strip()
            if first:
                return first
    return request.client.host if request.client else "?"


# ------------------------------------------------------------------ registration / team
_reg_hits = {}  # ip -> [timestamps]
_reg_lock = threading.Lock()
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@app.post("/api/register")
def register(body: RegisterRequest, request: Request):
    """Create an account. The first account becomes the site owner; later ones wait for owner approval."""
    if not sb:
        raise HTTPException(503, "Registration needs the Supabase secret key on the server")
    ip = _client_ip(request)
    now = time.time()
    with _reg_lock:
        hits = [t for t in _reg_hits.get(ip, []) if now - t < 3600]
        if len(hits) >= 5:
            raise HTTPException(429, "Too many sign-ups from this address. Try again later.")
        _reg_hits[ip] = hits + [now]
    email = body.email.strip().lower()
    password = body.password
    name = body.name.strip()[:80] or email
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Enter a valid email address")
    if len(password) < 8:
        raise HTTPException(400, "Use at least 8 characters for the password")
    try:
        u = sb.admin_create_user(email, password, name)
    except UserAlreadyExistsError:
        raise HTTPException(409, "An account with this email already exists. Sign in instead.")
    except RuntimeError:
        raise HTTPException(400, "Could not create the account")
    try:
        role = sb.rpc("claim_site_member", {"p_site_id": site["id"], "p_user_id": u["id"]})
    except Exception:
        try:
            sb.admin_delete_user(u["id"])
        except Exception:
            pass
        raise HTTPException(500, "Could not assign site membership")
    return {"ok": True, "role": role}


@app.get("/api/team")
def team(m=Depends(require_owner)):
    rows = sb.select("site_members", {"site_id": f"eq.{site['id']}", "select": "user_id,role,created_at",
                                      "order": "created_at"})
    out = []
    for r in rows:
        u = sb.admin_get_user(r["user_id"]) or {}
        meta = u.get("user_metadata") or {}
        out.append({"id": r["user_id"], "role": r["role"], "since": r["created_at"], "email": u.get("email"),
                    "name": meta.get("full_name") or u.get("email"), "last_sign_in": u.get("last_sign_in_at"),
                    "you": r["user_id"] == m["id"]})
    return out


@app.patch("/api/team/{uid}")
def team_role(uid: str, body: TeamRoleUpdate, m=Depends(require_owner)):
    if uid == m["id"]:
        raise HTTPException(400, "You cannot change your own role")
    sb.update("site_members", {"site_id": site["id"], "user_id": uid}, {"role": body.role})
    member_cache_invalidate(uid)
    _audit(m, "team.role", {"target_user_id": uid, "role": body.role})
    return {"ok": True}


@app.delete("/api/team/{uid}")
def team_remove(uid: str, m=Depends(require_owner)):
    if uid == m["id"]:
        raise HTTPException(400, "You cannot remove yourself")
    sb.delete("site_members", {"site_id": site["id"], "user_id": uid})
    sb.admin_delete_user(uid)
    member_cache_invalidate(uid)
    _audit(m, "team.remove", {"target_user_id": uid})
    return {"ok": True}


# ------------------------------------------------------------------ cameras & live state
@app.get("/api/cameras")
def list_cameras(m=Depends(require_member)):
    out = []
    for cid, eng in engines.items():
        meta = cameras_meta.get(cid, {})
        out.append({
            "id": cid,
            "name": meta.get("name") or eng.camera_name or cid,
            "active": meta.get("active", True),
            "source_spec": {k: v for k, v in (meta.get("source_spec") or eng.source).items() if k in ("kind","file","lot","index")},
            "status": eng.status,
            "source": eng.source,
        })
    return out


@app.post("/api/cameras")
def create_camera(body: CameraCreate, m=Depends(require_owner)):
    global engine
    spec = camera_spec(body.source_spec) if body.source_spec else {"kind": "sim"}
    if sb and site:
        h = {"apikey": settings.SUPABASE_SECRET_KEY, "Content-Type": "application/json", "Prefer": "return=representation"}
        if settings.SUPABASE_SECRET_KEY.startswith("eyJ"):
            h["Authorization"] = f"Bearer {settings.SUPABASE_SECRET_KEY}"
        r = sb.http.post(
            f"{sb.url}/rest/v1/cameras",
            json=[{"site_id": site["id"], "name": body.name.strip(), "source_spec": spec, "active": body.active}],
            headers=h,
        )
        if r.status_code >= 400:
            raise HTTPException(400, "Could not create camera")
        cam = r.json()[0]
    else:
        cam = {"id": f"cam-{secrets.token_hex(4)}", "name": body.name.strip(), "source_spec": spec, "active": body.active}
    store = engine.store if engine else None
    layouts = engine.layout_store if engine else None
    eng = Engine(store=store, layout_store=layouts, camera_id=cam["id"], camera_name=cam["name"])
    _apply_site_cfg(eng.cfg, site)
    if spec.get("kind") and spec.get("kind") != "sim":
        try:
            eng.set_source(spec)
        except Exception:
            pass
    if cam.get("active", True):
        eng.start()
    engines[cam["id"]] = eng
    cameras_meta[cam["id"]] = cam
    if engine is None:
        engine = eng
    return cam


@app.delete("/api/cameras/{cam_id}")
def delete_camera(cam_id: str, m=Depends(require_owner)):
    if cam_id not in engines:
        raise HTTPException(404, "camera not found")
    if len(engines) <= 1:
        raise HTTPException(400, "Cannot remove the last active camera")
    eng = engines.pop(cam_id)
    cameras_meta.pop(cam_id, None)
    eng.stop()
    if sb and site and cam_id != "default":
        sb.delete("cameras", {"site_id": site["id"], "id": cam_id})
    return {"ok": True}


@app.get("/api/state")
def state(camera_id: str | None = Query(default=None), m=Depends(require_member)):
    eng = _get_engine(camera_id)
    return _clean(eng.state or {"status": eng.status, "status_msg": eng.status_msg})


WS_RECHECK_INTERVAL = 30.0
STREAM_TICKET_TTL = 60.0
_stream_tickets: dict[str, tuple[float, str, str | None]] = {}  # ticket -> (expires_at, user_id, camera_id)
_ticket_lock = threading.Lock()


@app.websocket("/ws/state")
async def ws_state(ws: WebSocket, camera_id: str | None = Query(default=None)):
    origin = ws.headers.get("origin")
    if "token" in ws.query_params or (origin and (origin == "null" or origin not in settings.CORS_ORIGINS)):
        await ws.close(code=4403)
        return
    await ws.accept()
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=5.0)
        if len(raw) > 16384:
            raise ValueError
        msg = json.loads(raw)
        if not isinstance(msg, dict) or not isinstance(msg.get("token"), str) or not isinstance(msg.get("camera_id", ""), str):
            raise ValueError
        tok = msg["token"]
        if not camera_id:
            camera_id = msg.get("camera_id")
    except (asyncio.TimeoutError, ValueError, WebSocketDisconnect, RuntimeError):
        await ws.close(code=4401)
        return
    m = await asyncio.to_thread(member_for, tok)
    if not m:
        await ws.close(code=4401)
        return
    last_check = time.monotonic()
    try:
        while True:
            now = time.monotonic()
            if now - last_check >= WS_RECHECK_INTERVAL:
                last_check = now
                refreshed = await asyncio.to_thread(member_for, tok, True)
                if not refreshed:
                    await ws.close(code=4403)
                    return
            eng = engines.get(camera_id) if camera_id else engine
            if eng is None:
                eng = engine
            s = eng.state or {"status": eng.status, "status_msg": eng.status_msg}
            await ws.send_text(json.dumps(s, default=float))
            await asyncio.sleep(0.5)
    except (WebSocketDisconnect, RuntimeError):
        pass


@app.post("/api/stream_ticket")
def create_stream_ticket(camera_id: str | None = Query(default=None), m=Depends(require_member)):
    """Issue a 60-second single-use ticket for /api/video_feed so JWTs are never placed in URLs."""
    if camera_id and camera_id not in engines:
        raise HTTPException(404, "camera not found")
    now = time.time()
    ticket = secrets.token_urlsafe(24)
    with _ticket_lock:
        expired = [k for k, (exp, _, _) in _stream_tickets.items() if exp < now]
        for k in expired:
            _stream_tickets.pop(k, None)
        _stream_tickets[ticket] = (now + STREAM_TICKET_TTL, m["id"], camera_id)
    return {"ticket": ticket, "expires_in": int(STREAM_TICKET_TTL)}


@app.get("/api/video_feed")
async def video_feed(ticket: str | None = Query(default=None)):
    now = time.time()
    with _ticket_lock:
        entry = _stream_tickets.pop(ticket, None) if ticket else None
    if not entry or entry[0] < now:
        raise HTTPException(401, "invalid or expired stream ticket")
    eng = _get_engine(entry[2])

    async def gen():
        last = None
        while True:
            j = eng.jpeg
            if j is not None and j is not last:
                last = j
                yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + j + b"\r\n"
            await asyncio.sleep(0.04)
    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.get("/api/sign")
async def sign_feed(camera_id: str | None = Query(default=None)):
    """Public feed for the entry display - sign text only."""
    eng = _get_engine(camera_id)

    async def gen():
        while True:
            yield f"data: {json.dumps({'sign': (eng.state or {}).get('sign')}, default=float)}\n\n"
            await asyncio.sleep(1.0)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.get("/api/history")
def history(camera_id: str | None = Query(default=None), m=Depends(require_member)):
    eng = _get_engine(camera_id)
    return _clean(eng.history_list())


# ------------------------------------------------------------------ control (owner)
@app.post("/api/control")
def control(body: ControlRequest, camera_id: str | None = Query(default=None), m=Depends(require_owner)):
    eng = _get_engine(camera_id)
    payload = body.model_dump(exclude_none=True)
    payload.pop("tariff", None)  # tariff goes through /api/tariff so it is persisted
    return {"ok": True, "message": eng.control(payload)}


@app.put("/api/site")
def update_site(body: SiteUpdate, m=Depends(require_owner)):
    updates = body.model_dump(exclude_none=True)
    if not updates:
        raise HTTPException(400, "No site fields provided")
    if sb and site:
        rows = sb.update("sites", {"id": site["id"]}, updates)
        if rows:
            site.update(rows[0])
    else:
        site.update(updates)
    for eng in engines.values():
        _apply_site_cfg(eng.cfg, site)
    return {"ok": True, "site": {k: site.get(k) for k in ("id", "code", "name", "address", "camera")}}


@app.put("/api/tariff")
def tariff(body: TariffUpdate, m=Depends(require_owner)):
    t = dict(engine.cfg["tariff"])
    for k, v in body.model_dump(exclude_none=True).items():
        if k in t and k != "currency_symbol":
            t[k] = max(0.0, float(v))
    # update as the signed-in owner: RLS + column grant enforce who may change it
    r = httpx.patch(f"{settings.SUPABASE_URL}/rest/v1/sites", params={"id": f"eq.{m['site_id']}"},
                    headers={**user_headers(m["token"]), "Content-Type": "application/json",
                             "Prefer": "return=representation"}, json={"tariff": t}, timeout=10)
    if r.status_code >= 400 or not r.json():
        raise HTTPException(400, "could not save tariff")
    for eng in engines.values():
        eng.control({"tariff": t})
    _audit(m, "tariff.update", t)
    return {"ok": True, "tariff": t}


@app.get("/api/sources")
def sources(camera_id: str | None = Query(default=None), m=Depends(require_member)):
    eng = _get_engine(camera_id)
    vids = sorted(f for f in os.listdir(uploads_dir()) if f.lower().endswith(VIDEO_EXT))
    return {"videos": vids, "pklot": {k: len(v) for k, v in pklot_lots().items()}, "current": eng.source}


@app.post("/api/source")
def set_source(spec: SourceSpec, camera_id: str | None = Query(default=None), m=Depends(require_owner)):
    eng = _get_engine(camera_id)
    payload = camera_spec(spec)
    try:
        ok, msg = eng.set_source(payload)
    except Exception as e:
        ok, msg = False, str(e)
    if ok:
        _audit(m, "source.change", {"camera_id": camera_id or "default", "kind": payload.get("kind")})
    return {"ok": ok, "message": msg}


def _unique_upload_path(filename: str) -> tuple[str, str]:
    clean = "".join(c if c.isalnum() or c in "-_." else "_" for c in os.path.basename(filename))
    stem, ext = os.path.splitext(clean)
    stem = stem or "upload"
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    base_dir = uploads_dir()
    candidate = f"{stem}_{stamp}{ext}"
    dest = os.path.join(base_dir, candidate)
    while os.path.exists(dest):
        candidate = f"{stem}_{stamp}_{secrets.token_hex(3)}{ext}"
        dest = os.path.join(base_dir, candidate)
    return candidate, dest


def _validate_video_file(path_str: str) -> bool:
    cap = cv2.VideoCapture(path_str)
    try:
        if not cap.isOpened():
            return False
        ok, frame = cap.read()
        return bool(ok and frame is not None)
    finally:
        cap.release()


@app.post("/api/upload")
async def upload(video: UploadFile = File(...), camera_id: str | None = Query(default=None), m=Depends(require_owner)):
    eng = _get_engine(camera_id)
    if not video.filename or not video.filename.lower().endswith(VIDEO_EXT):
        raise HTTPException(400, "unsupported video format")
    name, dest = _unique_upload_path(video.filename)
    max_bytes = settings.MAX_UPLOAD_MB * 1024 * 1024
    if (video.size or 0) > max_bytes:
        raise HTTPException(413, "Video too large")
    if not video_signature(await video.read(12), os.path.splitext(name)[1].lower()):
        raise HTTPException(400, "Unsupported video container")
    await video.seek(0)
    total_bytes = 0
    try:
        with open(dest, "wb") as f:
            while chunk := await video.read(1 << 20):
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    raise HTTPException(413, f"File exceeds {settings.MAX_UPLOAD_MB} MB limit")
                f.write(chunk)
    except HTTPException:
        if os.path.exists(dest):
            os.remove(dest)
        raise
    except Exception as e:
        if os.path.exists(dest):
            os.remove(dest)
        raise HTTPException(500, "Upload failed") from e

    valid = await asyncio.to_thread(_validate_video_file, dest)
    if not valid:
        if os.path.exists(dest):
            os.remove(dest)
        raise HTTPException(400, "Could not decode video file")

    try:
        ok, msg = await asyncio.to_thread(eng.set_source, {"kind": "video", "path": dest})
    except Exception as e:
        ok, msg = False, str(e)
    return {"ok": ok, "message": msg, "file": name}


@app.get("/api/snapshot.jpg")
def snapshot(camera_id: str | None = Query(default=None), m=Depends(require_member)):
    eng = _get_engine(camera_id)
    return Response(eng.snapshot_jpeg(), media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.get("/api/layout")
def get_layout(camera_id: str | None = Query(default=None), m=Depends(require_member)):
    eng = _get_engine(camera_id)
    return _clean({"slots": eng.slots, "entrance": list(eng.entrance),
                   "frame_size": list(eng.frame_size), "source": eng.source})


@app.post("/api/layout")
def save_layout(body: LayoutSaveRequest, camera_id: str | None = Query(default=None), m=Depends(require_owner)):
    eng = _get_engine(camera_id)
    if body.slots:  # an empty layout is how an owner clears a camera
        try:
            check_layout([Bay.model_validate(s) for s in body.slots], eng.frame_size)
        except ValidationError:
            raise HTTPException(400, "Each bay needs a short ID and four corners.")
    n = eng.save_layout(body.slots, body.entrance)
    _audit(m, "layout.save", {"camera_id": camera_id or "default", "bays": n})
    return {"ok": True, "message": f"Saved {n} bays"}


@app.get("/api/hough")
def hough(camera_id: str | None = Query(default=None), m=Depends(require_owner)):
    eng = _get_engine(camera_id)
    slots, info = eng.hough_preview()
    return _clean({"slots": slots, "info": info})


class Cameras(Host):
    def view(self, camera):
        eng = _get_engine(camera)
        src = eng.src
        spec = {"kind": eng.source["kind"]}
        if src is not None and spec["kind"] == "video":
            spec = {"kind": "url"} if src.live else {"kind": "video", "path": str(src.src)}
        elif spec["kind"] == "dataset":
            spec["lot"] = eng.source["key"].removeprefix("pklot_").upper()
        return {"frame": eng.raw, "slots": eng.slots, "state": eng.state, "spec": spec, "key": eng.source["key"],
                "photo": (eng.state.get("meta") or {}).get("file", "")}

    def classifier(self):
        return classifier_for(load_config(), None)


app.include_router(bay_routes("/api/bays", require_owner, Cameras(), lambda: path("data", "collections")))


@app.get("/api/metrics")
def metrics(m=Depends(require_member)):
    fp = path("reports", "metrics.json")
    if not os.path.exists(fp):
        return {}
    with open(fp, "r", encoding="utf-8") as f:
        return json.load(f)


@app.post("/api/retrain")
def retrain(m=Depends(require_owner)):
    return {"ok": engine.retrain_sim()}


@app.post("/api/reload_models")
def reload_models(m=Depends(require_owner)):
    for eng in engines.values():
        if eng.clf:
            eng.clf.reload()
    return {"ok": True, "available": engine.clf.available if engine and engine.clf else []}


@app.post("/api/models/{run_id}/activate")
def activate_model_run(run_id: int, m=Depends(require_owner)):
    if not sb:
        raise HTTPException(503, "Model registry requires Supabase on the server")
    member_site_id = m["site_id"]
    rows = sb.select("model_runs", {"site_id": f"eq.{member_site_id}", "id": f"eq.{run_id}", "select": "*"})
    if not rows:
        raise HTTPException(404, "model run not found")
    run = rows[0]
    artifacts = run.get("artifacts") or {}
    models_dir = path("models")
    os.makedirs(models_dir, exist_ok=True)
    downloaded = []
    for fname, obj_path in artifacts.items():
        if fname in ("cnn.onnx", "hog_svm.joblib") and isinstance(obj_path, str):
            data = sb.storage_download("models", obj_path)
            with open(os.path.join(models_dir, fname), "wb") as f:
                f.write(data)
            downloaded.append(fname)
    sb.update("model_runs", {"site_id": member_site_id, "is_active": True}, {"is_active": False})
    sb.update("model_runs", {"site_id": member_site_id, "id": run_id}, {"is_active": True})
    for eng in engines.values():
        if eng.clf:
            eng.clf.reload()
    _audit(m, "model.activate", {"run_id": run_id, "downloaded": downloaded})
    return {"ok": True, "run_id": run_id, "downloaded": downloaded,
            "available": engine.clf.available if engine and engine.clf else []}


# ------------------------------------------------------------------ alerts & audit log
@app.get("/api/alerts")
def list_alerts(m=Depends(require_member)):
    if sb and site:
        try:
            return sb.select("alerts", {"site_id": f"eq.{site['id']}", "order": "created_at.desc", "limit": 50})
        except Exception:
            pass
    return _local_alerts[:50]


@app.post("/api/alerts/{alert_id}/ack")
def ack_alert(alert_id: int, m=Depends(require_owner)):
    if sb and site:
        sb.update("alerts", {"site_id": site["id"], "id": alert_id}, {"acknowledged": True})
    for a in _local_alerts:
        if a.get("id") == alert_id:
            a["acknowledged"] = True
    return {"ok": True}


@app.get("/api/alerts/prefs")
def get_alert_prefs(m=Depends(require_member)):
    default = {"lot_full": True, "camera_offline": True, "low_accuracy": True, "email_enabled": False}
    return {**default, **(site.get("alert_prefs") or {})}


@app.put("/api/alerts/prefs")
def update_alert_prefs(body: AlertPrefsUpdate, m=Depends(require_owner)):
    prefs = {**{"lot_full": True, "camera_offline": True, "low_accuracy": True, "email_enabled": False},
             **(site.get("alert_prefs") or {}), **body.model_dump(exclude_none=True)}
    if sb and site:
        sb.update("sites", {"id": site["id"]}, {"alert_prefs": prefs})
    site["alert_prefs"] = prefs
    _audit(m, "alerts.prefs", prefs)
    return {"ok": True, "prefs": prefs}


@app.get("/api/audit_logs")
def list_audit_logs(m=Depends(require_owner)):
    if sb and site:
        try:
            return sb.select("audit_logs", {"site_id": f"eq.{site['id']}", "order": "created_at.desc", "limit": 100})
        except Exception:
            pass
    return _local_audit[:100]


# ------------------------------------------------------------------ frontend (production build)
if os.path.isdir(settings.FRONTEND_DIST):
    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        if full_path.startswith(("api/", "ws/")):
            return JSONResponse({"detail": "not found"}, 404)
        fp = os.path.normpath(os.path.join(settings.FRONTEND_DIST, full_path))
        if full_path and fp.startswith(settings.FRONTEND_DIST) and os.path.isfile(fp):
            return FileResponse(fp)
        return FileResponse(os.path.join(settings.FRONTEND_DIST, "index.html"))
