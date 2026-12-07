"""EcoPark Vision API (FastAPI) - CV engine + Supabase.

    .venv\\Scripts\\python -m uvicorn backend.main:app --port 8010
"""
import asyncio
from contextlib import asynccontextmanager
import json
import logging
import os
import re
import threading
import time

import httpx
from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

from ecopark import path
from ecopark.camera import pklot_lots
from ecopark.engine import Engine, uploads_dir
from . import settings
from .auth import member_cache_clear, member_for, require_member, require_owner, user_headers
from .supa import Supabase, SupabaseLayouts, SupabaseStore

VIDEO_EXT = (".mp4", ".avi", ".mov", ".mkv", ".m4v", ".webm")


class _RedactTokens(logging.Filter):
    """Keep access tokens (?token=...) out of the server logs."""
    pat = re.compile(r"(token=)[^&\s\"]+")

    def filter(self, record):
        if isinstance(record.args, tuple):
            record.args = tuple(self.pat.sub(r"\1[redacted]", a) if isinstance(a, str) else a for a in record.args)
        record.msg = self.pat.sub(r"\1[redacted]", str(record.msg))
        return True


for _name in ("uvicorn.access", "uvicorn.error"):
    logging.getLogger(_name).addFilter(_RedactTokens())
@asynccontextmanager
async def lifespan(_app: FastAPI):
    global engine, site, sb
    store = layouts = None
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
    engine = Engine(store=store, layout_store=layouts)
    if site.get("tariff"):
        engine.cfg["tariff"].update({k: v for k, v in site["tariff"].items() if k in engine.cfg["tariff"]})
    engine.start()
    try:
        yield
    finally:
        if engine:
            engine.stop()


app = FastAPI(title="EcoPark Vision API", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.CORS_ORIGINS, allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])

engine: Engine = None
site = {}
sb = None


def _clean(o):
    return json.loads(json.dumps(o, default=float))


# ------------------------------------------------------------------ session / account
@app.get("/api/health")
def health():
    s = engine.store
    return {"ok": True, "engine": engine.status, "supabase": bool(sb),
            "write_errors": getattr(s, "errors", 0), "last_error": getattr(s, "last_error", None)}


@app.get("/api/me")
def me(m=Depends(require_member)):
    return {k: m[k] for k in ("id", "email", "name", "role", "site_id")}


# ------------------------------------------------------------------ registration / team
_reg_hits = {}  # ip -> [timestamps]
_reg_lock = threading.Lock()
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@app.post("/api/register")
def register(body: dict, request: Request):
    """Create an account. The first account becomes the site owner; later ones wait for owner approval."""
    if not sb:
        raise HTTPException(503, "Registration needs the Supabase secret key on the server")
    ip = request.client.host if request.client else "?"
    now = time.time()
    with _reg_lock:
        hits = [t for t in _reg_hits.get(ip, []) if now - t < 3600]
        if len(hits) >= 5:
            raise HTTPException(429, "Too many sign-ups from this address. Try again later.")
        _reg_hits[ip] = hits + [now]
    email = str(body.get("email", "")).strip().lower()
    password = str(body.get("password", ""))
    name = str(body.get("name", "")).strip()[:80] or email
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Enter a valid email address")
    if len(password) < 8:
        raise HTTPException(400, "Use at least 8 characters for the password")
    if sb.admin_find_user(email):
        raise HTTPException(409, "An account with this email already exists. Sign in instead.")
    owners = sb.select("site_members", {"site_id": f"eq.{site['id']}", "role": "eq.owner", "select": "user_id"})
    role = "pending" if owners else "owner"
    try:
        u = sb.admin_create_user(email, password, name)
    except RuntimeError:
        raise HTTPException(400, "Could not create the account")
    sb.insert("site_members", [{"site_id": site["id"], "user_id": u["id"], "role": role}])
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
def team_role(uid: str, body: dict, m=Depends(require_owner)):
    role = body.get("role")
    if role not in ("owner", "staff"):
        raise HTTPException(400, "role must be owner or staff")
    if uid == m["id"]:
        raise HTTPException(400, "You cannot change your own role")
    sb.update("site_members", {"site_id": site["id"], "user_id": uid}, {"role": role})
    member_cache_clear()
    return {"ok": True}


@app.delete("/api/team/{uid}")
def team_remove(uid: str, m=Depends(require_owner)):
    if uid == m["id"]:
        raise HTTPException(400, "You cannot remove yourself")
    sb.delete("site_members", {"site_id": site["id"], "user_id": uid})
    sb.admin_delete_user(uid)
    member_cache_clear()
    return {"ok": True}


# ------------------------------------------------------------------ live state
@app.get("/api/state")
def state(m=Depends(require_member)):
    return _clean(engine.state or {"status": engine.status, "status_msg": engine.status_msg})


