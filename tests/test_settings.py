import sqlite3

from fastapi.testclient import TestClient

from backend import local


def test_settings_and_recovery(monkeypatch, tmp_path):
    monkeypatch.setattr(local, "DATA", tmp_path)
    headers = {"X-Eco": "1"}
    with TestClient(local.app, headers=headers) as c:

        def post(action, **kw):
            return c.post("/local/action", json={"action": action, **kw})

        def security(action, **kw):
            return c.post("/local/security", json={"action": action, **kw})

        user = "driver@example.org"
        admin = (tmp_path / "local-admin.txt").read_text()
        assert c.get("/local/database").status_code == 403
        assert c.post("/local/settings", json={}).status_code == 403
        assert post(
            "register", name="D", email=user, password="sample-pass-1"
        ).is_success
        assert security("issue", email=user, current="sample-pass-1").status_code == 403
        assert (
            security("change", current="bad", password="sample-pass-2").status_code
            == 403
        )
        assert security(
            "change", current="sample-pass-1", password="sample-pass-2"
        ).is_success
        old = c.cookies["eco"]
        c.cookies.clear()
        assert post("login", email=user, password="sample-pass-1").status_code == 401
        assert post("login", email=user, password="sample-pass-2").is_success
        assert security("sessions").is_success
        assert not local.site.rows(
            "SELECT 1 FROM tokens WHERE token=?", local.session_key(old)
        )
        assert post("logout").is_success
        assert post("login", email="admin", password=admin).is_success
        assert c.get("/local/database").json()["integrity"] == "ok"
        options = {
            "demoMinutes": 3,
            "guests": False,
            "rotation": 20,
            "name": "Lot 7",
            "minutes": 22,
        }
        assert c.post("/local/settings", json=options).is_success
        assert c.post("/local/settings", json={"rotation": 0}).status_code == 422
        assert security("issue", email="admin", current=admin).status_code == 400
        code = security("issue", email=user, current=admin).json()["code"]
        backup = c.post("/local/backup").json()["file"]
        copy = sqlite3.connect(tmp_path.parent / backup)
        for table in ["tokens", "recovery"]:
            assert copy.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
        copy.close()
        assert post("logout").is_success
        assert post("reserve", value="A-01").status_code == 409
        assert (
            security(
                "reset", email=user, code="wrong", password="sample-pass-3"
            ).status_code
            == 400
        )
        assert security(
            "reset", email=user, code=code, password="sample-pass-3"
        ).is_success
        assert (
            security(
                "reset", email=user, code=code, password="sample-pass-4"
            ).status_code
            == 400
        )
        assert post("login", email=user, password="sample-pass-3").is_success
    with TestClient(local.app, headers=headers) as c:
        data = c.get("/local/state").json()
        assert data["config"]["name"] == "Lot 7" and data["minutes"] == 3
        assert data["defaultMinutes"] == 22
