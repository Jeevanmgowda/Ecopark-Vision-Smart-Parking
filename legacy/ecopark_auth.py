"""User accounts: salted password hashes (Werkzeug PBKDF2/scrypt) stored in config/users.json."""
import json
import os
import secrets
import threading
import time

from werkzeug.security import check_password_hash, generate_password_hash

from . import path

USERS_FILE = path("config", "users.json")
SECRET_FILE = path("config", "secret.key")
INITIAL_FILE = path("config", "initial_admin_password.txt")
_lock = threading.Lock()


def secret_key():
    if not os.path.exists(SECRET_FILE):
        with open(SECRET_FILE, "w", encoding="utf-8") as f:
            f.write(secrets.token_hex(32))
    with open(SECRET_FILE, "r", encoding="utf-8") as f:
        return f.read().strip()


def load_users():
    if not os.path.exists(USERS_FILE):
        return {}
    with open(USERS_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def save_users(users):
    with _lock:
        with open(USERS_FILE, "w", encoding="utf-8") as f:
            json.dump(users, f, indent=2)


def set_user(username, password, name=None, role="owner"):
    users = load_users()
    u = users.get(username, {})
    u.update({"hash": generate_password_hash(password), "name": name or u.get("name") or username,
              "role": role or u.get("role", "owner")})
    users[username] = u
    save_users(users)


def ensure_admin():
    """First run: create the 'admin' account with a random password written to a local file."""
    if load_users():
        return None
    pw = secrets.token_urlsafe(9)
    set_user("admin", pw, name="Lot Owner", role="owner")
    with open(INITIAL_FILE, "w", encoding="utf-8") as f:
        f.write("EcoPark Vision - initial owner login\n"
                "username: admin\n"
                f"password: {pw}\n\n"
                "Change it after signing in (Settings > Account), then delete this file.\n")
    return INITIAL_FILE


def verify(username, password):
    u = load_users().get(username)
    if u and check_password_hash(u["hash"], password):
        return {"username": username, "name": u.get("name", username), "role": u.get("role", "owner")}
    return None


class LoginThrottle:
    """Lock an IP out for 60 s after 5 failed attempts."""

    def __init__(self, limit=5, window=60):
        self.limit, self.window = limit, window
        self.fails = {}

    def blocked(self, ip):
        n, t = self.fails.get(ip, (0, 0))
        return n >= self.limit and time.time() - t < self.window

    def fail(self, ip):
        n, t = self.fails.get(ip, (0, 0))
        if time.time() - t > self.window:
            n = 0
        self.fails[ip] = (n + 1, time.time())

    def ok(self, ip):
        self.fails.pop(ip, None)
