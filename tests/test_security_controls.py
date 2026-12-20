import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend import local, main
from backend.security import camera_url, session_key, video_signature


def test_network_display_and_sessions(tmp_path, monkeypatch):
    monkeypatch.setattr(local, "DATA", tmp_path)
    monkeypatch.setenv("ECOPARK_PUBLIC_URL", "https://parking.example")
    headers = {"X-Eco": "1"}
    with TestClient(
        local.app, base_url="https://parking.example", headers=headers
    ) as c:
        assert "code" not in c.get("/local/state?display=true").json()
        assert c.get("/driver").headers["x-frame-options"] == "DENY"
        assert c.post("/local/upload", content=b"file").status_code == 403
        assert (
            c.post(
                "/local/action",
                json={"action": "logout"},
                headers={"Origin": "https://other.example"},
            ).status_code
            == 403
        )
        assert c.post("/local/action", content=b"x" * 132000).status_code == 413
        assert (
            c.post(
                "/local/action", json={"action": "register", "role": "admin"}
            ).status_code
            == 422
        )
        result = c.post(
            "/local/action",
            json={
                "action": "login",
                "email": "admin",
                "password": (tmp_path / "local-admin.txt").read_text(),
            },
        )
        assert result.is_success
        assert all(
            attr in result.headers["set-cookie"].lower()
            for attr in ("httponly", "secure", "samesite=strict")
        )
        token = c.cookies["eco"]
        with local.lock:
            assert local.site.rows("SELECT token FROM tokens") == [
                {"token": session_key(token)}
            ]
        assert c.get("/local/state?display=true").json()["code"]
        assert (
            c.post(
                "/local/upload", files={"video": ("bad.mp4", b"invalid")}
            ).status_code
            == 400
        )
        assert c.post("/local/action", json={"action": "logout"}).is_success
        assert "code" not in c.get("/local/state?display=true").json()


def test_source_policy(monkeypatch):
    approved = "rtsp://camera.example/stream"
    monkeypatch.setenv("ECOPARK_CAMERA_URLS", approved)
    assert camera_url(approved) == approved
    with pytest.raises(HTTPException):
        camera_url("https://other.example/stream")
    assert video_signature(bytes(4) + b"ftypisom", ".mp4")
    assert not video_signature(b"invalid", ".webm")


def test_websocket_origin():
    client = TestClient(main.app)
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(
        "/ws/state", headers={"origin": "https://other.example"}
    ):
        pytest.fail("Unknown browser origin accepted")
