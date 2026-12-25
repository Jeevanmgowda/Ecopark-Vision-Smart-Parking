"""Back up or restore the EcoPark tables with PostgreSQL's own tools.

    python -m tools.backup_postgres backups/          writes ecopark-<time>.dump
    python -m tools.backup_postgres --restore FILE    into an EMPTY database only

Reads ECOPARK_DATABASE_URL. The file holds accounts and password hashes: keep it private.
Sessions, one-time codes and camera pictures are left out.
"""

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import unquote, urlsplit

from backend.postgres import Postgres, configured_url

SKIP = ("tokens", "recovery", "invitations", "throttle", "latest_frame", "browser_picture")


def run(tool, *args):
    """The password travels in the environment, so it never shows in the process list."""
    url = urlsplit(configured_url())
    env = dict(
        os.environ,
        PGHOST=url.hostname,
        PGPORT=str(url.port or 5432),
        PGUSER=unquote(url.username or "postgres"),
        PGPASSWORD=unquote(url.password or ""),
        PGDATABASE=url.path.lstrip("/"),
        PGSSLMODE="prefer" if url.hostname in ("localhost", "127.0.0.1") else "require",
    )
    done = subprocess.run([tool, *args], env=env)
    if done.returncode:
        sys.exit(f"{tool} failed. Nothing else was changed.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("folder", nargs="?", type=Path)
    ap.add_argument("--restore", type=Path)
    a = ap.parse_args()
    if a.restore:
        host = urlsplit(configured_url()).hostname
        with Postgres.open_connection(configured_url(), host in ("localhost", "127.0.0.1")) as db:
            if db.execute("SELECT to_regnamespace('ecopark') AS found").fetchone()["found"]:
                sys.exit("This database already holds EcoPark data. Restore into an empty one.")
        run("pg_restore", "--no-owner", "--no-acl", "--exit-on-error", "--single-transaction",
            "--dbname", urlsplit(configured_url()).path.lstrip("/"), str(a.restore))
        return print("Restored. Everyone signs in again.")
    if not a.folder:
        ap.error("name a folder for the backup")
    a.folder.mkdir(parents=True, exist_ok=True)
    file = a.folder / time.strftime("ecopark-%Y%m%d-%H%M%S.dump")
    old = os.umask(0o077)
    try:
        run("pg_dump", "--format=custom", "--no-owner", "--no-acl", "--schema=ecopark",
            *(f"--exclude-table-data=ecopark.{t}" for t in SKIP), "--file", str(file))
        run("pg_restore", "--list", "--file", os.devnull, str(file))  # the archive is readable
    finally:
        os.umask(old)
    print(f"Saved {file} ({file.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