@app.websocket("/ws/state")
async def ws_state(ws: WebSocket):
    await ws.accept()
    tok = ws.query_params.get("token")
    if not tok:
        try:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=5.0)
            tok = json.loads(raw).get("token")
        except (asyncio.TimeoutError, json.JSONDecodeError, WebSocketDisconnect, RuntimeError):
            await ws.close(code=4401)
            return
    m = await asyncio.to_thread(member_for, tok)
    if not m:
        await ws.close(code=4401)
        return
    try:
        while True:
            s = engine.state or {"status": engine.status, "status_msg": engine.status_msg}
            await ws.send_text(json.dumps(s, default=float))
            await asyncio.sleep(0.5)
    except (WebSocketDisconnect, RuntimeError):
        pass


@app.get("/api/video_feed")
async def video_feed(m=Depends(require_member)):
    async def gen():
        last = None
        while True:
            j = engine.jpeg
            if j is not None and j is not last:
                last = j
                yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + j + b"\r\n"
            await asyncio.sleep(0.04)
    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.get("/api/sign")
async def sign_feed():
    """Public feed for the entry display - sign text only."""
    async def gen():
        while True:
            yield f"data: {json.dumps({'sign': (engine.state or {}).get('sign')}, default=float)}\n\n"
            await asyncio.sleep(1.0)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.get("/api/history")
def history(m=Depends(require_member)):
    return _clean(engine.history_list())


# ------------------------------------------------------------------ control (owner)
@app.post("/api/control")
def control(body: dict, m=Depends(require_owner)):
    body.pop("tariff", None)  # tariff goes through /api/tariff so it is persisted
    return {"ok": True, "message": engine.control(body)}


@app.put("/api/tariff")
def tariff(body: dict, m=Depends(require_owner)):
    t = dict(engine.cfg["tariff"])
    for k, v in body.items():
        if k in t and k != "currency_symbol":
            try:
                t[k] = max(0.0, float(v))
            except (TypeError, ValueError):
                raise HTTPException(400, f"invalid value for {k}")
    # update as the signed-in owner: RLS + column grant enforce who may change it
    r = httpx.patch(f"{settings.SUPABASE_URL}/rest/v1/sites", params={"id": f"eq.{m['site_id']}"},
                    headers={**user_headers(m["token"]), "Content-Type": "application/json",
                             "Prefer": "return=representation"}, json={"tariff": t}, timeout=10)
    if r.status_code >= 400 or not r.json():
        raise HTTPException(400, "could not save tariff")
    engine.control({"tariff": t})
    return {"ok": True, "tariff": t}


@app.get("/api/sources")
def sources(m=Depends(require_member)):
    vids = sorted(f for f in os.listdir(uploads_dir()) if f.lower().endswith(VIDEO_EXT))
    return {"videos": vids, "pklot": {k: len(v) for k, v in pklot_lots().items()}, "current": engine.source}


@app.post("/api/source")
def set_source(spec: dict, m=Depends(require_owner)):
    if spec.get("kind") == "video":
        name = os.path.basename(spec.get("file", ""))
        spec["path"] = os.path.join(uploads_dir(), name)
        if not os.path.exists(spec["path"]):
            raise HTTPException(404, "video not found")
    try:
        ok, msg = engine.set_source(spec)
    except Exception as e:
        ok, msg = False, str(e)
    return {"ok": ok, "message": msg}


@app.post("/api/upload")
async def upload(video: UploadFile = File(...), m=Depends(require_owner)):
    if not video.filename or not video.filename.lower().endswith(VIDEO_EXT):
        raise HTTPException(400, "unsupported video format")
    name = "".join(c if c.isalnum() or c in "-_." else "_" for c in os.path.basename(video.filename))
    dest = os.path.join(uploads_dir(), name)
    max_bytes = settings.MAX_UPLOAD_MB * 1024 * 1024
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
        raise HTTPException(500, f"Upload failed: {e}")
    try:
        ok, msg = await asyncio.to_thread(engine.set_source, {"kind": "video", "path": dest})
    except Exception as e:
        ok, msg = False, str(e)
    return {"ok": ok, "message": msg, "file": name}


@app.get("/api/snapshot.jpg")
def snapshot(m=Depends(require_member)):
    return Response(engine.snapshot_jpeg(), media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.get("/api/layout")
def get_layout(m=Depends(require_member)):
    return _clean({"slots": engine.slots, "entrance": list(engine.entrance),
                   "frame_size": list(engine.frame_size), "source": engine.source})


@app.post("/api/layout")
def save_layout(body: dict, m=Depends(require_owner)):
    n = engine.save_layout(body.get("slots", []), body.get("entrance"))
    return {"ok": True, "message": f"Saved {n} bays"}


@app.get("/api/hough")
def hough(m=Depends(require_owner)):
    slots, info = engine.hough_preview()
    return _clean({"slots": slots, "info": info})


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
    if engine.clf:
        engine.clf.reload()
    return {"ok": True, "available": engine.clf.available if engine.clf else []}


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
