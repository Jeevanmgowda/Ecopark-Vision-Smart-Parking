"""Thin Supabase client (PostgREST + Auth REST) and a non-blocking writer for the CV engine."""
import json
import os
import queue
import sqlite3
import threading
import time

import httpx

from . import settings
from ecopark import path


def _server_headers(prefer=None):
    key = settings.SUPABASE_SECRET_KEY
    h = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # legacy service_role JWT
        h["Authorization"] = f"Bearer {key}"
    if prefer:
        h["Prefer"] = prefer
    return h


class UserAlreadyExistsError(RuntimeError):
    """Raised when Supabase Auth reports that an email is already registered."""


class Supabase:
    """Server-side access with the secret key (bypasses RLS - keep on the server)."""

    def __init__(self):
        self.url = settings.SUPABASE_URL
        self.http = httpx.Client(timeout=15)

    # ------------------------------------------------------------ PostgREST
    def select(self, table, params):
        r = self.http.get(f"{self.url}/rest/v1/{table}", params=params, headers=_server_headers())
        r.raise_for_status()
        return r.json()

    def insert(self, table, rows, upsert_on=None):
        prefer = "return=minimal"
        params = None
        if upsert_on:
            prefer += ",resolution=merge-duplicates"
            params = {"on_conflict": upsert_on}
        r = self.http.post(f"{self.url}/rest/v1/{table}", json=rows, params=params, headers=_server_headers(prefer))
        r.raise_for_status()

    def update(self, table, match, values):
        params = {k: f"eq.{v}" for k, v in match.items()}
        r = self.http.patch(f"{self.url}/rest/v1/{table}", params=params, json=values,
                            headers=_server_headers("return=representation"))
        r.raise_for_status()
        return r.json()

    # ------------------------------------------------------------ Auth
    def get_user(self, access_token):
        r = self.http.get(f"{self.url}/auth/v1/user", headers={
            "apikey": settings.SUPABASE_PUBLISHABLE_KEY, "Authorization": f"Bearer {access_token}"})
        return r.json() if r.status_code == 200 else None

    def admin_create_user(self, email, password, full_name):
        h = _server_headers()
        r = self.http.post(f"{self.url}/auth/v1/admin/users", headers=h, json={
            "email": email, "password": password, "email_confirm": True, "user_metadata": {"full_name": full_name}})
        if r.status_code >= 400:
            body_l = r.text.lower()
            if r.status_code in (409, 422) and ("already" in body_l or "exists" in body_l or "registered" in body_l):
                raise UserAlreadyExistsError(r.text)
            raise RuntimeError(r.text)
        return r.json()

    def rpc(self, fn_name, params):
        r = self.http.post(f"{self.url}/rest/v1/rpc/{fn_name}", json=params, headers=_server_headers())
        r.raise_for_status()
        return r.json()

    def admin_get_user(self, uid):
        r = self.http.get(f"{self.url}/auth/v1/admin/users/{uid}", headers=_server_headers())
        return r.json() if r.status_code == 200 else None

    def admin_delete_user(self, uid):
        r = self.http.delete(f"{self.url}/auth/v1/admin/users/{uid}", headers=_server_headers())
        r.raise_for_status()

    def delete(self, table, match):
        params = {k: f"eq.{v}" for k, v in match.items()}
        r = self.http.delete(f"{self.url}/rest/v1/{table}", params=params, headers=_server_headers())
        r.raise_for_status()

    def storage_upload(self, bucket: str, obj_path: str, data: bytes, content_type: str = "application/octet-stream"):
        h = _server_headers()
        h["Content-Type"] = content_type
        h["x-upsert"] = "true"
        r = self.http.post(f"{self.url}/storage/v1/object/{bucket}/{obj_path}", content=data, headers=h)
        r.raise_for_status()
        return r.json()

    def storage_download(self, bucket: str, obj_path: str) -> bytes:
        h = _server_headers()
        h.pop("Content-Type", None)
        r = self.http.get(f"{self.url}/storage/v1/object/{bucket}/{obj_path}", headers=h)
        r.raise_for_status()
        return r.content


