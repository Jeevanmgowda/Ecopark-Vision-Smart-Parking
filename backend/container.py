"""Vercel entry point for the same single-worker app as Start-EcoPark.ps1."""
import os
from urllib.parse import urlsplit
import uvicorn


def configure():
    env = os.environ
    url = env.get("ECOPARK_DATABASE_URL") or env.get("DATABASE_URL_UNPOOLED") or env.get("DATABASE_URL")
    if not url:
        raise RuntimeError("Neon connection required")
    parts = urlsplit(url)
    if parts.hostname and parts.hostname.endswith(".neon.tech") and "-pooler." in parts.hostname:
        url = parts._replace(netloc=parts.netloc.replace(parts.hostname, parts.hostname.replace("-pooler.", "."))).geturl()
    env["ECOPARK_STORAGE"] = "postgres"
    env["ECOPARK_DATABASE_URL"] = url
    env["ECOPARK_CONTAINER"] = "1"
    env["ECOPARK_PUBLIC_URL"] = "https://ecopark-vision-smart-parking.vercel.app"
    env["ECOPARK_BACKEND_URL"] = ""


def import_accounts(store):
    """Preserve logins without exposing passwords or replacing newer changes."""
    if store.rows("SELECT to_regclass('eco_web.accounts') AS name")[0]["name"]:
        store.db.execute("""
            INSERT INTO accounts(email,salt,digest,role,name,vehicle,preference)
            SELECT email, 'scrypt:' || split_part(digest,'.',1), split_part(digest,'.',2),
                   role,name,vehicle,preference FROM eco_web.accounts
            WHERE digest ~ '^[a-zA-Z0-9_-]{32}[.][0-9a-f]{128}$'
            ON CONFLICT(email) DO NOTHING
        """)
    if not store.rows("SELECT 1 FROM accounts WHERE role='admin'"):
        raise RuntimeError("Missing administrator in the connected EcoPark database")


if __name__ == "__main__":
    configure()
    uvicorn.run("backend.local:app", host="0.0.0.0", port=int(os.getenv("PORT", "80")), access_log=False, proxy_headers=False)
