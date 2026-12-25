"""PostgreSQL storage with transaction-scoped coordination across replicas."""

from contextlib import ExitStack, contextmanager
import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit

try:
    import certifi
except ImportError:
    certifi = None

import psycopg
from dotenv import dotenv_values
from psycopg.rows import dict_row

from . import monitor


def configured_url():
    key = "ECOPARK_DATABASE_URL"
    url = os.getenv(key) or dotenv_values(
        Path(__file__).with_name(".env"), interpolate=False
    ).get(key)
    if not url:
        raise RuntimeError("Set ECOPARK_DATABASE_URL in backend/.env or start offline.")
    return url


class Postgres:
    def __init__(self, url):
        self.url = url
        host = urlsplit(url).hostname or ""
        self.neon = host.endswith(".neon.tech")
        if self.neon and "-pooler." in host:
            raise RuntimeError(
                "Use the direct Neon URL with connection pooling disabled."
            )
        self.local = host in ("localhost", "127.0.0.1", "::1")
        self.conn = None
        self.depth = 0
        self.connect()

    @staticmethod
    def open_connection(url, local):
        try:
            return psycopg.connect(
                url,
                autocommit=True,
                row_factory=dict_row,
                connect_timeout=15,
                application_name="EcoPark",
                **(
                    {}
                    if local
                    else {
                        "sslmode": "verify-full",
                        "sslrootcert": os.environ.get("ECOPARK_CA_BUNDLE")
                        or (certifi.where() if certifi is not None else "system"),
                    }
                ),
            )
        except (ValueError, psycopg.Error) as exc:
            # Avoid printing libpq messages containing connection identifiers or URLs.
            categories = (
                "certificate",
                "channel binding",
                "password authentication",
                "timeout",
                "timed out",
                "connection refused",
                "could not translate",
                "name resolution",
                "invalid connection option",
                "network is unreachable",
                "endpoint",
                "SSL",
                "does not exist",
                "connection closed",
            )
            reason = next(
                (word for word in categories if word.lower() in str(exc).lower()),
                type(exc).__name__,
            )
            raise RuntimeError(f"PostgreSQL connection failed ({reason}).") from None

    def connect(self):
        conn = self.open_connection(self.url, self.local)
        try:
            conn.execute("SET statement_timeout = '10s'")
            with conn.transaction():
                conn.execute("SELECT pg_advisory_xact_lock(728155930)")
                conn.execute("CREATE SCHEMA IF NOT EXISTS ecopark")
            conn.execute("SET search_path TO ecopark")
        except Exception:
            conn.close()
            raise
        self.conn = conn

    def close(self):
        self.conn.close()

    def reconnect(self):
        try:
            self.connect()
        except RuntimeError as exc:
            raise psycopg.OperationalError(str(exc)) from None

    def lost(self):
        # Never reconnect inside a transaction: its earlier writes are gone.
        return self.conn.closed and not self.depth

    @contextmanager
    def transaction(self, *, schema=False):
        if self.lost():
            self.reconnect()
        with ExitStack() as stack:
            try:
                stack.enter_context(self.conn.transaction())
            except psycopg.OperationalError:
                # An idle connection dropped by the server only shows up here, at BEGIN.
                if not self.lost():
                    raise
                self.reconnect()
                stack.enter_context(self.conn.transaction())
            self.depth += 1
            try:
                if schema:
                    self.conn.execute("SELECT pg_advisory_xact_lock(728155930)")
                yield
            finally:
                self.depth -= 1

    def execute(self, sql, args=()):
        # Only fixed application SQL uses qmark placeholders.
        sql = sql.replace("?", "%s")
        if self.lost():
            self.reconnect()
        try:
            try:
                return self.conn.execute(sql, args)
            except psycopg.OperationalError:
                # Only reads are repeated: a write may have committed before the drop.
                if not self.lost() or not sql.lstrip().startswith("SELECT"):
                    raise
                self.reconnect()
                return self.conn.execute(sql, args)
        except psycopg.IntegrityError:
            raise sqlite3.IntegrityError("Record conflict") from None

    def lock_down(self):
        """Deny every other database role. The owner, which this service uses, is unaffected."""
        try:
            with self.transaction(schema=True):
                self.conn.execute("""
                DO $$ DECLARE t record; BEGIN
                  PERFORM set_config('lock_timeout', '3s', true);
                  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='ecopark'
                    AND tableowner=current_user AND NOT rowsecurity LOOP
                    EXECUTE format('ALTER TABLE ecopark.%I ENABLE ROW LEVEL SECURITY', t.tablename);
                  END LOOP;
                END $$""")
        except psycopg.Error as exc:
            # Another release may be using the tables. The next start tries again.
            monitor.log("row_security_pending", "warning", kind=type(exc).__name__)

    def executescript(self, sql):
        with self.transaction(schema=True):
            self.conn.execute(sql)
