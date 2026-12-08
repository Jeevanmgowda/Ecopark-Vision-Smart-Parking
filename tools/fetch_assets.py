"""Download sample parking lot videos from a GitHub Release into uploads/."""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_REPO = "Jeevanmgowda/Ecopark-Vision-Smart-Parking"
DEFAULT_TAG = "assets-v1"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UPLOADS_DIR = os.path.join(ROOT, "uploads")


def fetch_release_assets(repo: str, tag: str, dest_dir: str, force: bool = False) -> list[str]:
    """Download .mp4 and .truth.json assets from a GitHub Release tag."""
    api_url = f"https://api.github.com/repos/{repo}/releases/tags/{tag}"
    req = urllib.request.Request(api_url, headers={"Accept": "application/vnd.github+json", "User-Agent": "parksense-fetch-assets"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            release = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"GitHub API returned {exc.code} for {api_url}: {exc.reason}") from exc

    assets = release.get("assets", [])
    if not assets:
        raise RuntimeError(f"No assets found on release {repo}@{tag}")

    os.makedirs(dest_dir, exist_ok=True)
    downloaded: list[str] = []
    for asset in assets:
        name = asset["name"]
        if not name.endswith((".mp4", ".truth.json")):
            continue
        target = os.path.join(dest_dir, name)
        if os.path.exists(target) and not force:
            print(f"[skip] {name} already exists")
            continue
        url = asset["browser_download_url"]
        print(f"[fetch] {name} -> {target}")
        dl_req = urllib.request.Request(url, headers={"User-Agent": "parksense-fetch-assets"})
        with urllib.request.urlopen(dl_req, timeout=120) as r, open(target, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        downloaded.append(target)
    return downloaded


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch sample videos from a GitHub Release into uploads/.")
    parser.add_argument("--repo", default=DEFAULT_REPO, help=f"GitHub owner/repo (default: {DEFAULT_REPO})")
    parser.add_argument("--tag", default=DEFAULT_TAG, help=f"Release tag (default: {DEFAULT_TAG})")
    parser.add_argument("--dest", default=UPLOADS_DIR, help=f"Destination directory (default: {UPLOADS_DIR})")
    parser.add_argument("--force", action="store_true", help="Overwrite existing files")
    args = parser.parse_args(argv)
    try:
        files = fetch_release_assets(args.repo, args.tag, args.dest, force=args.force)
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print(f"Done. Downloaded {len(files)} file(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
