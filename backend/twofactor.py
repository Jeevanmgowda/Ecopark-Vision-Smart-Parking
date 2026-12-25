"""Time-based one-time codes (RFC 6238) for any authenticator app."""

import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote

from .parking import require

ISSUER = "EcoPark Vision"


def initialize(store):
    # step is the last accepted 30-second step, so a code works once.
    store.db.executescript("""
    CREATE TABLE IF NOT EXISTS second_factor(
      email TEXT PRIMARY KEY, secret TEXT NOT NULL, active INTEGER NOT NULL, step BIGINT NOT NULL);
    """)


def code(secret, step):
    mac = hmac.digest(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1)
    at = mac[-1] & 15
    return f"{(struct.unpack('>I', mac[at : at + 4])[0] & 0x7FFFFFFF) % 1000000:06d}"


def active(store, email):
    return bool(store.rows("SELECT 1 FROM second_factor WHERE email=? AND active=1", email))


def start(store, email):
    require(not active(store, email), "Two-step sign-in is already on.")
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    store.db.execute(
        """INSERT INTO second_factor VALUES(?,?,0,0) ON CONFLICT(email)
        DO UPDATE SET secret=excluded.secret,active=0,step=0""",
        (email, secret),
    )
    label = quote(f"{ISSUER}:{email}")
    return {"secret": secret, "uri": f"otpauth://totp/{label}?secret={secret}&issuer={quote(ISSUER)}"}


def check(store, email, value, *, confirm=False):
    """Accept the current code, or a neighbour for clocks up to 30 seconds apart, once."""
    rows = store.rows(
        "SELECT secret FROM second_factor WHERE email=? AND active=?", email, int(not confirm)
    )
    require(rows, "Start the setup again.")
    now = int(time.time()) // 30
    value = "".join(value.split())
    step = next(
        (
            s
            for s in (now, now - 1, now + 1)
            if secrets.compare_digest(code(rows[0]["secret"], s).encode(), value.encode())
        ),
        None,
    )
    used = step and store.db.execute(
        "UPDATE second_factor SET step=?,active=1 WHERE email=? AND step<?", (step, email, step)
    )
    require(
        used and used.rowcount == 1,
        "That code is wrong or was already used. Enter the newest code from your app.",
        401,
    )


def remove(store, email):
    store.db.execute("DELETE FROM second_factor WHERE email=?", (email,))
