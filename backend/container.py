"""Vercel entry point for the desktop dashboards and shared Neon state."""

import hashlib
import re

import os
from urllib.parse import urlsplit
import uvicorn


def configure():
    env = os.environ
    env["ECOPARK_CONTAINER"] = "1"
    env["ECOPARK_BACKEND_URL"] = ""
    if env.get("VERCEL_ENV") == "preview":
        # Staging never touches production: forget its credentials, use a temporary database.
        for key in list(env):
            if key.startswith(("ECOPARK_DATABASE", "DATABASE_", "POSTGRES", "PG", "NEON_", "AWS_")):
                del env[key]
        env["ECOPARK_STORAGE"] = "sqlite"
        env["ECOPARK_PUBLIC_URL"] = "https://" + env["VERCEL_URL"]
        return
    url = (
        env.get("ECOPARK_DATABASE_URL")
        or env.get("DATABASE_URL")
        or env.get("DATABASE_URL_UNPOOLED")
    )
    if not url:
        raise RuntimeError("Neon connection required")
    parts = urlsplit(url)
    if (
        parts.hostname
        and parts.hostname.endswith(".neon.tech")
        and "-pooler." in parts.hostname
    ):
        url = parts._replace(
            netloc=parts.netloc.replace(
                parts.hostname, parts.hostname.replace("-pooler.", ".")
            )
        ).geturl()
    if parts.hostname and parts.hostname.endswith(".neon.tech"):
        # libpq gets TLS requirements directly, not Node-specific query flags.
        url = urlsplit(url)._replace(query="", fragment="").geturl()
    env["ECOPARK_STORAGE"] = "postgres"
    env["ECOPARK_DATABASE_URL"] = url
    env["ECOPARK_PUBLIC_URL"] = "https://ecopark-vision-smart-parking-2.vercel.app"


def rotate_admin(store):
    """Consume an operator-provided salted verifier once, under the migration lock."""
    value = os.environ.get("ECOPARK_ADMIN_ROTATION")
    if not value:
        return
    if not re.fullmatch(r"[0-9a-f]{32}[.][0-9a-f]{64}", value):
        raise RuntimeError("Invalid administrator rotation format")
    store.db.execute("CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)")
    marker = "admin_rotation:" + hashlib.sha256(value.encode()).hexdigest()
    changed = store.db.execute(
        "INSERT INTO migrations VALUES (?) ON CONFLICT DO NOTHING", (marker,)
    )
    if not changed.rowcount:
        return
    salt, digest = value.split(".")
    updated = store.db.execute(
        "UPDATE accounts SET salt=?,digest=? WHERE email='admin' AND role='admin'",
        (salt, digest),
    )
    if updated.rowcount != 1:
        raise RuntimeError("The primary administrator is missing")
    store.db.execute("DELETE FROM tokens WHERE owner='admin'")
    store.db.execute("DELETE FROM recovery WHERE email='admin'")
    store.db.execute("DELETE FROM second_factor WHERE email='admin'")


def import_accounts(store):
    """Preserve logins without exposing passwords or replacing newer changes."""
    store.db.execute("CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)")
    if store.rows("SELECT 1 FROM migrations WHERE name='web_v1'"):
        return
    if store.rows("SELECT to_regclass('eco_web.accounts') AS name")[0]["name"]:
        store.db.execute("""
            INSERT INTO accounts(email,salt,digest,role,name,vehicle,preference)
            SELECT email, 'scrypt:' || split_part(digest,'.',1), split_part(digest,'.',2),
                   role,name,vehicle,preference FROM eco_web.accounts
            WHERE digest ~ '^[a-zA-Z0-9_-]{32}[.][0-9a-f]{128}$'
            ON CONFLICT(email) DO NOTHING
        """)
    if store.rows("SELECT to_regclass('eco_web.lot') AS name")[0]["name"]:
        copy_site(store)
    store.db.execute("INSERT INTO migrations VALUES ('web_v1')")
    if not store.rows("SELECT 1 FROM accounts WHERE role='admin'"):
        raise RuntimeError("Missing administrator in the connected EcoPark database")


def copy_site(store):
    from .preferences import Preferences

    db = store.db
    site = store.rows("SELECT data FROM eco_web.lot WHERE id=1 FOR UPDATE")[0]["data"]
    config = Preferences.model_validate(site["config"])
    db.execute(
        "INSERT INTO preferences VALUES(1,?) ON CONFLICT DO NOTHING",
        (config.model_dump_json(),),
    )
    db.execute("UPDATE settings SET minutes=? WHERE id=1", (site["minutes"],))
    # Copy the old site's hashed guest sessions so that outstanding passes stay accessible.
    db.execute("""INSERT INTO tokens SELECT 'sha256:' || id,owner,expiry FROM eco_web.sessions
        WHERE expiry>extract(epoch from now()) AND left(owner,6)='guest-' ON CONFLICT DO NOTHING""")
    db.execute("""INSERT INTO recovery SELECT email,backup,2147483647 FROM eco_web.accounts
        WHERE role='admin' AND backup IS NOT NULL ON CONFLICT DO NOTHING""")
    db.execute("""INSERT INTO invitations SELECT email,token,floor(expiry)::integer FROM eco_web.invitations
        WHERE expiry>extract(epoch from now()) ON CONFLICT DO NOTHING""")
    db.execute("""INSERT INTO samples SELECT 'demo',floor(ts)::integer,used,capacity,free FROM eco_web.samples
        ON CONFLICT DO NOTHING""")
    db.execute("""INSERT INTO bookings(lot,owner,bay,state,created,expires)
        SELECT 'demo',owner,bay,state,created,created FROM eco_web.history ORDER BY id""")
    for b in site["passes"]:
        db.execute(
            """INSERT INTO bookings(lot,owner,bay,state,created,expires,pass,checked)
            VALUES('demo',?,?,?,?,?,?,?)""",
            tuple(
                b[k]
                for k in (
                    "owner",
                    "bay",
                    "state",
                    "created",
                    "expires",
                    "pass",
                    "checked",
                )
            ),
        )


if __name__ == "__main__":
    configure()
    uvicorn.run(
        "backend.local:app",
        host="0.0.0.0",
        port=int(os.getenv("PORT", "80")),
        access_log=False,
        proxy_headers=False,
    )
