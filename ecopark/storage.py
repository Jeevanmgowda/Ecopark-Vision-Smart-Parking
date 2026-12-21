"""SQLite persistence for occupancy snapshots, events and emissions savings."""
import os
import sqlite3
import threading
import time

from . import path

SCHEMA = """
CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY, ts REAL, source TEXT, clock TEXT, method TEXT,
  free INTEGER, total INTEGER, occupancy REAL, accuracy REAL,
  co2_saved_kg REAL, fuel_saved_l REAL, forecast30 REAL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, ts REAL, source TEXT, clock TEXT, kind TEXT, slot TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS savings (
  id INTEGER PRIMARY KEY, ts REAL, source TEXT, clock TEXT, slot TEXT,
  search_unguided_s REAL, search_guided_s REAL, fuel_saved_l REAL, co2_saved_kg REAL);
"""


class Store:
    def __init__(self, db=None):
        db = db or path("data", "ecopark.db")
        os.makedirs(os.path.dirname(db), exist_ok=True)
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(db, check_same_thread=False)
        self.conn.executescript(SCHEMA)
        self.conn.commit()

    def close(self):
        with self.lock:
            self.conn.close()

    def _exec(self, sql, args=()):
        with self.lock:
            self.conn.execute(sql, args)
            self.conn.commit()

    def snapshot(self, source, clock, method, free, total, occ, acc, co2, fuel, f30, **extra):
        self._exec("INSERT INTO snapshots(ts,source,clock,method,free,total,occupancy,accuracy,co2_saved_kg,"
                   "fuel_saved_l,forecast30) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   (time.time(), source, clock, method, free, total, occ, acc, co2, fuel, f30))

    def event(self, source, clock, kind, slot="", detail="", is_demo=False):
        self._exec("INSERT INTO events(ts,source,clock,kind,slot,detail) VALUES(?,?,?,?,?,?)",
                   (time.time(), source, clock, kind, slot or "", detail or ""))

    def saving(self, source, clock, slot, su, sg, fuel, co2, is_demo=False):
        self._exec("INSERT INTO savings(ts,source,clock,slot,search_unguided_s,search_guided_s,fuel_saved_l,"
                   "co2_saved_kg) VALUES(?,?,?,?,?,?,?,?)", (time.time(), source, clock, slot or "", su, sg, fuel, co2))

    def rows(self, table, limit=5000):
        assert table in ("snapshots", "events", "savings")
        with self.lock:
            cur = self.conn.execute(f"SELECT * FROM {table} ORDER BY id DESC LIMIT ?", (limit,))
            cols = [c[0] for c in cur.description]
            data = cur.fetchall()
        return cols, list(reversed(data))

    def clear(self):
        with self.lock:
            for t in ("snapshots", "events", "savings"):
                self.conn.execute(f"DELETE FROM {t}")
            self.conn.commit()
