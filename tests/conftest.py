"""Tests use explicit test fixtures and must not load credentials from backend/.env."""
import os

os.environ["PYTHON_DOTENV_DISABLED"] = "1"
