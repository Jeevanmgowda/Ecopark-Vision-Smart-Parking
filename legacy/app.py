"""EcoPark Vision - web server (dashboard, entry display, REST + SSE API).

    python app.py                 # http://localhost:5000
    python app.py --source video --video uploads/sample_parking_lot.mp4
    python app.py --pi            # on a Raspberry Pi: Pi camera + MAX7219 LED sign
"""
import argparse
import csv
import io
import json
import os
import time

from datetime import timedelta

from flask import (Flask, Response, jsonify, redirect, render_template, request, send_file, session,
                   url_for)

from ecopark import load_config, path
from ecopark.auth import LoginThrottle, ensure_admin, secret_key, set_user, verify
from ecopark.camera import pklot_lots
from ecopark.engine import Engine, uploads_dir

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024 * 1024  # 1 GB uploads
app.config.update(SECRET_KEY=secret_key(), SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
                  PERMANENT_SESSION_LIFETIME=timedelta(hours=12))
throttle = LoginThrottle()
PUBLIC = {"login", "logout", "static", "display_page", "sign_events"}
engine: Engine = None
VIDEO_EXT = (".mp4", ".avi", ".mov", ".mkv", ".m4v", ".webm")


# ------------------------------------------------------------------ auth
@app.before_request
def require_login():
    if request.endpoint in PUBLIC or session.get("user"):
        return None
    if request.path.startswith(("/api/", "/events", "/video_feed")):
        return jsonify({"ok": False, "message": "authentication required"}), 401
    return redirect(url_for("login", next=request.path))


@app.route("/login", methods=["GET", "POST"])
def login():
    error = None
    lot = load_config().get("name", "ParkSense AI")
    if request.method == "POST":
        ip = request.remote_addr or "?"
        if throttle.blocked(ip):
            error = "Too many attempts. Try again in a minute."
        else:
            user = verify(request.form.get("username", "").strip(), request.form.get("password", ""))
            if user:
                throttle.ok(ip)
                session.clear()
                session.permanent = bool(request.form.get("remember"))
                session["user"] = user
                nxt = request.args.get("next", "/")
                return redirect(nxt if nxt.startswith("/") and not nxt.startswith("//") else "/")
            throttle.fail(ip)
            error = "Incorrect username or password."
    return render_template("login.html", error=error, lot=lot)


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route("/api/me")
def api_me():
    return jsonify(session["user"])


@app.route("/api/account/password", methods=["POST"])
def api_password():
    d = request.get_json(force=True) or {}
    u = session["user"]
    if not verify(u["username"], d.get("current", "")):
        return jsonify({"ok": False, "message": "Current password is incorrect."}), 400
    new = d.get("new", "")
    if len(new) < 8:
        return jsonify({"ok": False, "message": "Use at least 8 characters."}), 400
    set_user(u["username"], new, name=u["name"], role=u["role"])
    return jsonify({"ok": True, "message": "Password updated."})


# ------------------------------------------------------------------ pages
@app.route("/")
def dashboard():
    return render_template("dashboard.html", user=session["user"], lot=load_config())


@app.route("/display")
def display_page():
    return render_template("display.html")


# ------------------------------------------------------------------ streams
@app.route("/video_feed")
def video_feed():
    def gen():
        last = None
        while True:
            j = engine.jpeg
            if j is not None and j is not last:
                last = j
                yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + j + b"\r\n"
            time.sleep(0.04)
    return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=frame")


