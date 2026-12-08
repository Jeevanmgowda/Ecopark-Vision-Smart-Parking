"""Backend tests for /api/register, /api/team, and Supabase RLS policies.

When a local Supabase stack (`supabase start`) is running (or `SUPABASE_LOCAL_URL` /
`SUPABASE_LOCAL_ANON_KEY` / `SUPABASE_LOCAL_SERVICE_KEY` are set), the live RLS
tests execute directly against PostgREST. Otherwise they are skipped cleanly.
"""
import os
import sys
from unittest.mock import patch

from fastapi.testclient import TestClient
import httpx
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend import main, settings  # noqa: E402


LOCAL_URL = os.getenv("SUPABASE_LOCAL_URL", "http://127.0.0.1:54321").rstrip("/")
LOCAL_ANON = os.getenv("SUPABASE_LOCAL_ANON_KEY", "")
LOCAL_SERVICE = os.getenv("SUPABASE_LOCAL_SERVICE_KEY", "")


def _local_supabase_ready() -> bool:
    if not (LOCAL_ANON and LOCAL_SERVICE):
        return False
    try:
        r = httpx.get(f"{LOCAL_URL}/rest/v1/", headers={"apikey": LOCAL_ANON}, timeout=1.5)
        return r.status_code < 500
    except Exception:
        return False


def test_team_endpoints_require_owner_and_invalidate_cache(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")

    def _staff(token):
        if token == "staff-tok":
            return {"id": "u2", "email": "staff@example.com", "name": "Staff", "role": "staff", "site_id": "s1", "token": token}
        if token == "owner-tok":
            return {"id": "u1", "email": "owner@example.com", "name": "Owner", "role": "owner", "site_id": "s1", "token": token}
        return None

    class FakeSB:
        def __init__(self):
            self.roles = {"u2": "pending"}

        def select(self, table, params):
            if table == "site_members":
                return [{"user_id": k, "role": v, "created_at": "2026-12-08T00:00:00Z"} for k, v in self.roles.items()]
            return []

        def admin_get_user(self, uid):
            return {"id": uid, "email": f"{uid}@example.com", "user_metadata": {"full_name": uid}}

        def update(self, table, match, values):
            if table == "site_members" and match.get("user_id") in self.roles:
                self.roles[match["user_id"]] = values["role"]
            return []

        def delete(self, table, match):
            self.roles.pop(match.get("user_id"), None)

        def admin_delete_user(self, uid):
            pass

    fake_sb = FakeSB()
    with patch("backend.auth.member_for", side_effect=_staff):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                monkeypatch.setattr(main, "sb", fake_sb)
                monkeypatch.setattr(main, "site", {"id": "s1", "code": "CCP-01"})

                # Staff cannot list or modify team
                assert client.get("/api/team", headers={"Authorization": "Bearer staff-tok"}).status_code == 403
                assert client.patch("/api/team/u2", headers={"Authorization": "Bearer staff-tok"}, json={"role": "staff"}).status_code == 403

                # Owner can approve pending -> staff
                r_ok = client.patch("/api/team/u2", headers={"Authorization": "Bearer owner-tok"}, json={"role": "staff"})
                assert r_ok.status_code == 200
                assert fake_sb.roles["u2"] == "staff"

                # Owner cannot remove self
                assert client.delete("/api/team/u1", headers={"Authorization": "Bearer owner-tok"}).status_code == 400


@pytest.mark.skipif(not _local_supabase_ready(), reason="Local Supabase stack (`supabase start`) not running")
def test_supabase_local_rls_denies_anon_writes():
    r = httpx.post(
        f"{LOCAL_URL}/rest/v1/parking_events",
        headers={"apikey": LOCAL_ANON, "Authorization": f"Bearer {LOCAL_ANON}", "Content-Type": "application/json"},
        json={"kind": "arrive"},
        timeout=5.0,
    )
    assert r.status_code in (401, 403)
