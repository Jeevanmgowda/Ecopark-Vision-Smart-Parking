"""Thin Supabase client (PostgREST + Auth REST) and a non-blocking writer for the CV engine."""
import queue
import threading
import time

import httpx

from . import settings


def _server_headers(prefer=None):
    key = settings.SUPABASE_SECRET_KEY
    h = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # legacy service_role JWT
        h["Authorization"] = f"Bearer {key}"
    if prefer:
        h["Prefer"] = prefer
    return h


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
            raise RuntimeError(r.text)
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

    def admin_find_user(self, email):
        r = self.http.get(f"{self.url}/auth/v1/admin/users", headers=_server_headers(), params={"per_page": 1000})
        r.raise_for_status()
        return next((u for u in r.json().get("users", []) if u.get("email", "").lower() == email.lower()), None)


class SupabaseStore:
    """Implements the engine's Store interface; rows are queued and flushed in batches every ~2 s."""

    def __init__(self, sb: Supabase, site_id: str):
        self.sb, self.site_id = sb, site_id
        self.q = queue.Queue()
        self.errors = 0
        self.last_error = None
        threading.Thread(target=self._loop, daemon=True).start()

    def _put(self, table, row):
        row["site_id"] = self.site_id
        self.q.put((table, row))

    def snapshot(self, source, clock, method, free, total, occ, acc, co2, fuel, f30, **extra):
        self._put("occupancy_snapshots", {
            "source": source, "clock": clock, "method": method, "free": free, "total": total,
            "occupancy": occ, "accuracy": acc, "co2_saved_kg": co2, "fuel_saved_l": fuel, "forecast30": f30,
            "x_hours": extra.get("x_hours"), "co2_unguided_kg": extra.get("co2_unguided_kg"),
            "co2_guided_kg": extra.get("co2_guided_kg"), "revenue": extra.get("revenue"), "entries": extra.get("entries")})

    def event(self, source, clock, kind, slot="", detail=""):
        self._put("parking_events", {"source": source, "clock": clock, "kind": kind, "bay": slot or None,
                                     "detail": detail or None})

    def saving(self, source, clock, slot, su, sg, fuel, co2):
        self._put("emission_savings", {"source": source, "clock": clock, "bay": slot or None,
                                       "search_unguided_s": su, "search_guided_s": sg,
                                       "fuel_saved_l": fuel, "co2_saved_kg": co2})

    def session(self, source, day_key, bay, stay_min, fee):
        self._put("parking_sessions", {"source": source, "day_key": day_key, "bay": bay,
                                       "stay_min": stay_min, "fee": round(fee, 2)})

    def rows(self, table, limit=5000):  # kept for interface compatibility
        return [], []

    def _loop(self):
        while True:
            time.sleep(2.0)
            batch = {}
            try:
                while True:
                    t, r = self.q.get_nowait()
                    batch.setdefault(t, []).append(r)
            except queue.Empty:
                pass
            for table, rows in batch.items():
                for i in range(0, len(rows), 500):
                    try:
                        self.sb.insert(table, rows[i:i + 500])
                    except Exception as e:  # keep the engine running if the network drops
                        self.errors += 1
                        self.last_error = f"{table}: {e}"
                        print("[supabase] write failed:", self.last_error)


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
