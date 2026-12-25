"""Two-step sign-in, shared limits, health, error list, caching and startup checks."""

import json
import os
import secrets
import shutil
import subprocess
import sys
import time

import psycopg
import pytest
from fastapi.testclient import TestClient

from backend import container, environment, local, monitor, twofactor
from test_postgres import pg  # noqa: F401
from test_replicas import replica

H = {"X-Eco": "1"}


@pytest.fixture(params=["sqlite", "postgres"])
def folder(request, tmp_path, monkeypatch):
    if request.param == "postgres":
        return request.getfixturevalue("pg")
    monkeypatch.setattr(local, "DATA", tmp_path)
    return tmp_path


def client(**kw):
    return TestClient(local.app, headers=H, **kw)


def act(c, action, **data):
    return c.post("/local/action", json=dict(action=action, **data))


def secure(c, action, **data):
    return c.post("/local/security", json=dict(action=action, **data))


def test_codes_match_the_standard():
    # RFC 6238 appendix B, SHA-1, last six digits.
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    for at, code in ((59, "287082"), (1111111109, "081804"), (20000000000, "353130")):
        assert twofactor.code(secret, at // 30) == code


def test_two_step_sign_in(folder):
    with client() as c:
        password = next(folder.glob("*-admin.txt")).read_text()
        who = dict(email="admin", password=password)
        assert secure(c, "factorStart", current=password).status_code == 403
        assert act(c, "login", **who).is_success
        assert secure(c, "factorStart", current="wrong-password").status_code == 403
        secret = secure(c, "factorStart", current=password).json()["secret"]
        assert act(c, "login", **who).is_success  # not on until a code confirms it
        now = int(time.time()) // 30
        assert secure(c, "factorConfirm", code="000000x").status_code == 401
        first = twofactor.code(secret, now - 1)
        assert secure(c, "factorConfirm", code=first).is_success
        assert c.get("/local/state").json()["profile"]["factor"] == 1
        assert act(c, "logout").is_success

        assert act(c, "login", email="admin", password="wrong-password").status_code == 401
        assert act(c, "login", **who).status_code == 428
        assert act(c, "login", **who, code=first).status_code == 401  # used
        assert c.get("/local/state").json()["role"] == "guest"
        code = twofactor.code(secret, now)
        assert act(c, "login", **who, code=code[:3] + " " + code[3:]).is_success
        assert secure(c, "factorStart", current=password).status_code == 409
        key = secure(c, "backup", current=password).json()["code"]
        assert secure(c, "factorOff", current=password, code="123").status_code == 401
        # The recovery key is the way back in without the phone.
        assert act(c, "logout").is_success
        assert secure(c, "reset", email="admin", code=key, password="another-pass-1").is_success
        assert act(c, "login", email="admin", password="another-pass-1").is_success


def test_code_guessing_is_limited(folder):
    with client() as c:
        password = next(folder.glob("*-admin.txt")).read_text()
        for _ in range(10):
            with local.lock:
                local.prefs.throttle(local.site.store, "code|admin", 10, 900)
        assert act(c, "login", email="admin", password=password, code="1").status_code == 429
        assert act(c, "login", email="admin", password="wrong", code="1").status_code == 401


def test_sign_in_limit_is_shared_by_instances(pg):
    a, b = replica(pg / "a"), replica(pg / "b")
    with TestClient(a.app, headers=H) as x, TestClient(b.app, headers=H) as y:
        while time.time() % 60 > 45:  # stay inside one window
            time.sleep(1)
        seen = [
            act(c, "login", email="no@example.org", password="wrong-pass").status_code
            for _ in range(8)
            for c in (x, y)
        ]
        assert seen == [401] * 15 + [429]


def test_other_database_roles_see_nothing(pg):
    with client() as c:
        assert c.get("/local/ready").json()["ready"]
        with psycopg.connect(os.environ["ECOPARK_DATABASE_URL"], autocommit=True) as db:
            open_tables = db.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname='ecopark' AND NOT rowsecurity"
            ).fetchall()
            assert open_tables == []
            db.execute("CREATE ROLE eco_outsider")
            try:
                db.execute("GRANT USAGE ON SCHEMA ecopark TO eco_outsider")
                db.execute("GRANT SELECT ON ALL TABLES IN SCHEMA ecopark TO eco_outsider")
                assert db.execute("SELECT COUNT(*) FROM ecopark.accounts").fetchone()[0] == 1
                db.execute("SET ROLE eco_outsider")
                assert db.execute("SELECT COUNT(*) FROM ecopark.accounts").fetchone()[0] == 0
                db.execute("RESET ROLE")
            finally:
                db.execute("DROP OWNED BY eco_outsider")
                db.execute("DROP ROLE eco_outsider")


