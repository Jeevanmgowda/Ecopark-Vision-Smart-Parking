"""One JSON line per event, and a grouped error list administrators can read.

Nothing here may contain passwords, codes, cookies, addresses or account names.
"""

import hashlib
import json
import re
import time
import traceback

KEEP = 100  # groups per source
DAYS = 30


def log(event, level="info", **fields):
    print(
        json.dumps({"ts": round(time.time(), 3), "level": level, "event": event, **fields}),
        flush=True,
    )


def initialize(store):
    store.db.executescript("""
    CREATE TABLE IF NOT EXISTS errors(
      id TEXT PRIMARY KEY, source TEXT, kind TEXT, place TEXT, message TEXT,
      first DOUBLE PRECISION, last DOUBLE PRECISION, count INTEGER);
    """)


def clean(text, size):
    text = re.sub(r"\w+://\S+", "[address]", str(text))
    text = re.sub(r"[^\s@]+@[^\s@]+", "[email]", text)
    text = re.sub(r"[A-Za-z0-9_-]{20,}", "[token]", text)
    return re.sub(r"[\x00-\x1f\x7f]+", " ", text)[:size].strip()


def where(exc):
    """The innermost line of this project, without the exception text, which may hold data."""
    frames = traceback.extract_tb(exc.__traceback__)
    own = [f for f in frames if "site-packages" not in f.filename and "/lib/python" not in f.filename]
    f = (own or frames or [None])[-1]
    return f"{f.filename.replace(chr(92), '/').rsplit('/', 1)[-1]}:{f.lineno} {f.name}" if f else ""


def record(store, source, kind, place, message=""):
    """Count one failure under its group. The caller holds the request lock."""
    kind, place, message = clean(kind, 60), clean(place, 120), clean(message, 240)
    key = hashlib.sha256("|".join((source, kind, place, message)).encode()).hexdigest()[:16]
    now = time.time()
    with store.transaction():
        store.db.execute(
            """INSERT INTO errors VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(id)
            DO UPDATE SET last=excluded.last,count=errors.count+1""",
            (key, source, kind, place, message, now, now),
        )
        store.db.execute(
            """DELETE FROM errors WHERE last<? OR (source=? AND id NOT IN
            (SELECT id FROM errors WHERE source=? ORDER BY last DESC LIMIT ?))""",
            (now - DAYS * 86400, source, source, KEEP),
        )
    return key


def recent(store):
    return store.rows("SELECT * FROM errors ORDER BY last DESC LIMIT 50")
