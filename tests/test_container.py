"""Verify a cutover from the hosted schema without using a production account."""

import hashlib
import os
import secrets

import psycopg
from fastapi.testclient import TestClient

from backend import container, local
import time
from test_postgres import pg  # noqa: F401


def test_container(pg, monkeypatch):
    password = secrets.token_hex(12)
    salt = secrets.token_hex(16)
    digest = hashlib.scrypt(
        password.encode(), salt=salt.encode(), n=16384, r=8, p=1
    ).hex()
    url = os.environ["ECOPARK_DATABASE_URL"]
    with psycopg.connect(url) as conn:
        conn.execute("CREATE SCHEMA eco_web")
        conn.execute("""
            CREATE TABLE eco_web.lot(id integer,data jsonb);
            INSERT INTO eco_web.lot VALUES(1,'{"config":{"name":"Imported"},"minutes":11,"passes":[]}');
            CREATE TABLE eco_web.sessions(id text,owner text,expiry float8);
            CREATE TABLE eco_web.invitations(email text,token text,expiry float8);
            CREATE TABLE eco_web.samples(ts float8,used integer,capacity integer,free integer);
            CREATE TABLE eco_web.history(id integer,owner text,bay text,state text,created float8);
        """)
        conn.execute(
            "CREATE TABLE eco_web.accounts(email text, digest text, role text, name text, vehicle text, preference text)"
        )
        conn.execute("ALTER TABLE eco_web.accounts ADD COLUMN backup text")
        conn.execute(
            "INSERT INTO eco_web.accounts VALUES('admin',%s,'admin','Operator','','Nearest')",
            (salt + "." + digest,),
        )
    for key in ("ECOPARK_CONTAINER", "ECOPARK_PUBLIC_URL", "ECOPARK_BACKEND_URL"):
        monkeypatch.setenv(key, "")
    container.configure()
    origin = os.environ["ECOPARK_PUBLIC_URL"]
    with TestClient(
        local.app, base_url=origin, headers={"X-Eco": "1", "Origin": origin}
    ) as c:

        def post(action, **data):
            return c.post("/local/action", json=dict(action=action, **data))

        def security(action, **data):
            return c.post("/local/security", json=dict(action=action, **data))

        assert 'data-local="true"' in c.get("/admin").text
        assert post("login", email="admin", password=password).is_success
        assert c.get("/local/state").json()["config"]["name"] == "Imported"
        assert len(c.get("/local/state").json()["videos"]) >= 24
        email = "second@example.org"
        code = security("invite", current=password, email=email).json()["code"]
        user = dict(name="Second", email=email, password=password, code=code)
        assert post("joinAdmin", **user).is_success
        assert post("joinAdmin", **user).status_code == 400
        assert c.get("/local/state").json()["role"] == "admin"
        key = security("backup", current=password).json()["code"]
        assert post("logout").is_success
        reset = dict(email=email, code=key, password=secrets.token_hex(12))
        assert security("reset", **reset).is_success
        assert security("reset", **reset).status_code == 400
        assert post("login", email=email, password=reset["password"]).is_success
        video = "camera_demo_ufpr05_cloudy_2013-03-14.mp4"
        assert c.post(
            "/local/source", json={"action": "video", "value": video}
        ).is_success
        for _ in range(60):
            if c.get("/local/frame?raw=true").content.startswith(b"\xff\xd8"):
                break
            time.sleep(0.1)
        else:
            raise AssertionError("No camera frame")
        assert c.post("/local/source", json={"action": "disconnect"}).is_success
        (pg / "observations-replay.db").unlink()
        assert post("login",email="admin",password=password).is_success
        old_cookie = c.cookies.get("__Host-ecopark")
    salt = secrets.token_hex(16)
    new_password = secrets.token_hex(12)
    verifier = local.Parking.digest(new_password, salt)
    monkeypatch.setenv("ECOPARK_ADMIN_ROTATION", salt + "." + verifier)
    with TestClient(local.app, base_url=origin, headers={"X-Eco":"1","Origin":origin}) as c:
        c.cookies.set("__Host-ecopark",old_cookie,domain="ecopark-vision-smart-parking-2.vercel.app")
        assert c.get("/local/state").json()["role"] == "guest"
        assert post("login",email="admin",password=password).status_code==401
        assert post("login",email="admin",password=new_password).is_success
        assert security("change",current=new_password,password=password).is_success
    with TestClient(local.app, base_url=origin, headers={"X-Eco":"1","Origin":origin}) as c:
        assert post("login",email="admin",password=password).is_success
