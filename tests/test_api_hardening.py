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
