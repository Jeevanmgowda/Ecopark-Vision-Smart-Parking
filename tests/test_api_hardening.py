import io
import os
import sys
from unittest.mock import patch

from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend import main, settings  # noqa: E402


def _fake_member(token):
    if token == "valid-owner-token":
        return {"id": "u1", "email": "owner@example.com", "name": "Owner", "role": "owner", "site_id": "s1", "token": token}
    return None


def test_ws_state_requires_auth_message(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    with patch("backend.main.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                with client.websocket_connect("/ws/state") as ws:
                    ws.send_json({"token": "bad-token"})
                    with pytest.raises(Exception):
                        ws.receive_text()

                with client.websocket_connect("/ws/state") as ws:
                    ws.send_json({"token": "valid-owner-token"})
                    data = ws.receive_json()
                    assert "status" in data
            assert not main.engine.running


def test_upload_enforces_size_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    monkeypatch.setattr(settings, "MAX_UPLOAD_MB", 1)
    monkeypatch.setattr(main, "uploads_dir", lambda: str(tmp_path))
    with patch("backend.auth.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                big_payload = b"0" * (2 * 1024 * 1024)
                r = client.post(
                    "/api/upload",
                    headers={"Authorization": "Bearer valid-owner-token"},
                    files={"video": ("too_big.mp4", io.BytesIO(big_payload), "video/mp4")},
                )
                assert r.status_code == 413
                assert not (tmp_path / "too_big.mp4").exists()


def test_ws_state_revokes_with_4403(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    monkeypatch.setattr(main, "WS_RECHECK_INTERVAL", 0.01)
    calls = {"n": 0}

    def _revoking_member(token, bypass_cache=False):
        if token != "valid-owner-token":
            return None
        calls["n"] += 1
        if calls["n"] >= 2 and bypass_cache:
            return None
        return _fake_member(token)

    with patch("backend.main.member_for", side_effect=_revoking_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                with client.websocket_connect("/ws/state") as ws:
                    ws.send_json({"token": "valid-owner-token"})
                    data = ws.receive_json()
                    assert "status" in data
                    with pytest.raises(Exception) as exc:
                        for _ in range(10):
                            ws.receive_text()
                    assert getattr(exc.value, "code", None) == 4403


def test_stream_ticket_single_use_and_rejects_query_token(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    with patch("backend.auth.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                r_bad = client.get("/api/video_feed?token=valid-owner-token")
                assert r_bad.status_code == 401

                r_t = client.post("/api/stream_ticket", headers={"Authorization": "Bearer valid-owner-token"})
                assert r_t.status_code == 200
                ticket = r_t.json()["ticket"]
                assert ticket

                # Consume ticket once (validate entry directly without infinite streaming)
                with main._ticket_lock:
                    entry = main._stream_tickets.pop(ticket, None)
                assert entry is not None and entry[1] == "u1"

                # Reusing consumed ticket must fail
                r_reuse = client.get(f"/api/video_feed?ticket={ticket}")
                assert r_reuse.status_code == 401


def test_register_atomic_claim_and_duplicate_409(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    monkeypatch.setattr(settings, "TRUSTED_PROXY", True)
    main._reg_hits.clear()

    class FakeSB:
        def __init__(self):
            self.users = set()

        def admin_create_user(self, email, password, name):
            if email in self.users:
                raise main.UserAlreadyExistsError("User already registered")
            self.users.add(email)
            return {"id": "uid-1"}

        def rpc(self, fn_name, params):
            assert fn_name == "claim_site_member"
            return "owner"

    fake_sb = FakeSB()
    with patch.object(main.Engine, "start", lambda self: None):
        with TestClient(main.app) as client:
            monkeypatch.setattr(main, "sb", fake_sb)
            monkeypatch.setattr(main, "site", {"id": "site-1", "code": "CCP-01"})

            r1 = client.post(
                "/api/register",
                headers={"X-Forwarded-For": "203.0.113.10"},
                json={"email": "owner@example.com", "password": "password123", "name": "Owner"},
            )
            assert r1.status_code == 200
            assert r1.json() == {"ok": True, "role": "owner"}

            r2 = client.post(
                "/api/register",
                headers={"X-Forwarded-For": "203.0.113.11"},
                json={"email": "owner@example.com", "password": "password123", "name": "Owner"},
            )
            assert r2.status_code == 409


def test_pydantic_validation_rejects_invalid_bodies(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    with patch("backend.auth.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                r1 = client.put(
                    "/api/tariff",
                    headers={"Authorization": "Bearer valid-owner-token"},
                    json={"first_hour": -5},
                )
                assert r1.status_code == 422

                r2 = client.patch(
                    "/api/team/u2",
                    headers={"Authorization": "Bearer valid-owner-token"},
                    json={"role": "superadmin"},
                )
                assert r2.status_code == 422


def test_upload_unique_filename_and_rejects_corrupt_video(tmp_path, monkeypatch):
    import cv2
    import numpy as np

    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    monkeypatch.setattr(settings, "MAX_UPLOAD_MB", 5)
    monkeypatch.setattr(main, "uploads_dir", lambda: str(tmp_path))

    # Build a tiny valid mp4 in memory/tmp
    src_vid = tmp_path / "_src.mp4"
    writer = cv2.VideoWriter(str(src_vid), cv2.VideoWriter_fourcc(*"mp4v"), 5.0, (64, 64))
    for _ in range(3):
        writer.write(np.zeros((64, 64, 3), dtype=np.uint8))
    writer.release()
    valid_bytes = src_vid.read_bytes()
    src_vid.unlink()

    with patch("backend.auth.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                r_bad = client.post(
                    "/api/upload",
                    headers={"Authorization": "Bearer valid-owner-token"},
                    files={"video": ("corrupt.mp4", io.BytesIO(b"not-a-real-video"), "video/mp4")},
                )
                assert r_bad.status_code == 400
                assert list(tmp_path.glob("corrupt*")) == []

                with patch.object(main.engine, "set_source", return_value=(True, "ok")):
                    r1 = client.post(
                        "/api/upload",
                        headers={"Authorization": "Bearer valid-owner-token"},
                        files={"video": ("lot.mp4", io.BytesIO(valid_bytes), "video/mp4")},
                    )
                    r2 = client.post(
                        "/api/upload",
                        headers={"Authorization": "Bearer valid-owner-token"},
                        files={"video": ("lot.mp4", io.BytesIO(valid_bytes), "video/mp4")},
                    )
                assert r1.status_code == 200
                assert r2.status_code == 200
                assert r1.json()["file"] != r2.json()["file"]
                assert (tmp_path / r1.json()["file"]).exists()
                assert (tmp_path / r2.json()["file"]).exists()
