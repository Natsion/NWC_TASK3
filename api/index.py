import os

os.environ.setdefault("VERITY_DATABASE_URL", "sqlite:////tmp/verity.sqlite3")

from backend.main import app

__all__ = ["app"]
