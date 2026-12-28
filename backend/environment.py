"""Checks the environment once at startup. Messages name the variable, never its value."""

import os
import re
from urllib.parse import urlsplit

# Switches for a controlled release: ECOPARK_FLAGS="webcam=off,registration=off".
# Turning two_factor off stops new enrolments. Accounts that use it still need their code.
FLAGS = {"webcam": True, "registration": True, "two_factor": True, "error_reports": True}


def flags():
    result = dict(FLAGS)
    for item in filter(None, (x.strip() for x in os.getenv("ECOPARK_FLAGS", "").split(","))):
        name, _, value = item.partition("=")
        if name not in FLAGS or value not in ("on", "off"):
            raise RuntimeError(
                "ECOPARK_FLAGS accepts name=on or name=off for: " + ", ".join(FLAGS)
            )
        result[name] = value == "on"
    return result


def validate():
    problems = []
    if os.getenv("ECOPARK_STORAGE", "sqlite") not in ("sqlite", "postgres"):
        problems.append("ECOPARK_STORAGE must be sqlite or postgres")
    url = os.getenv("ECOPARK_DATABASE_URL")
    if url and urlsplit(url).scheme not in ("postgres", "postgresql"):
        problems.append("ECOPARK_DATABASE_URL must be a postgresql:// address")
    for name in ("ECOPARK_PUBLIC_URL", "ECOPARK_BACKEND_URL"):
        value = os.getenv(name, "").rstrip("/")
        if value and not re.fullmatch(r"https?://[A-Za-z0-9.:\[\]-]+", value):
            problems.append(name + " must be an origin such as https://example.org")
    for line in os.getenv("ECOPARK_CAMERA_URLS", "").splitlines():
        if line and not line.startswith(("rtsp://", "https://", "http://")):
            problems.append("ECOPARK_CAMERA_URLS must hold one rtsp:// or http(s):// address a line")
            break
    try:
        flags()
    except RuntimeError as exc:
        problems.append(str(exc))
    if problems:
        raise RuntimeError("Check the environment: " + "; ".join(problems))
