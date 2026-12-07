"""EcoPark Vision - CV empty parking slot detection and emissions minimizer."""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def path(*parts):
    return os.path.join(ROOT, *parts)


def load_config():
    with open(path("config", "lot.json"), "r", encoding="utf-8") as f:
        return json.load(f)


def data_root():
    """Where datasets live. Override with the ECOPARK_DATA environment variable
    (useful to keep multi-GB datasets out of a OneDrive-synced folder)."""
    return os.environ.get("ECOPARK_DATA") or path("data")
