"""Opt in with ECOPARK_TEST_PG_URL for a local role allowed to create test databases."""

import os
import secrets
from urllib.parse import urlsplit

import psycopg
import pytest
from fastapi.testclient import TestClient

from backend import local


@pytest.fixture
def pg(monkeypatch, tmp_path):
    url = os.getenv("ECOPARK_TEST_PG_URL")
    if not url:
        pytest.skip("No disposable PostgreSQL server configured")
    parts = urlsplit(url)
    assert parts.hostname in ("127.0.0.1", "localhost")
    name = "eco_test_" + secrets.token_hex(8)
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute(f"CREATE DATABASE {name}")
        try:
            monkeypatch.setenv("ECOPARK_STORAGE", "postgres")
            monkeypatch.setenv(
                "ECOPARK_DATABASE_URL", parts._replace(path="/" + name).geturl()
            )
            monkeypatch.setattr(local, "DATA", tmp_path)
            local.attempts.clear()
            yield tmp_path
        finally:
            conn.execute(f"DROP DATABASE {name} WITH (FORCE)")
            local.attempts.clear()


def test_postgres_dashboards(pg):
    headers = {"X-Eco": "1"}
    email = "driver@example.org"
    user = {"email": email, "password": "example-pass"}
    with TestClient(local.app, headers=headers) as c:

        def act(action, **data):
            return c.post("/local/action", json=dict(action=action, **data))

        for route in ("/admin", "/driver", "/display", "/staff"):
            assert c.get(route).is_success
        assert act("register", name="Test", **user).is_success
        assert act("register", name="Test", **user).status_code == 409
        assert c.get("/local/database").status_code == 403
        bay = c.get("/local/state").json()["free"][0]
        assert act("reserve", value=bay).is_success
        key = c.get("/local/state").json()["booking"]["pass"]
        assert bay not in c.get("/local/state?display=true").json()["free"]
        assert act("logout").is_success
        assert act("reserve", value=bay).status_code == 409
        admin = (pg / "postgres-admin.txt").read_text()
        assert act("login", email="admin", password=admin).is_success
        assert c.get("/local/database").json()["bookings"] == 1
        assert c.post("/local/backup").status_code == 400
        assert c.post(
            "/local/settings", json={"name": "Lot PG", "minutes": 26}
        ).is_success
        assert act("staff", email=email, value="staff").is_success
        code = c.post(
            "/local/security",
            json={"action": "issue", "email": email, "current": admin},
        ).json()["code"]
        assert act("logout").is_success
        reset = {
            "action": "reset",
            "email": email,
            "password": "new-password",
            "code": code,
        }
        assert c.post("/local/security", json=reset).is_success
        assert c.post("/local/security", json=reset).status_code == 400
        assert act("login", **user).status_code == 401
    with TestClient(local.app, headers=headers) as c:
        assert act("login", email=email, password="new-password").is_success
        state = c.get("/local/state").json()
        assert state["role"] == "staff" and state["config"]["name"] == "Lot PG"
        assert state["defaultMinutes"] == 26
        assert state["booking"]["bay"] == bay
        assert act("redeem", value=key).is_success
        assert act("redeem", value=key).status_code == 409
        assert not (pg / "local.sqlite").exists()
