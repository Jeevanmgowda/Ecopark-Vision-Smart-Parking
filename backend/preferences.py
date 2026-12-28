"""Local settings and offline account recovery. Never email or log recovery codes."""

import hashlib
import re
import secrets
import time

from pydantic import BaseModel, Field

from . import monitor, twofactor
from .parking import require


class Preferences(BaseModel):
    name: str = Field("EcoPark Vision", min_length=1, max_length=60, pattern=r"\S")
    demoMinutes: int = Field(2, ge=1, le=30)
    rotation: int = Field(45, ge=15, le=180)
    guests: bool = True
    accepting: bool = True
    lowSpaces: int = Field(3, ge=0, le=300)
    staleSeconds: int = Field(4, ge=2, le=30)
    noShow: int = Field(5, ge=1, le=60)


class SiteForm(Preferences):
    model_config = {"extra": "forbid"}
    minutes: int = Field(15, ge=1, le=120)


class SecurityForm(BaseModel):
    model_config = {"extra": "forbid"}
    action: str
    email: str = Field("", max_length=120)
    password: str = Field("", max_length=128)
    current: str = Field("", max_length=128)
    code: str = Field("", max_length=128)


def initialize(store):
    store.db.executescript("""
    CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invitations(
      email TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS recovery(
      email TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS throttle(
      id TEXT PRIMARY KEY, until INTEGER NOT NULL, count INTEGER NOT NULL);
    """)
    twofactor.initialize(store)
    monitor.initialize(store)
    rows = store.rows("SELECT value FROM preferences WHERE id=1")
    return Preferences.model_validate_json(rows[0]["value"]) if rows else Preferences()


def throttle(store, key, most, seconds):
    """Count an attempt for every instance, in its own transaction so a refusal still counts."""
    now = int(time.time())
    end = (now // seconds + 1) * seconds
    digest = hashlib.sha256(f"{key}|{end}".encode()).hexdigest()
    with store.transaction():
        store.db.execute("DELETE FROM throttle WHERE until<=?", (now,))
        count = store.db.execute(
            """INSERT INTO throttle VALUES(?,?,1) ON CONFLICT(id)
            DO UPDATE SET count=throttle.count+1 RETURNING count""",
            (digest, end),
        ).fetchone()["count"]
    wait = "a minute" if seconds <= 60 else f"{seconds // 60} minutes"
    require(count <= most, f"Too many attempts. Try again in {wait}.", 429)


def replace_password(store, email, password):
    require(len(password) >= 10, "Use at least 10 characters.", 400)
    salt = secrets.token_hex(16)
    digest = store.digest(password, salt)
    updated = store.db.execute(
        "UPDATE accounts SET salt=?,digest=? WHERE email=?", (salt, digest, email)
    )
    require(updated.rowcount == 1, "Unknown account.", 400)
    store.db.execute("DELETE FROM tokens WHERE owner=?", (email,))
    store.db.execute("DELETE FROM recovery WHERE email=?", (email,))


def verify(store, email, password):
    users = store.rows("SELECT salt,digest FROM accounts WHERE email=?", email)
    require(
        users
        and secrets.compare_digest(
            users[0]["digest"], store.digest(password, users[0]["salt"])
        ),
        "Current password is incorrect.",
        403,
    )


def admin_code(store, owner, action, email):
    code = secrets.token_urlsafe(24)
    digest = hashlib.sha256(code.encode()).hexdigest()
    if action == "invite":
        require(re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email), "Invalid email.", 400)
        require(
            not store.rows("SELECT 1 FROM accounts WHERE email=?", email),
            "Account already exists.",
        )
        store.db.execute("DELETE FROM invitations WHERE expires<=?", (time.time(),))
        store.db.execute(
            "INSERT INTO invitations VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,expires=excluded.expires",
            (email, digest, int(time.time()) + 1800),
        )
    else:
        store.db.execute(
            "INSERT INTO recovery VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,expires=excluded.expires",
            (owner, digest, 2147483647),
        )
    return code


def join_admin(store, email, code, password, name):
    require(len(password) >= 10, "Use at least 10 characters.", 400)
    used = store.db.execute(
        "DELETE FROM invitations WHERE email=? AND digest=? AND expires>?",
        (email, hashlib.sha256(code.strip().encode()).hexdigest(), time.time()),
    )
    require(used.rowcount == 1, "Invalid or expired invitation.", 400)
    store.account(email, password, name, "admin")


def one_time_code(store, email):
    require(
        store.rows("SELECT 1 FROM accounts WHERE email=? AND role!='admin'", email),
        "Choose a driver or attendant account.",
        400,
    )
    code = secrets.token_urlsafe(18)
    store.db.execute(
        "INSERT INTO recovery VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,expires=excluded.expires",
        (email, hashlib.sha256(code.encode()).hexdigest(), int(time.time()) + 600),
    )
    return code


def redeem(store, email, code, password):
    digest = hashlib.sha256(code.encode()).hexdigest()
    used = store.db.execute(
        "DELETE FROM recovery WHERE email=? AND digest=? AND expires>?",
        (email, digest, time.time()),
    )
    require(used.rowcount == 1, "Invalid, expired or already used recovery code.", 400)
    replace_password(store, email, password)
    # Whoever holds a recovery key or an administrator's code may have lost the phone too.
    twofactor.remove(store, email)