def test_health_and_errors(folder, capsys, monkeypatch):
    with client() as c:
        assert c.get("/local/health").json()["status"] == "ok"
        assert c.get("/local/ready").json() == dict(
            ready=True, database=True, simulator=True, models=True
        )
        assert c.get("/local/errors").status_code == 403
        sent = dict(kind="TypeError", place="/admin", message="me@example.org at https://x.org/?a=1")
        assert c.post("/local/errors", json=sent).is_success
        assert c.post("/local/errors", json=sent).is_success
        assert c.post("/local/errors", json=dict(sent, message="x" * 401)).status_code == 422
        password = next(folder.glob("*-admin.txt")).read_text()
        assert act(c, "login", email="admin", password=password).is_success

        def fail(*_):
            raise ValueError("private detail")

        monkeypatch.setattr(monitor, "recent", fail)
        broken = c.get("/local/errors")
        assert broken.status_code == 500 and "private" not in broken.text
        assert broken.headers["x-frame-options"] == "DENY"
        monkeypatch.undo()
        if local.site.pg is False:
            monkeypatch.setattr(local, "DATA", folder)
        rows = {r["source"]: r for r in c.get("/local/errors").json()}
        assert rows["browser"]["count"] == 2
        assert rows["browser"]["message"] == "[email] at [address]"
        assert rows["server"]["kind"] == "ValueError" and "fail" in rows["server"]["place"]
        assert rows["server"]["id"] in broken.json()["detail"]
        for _ in range(8):
            c.post("/local/errors", json=sent)
        assert c.post("/local/errors", json=sent).status_code == 429
        local.site.worker.kill()
        local.site.worker.wait()
        with local.lock:
            assert c.get("/local/health").is_success
    lines = [json.loads(x) for x in capsys.readouterr().out.splitlines() if x.startswith("{")]
    assert any(x["event"] == "error" and x["source"] == "server" for x in lines)
    assert password not in json.dumps(lines) and "private detail" not in json.dumps(lines)


def test_bad_simulator_values_are_refused(folder):
    with client() as c:
        password = next(folder.glob("*-admin.txt")).read_text()
        assert act(c, "login", email="admin", password=password).is_success
        for value in ("inf", "nan", "abc", "1e999", "4"):
            assert act(c, "speed", value=value).status_code == 400, value
        for value in ("²", "0", "121", "9" * 500):
            assert act(c, "minutes", value=value).status_code == 409, value
        assert act(c, "speed", value="2").is_success
        assert act(c, "minutes", value="20").is_success


def test_caching(folder):
    with client() as c:
        page = c.get("/driver")
        assert page.headers["cache-control"] == "no-cache"
        name = next(f.name for f in (local.DIST / "assets").glob("Local-*.js"))
        assert f'rel="modulepreload" href="/assets/{name}"' in page.text
        assert "immutable" in c.get(f"/assets/{name}").headers["cache-control"]
        assert c.get("/assets/theme.js").headers["cache-control"] == "public, max-age=300"
        assert c.get("/assets/Gone-abcdefgh.js").headers["cache-control"] == "no-store"
        assert c.get("/local/state").headers["cache-control"] == "no-store"


def test_flags(folder, monkeypatch):
    monkeypatch.setenv("ECOPARK_FLAGS", "registration=off, two_factor=off,webcam=off")
    with client() as c:
        flags = c.get("/local/state").json()["flags"]
        assert flags == dict(webcam=False, registration=False, two_factor=False, error_reports=True)
        user = dict(email="a@example.org", password="example-pass", name="A")
        assert act(c, "register", **user).status_code == 403
        password = next(folder.glob("*-admin.txt")).read_text()
        assert act(c, "login", email="admin", password=password).is_success
        assert secure(c, "factorStart", current=password).status_code == 403
        assert c.post("/local/source", json={"action": "browser"}).status_code == 409