@app.route("/sign_events")
def sign_events():
    """Public feed for the entry sign: only the sign text, nothing else."""
    def gen():
        while True:
            payload = json.dumps({"sign": (engine.state or {}).get("sign")})
            yield f"data: {payload}\n\n"
            time.sleep(1.0)
    return Response(gen(), mimetype="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.route("/events")
def events():
    def gen():
        while True:
            s = engine.state or {"status": engine.status, "status_msg": engine.status_msg}
            if not engine.state:
                s = {"status": engine.status, "status_msg": engine.status_msg}
            yield f"data: {json.dumps(s, default=float)}\n\n"
            time.sleep(0.5)
    return Response(gen(), mimetype="text/event-stream", headers={"Cache-Control": "no-cache"})


# ------------------------------------------------------------------ API
@app.route("/api/state")
def api_state():
    return jsonify(engine.state or {"status": engine.status, "status_msg": engine.status_msg})


@app.route("/api/history")
def api_history():
    return jsonify(engine.history_list())


@app.route("/api/control", methods=["POST"])
def api_control():
    return jsonify({"ok": True, "message": engine.control(request.get_json(force=True) or {})})


@app.route("/api/sources")
def api_sources():
    vids = sorted(f for f in os.listdir(uploads_dir()) if f.lower().endswith(VIDEO_EXT))
    return jsonify({"videos": vids, "pklot": {k: len(v) for k, v in pklot_lots().items()}})


@app.route("/api/source", methods=["POST"])
def api_source():
    spec = request.get_json(force=True) or {}
    if spec.get("kind") == "video":
        name = os.path.basename(spec.get("file", ""))
        spec["path"] = os.path.join(uploads_dir(), name)
        if not os.path.exists(spec["path"]):
            return jsonify({"ok": False, "message": "video not found"}), 404
    try:
        ok, msg = engine.set_source(spec)
    except Exception as e:
        ok, msg = False, str(e)
    return jsonify({"ok": ok, "message": msg})


@app.route("/api/upload", methods=["POST"])
def api_upload():
    f = request.files.get("video")
    if not f or not f.filename.lower().endswith(VIDEO_EXT):
        return jsonify({"ok": False, "message": "please upload a video file (" + ", ".join(VIDEO_EXT) + ")"}), 400
    name = "".join(c if c.isalnum() or c in "-_." else "_" for c in os.path.basename(f.filename))
    dest = os.path.join(uploads_dir(), name)
    f.save(dest)
    try:
        ok, msg = engine.set_source({"kind": "video", "path": dest})
    except Exception as e:
        ok, msg = False, str(e)
    return jsonify({"ok": ok, "message": msg, "file": name})


@app.route("/api/snapshot.jpg")
def api_snapshot():
    return Response(engine.snapshot_jpeg(), mimetype="image/jpeg", headers={"Cache-Control": "no-store"})


@app.route("/api/layout", methods=["GET", "POST"])
def api_layout():
    if request.method == "POST":
        d = request.get_json(force=True) or {}
        n = engine.save_layout(d.get("slots", []), d.get("entrance"))
        return jsonify({"ok": True, "message": f"saved {n} bays for {engine.source['name']}"})
    return jsonify({"slots": engine.slots, "entrance": list(engine.entrance),
                    "frame_size": list(engine.frame_size), "source": engine.source})


@app.route("/api/hough")
def api_hough():
    slots, info = engine.hough_preview()
    return jsonify({"slots": slots, "info": info})


@app.route("/api/metrics")
def api_metrics():
    fp = path("reports", "metrics.json")
    if not os.path.exists(fp):
        return jsonify({})
    with open(fp, "r", encoding="utf-8") as f:
        return jsonify(json.load(f))


@app.route("/api/retrain", methods=["POST"])
def api_retrain():
    return jsonify({"ok": engine.retrain_sim()})


@app.route("/api/reload_models", methods=["POST"])
def api_reload():
    if engine.clf:
        engine.clf.reload()
    return jsonify({"ok": True, "available": engine.clf.available if engine.clf else []})


@app.route("/api/export/<table>.csv")
def api_export(table):
    if table not in ("snapshots", "events", "savings"):
        return "unknown table", 404
    cols, rows = engine.store.rows(table, limit=100000)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(cols)
    w.writerows(rows)
    data = io.BytesIO(buf.getvalue().encode("utf-8"))
    return send_file(data, mimetype="text/csv", as_attachment=True, download_name=f"ecopark_{table}.csv")


def main():
    global engine
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=5000)
    ap.add_argument("--source", choices=["sim", "video", "webcam", "dataset", "picamera"], default="sim")
    ap.add_argument("--video", help="video file / RTSP URL for --source video")
    ap.add_argument("--webcam", type=int, default=0)
    ap.add_argument("--lot", default="UFPR04", help="PKLot lot for --source dataset")
    ap.add_argument("--pi", action="store_true", help="Raspberry Pi mode: Pi camera + MAX7219 LED sign")
    a = ap.parse_args()
    created = ensure_admin()
    if created:
        print(f"\n  First run: owner account 'admin' created. Password saved in {created}\n")
    engine = Engine(hardware_display=a.pi)
    engine.start()
    src = "picamera" if a.pi else a.source
    if src != "sim":
        while engine.status != "running":
            time.sleep(0.5)
        spec = {"kind": src, "path": a.video, "index": a.webcam, "lot": a.lot}
        if src == "video" and a.video and a.video.startswith(("rtsp://", "http")):
            spec = {"kind": "url", "url": a.video}
        print(engine.set_source(spec))
    print(f"\n  EcoPark Vision dashboard ->  http://{a.host}:{a.port}/\n  Entry display            ->  http://{a.host}:{a.port}/display\n")
    app.run(host=a.host, port=a.port, threaded=True, debug=False)


if __name__ == "__main__":
    main()
