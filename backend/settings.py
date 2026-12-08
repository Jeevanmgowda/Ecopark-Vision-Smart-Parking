"""Backend configuration from environment / backend/.env."""
import os

from dotenv import load_dotenv

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, "backend", ".env"))

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_PUBLISHABLE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
# server-only key (Supabase dashboard > Project Settings > API Keys > secret / service_role). Never ship to the browser.
SUPABASE_SECRET_KEY = os.getenv("SUPABASE_SECRET_KEY", "")
SITE_CODE = os.getenv("SITE_CODE", "CCP-01")
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]
MAX_UPLOAD_MB = max(1, int(os.getenv("MAX_UPLOAD_MB", "500")))
TRUSTED_PROXY = os.getenv("TRUSTED_PROXY", "").strip().lower() in ("1", "true", "yes", "on")
FRONTEND_DIST = os.path.join(ROOT, "frontend", "dist")


def check():
    missing = [k for k, v in (("SUPABASE_URL", SUPABASE_URL), ("SUPABASE_PUBLISHABLE_KEY", SUPABASE_PUBLISHABLE_KEY),
                              ("SUPABASE_SECRET_KEY", SUPABASE_SECRET_KEY)) if not v]
    return missing
