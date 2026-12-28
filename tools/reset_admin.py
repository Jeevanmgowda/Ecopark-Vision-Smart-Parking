"""Interactive recovery for the local machine owner. Never takes a password on the command line."""

import getpass
import sys
from pathlib import Path

from backend import twofactor
from backend.parking import Parking
from backend.preferences import initialize, replace_password
from ecopark import path


def main():
    db = Path(path("data", "local.sqlite"))
    pg = "--postgres" in sys.argv
    if not pg and not db.exists():
        raise SystemExit("Start EcoPark once to initialize local accounts.")
    password = getpass.getpass("New admin password (10+ characters): ")
    if len(password) < 10 or getpass.getpass("Repeat password: ") != password:
        raise SystemExit("Passwords must match and contain at least 10 characters.")
    if pg:
        from backend.postgres import configured_url

        store = Parking(postgres_url=configured_url())
    else:
        store = Parking(db)
    initialize(store)
    with store.transaction():
        replace_password(store, "admin", password)
        twofactor.remove(store, "admin")
    store.db.close()
    print("Administrator password updated. Previous sessions are signed out and two-step sign-in is off.")


if __name__ == "__main__":
    main()
