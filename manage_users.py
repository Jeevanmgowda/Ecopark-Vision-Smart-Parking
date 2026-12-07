"""Manage dashboard accounts.

    python manage_users.py list
    python manage_users.py add <username> [--name "Full Name"] [--role owner|staff]
    python manage_users.py passwd <username>
    python manage_users.py remove <username>
"""
import argparse
import getpass

from ecopark.auth import load_users, save_users, set_user


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["list", "add", "passwd", "remove"])
    ap.add_argument("username", nargs="?")
    ap.add_argument("--name")
    ap.add_argument("--role", default="owner", choices=["owner", "staff"])
    a = ap.parse_args()
    users = load_users()
    if a.cmd == "list":
        for u, d in users.items():
            print(f"{u:<16} {d.get('role', ''):<6} {d.get('name', '')}")
        return
    if not a.username:
        ap.error("username required")
    if a.cmd == "remove":
        users.pop(a.username, None)
        save_users(users)
        print("removed", a.username)
        return
    if a.cmd == "passwd" and a.username not in users:
        ap.error("no such user")
    pw = getpass.getpass("New password: ")
    if len(pw) < 8 or pw != getpass.getpass("Repeat password: "):
        raise SystemExit("Passwords must match and be at least 8 characters.")
    set_user(a.username, pw, name=a.name, role=a.role if a.cmd == "add" else users[a.username].get("role"))
    print("saved", a.username)


if __name__ == "__main__":
    main()
