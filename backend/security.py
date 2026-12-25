"""Shared request controls for EcoPark and the legacy API."""

import hashlib
import os
import re
from urllib.parse import urlsplit

from fastapi import HTTPException


def session_key(token):
    return "sha256:" + hashlib.sha256(token.encode()).hexdigest()


def camera_url(url):
    # Exact, operator-controlled URLs only. Never let a dashboard choose a new destination.
    allowed = os.environ.get("ECOPARK_CAMERA_URLS", "").splitlines()
    if url and url in allowed and url.startswith(("rtsp://", "https://", "http://")):
        parsed = urlsplit(url)
        if (
            parsed.hostname
            and not parsed.username
            and not parsed.password
            and not parsed.query
        ):
            return url
    raise HTTPException(
        400, "Choose a stream configured by the host in ECOPARK_CAMERA_URLS."
    )


def video_signature(header, suffix):
    if suffix in (".mp4", ".mov", ".m4v"):
        return header[4:8] == b"ftyp"
    if suffix == ".avi":
        return header[:4] == b"RIFF" and header[8:12] == b"AVI "
    return suffix in (".mkv", ".webm") and header[:4] == bytes.fromhex("1a45dfa3")


def cache_policy(path, status):
    """Build files carry a content hash in their name, so browsers and the CDN keep them."""
    if path.startswith("/local/") or status not in (200, 206, 304):
        return "no-store"
    if re.fullmatch(r"/assets/[\w.-]+-[\w-]{8}\.\w+", path):
        return "public, max-age=31536000, s-maxage=31536000, immutable"
    if path.startswith("/replays/"):
        return "public, max-age=3600, s-maxage=86400"
    return "public, max-age=300" if path.startswith("/assets/") else "no-cache"


def browser_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    response.headers["Permissions-Policy"] = (
        "camera=(self), microphone=(), geolocation=(self)"
    )
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; "
        "form-action 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; worker-src 'self' blob:"
    )
    return response