@pytest.mark.parametrize(
    "name,value",
    [
        ("ECOPARK_STORAGE", "mysql"),
        ("ECOPARK_PUBLIC_URL", "example.org/path"),
        ("ECOPARK_DATABASE_URL", "http://user:hunter2@host"),
        ("ECOPARK_CAMERA_URLS", "file:///etc/passwd"),
        ("ECOPARK_FLAGS", "typo=on"),
    ],
)
def test_startup_refuses_a_bad_environment(name, value, monkeypatch):
    monkeypatch.setenv(name, value)
    with pytest.raises(RuntimeError) as problem:
        environment.validate()
    assert name in str(problem.value) and "hunter2" not in str(problem.value)


def test_staging_forgets_production(monkeypatch):
    for name in ("DATABASE_URL", "POSTGRES_PASSWORD", "PGPASSWORD", "ECOPARK_DATABASE_URL"):
        monkeypatch.setenv(name, "postgresql://production.example/db")
    for name in ("ECOPARK_CONTAINER", "ECOPARK_BACKEND_URL", "ECOPARK_STORAGE", "ECOPARK_PUBLIC_URL"):
        monkeypatch.setenv(name, "")
    monkeypatch.setenv("VERCEL_ENV", "preview")
    monkeypatch.setenv("VERCEL_URL", "eco-git-branch.vercel.app")
    container.configure()
    assert os.environ["ECOPARK_STORAGE"] == "sqlite"
    assert not [v for v in os.environ.values() if "production.example" in v]


@pytest.mark.skipif(not shutil.which("pg_dump"), reason="PostgreSQL client tools are missing")
def test_backup_restores(pg, monkeypatch, tmp_path):
    with client() as c:
        user = dict(email="keep@example.org", password="example-pass", name="Keep")
        assert act(c, "register", **user).is_success
        assert act(c, "reserve", value=c.get("/local/state").json()["free"][0]).is_success
    url = os.environ["ECOPARK_DATABASE_URL"]
    tool = [sys.executable, "-m", "tools.backup_postgres"]
    subprocess.run([*tool, str(tmp_path / "b")], check=True)
    file = next((tmp_path / "b").glob("*.dump"))
    assert file.stat().st_mode & 0o077 == 0 or os.name == "nt"
    refused = subprocess.run([*tool, "--restore", str(file)], capture_output=True, text=True)
    assert refused.returncode and "already holds" in refused.stderr
    name = "eco_restore_" + secrets.token_hex(6)
    with psycopg.connect(url, autocommit=True) as db:
        db.execute(f"CREATE DATABASE {name}")
        try:
            monkeypatch.setenv("ECOPARK_DATABASE_URL", url.rsplit("/", 1)[0] + "/" + name)
            subprocess.run([*tool, "--restore", str(file)], check=True)
            local.attempts.clear()
            with client() as c:
                assert c.get("/local/state").json()["role"] == "guest"
                assert act(c, "login", email=user["email"], password=user["password"]).is_success
                assert c.get("/local/state").json()["booking"]["state"] == "held"
        finally:
            db.execute(f"DROP DATABASE {name} WITH (FORCE)")


def test_shared_visitor_view_is_fresh_and_private(folder):
    with client() as c, client() as other:
        password = next(folder.glob("*-admin.txt")).read_text()
        assert act(c, "login", email="admin", password=password).is_success
        for _ in range(5):
            before = other.get("/local/state").json()
            assert before["role"] == "guest" and before["profile"] is None
            assert not before.get("staff")
            bay = before["free"][0]
            assert act(c, "reserve", value=bay).is_success
            # Another visitor sees the change on the very next request.
            assert bay not in other.get("/local/state").json()["free"]
            assert c.get("/local/state").json()["role"] == "admin"
            assert act(c, "cancel").is_success