class SupabaseStore:
    """Implements the engine's Store interface; rows are queued and flushed in batches every ~2 s."""

    def __init__(self, sb: Supabase, site_id: str):
        self.sb, self.site_id = sb, site_id
        self.q = queue.Queue()
        self.errors = 0
        self.last_error = None
        self._stop = threading.Event()
        self._outbox_lock = threading.Lock()
        outbox_path = path("data", "supabase-outbox.db")
        os.makedirs(os.path.dirname(outbox_path), exist_ok=True)
        self._outbox = sqlite3.connect(outbox_path, check_same_thread=False, timeout=30)
        self._outbox.execute("PRAGMA journal_mode=WAL")
        self._outbox.execute("PRAGMA busy_timeout=30000")
        self._outbox.execute("CREATE TABLE IF NOT EXISTS pending_writes (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, payload TEXT NOT NULL)")
        self._outbox.commit()
        threading.Thread(target=self._loop, daemon=True).start()

    def close(self):
        self._stop.set()

    def _put(self, table, row):
        row["site_id"] = self.site_id
        self.q.put((table, row))

    def snapshot(self, source, clock, method, free, total, occ, acc, co2, fuel, f30, is_demo=False, **extra):
        self._put("occupancy_snapshots", {
            "source": source, "clock": clock, "method": method, "free": free, "total": total,
            "occupancy": occ, "accuracy": acc, "co2_saved_kg": co2, "fuel_saved_l": fuel, "forecast30": f30,
            "is_demo": bool(is_demo),
            "x_hours": extra.get("x_hours"), "co2_unguided_kg": extra.get("co2_unguided_kg"),
            "co2_guided_kg": extra.get("co2_guided_kg"), "revenue": extra.get("revenue"), "entries": extra.get("entries")})

    def event(self, source, clock, kind, slot="", detail="", is_demo=False):
        self._put("parking_events", {"source": source, "clock": clock, "kind": kind, "bay": slot or None,
                                     "detail": detail or None, "is_demo": bool(is_demo)})

    def saving(self, source, clock, slot, su, sg, fuel, co2, is_demo=False):
        self._put("emission_savings", {"source": source, "clock": clock, "bay": slot or None,
                                       "search_unguided_s": su, "search_guided_s": sg,
                                       "fuel_saved_l": fuel, "co2_saved_kg": co2, "is_demo": bool(is_demo)})

    def session(self, source, day_key, bay, stay_min, fee, is_demo=False):
        self._put("parking_sessions", {"source": source, "day_key": day_key, "bay": bay,
                                       "stay_min": stay_min, "fee": round(fee, 2), "is_demo": bool(is_demo)})

    def alert(self, camera_id, kind, level, message):
        self._put("alerts", {"camera_id": camera_id, "kind": kind, "level": level, "message": message})

    def rows(self, table, limit=5000):  # kept for interface compatibility
        return [], []

    @property
    def pending(self):
        with self._outbox_lock:
            return self._outbox.execute("SELECT count(*) FROM pending_writes").fetchone()[0] + self.q.qsize()

    def _persist_queued(self):
        items = []
        try:
            while True:
                table, row = self.q.get_nowait()
                items.append((table, json.dumps(row, separators=(",", ":"))))
        except queue.Empty:
            pass
        if items:
            with self._outbox_lock:
                self._outbox.executemany("INSERT INTO pending_writes(table_name,payload) VALUES(?,?)", items)
                self._outbox.commit()

    def _flush_outbox(self):
        with self._outbox_lock:
            rows = self._outbox.execute(
                "SELECT id,table_name,payload FROM pending_writes ORDER BY id LIMIT 500"
            ).fetchall()
        if not rows:
            return
        # Flush contiguous table batches so the original enqueue order is preserved.
        table = rows[0][1]
        group = []
        for row in rows:
            if row[1] != table:
                break
            group.append(row)
        try:
            self.sb.insert(table, [json.loads(row[2]) for row in group])
            with self._outbox_lock:
                self._outbox.executemany("DELETE FROM pending_writes WHERE id=?", [(row[0],) for row in group])
                self._outbox.commit()
            self.last_error = None
        except Exception as e:  # retain the batch for ordered replay after connectivity returns
            self.errors += 1
            self.last_error = f"{table}: {e}"
            print("[supabase] write queued for retry:", self.last_error)

    def _loop(self):
        while not self._stop.wait(2.0):
            try:
                self._persist_queued()
                self._flush_outbox()
            except Exception as e:
                self.errors += 1
                self.last_error = f"outbox: {e}"
                print("[supabase] outbox error:", self.last_error)


class SupabaseLayouts:
    def __init__(self, sb: Supabase, site_id: str):
        self.sb, self.site_id = sb, site_id

    def get(self, key):
        try:
            rows = self.sb.select("camera_layouts", {"site_id": f"eq.{self.site_id}", "source_key": f"eq.{key}",
                                                     "select": "slots,entrance"})
        except Exception:
            return None, None
        return (rows[0]["slots"], rows[0]["entrance"]) if rows else (None, None)

    def put(self, key, slots, entrance):
        try:
            self.sb.insert("camera_layouts", [{"site_id": self.site_id, "source_key": key, "slots": slots,
                                               "entrance": entrance, "updated_at": "now()"}],
                           upsert_on="site_id,source_key")
        except Exception as e:
            print("[supabase] layout save failed:", e)
