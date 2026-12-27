"""Bookings shared by SQLite and PostgreSQL. Callers serialize changes under the lot lock."""

import hashlib
import secrets
import sqlite3

from fastapi import HTTPException

ACTIVE = "('held','conflict','waiting','offer','checked','parked')"


def require(ok, message, code=409):
    if not ok:
        raise HTTPException(code, message)


class Parking:
    def __init__(self, filename=None, *, postgres_url=None):
        self.postgres = postgres_url is not None
        if self.postgres:
            from .postgres import Postgres

            self.db = Postgres(postgres_url)
        else:
            self.db = sqlite3.connect(filename, check_same_thread=False)
            self.db.row_factory = sqlite3.Row
        identity = "BIGINT GENERATED ALWAYS AS IDENTITY" if self.postgres else "INTEGER"
        self.db.executescript(f"""
        CREATE TABLE IF NOT EXISTS accounts(
          email TEXT PRIMARY KEY, salt TEXT, digest TEXT, role TEXT, name TEXT, vehicle TEXT, preference TEXT);
        CREATE TABLE IF NOT EXISTS tokens(
          token TEXT PRIMARY KEY, owner TEXT, expiry DOUBLE PRECISION);
        CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, minutes INTEGER);
        INSERT INTO settings VALUES(1,15) ON CONFLICT(id) DO NOTHING;
        CREATE TABLE IF NOT EXISTS bookings(
          id {identity} PRIMARY KEY, lot TEXT, owner TEXT, bay TEXT, state TEXT,
          created DOUBLE PRECISION, expires DOUBLE PRECISION, pass TEXT UNIQUE, checked DOUBLE PRECISION, ended DOUBLE PRECISION);
        CREATE UNIQUE INDEX IF NOT EXISTS one_bay ON bookings(lot,bay) WHERE state IN {ACTIVE};
        CREATE UNIQUE INDEX IF NOT EXISTS one_driver ON bookings(lot,owner) WHERE state IN {ACTIVE};
        CREATE TABLE IF NOT EXISTS events(id {identity} PRIMARY KEY, lot TEXT, ts DOUBLE PRECISION, note TEXT);
        CREATE INDEX IF NOT EXISTS booking_history ON bookings(owner,lot,id);
        CREATE INDEX IF NOT EXISTS lot_events ON events(lot,id);
        CREATE TABLE IF NOT EXISTS samples(lot TEXT, ts INTEGER, used INTEGER, capacity INTEGER, free INTEGER,
          PRIMARY KEY(lot,ts));
        """)

    def transaction(self):
        return self.db.transaction() if self.postgres else self.db

    def rows(self, sql, *args):
        return [dict(r) for r in self.db.execute(sql, args)]

    def account(self, email, password, name, role="driver"):
        require(
            8 <= len(password) <= 128
            and 1 <= len(name) <= 64
            and (role == "admin" or "@" in email)
            and len(email) <= 120,
            "Use a name, email and at least 8 password characters.",
            400,
        )
        salt = secrets.token_hex(16)
        try:
            self.db.execute(
                "INSERT INTO accounts VALUES(?,?,?,?,?,?,?)",
                (email, salt, self.digest(password, salt), role, name, "", "Nearest"),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Account already exists.")

    @staticmethod
    def digest(password, salt):
        if salt.startswith("scrypt:"):
            return hashlib.scrypt(
                password.encode(), salt=salt[7:].encode(), n=16384, r=8, p=1
            ).hex()
        return hashlib.pbkdf2_hmac(
            "sha256", password.encode(), salt.encode(), 600000
        ).hex()

    def active(self, lot):
        return self.rows(
            f"SELECT * FROM bookings WHERE lot=? AND state IN {ACTIVE} ORDER BY id", lot
        )

    def event(self, lot, now, note):
        self.db.execute(
            "INSERT INTO events(lot,ts,note) VALUES(?,?,?)", (lot, now, note)
        )

    def change(self, b, state, now, bay=None):
        old = b["bay"]
        if state == "waiting":
            b["bay"] = None
        elif bay:
            b["bay"] = bay
        b["state"] = state
        ended = now if state in ("expired", "cancelled", "completed") else None
        self.db.execute(
            "UPDATE bookings SET state=?,bay=?,ended=? WHERE id=?",
            (state, b["bay"], ended, b["id"]),
        )
        self.event(
            b["lot"], now, f"Pass #{b['id']} · {b['bay'] or old or 'Queue'} · {state}"
        )

    def sync(self, lot, bays, now, fresh=True, active=None):
        """Bays sorted by route distance. Never infer a departure from missing/stale data."""
        observations = {x["id"]: x["state"] for x in bays}
        if active is None:
            active = self.active(lot)
        for b in active:
            state = b["state"]
            observed = observations.get(b["bay"]) if fresh else None
            if state not in ("checked", "parked") and b["expires"] <= now:
                self.change(b, "expired", now)
            elif observed == "occupied":
                if state == "checked":
                    self.change(b, "parked", now)
                elif state == "held":
                    self.change(b, "conflict", now)
                elif state == "offer":
                    self.change(b, "waiting", now)
            elif observed == "free":
                if state == "parked":
                    self.change(b, "completed", now)
                elif state == "conflict":
                    self.change(b, "held", now)
        active[:] = [b for b in active if b["state"] not in ("completed", "expired")]
        taken = {b["bay"] for b in active}
        free = [
            s["id"]
            for s in bays
            if fresh and s["state"] == "free" and s["id"] not in taken
        ]
        for b in active:
            if b["state"] == "waiting" and free:
                self.change(b, "offer", now, free.pop(0))
        return free

    def identify(self, lot, key):
        """Refuse a scanned pass that is not active in this lot, and say why."""
        known = self.rows("SELECT lot,state FROM bookings WHERE pass=?", key)
        require(known, "This is not an EcoPark pass. Scan the QR on the driver's pass.")
        found, state = known[0]["lot"], known[0]["state"]
        require(
            state not in ("completed", "expired", "cancelled"),
            f"This pass is {state}. The driver needs a new one.",
        )
        name = {"demo": "Demo lot", "replay": "Camera replay", "live": "Live camera"}
        require(
            found == lot,
            f"This pass is for another lot: {name.get(found)}. Switch lot and scan again.",
        )

    def act(
        self,
        lot,
        owner,
        action,
        value,
        now,
        free,
        minutes,
        staff=False,
        valid_code=False,
    ):
        active = self.active(lot)
        b = next((x for x in active if x["owner"] == owner), None)
        if action == "reserve":
            require(not b, "You already have a pass.")
            require(value in free, "This space is no longer available.")
            self.db.execute(
                "INSERT INTO bookings(lot,owner,bay,state,created,expires,pass) VALUES(?,?,?,'held',?,?,?)",
                (lot, owner, value, now, now + 60 * minutes, secrets.token_urlsafe(18)),
            )
            self.event(lot, now, f"{value} · reserved")
            return
        if action == "redeem":
            require(staff, "Staff only", 403)
            b = next((x for x in active if x["pass"] == value), None)
        elif action == "release":
            require(staff, "Staff only", 403)
            b = next(
                (
                    x
                    for x in active
                    if str(x["id"]) == value and x["state"] in ("checked", "parked")
                ),
                None,
            )
        require(b, "No matching active pass.")
        state = b["state"]
        if action in ("check", "redeem"):
            require(
                state in ("held", "conflict") and b["expires"] > now,
                "Pass already used or unavailable.",
            )
            require(
                action == "redeem" or valid_code,
                "This entrance code has expired. Scan the QR on the entrance display again.",
                400,
            )
            self.db.execute("UPDATE bookings SET checked=? WHERE id=?", (now, b["id"]))
            self.change(b, "checked", now)
            if action == "redeem":
                return {"id": b["id"], "bay": b["bay"]}
        elif (
            action == "cancel" and state not in ("checked", "parked")
        ) or action == "release":
            self.change(b, "cancelled", now)
        elif action == "replace" and state == "conflict":
            self.change(b, "waiting", now)
        elif action == "accept" and state == "offer" and value == b["bay"]:
            self.change(b, "held", now)
        else:
            raise HTTPException(409, "Pass changed. Refresh and try again.")
