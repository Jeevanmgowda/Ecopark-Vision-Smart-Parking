"""Admin tasks that need the Supabase secret key.

    python -m backend.manage create-user owner@example.com --name "Lot Owner" --role owner
    python -m backend.manage push-metrics            # reports/metrics.json -> model_runs
"""
import argparse
import getpass
import json
import os
import secrets
import sys

from ecopark import path
from . import settings
from .supa import Supabase


def site_id(sb):
    rows = sb.select("sites", {"code": f"eq.{settings.SITE_CODE}", "select": "id"})
    if not rows:
        sys.exit(f"site {settings.SITE_CODE} not found")
    return rows[0]["id"]


def create_user(a):
    sb = Supabase()
    pw = a.password or (getpass.getpass("Password (blank = generate): ") if sys.stdin.isatty() else "")
    generated = not pw
    if generated:
        pw = secrets.token_urlsafe(12)
    u = sb.admin_find_user(a.email)
    if not u:
        u = sb.admin_create_user(a.email, pw, a.name)
        print(f"created auth user {a.email}")
        if generated:
            out = path("backend", "initial_owner_password.txt")
            with open(out, "w", encoding="utf-8") as f:
                f.write(f"{a.email}\n{pw}\n")
            print(f"password saved in {out} (delete it after first sign-in)")
    else:
        print(f"{a.email} already exists - adding membership only")
    sb.insert("site_members", [{"site_id": site_id(sb), "user_id": u["id"], "role": a.role}],
              upsert_on="site_id,user_id")
    print(f"{a.email} is now {a.role} of {settings.SITE_CODE}")


def push_metrics(a):
    sb = Supabase()
    fp = path("reports", "metrics.json")
    if not os.path.exists(fp):
        sys.exit("reports/metrics.json not found - run train.py first")
    with open(fp, "r", encoding="utf-8") as f:
        report = json.load(f)
    stamp = report.get("created", "latest").replace(" ", "_").replace(":", "-")
    artifacts = {}
    for fname in ("cnn.onnx", "hog_svm.joblib"):
        local_fp = path("models", fname)
        if os.path.exists(local_fp):
            obj_path = f"runs/{stamp}/{fname}"
            with open(local_fp, "rb") as mf:
                sb.storage_upload("models", obj_path, mf.read())
            artifacts[fname] = obj_path
    sb.insert("model_runs", [{"report": report, "artifacts": artifacts}])
    print(f"metrics and {len(artifacts)} artifact(s) pushed to model_runs")


def main():
    missing = settings.check()
    if missing:
        sys.exit("missing in backend/.env: " + ", ".join(missing))
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create-user")
    c.add_argument("email")
    c.add_argument("--name", default="Lot Owner")
    c.add_argument("--role", choices=["owner", "staff"], default="owner")
    c.add_argument("--password")
    c.set_defaults(fn=create_user)
    p = sub.add_parser("push-metrics")
    p.set_defaults(fn=push_metrics)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
