"""Single-coordinator PostgreSQL storage for the laptop dashboards."""

import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit

import psycopg
from dotenv import dotenv_values
from psycopg.rows import dict_row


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
                        "sslrootcert": os.environ.get("ECOPARK_CA_BUNDLE", "system"),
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
            # One simulator and one settings cache may own this site at a time.
            if not conn.execute(
                "SELECT pg_try_advisory_lock(728155929) AS acquired"
            ).fetchone()["acquired"]:
                raise RuntimeError("EcoPark is already running on this database.")
            conn.execute("SET statement_timeout = '10s'")
            conn.execute("CREATE SCHEMA IF NOT EXISTS ecopark")
            conn.execute("SET search_path TO ecopark")
        except Exception:
            conn.close()
            raise
        self.conn = conn

    def close(self):
        self.conn.close()

    def transaction(self):
        return self.conn.transaction()

    def execute(self, sql, args=()):
        # Only fixed application SQL uses qmark placeholders.
        try:
            return self.conn.execute(sql.replace("?", "%s"), args)
        except psycopg.IntegrityError:
            raise sqlite3.IntegrityError("Record conflict") from None

    def executescript(self, sql):
        with self.transaction():
            self.conn.execute(sql)
