import os
import sys
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend import main, settings  # noqa: E402
from backend.supa import SupabaseStore  # noqa: E402


def _fake_member(token):
    if token == "valid-owner-token":
        return {"id": "u1", "email": "owner@example.com", "name": "Owner", "role": "owner", "site_id": "s1", "token": token}
    return None


def test_supabase_store_tags_is_demo():
    class DummySB:
        pass

    store = SupabaseStore(DummySB(), "site-1")
    store.snapshot("sim", "08:00", "ensemble", 10, 20, 0.5, 0.95, 1.2, 0.5, 0.6, is_demo=True)
    store.event("video_1", "08:01", "arrive", "A1", "saved 10s", is_demo=False)
    store.session("sim", "2026-12-08", "A1", 30.0, 40.0, is_demo=True)

    t1, r1 = store.q.get_nowait()
    t2, r2 = store.q.get_nowait()
    t3, r3 = store.q.get_nowait()

    assert t1 == "occupancy_snapshots" and r1["is_demo"] is True
    assert t2 == "parking_events" and r2["is_demo"] is False
    assert t3 == "parking_sessions" and r3["is_demo"] is True


def test_multi_camera_lifecycle_and_site_update(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    with patch("backend.auth.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                r_list = client.get("/api/cameras", headers={"Authorization": "Bearer valid-owner-token"})
                assert r_list.status_code == 200
                cams = r_list.json()
                assert len(cams) == 1
                assert cams[0]["id"] == "default"

                # Cannot delete the last camera
                r_del_last = client.delete("/api/cameras/default", headers={"Authorization": "Bearer valid-owner-token"})
                assert r_del_last.status_code == 400

                # Create a second camera
                r_add = client.post(
                    "/api/cameras",
                    headers={"Authorization": "Bearer valid-owner-token"},
                    json={"name": "East Gate", "source_spec": {"kind": "sim"}, "active": True},
                )
                assert r_add.status_code == 200
                cam2_id = r_add.json()["id"]

                # Query state for second camera
                r_st = client.get(f"/api/state?camera_id={cam2_id}", headers={"Authorization": "Bearer valid-owner-token"})
                assert r_st.status_code == 200

                # Update site config and verify propagation
                r_site = client.put(
                    "/api/site",
                    headers={"Authorization": "Bearer valid-owner-token"},
                    json={"name": "North Plaza", "address": "100 Main St"},
                )
                assert r_site.status_code == 200
                assert main.engine.cfg["name"] == "North Plaza"
                assert main.engines[cam2_id].cfg["site"]["address"] == "100 Main St"

                # Delete second camera
                r_del = client.delete(f"/api/cameras/{cam2_id}", headers={"Authorization": "Bearer valid-owner-token"})
                assert r_del.status_code == 200
                assert cam2_id not in main.engines
